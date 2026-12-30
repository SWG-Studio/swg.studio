import type { Mesh, Object3D } from 'three'
import { collisionGap, type RigMaterial } from '../rigMaterials'
import { earParts, shapeEar, type earFrame } from './ears'
import type { AvatarData, Layer, Values } from './keyforms'
import type { LayerMotion } from './materialMotion'

export type ContactPart = {
  mesh: Mesh; definition: Layer; sample: Float32Array; motion: LayerMotion
  dx: number; dy: number; clipped?:Float32Array
}

type Frame = { co:number; si:number; values:Values; ears:Map<string,ReturnType<typeof earFrame>> }

type Point = {index:number; x:number; y:number; dx:number; dy:number; tx:number; ty:number}
type Edge = {a:Point; b:Point}

class Bounds {
  left=Infinity; top=Infinity; right=-Infinity; bottom=-Infinity
  clear(){
    this.left=this.top=Infinity
    this.right=this.bottom=-Infinity
  }
  add(p:Point){
    this.left=Math.min(this.left,p.x,p.x+p.dx)
    this.right=Math.max(this.right,p.x,p.x+p.dx)
    this.top=Math.min(this.top,p.y,p.y+p.dy)
    this.bottom=Math.max(this.bottom,p.y,p.y+p.dy)
  }
  overlaps(b:Bounds,gap:number){
    return this.left<=b.right+gap && this.right+gap>=b.left && this.top<=b.bottom+gap && this.bottom+gap>=b.top
  }
}

// Small strips of adjacent boundary edges. Their swept bounds are cheaper
// to refit than rebuilding a spatial index every time the head turns.
class Strip extends Bounds {
  constructor(readonly edges:Edge[]) {super()}
  refit(){
    this.clear()
    let area=0
    for(const {a,b} of this.edges){
      this.add(a)
      this.add(b)
      area+=a.x*b.y-a.y*b.x
      a.tx+=b.x-a.x
      a.ty+=b.y-a.y
      b.tx+=b.x-a.x
      b.ty+=b.y-a.y
    }
    return area
  }
}

// Only the outside edges and holes of the triangulated paint can make
// contact. Leave shared interior edges out, including diagonal cell splits.
function boundary(layer:Layer){
  const unique=new Map<number,number>()
  const indices=layer.indices, count=layer.uvs.length/2
  for(let i=0;i<indices.length;i+=3){
    for(let j=0;j<3;j++){
      const a=indices[i+j], b=indices[i+(j+1)%3]
      const edge=Math.min(a,b)*count+Math.max(a,b)
      if(!unique.delete(edge))unique.set(edge,a*count+b)
    }
  }
  const points=new Map<number,Point>()
  function point(index:number){
    let p=points.get(index)
    if(!p)points.set(index,p={index:2*index+1,x:0,y:0,dx:0,dy:0,tx:0,ty:0})
    return p
  }
  const edges:Edge[]=[]
  for(const key of unique.values())edges.push({a:point(Math.floor(key/count)),b:point(key%count)})
  // Nearby UVs stay near each other as the pose changes. Organize by
  // the dominant UV axis so opposite edges don't share one long strip.
  const coords=layer.uvs
  function partition(input:Edge[],out:Strip[]){
    if(input.length<=12){
      out.push(new Strip(input))
      return
    }
    let x=Infinity,y=Infinity,u=-Infinity,v=-Infinity
    for(const {a,b} of input){
      const x0=coords[a.index-1]+coords[b.index-1], y0=coords[a.index]+coords[b.index]
      x=Math.min(x,x0);y=Math.min(y,y0);u=Math.max(u,x0);v=Math.max(v,y0)
    }
    const offset=u-x>v-y?1:0
    const mid=(e:Edge)=>coords[e.a.index-offset]+coords[e.b.index-offset]
    input.sort((a,b)=>mid(a)-mid(b))
    const half=input.length>>1
    partition(input.slice(0,half),out)
    partition(input.slice(half),out)
  }
  const strips:Strip[]=[]
  partition(edges,strips)
  return {points:[...points.values()],strips}
}

// Work in canvas pixels in the rig's local plane. The same head roll,
// manual offsets and layer transforms must affect both ends of the sweep.
class Outline extends Bounds {
  readonly contour
  fraction=1
  gap=0
  moving=false
  winding=0
  hold=0
  constructor(readonly part:ContactPart) {
    super()
    this.contour=boundary(part.definition)
  }

  pose(data:AvatarData,frame:Frame,clearance:number){
    const {motion,definition:l,dx,dy,mesh}=this.part
    const sample=this.part.clipped??this.part.sample
    const {pivot,width,height,ppu}=data
    const primary=motion.primary??sample
    const co=l.roll?frame.co:1, si=l.roll?frame.si:0
    const side=l.id.slice(-1), ear=earParts.test(l.id)?frame.ears.get(side):undefined
    if(mesh.matrixAutoUpdate)mesh.updateMatrix()
    const e=mesh.matrix.elements
    const xx=e[0]*co-e[4]*si,xy=-e[0]*si-e[4]*co
    const yx=e[1]*co-e[5]*si,yy=-e[1]*si-e[5]*co
    const tx=pivot[0]-width/2,ty=height-pivot[1]
    const x0=e[0]*tx+e[4]*ty+ppu*e[12]+xx*(dx-pivot[0])+xy*(dy-pivot[1])
    const y0=e[1]*tx+e[5]*ty+ppu*e[13]+yx*(dx-pivot[0])+yy*(dy-pivot[1])
    this.clear()
    this.hold=0
    this.moving=false
    this.fraction=1
    this.gap=clearance
    for(const p of this.contour.points){
      const i=p.index
      let x=primary[i], y=primary[i+1], u=sample[i], v=sample[i+1]
      if(ear){
        ;[x,y]=shapeEar(ear,side==='R'?-1:1,frame.values,x,y)
        ;[u,v]=shapeEar(ear,side==='R'?-1:1,frame.values,u,v)
      }
      p.x=xx*x+xy*y+x0
      p.y=yx*x+yy*y+y0
      p.dx=xx*(u-x)+xy*(v-y)
      p.dy=yx*(u-x)+yy*(v-y)
      p.tx=p.ty=0
      if(p.dx || p.dy)this.moving=true
      this.add(p)
    }
    let area=0
    for(const strip of this.contour.strips)area+=strip.refit()
    this.winding=Math.sign(area)
  }

  // A painted seam may already touch an accessory. Extend the held region
  // up to contact so the rest of the tail or fabric can still move freely.
  anchor(p:Point) {
    const {sample,motion}=this.part
    const i=p.index
    const rest=motion.primary!
    this.hold=Math.max(this.hold,Math.hypot(sample[i]-rest[i],sample[i+1]-rest[i+1]))
  }

  // Overlapping pieces are intentional in painted rigs. Never push apart
  // vertices already covered by the other layer in this frame's primary pose.
  covers(p:Point) {
    let inside=false
    for(const strip of this.contour.strips){
      if(strip.right<p.x || strip.top>p.y || strip.bottom<p.y)continue
      for(const {a,b} of strip.edges){
        if((a.y>p.y)!==(b.y>p.y) && p.x<a.x+(b.x-a.x)*(p.y-a.y)/(b.y-a.y))inside=!inside
      }
    }
    return inside
  }
}

// Conservative advancement of a point against a moving segment. The
// separating normal gives an upper bound on closing speed, so even a tip
// crossing a thin piece in a single frame stops at the near edge.
function hit(p:Point,a:Point,b:Point,part:Outline,other:Outline,gap:number){
  const f=part.fraction,g=other.fraction
  const x=p.x-a.x,y=p.y-a.y,ux=b.x-a.x,uy=b.y-a.y
  const dx=p.dx*f-a.dx*g,dy=p.dy*f-a.dy*g
  const du=(b.dx-a.dx)*g,dv=(b.dy-a.dy)*g
  let t=0
  for(let step=0;step<10;step++){
    const px=x+t*dx,py=y+t*dy,ex=ux+t*du,ey=uy+t*dv
    const w=Math.min(1,Math.max(0,(px*ex+py*ey)/(ex*ex+ey*ey||1)))
    const nx=px-w*ex,ny=py-w*ey
    const d=Math.sqrt(nx*nx+ny*ny)
    if(!step){
      // Touching outlines with opposed normals may slide apart but may
      // not move into one another. Coincident paint follows its own pose.
      if(d<1e-6){
        const facing=part.winding*other.winding*(p.tx*ex+p.ty*ey)
        if(facing< -.35*Math.sqrt((ex*ex+ey*ey)*(p.tx*p.tx+p.ty*p.ty))){
          const pointSpeed=other.winding*(ex*p.dy-ey*p.dx)
          const edgeSpeed=other.winding*(ex*(a.dy+w*(b.dy-a.dy))-ey*(a.dx+w*(b.dx-a.dx)))
          if(pointSpeed-edgeSpeed>1e-6){
            if(pointSpeed>1e-6)part.anchor(p)
            if(edgeSpeed< -1e-6){other.anchor(a);other.anchor(b)}
          }
        }
        return 1
      }
      gap=Math.min(gap,.95*d)
    }
    if(d<=gap+1e-6)return t
    const closing=Math.max(0,nx*du+ny*dv)-nx*dx-ny*dy
    if(closing<=1e-9)return 1
    t+=(d-gap)*d/closing
    if(t>=1)return 1
  }
  return t
}

function firstHit(part:Outline,other:Outline,gap:number){
  let first=1
  for(const p of part.contour.points){
    const x=p.x+p.dx*part.fraction,y=p.y+p.dy*part.fraction
    const left=Math.min(x,p.x)-gap,right=Math.max(x,p.x)+gap
    const top=Math.min(y,p.y)-gap,bottom=Math.max(y,p.y)+gap
    if(left>other.right||right<other.left||top>other.bottom||bottom<other.top)continue
    let candidate=first
    for(const strip of other.contour.strips){
      if(left>strip.right || right<strip.left || top>strip.bottom || bottom<strip.top)continue
      for(const {a,b} of strip.edges){
        if(Math.min(a.x,b.x,a.x+a.dx,b.x+b.dx)>right || Math.max(a.x,b.x,a.x+a.dx,b.x+b.dx)<left ||
          Math.min(a.y,b.y,a.y+a.dy,b.y+b.dy)>bottom || Math.max(a.y,b.y,a.y+a.dy,b.y+b.dy)<top)continue
        candidate=Math.min(candidate,hit(p,a,b,part,other,gap))
      }
    }
    if(candidate<first && !other.covers(p))first=candidate
  }
  return first
}

function anatomy(data:AvatarData,layer:Layer){
  const role=data.generation?.roles[layer.id]
  if(role)return /^(face|neck|ear|body)$/.test(role)
  const name=(layer.placement?.name??layer.id).replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[^a-zA-Z]+/g,' ')
  return /\b(face|head|ears?|neck|shoulders?|body|torso|chest|arms?|hands?|legs?|hips?)\b/i.test(name)
}

/** Restrict only the incremental swing on an art mesh. The primary pose
 * keeps its attachment, manual adjustments and authored deformation.
 * There is no accumulated collision state to leak across a seek or export. */
export class LayerContacts {
  private outlines=new Map<ContactPart,Outline>()
  private active:Outline[]=[]
  constructor(private data:AvatarData) {}

  solve(parts:ContactPart[],materials:ReadonlyMap<Object3D,RigMaterial>,frame:Frame){
    this.active.length=0
    if(!parts.some(p=>p.motion.primary))return
    for(const part of parts){
      const {definition:l,mesh}=part
      if(l.maskIds.length || !mesh.visible || part.sample[0]<=.001)continue
      const material=materials.get(mesh)
      if(!material && !anatomy(this.data,l))continue
      const clearance=material?collisionGap(material):0
      if(material && !clearance)continue
      let outline=this.outlines.get(part)
      if(!outline)this.outlines.set(part,outline=new Outline(part))
      outline.pose(this.data,frame,clearance*this.data.height*.003)
      this.active.push(outline)
    }

    // Solve against the body before other accessories. Recheck when a part
    // stops early and a second moving layer can no longer follow behind it.
    this.active.sort((a,b)=>Number(a.moving)-Number(b.moving))
    for(let pass=0;pass<4;pass++){
      let changed=false
      for(let i=0;i<this.active.length;i++){
        const a=this.active[i]
        for(let j=i+1;j<this.active.length;j++){
          const b=this.active[j]
          if(!a.moving && !b.moving)continue
          const gap=a.gap+b.gap
          if(!a.overlaps(b,gap))continue
          const f=Math.min(firstHit(a,b,gap),firstHit(b,a,gap))
          if(f>=1-1e-5)continue
          if(a.moving)a.fraction*=f
          b.fraction*=f
          changed=true
        }
      }
      if(!pass)for(const layer of this.active)if(layer.hold){
        const p=layer.part
        p.clipped=p.motion.constrain(p.sample,1,layer.hold)
        layer.pose(this.data,frame,layer.gap)
        changed=true
      }
      if(!changed)break
    }
    for(const layer of this.active)if(layer.fraction<1){
      const p=layer.part
      p.clipped=p.motion.constrain(p.clipped??p.sample,layer.fraction)
    }
  }
}
