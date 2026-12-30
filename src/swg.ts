import * as T from 'three'
import {treCrc} from './tre'
import {validEvents,type SwgEvent} from './swgEvents'
import {sample,validShader,type Item} from './project'
import {zipSync} from 'three/addons/libs/fflate.module.js'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'

// Original articulated maintenance unit. All distances are in metres.
export async function utilityUnit(){
  const bones:T.Bone[]=[],parts:T.BufferGeometry[]=[]
  function joint(name:string,x:number,y:number,z:number,parent?:T.Bone){
    const b=new T.Bone()
    b.name=name
    b.position.set(x,y,z)
    parent?.add(b)
    bones.push(b)
    return b
  }
  function part(b:T.Bone,g:T.BufferGeometry,x:number,y:number,z:number,color:number){
    g.translate(x,y,z)
    const n=g.attributes.position.count
    const index=new Uint16Array(n*4),weight=new Float32Array(n*4),rgb=new Float32Array(n*3)
    const c=new T.Color(color)
    for(let i=0;i<n;i++){
      index[4*i]=bones.indexOf(b)
      weight[4*i]=1
      c.toArray(rgb,3*i)
    }
    g.setAttribute('skinIndex',new T.BufferAttribute(index,4))
    g.setAttribute('skinWeight',new T.BufferAttribute(weight,4))
    g.setAttribute('color',new T.BufferAttribute(rgb,3))
    parts.push(g)
  }
  const box=(w:number,h:number,d:number)=>new T.BoxGeometry(w,h,d)
  const drum=(r:number,h:number)=>new T.CylinderGeometry(r,r,h,24)
  const dark=0x263746, shell=0xe4ded0, orange=0xe67334
  const root=joint('root',0,.64,0),head=joint('head',0,.3,0,root)
  part(root,box(.59,.46,.38),0,.67,0,shell)
  part(root,box(.53,.14,.04),0,.76,.2,orange)
  for(let i=-3;i<=3;i++)part(root,box(.027,.1,.03),i*.051,.56,.19,dark)
  part(root,drum(.14,.11),0,.94,0,dark)
  part(head,box(.55,.23,.32),0,1.09,0,orange)
  part(head,box(.48,.15,.07),0,1.09,.16,dark)
  for(const sign of [-1,1]){
    const side=sign<0?'l':'r'
    part(head,drum(.052,.03).rotateX(Math.PI/2),sign*.136,1.09,.201,0x52eeee)
    const leg=joint(side+'_hip',sign*.19,-.21,0,root)
    const foot=joint(side+'_ankle',0,-.31,0,leg)
    part(leg,drum(.098,.35),sign*.19,.285,0,dark)
    part(leg,box(.21,.17,.235),sign*.19,.285,0,orange)
    part(foot,box(.24,.14,.4),sign*.19,.07,.055,shell)
    const arm=joint(side+'_shoulder',sign*.39,.16,0,root)
    const tool=joint(side+'_tool',0,-.36,0,arm)
    part(arm,drum(.105,.19).rotateZ(Math.PI/2),sign*.39,.8,0,dark)
    part(arm,box(.128,.33,.14),sign*.39,.6,0,shell)
    part(tool,drum(.09,.09),sign*.39,.425,0,orange)
    for(const offset of [-.06,.06])part(tool,box(.034,.12,.08),sign*.39+offset,.33,0,dark)
  }
  const mesh=new T.SkinnedMesh(mergeGeometries(parts),new T.MeshStandardMaterial({vertexColors:true,roughness:.56,metalness:.23}))
  mesh.name='work_unit'
  mesh.userData.swgRig=true
  mesh.add(root)
  mesh.updateMatrixWorld()
  mesh.bind(new T.Skeleton(bones))
  const times=[0,.5,1,1.5,2]
  const scan=new T.AnimationClip('Scan',2,[
    new T.QuaternionKeyframeTrack(head.uuid+'.quaternion',times,[0,35,0,-35,0].flatMap(deg=>
      new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),T.MathUtils.degToRad(deg)).toArray())),
    new T.VectorKeyframeTrack(root.uuid+'.position',times,[.64,.68,.64,.68,.64].flatMap(y=>[0,y,0]))
  ])
  const data=await new GLTFExporter().parseAsync(mesh,{binary:true,animations:[scan]})
  return new Blob([data as ArrayBuffer],{type:'model/gltf-binary'})
}

export const ascii=(s:string)=>new TextEncoder().encode(s)
export function join(...blocks:Uint8Array[]){
  const out=new Uint8Array(blocks.reduce((n,b)=>n+b.length,0))
  let i=0
  for(const block of blocks){out.set(block,i);i+=block.length}
  return out
}
// IFF lengths use network byte order. SWG numeric payloads are little endian.
export function chunk(tag:string,...blocks:Uint8Array[]){
  const size=new Uint8Array(4)
  new DataView(size.buffer).setUint32(0,blocks.reduce((n,b)=>n+b.length,0))
  return join(ascii(tag),size,...blocks)
}
export const form=(tag:string,...blocks:Uint8Array[])=>chunk('FORM',ascii(tag),...blocks)
export function numbers(values:number[],float=false){
  const out=new Uint8Array(values.length*4),view=new DataView(out.buffer)
  values.forEach((n,i)=>{
    if(!Number.isFinite(Math.fround(n)))throw Error('Non-finite SWG data.')
    if(float)view.setFloat32(i*4,n,true)
    else view.setInt32(i*4,n,true)
  })
  return out
}
export const ints=(...n:number[])=>numbers(n)
export const floats=(n:number[])=>numbers(n,true)
export const strings=(names:string[])=>ascii(names.join('\0')+'\0')
export const safe=/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/

// The native KFAT reader uses equal_range on the serialized XFIN array.
// BasicSkeletonTemplate normalizes names, but the clip reader takes them
// literally. Only the lookup records move. Channel indices stay unchanged.
export function animationTransforms<T extends {name:string}>(bones:T[], channels:(bone:T,index:number)=>Uint8Array){
  const entries=bones.map((bone,index)=>{
    const name=bone.name.toLowerCase()
    return {name,crc:treCrc(name),record:chunk('XFIN',strings([name]),channels(bone,index))}
  })
  entries.sort((a,b)=>a.crc-b.crc || (a.name<b.name?-1:a.name>b.name?1:0))
  return form('XFRM',...entries.map(e=>e.record))
}

type Timeline={fps:number,items:Map<T.Object3D,Item>,loop?:boolean,objects?:boolean,preserveShaders?:boolean,rootMotion?:boolean}

// Pre-CU sku.0 tangible object schema. The compiler upgrades source class
// versions to the current TDF versions and emits even inherited parameters.
function tangibleObjects(name:string,appearance:string){
  const folder='object/tangible/swg_studio/'
  const shared=folder+'shared_'+name+'.iff',server=folder+name+'.iff'
  const sharedBase='object/tangible/base/shared_tangible_base.iff'
  const serverBase='object/tangible/base/tangible_base.iff'
  const list=new Uint8Array([1,0,0,0,0]),scalar=new Uint8Array([0,32]),unset=new Uint8Array([0])
  const filename=(value:string)=>join(new Uint8Array([1]),strings([value]))
  function template(tag:string,version:string,base:string,fields:Record<string,Uint8Array>,parent?:Uint8Array){
    const params=Object.entries(fields).map(([key,value])=>chunk('XXXX',strings([key]),value))
    return form(tag,form('DERV',chunk('XXXX',strings([base]))),
      form(version,chunk('PCNT',ints(params.length)),...params),...(parent?[parent]:[]))
  }
  const clientObject=template('SHOT','0010',sharedBase,{
    objectName:unset,detailedDescription:unset,lookAtText:unset,snapToTerrain:unset,
    containerType:scalar,containerVolumeLimit:scalar,tintPalette:unset,slotDescriptorFilename:unset,
    arrangementDescriptorFilename:unset,appearanceFilename:filename(appearance),portalLayoutFilename:unset,
    clientDataFile:unset,scale:scalar,gameObjectType:scalar,sendToClient:unset,scaleThresholdBeforeExtentTest:scalar,
    clearFloraRadius:scalar,surfaceType:scalar,noBuildRadius:scalar,onlyVisibleInTools:unset,
    locationReservationRadius:scalar,forceNoCollision:unset
  })
  const sharedData=template('STOT','0010',sharedBase,{
    paletteColorCustomizationVariables:list,rangedIntCustomizationVariables:list,constStringCustomizationVariables:list,
    socketDestinations:list,structureFootprintFileName:unset,useStructureFootprintOutline:unset,targetable:unset,
    certificationsRequired:list,customizationVariableMapping:list,clientVisabilityFlag:scalar
  },clientObject)
  const serverObject=template('SWOO','0011',serverBase,{
    sharedTemplate:filename(shared),scripts:list,objvars:new Uint8Array([1,0]),volume:scalar,visibleFlags:list,
    deleteFlags:list,moveFlags:list,invulnerable:unset,complexity:scalar,tintIndex:scalar,
    updateRanges:new Uint8Array([3,0,0,0,0,32,0,32,0,32]),contents:list,xpPoints:list,
    persistByDefault:unset,persistContents:unset
  })
  const serverData=template('TANO','0004',serverBase,{
    triggerVolumes:list,combatSkeleton:scalar,maxHitPoints:scalar,armor:unset,interestRadius:scalar,
    count:scalar,condition:scalar,wantSawAttackTriggers:unset
  },serverObject)
  const files:Record<string,Uint8Array>={}
  function stage(side:string,path:string,data:Uint8Array,base:string,versions:number[],field:string,value:string){
    const relative='sku.0/sys.'+side+'/compiled/game/'+path
    files['integration/data/'+relative]=data
    files['integration/dsrc/'+relative.replace(/\.iff$/,'.tpf')]=ascii([
      '@base '+base,'@class tangible_object_template '+versions[0],'@class object_template '+versions[1],
      field+' = "'+value+'"',''
    ].join('\r\n'))
  }
  stage('shared',shared,sharedData,sharedBase,[10,5],'appearanceFilename',appearance)
  stage('server',server,serverData,serverBase,[3,8],'sharedTemplate',shared)
  return {files,info:{shared,server,sharedBase,serverBase}}
}

function messages(events:SwgEvent[]){
  const short=(n:number)=>new Uint8Array([n&255,n>>8])
  const groups=new Map<string,number[]>()
  for(const {name,frame} of events){
    if(!groups.has(name))groups.set(name,[])
    groups.get(name)!.push(frame)
  }
  return form('MSGS',chunk('INFO',short(groups.size)),...[...groups].map(([name,frames])=>{
    frames.sort((a,b)=>a-b)
    return chunk('MESG',short(frames.length),strings([name]),...frames.map(short))
  }))
}

function locomotion(item:Item,end:number,fps:number){
  if(Object.keys(item.keys.scale??{}).length||item.scale.some(s=>Math.abs(s-1)>1e-5))
    throw Error('SWG locomotion cannot encode scale changes.')
  const chunks:Uint8Array[]=[]
  for(const channel of ['position','rotation'] as const){
    if(!Object.keys(item.keys[channel]??{}).length)continue
    if(end>=32767)throw Error('Shorten the SWG locomotion track.')
    const rotation=channel==='rotation',stride=rotation?18:14
    const keys=new Uint8Array((end+1)*stride),view=new DataView(keys.buffer)
    let distance=0
    const last=new T.Vector3(),point=new T.Vector3()
    for(let f=0;f<=end;f++){
      const [x,y,z]=sample(item,channel,f)
      const start=stride*f
      view.setInt16(start,f,true)
      let values:number[]
      if(rotation){
        const [rx,ry,rz]=[x,-y,-z].map(T.MathUtils.degToRad)
        const q=new T.Quaternion().setFromEuler(new T.Euler(rx,ry,rz))
        values=[q.w,q.x,q.y,q.z]
      }else{
        point.set(-x,y,z)
        if(f)distance+=point.distanceTo(last)
        last.copy(point)
        values=point.toArray()
      }
      values.forEach((v,i)=>{
        if(!Number.isFinite(Math.fround(v)))throw Error('Invalid SWG locomotion key.')
        view.setFloat32(start+2+i*4,v,true)
      })
    }
    const count=new Uint8Array([(end+1)&255,(end+1)>>8])
    chunks.push(rotation?chunk('LOCR',count,keys):chunk('LOCT',floats([distance*fps/end]),count,keys))
  }
  return chunks
}

function skeletalClip(bones:T.Bone[],translations:number[],rotations:number[],timeline:Timeline,events:SwgEvent[],travel?:Item){
  const items=bones.map(b=>timeline.items.get(b))
  const keyed=items.map(item=>Object.values(item?.keys??{}).flatMap(track=>Object.keys(track??{}).map(Number)))
  const travelKeys=Object.values(travel?.keys??{}).flatMap(track=>Object.keys(track??{}).map(Number))
  const end=keyed.reduce((last,frames)=>frames.reduce((n,f)=>Math.max(n,f),last),
    travelKeys.reduce((n,f)=>Math.max(n,f),Math.max(0,...events.map(e=>e.frame))))
  if(end>32767||end*bones.length>2000000)throw Error('Shorten the SWG animation before export.')
  const qChannels:Uint8Array[]=[],tChannels:Uint8Array[]=[]
  const staticRotations=[1,0,0,0],staticTranslations=[0]
  function channel(tag:string,width:number,at:(frame:number)=>number[]){
    const data=new Uint8Array((end+1)*(width+1)*4),view=new DataView(data.buffer)
    for(let frame=0;frame<=end;frame++){
      const offset=frame*(width+1)*4
      view.setInt32(offset,frame,true)
      at(frame).forEach((value,i)=>{
        if(!Number.isFinite(Math.fround(value)))throw Error('Invalid SWG animation key.')
        view.setFloat32(offset+4+i*4,value,true)
      })
    }
    return chunk(tag,ints(end+1),data)
  }
  const transforms=animationTransforms(bones,(bone,i)=>{
    const item=items[i],indices=[0,0,0]
    let mask=0,rotationIndex=0,animated=0
    if(item){
      if(Object.keys(item.keys.scale??{}).length||item.scale.some(s=>Math.abs(s-1)>1e-5))
        throw Error('SWG joint animation requires unit scale and no scale tracks.')
      const [w,x,y,z]=rotations.slice(i*4,i*4+4)
      const inverseBind=new T.Quaternion(x,y,z,w).invert()
      let previous=new T.Quaternion()
      const rotationAt=(frame:number)=>{
        const [rx,ry,rz]=sample(item,'rotation',frame).map(T.MathUtils.degToRad)
        const q=new T.Quaternion().setFromEuler(new T.Euler(rx,-ry,-rz,bone.rotation.order)).multiply(inverseBind).normalize()
        if(previous.dot(q)<0)q.set(-q.x,-q.y,-q.z,-q.w)
        previous=q
        return [q.w,q.x,q.y,q.z]
      }
      if(end&&keyed[i].length){
        animated=1
        rotationIndex=qChannels.length
        qChannels.push(channel('QCHN',4,rotationAt))
      }else{
        const rotation=rotationAt(0)
        if(rotation.slice(1).some(r=>Math.abs(r)>1e-6)){
          rotationIndex=staticRotations.length/4
          staticRotations.push(...rotation)
        }
      }
      for(let axis=0;axis<3;axis++){
        const delta=(f:number)=>sample(item,'position',f)[axis]*(axis===0?-1:1)-translations[3*i+axis]
        const initial=delta(0)
        if(!keyed[i].some(f=>Math.abs(delta(f)-initial)>1e-6)){
          if(Math.abs(initial)>1e-6){
            indices[axis]=staticTranslations.length
            staticTranslations.push(initial)
          }
          continue
        }
        mask|=8<<axis
        indices[axis]=tChannels.length
        tChannels.push(channel('CHNL',1,f=>[delta(f)]))
      }
    }
    return join(new Uint8Array([animated]),ints(rotationIndex,mask,...indices))
  })
  if(!end&&!events.length&&!travelKeys.length&&staticRotations.length===4&&staticTranslations.length===1)return
  return form('KFAT',form('0003',
    chunk('INFO',floats([timeline.fps]),ints(end||1,bones.length,qChannels.length,staticRotations.length/4,tChannels.length,staticTranslations.length)),
    transforms,...(qChannels.length?[form('AROT',...qChannels)]:[]),chunk('SROT',floats(staticRotations)),
    ...(tChannels.length?[form('ATRN',...tChannels)]:[]),chunk('STRN',floats(staticTranslations)),
    ...(events.length?[messages(events)]:[]),...(travel?locomotion(travel,end||1,timeline.fps):[])))
}

export function swgFiles(root:T.Object3D,name:string,shader:string,timeline?:Timeline){
  if(!safe.test(name)||(shader!==''&&!safe.test(shader)))throw Error('Use a simple asset and shader name without extensions or directories.')
  const meshes:T.SkinnedMesh[]=[]
  root.traverseVisible(o=>{if(o instanceof T.SkinnedMesh)meshes.push(o)})
  if(!meshes.length)throw Error('Choose a TRE appearance or a skinned GLB first.')
  const {bones,boneInverses}=meshes[0].skeleton
  const names=bones.map(b=>b.name)
  if(!bones.length||bones.length>255||names.some(n=>!safe.test(n))||new Set(names.map(n=>n.toLowerCase())).size!==names.length)
    throw Error('Use 1–255 uniquely named ASCII joints.')
  const parents=bones.map(b=>bones.indexOf(b.parent as T.Bone))
  if(parents.filter(i=>i<0).length!==1)throw Error('A single skeleton root is required.')
  const bind=boneInverses.map(m=>m.clone().invert())
  const translations:number[]=[],rotations:number[]=[]
  bind.forEach((world,i)=>{
    const m=parents[i]<0?world:boneInverses[parents[i]].clone().multiply(world)
    const p=new T.Vector3(),q=new T.Quaternion(),scale=new T.Vector3()
    m.decompose(p,q,scale)
    if(scale.distanceTo(new T.Vector3(1,1,1))>.0001)throw Error('Apply joint scale before exporting.')
    translations.push(-p.x,p.y,p.z)
    rotations.push(q.w,q.x,-q.y,-q.z)
  })
  const identity=floats(bones.flatMap(()=>[1,0,0,0]))
  const skt=form('SLOD',form('0000',chunk('INFO',new Uint8Array([1,0])),form('SKTM',form('0002',
    chunk('INFO',ints(bones.length)),chunk('NAME',strings(names)),chunk('PRNT',numbers(parents)),
    chunk('RPRE',identity),chunk('RPST',identity),chunk('BPTR',floats(translations)),
    chunk('BPRO',floats(rotations)),chunk('JROR',new Uint8Array(4*bones.length))))))
  const positions:number[]=[],normals:number[]=[],uvs:number[]=[],indices:number[]=[],counts:number[]=[],weights:number[]=[]
  const generatedPath='shader/'+name+'_vertex.sht'
  const paths=meshes.map(mesh=>{
    if(shader||timeline?.preserveShaders===false)return ''
    const path=timeline?.items.get(mesh)?.swgShader??mesh.userData.swgShader??''
    if(path!==''&&!validShader(path))throw Error('Invalid surface shader reference.')
    return path as string
  })
  const preserve=paths.some(Boolean)
  const generate=!shader&&paths.includes('')
  if(preserve&&meshes.length>128)throw Error('Use at most 128 shader groups.')
  if(generate&&paths.some(p=>p.toLowerCase()===generatedPath.toLowerCase()))
    throw Error('Choose another asset name to avoid replacing a referenced shader.')
  const vertexColors=generate||meshes.some(m=>!!m.geometry.attributes.color)
  const surfaces:{path:string,start:number,length:number,first:number,size:number}[]=[]
  const colors:number[]=[],tint=new T.Color()
  const byte=(x:number)=>Math.round(T.MathUtils.clamp(x,0,1)*255)
  const v=new T.Vector3()
  for(const [index,mesh] of meshes.entries()){
    const first=indices.length
    if(mesh.skeleton.bones.length!==bones.length||mesh.skeleton.bones.some((b,i)=>b!==bones[i]))throw Error('Use a single shared skeleton.')
    const g=mesh.geometry,{position,normal,uv,skinIndex,skinWeight}=g.attributes
    if(!normal||!uv||!skinIndex||!skinWeight)throw Error('Each mesh needs normals, UVs and skin weights.')
    const offset=counts.length,mat=new T.Matrix3().getNormalMatrix(mesh.bindMatrix)
    for(let i=0;i<position.count;i++){
      v.fromBufferAttribute(position,i).applyMatrix4(mesh.bindMatrix)
      positions.push(-v.x,v.y,v.z)
      v.fromBufferAttribute(normal,i).applyNormalMatrix(mat)
      normals.push(-v.x,v.y,v.z)
      if(vertexColors){
        const c=g.attributes.color
        if(c)tint.fromBufferAttribute(c,i)
        else tint.setRGB(1,1,1)
        if(generate&&!paths[index]){
          if(Array.isArray(mesh.material))throw Error('Choose an existing shader or use a single material per mesh.')
          if('color' in mesh.material && mesh.material.color instanceof T.Color)tint.multiply(mesh.material.color)
        }
        tint.convertLinearToSRGB()
        colors.push(c?.itemSize===4?byte(c.getW(i)):255,byte(tint.r),byte(tint.g),byte(tint.b))
      }
      uvs.push(uv.getX(i),uv.getY(i))
      const influences=[]
      for(let j=0;j<4;j++){
        const w=skinWeight.getComponent(i,j),id=skinIndex.getComponent(i,j)
        if(!Number.isFinite(w)||w<0||w>0&&!bones[id])throw Error('Invalid joint influence.')
        if(w>0)influences.push({w,id})
      }
      const total=influences.reduce((sum,o)=>sum+o.w,0)
      if(!total)throw Error('Bind unweighted vertices before exporting.')
      counts.push(influences.length)
      for(const {w,id} of influences.sort((a,b)=>b.w-a.w))weights.push(id,w/total)
    }
    const count=g.index?.count??position.count
    if(count%3)throw Error('Expected triangles.')
    for(let i=0;i<count;i+=3)for(const j of [2,1,0]){
      const index=g.index?.getX(i+j)??i+j
      if(index>=position.count)throw Error('Invalid triangle index.')
      indices.push(index+offset)
    }
    if(preserve){
      const path=paths[index]||generatedPath
      surfaces.push({path,start:offset,length:position.count,first,size:indices.length-first})
    }
  }
  const pairs=new Uint8Array(weights.length*4),view=new DataView(pairs.buffer)
  for(let i=0;i<weights.length;i+=2){view.setUint32(i*4,weights[i],true);view.setFloat32(i*4+4,weights[i+1],true)}
  const n=counts.length
  const skeleton='appearance/skeleton/'+name+'.skt'
  if(!preserve)surfaces.push({path:'shader/'+(shader||name+'_vertex')+'.sht',start:0,length:n,first:0,size:indices.length})
  const materials=surfaces.map(s=>s.path),material=materials[0]
  const parts=surfaces.map(({path,start,length,first,size})=>{
    // PIDX and NIDX refer to global arrays. ITL indices are local to this shader.
    const ids=numbers(Array.from({length},(_,i)=>start+i))
    const local=indices.slice(first,first+size).map(i=>i-start)
    return form('PSDT',chunk('NAME',strings([path])),chunk('PIDX',ints(length),ids),chunk('NIDX',ids),
      ...(vertexColors?[chunk('VDCL',new Uint8Array(colors.slice(start*4,(start+length)*4)))]:[]),
      chunk('TXCI',ints(1,2)),form('TCSF',chunk('TCSD',floats(uvs.slice(start*2,(start+length)*2)))),
      form('PRIM',chunk('INFO',ints(1)),chunk('ITL ',ints(size/3),numbers(local))))
  })
  const mgn=form('SKMG',form('0004',
    chunk('INFO',ints(counts.reduce((a,b)=>Math.max(a,b),0),bones.length,1,bones.length,n,weights.length/2,n,parts.length,0),new Uint8Array(8)),
    chunk('SKTM',strings([skeleton])),chunk('XFNM',strings(names)),chunk('POSN',floats(positions)),
    chunk('TWHD',numbers(counts)),chunk('TWDT',pairs),chunk('NORM',floats(normals)),
    ...parts))
  const mesh='appearance/mesh/'+name+'_l0.mgn'
  const generator='appearance/mesh/'+name+'.lmg'
  const appearance='appearance/'+name+'.sat'
  const lmg=form('MLOD',form('0000',chunk('INFO',new Uint8Array([1,0])),chunk('NAME',strings([mesh]))))
  const effect='effect/a_vertcoloronly.eft'
  const events=timeline?.items.get(root)?.swgEvents??[]
  if(!validEvents(events))throw Error('Invalid SWG animation events.')
  const travelNode=timeline?.rootMotion?root:root.children.find(child=>child.userData.swgLocomotion===true)
  if(timeline?.rootMotion){
    const keys=timeline.items.get(root)?.keys
    if(!Object.keys(keys?.position??{}).length&&!Object.keys(keys?.rotation??{}).length)
      throw Error('Key the top-level model position or rotation before using it for locomotion.')
  }
  const clip=timeline&&skeletalClip(bones,translations,rotations,timeline,events,travelNode&&timeline.items.get(travelNode))
  const animation=clip?'animation/'+name+'.ans':undefined
  const controller=animation&&timeline?.loop?{
    table:'animation/'+name+'.lat',hierarchy:'animation/'+name+'.ash'
  }:undefined
  const one=new Uint8Array([1,0])
  const sat=form('SMAT',form('0003',chunk('INFO',ints(1,1),new Uint8Array([controller?1:0])),
    chunk('MSGN',strings([generator])),chunk('SKTI',strings([skeleton,''])),
    ...(controller?[chunk('LATX',one,strings([skeleton.toLowerCase(),controller.table]))]:[])))
  const objects=timeline?.objects?tangibleObjects(name,appearance):undefined
  const manifest={appearance,generator,mesh,skeleton,animation,controller,objects:objects?.info,vertexColors,material,
    materials:preserve?materials:undefined,requires:[...new Set(materials.map(path=>generate&&path===generatedPath?effect:path))],joints:names,vertices:n,triangles:indices.length/3}
  const files:Record<string,Uint8Array>={[appearance]:sat,[generator]:lmg,[mesh]:mgn,[skeleton]:skt,'manifest.json':ascii(JSON.stringify(manifest,null,2))}
  if(generate){
    // MAIN is a little-endian SWG Tag. MATL uses ambient, diffuse, emissive,
    // specular ARGB vectors followed by specular power.
    files[generatedPath]=form('SSHT',form('0001',chunk('NAME',strings([effect])),
      form('MATS',form('0000',chunk('TAG ',ascii('NIAM')),
        chunk('MATL',floats([1,1,1,1, 1,1,1,1, 1,0,0,0, 1,0,0,0, 1]))))))
  }
  if(animation&&clip)files[animation]=clip
  if(controller&&animation){
    const logical='default'
    files[controller.hierarchy]=form('ASHT',form('0002',
      form('STAT',chunk('INFO',strings(['root',logical])))))
    files[controller.table]=form('LATT',form('0000',
      chunk('INFO',strings([controller.hierarchy]),one),
      form('ANIM',chunk('INFO',strings([logical])),
        form('PXAT',form('0000',chunk('INFO',strings([animation])))))))
  }
  return {...files,...objects?.files}
}

export function swgBundle(root:T.Object3D,name:string,shader:string,timeline?:Timeline){
  const files=swgFiles(root,name,shader,timeline)
  const blob=new Blob([new Uint8Array(zipSync(files))],{type:'application/zip'})
  return {name:name+'-swg.zip',blob,manifest:JSON.parse(new TextDecoder().decode(files['manifest.json']))}
}
