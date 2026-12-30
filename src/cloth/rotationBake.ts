import {
  Bone,Euler,Group,LinearInterpolant,MathUtils,Matrix4,Mesh,Quaternion,QuaternionKeyframeTrack,
  QuaternionLinearInterpolant,Skeleton,SkinnedMesh,Vector3,type KeyframeTrack,type Object3D,
} from 'three'
import type {Model} from '../project'
import {bindRigid} from './boneBake'

type Chain={base:Bone;elbow:Bone;origin:Vector3}

function insertParent(model:Model,node:Object3D,parent:Bone){
  if(node===model.root){
    const wrapper=new Group()
    node.parent?.add(wrapper)
    model.root=wrapper
    wrapper.add(parent)
  }else node.parent!.add(parent)
  parent.add(node)
}

// Some players read rotation keys only for nodes listed as skin joints.
// Give animated object transforms (including loose mounts) an actual joint.
function jointMounts(model:Model,positions:Map<string,KeyframeTrack>,rotations:Map<string,KeyframeTrack>,index:number){
  const mounts=new Set<Bone>(),nodes:Object3D[]=[]
  model.root.traverseVisible(node=>{
    if(node instanceof Bone)return
    const p=positions.get(node.uuid),q=rotations.get(node.uuid)
    if(q||p?.values.some((v,k)=>v!==p.values[k%3]))nodes.push(node)
  })
  for(const node of nodes){
    if(!node.getObjectByProperty('isMesh',true)&&!node.getObjectByProperty('isBone',true))continue
    const mount=new Bone()
    mount.name='Studio_Mount_'+index+'_'+(mounts.size+1)
    mount.userData.swgstudioPhysicsBaked=true
    mount.position.copy(node.position)
    mount.quaternion.copy(node.quaternion)
    node.position.set(0,0,0)
    node.quaternion.identity()
    insertParent(model,node,mount)
    mounts.add(mount)
    for(const map of [positions,rotations]){
      const track=map.get(node.uuid)
      if(!track)continue
      map.delete(node.uuid)
      track.name=mount.uuid+track.name.slice(node.uuid.length)
      map.set(mount.uuid,track)
    }
  }
  if(mounts.size){
    const rigid:Mesh[]=[]
    model.root.traverseVisible(node=>{
      if(!(node instanceof Mesh)||node instanceof SkinnedMesh)return
      for(let n=node.parent;n;n=n.parent)if(n instanceof Bone&&mounts.has(n)){
        rigid.push(node)
        break
      }
    })
    rigid.forEach((mesh,i)=>bindRigid(model,mesh,'Studio_Rigid_'+index+'_'+i))
  }
  return mounts
}

function put(values:Float32Array,i:number,q:Quaternion){
  q.normalize()
  const k=i*4
  if(i&&q.x*values[k-4]+q.y*values[k-3]+q.z*values[k-2]+q.w*values[k-1]<0)
    q.set(-q.x,-q.y,-q.z,-q.w)
  q.toArray(values,k)
}

// A player can display intermediate poses at a higher rate than the source.
// Slerping long turns cuts across a blink or a sharp contact. Sample more
// densely only where the target travels a large fraction of the arm's reach.
function rotationTimes(times:Float32Array,path:LinearInterpolant,radius:number){
  const p=new Vector3().fromArray(path.evaluate(times[0])),next=new Vector3()
  let refined:number[]|undefined
  for(let i=1;i<times.length;i++){
    next.fromArray(path.evaluate(times[i]))
    const distance=p.distanceTo(next)/radius
    if(distance>.2){
      refined??=Array.from(times.subarray(0,i))
      const steps=distance>.8?8:distance>.4?4:2
      for(let j=1;j<steps;j++){
        const t=Math.fround(times[i-1]+(times[i]-times[i-1])*j/steps)
        if(t>refined[refined.length-1]&&t<times[i])refined.push(t)
      }
    }
    refined?.push(times[i])
    p.copy(next)
  }
  return refined?Float32Array.from(refined):times
}

// Replace a translated joint with a fixed-length two-link arm ending at that
// joint. Its final rotation undoes the arm's turn before applying the original
// pose. Every vertex, normal and child inherits the original transform at the
// sample, even if it lies far from the joint or has multiple skin influences.
function solve(node:Object3D,origin:Vector3,position:KeyframeTrack,rotation:KeyframeTrack|undefined,
  times:Float32Array,tracks:KeyframeTrack[],id:number,allocate:(bytes:number)=>void){
  const p=new Vector3()
  let radius=0
  for(let i=0;i<position.values.length;i+=3)
    radius=Math.max(radius,p.fromArray(position.values,i).distanceTo(origin))
  if(!Number.isFinite(radius))throw Error('Invalid motion. Check the rig before baking rotations.')
  if(!radius)return
  // Rest links (h,h,0) and (h,-h,0). Relative to the base, all targets
  // stay within a ball of radius h/2 around (2h,0,0), away from folded,
  // straight and pole-aligned singularities. No previous frame is needed.
  const h=2*radius
  const base=new Bone(),elbow=new Bone()
  base.name='Studio_Pivot_'+id+'_A'
  elbow.name='Studio_Pivot_'+id+'_B'
  base.userData.swgstudioPhysicsBaked=elbow.userData.swgstudioPhysicsBaked=true
  base.position.copy(origin).x-=2*h
  elbow.position.set(h,h,0)
  node.position.set(h,-h,0)
  const first=elbow.position.clone().normalize(),second=node.position.clone().normalize()
  const path=new LinearInterpolant(position.times,position.values,3)
  const pose=rotation&&new QuaternionLinearInterpolant(rotation.times,rotation.values,4)
  const samples=rotationTimes(times,path,radius)
  allocate(samples.length*48+(samples===times?0:samples.byteLength))
  times=samples
  const a=new Float32Array(times.length*4),b=new Float32Array(a.length),c=new Float32Array(a.length)
  const u=new Vector3(),v=new Vector3(),bend=new Vector3()
  const q1=new Quaternion(),q2=new Quaternion(),q=new Quaternion(),original=new Quaternion()
  for(let i=0;i<times.length;i++){
    p.fromArray(path.evaluate(times[i])).sub(base.position)
    // The midpoint plus a perpendicular of height sqrt(L² - |p|²/4)
    // gives two links of exactly the same length as the rest links.
    bend.set(-p.y,p.x,0).setLength(Math.sqrt(2*h*h-p.lengthSq()*.25))
    p.multiplyScalar(.5)
    u.addVectors(p,bend).normalize()
    v.subVectors(p,bend).normalize()
    q1.setFromUnitVectors(first,u)
    q2.setFromUnitVectors(second,v)
    put(a,i,q1)
    put(b,i,q.copy(q1).invert().multiply(q2))
    if(pose)original.fromArray(pose.evaluate(times[i]))
    else original.copy(node.quaternion)
    put(c,i,q.copy(q2).invert().multiply(original))
  }
  tracks.push(new QuaternionKeyframeTrack(base.uuid+'.quaternion',times,a),
    new QuaternionKeyframeTrack(elbow.uuid+'.quaternion',times,b),
    new QuaternionKeyframeTrack(node.uuid+'.quaternion',times,c))
  return {base,elbow,origin}
}

// Include the pivots in skin.joints even though only the end joint carries
// weights. Importers that build the skeleton from this list must see both
// links. Keep all pre-existing joint indices and inverse binds unchanged.
function addPivots(mesh:SkinnedMesh,chains:Map<Object3D,Chain>,mounts:Set<Bone>,local:(node:Object3D)=>Matrix4){
  const {bones,boneInverses}=mesh.skeleton
  const inverses=new Map<Object3D,Matrix4>()
  bones.forEach((bone,i)=>inverses.set(bone,boneInverses[i]))
  const extra:Bone[]=[],binds:Matrix4[]=[]
  const seen=new Set<Object3D>()
  for(const bone of bones){
    for(let node:Object3D|null=bone;node&&!seen.has(node);node=node.parent){
      seen.add(node)
      const parent:Object3D|null=node.parent
      // Some skins omit the armature root and intermediate transforms.
      if(parent&&!inverses.has(parent))inverses.set(parent,local(node).multiply(inverses.get(node)!))
      if(node instanceof Bone&&mounts.has(node)){
        extra.push(node)
        binds.push(inverses.get(node)!)
      }
      const chain=chains.get(node)
      if(!chain)continue
      const {base,elbow}=chain
      const a=new Matrix4().makeTranslation(base.position).invert()
      if(parent)a.multiply(inverses.get(parent)!)
      const b=new Matrix4().makeTranslation(elbow.position).invert().multiply(a)
      extra.push(base,elbow)
      binds.push(a,b)
    }
  }
  if(!extra.length)return
  if(bones.length+extra.length>65535)throw Error('Too many rotation joints. Split the mesh or choose a different bake format.')
  mesh.bind(new Skeleton(bones.concat(extra),boneInverses.concat(binds)),mesh.bindMatrix)
}

export async function bakeRotations(models:Map<string,Model>,tracks:KeyframeTrack[],times:Float32Array,
  allocate:(bytes:number)=>void,signal?:AbortSignal){
  const positions=new Map<string,KeyframeTrack>(),rotations=new Map<string,KeyframeTrack>()
  for(const track of tracks){
    const [id,property]=track.name.split('.')
    if(property==='position')positions.set(id,track)
    else if(property==='quaternion')rotations.set(id,track)
    else if(property!=='scale')throw Error('An animation channel could not be converted to rotations.')
  }
  tracks.length=0
  let sequence=0,yielded=performance.now()
  let modelIndex=0
  for(const model of models.values()){
    const mounts=jointMounts(model,positions,rotations,++modelIndex)
    const entries=new Map(model.entries.map(e=>[e.object,e.initial]))
    const nodes:Object3D[]=[]
    model.root.traverse(node=>{if(positions.has(node.uuid))nodes.push(node)})
    const chains=new Map<Object3D,Chain>()
    for(const node of nodes){
      signal?.throwIfAborted()
      const position=positions.get(node.uuid)!
      if(position.values.every((value,k)=>value===position.values[k%3])){
        node.position.fromArray(position.values)
        continue
      }
      const initial=entries.get(node)
      const origin=initial?new Vector3().fromArray(initial.position):node.position.clone()
      const chain=solve(node,origin,position,rotations.get(node.uuid),times,tracks,++sequence,allocate)
      if(chain){
        chains.set(node,chain)
        rotations.delete(node.uuid)
      }
      if(performance.now()-yielded>40){
        await new Promise(resolve=>setTimeout(resolve,0))
        signal?.throwIfAborted()
        yielded=performance.now()
      }
    }
    if(!chains.size&&!mounts.size)continue
    const local=(node:Object3D)=>{
      const initial=node.parent instanceof Bone&&mounts.has(node.parent)?undefined:entries.get(node)
      const position=chains.get(node)?.origin??node.position
      if(!initial)return new Matrix4().compose(position,node.quaternion,node.scale)
      const [x,y,z]=initial.rotation.map(MathUtils.degToRad)
      const q=new Quaternion().setFromEuler(new Euler(x,y,z,node.rotation.order))
      return new Matrix4().compose(new Vector3().fromArray(initial.position),q,new Vector3().fromArray(initial.scale))
    }
    for(const mesh of model.original.keys())if(mesh instanceof SkinnedMesh)addPivots(mesh,chains,mounts,local)
    for(const [node,{base,elbow}] of chains){
      insertParent(model,node,base)
      base.add(elbow)
      elbow.add(node)
    }
    model.root.updateMatrixWorld(true)
  }
  for(const rotation of rotations.values())tracks.push(rotation)
}
