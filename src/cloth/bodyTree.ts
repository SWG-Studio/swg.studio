import { Matrix4, Mesh, SkinnedMesh, Vector3 } from 'three'

// Triangles reference offsets into the world-position buffers. Keep the
// acceleration structure separate from the source geometry and draw order.
export type Branch = {
  minX:number; minY:number; minZ:number; maxX:number; maxY:number; maxZ:number
  start:number; end:number; left?:Branch; right?:Branch
}

function partition(faces:Uint32Array, p:Float32Array, start:number, end:number):Branch {
  const node:Branch={start,end,minX:0,minY:0,minZ:0,maxX:0,maxY:0,maxZ:0}
  if(end-start<=18)return node
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity]
  for(let j=start;j<end;j+=3)for(let k=0;k<3;k++){
    const v=p[faces[j]+k]+p[faces[j+1]+k]+p[faces[j+2]+k]
    lo[k]=Math.min(lo[k],v)
    hi[k]=Math.max(hi[k],v)
  }
  let axis=0
  for(let k=1;k<3;k++)if(hi[k]-lo[k]>hi[axis]-lo[axis])axis=k
  const cut=(lo[axis]+hi[axis])*.5
  let mid=start
  for(let j=start;j<end;j+=3){
    if(p[faces[j]+axis]+p[faces[j+1]+axis]+p[faces[j+2]+axis]>=cut)continue
    for(let k=0;k<3;k++){
      const tmp=faces[mid+k]
      faces[mid+k]=faces[j+k]
      faces[j+k]=tmp
    }
    mid+=3
  }
  // Bound the recursion even on completely coincident or very skewed input.
  if(Math.min(mid-start,end-mid)<(end-start)*.1)mid=start+3*Math.floor((end-start)/6)
  node.left=partition(faces,p,start,mid)
  node.right=partition(faces,p,mid,end)
  return node
}

function refit(node:Branch, faces:Uint32Array, p:Float32Array, old:Float32Array) {
  const a=node.left,b=node.right
  if(a && b){
    refit(a,faces,p,old)
    refit(b,faces,p,old)
    node.minX=Math.min(a.minX,b.minX)
    node.minY=Math.min(a.minY,b.minY)
    node.minZ=Math.min(a.minZ,b.minZ)
    node.maxX=Math.max(a.maxX,b.maxX)
    node.maxY=Math.max(a.maxY,b.maxY)
    node.maxZ=Math.max(a.maxZ,b.maxZ)
    return
  }
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity
  for(let j=node.start;j<node.end;j++){
    const i=faces[j]
    x0=Math.min(x0,p[i],old[i]); x1=Math.max(x1,p[i],old[i])
    y0=Math.min(y0,p[i+1],old[i+1]); y1=Math.max(y1,p[i+1],old[i+1])
    z0=Math.min(z0,p[i+2],old[i+2]); z1=Math.max(z1,p[i+2],old[i+2])
  }
  node.minX=x0;node.minY=y0;node.minZ=z0
  node.maxX=x1;node.maxY=y1;node.maxZ=z1
}

// Only an oriented closed shell defines an inside. Weld UV seams for this
// test, without changing the solver's or renderer's vertex numbering.
function winding(faces:Uint32Array, p:Float32Array) {
  const n=p.length/3
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity
  for(const i of faces){
    minX=Math.min(minX,p[i]);maxX=Math.max(maxX,p[i])
    minY=Math.min(minY,p[i+1]);maxY=Math.max(maxY,p[i+1])
    minZ=Math.min(minZ,p[i+2]);maxZ=Math.max(maxZ,p[i+2])
  }
  if(minX===maxX||minY===maxY||minZ===maxZ)return 0
  const step=131070/Math.max(maxX-minX,maxY-minY,maxZ-minZ)
  const verts=new Map<number,number>()
  const welded=new Uint32Array(n)
  for(const i of faces){
    if(welded[i/3])continue
    const key=(Math.round((p[i]-minX)*step)*131072+Math.round((p[i+1]-minY)*step))*131072+Math.round((p[i+2]-minZ)*step)
    let id=verts.get(key)
    if(id===undefined)verts.set(key,id=verts.size+1)
    welded[i/3]=id
  }
  const edges=new Set<number>()
  function edge(a:number,b:number) {
    if(!edges.delete(b*(n+1)+a))edges.add(a*(n+1)+b)
  }
  let volume=0
  const u=new Vector3(),v=new Vector3(),w=new Vector3(),origin=new Vector3(minX,minY,minZ)
  for(let j=0;j<faces.length;j+=3){
    const i=faces[j],k=faces[j+1],l=faces[j+2]
    const a=welded[i/3],b=welded[k/3],c=welded[l/3]
    if(a===b||a===c||b===c)continue
    edge(a,b);edge(b,c);edge(c,a)
    u.fromArray(p,i).sub(origin)
    v.fromArray(p,k).sub(origin)
    w.fromArray(p,l).sub(origin)
    volume+=u.dot(v.cross(w))
  }
  return edges.size===0?Math.sign(volume):0
}

// Mixed skin, split face primitives and sleeve openings can leave a real
// body surface with a boundary. Only at initialization or on a seek, test
// whether the closest walls in opposite directions enclose the particle.
// Each line is tested against the *actual posed triangles*. A dangling
// sheet on one side or two stacked parallel layers cannot imply a volume.
function walls(tree:BodyTree,point:Vector3,axis:number) {
  const a=(axis+1)%3, b=(axis+2)%3
  const x=point.getComponent(a), y=point.getComponent(b), z=point.getComponent(axis)
  const {faces,after:p}=tree
  let front=Infinity,back=-Infinity,frontSign=0,backSign=0
  function visit(node:Branch) {
    if(axis!==0 && (point.x<node.minX || point.x>node.maxX) ||
       axis!==1 && (point.y<node.minY || point.y>node.maxY) ||
       axis!==2 && (point.z<node.minZ || point.z>node.maxZ))return
    if(node.left && node.right){
      visit(node.left)
      visit(node.right)
      return
    }
    for(let j=node.start;j<node.end;j+=3){
      const i=faces[j],k=faces[j+1],l=faces[j+2]
      const u=p[k+a]-p[i+a],v=p[k+b]-p[i+b],s=p[l+a]-p[i+a],t=p[l+b]-p[i+b]
      const det=u*t-v*s
      if(!det)continue
      const dx=x-p[i+a],dy=y-p[i+b]
      const m=(dx*t-dy*s)/det,n=(dy*u-dx*v)/det
      if(m<-1e-7 || n<-1e-7 || m+n>1+1e-7)continue
      const depth=p[i+axis]+m*(p[k+axis]-p[i+axis])+n*(p[l+axis]-p[i+axis])-z
      if(depth>=0 && depth<front){front=depth;frontSign=Math.sign(det)}
      if(depth<0 && depth>back){back=depth;backSign=Math.sign(det)}
    }
  }
  visit(tree.tree)
  return frontSign===-backSign?frontSign:0
}

export function enclosed(tree:BodyTree,point:Vector3) {
  const x=walls(tree,point,0)
  if(!x && !(tree.mesh instanceof SkinnedMesh))return false
  const z=walls(tree,point,2)
  if(tree.mesh instanceof SkinnedMesh){
    if(x && x===z)return true
    if(!x && !z)return false
    const y=walls(tree,point,1)
    return !!y && (y===x || y===z)
  }
  return x===z && x===walls(tree,point,1)
}

export function triangles(mesh:Mesh, mask?:Float32Array) {
  const {index,attributes,drawRange,groups}=mesh.geometry
  const count=index?.count??attributes.position.count, result:number[]=[]
  const material=mesh.material
  function add(start:number,end:number) {
    start=Math.max(start,drawRange.start)
    end=Math.min(end,drawRange.start+drawRange.count,count)
    for(let i=start;i+2<end;i+=3){
      const a=index?index.getX(i):i,b=index?index.getX(i+1):i+1,c=index?index.getX(i+2):i+2
      if(mask && !(mask[a]<0 && mask[b]<0 && mask[c]<0))continue
      result.push(3*a,3*b,3*c)
    }
  }
  if(Array.isArray(material)){
    for(const group of groups)if(material[group.materialIndex??0]?.visible)add(group.start,group.start+group.count)
  }else add(0,count)
  return Uint32Array.from(result)
}

export class BodyTree {
  readonly tree:Branch
  readonly sign:number
  orientation=0
  active=false
  initial=true
  before:Float32Array
  after:Float32Array
  private readonly skin:Matrix4[]=[]
  private readonly world=new Matrix4()
  private readonly point=new Vector3()
  private readonly offset=new Vector3()
  private readonly sum=new Vector3()
  private readonly transform=new Matrix4()
  private version=-1
  moving=false

  constructor(readonly mesh:Mesh,readonly faces:Uint32Array) {
    const position=mesh.geometry.attributes.position
    const p=new Float32Array(position.count*3)
    for(let i=0;i<position.count;i++)this.point.fromBufferAttribute(position,i).toArray(p,i*3)
    this.tree=partition(faces,p,0,faces.length)
    this.sign=winding(faces,p)
    this.before=p
    this.after=new Float32Array(p.length)
    if(mesh instanceof SkinnedMesh)this.skin=mesh.skeleton.bones.map(()=>new Matrix4())
  }

  private visible() {
    const m=this.mesh.material
    if(Array.isArray(m)?!m.some(mat=>mat.visible):!m.visible)return false
    for(let n:Mesh['parent']=this.mesh;n;n=n.parent)if(!n.visible)return false
    return true
  }

  update(reset:boolean) {
    this.initial=reset || !this.active
    this.active=this.visible()
    if(!this.active)return
    const {mesh,point,sum,offset,transform,skin}=this
    const pos=mesh.geometry.attributes.position
    const version='version' in pos?pos.version:pos.data.version
    // A rigid obstacle that stopped moving needs one final refit to drop
    // its old swept bounds. Static props then cost no skinning or refits.
    if(!skin.length && !mesh.morphTargetInfluences?.length && this.version===version &&
        !this.initial && this.world.equals(mesh.matrixWorld)){
      if(this.moving){
        this.before.set(this.after)
        refit(this.tree,this.faces,this.after,this.before)
        this.moving=false
      }
      return
    }
    this.moving=!this.initial
    this.version=version
    this.world.copy(mesh.matrixWorld)
    const out=this.before
    this.before=this.after
    this.after=out
    this.orientation=this.sign*Math.sign(this.world.determinant())
    if(mesh instanceof SkinnedMesh){
      // Compute each posed bone matrix once per frame, not once per
      // influence on every vertex. Sample the same morphs as the renderer.
      const {skinWeight,skinIndex}=mesh.geometry.attributes
      const {bones,boneInverses}=mesh.skeleton
      transform.multiplyMatrices(this.world,mesh.bindMatrixInverse)
      for(let k=0;k<skin.length;k++){
        skin[k].multiplyMatrices(transform,bones[k].matrixWorld).multiply(boneInverses[k]).multiply(mesh.bindMatrix)
      }
      for(let i=0;i<pos.count;i++){
        if(mesh.morphTargetInfluences?.length)Mesh.prototype.getVertexPosition.call(mesh,i,point)
        else point.fromBufferAttribute(pos,i)
        sum.set(0,0,0)
        for(let k=0;k<4;k++){
          const w=skinWeight.getComponent(i,k)
          if(w)sum.addScaledVector(offset.copy(point).applyMatrix4(skin[skinIndex.getComponent(i,k)]),w)
        }
        sum.toArray(out,i*3)
      }
    }else{
      for(let i=0;i<pos.count;i++)mesh.getVertexPosition(i,point).applyMatrix4(this.world).toArray(out,i*3)
    }
    if(this.initial)this.before.set(out)
    refit(this.tree,this.faces,out,this.before)
  }
}
