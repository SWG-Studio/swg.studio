import {Quaternion} from 'three'

export type Sample={time:number;rotation:number[];weights:Record<string,number>}
export type Motion=Sample[]

export function validMotion(m:Motion){
  return Array.isArray(m)&&m.length>=2&&m.length<=1900&&m.every((p,i)=>
    p&&Number.isFinite(p.time)&&p.time<=60&&(i?p.time>m[i-1].time:p.time===0)&&
    Array.isArray(p.rotation)&&p.rotation.length===4&&p.rotation.every(Number.isFinite)&&Math.abs(Math.hypot(...p.rotation)-1)<.001&&
    p.weights&&typeof p.weights==='object'&&!Array.isArray(p.weights)&&Object.keys(p.weights).length<=64&&
    Object.entries(p.weights).every(([k,v])=>/^[a-zA-Z]{1,48}$/.test(k)&&!Object.hasOwn(Object.prototype,k)&&Number.isFinite(v)&&v>=0&&v<=1))
}

export function sampleMotion(m:Motion,time:number,rotation:Quaternion){
  let lo=0,hi=m.length-1
  while(hi-lo>1){
    const mid=(lo+hi)>>1
    if(m[mid].time<=time)lo=mid
    else hi=mid
  }
  const a=m[lo],b=m[hi],t=Math.max(0,Math.min(1,(time-a.time)/(b.time-a.time)))
  rotation.fromArray(a.rotation).slerp(new Quaternion().fromArray(b.rotation),t)
  const weights:Record<string,number>={}
  for(const key of Object.keys({...a.weights,...b.weights}))
    weights[key]=(a.weights[key]??0)*(1-t)+(b.weights[key]??0)*t
  return weights
}
