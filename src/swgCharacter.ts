import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {sample,type Model,type Project} from './project'
import {bakeBody,bodyMotions} from './character/motion'
import {encodeDds,type Pixels} from './dds'
import {treCrc} from './tre'
import {checkNativePaths} from './npc/validation'
import {characterPoints,writeSkeletalPoints,type SkeletalPoint} from './npc/skeletalPoints'
import {fitMobileCollision,originalMobileCollision,setMobileCollision,type MobileCollision} from './npc/skeletalCollision'
import {prepareSkeletalDetails,skeletalDetails,type Piece} from './npc/skeletalDetails'
import {fitClothing} from './npc/fitClothing'
import {triangleList,writeZones,validateZones,type ClothingMask} from './npc/clothing'
import type {TreLibrary} from './npc/treLibrary'
import {animationTransforms,ascii,chunk,floats,form,ints,join,numbers,strings} from './swg'

// Playable character export. The rig is normalized once, to metres with unit joint
// scale, and both the SWG files and the game GLB are written from that one copy.

export const roles=[
  {id:'idle',label:'Idle',match:/idle|stand|breath/i},
  {id:'walk',label:'Walk',match:/walk/i},
  {id:'run',label:'Run',match:/run|jog|sprint/i},
  {id:'talk',label:'Talk',match:/talk|convers|speak/i},
  {id:'wave',label:'Wave',match:/wave|greet|hello/i},
  {id:'dance',label:'Dance',match:/danc/i},
  {id:'combat_idle',label:'Combat stance',match:/(combat|fight|battle).*(idle|stance|ready)|stance/i},
  {id:'attack',label:'Attack',match:/attack|punch_?combo|slash|jab|kick|strike/i},
  {id:'hit',label:'Take a hit',match:/hit|reaction|hurt|flinch/i},
  {id:'death',label:'Death',match:/dead|death|die|dying/i},
] as const
export type RoleId=typeof roles[number]['id']
export type Motions=Partial<Record<RoleId,string>>
export type Source={id:string,label:string}
const looping=new Set<string>(['idle','walk','run','talk','dance','combat_idle'])
const fallback:Motions={idle:'idle',walk:'walk',run:'run'}

/** The clips saved in a GLB. A scene keeps only the first of them on its timeline. */
export async function readClips(source?:string){
  if(!source)return
  const gltf=await new GLTFLoader().parseAsync(await (await fetch(source)).arrayBuffer(),'')
  return gltf.animations.length?gltf:undefined
}
type Clips=Awaited<ReturnType<typeof readClips>>

/** Everything a role can play, and a first guess for each role by name. */
export function planMotions(clips:Clips,model:Model,doc:Project){
  const file=(clips?.animations??[]).map((clip,i)=>({id:'clip:'+i,label:clip.name||'Clip '+(i+1)}))
  const keyed=model.entries.some(entry=>entry.type==='bone'&&Object.values(doc.items[entry.id].keys).some(track=>track&&Object.keys(track).length>1))
  const made=bodyMotions.filter(m=>m.seconds).map(m=>({id:'made:'+m.id,label:m.label+' (SWG Tools)'}))
  const sources:Source[]=[...file,...(keyed?[{id:'timeline',label:'Timeline'}]:[]),...made]
  const motions:Motions={},used=new Set<string>()
  // Exact names win over partial ones. A combat idle must not become the idle.
  const claim=(role:RoleId,found?:Source)=>{if(found&&!motions[role]){motions[role]=found.id;used.add(found.id)}}
  for(const {id} of roles)claim(id,file.find(s=>s.label.toLowerCase()===id))
  for(const id of ['combat_idle','death','hit','attack','wave','dance','talk','run','walk','idle'] as const)
    claim(id,file.find(s=>!used.has(s.id)&&roles.find(r=>r.id===id)!.match.test(s.label)))
  if(file.length<2&&keyed)motions.idle='timeline'
  for(const [role,id] of Object.entries(fallback))motions[role as RoleId]??='made:'+id
  return {sources,motions}
}

type Joint={name:string,parent:number,position:T.Vector3,rotation:T.Quaternion}
type Motion={id:string,loop:boolean,frames:number,speed:number,positions:Float32Array[],rotations:Float32Array[]}
type Surface={name:string,positions:number[],normals:number[],uvs:number[],joints:number[],weights:number[],indices:number[],mask?:ClothingMask,image?:Pixels[],cutout:boolean,material:T.MeshStandardMaterial}
export type GameCharacter={joints:Joint[],motions:Motion[],surfaces:Surface[],height:number,levels?:number,hardpoints?:SkeletalPoint[],collision?:MobileCollision}
export type SkeletalOptions={clothing?:string,levels?:number,hardpoints?:'auto'|'none',collision?:'auto'|'inherit',library?:TreLibrary}

const fps=30
const position=new T.Vector3(),turn=new T.Quaternion(),size=new T.Vector3()
function rigid(matrix:T.Matrix4,factor=1){
  matrix.decompose(position,turn,size)
  const mean=(size.x+size.y+size.z)/3
  if(!(mean>1e-9)||Math.max(...size.toArray().map(s=>Math.abs(s/mean-1)))>.02)
    throw Error('This rig has stretched or mirrored bones. Apply its scale in Blender, then import it again.')
  return {matrix:new T.Matrix4().compose(position.clone().multiplyScalar(factor),turn.clone(),new T.Vector3(1,1,1)),scale:mean}
}

export async function gameCharacter(model:Model,doc:Project,clips:Clips,motions:Motions,options:SkeletalOptions={}):Promise<GameCharacter>{
  const {root}=model
  const levels=options.levels??1
  await prepareSkeletalDetails(levels)
  root.updateWorldMatrix(true,true)
  const meshes:T.Mesh[]=[]
  root.traverseVisible(o=>{if(o instanceof T.Mesh&&!o.userData.helper)meshes.push(o)})
  const skins=meshes.filter(m=>m instanceof T.SkinnedMesh)
  if(!skins.length)throw Error('This model has no skeleton. Use Auto-rig first.')

  // Joints, with parents before children. All meshes share the first mesh's bind space.
  const bones:T.Bone[]=[],binds=new Map<T.Bone,T.Matrix4>(),fixes=new Map<T.SkinnedMesh,T.Matrix4>()
  for(const mesh of skins){
    const {skeleton}=mesh,shared=skeleton.bones.findIndex(b=>binds.has(b))
    const fix=shared<0?new T.Matrix4():binds.get(skeleton.bones[shared])!.clone().multiply(skeleton.boneInverses[shared])
    fixes.set(mesh,fix)
    skeleton.bones.forEach((bone,i)=>{if(!binds.has(bone))binds.set(bone,fix.clone().multiply(skeleton.boneInverses[i].clone().invert()))})
  }
  const visit=(o:T.Object3D)=>{if(o instanceof T.Bone&&binds.has(o))bones.push(o);o.children.forEach(visit)}
  visit(root)
  if(!bones.length)throw Error('The skin does not reference any bones in this model.')
  if(bones.length>250)throw Error('Use a rig with at most 250 bones.')
  const owner=(o:T.Object3D|null):number=>{for(let p=o;p;p=p.parent){const i=bones.indexOf(p as T.Bone);if(i>=0)return i}return -1}
  const parents=bones.map(b=>owner(b.parent)),several=parents.filter(p=>p<0).length>1

  // Scale on the armature or the model moves into the vertices.
  const frame=(o:T.Object3D)=>{
    o.updateMatrix()
    return new T.Matrix4().compose(o.position,o.quaternion,new T.Vector3(1,1,1)).invert().multiply(o.matrix)
  }
  const home=frame(root),posed=(b:T.Object3D,local:(o:T.Object3D)=>T.Matrix4)=>{
    const chain:T.Object3D[]=[]
    for(let o:T.Object3D|null=b;o&&o!==root;o=o.parent)chain.push(o)
    return chain.reduceRight((m,o)=>m.multiply(local(o)),home.clone())
  }
  const still=(o:T.Object3D)=>new T.Matrix4().compose(o.position,o.quaternion,o.scale)
  const factor=rigid(posed(bones[0],still)).scale/rigid(binds.get(bones[0])!).scale
  const global=bones.map(b=>rigid(binds.get(b)!,factor).matrix)
  const taken=new Set<string>(several?['root']:[])
  const joints:Joint[]=bones.map((bone,i)=>{
    let name=(bone.name||'joint_'+i).replace(/[^a-zA-Z0-9_]+/g,'_').slice(0,56),n=1
    while(taken.has(name.toLowerCase()))name=name.replace(/_\d+$/,'')+'_'+n++
    taken.add(name.toLowerCase())
    const local=parents[i]<0?global[i]:global[parents[i]].clone().invert().multiply(global[i])
    local.decompose(position,turn,size)
    return {name,parent:parents[i]+Number(several),position:position.clone(),rotation:turn.clone()}
  })
  if(several)joints.unshift({name:'root',parent:-1,position:new T.Vector3(),rotation:new T.Quaternion()})

  // Motions. Every source ends up as one local pose per joint and frame.
  const record=(id:string,frames:number,at:(frame:number)=>T.Matrix4[],known=0):Motion=>{
    const positions=joints.map(()=>new Float32Array((frames+1)*3)),rotations=joints.map(()=>new Float32Array((frames+1)*4))
    const last=joints.map(()=>new T.Quaternion()),feet=bones.flatMap((b,i)=>/toe_?base|foot|ankle|toes?$/i.test(b.name)?[i]:[]),path=feet.map(()=>[] as T.Vector3[])
    const lift=Number(several),travel:T.Vector3[]=[]
    for(let f=0;f<=frames;f++){
      const world=at(f).map(m=>rigid(m).matrix)
      if(several)last[0].toArray(rotations[0],f*4)
      world.forEach((m,i)=>{
        const local=parents[i]<0?m:world[parents[i]].clone().invert().multiply(m),j=i+lift
        local.decompose(position,turn,size)
        if(f&&turn.dot(last[j])<0)turn.set(-turn.x,-turn.y,-turn.z,-turn.w)
        last[j].copy(turn)
        position.toArray(positions[j],f*3)
        turn.toArray(rotations[j],f*4)
      })
      feet.forEach((i,k)=>path[k].push(new T.Vector3().setFromMatrixPosition(world[i])))
      const lead=parents.findIndex(p=>p<0)
      travel.push(new T.Vector3().setFromMatrixPosition(world[lead]))
    }
    let speed=known
    if(id==='idle'||id==='combat_idle')speed=0
    if(id==='walk'||id==='run'){
      // The game moves the character. Travel inside the clip becomes its speed.
      const drift=travel.at(-1)!.clone().sub(travel[0]).setY(0),seconds=frames/fps
      if(drift.length()>.25){
        speed=drift.length()/seconds
        joints.forEach((joint,j)=>{
          if(joint.parent>=0&&!(several&&joint.parent===0)||several&&j===0)return
          for(let f=0;f<=frames;f++){positions[j][f*3]-=drift.x*f/frames;positions[j][f*3+2]-=drift.z*f/frames}
        })
      }else if(!speed){
        const planted=path.flatMap(points=>{
          const ys=points.map(p=>p.y),low=Math.min(...ys),line=low+(Math.max(...ys)-low)*.2
          return points.slice(1).flatMap((p,i)=>(p.y+points[i].y)/2<line?[Math.hypot(p.x-points[i].x,p.z-points[i].z)*fps]:[])
        }).sort((a,b)=>a-b)
        speed=planted[planted.length>>1]??0
      }
      speed=T.MathUtils.clamp(speed||(id==='run'?5:1.4),.3,12)
    }
    return {id,loop:looping.has(id),frames,speed,positions,rotations}
  }
  const built:Motion[]=[],hold=()=>posedNow
  const posedNow=bones.map(b=>posed(b,still))
  // Native SWG bipeds use compact names (all_b.skt) and a root at the
  // pelvis. Retarget on a copy so the character's chosen mappings win.
  const aliases:Record<string,string>={}
  const names=model.entries.filter(e=>e.type==='bone').map(e=>e.initial.name)
  if(names.some(n=>/^l_?thigh$/i.test(n))&&names.some(n=>/^r_?thigh$/i.test(n))){
    const assign=(role:string,pattern:RegExp)=>{
      const name=names.find(n=>pattern.test(n))
      if(name)aliases['body.'+role]=name
    }
    assign('hips',/^root$/i)
    for(const side of ['left','right']){
      for(const [part,match] of Object.entries({UpperArm:'arm[0-9]*',LowerArm:'(forearm|fourarm)',Hand:'(wrist|hand)',UpperLeg:'thigh',LowerLeg:'shin',Foot:'(ankle|foot)'}))
        assign(side+part,new RegExp('^'+side[0]+'_?'+match+'$','i'))
    }
  }
  // Imported quadrupeds have neither humanoid arms nor matching GLB clips.
  // Preserve each limb's rest axes and rotate its subtree around the world
  // lateral axis. An explicit clip or edited timeline always takes priority.
  const legRoots=[/^(flshoulder|l_shoulder)$/i,/^(frshoulder|r_shoulder)$/i,/^(lhip|l_thigh)$/i,/^(rhip|r_thigh)$/i]
    .map(pattern=>bones.findIndex(b=>pattern.test(b.name)))
  const quadruped=legRoots.every(i=>i>=0)&&bones.some(b=>/frnt_?ankle/i.test(b.name))
  function gait(id:string,key:string){
    const running=key==='run',idle=key==='idle'
    const frames=idle?90:running?21:36
    const members=bones.map((_,i)=>{
      for(let j=i;j>=0;j=parents[j])if(legRoots.includes(j))return legRoots.indexOf(j)
      return -1
    })
    const pivots=legRoots.map(i=>new T.Vector3().setFromMatrixPosition(posedNow[i]))
    const stride=Math.min(...pivots.map(v=>Math.abs(v.y)))||1
    return record(id,frames,f=>{
      const cycle=f/frames*Math.PI*2
      const transforms=pivots.map((p,i)=>{
        const phase=cycle+(running?[0,Math.PI,Math.PI,0]:[0,Math.PI,Math.PI*1.5,Math.PI*.5])[i]
        const angle=idle?0:Math.sin(phase)*(running?.42:.24)
        return new T.Matrix4().makeTranslation(p.x,p.y,p.z).multiply(new T.Matrix4().makeRotationX(angle))
          .multiply(new T.Matrix4().makeTranslation(-p.x,-p.y,-p.z))
      })
      return posedNow.map((pose,i)=>{
        const m=pose.clone(),leg=members[i]
        if(leg>=0)m.premultiply(transforms[leg])
        if(leg<0&&/^(neck|head|spine\d*)$/i.test(bones[i].name))m.elements[13]+=.007*stride*Math.sin(cycle)
        return m
      })
    },idle?0:(running?2.3:1.2)*stride*fps/frames)
  }
  for(const {id} of roles){
    const choice=motions[id]
    if(!choice)continue
    const [kind,key]=choice.split(':')
    if(kind==='clip'){
      const clip=clips!.animations[Number(key)],scene=clips!.scene
      const twins=bones.map(b=>scene.getObjectByName(b.name))
      if(twins.some(b=>!b))throw Error('The motions in this file belong to another skeleton.')
      const mixer=new T.AnimationMixer(scene)
      mixer.clipAction(clip).setLoop(T.LoopOnce,1).play().clampWhenFinished=true
      const known=Number(clip.userData?.speed)
      built.push(record(id,Math.max(1,Math.round(clip.duration*fps)),f=>{
        mixer.setTime(Math.min(clip.duration,f/fps))
        scene.updateMatrixWorld(true)
        return twins.map(b=>home.clone().multiply(b!.matrixWorld))
      },known>0&&known<20?known:0))
      mixer.stopAllAction()
      mixer.uncacheRoot(scene)
      continue
    }
    let items=doc.items,end=0,rate=doc.fps
    if(kind==='made'){
      if(quadruped&&['idle','walk','run'].includes(key)){
        built.push(gait(id,key))
        continue
      }
      const motion=bodyMotions.find(m=>m.id===key)!
      const blank=Object.fromEntries(Object.entries(doc.items).map(([k,item])=>[k,{...item,keys:{}}]))
      const rig=blank[model.entries[0].id]
      rig.mappings={...aliases,...rig.mappings}
      try{
        const baked=bakeBody(model,{...doc,fps,items:blank},motion,1)
        items=baked.items;end=baked.end;rate=fps
      }catch{
        // A rig without a human body can still stand and glide.
        built.push(record(id,1,hold))
        continue
      }
    }else end=model.entries.filter(e=>e.type==='bone').reduce((n,e)=>Object.values(items[e.id].keys).reduce((m,track)=>Object.keys(track??{}).reduce((k,f)=>Math.max(k,+f),m),n),1)
    const entries=new Map(model.entries.map(e=>[e.object,items[e.id]]))
    built.push(record(id,Math.max(1,Math.round(end/rate*fps)),f=>bones.map(b=>posed(b,o=>{
      const item=entries.get(o)
      if(!item)return still(o)
      const time=Math.min(end,f/fps*rate),[x,y,z]=sample(item,'rotation',time).map(T.MathUtils.degToRad)
      return new T.Matrix4().compose(new T.Vector3(...sample(item,'position',time)),new T.Quaternion().setFromEuler(new T.Euler(x,y,z,o.rotation.order)),new T.Vector3(...sample(item,'scale',time)))
    }))))
  }

  // Surfaces, one per material.
  const surfaces:Surface[]=[],byMaterial=new Map<string,Surface>(),corner=new T.Vector3(),uv=new T.Vector2()
  let top=0,bottom=1/0
  for(const mesh of meshes){
    const skinned=mesh instanceof T.SkinnedMesh,carrier=owner(mesh)
    if(!skinned&&carrier<0)continue
    const {geometry:g}=mesh,{normal,skinIndex,skinWeight,color}=g.attributes
    if(!normal)g.computeVertexNormals()
    const map=skinned?mesh.skeleton.bones.map(b=>bones.indexOf(b)):[]
    // A part parented to a bone, such as a badge, follows that bone rigidly.
    const place=skinned?fixes.get(mesh)!.clone().multiply(mesh.bindMatrix):
      binds.get(bones[carrier])!.clone().multiply(new T.Matrix4().copy(bones[carrier].matrixWorld).invert()).multiply(mesh.matrixWorld)
    const flat=new T.Matrix3().getNormalMatrix(place),mirrored=place.determinant()<0
    const baseNormal=new T.Vector3(),delta=new T.Vector3(),morphs=g.morphAttributes.normal??[]
    const original=model.original.get(mesh)??mesh.material
    const materials=[original].flat(),groups=Array.isArray(original)?g.groups:[{start:0,count:1/0,materialIndex:0}]
    for(const group of groups){
      const material=materials[group.materialIndex??0] as T.MeshStandardMaterial
      if(!material||material.visible===false)continue
      const texture=material.map?.image?material.map:undefined
      const bare=!texture&&color?colorAtlas(g,material):undefined
      const native=options.clothing?undefined:mesh.userData.swgClothing as ClothingMask|undefined
      if(native){
        validateZones(native.table)
        if(!Array.isArray(native.triangles)||native.triangles.length*3!==(g.index?.count??g.attributes.position.count))
          throw Error('The topology changed. Refit clothing zones in Game details before packaging.')
      }
      const key=bare||native?mesh.uuid+':'+group.start:material.uuid
      let surface=byMaterial.get(key)
      if(!surface){
        const cutout=!!texture&&(material.alphaTest>0||material.transparent)
        surface={name:material.name,positions:[],normals:[],uvs:[],joints:[],weights:[],indices:[],mask:native?{table:native.table,triangles:[]}:undefined,image:bare?.levels??mips(texture,material,cutout),cutout,material}
        byMaterial.set(key,surface)
        surfaces.push(surface)
      }
      const count=g.index?.count??g.attributes.position.count,end=Math.min(count,group.start+group.count)
      const local=new Map<number,number>(),coords=texture?.channel===1?g.attributes.uv1:g.attributes.uv
      if(texture&&!coords)throw Error('“'+(mesh.name||'A mesh')+'” has a texture but no UV layout.')
      texture?.updateMatrix()
      const vertex=(v:number)=>{
        const known=local.get(v)
        if(known!==undefined)return known
        const id=surface.positions.length/3
        local.set(v,id)
        // Mesh applies current morph positions without applying skinning.
        // Do the same for normal deltas before writing the bind-space mesh.
        T.Mesh.prototype.getVertexPosition.call(mesh,v,corner)
        corner.applyMatrix4(place).multiplyScalar(factor)
        top=Math.max(top,corner.y);bottom=Math.min(bottom,corner.y)
        surface.positions.push(...corner.toArray())
        baseNormal.fromBufferAttribute(g.attributes.normal,v)
        corner.copy(baseNormal)
        for(let i=0;i<morphs.length;i++){
          const weight=mesh.morphTargetInfluences?.[i]
          if(!weight)continue
          delta.fromBufferAttribute(morphs[i] as T.BufferAttribute,v)
          if(!g.morphTargetsRelative)delta.sub(baseNormal)
          corner.addScaledVector(delta,weight)
        }
        surface.normals.push(...corner.applyNormalMatrix(flat).toArray())
        if(bare)uv.set(...bare.uv(v))
        else if(coords){
          uv.fromBufferAttribute(coords as T.BufferAttribute,v)
          if(texture){uv.applyMatrix3(texture.matrix);if(texture.flipY)uv.y=1-uv.y}
        }else uv.set(.5,.5)
        surface.uvs.push(uv.x,uv.y)
        const weights=new Map<number,number>()
        if(skinned)for(let k=0;k<4;k++){
          const w=skinWeight.getComponent(v,k),joint=map[skinIndex.getComponent(v,k)]
          if(w>0&&joint!==undefined&&joint>=0)weights.set(joint,(weights.get(joint)??0)+w)
        }else weights.set(carrier,1)
        if(!weights.size)weights.set(0,1)
        // Traces of weight cost file space and move nothing visible.
        const list=[...weights].sort((a,b)=>b[1]-a[1]).filter(([,w],k)=>!k||w>.01),sum=list.reduce((n,[,w])=>n+w,0)
        for(let k=0;k<4;k++){surface.joints.push(list[k]?list[k][0]+Number(several):0);surface.weights.push(list[k]?list[k][1]/sum:0)}
        return id
      }
      const first=surface.indices.length
      for(let i=group.start;i+2<end;i+=3){
        const [a,b,c]=[0,1,2].map(k=>vertex(g.index?.getX(i+k)??i+k))
        if(a!==b&&b!==c&&a!==c){
          surface.indices.push(a,...(mirrored?[c,b]:[b,c]))
          if(native)surface.mask!.triangles.push(native.triangles[i/3])
        }
      }
      if(material.side===T.DoubleSide&&open(surface,first))backfaces(surface,first)
    }
  }
  const solid=surfaces.filter(s=>s.indices.length)
  if(!solid.length)throw Error('This model has no visible geometry on its skeleton.')
  if(solid.some(s=>s.positions.length/3>65000))throw Error('Use at most 65,000 vertices per material. Reduce the model first.')
  const source=doc.assets.find(a=>a.id===model.entries[0].id)?.npcSource
  if(options.clothing && options.clothing!=='off'){
    if(!options.library)throw Error('Connect your client TREs before fitting clothing zones.')
    await fitClothing(solid,options.library,options.clothing)
  }
  const hardpoints=options.hardpoints==='auto' ? await characterPoints(root,joints.map(j=>j.name),factor,source,options.library) : undefined
  const collision=options.collision==='auto' ? fitMobileCollision(solid) : undefined
  if(collision && source){
    const native=await originalMobileCollision(source,options.library)
    for(const [key,value] of Object.entries(native))collision[key as keyof MobileCollision]=value*factor
  }
  return {joints,motions:built,surfaces:solid,height:top-Math.min(0,bottom),levels,hardpoints,collision}
}

/** Thin cloth and hair need a back side. The game draws front faces only. */
function open(s:Surface,first:number){
  const ids=new Map<string,number>(),edges=new Map<string,number>()
  const weld=(v:number)=>{
    const key=[0,1,2].map(k=>Math.round(s.positions[v*3+k]*1e4)).join()
    if(!ids.has(key))ids.set(key,ids.size)
    return ids.get(key)!
  }
  for(let i=first;i<s.indices.length;i+=3)for(let k=0;k<3;k++){
    const a=weld(s.indices[i+k]),b=weld(s.indices[i+(k+1)%3]),key=a<b?a+'_'+b:b+'_'+a
    edges.set(key,(edges.get(key)??0)+1)
  }
  let loose=0
  edges.forEach(n=>{if(n===1)loose++})
  return loose>edges.size*.02
}
function backfaces(s:Surface,first:number){
  const twins=new Map<number,number>(),end=s.indices.length
  const twin=(v:number)=>{
    if(!twins.has(v)){
      twins.set(v,s.positions.length/3)
      s.positions.push(...s.positions.slice(v*3,v*3+3));s.normals.push(...s.normals.slice(v*3,v*3+3).map(n=>-n));s.uvs.push(...s.uvs.slice(v*2,v*2+2))
      s.joints.push(...s.joints.slice(v*4,v*4+4));s.weights.push(...s.weights.slice(v*4,v*4+4))
    }
    return twins.get(v)!
  }
  for(let i=first;i<end;i+=3){
    s.indices.push(twin(s.indices[i]),twin(s.indices[i+2]),twin(s.indices[i+1]))
    if(s.mask)s.mask.triangles.push(s.mask.triangles[i/3])
  }
}

function levels(draw:(context:OffscreenCanvasRenderingContext2D,width:number,height:number)=>void,width:number,height:number){
  let canvas=new OffscreenCanvas(width,height)
  draw(canvas.getContext('2d',{willReadFrequently:true})!,width,height)
  const out:Pixels[]=[]
  for(;;){
    out.push({data:canvas.getContext('2d')!.getImageData(0,0,canvas.width,canvas.height).data,width:canvas.width,height:canvas.height})
    if(canvas.width===1&&canvas.height===1)return out
    const next=new OffscreenCanvas(Math.max(1,canvas.width>>1),Math.max(1,canvas.height>>1)),context=next.getContext('2d',{willReadFrequently:true})!
    context.imageSmoothingQuality='high'
    context.drawImage(canvas,0,0,next.width,next.height)
    canvas=next
  }
}
export function mips(texture:T.Texture|undefined,material:T.MeshStandardMaterial,cutout:boolean){
  const tint=material.color?.getStyle()??'#fff'
  if(!texture)return levels((c,w,h)=>{c.fillStyle=tint;c.fillRect(0,0,w,h)},4,4)
  const image=texture.image as CanvasImageSource&{width:number,height:number}
  const fit=(n:number)=>Math.min(2048,Math.max(4,2**Math.round(Math.log2(n))))
  const out=levels((c,w,h)=>{
    c.imageSmoothingQuality='high'
    if(!cutout){c.fillStyle='#777';c.fillRect(0,0,w,h)}
    c.drawImage(image,0,0,w,h)
    if(material.color?.getHex()!==0xffffff){
      c.globalCompositeOperation='multiply';c.fillStyle=tint;c.fillRect(0,0,w,h)
      if(cutout){c.globalCompositeOperation='destination-in';c.drawImage(image,0,0,w,h)}
      c.globalCompositeOperation='source-over'
    }
  },fit(image.width),fit(image.height))
  // Clear pixels turn black on a canvas. Give them the average color so edges have no dark rim.
  if(cutout)for(const {data} of out){
    const sum=[0,0,0];let n=0
    for(let i=0;i<data.length;i+=4)if(data[i+3]>127){for(let k=0;k<3;k++)sum[k]+=data[i+k];n++}
    if(n)for(let i=0;i<data.length;i+=4)if(data[i+3]<8)for(let k=0;k<3;k++)data[i+k]=sum[k]/n
  }
  return out
}
/** Flat vertex colors become small cells of one texture. */
function colorAtlas(g:T.BufferGeometry,material:T.MeshStandardMaterial){
  const {color}=g.attributes,c=new T.Color(),cells=new Map<string,number>()
  let keys:string[]=[]
  for(const step of [1,8,16,32,64]){
    cells.clear()
    keys=Array.from({length:color.count},(_,i)=>{
      const key='#'+c.fromBufferAttribute(color as T.BufferAttribute,i).multiply(material.color).getHexString().match(/../g)!
        .map(p=>Math.min(255,Math.round(parseInt(p,16)/step)*step).toString(16).padStart(2,'0')).join('')
      if(!cells.has(key))cells.set(key,cells.size)
      return key
    })
    if(cells.size<=256)break
  }
  return {levels:levels(context=>cells.forEach((n,key)=>{context.fillStyle=key;context.fillRect(n%16*8,(n>>4)*8,8,8)}),128,128),
    uv:(v:number):[number,number]=>{const n=cells.get(keys[v])!;return [(n%16+.5)/16,((n>>4)+.5)/16]}}
}

// ---- SWG files

const short=(n:number)=>new Uint8Array([n&255,n>>8])
const real='appearance/animation/'
/** Emote and combat names the game already sends, so its own commands find these motions. */
const commands:Partial<Record<RoleId,string[]>>={
  talk:['talk','conversation_1','conversation_2','explain'],
  wave:['wave','wave1','wave2','wave_hail','greet','goodbye'],
  dance:['dance','dance_lyrical','celebrate','celebrate1'],
  attack:['attack','attack_light','attack_heavy','attack_special_1','ranged_weapon_melee_attack',
    ...['high','mid','low'].flatMap(h=>['left','center','right'].flatMap(s=>[0,1,2].map(n=>['attack',h,s,n].join('_'))))],
  hit:['hit','get_hit_light','get_hit_medium',
    ...['light','medium'].flatMap(p=>['high','mid','low'].flatMap(h=>['left','center','right'].map(s=>['get_hit',p,h,s].join('_'))))],
  death:['death','he_dies'],
}

// The game mirrors X, so a rotation keeps its X part and flips Y and Z.
const mirror=(q:T.Quaternion)=>new T.Quaternion(q.x,-q.y,-q.z,q.w)
function clipFile(joints:Joint[],motion:Motion,only?:number){
  const {positions,rotations}=motion,end=only===undefined?motion.frames:1
  // SpeedSkeletalAnimation picks the idle by zero cycle distance. A reused
  // source clip can carry speed metadata even for the standing role.
  const speed=only===undefined&&motion.id!=='idle'&&motion.id!=='combat_idle'?motion.speed:0
  // KFAT frame counts are 32-bit, but LOCT stores each frame as signed int16.
  if(speed&&end>32767)throw Error('Shorten the '+motion.id+' locomotion clip to 32,767 frames or fewer.')
  const at=(f:number)=>only??f
  const channels:Uint8Array[]=[],lines:Uint8Array[]=[],staticTurns=[1,0,0,0],staticMoves=[0]
  const keys=(tag:string,width:number,value:(f:number)=>number[])=>{
    const data=new Uint8Array((end+1)*(width+1)*4),view=new DataView(data.buffer)
    for(let f=0;f<=end;f++){
      view.setInt32(f*(width+1)*4,f,true)
      value(f).forEach((v,i)=>view.setFloat32(f*(width+1)*4+4+i*4,v,true))
    }
    return chunk(tag,ints(end+1),data)
  }
  const transforms=animationTransforms(joints,(joint,j)=>{
    const rest=mirror(joint.rotation).invert(),turns=Array.from({length:end+1},(_,f)=>{
      const q=mirror(new T.Quaternion().fromArray(rotations[j],at(f)*4)).multiply(rest).normalize()
      return [q.w,q.x,q.y,q.z]
    })
    for(let f=0;f<=end;f++)if(turns[f].reduce((n,v,k)=>n+v*(f?turns[f-1][k]:turns[0][k]),0)<0)turns[f]=turns[f].map(v=>-v)
    let moving=0,index=0
    if(turns.some(q=>q.some((v,k)=>Math.abs(v-turns[0][k])>1e-5))){
      moving=1;index=channels.length
      channels.push(keys('QCHN',4,f=>turns[f]))
    }else if(turns[0].slice(1).some(v=>Math.abs(v)>1e-6)){index=staticTurns.length/4;staticTurns.push(...turns[0])}
    let mask=0
    const slots=[0,1,2].map(axis=>{
      const sign=axis?1:-1,value=(f:number)=>sign*(positions[j][at(f)*3+axis]-joint.position.getComponent(axis))
      if(Array.from({length:end+1},(_,f)=>value(f)).some(v=>Math.abs(v-value(0))>1e-5)){
        mask|=8<<axis
        lines.push(keys('CHNL',1,f=>[value(f)]))
        return lines.length-1
      }
      if(Math.abs(value(0))<1e-6)return 0
      staticMoves.push(value(0))
      return staticMoves.length-1
    })
    return join(new Uint8Array([moving]),ints(index,mask,...slots))
  })
  // Travel per cycle picks and blends walk and run by speed. It never moves the actor here.
  const travel=new Uint8Array(28),view=new DataView(travel.buffer)
  view.setInt16(14,end,true)
  view.setFloat32(24,speed*end/fps,true)
  return form('KFAT',form('0003',
    chunk('INFO',floats([fps]),ints(end,joints.length,channels.length,staticTurns.length/4,lines.length,staticMoves.length)),
    transforms,...(channels.length?[form('AROT',...channels)]:[]),chunk('SROT',floats(staticTurns)),
    ...(lines.length?[form('ATRN',...lines)]:[]),chunk('STRN',floats(staticMoves)),
    ...(speed?[chunk('LOCT',floats([speed]),short(2),travel)]:[])))
}

/** A creature template with the fields in the order the Pre-CU compiler writes them. */
function mobileTemplate(name:string,appearance:string,cdf?:string){
  const base='object/mobile/shared_mobile.iff'
  const none=new Uint8Array([0]),scalar=new Uint8Array([0,32]),empty=new Uint8Array([1,0,0,0,0]),pair=join(new Uint8Array([2,0,0,0]),scalar,scalar)
  const number=(value:Uint8Array)=>join(new Uint8Array([1,32]),value)
  const both=(a:number,b:number)=>join(new Uint8Array([2,0,0,0]),number(floats([a])),number(floats([b])))
  const text=(value:string)=>join(new Uint8Array([1]),strings([value]))
  const id=(key:string)=>join(new Uint8Array([1,1]),strings([table(name)]),new Uint8Array([1]),strings([key]))
  const template=(tag:string,version:string,fields:[string,Uint8Array][],...parent:Uint8Array[])=>form(tag,form('DERV',chunk('XXXX',strings([base]))),
    form(version,chunk('PCNT',ints(fields.length)),...fields.map(([key,value])=>chunk('XXXX',strings([key]),value))),...parent)
  const all=(value:Uint8Array,...keys:string[])=>keys.map(key=>[key,value] as [string,Uint8Array])
  return template('SCOT','0012',[
    ...all(scalar,'gender','niche','species','race'),['acceleration',both(6,2)],['speed',pair],['turnRate',both(90,180)],['animationMapFilename',none],
    ...all(scalar,'slopeModAngle','slopeModPercent','waterModPercent','stepHeight','collisionHeight','collisionRadius'),['movementDatatable',none],
    ['postureAlignToTerrain',new Uint8Array(19).fill(0).map((_,i)=>i===0?15:0)],
    ...all(scalar,'swimHeight','warpTolerance','collisionOffsetX','collisionOffsetZ','collisionLength'),
  ],template('STOT','0007',[
    ...all(empty,'paletteColorCustomizationVariables','rangedIntCustomizationVariables','constStringCustomizationVariables','socketDestinations'),
    ...all(none,'structureFootprintFileName','useStructureFootprintOutline','targetable'),
  ],template('SHOT','0007',[
    ['objectName',id('name')],['detailedDescription',id('description')],['lookAtText',none],['snapToTerrain',none],...all(scalar,'containerType','containerVolumeLimit'),
    ...all(none,'tintPalette','slotDescriptorFilename','arrangementDescriptorFilename'),['appearanceFilename',text(appearance)],
    ['portalLayoutFilename',none],['clientDataFile',cdf?text(cdf):none],
    ...all(scalar,'collisionMaterialFlags','collisionMaterialPassFlags','collisionMaterialBlockFlags','collisionActionFlags','collisionActionPassFlags','collisionActionBlockFlags','scale'),
    ['gameObjectType',number(ints(0x401))],['sendToClient',none],
    ...all(scalar,'scaleThresholdBeforeExtentTest','clearFloraRadius','surfaceType','noBuildRadius'),['onlyVisibleInTools',none],
  ])))
}
const table=(name:string)=>'studio_'+name
function stringTable(entries:Record<string,string>){
  const list=Object.entries(entries)
  return join(new Uint8Array([0xcd,0xab,0,0,1]),ints(list.length+1,list.length),
    ...list.map(([,value],i)=>{
      const wide=new Uint8Array(value.length*2),view=new DataView(wide.buffer)
      for(let k=0;k<value.length;k++)view.setUint16(k*2,value.charCodeAt(k),true)
      return join(ints(i+1,-1,value.length),wide)
    }),...list.map(([key],i)=>join(ints(i+1,key.length),ascii(key))))
}

/** Clients refuse larger files: 1 MB for a skinned mesh, 2 MB for a texture. */
const meshLimit=1_000_000,textureLimit=2_000_000

/** One skinned mesh. Seams share their points and normals, so only the texture coordinates repeat. */
export function meshFile(pieces:Piece[],joints:Joint[],skeleton:string,hardpoints:Uint8Array){
  const points:number[]=[],normals:number[]=[],counts:number[]=[],influences:number[]=[]
  const pointIds=new Map<string,number>(),normalIds=new Map<string,number>()
  const zones=writeZones(pieces[0].mask?.table)
  const parts=pieces.map(({shader,surface:s,indices,mask})=>{
    const local=new Map<number,number>(),position:number[]=[],direction:number[]=[],uvs:number[]=[]
    const corners=indices.map(v=>{
      const known=local.get(v)
      if(known!==undefined)return known
      const p=s.positions.slice(v*3,v*3+3),n=s.normals.slice(v*3,v*3+3)
      const bones=[0,1,2,3].filter(k=>s.weights[v*4+k]>0).flatMap(k=>[s.joints[v*4+k],s.weights[v*4+k]])
      const pointKey=[...p.map(c=>Math.round(c*1e5)),...bones.map((w,k)=>k%2?Math.round(w*1e3):w)].join(),normalKey=n.map(c=>Math.round(c*500)).join()
      let point=pointIds.get(pointKey),normal=normalIds.get(normalKey)
      if(point===undefined){
        pointIds.set(pointKey,point=pointIds.size)
        points.push(-p[0],p[1],p[2])
        counts.push(bones.length/2)
        for(const value of bones)influences.push(value)
      }
      if(normal===undefined){normalIds.set(normalKey,normal=normalIds.size);normals.push(-n[0],n[1],n[2])}
      position.push(point);direction.push(normal);uvs.push(s.uvs[v*2],s.uvs[v*2+1])
      local.set(v,local.size)
      return local.size-1
    })
    return form('PSDT',chunk('NAME',strings([shader])),chunk('PIDX',ints(position.length),numbers(position)),chunk('NIDX',numbers(direction)),chunk('TXCI',ints(1,2)),
      form('TCSF',chunk('TCSD',floats(uvs))),form('PRIM',chunk('INFO',ints(1)),triangleList(corners,mask)))
  })
  const pairs=new Uint8Array(influences.length*4),view=new DataView(pairs.buffer)
  for(let i=0;i<influences.length;i+=2){view.setInt32(i*4,influences[i],true);view.setFloat32(i*4+4,influences[i+1],true)}
  return form('SKMG',form('0004',
    chunk('INFO',ints(counts.reduce((a,b)=>Math.max(a,b),0),joints.length,1,joints.length,points.length/3,influences.length/2,normals.length/3,parts.length,0),zones.header),
    chunk('SKTM',strings([skeleton])),chunk('XFNM',strings(joints.map(j=>j.name))),chunk('POSN',floats(points)),
    chunk('TWHD',numbers(counts)),chunk('TWDT',pairs),chunk('NORM',floats(normals)),hardpoints,...zones.chunks,...parts))
}
/** Halve the triangles until every mesh is within the limit. Each keeps its own normals, so no seam shows. */
function meshGroups(pieces:Piece[],joints:Joint[],skeleton:string,points:Uint8Array):Piece[][]{
  const file=meshFile(pieces,joints,skeleton,points),total=pieces.reduce((n,p)=>n+p.indices.length,0)
  if(file.length<=meshLimit)return [pieces]
  if(total<6)throw Error('A skeletal mesh exceeds the client file size limit.')
  let left=Math.floor(total/6)*3
  const first:Piece[]=[],second:Piece[]=[]
  for(const piece of pieces){
    const take=Math.min(left,piece.indices.length)
    const split=(a:number,b:number):Piece=>({...piece,indices:piece.indices.slice(a,b),
      mask:piece.mask&&{table:piece.mask.table,triangles:piece.mask.triangles.slice(a/3,b/3)}})
    if(take)first.push(split(0,take))
    if(take<piece.indices.length)second.push(split(take,piece.indices.length))
    left-=take
  }
  return [...meshGroups(first,joints,skeleton,points),...meshGroups(second,joints,skeleton,new Uint8Array())]
}

/** Keep native LOD, animation and shader references and any client-side wearables. */
export function npcReferenceFiles(name:string,title:string,appearance:string,cdf?:string):Record<string,Uint8Array>{
  if(!/^[a-z0-9_]{1,40}$/.test(name))throw Error('Use up to 40 lower-case letters, numbers and underscores for the file name.')
  checkNativePaths(appearance,cdf)
  if(!title.trim()||title.length>80||/[\x00-\x1f]/.test(title))throw Error('Use a display name of 1 to 80 printable characters.')
  return {
    ['object/mobile/shared_'+name+'.iff']:mobileTemplate(name,appearance,cdf),
    ['string/en/'+table(name)+'.stf']:stringTable({name:title,description:title}),
  }
}

/** Both rigid and skinned appearances use the same static shader and DXT mip chain. */
export function swgMaterial(image:Pixels[],cutout:boolean,texture:string){
  const from=image.findIndex(level=>level.width*level.height*(cutout?1:.5)*4/3<textureLimit)
  const dds=encodeDds(image.slice(Math.max(0,from)),cutout)
  const sht=form('SSHT',form('0000',form('MATS',form('0000',chunk('TAG ',ascii('NIAM')),chunk('MATL',floats([1,1,1,1,1,1,1,1,0,0,0,0,1,0,0,0,20])))),
    form('TXMS',form('TXM ',form('0001',chunk('DATA',ascii('NIAM'),new Uint8Array([0,0,0,0,2,2,2])),chunk('NAME',strings([texture]))))),
    form('TCSS',chunk('0000',ascii('NIAM'),new Uint8Array([0]))),...(cutout?[form('ARVS',chunk('0000',ascii('NIAM'),new Uint8Array([128])))]:[]),
    chunk('NAME',strings([cutout?'effect/a_punchout.eft':'effect/a_simple.eft']))))
  return {dds,sht}
}

// During the native spawn fade, all parts share the actor's depth sort key.
// MeshConstructionHelper submits them in CrcString shader path order. Give
// the outer face the first depth write so eyes and teeth cannot show through
// the skin. Swap only affected filenames, leaving texture links and PSDT order intact.
function characterShaders(stems:string[],surfaces:Surface[]){
  // SWGWeb recognizes the _hair_ substring for skin and hair lighting.
  const paths=stems.map(stem=>'shader/'+stem+'_hair_skin.sht')
  const face:number[]=[],head:number[]=[],body:number[]=[],inside:number[]=[]
  surfaces.forEach((s,i)=>{
    const words=(s.name??'').replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase().split(/[^a-z0-9]+/)
    if(words.some(w=>/^(?:eyes?|eyeballs?|eyelashes|eyelash|eyetrans|iris|pupils?|mouth|teeth|tongue)\d*$/.test(w)))inside.push(i)
    else if(words.includes('face'))face.push(i)
    else if(words.includes('head'))head.push(i)
    else if(words.includes('body')||words.includes('skin'))body.push(i)
  })
  const skin=face.length?face:head.length?head:body
  if(skin.length && inside.length){
    const ordered=[...skin,...inside].sort((a,b)=>treCrc(paths[a])-treCrc(paths[b])||(paths[a]<paths[b]?-1:paths[a]>paths[b]?1:0))
    const first=new Set(ordered.slice(0,skin.length))
    const early=inside.filter(i=>first.has(i))
    skin.filter(i=>!first.has(i)).forEach((late,j)=>{
      const other=early[j]
      ;[paths[late],paths[other]]=[paths[other],paths[late]]
    })
  }
  return paths
}

export function characterFiles(character:GameCharacter,name:string,title:string){
  const {joints,motions,surfaces}=character,files:Record<string,Uint8Array>={}
  const appearance='appearance/'+name+'.sat',skeleton='appearance/skeleton/'+name+'.skt'
  const tableFile='appearance/lat/'+name+'.lat',states='appearance/ash/'+name+'.ash'
  Object.assign(files,npcReferenceFiles(name,title,appearance))
  if(character.collision)setMobileCollision(files,name,character.collision)
  const one=new Uint8Array([1,0]),still=floats(joints.flatMap(()=>[1,0,0,0]))
  const bind=form('SKTM',form('0002',
    chunk('INFO',ints(joints.length)),chunk('NAME',strings(joints.map(j=>j.name))),chunk('PRNT',numbers(joints.map(j=>j.parent))),
    chunk('RPRE',still),chunk('RPST',still),chunk('BPTR',floats(joints.flatMap(({position:p})=>[-p.x,p.y,p.z]))),
    chunk('BPRO',floats(joints.flatMap(j=>{const q=mirror(j.rotation);return [q.w,q.x,q.y,q.z]}))),chunk('JROR',new Uint8Array(4*joints.length))))

  const stems=surfaces.map((_,n)=>name+(surfaces.length>1?'_'+(n+1):''))
  const shaders=characterShaders(stems,surfaces)
  const parts=surfaces.map((s,n):Piece=>{
    const shader=shaders[n],texture='texture/'+stems[n]+'.dds'
    const {dds,sht}=swgMaterial(s.image!,s.cutout,texture)
    files[texture]=dds
    files[shader]=sht
    return {shader,surface:s,indices:s.indices,mask:s.mask}
  })
  const points=writeSkeletalPoints(character.hardpoints??[])
  // Whole-mesh masks, layer and coverage apply to the complete MGN.
  const buckets=new Map<string,Piece[]>()
  for(const part of parts){
    const key=JSON.stringify(part.mask?.table??null)
    let bucket=buckets.get(key)
    if(!bucket)buckets.set(key,bucket=[])
    bucket.push(part)
  }
  const groups=[...buckets.values()].flatMap((pieces,i)=>meshGroups(pieces,joints,skeleton,i?new Uint8Array():points))
  if(groups.length>32)throw Error('This character needs more than 32 mesh groups. Reduce its geometry first.')
  const chain=skeletalDetails(groups,character.levels??1)
  // SkeletalAppearance2 chooses the detail count from SLOD. Keep the joint
  // order stable at every level so clips and equipped items do not pop.
  files[skeleton]=form('SLOD',form('0000',chunk('INFO',short(chain.length)),...chain.map(()=>bind)))
  const generators=groups.map((_,i)=>{
    const stem='appearance/mesh/'+name+(i?'_'+(i+1):'')
    const names=chain.map((groupsAtLevel,level)=>{
      const path=stem+'_l'+level+'.mgn'
      files[path]=meshFile(groupsAtLevel[i],joints,skeleton,i===0?points:new Uint8Array())
      return chunk('NAME',strings([path]))
    })
    files[stem+'.lmg']=form('MLOD',form('0000',chunk('INFO',short(names.length)),...names))
    return stem+'.lmg'
  })
  files[appearance]=form('SMAT',form('0003',chunk('INFO',ints(generators.length,1),new Uint8Array([1])),chunk('MSGN',strings(generators)),
    chunk('SKTI',strings([skeleton,''])),chunk('LATX',one,strings([skeleton,tableFile]))))

  // Clips, the table that names them and the states that pick them.
  const has=new Map(motions.map(m=>[m.id,m]))
  for(const need of ['idle','walk','run'])if(!has.has(need))throw Error('Choose a motion for '+need+'.')
  const clip=(id:string)=>real+name+'_'+id+'.ans'
  for(const motion of motions)files[clip(motion.id)]=clipFile(joints,motion)
  const death=has.get('death')
  if(death)files[clip('incapacitated')]=clipFile(joints,death,death.frames)
  const play=(id:string,priority:string)=>form('PXAT',form('0000',chunk('INFO',strings([clip(id)])),chunk('PUNF',strings([priority,priority]))))
  const moving=(rest:string)=>form('SPAT',form('0000',chunk('INFO',new Uint8Array([3])),play(rest,'zero_speed'),play('walk','locomotion'),play('run','locomotion')))
  const logical:[string,Uint8Array][]=[['default',play('idle','zero_speed')],['loop_standing',moving('idle')],['loop_combat_standing',moving(has.has('combat_idle')?'combat_idle':'idle')]]
  if(death)logical.push(['loop_incapacitated',play('incapacitated','zero_speed')],['trn_incapacitate',play('death','transition')])
  const actions:[string,string][]=[]
  for(const {id} of roles){
    if(!commands[id]||!has.has(id))continue
    logical.push(['act_'+id,play(id,'action')])
    actions.push(...commands[id].map(command=>[command,'act_'+id] as [string,string]))
  }
  files[tableFile]=form('LATT',form('0000',chunk('INFO',strings([states]),short(logical.length)),
    ...logical.map(([key,animation])=>form('ANIM',chunk('INFO',strings([key])),animation))))
  const list=(tag:string,parts:Uint8Array[])=>parts.length?[form(tag,chunk('INFO',short(parts.length)),...parts)]:[]
  const acts=()=>list('ACTS',actions.map(([command,key])=>chunk('ACTN',strings([command,key]),new Uint8Array([0,0]))))
  const link=(path:string[],transition='')=>chunk('LINK',short(path.length),strings(path),new Uint8Array([transition?1:0]),strings([transition]))
  const down=death?'incapacitated_face_up':'',state=(key:string,animation:string,...rest:Uint8Array[])=>form('STAT',chunk('INFO',strings([key,animation])),...rest)
  files[states]=form('ASHT',form('0002',state('root','loop_standing',...acts(),
    ...list('LNKS',[link(['root','combat']),...(down?[link(['root',down],'trn_incapacitate')]:[])]),
    ...list('CHLD',[
      state('combat','loop_combat_standing',...acts(),...list('LNKS',[link(['root']),...(down?[link(['root',down],'trn_incapacitate')]:[])])),
      ...(down?[state(down,'loop_incapacitated',...list('LNKS',[link(['root']),link(['root','combat'])]))]:[]),
    ]))))
  return files
}

// ---- Game GLB

/** One GLB with the clean rig and every motion by role name. The scene extras tell a game how to play them. */
export async function characterGlb({joints,motions,surfaces,height}:GameCharacter,title:string){
  const scene=new T.Scene(),bones=joints.map(({name,position:p,rotation:q})=>{
    const bone=new T.Bone()
    bone.name=name
    bone.position.copy(p)
    bone.quaternion.copy(q)
    return bone
  })
  scene.name=title
  joints.forEach((joint,i)=>joint.parent<0?scene.add(bones[i]):bones[joint.parent].add(bones[i]))
  scene.updateMatrixWorld(true)
  const skeleton=new T.Skeleton(bones)
  surfaces.forEach((s,i)=>{
    const g=new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(s.positions,3))
    g.setAttribute('normal',new T.Float32BufferAttribute(s.normals,3))
    g.setAttribute('uv',new T.Float32BufferAttribute(s.uvs,2))
    g.setAttribute('skinIndex',new T.Uint16BufferAttribute(s.joints,4))
    g.setAttribute('skinWeight',new T.Float32BufferAttribute(s.weights,4))
    g.setIndex(s.indices)
    const [{data,width,height:rows}]=s.image!,canvas=new OffscreenCanvas(width,rows)
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data),width,rows),0,0)
    const map=new T.Texture(canvas)
    map.flipY=false
    map.colorSpace=T.SRGBColorSpace
    map.wrapS=map.wrapT=T.RepeatWrapping
    const mesh=new T.SkinnedMesh(g,new T.MeshStandardMaterial({name:s.name||'surface_'+(i+1),map,roughness:s.material.roughness??.8,metalness:s.material.metalness??0,alphaTest:s.cutout?.5:0}))
    mesh.name='body_'+(i+1)
    scene.add(mesh)
    mesh.bind(skeleton,new T.Matrix4())
  })
  scene.userData={swg_character:{schema:1,name:title,height:+height.toFixed(3),
    motions:Object.fromEntries(motions.map(m=>[m.id,{loop:m.loop,...(m.speed?{speed:+m.speed.toFixed(3)}:{})}]))}}
  const animations=motions.map(m=>{
    const every=Array.from({length:m.frames+1},(_,f)=>f/fps)
    const tracks=joints.flatMap((_,j)=>([['.position',3,m.positions[j],T.VectorKeyframeTrack],['.quaternion',4,m.rotations[j],T.QuaternionKeyframeTrack]] as const).map(([path,width,values,Track])=>{
      const fixed=values.every((v,i)=>Math.abs(v-values[i%width])<1e-5)
      return fixed?new Track(bones[j].uuid+path,[0,every.at(-1)!],[...values.slice(0,width),...values.slice(0,width)]):new Track(bones[j].uuid+path,every,Array.from(values))
    }))
    return new T.AnimationClip(m.id,-1,tracks)
  })
  const data=await new GLTFExporter().parseAsync(scene,{binary:true,trs:true,animations})
  return new Blob([data as ArrayBuffer],{type:'model/gltf-binary'})
}
