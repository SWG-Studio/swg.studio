import * as T from 'three/webgpu'
import {transform,type Placement,type Transform,type Triple} from './sceneProject'

export function expand(objects:Placement[],ids:string[]){
  const requested=new Set(ids)
  const members=objects.filter(o=>requested.has(o.id))
  if(members.length!==requested.size)throw Error('Unknown placement ID.')
  const groups=new Set(members.map(o=>o.group).filter(Boolean))
  return [...objects.filter(o=>groups.has(o.group)&&!requested.has(o.id)).map(o=>o.id),...requested]
}

const rad=Math.PI/180
export function orientation([x,y,z]:Triple){
  return new T.Quaternion().setFromEuler(new T.Euler(x*rad,y*rad,z*rad))
}
const vector=([e,y,n]:Triple)=>new T.Vector3(-e,y,n)

// Rotate and resize offsets in the active object's axes, keeping its pivot fixed.
export function relative(anchor:Placement,next:Transform,o:Placement):Transform{
  if(o===anchor)return next
  const inverse=orientation(anchor.rotation).invert(),rotation=orientation(next.rotation)
  const ratio=new T.Vector3(...next.scale).divide(new T.Vector3(...anchor.scale))
  const p=vector(o.position).sub(vector(anchor.position)).applyQuaternion(inverse)
    .multiply(ratio).applyQuaternion(rotation).add(vector(next.position))
  const r=new T.Euler().setFromQuaternion(rotation.multiply(inverse).multiply(orientation(o.rotation)))
  return {position:[-p.x,p.y,p.z],scale:new T.Vector3(...o.scale).multiply(ratio).toArray(),
    rotation:anchor.rotation.every((v,i)=>v===next.rotation[i])?o.rotation:[r.x/rad,r.y/rad,r.z/rad]}
}

export function snapped(position:Triple,grid:number,ground?:T.Mesh):Triple{
  const round=(n:number)=>grid?Math.round(n/grid)*grid:n
  const [e,y,n]=position,x=round(e),z=round(n)
  if(!ground)return [x,y,z]
  const ray=new T.Raycaster(new T.Vector3(-x,10000,z),new T.Vector3(0,-1,0))
  const hit=ray.intersectObject(ground,false)[0]
  if(!hit)throw Error('Move all selected objects onto the loaded terrain first.')
  return [x,hit.point.y,z]
}

export function edited(objects:Placement[],ids:string[],anchor:Placement,value:Transform){
  const selected=new Set(ids)
  return objects.map(o=>selected.has(o.id)?{...o,...transform(relative(anchor,value,o))}:o)
}
