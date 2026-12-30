import { validRigMaterial, type RigMaterial } from '../rigMaterials.ts'

export type Axis = { id:string; keys:number[] }
export type Parameter = { id:string; min:number; max:number; default:number }
export type Layer = {
  rigMaterial?:RigMaterial
  tint?:string
  placement?: import('./artwork').Placement
  id:string; texture:number; uvs:number[]; indices:number[]; order:number; bindings:Axis[]
  roll:boolean; maskIds:string[]
}
export type AvatarData = {
  width:number; height:number; ppu:number; pivot:[number,number]; rollDegrees:number
  atlas:string[]; parameters:Parameter[]; layers:Layer[]; packed:string; physics?:unknown
  generation?: {
    prompt:string; summary:string; warnings:string[]; inputLayers:number; vertices:number; triangles:number
    masks:number; keyforms:number; roles:Record<string,string>; tested?:number; adjusted?:number
  }
}
export type Values = Record<string,number>

const validName = (id:string)=>typeof id==='string' && /^[a-zA-Z][\w.-]{0,127}$/.test(id)
function check(condition:unknown) {
  if (!condition) throw Error('Invalid avatar rig data.')
}
export function validateRig(data:AvatarData) {
  const g=data.generation
  if(g!==undefined)check(g && typeof g.prompt==='string' && g.prompt.length<=1000 &&
    typeof g.summary==='string' && Array.isArray(g.warnings) && g.warnings.every(w=>typeof w==='string') &&
    g.roles && typeof g.roles==='object' && Object.values(g.roles).every(r=>typeof r==='string') &&
    [g.inputLayers,g.vertices,g.triangles,g.masks,g.keyforms,g.tested??0,g.adjusted??0].every(n=>Number.isSafeInteger(n)&&n>=0))
  check([data.width,data.height,data.ppu].every(n=>Number.isFinite(n) && n>0 && n<=16384)
    && Number.isFinite(data.rollDegrees) && data.pivot.length===2 && data.pivot.every(Number.isFinite))
  check(data.parameters.length<=256 && data.layers.length<=512 && data.atlas.length<=8
    && data.atlas.every(s=>/^data:image\/png;base64,iVBORw0KGgo/.test(s) && s.length<32*1024**2))
  const names = new Set<string>()
  for(const p of data.parameters) {
    check(validName(p.id) && !names.has(p.id) && [p.min,p.default,p.max].every(Number.isFinite)
      && p.min<=p.default && p.default<=p.max && p.min<p.max)
    names.add(p.id)
  }
  const masks = new Set(data.layers.flatMap(o=>o.maskIds))
  const layers = new Set(data.layers.map(o=>o.id))
  check(layers.size===data.layers.length && masks.size<=12)
  let floats=0
  for(const o of data.layers) {
    if(o.rigMaterial!==undefined)check(validRigMaterial(o.rigMaterial))
    if(o.tint!==undefined)check(typeof o.tint==='string'&&/^#[0-9a-f]{6}$/i.test(o.tint))
    const n=o.uvs.length
    check(validName(o.id) && n>=6 && n%2===0 && n<=131070 && o.uvs.every(Number.isFinite)
      && o.indices.length%3===0 && o.indices.length<=500000
      && o.indices.every(i=>Number.isInteger(i) && i>=0 && i<n/2)
      && Number.isInteger(o.texture) && o.texture>=0 && o.texture<data.atlas.length
      && Number.isFinite(o.order) && o.maskIds.length<=1 && o.maskIds.every(id=>layers.has(id))
      && !(masks.has(o.id) && o.maskIds.length) && o.bindings.length<=10)
    let count=n+1
    for(const {id,keys} of o.bindings) {
      check(names.has(id) && keys.length && keys.every((v,i)=>Number.isFinite(v) && (!i||v>keys[i-1])))
      count*=keys.length
    }
    floats+=count
  }
  check(floats>0 && floats<=48*1024**2 && typeof data.packed==='string' && data.packed.length<256*1024**2)
  return floats
}

// Mixed-radix layout. Each axis doubles the active corners at most, and
// contributes just one sample when the parameter is exactly on a key.
export function interpolate(axes:Axis[],values:Values,forms:Float32Array,out:Float32Array) {
  let stride=out.length
  const offsets=[0], weights=[1]
  for(const {id,keys} of axes) {
    const v=values[id]
    let lo=0
    while(lo<keys.length-1 && keys[lo+1]<=v)lo++
    const t=lo+1<keys.length ? Math.max(0,(v-keys[lo])/(keys[lo+1]-keys[lo])) : 0
    const n=offsets.length
    for(let i=0;i<n;i++) {
      offsets[i]+=stride*lo
      if(!t)continue
      offsets.push(offsets[i]+stride)
      weights.push(weights[i]*t)
      weights[i]*=1-t
    }
    stride*=keys.length
  }
  out.fill(0)
  for(let i=0;i<weights.length;i++){
    const k=offsets[i],w=weights[i]
    for(let j=0;j<out.length;j++)out[j]+=w*forms[k+j]
  }
}

export async function unpack(data:AvatarData) {
  const floats=validateRig(data)
  const result=new Float32Array(floats)
  const bytes=new Uint8Array(result.buffer)
  const gzip=await fetch('data:application/octet-stream;base64,'+data.packed)
  const reader=gzip.body!.pipeThrough(new DecompressionStream('gzip')).getReader()
  let n=0
  try {
    for(;;) {
      const {value,done}=await reader.read()
      if(done)break
      check(n+value.length<=bytes.length)
      bytes.set(value,n)
      n+=value.length
    }
  } finally {await reader.cancel()}
  check(n===bytes.length && result.every(Number.isFinite))
  return result
}
