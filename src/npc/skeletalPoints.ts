import * as T from 'three'
import { Block } from '../swgImport'
import type { NpcSource } from './sources'
import type { TreLibrary } from './treLibrary'
import { chunk, floats, form, strings } from '../swg'

type Vec = [number, number, number]
type Quat = [number, number, number, number] // Native SWG order w, x, y, z.
type Pose = { position: Vec, rotation: Quat }
export type SkeletalPoint = Pose & { name: string, parent: string, dynamic: boolean, blends?: (Pose & {name:string})[] }

function check(value:unknown): asserts value {
  if (!value) throw Error('Invalid skeletal hardpoint or blend transform.')
}
function validatePose({position:p,rotation:q}:Pose) {
  check(Array.isArray(p) && p.length===3 && p.every(Number.isFinite) &&
    Array.isArray(q) && q.length===4 && q.every(Number.isFinite) && Math.abs(Math.hypot(...q)-1)<.002)
}
const identifier=(name:string)=>typeof name==='string' && /^[\w. -]{1,240}$/.test(name)
function pose(body:Block, position:number, rotation:number):Pose {
  const result:Pose={
    position:[body.float(position),body.float(position+4),body.float(position+8)],
    rotation:[body.float(rotation),body.float(rotation+4),body.float(rotation+8),body.float(rotation+12)],
  }
  validatePose(result)
  return result
}

/** SKMG/0004 HPTS uses bone-relative quaternions, not the affine HPNT layout of APPR.
 * Retain the source transforms and sparse BLT deltas in native coordinates in GLB extras. */
export function readSkeletalPoints(body:Block):SkeletalPoint[] {
  const table=body.all('HPTS')[0]
  if(!table)return []
  const points:SkeletalPoint[]=[], dynamic:SkeletalPoint[]=[]
  for(const tag of ['STAT','DYN ']) {
    const source=table.all(tag)[0]
    if(!source) continue
    check(source.data.length>=2)
    const count=source.view.getInt16(0,true)
    check(count>0 && count<=256)
    let at=2
    function field() {
      const end=source!.data.indexOf(0,at)
      check(end>at && end-at<=240)
      const name=source!.text(at,end)
      check(identifier(name))
      at=end+1
      return name
    }
    for(let i=0;i<count;i++){
      const name=field(), parent=field()
      check(at+28<=source.data.length)
      const point={name,parent,dynamic:tag==='DYN ',...pose(source,at+16,at)}
      if(point.dynamic) dynamic.push(point)
      points.push(point)
      at+=28
    }
    check(at===source.data.length)
  }
  for(const target of body.all('BLTS')[0]?.all('BLT ')??[]) {
    const deltas=target.all('HPTS')[0]
    if(!deltas) continue
    const name=target.one('INFO').text(8,-1)
    const count=deltas.view.getInt16(0,true)
    check(name && name.length<=240 && count>0 && count<=dynamic.length && deltas.data.length===2+30*count)
    for(let at=2;at<deltas.data.length;at+=30){
      const point=dynamic[deltas.view.getInt16(at,true)]
      check(point)
      ;(point.blends??=[]).push({name,...pose(deltas,at+2,at+14)})
    }
  }
  return points
}

const quaternion=([w,x,y,z]:Quat)=>new T.Quaternion(x,y,z,w)
export function bakeSkeletalPoints(source:SkeletalPoint[], names:string[], scale:number, weights:Map<string,number>, generate=true) {
  check(Array.isArray(source) && source.length<=512 && Number.isFinite(scale) && scale>0)
  const aliases=new Map(names.map(name=>[name.toLowerCase(),name]))
  const taken=new Set(aliases.keys()), points:SkeletalPoint[]=[]
  for(const def of source) {
    check(identifier(def.name) && identifier(def.parent))
    const key=def.name.toLowerCase()
    if(taken.has(key)) continue
    const parent=aliases.get(def.parent.toLowerCase())
    if(!parent) throw Error('Hardpoint '+def.name+' needs joint '+def.parent+'. Restore that joint or choose no hardpoints.')
    validatePose(def)
    const p=new T.Vector3(...def.position), q=quaternion(def.rotation)
    if(def.blends) {
      check(Array.isArray(def.blends) && def.blends.length<=64)
      for(const b of def.blends){
        validatePose(b)
        const weight=weights.get(b.name)??0
        check(Number.isFinite(weight))
        if(weight===0)continue
        p.addScaledVector(new T.Vector3(...b.position),weight)
        q.premultiply(new T.Quaternion().slerp(quaternion(b.rotation),weight)).normalize()
      }
    }
    // The rebuilt appearance bakes the active shape, so bake the matching
    // hardpoint pose as STAT too. Never emit DYN without its BLTS channels.
    points.push({name:def.name,parent,dynamic:false,position:p.multiplyScalar(scale).toArray(),rotation:[q.w,q.x,q.y,q.z]})
    taken.add(key)
  }
  if(generate){
    // hold_l/hold_r are the native equipped-weapon slots. Many original
    // skeletons already expose these as joints, so don't shadow them.
    for(const [key,pattern] of [
      ['hold_l',/^(?:mixamorig)?(?:lefthand|lhand|handl|lwrist|wristl|leftwrist)$/],
      ['hold_r',/^(?:mixamorig)?(?:righthand|rhand|handr|rwrist|wristr|rightwrist)$/],
    ] as const){
      const parent=names.find(name=>pattern.test(name.toLowerCase().replace(/[^a-z0-9]/g,'')))
      if(parent && !taken.has(key)) points.push({name:key,parent,dynamic:false,position:[0,0,0],rotation:[1,0,0,0]})
    }
  }
  check(points.length<=256)
  return points
}

export function writeSkeletalPoints(points:SkeletalPoint[]) {
  if(!points.length) return new Uint8Array()
  check(points.length<=256)
  return form('HPTS',chunk('STAT',new Uint8Array([points.length&255,points.length>>8]),...points.flatMap(point=>{
    check(identifier(point.name) && identifier(point.parent))
    validatePose(point)
    return [strings([point.name,point.parent]),floats([...point.rotation,...point.position])]
  })))
}

/** Old projects lack the GLB metadata. Read only their original highest
 * available geometry for the bind attachments, never an arbitrary file. */
export async function characterPoints(root:T.Object3D, names:string[], scale:number, source?:NpcSource, library?:TreLibrary){
  const weights=new Map<string,number>(), definitions:SkeletalPoint[]=[]
  let embedded=false
  root.traverse(o=>{
    const points=o.userData.swgSkeletalPoints
    if(points!==undefined){
      check(Array.isArray(points) && definitions.length+points.length<=512)
      definitions.push(...points); embedded=true
    }
    if(o instanceof T.Mesh && o.morphTargetDictionary && o.morphTargetInfluences){
      for(const [name,i] of Object.entries(o.morphTargetDictionary)){
        const value=o.morphTargetInfluences[i]
        if(Math.abs(value)>Math.abs(weights.get(name)??0)) weights.set(name,value)
      }
    }
  })
  if(!embedded && source){
    const done=new Set<string>()
    let bytes=0
    for(const path of source.paths){
      if(!/^appearance\/mesh\/(?:[\w -]+\/)*[\w. -]+\.mgn$/.test(path) || path.includes('..')) continue
      const stem=path.replace(/_l\d+\.mgn$/,'.mgn')
      if(done.has(stem))continue
      done.add(stem)
      if(!library?.has(path))throw Error('Reconnect the original TREs for attachment data or choose Omit hardpoints.')
      const data=await library.read(path)
      bytes+=data.length
      check(bytes<=96*1024*1024 && done.size<=72)
      definitions.push(...readSkeletalPoints(new Block(data).one('SKMG').one('0004')))
      check(definitions.length<=512)
    }
  }
  return bakeSkeletalPoints(definitions,names,scale,weights)
}
