import { InstancedMesh, Mesh, Triangle, Vector3, type Object3D } from 'three'
import { BodyTree, enclosed, triangles, type Branch } from './bodyTree'

function sample(tree:BodyTree, i:number, t:number, out:Vector3) {
  const a=tree.before,b=tree.after
  out.set(a[i]+t*(b[i]-a[i]),a[i+1]+t*(b[i+1]-a[i+1]),a[i+2]+t*(b[i+2]-a[i+2]))
}

function boxDistanceSq(p:Vector3,b:Branch) {
  const x=Math.max(0,b.minX-p.x,p.x-b.maxX)
  const y=Math.max(0,b.minY-p.y,p.y-b.maxY)
  const z=Math.max(0,b.minZ-p.z,p.z-b.maxZ)
  return x*x+y*y+z*z
}

// Scratch belongs to one solver. No per-particle or per-face allocations.
class Contact {
  readonly start=new Vector3()
  readonly end=new Vector3()
  private readonly lo=new Vector3()
  private readonly hi=new Vector3()
  private readonly face=new Triangle()
  private readonly moving=new Triangle()
  private readonly direction=new Vector3()
  private readonly normal=new Vector3()
  private readonly point=new Vector3()
  private readonly closest=new Vector3()
  private readonly outward=new Vector3()
  private readonly slide=new Vector3()
  private from=0
  private to=0
  private gap=0
  private nearest=0
  private hit=Infinity
  private thickness=0
  private deep=false
  private sweep=false

  solve(tree:BodyTree,gap:number,from:number,to:number) {
    this.lo.copy(this.start).min(this.end).addScalar(-gap)
    this.hi.copy(this.start).max(this.end).addScalar(gap)
    if(this.missed(tree.tree))return
    this.gap=gap
    this.from=from
    this.to=to
    this.hit=Infinity
    this.thickness=0
    this.deep=tree.initial && from===0 && boxDistanceSq(this.end,tree.tree)===0 &&
      (!!tree.orientation || enclosed(tree,this.end))
    this.nearest=this.deep?Infinity:gap*gap
    this.sweep=tree.moving || !this.start.equals(this.end)
    this.visit(tree,tree.tree)
    // Retain the side the particle approached from, even if it crossed
    // *both* walls of a thin object. Tangential travel remains unrestricted.
    if(this.hit!==Infinity){
      this.end.add(this.slide)
      return
    }
    if(this.nearest===Infinity || (!this.deep && this.nearest>=gap*gap))return
    const d=Math.sqrt(this.nearest)
    const separation=this.direction.subVectors(this.end,this.closest)
    const inside=tree.orientation!==0 ? separation.dot(this.outward)<0 : this.deep
    if(!inside && d>=gap)return
    if(d<gap*1e-6)this.end.copy(this.closest).addScaledVector(this.outward,gap)
    else this.end.copy(this.closest).addScaledVector(separation,(inside?-gap:gap)/d)
  }

  private missed(b:Branch) {
    const {lo,hi}=this
    return lo.x>b.maxX || hi.x<b.minX || lo.y>b.maxY || hi.y<b.minY || lo.z>b.maxZ || hi.z<b.minZ
  }

  private visit(tree:BodyTree,node:Branch) {
    const deep=this.deep && boxDistanceSq(this.end,node)<=this.nearest
    if(!deep && this.missed(node))return
    if(node.left && node.right){
      if(deep && boxDistanceSq(this.end,node.right)<boxDistanceSq(this.end,node.left)){
        this.visit(tree,node.right)
        this.visit(tree,node.left)
      }else{
        this.visit(tree,node.left)
        this.visit(tree,node.right)
      }
      return
    }
    const {faces}=tree
    const {face,end,lo,hi,point,normal,direction}=this
    const {a,b,c}=face
    for(let j=node.start;j<node.end;j+=3){
      const x=faces[j],y=faces[j+1],z=faces[j+2]
      sample(tree,x,this.to,a)
      sample(tree,y,this.to,b)
      sample(tree,z,this.to,c)
      if(!deep){
        const old=tree.before
        if(Math.min(a.x,b.x,c.x,old[x],old[y],old[z])>hi.x ||
           Math.max(a.x,b.x,c.x,old[x],old[y],old[z])<lo.x ||
           Math.min(a.y,b.y,c.y,old[x+1],old[y+1],old[z+1])>hi.y ||
           Math.max(a.y,b.y,c.y,old[x+1],old[y+1],old[z+1])<lo.y ||
           Math.min(a.z,b.z,c.z,old[x+2],old[y+2],old[z+2])>hi.z ||
           Math.max(a.z,b.z,c.z,old[x+2],old[y+2],old[z+2])<lo.z)continue
      }
      face.getNormal(normal)
      if(!normal.lengthSq())continue
      const d1=direction.subVectors(end,a).dot(normal)
      if(this.sweep && this.crossing(tree,x,y,z,d1))continue
      if(this.hit!==Infinity || d1*d1>=this.nearest)continue
      const distance=face.closestPointToPoint(end,point).distanceToSquared(end)
      if(distance<this.nearest){
        this.nearest=distance
        this.closest.copy(point)
        this.outward.copy(normal).multiplyScalar(tree.orientation || (d1<0?-1:1))
      }
    }
  }

  private timeSample(tree:BodyTree,x:number,y:number,z:number,time:number) {
    const {moving,from,to}=this
    const f=from+(to-from)*time
    sample(tree,x,f,moving.a)
    sample(tree,y,f,moving.b)
    sample(tree,z,f,moving.c)
    this.point.lerpVectors(this.start,this.end,time)
    moving.getNormal(this.direction)
    return this.direction.dot(this.point)-this.direction.dot(moving.a)
  }

  private crossing(tree:BodyTree,x:number,y:number,z:number,d1:number) {
    const {direction,normal,point,face,moving}=this
    const d0=tree.moving?this.timeSample(tree,x,y,z,0):direction.subVectors(this.start,face.a).dot(normal)
    if(d0*d1>0 || Math.abs(d0-d1)<this.gap*1e-7)return false
    // An embedded point may always escape a closed surface. An open
    // surface is two-sided, including a cloth backing with reversed normals.
    if(tree.orientation ? d0*tree.orientation<0 || d1*tree.orientation>0 : Math.abs(d0)<this.gap*1e-7)return false
    let t=d0/(d0-d1)
    if(tree.moving){
      // Refine the crossing in the moving face's frame, rather than casting
      // against its final pose. This also catches a hand overtaking a bead.
      let lower=0,upper=1,l=d0,h=d1
      for(let k=0;k<6;k++){
        t=lower+(upper-lower)*l/(l-h)
        const d=this.timeSample(tree,x,y,z,t)
        if(Math.abs(d)<this.gap*1e-5)break
        if((d>0)===(d0>0)){lower=t;l=d}
        else {upper=t;h=d}
      }
    }else{
      moving.copy(face)
      point.lerpVectors(this.start,this.end,t)
    }
    if(t>this.hit+1e-7 || !moving.getBarycoord(point,direction))return false
    let thickness=this.gap
    if(Math.min(direction.x,direction.y,direction.z)<-1e-6){
      // Round off the rim of a sheet. A particle whose center just misses
      // the triangle can still hit its edge with the side of its sphere.
      const radial=moving.closestPointToPoint(point,direction).distanceToSquared(point)
      if(radial>=this.gap*this.gap)return false
      thickness=Math.sqrt(this.gap*this.gap-radial)
    }
    // Coplanar neighbours share the crossing time. A full face contact
    // takes precedence over the rounded rim of the adjacent triangle.
    if(t>=this.hit-1e-7 && thickness<=this.thickness)return false
    this.thickness=thickness
    this.hit=t
    this.slide.copy(normal).multiplyScalar((tree.orientation||Math.sign(d0))*thickness-d1)
    return true
  }
}

/** Posed body surfaces in world space. A projection never edits a body
 * vertex. Both the moving body and the particle use the same substep.
 * In a mixed mesh only faces wholly in the anatomy mask are obstacles.
 */
export class BodyContacts {
  private readonly bodies:BodyTree[]=[]
  private readonly contact=new Contact()

  constructor(root:Object3D,dynamic:ReadonlyMap<Mesh,Float32Array>) {
    root.traverse(node=>{
      if(!(node instanceof Mesh) || node instanceof InstancedMesh || !node.geometry.attributes.position ||
         node.userData.swgstudioInk || node.userData.psdLayer || /^(?:ink|outlines?)[_ ]/i.test(node.name))return
      const mask=dynamic.get(node)
      if(mask && !mask.some(w=>w<0))return
      const faces=triangles(node,mask)
      if(faces.length)this.bodies.push(new BodyTree(node,faces))
    })
  }

  update(reset:boolean) {
    for(const body of this.bodies)body.update(reset)
  }

  project(previous:Float32Array,positions:Float32Array,invMass:Float32Array,radius:Float32Array,
          startFraction:number,endFraction:number) {
    const c=this.contact
    for(const body of this.bodies){
      if(!body.active)continue
      for(let i=0;i<invMass.length;i++){
        if(!(invMass[i]>0 && radius[i]>0))continue
        c.start.fromArray(previous,i*3)
        c.end.fromArray(positions,i*3)
        c.solve(body,radius[i],startFraction,endFraction)
        c.end.toArray(positions,i*3)
      }
    }
  }
}
