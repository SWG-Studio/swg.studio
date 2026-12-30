import { Box3, Triangle, Vector3 } from 'three'
import { collisionGap } from '../rigMaterials'
import type { Binding } from './bindings'

const budget=2200

// One physical particle per position, including UV splits and non-indexed
// wire geometry. Dense assets use a coarser simulation mesh. Never merge
// anchors into free particles or weld independent clothing items together.
function cluster(part:Binding,limit:number,offset:number){
  const {mask,rest,samples,ids}=part
  const box=new Box3(),p=new Vector3()
  for(let i=0;i<mask.length;i++)if(mask[i]>=0)box.expandByPoint(p.fromArray(rest,i*3))
  const span=Math.max(1e-6,box.getSize(p).length())
  let cell=span*1e-7
  const map=new Map<string,number>()
  for(;;){
    samples.length=0
    map.clear()
    for(let i=0;i<mask.length;i++){
      if(mask[i]<0)continue
      const j=i*3
      const key=[Math.round((rest[j]-box.min.x)/cell),Math.round((rest[j+1]-box.min.y)/cell),
        Math.round((rest[j+2]-box.min.z)/cell),mask[i]>0?part.materials[i].kind:'pin'].join('/')
      let id=map.get(key)
      if(id===undefined){
        id=offset+samples.length
        map.set(key,id)
        samples.push(i)
      }
      ids[i]=id
    }
    if(samples.length<=limit || cell>span*2)break
    cell=cell<span*1e-6?span/Math.sqrt(limit*2):cell*1.28
  }
  if(cell<=span*1e-7)return false
  // Prefer a sample at the centre of each cell, keeping exterior edges
  // represented even when their cells are only partially covered.
  const score=new Float32Array(samples.length).fill(Infinity)
  for(let i=0;i<mask.length;i++){
    if(mask[i]<0)continue
    const id=ids[i]-offset
    let d=0
    for(let k=0;k<3;k++){
      const v=rest[3*i+k]
      const t=(v-box.min.getComponent(k))/cell
      d+=v===box.min.getComponent(k)||v===box.max.getComponent(k)?-.51:(t-Math.round(t))**2
    }
    if(d<score[id]){score[id]=d;samples[id]=i}
  }
  return true
}

// Interpolate corrections on the simulation triangles. Copying one
// particle's displacement to a whole cell creates steps on dense cloth.
function transfer(part:Binding,offset:number,faces:number[],first:number){
  const {mask,ids,rest,samples}=part
  const nearby=samples.map(()=>[] as number[])
  for(let k=first;k<faces.length;k++)nearby[faces[k]-offset].push(k-k%3)
  const vertices=new Uint32Array(rest.length),weights=new Float32Array(rest.length)
  const tri=new Triangle(),p=new Vector3(),q=new Vector3(),bary=new Vector3()
  for(let i=0;i<mask.length;i++){
    if(mask[i]<=0)continue
    const j=ids[i]-offset, k=3*i
    p.fromArray(rest,k)
    let best=p.distanceToSquared(q.fromArray(rest,3*samples[j]))
    vertices[k]=3*ids[i]
    weights[k]=1
    if(!best)continue
    for(const f of nearby[j]){
      tri.a.fromArray(rest,3*samples[faces[f]-offset])
      tri.b.fromArray(rest,3*samples[faces[f+1]-offset])
      tri.c.fromArray(rest,3*samples[faces[f+2]-offset])
      const d=p.distanceToSquared(tri.closestPointToPoint(p,q))
      if(d>=best || !tri.getBarycoord(q,bary))continue
      best=d
      for(let t=0;t<3;t++)vertices[k+t]=3*faces[f+t]
      bary.toArray(weights,k)
      if(d<1e-16)break
    }
  }
  part.transfer={vertices,weights}
}

export function distance(a:number,b:number,x:Float32Array){
  const dx=x[a]-x[b],dy=x[a+1]-x[b+1],dz=x[a+2]-x[b+2]
  return Math.sqrt(dx*dx+dy*dy+dz*dz)
}

export function topology(pieces:Binding[],scale:number){
  const counts=pieces.map(p=>p.mask.reduce((n,w)=>n+Number(w>=0),0))
  const total=counts.reduce((s,n)=>s+n,0)
  const pos:number[]=[],groups:number[]=[],faces:number[]=[],mass:number[]=[],radii:number[]=[]
  const stiffness:number[]=[],damping:number[]=[],inertia:number[]=[],gravity:number[]=[]
  const v=new Vector3()
  for(const [index,part] of pieces.entries()){
    const {mask,materials,ids,indices}=part
    const first=faces.length,offset=groups.length
    // Dense hair cards can occupy the same few centimetres. Giving a single
    // such mesh the entire garment budget produces hundreds of thousands of
    // overlapping edge pairs per substep. Keep a separate strand cage and
    // interpolate its corrections onto every rendered vertex, including ink.
    const strands=materials.every(m=>m.kind==='hair'||m.kind==='fur')
    const share=Math.max(24,Math.floor(budget*counts[index]/total))
    const coarse=cluster(part,strands?Math.min(share,256):share,offset)
    for(const i of part.samples){
      const p=materials[i], mobility=mask[i], rigidLink=p.kind==='jewelry'
      part.sample(i,v)
      pos.push(v.x,v.y,v.z)
      groups.push(index)
      mass.push(mobility*(rigidLink ? .35 : 1))
      radii.push(scale*(.00035+.0075*collisionGap(p)**1.35))
      stiffness.push(rigidLink ? .99 : p.stiffness)
      damping.push(p.damping)
      const follow=part.loose?mobility*p.motion:0
      inertia.push(follow*(1-.65*p.stiffness))
      gravity.push(follow*scale*(rigidLink ? .7 : 1.6))
    }
    const used=new Set<number>()
    const n=groups.length
    for(let k=0;k<indices.length;k+=3){
      const a=ids[indices[k]],b=ids[indices[k+1]],c=ids[indices[k+2]]
      if(a<0||b<0||c<0||a===b||b===c||c===a)continue
      const min=Math.min(a,b,c),max=Math.max(a,b,c)
      const key=(min*n+max)*n+(a+b+c-min-max)
      if(used.has(key))continue
      used.add(key)
      faces.push(a,b,c)
    }
    if(coarse)transfer(part,offset,faces,first)
  }
  const n=groups.length, rest=Float32Array.from(pos)
  const links:number[]=[],opposite=new Map<number,number>()
  const probes:number[]=[]
  function link(a:number,b:number,bend:boolean){
    if(a===b || !mass[a]&&!mass[b])return
    const k=Math.min(stiffness[a],stiffness[b])
    const strength=bend ? .015+.56*k*k : .82+.18*k
    // Inverse mass apportions each correction between the free endpoints.
    links.push(3*a,3*b,pieces[groups[a]].loose?distance(3*a,3*b,rest):-1,strength/(mass[a]+mass[b]))
  }
  function edge(a:number,b:number,c:number){
    const key=Math.min(a,b)*n+Math.max(a,b)
    const neighbor=opposite.get(key)
    if(neighbor===undefined){
      opposite.set(key,c)
      link(a,b,false)
      // Interior body probes keep a sparse dress panel from cutting through
      // a limb when its three corner particles miss the limb entirely.
      if(distance(3*a,3*b,rest)>.045*scale && mass[a]+mass[b]>0)probes.push(a,b,-1)
    }else link(c,neighbor,true)
  }
  for(let k=0;k<faces.length;k+=3){
    const a=faces[k],b=faces[k+1],c=faces[k+2]
    edge(a,b,c);edge(b,c,a);edge(c,a,b)
    if(mass[a]+mass[b]+mass[c]>0 && Math.max(distance(a*3,b*3,rest),distance(b*3,c*3,rest),
      distance(c*3,a*3,rest))>scale*.06)probes.push(a,b,c)
  }
  // Distribute the extra samples across the whole model on very large rigs.
  const count=Math.min(1500,probes.length/3), samples=new Int32Array(count*3)
  for(let i=0;i<count;i++){
    const j=3*Math.floor(i*probes.length/(3*count))
    samples[i*3]=probes[j];samples[i*3+1]=probes[j+1];samples[i*3+2]=probes[j+2]
  }
  return {n,rest,faces:Uint32Array.from(faces),groups:Uint32Array.from(groups),
    mass:Float32Array.from(mass),radii:Float32Array.from(radii),stiffness:Float32Array.from(stiffness),
    damping:Float32Array.from(damping),inertia:Float32Array.from(inertia),gravity:Float32Array.from(gravity),
    links:Float64Array.from(links),probes:samples}
}
