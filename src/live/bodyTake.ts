import { Mesh, NumberKeyframeTrack, Quaternion, QuaternionKeyframeTrack, VectorKeyframeTrack, type KeyframeTrack } from 'three'
import { base64 } from '../avatar/builder'
import type { Entry, Model } from '../project'

// Local transforms and morph weights after the solver and accessory drivers.
// Layout uses entry order in the immutable source GLB, never a session UUID.
export interface BodyTake {
  version:1
  head:number
  layout:string
  seconds:number
  frames:number
  first:number[]
  varying:number[]
  samples:string
}

export const takeSeconds=120
const maxFrames=takeSeconds*60+1
const maxFloats=12*1024*1024
const invalid=()=>Error('Invalid or incompatible full-body recording.')
const finiteFloat=(v:number)=>Number.isFinite(v)&&Number.isFinite(Math.fround(v))
const unitRotation=(q:Quaternion)=>Math.abs(q.lengthSq()-1)<=.001

function binding(model:Model) {
  const columns:{entry:Entry;kind:'position'|'scale'|'quaternion'|'morphTargetInfluences';size:number;offset:number}[]=[]
  let size=0
  const add=(entry:Entry,kind:typeof columns[number]['kind'],width:number)=>{
    columns.push({entry,kind,size:width,offset:size})
    size+=width
  }
  const layout:string[]=[]
  model.entries.forEach((entry,index)=>{
    if(entry.type==='bone'){
      layout.push(index+'b'+entry.initial.name)
      add(entry,'position',3)
      add(entry,'quaternion',4)
      add(entry,'scale',3)
    }
    const mesh=entry.object
    if(mesh instanceof Mesh && mesh.morphTargetInfluences?.length){
      layout.push(index+'m'+JSON.stringify(mesh.morphTargetDictionary))
      add(entry,'morphTargetInfluences',mesh.morphTargetInfluences.length)
    }
  })
  return {columns,size,layout:JSON.stringify(layout)}
}

export function validBodyTake(t:BodyTake){
  if(!t || t.version!==1 || typeof t.layout!=='string' || t.layout.length>256*1024 ||
    !Number.isInteger(t.head)||t.head<0 || !Number.isInteger(t.frames)||t.frames<2||t.frames>maxFrames ||
    !Number.isFinite(t.seconds)||t.seconds<=0||t.seconds>takeSeconds ||
    !Array.isArray(t.first)||t.first.length<10||t.first.length>65536||!t.first.every(finiteFloat)||
    !Array.isArray(t.varying)||t.varying.length>t.first.length || typeof t.samples!=='string')return false
  const length=t.frames*(t.varying.length+1)
  return length<=maxFloats && t.first.length*t.frames<=maxFloats &&
    t.samples.length===4*Math.ceil(length*4/3) &&
    t.varying.every((k,i)=>Number.isInteger(k)&&k>=0&&k<t.first.length&&(!i||k>t.varying[i-1]))
}

export class BodyRecorder {
  private layout
  private frames:Float32Array[]=[]
  private times:number[]=[]
  private start?:number
  private max:number
  readonly head:number
  full=false
  get seconds(){return this.times.at(-1)??0}
  constructor(model:Model,head:Entry){
    this.layout=binding(model)
    this.head=model.entries.indexOf(head)
    if(this.head<0||head.type!=='bone'||this.layout.size>65536||this.layout.layout.length>256*1024)throw invalid()
    this.max=Math.min(maxFrames,Math.floor(maxFloats/(this.layout.size+1)))
  }
  // Keep monotonic sample times even on devices which drop camera frames.
  capture(now:number){
    if(this.full || !Number.isFinite(now))return
    this.start??=now
    const seconds=Math.fround(Math.min(takeSeconds,(now-this.start)/1000))
    if(this.frames.length && (seconds<=this.seconds || seconds<this.seconds+.015 && seconds<takeSeconds))return
    const frame=new Float32Array(this.layout.size)
    for(const {entry,kind,offset} of this.layout.columns){
      if(kind==='morphTargetInfluences') frame.set((entry.object as Mesh).morphTargetInfluences!,offset)
      else entry.object[kind].toArray(frame,offset)
    }
    this.frames.push(frame)
    this.times.push(seconds)
    this.full=this.frames.length>=this.max || seconds>=takeSeconds
  }
  finish():BodyTake {
    if(this.frames.length<2)throw Error('Wait for a second pose before keeping a take.')
    const first=Array.from(this.frames[0])
    // Store constant components once. This includes most local translations,
    // scale, unused face shapes and any unanimated accessory joints.
    const varying:number[]=[]
    for(let k=0;k<first.length;k++)if(this.frames.some(frame=>frame[k]!==first[k]))varying.push(k)
    const samples=new Float32Array(this.frames.length*(varying.length+1))
    // Reject damaged rig rotations before a kept take can replace a good one.
    const rotations=this.layout.columns.filter(c=>c.kind==='quaternion')
    const q=new Quaternion()
    let at=0
    for(const [i,frame] of this.frames.entries()){
      for(const c of rotations)if(!unitRotation(q.fromArray(frame,c.offset)))throw invalid()
      samples[at++]=this.times[i]
      for(const k of varying)samples[at++]=frame[k]
    }
    if(!first.every(Number.isFinite)||!samples.every(Number.isFinite))throw invalid()
    return {version:1,head:this.head,layout:this.layout.layout,frames:this.frames.length,
      seconds:this.seconds,first,varying,samples:base64(samples.buffer)}
  }
}

export class BodyPlayer {
  private columns
  private data:Float32Array
  private offsets:Int32Array
  private stride:number
  private q=new Quaternion()
  constructor(readonly take:BodyTake,model:Model){
    const {columns,size,layout}=binding(model)
    if(!validBodyTake(take)||size!==take.first.length||layout!==take.layout||
      model.entries[take.head]?.type!=='bone')throw invalid()
    this.columns=columns
    this.stride=1+take.varying.length
    this.offsets=new Int32Array(size)
    take.varying.forEach((k,i)=>this.offsets[k]=i+1)
    let binary:string
    try{binary=atob(take.samples)}catch{throw invalid()}
    if(binary.length!==take.frames*this.stride*4)throw invalid()
    const bytes=new Uint8Array(binary.length)
    for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i)
    this.data=new Float32Array(bytes.buffer)
    if(!this.data.every(Number.isFinite)||this.data[0]!==0||this.time(take.frames-1)!==take.seconds)throw invalid()
    for(let i=0;i<take.frames;i++){
      if(i&&this.time(i)<=this.time(i-1))throw invalid()
      for(const c of columns)if(c.kind==='quaternion'){
        if(!unitRotation(this.readQ(i,c.offset,this.q)))throw invalid()
      }
    }
  }
  private time(i:number){return this.data[i*this.stride]}
  // Retain every recorded pose, including short contacts between display
  // frames. Subdivide long gaps so physics keeps advancing on a slow camera.
  physicsTimes(fps:number){
    const times=[0]
    for(let i=1;i<this.take.frames;i++){
      const a=this.time(i-1),b=this.time(i)
      const count=Math.max(1,Math.ceil((b-a)*fps-1e-3))
      for(let j=1;j<count;j++)times.push(a+(b-a)*j/count)
      times.push(b)
    }
    return Float32Array.from(times)
  }
  private value(i:number,k:number){
    const col=this.offsets[k]
    return col?this.data[i*this.stride+col]:this.take.first[k]
  }
  private readQ(i:number,k:number,q:Quaternion){
    return q.set(this.value(i,k),this.value(i,k+1),this.value(i,k+2),this.value(i,k+3))
  }
  apply(seconds:number){
    if(!Number.isFinite(seconds))return
    let a=0,b=this.take.frames-1
    while(b>a+1){
      const mid=(a+b)>>>1
      if(this.time(mid)<=seconds)a=mid
      else b=mid
    }
    const t=Math.min(1,Math.max(0,(seconds-this.time(a))/(this.time(b)-this.time(a))))
    const mix=(k:number)=>this.value(a,k)*(1-t)+this.value(b,k)*t
    for(const {entry,kind,offset:k,size} of this.columns){
      const node=entry.object
      if(kind==='quaternion')this.readQ(a,k,node.quaternion).slerp(this.readQ(b,k,this.q),t).normalize()
      else if(kind==='morphTargetInfluences'){
        const weights=(node as Mesh).morphTargetInfluences!
        for(let j=0;j<size;j++)weights[j]=mix(k+j)
      }else node[kind].set(mix(k),mix(k+1),mix(k+2))
    }
  }
  tracks(){
    const times=Float32Array.from({length:this.take.frames},(_,i)=>this.time(i))
    const tracks:KeyframeTrack[]=[]
    for(const {entry,kind,offset,size} of this.columns){
      const changing=this.offsets.subarray(offset,offset+size).some(Boolean)
      const keys=changing?times:times.subarray(0,1)
      const values=new Float32Array(size*keys.length)
      for(let i=0;i<keys.length;i++){
        for(let j=0;j<size;j++)values[i*size+j]=this.value(i,offset+j)
        if(kind==='quaternion'&&i){
          // glTF linear quaternion interpolation must follow the short arc.
          let dot=0
          for(let j=0;j<4;j++)dot+=values[i*4+j]*values[i*4+j-4]
          if(dot<0)for(let j=0;j<4;j++)values[i*4+j]*=-1
        }
      }
      const Track=kind==='quaternion'?QuaternionKeyframeTrack:kind==='morphTargetInfluences'?NumberKeyframeTrack:VectorKeyframeTrack
      tracks.push(new Track(entry.object.uuid+'.'+kind,keys,values))
    }
    return tracks
  }
}
