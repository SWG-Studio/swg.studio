import * as T from 'three'
import {validEvents,type SwgEvent} from './swgEvents'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {unzipSync} from 'three/addons/libs/fflate.module.js'
import {readZones} from './npc/clothing'
import {textureRenderers} from './npc/textureRenderer'

function check(ok:unknown):asserts ok {
  if(!ok)throw Error('Invalid or unsupported SWG Tools rig package.')
}

// SWG IFF has big-endian chunk sizes and little-endian numeric payloads.
export class Block {
  view:DataView
  constructor(readonly data:Uint8Array){
    this.view=new DataView(data.buffer,data.byteOffset,data.length)
  }
  int(i=0){return this.view.getInt32(i,true)}
  float(i:number){
    const v=this.view.getFloat32(i,true)
    check(Number.isFinite(v))
    return v
  }
  text(start=0,end=this.data.length){return new TextDecoder().decode(this.data.subarray(start,end))}
  all(tag:string){
    const result:Block[]=[]
    for(let i=0,blocks=0;i<this.data.length;){
      check(i+8<=this.data.length&&++blocks<=4096)
      const end=i+8+this.view.getUint32(i+4)
      check(end<=this.data.length)
      const form=this.text(i,i+4)==='FORM'
      const offset=i+(form?12:8)
      check(offset<=end)
      const name=form?i+8:i
      if(this.text(name,name+4)===tag)result.push(new Block(this.data.subarray(offset,end)))
      check(result.length<=1024)
      i=end
    }
    return result
  }
  one(tag:string){
    const parts=this.all(tag)
    if(parts.length!==1)throw Error('Expected one '+tag+' block in the SWG package.')
    return parts[0]
  }
  rotation(offset:number){
    const q=new T.Quaternion(this.float(offset+4),-this.float(offset+8),-this.float(offset+12),this.float(offset))
    check(Math.abs(q.lengthSq()-1)<.001)
    return q.normalize()
  }
  packedRotation(offset:number,formats:number){
    const bits=this.view.getUint32(offset,true)
    // CKAT uses signed magnitudes around per-axis centers. The leading
    // ones in the format byte select a grid of 1, 2, ... 64 centers.
    const axis=(format:number,raw:number,sign:number)=>{
      check(format>=128&&format<=254)
      const count=1<<Math.floor(Math.log2(255-format))
      const step=2/(count+1)
      const center=(format&(count-1))+1
      const delta=(raw&(sign-1))/(sign-1)*(raw&sign?-1:1)
      return (center+delta)*step-1
    }
    const x=axis(this.data[formats],bits>>>21,1024)
    const y=axis(this.data[formats+1],bits>>>10,1024)
    const z=axis(this.data[formats+2],bits,512)
    const w2=1-x*x-y*y-z*z
    // Near half turns, rounding each compressed axis can push the
    // decoded vector just past unit length. Normalize within two steps.
    check(w2>=-0.008)
    return new T.Quaternion(x,-y,-z,Math.sqrt(Math.max(0,w2))).normalize()
  }
}

export function motion(file:Block,bones:T.Bone[],post:Block|undefined,projectFps:number,events:SwgEvent[],root:T.Group){
  const packed=file.all('CKAT').length>0
  const clip=packed?file.one('CKAT').one('0001'):file.one('KFAT').one('0003')
  const info=clip.one('INFO'),width=packed?2:4
  const index=(b:Block,offset:number)=>packed?b.view.getInt16(offset,true):b.int(offset)
  const fps=info.float(0),end=index(info,4)
  const [poseCount,rotationCount,fixedCount,moveCount,offsetCount]=[1,2,3,4,5].map(i=>index(info,4+i*width))
  check(fps>0&&fps<=240&&end>=1&&end<=10000&&end*bones.length<=500000)
  const messages=clip.all('MSGS')
  check(messages.length<=1)
  if(messages.length){
    const records=messages[0].all('MESG')
    check(messages[0].one('INFO').view.getInt16(0,true)===records.length)
    for(const record of records){
      const count=record.view.getInt16(0,true),start=record.data.indexOf(0,2)+1
      check(start>3&&start<=131&&count>0&&start+2*count===record.data.length&&events.length+count<=4096)
      const name=record.text(2,start-1)
      for(let j=0;j<count;j++){
        const frame=record.view.getInt16(start+2*j,true)
        check(frame>=0&&frame<=end)
        events.push({name,frame:Math.round(frame*projectFps/fps)})
      }
    }
    events.sort((a,b)=>a.frame-b.frame)
    if(!post){
      const seen=new Set<string>()
      for(let i=events.length-1;i>=0;i--){
        const key=events[i].frame+":"+events[i].name
        if(seen.has(key))events.splice(i,1)
        seen.add(key)
      }
    }
    if(!validEvents(events))throw Error('Invalid SWG messages or duplicate triggers at this project frame rate.')
  }
  const tracks:T.KeyframeTrack[]=[]
  const poses=clip.one('XFRM').all('XFIN')
  const rotations=clip.all('AROT')[0]?.all('QCHN')??[]
  const moves=clip.all('ATRN')[0]?.all('CHNL')??[]
  const fixed=clip.all('SROT')[0]??new Block(new Uint8Array()),offsets=clip.all('STRN')[0]??new Block(new Uint8Array())
  check((!post||poses.length<=bones.length)&&poseCount===poses.length&&rotationCount===rotations.length&&
    fixedCount*(packed?7:16)===fixed.data.length&&moveCount===moves.length&&offsetCount*4===offsets.data.length)
  // The key table stores frame numbers, not necessarily one record per frame.
  function channel(ch:Block,rotation:boolean){
    const count=index(ch,0),header=width+(packed&&rotation?3:0)
    const stride=width+(rotation&&!packed?16:4)
    check(count>0&&count<=end+1&&ch.data.length===header+stride*count)
    const time=(i:number)=>index(ch,header+i*stride)
    check(time(0)===0&&time(count-1)<=end)
    for(let i=1;i<count;i++)check(time(i)>time(i-1))
    return (frame:number)=>{
      let lo=0,hi=count
      while(hi-lo>1){
        const mid=(hi+lo)>>>1
        if(time(mid)<=frame)lo=mid
        else hi=mid
      }
      const a=header+width+lo*stride
      if(hi===count||frame===time(lo))return {a,b:a,t:0}
      return {a,b:a+stride,t:(frame-time(lo))/(time(hi)-time(lo))}
    }
  }
  const rotationKeys=rotations.map(ch=>channel(ch,true))
  const moveKeys=moves.map(ch=>channel(ch,false))
  const remaining=new Map(bones.map((bone,i)=>[bone.name.toLowerCase(),i]))
  poses.forEach(entry=>{
    const p=entry.data.indexOf(0)+1
    check(p>0&&entry.data.length===p+(packed?10:21))
    const name=entry.text(0,p-1).toLowerCase(),i=remaining.get(name)
    if(!post&&i===undefined)return
    check(i!==undefined)
    remaining.delete(name)
    const bone=bones[i]
    const animated=entry.data[p],r=index(entry,p+1),mask=packed?entry.data[p+3]:entry.int(p+5)
    check(animated<=1&&(mask&~56)===0)
    const indices=[0,1,2].map(axis=>index(entry,p+(packed?4:9)+width*axis))
    const times:number[]=[],qs:number[]=[],ps:number[]=[]
    check(r>=0&&r<(animated?rotations.length:fixedCount))
    indices.forEach((idx,axis)=>check(idx>=0&&idx<(mask&(8<<axis)?moves.length:offsetCount)))
    const base=animated?null:packed?fixed.packedRotation(7*r+3,7*r):fixed.rotation(16*r)
    const rotationAt=(offset:number)=>packed?rotations[r].packedRotation(offset,2):rotations[r].rotation(offset)
    const rotate=!base||Math.hypot(base.x,base.y,base.z)>1e-7
    const translate=mask||indices.some(idx=>offsets.float(4*idx)!==0)
    if(!rotate&&!translate)return
    // Client order is post * animated * bind * pre. The imported bone
    // already contains post * bind * pre, so remove post from the right.
    const after=post?post.rotation(i*16):new T.Quaternion().fromArray(bone.userData.swgPost),right=after.clone().invert().multiply(bone.quaternion)
    for(let f=0;f<=end;f++){
      times.push(f/fps)
      if(rotate){
        let q=base?.clone()
        if(!q){
          const {a,b,t}=rotationKeys[r](f)
          q=rotationAt(a)
          if(t)q.slerp(rotationAt(b),t)
        }
        qs.push(...q.premultiply(after).multiply(right).toArray())
      }
      if(translate)indices.forEach((idx,axis)=>{
        let delta:number
        if(mask&(8<<axis)){
          const {a,b,t}=moveKeys[idx](f)
          delta=T.MathUtils.lerp(moves[idx].float(a),moves[idx].float(b),t)
        }else delta=offsets.float(4*idx)
        ps.push(bone.position.getComponent(axis)+(axis===0?-delta:delta))
      })
    }
    if(rotate)tracks.push(new T.QuaternionKeyframeTrack(bone.uuid+'.quaternion',times,qs))
    if(translate)tracks.push(new T.VectorKeyframeTrack(bone.uuid+'.position',times,ps))
  })
  // CKAT stores the locomotion quaternion channel directly under the clip,
  // separate from the per-joint QCHN records nested under AROT.
  const travel=clip.all('LOCT'),turn=clip.all(packed?'QCHN':'LOCR')
  check(travel.length<=1&&turn.length<=1)
  function locomotion(block:Block,rotation:boolean){
    const header=rotation?(packed?5:2):6,stride=rotation?(packed?6:18):14
    const count=block.view.getInt16(rotation?0:4,true)
    check(count>0&&count<=end+1&&block.data.length===header+stride*count)
    const times:number[]=[],values:number[]=[]
    let previous=-1
    for(let i=0;i<count;i++){
      const start=header+stride*i,frame=block.view.getInt16(start,true)
      check(frame>previous&&frame<=end&&(i!==0||frame===0))
      times.push(frame/fps)
      previous=frame
      if(rotation){
        const q=packed?block.packedRotation(start+2,2):block.rotation(start+2)
        values.push(...q.toArray())
      }else values.push(-block.float(start+2),block.float(start+6),block.float(start+10))
    }
    if(previous<end){
      times.push(end/fps)
      values.push(...values.slice(rotation?-4:-3))
    }
    tracks.push(rotation?new T.QuaternionKeyframeTrack(root.uuid+'.quaternion',times,values)
      :new T.VectorKeyframeTrack(root.uuid+'.position',times,values))
  }
  if(travel.length||turn.length){
    root.name='SWG_locomotion'
    root.userData.swgLocomotion=true
    if(travel.length)locomotion(travel[0],false)
    if(turn.length)locomotion(turn[0],true)
  }
  return new T.AnimationClip('SWG',end/fps,tracks)
}

export async function openSwg(input:File,projectFps:number){
  check(input.size<=64*1024*1024)
  let total=0
  const seen=new Set<string>()
  const files=unzipSync(new Uint8Array(await input.arrayBuffer()),{filter:entry=>{
    if(!/^(manifest\.json|(?:[\w-]+\/)*[\w-]+\.(mgn|skt|ans))$/i.test(entry.name))return false
    total+=entry.originalSize
    check(!seen.has(entry.name)&&total<=96*1024*1024&&seen.size<4)
    seen.add(entry.name)
    return true
  }})
  const file=(path:string)=>{
    check(seen.has(path)&&files[path] instanceof Uint8Array)
    return new Block(files[path])
  }
  const single=(suffix:string)=>{
    const paths=[...seen].filter(p=>p.toLowerCase().endsWith(suffix))
    if(paths.length!==1)throw Error('Include one MGN and its matching SKT in the ZIP.')
    return paths[0]
  }
  const meta=seen.has('manifest.json')?JSON.parse(file('manifest.json').text()):{
    skeleton:single('.skt'),mesh:single('.mgn'),
    animation:[...seen].some(p=>/\.ans$/i.test(p))?single('.ans'):undefined
  }
  const sk=file(meta.skeleton).one('SLOD').one('0000').one('SKTM').one('0002')
  const mg=file(meta.mesh).one('SKMG').one('0004')
  const info=mg.one('INFO')
  check(info.int(8)===1&&(meta.vertices===undefined||info.int(16)===meta.vertices))
  const ref=mg.one('SKTM').text().replaceAll('\\','/').split('/').pop()
  check(ref?.toLowerCase()===meta.skeleton.split('/').pop().toLowerCase()+'\0')
  const {root,bones}=buildSwgSkin([{sk,attach:''}],[mg],path=>!seen.has('manifest.json')||meta.requires?.includes(path))
  const post=sk.one('RPST')
  const events:SwgEvent[]=[]
  const animations=meta.animation?[motion(file(meta.animation),bones,post,projectFps,events,root)]:[]
  if(events.length)root.userData.swgEvents=events
  const glb=await new GLTFExporter().parseAsync(root,{binary:true,animations})
  return new Blob([glb as ArrayBuffer],{type:'model/gltf-binary'})
}

/** Join an appearance's body and attached skeletons in their bind poses. A
 * standalone SWG Tools ZIP has exactly one skeleton and one mesh. */
export function buildSwgSkin(skeletons:{sk:Block,attach:string}[],meshes:Block[],preserve:(path:string)=>boolean,warnings?:Set<string>,outfit=false){
  const bones:T.Bone[]=[],root=new T.Group()
  root.userData.swgRig=true
  for(const {sk,attach} of skeletons){
    const parent=attach?bones.find(b=>b.name.toLowerCase()===attach.toLowerCase()):root
    if(!parent)throw Error('Missing skeleton attachment joint '+attach+'. Open the complete SAT instead.')
    if(parent===root&&bones.length)throw Error('This appearance has multiple independent skeletons.')
    bones.push(...readBones(sk,parent))
  }
  const lower=bones.map(b=>b.name.toLowerCase())
  check(bones.length>0&&bones.length<=255&&new Set(lower).size===bones.length)
  const budget={corners:0,triangles:0,parts:0,blendVertices:0}
  const masks=outfit?outfitMasks(meshes):[]
  const surfaces=meshes.flatMap((mg,i)=>{
    const mask=masks[i]
    return mask===null?[]:readSurfaces(mg,lower,preserve,budget,warnings,mask)
  })
  check(surfaces.length>0)
  // Preserve the original scene order, with the mesh nodes before the skeleton.
  const first=root.children[0]
  root.remove(first)
  root.add(...surfaces,first)
  root.updateMatrixWorld()
  const skeleton=new T.Skeleton(bones)
  surfaces.forEach(mesh=>mesh.bind(skeleton))
  return {root,bones,surfaces}
}

function readBones(sk:Block,root:T.Object3D){
  const count=sk.one('INFO').int()
  check(count>0&&count<=255)
  const jointNames=sk.one('NAME')
  check(jointNames.data.length<=64*count)
  const names=jointNames.text().split('\0')
  check(names.pop()===''&&names.length===count&&new Set(names).size===count&&names.every(name=>/^[\w-]{1,63}$/.test(name)))
  const parents=sk.one('PRNT'),pos=sk.one('BPTR'),rot=sk.one('BPRO')
  const pre=sk.one('RPRE'),post=sk.one('RPST')
  const bones=names.map((name,i)=>{
    const bone=new T.Bone()
    bone.name=name
    bone.position.set(-pos.float(i*12),pos.float(i*12+4),pos.float(i*12+8))
    const before=pre.rotation(i*16),after=post.rotation(i*16)
    bone.userData.swgPost=after.toArray()
    bone.userData.swgJoint=name
    bone.quaternion.copy(after).multiply(rot.rotation(i*16)).multiply(before)
    return bone
  })
  let roots=0
  bones.forEach((bone,i)=>{
    const parent=parents.int(i*4)
    if(parent===-1){root.add(bone);roots++;return}
    check(parent>=0&&parent<count)
    for(let j=parent,steps=0;j!==-1;j=parents.int(j*4))check(j!==i&&steps++<count)
    bones[parent].add(bone)
  })
  check(roots===1)
  return bones
}

// A native blend stores sparse deltas per position or normal. Each UV seam
// can use a point more than once, so copy its delta to every shader corner.
function blendAttribute(blend:Block,kind:'POSN'|'NORM',ids:Block,n:number,limit:number,name:string){
  const position=kind==='POSN'
  const count=blend.one('INFO').int(position?0:4)
  const output=new Float32Array(3*n)
  if(count){
    const source=blend.one(kind),offsets=new Map<number,number>()
    check(count>0&&count<=limit&&source.data.length===16*count)
    for(let i=0;i<count;i++){
      const id=source.int(16*i)
      check(id>=0&&id<limit)
      offsets.set(id,16*i+4)
    }
    for(let i=0;i<n;i++){
      const offset=offsets.get(ids.int((position?4:0)+4*i))
      if(offset===undefined)continue
      output[3*i]=-source.float(offset)
      output[3*i+1]=source.float(offset+4)
      output[3*i+2]=source.float(offset+8)
    }
  }
  const attribute=new T.BufferAttribute(output,3)
  attribute.name=name
  return attribute
}

/** Native appearance layers run outside-in. A mesh can hide an entire
 * lower mesh (FOZC) or individual triangle combinations (OZC). Each mesh
 * numbers its own zones, so compare names across meshes, never indices. */
function outfitMasks(meshes:Block[]){
  check(meshes.length<=64)
  const order=meshes.map((mesh,i)=>({i,table:readZones(mesh)}))
    .sort((a,b)=>(b.table?.layer??0)-(a.table?.layer??0))
  const masks:(boolean[]|null)[]=new Array(meshes.length)
  const covered=new Set<string>(),pending=new Set<string>()
  let layer:number|undefined
  for(const {i,table} of order){
    if(!table){masks[i]=[];continue}
    if(layer!==table.layer){
      for(const zone of pending)covered.add(zone)
      pending.clear()
      layer=table.layer
    }
    const names=table.names.map(n=>n.toLowerCase())
    const hidden=(ids:number[])=>ids.every(id=>covered.has(names[id]))
    if(table.full.length && hidden(table.full)){masks[i]=null;continue}
    masks[i]=table.combinations.map(hidden)
    for(const id of table.covers)pending.add(names[id])
  }
  return masks
}

function readSurfaces(mg:Block,lower:string[],preserve:(path:string)=>boolean,budget:{corners:number,triangles:number,parts:number,blendVertices:number},warnings?:Set<string>,mask?:boolean[]){
  const zones=readZones(mg)
  const info=mg.one('INFO'),vertices=info.int(16)
  check(vertices>0&&vertices<=500000)
  const transforms=mg.one('XFNM')
  check(transforms.data.length<=64*lower.length)
  const palette=transforms.text().split('\0')
  check(palette.pop()===''&&palette.length===info.int(12)&&palette.length<=lower.length)
  const mapping=palette.map(name=>lower.indexOf(name.toLowerCase()))
  check(mapping.every(id=>id>=0))
  const parts=mg.all('PSDT')
  const blends=warnings?mg.all('BLTS')[0]?.all('BLT ')??[]:[]
  check(blends.length<=64)
  budget.parts+=parts.length
  check(parts.length>0&&budget.parts<=128&&parts.length===info.int(28))
  const points=mg.one('POSN'),normals=mg.one('NORM')
  const sizes=mg.one('TWHD'),weights=mg.one('TWDT')
  check(points.data.length===vertices*12&&normals.data.length===info.int(24)*12)
  const starts=new Uint32Array(vertices+1)
  for(let i=0;i<vertices;i++){
    const size=sizes.int(i*4)
    check(size>=1&&size<=(warnings?32:4))
    starts[i+1]=starts[i]+size
  }
  check(starts[vertices]*8===weights.data.length)
  let renderers:Map<number,string>|undefined
  if(warnings)try { renderers=textureRenderers(mg,parts.length) }
  catch { warnings.add('Unsupported native texture renderer. Using shader color maps.') }
  return parts.flatMap((part,partIndex)=>{
    const g=new T.BufferGeometry(),coords=part.one('TCSF')
    const uv=warnings?coords.all('TCSD')[0]:coords.one('TCSD')
    check(!!uv)
    const pid=part.one('PIDX'),nid=part.one('NIDX'),color=part.all('VDCL')[0]
    const n=pid.int()
    budget.corners+=n
    check(n>0&&budget.corners<=500000&&pid.data.length===4+n*4&&nid.data.length===n*4&&uv.data.length===n*8)
    const path=part.one('NAME').text().replaceAll('\\','/').replace(/\0$/,'')
    check(/^shader\/(?:[\w-]+\/)*[\w.-]+\.sht$/i.test(path)&&path.length<=240)
    const xyz=new Float32Array(3*n),normal=new Float32Array(3*n),tex=new Float32Array(2*n)
    const rgba=new Float32Array(4*n),joints=new Uint16Array(4*n),skin=new Float32Array(4*n)
    const tint=new T.Color()
    check(!color||color.data.length===4*n)
    for(let i=0;i<n;i++){
      const point=pid.int(4+i*4),direction=nid.int(i*4)
      check(point>=0&&point<vertices&&direction>=0&&direction<info.int(24))
      for(let j=0;j<3;j++){
        xyz[3*i+j]=points.float(12*point+j*4)*(j?1:-1)
        normal[3*i+j]=normals.float(12*direction+j*4)*(j?1:-1)
      }
      tex[2*i]=uv.float(i*8)
      tex[2*i+1]=uv.float(i*8+4)
      if(color){
        const k=i*4,d=color.data
        tint.setRGB(d[k+1]/255,d[k+2]/255,d[k+3]/255,T.SRGBColorSpace).toArray(rgba,k)
        rgba[k+3]=d[k]/255
      }
      const size=starts[point+1]-starts[point]
      let cursor=starts[point]*8
      const base=4*i
      for(let j=0;j<size;j++,cursor+=8){
        const id=weights.int(cursor),weight=weights.float(cursor+4)
        check(id>=0&&id<mapping.length&&weight>0)
        let slot=j
        if(j>=4){
          // T.SkinnedMesh supports four weights. Keep the strongest influences.
          warnings?.add('For editing, vertices with more than four influences use their four strongest weights. Original TRE files retain all weights.')
          slot=0
          for(let k=1;k<4;k++)if(skin[base+k]<skin[base+slot])slot=k
          if(weight<=skin[base+slot])continue
        }
        joints[base+slot]=mapping[id]
        skin[base+slot]=weight
      }
      const sum=skin[base]+skin[base+1]+skin[base+2]+skin[base+3]
      check(sum>0&&Number.isFinite(sum)&&(warnings||Math.abs(sum-1)<.0001))
      if(warnings)for(let j=0;j<4;j++)skin[base+j]/=sum
    }
    const prim=part.one('PRIM')
    // OITL adds a signed 16-bit occlusion combination before each triangle.
    const occluded=prim.all('OITL').length>0
    const labels:number[]=[]
    const tris=prim.one(occluded?'OITL':'ITL '),count=tris.int(),stride=occluded?14:12
    budget.triangles+=count
    check(count>0&&budget.triangles<=1000000&&tris.data.length===4+count*stride)
    const indices=new Uint32Array(count*3)
    let used=0
    for(let t=0;t<count;t++){
      const offset=4+t*stride
      const combination=occluded?tris.view.getInt16(offset,true):-1
      check(combination>=-1 && combination<(zones?.combinations.length??0))
      if(combination>=0 && mask?.[combination])continue
      if(zones)labels.push(combination)
      for(let k=0;k<3;k++){
        const id=tris.int(offset+(occluded?2:0)+k*4)
        check(id>=0&&id<n)
        indices[used+2-k]=id
      }
      used+=3
    }
    if(!used)return []
    g.setIndex(new T.BufferAttribute(indices.subarray(0,used),1))
    g.setAttribute('position',new T.BufferAttribute(xyz,3))
    g.setAttribute('normal',new T.BufferAttribute(normal,3))
    g.setAttribute('uv',new T.BufferAttribute(tex,2))
    g.setAttribute('skinIndex',new T.BufferAttribute(joints,4))
    g.setAttribute('skinWeight',new T.BufferAttribute(skin,4))
    if(blends.length){
      budget.blendVertices+=n*blends.length
      check(budget.blendVertices<=1_500_000)
      g.morphTargetsRelative=true
      g.morphAttributes.position=[]
      g.morphAttributes.normal=[]
      for(const blend of blends){
        const name=blend.one('INFO').text(8).replace(/\0$/,'')
        check(/^[\w -]{1,96}$/.test(name)&&!Object.hasOwn(Object.prototype,name))
        g.morphAttributes.position.push(blendAttribute(blend,'POSN',pid,n,vertices,name))
        g.morphAttributes.normal.push(blendAttribute(blend,'NORM',nid,n,info.int(24),name))
      }
    }
    if(color)g.setAttribute('color',new T.BufferAttribute(rgba,4))
    const material=new T.MeshStandardMaterial({vertexColors:!!color})
    material.name=path.slice(7,-4)
    const mesh=new T.SkinnedMesh(g,material)
    mesh.name=material.name
    if(zones)mesh.userData.swgClothing={table:zones,triangles:labels}
    if(preserve(path))mesh.userData.swgShader=path
    if(renderers?.has(partIndex))mesh.userData.swgTextureRenderer=renderers.get(partIndex)
    return mesh
  })
}
