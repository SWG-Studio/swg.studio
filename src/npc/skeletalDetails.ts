import { MeshoptSimplifier } from 'meshoptimizer/simplifier'
import type { ClothingMask } from './clothing'
import type { GameCharacter } from '../swgCharacter'

type Surface=GameCharacter['surfaces'][number]
export type Piece={shader:string,surface:Surface,indices:number[],mask?:ClothingMask}

export async function prepareSkeletalDetails(levels:number){
  if(!Number.isInteger(levels) || levels<1 || levels>4)throw Error('Choose one to four skeletal detail levels.')
  if(levels>1){
    if(!MeshoptSimplifier.supported)throw Error('Automatic skeletal detail needs WebAssembly. Choose one detail level on this device.')
    await MeshoptSimplifier.ready
  }
}

function reduce({surface:s,indices}:Piece,level:number) {
  if(indices.length<=12*3)return indices
  // Each material has its own vertex domain. Preserve its boundary, UVs,
  // normals and the weights of every important joint. Meshoptimizer accepts
  // up to 32 attributes. Lock vertices controlled by remaining joints.
  const use=new Map<number,number>(), vertices=new Set(indices)
  for(const v of vertices)for(let k=v*4;k<v*4+4;k++){
    const w=s.weights[k],j=s.joints[k]
    if(w>0) use.set(j,(use.get(j)??0)+w)
  }
  const channels=new Map([...use].sort((a,b)=>b[1]-a[1]).slice(0,26).map(([j],i)=>[j,i+5]))
  const stride=5+channels.size, n=s.positions.length/3
  const attrs=new Float32Array(n*stride), locks=new Uint8Array(n)
  for(const v of vertices){
    const a=v*stride
    for(let j=0;j<3;j++)attrs[a+j]=s.normals[v*3+j]
    for(let j=0;j<2;j++)attrs[a+j+3]=s.uvs[v*2+j]
    for(let k=v*4;k<v*4+4;k++){
      const channel=channels.get(s.joints[k])
      if(channel!==undefined)attrs[a+channel]+=s.weights[k]
      else if(s.weights[k]>.05)locks[v]=1
    }
  }
  const count=Math.max(4,Math.floor(indices.length/6))*3
  const [out]=MeshoptSimplifier.simplifyWithAttributes(
    Uint32Array.from(indices),Float32Array.from(s.positions),3,attrs,stride,
    [.25,.25,.25,.4,.4,...Array(channels.size).fill(.6)],locks,count,[0,.08,.16,.28][level],
    ['LockBorder','PreserveFolds','RegularizeLight'])
  // The existing writer packs a fresh, dense vertex table from the selected
  // original corners. No joint indices or skin weights are interpolated.
  if(out.length>=indices.length || out.length<3)return indices
  return Array.from(out)
}

// Separating the regions makes their shared edges borders. LockBorder
// prevents either side from collapsing vertices across a clothing seam.
function reducePiece(piece:Piece,level:number):Piece {
  if(!piece.mask)return {...piece,indices:reduce(piece,level)}
  const {table,triangles}=piece.mask
  const regions=new Map<number,number[]>()
  triangles.forEach((id,i)=>{
    let list=regions.get(id)
    if(!list)regions.set(id,list=[])
    list.push(piece.indices[3*i],piece.indices[3*i+1],piece.indices[3*i+2])
  })
  const indices:number[]=[],labels:number[]=[]
  for(const [id,input] of regions){
    const out=reduce({...piece,indices:input},level)
    for(let i=0;i<out.length;i+=3){
      indices.push(out[i],out[i+1],out[i+2])
      labels.push(id)
    }
  }
  return {...piece,indices,mask:{table,triangles:labels}}
}

export function skeletalDetails(groups:Piece[][],levels:number) {
  const chain=[groups]
  for(let level=1;level<levels;level++){
    let saved=0
    const next=chain.at(-1)!.map(group=>group.map(piece=>{
      const reduced=reducePiece(piece,level)
      saved+=piece.indices.length-reduced.indices.length
      return reduced
    }))
    // Tiny or fully constrained meshes may legitimately run out of collapses.
    if(!saved)break
    chain.push(next)
  }
  return chain
}
