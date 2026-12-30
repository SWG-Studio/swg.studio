import type { Look, Part, Skin, Surface } from './types'
import type { Writer } from './writer'

const clamp=(x:number)=>Math.min(1,Math.max(0,x))
function ease(x:number){const t=clamp(x);return t*t*(3-2*t)}

// Topology for fitting only. Rejoin exact UV duplicates without changing
// the original render corners, colors, normals or indices.
export function islands({positions:p,indices:f}:Part){
  const count=p.length/3
  const parent=Uint32Array.from({length:count},(_,i)=>i)
  const welded=new Map<string,number>()
  for(let i=0;i<count;i++){
    const key=p[3*i]+','+p[3*i+1]+','+p[3*i+2]
    const first=welded.get(key)
    if(first!==undefined)parent[i]=first
    else welded.set(key,i)
  }
  function find(i:number){
    while(parent[i]!==i)i=parent[i]=parent[parent[i]]
    return i
  }
  for(let i=0;i<f.length;i+=3){
    const a=find(f[i])
    parent[find(f[i+1])]=a
    parent[find(f[i+2])]=a
  }
  for(let i=0;i<count;i++)parent[i]=find(i)
  return parent
}

// Moving jewelry exposes small holes between the neck and the underlying
// vertex-painted backing. Tuck a strip under its open edges. Closed meshes,
// mapped artwork, and the outer skin and necklace all retain their topology.
export function extendNeckBacking(part:Surface,height:number){
  if(!/^neck backing\b/i.test(part.name)||part.uv||!part.colors)return
  const {positions:p,normals:n,indices:f,colors:c}=part
  const count=p.length/3,channels=c.length/count
  const edge=new Set<number>()
  for(let k=0;k<f.length;k++){
    const a=f[k],b=f[k%3===2?k-2:k+1]
    if(!edge.delete(b*count+a))edge.add(a*count+b)
  }
  if(!edge.size)return
  const boundary=new Map<number,number[]>()
  for(const id of edge){
    const i=Math.floor(id/count),j=id%count
    const x=p[3*j]-p[3*i],y=p[3*j+1]-p[3*i+1],z=p[3*j+2]-p[3*i+2]
    for(const a of [i,j]){
      const k=3*a,v=boundary.get(a)??[0,0,0]
      v[0]+=y*n[k+2]-z*n[k+1]
      v[1]+=z*n[k]-x*n[k+2]
      v[2]+=x*n[k+1]-y*n[k]
      boundary.set(a,v)
    }
  }
  const vertices=Array.from(p),normal=Array.from(n),colors=Array.from(c),faces=Array.from(f)
  const rim=new Map<number,number>()
  for(const [a,direction] of boundary){
    rim.set(a,vertices.length/3)
    const width=.0045*height/Math.max(1e-12,Math.hypot(...direction))
    for(let i=0;i<3;i++){
      const k=a*3+i
      vertices.push(p[k]+direction[i]*width-.0012*height*n[k])
      normal.push(n[k])
    }
    for(let i=0;i<channels;i++)colors.push(c[channels*a+i])
  }
  for(const id of edge){
    const i=Math.floor(id/count),j=id%count
    faces.push(j,i,rim.get(i)!,j,rim.get(i)!,rim.get(j)!)
  }
  part.positions=Float32Array.from(vertices)
  part.normals=Float32Array.from(normal)
  part.colors=Float32Array.from(colors)
  part.indices=Uint32Array.from(faces)
  part.doubleSided=true
}

export function proportions(parts:Part[],look:Look) {
  let bottom=Infinity,top=-Infinity
  for(const {positions:p} of parts)for(let i=1;i<p.length;i+=3){
    bottom=Math.min(bottom,p[i])
    top=Math.max(top,p[i])
  }
  const height=top-bottom
  if(!(height>0))throw Error('Choose an upright, full-height character.')
  if(look.width!==1||look.depth!==1||look.hair!==1)for(const part of parts){
    const p=part.positions,n=part.normals
    for(let i=0;i<p.length;i+=3){
      const y=(p[i+1]-bottom)/height
      const hair=ease((y-.67)/.13)*ease((.18-Math.abs(p[i])/height)/.045)*
        Math.max(ease((Math.abs(p[i])/height-.044)/.02),ease(-p[i+2]/height*20))
      const scale=1+(look.hair-1)*hair
      const sx=look.width*scale,sz=look.depth*scale
      p[i]*=sx;p[i+2]*=sz
      n[i]/=sx;n[i+2]/=sz
      const length=Math.hypot(n[i],n[i+1],n[i+2])||1
      n[i]/=length;n[i+1]/=length;n[i+2]/=length
    }
  }
  return {bottom,height}
}

// Connect UV-welded ink shells to their original corners even when triangle
// winding is reversed. Unrelated geometry must never inherit another skin.
export function matchInk(base:Part,ink:Part,height:number,reverseWinding=false){
  if(base.indices.length!==ink.indices.length)return
  const lookup=new Uint32Array(ink.positions.length/3).fill(0xffffffff)
  const p=base.positions,q=ink.positions
  for(let i=0;i<ink.indices.length;i++){
    const b=ink.indices[i]
    // On dense generated hulls the offset can exceed the edge length.
    // Triangle order survives UV compaction and sleeve splitting even
    // when those operations assign the two sides different vertex IDs.
    if(reverseWinding){
      const a=base.indices[i%3===0?i:i%3===1?i+1:i-1]
      if(lookup[b]!==0xffffffff && lookup[b]!==a)return
      lookup[b]=a
      continue
    }
    if(lookup[b]!==0xffffffff)continue
    const at=3*b
    let closest=Infinity
    for(let j=i-i%3;j<i-i%3+3;j++){
      const a=base.indices[j],k=a*3
      const d=(p[k]-q[at])**2+(p[k+1]-q[at+1])**2+(p[k+2]-q[at+2])**2
      if(d<closest){closest=d;lookup[b]=a}
    }
    if(closest>(height*.01)**2)return
  }
  // Shared accessors can include vertices used only by another primitive.
  // Give unreferenced vertices valid skin data without treating them as edges.
  for(let i=0;i<lookup.length;i++)if(lookup[i]===0xffffffff)lookup[i]=i<p.length/3?i:0
  return lookup
}

export function outline(base:Surface,bottom:number,height:number,width:number):Surface{
  const positions=base.positions.slice(),normals=base.normals.slice(),indices=base.indices.slice()
  for(let i=0;i<indices.length;i+=3)[indices[i+1],indices[i+2]]=[indices[i+2],indices[i+1]]
  for(let i=0;i<positions.length;i+=3){
    const y=(positions[i+1]-bottom)/height
    const face=ease((y-.825)/.03)*ease((.97-y)/.05)*ease((.068-Math.abs(positions[i])/height)/.024)*ease(positions[i+2]/height*45)
    const offset=height*width*(.00079-.00022*ease((y-.68)/.12))*(1-.95*face)
    for(let k=i;k<i+3;k++){positions[k]+=offset*normals[k];normals[k]*=-1}
  }
  return {...base,name:'Ink '+base.name,materialName:'Ink '+base.materialName,
    positions,normals,indices,ink:true,doubleSided:false,
    color:base.color.map((v,i)=>i===3?v:v*[.135,.087,.115][i])}
}

export function gather<T extends Float32Array|Uint16Array>(a:T,ids:Uint32Array,width:number):T {
  const out=(a instanceof Uint16Array?new Uint16Array(ids.length*width):new Float32Array(ids.length*width)) as T
  for(let i=0;i<ids.length;i++)for(let j=0;j<width;j++)out[i*width+j]=a[ids[i]*width+j]
  return out
}

type Shapes=Record<string,Float32Array>
export const remapSkin=(skin:Skin,ids:Uint32Array)=>({joints:gather(skin.joints,ids,4),weights:gather(skin.weights,ids,4)})
export function remapShapes(shapes:Shapes,ids:Uint32Array) {
  return Object.fromEntries(Object.entries(shapes).map(([name,data])=>[name,gather(data,ids,3)]))
}

// Keep morph storage proportional to the expressive area. Only triangles
// touching a moving vertex need shape attributes. Boundary copies are static
// under all expressions and have bit-identical bind weights, normals and UVs.
export function emit(writer:Writer,part:Surface,skin?:Skin,shapes:Shapes={}){
  const material=writer.material(part)
  if(!skin||!Object.keys(shapes).length)return writer.mesh(part,material,skin)
  const count=part.positions.length/3,active=new Uint8Array(count)
  for(const d of Object.values(shapes))for(let i=0;i<count;i++)
    if(d[i*3]||d[i*3+1]||d[i*3+2])active[i]=1
  const groups:number[][]=[[],[]],idx=part.indices
  for(let i=0;i<idx.length;i+=3)groups[active[idx[i]]|active[idx[i+1]]|active[idx[i+2]]].push(idx[i],idx[i+1],idx[i+2])
  for(const [moving,group] of groups.entries()){
    if(!group.length)continue
    const old:number[]=[],map=new Int32Array(count).fill(-1)
    const indices=Uint32Array.from(group,i=>map[i]===-1?(map[i]=old.push(i)-1):map[i])
    const ids=new Uint32Array(old)
    writer.mesh({...part,name:part.name+(moving?' face':''),indices,positions:gather(part.positions,ids,3),
      normals:gather(part.normals,ids,3),uv:part.uv&&gather(part.uv,ids,2),
      colors:part.colors&&gather(part.colors,ids,part.colors.length/count)},material,
      remapSkin(skin,ids),moving?remapShapes(shapes,ids):{})
  }
}
