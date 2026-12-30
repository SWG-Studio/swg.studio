import { Vector3 } from 'three'

type Face = {
  a:number; b:number; c:number
  vertices:number[]; edges:number[]
}
type Node = {
  lo:Vector3; hi:Vector3; count:number; group:number; movable:boolean
  left?:Node; right?:Node; face?:Face
}

function build(faces:Face[],group:Uint32Array,rest:Float32Array):Node {
  const lo=new Vector3(Infinity,Infinity,Infinity), hi=new Vector3(-Infinity,-Infinity,-Infinity)
  const node:Node={lo,hi,count:faces.length,group:group[faces[0].a],movable:true}
  if(faces.length===1){
    node.face=faces[0]
    return node
  }
  const sum=(f:Face,k:number)=>rest[3*f.a+k]+rest[3*f.b+k]+rest[3*f.c+k]
  const p=new Vector3()
  for(const f of faces){
    p.set(sum(f,0),sum(f,1),sum(f,2))
    lo.min(p);hi.max(p)
  }
  p.subVectors(hi,lo)
  const k=p.x>Math.max(p.y,p.z)?0:p.y>p.z?1:2
  faces.sort((a,b)=>sum(a,k)-sum(b,k))
  const mid=faces.length>>1
  node.left=build(faces.slice(0,mid),group,rest)
  node.right=build(faces.slice(mid),group,rest)
  if(node.left.group!==node.right.group)node.group=-1
  return node
}

function refit(node:Node,box:Float32Array,w:Float32Array){
  const a=node.left,b=node.right
  if(a && b){
    refit(a,box,w);refit(b,box,w)
    node.lo.copy(a.lo).min(b.lo)
    node.hi.copy(a.hi).max(b.hi)
    node.movable=a.movable||b.movable
    return
  }
  const {a:i,b:j,c:k}=node.face!
  node.movable=w[i]+w[j]+w[k]>0
  const x=6*i,y=6*j,z=6*k
  const {lo,hi}=node
  lo.x=Math.min(box[x],box[y],box[z])
  lo.y=Math.min(box[x+1],box[y+1],box[z+1])
  lo.z=Math.min(box[x+2],box[y+2],box[z+2])
  hi.x=Math.max(box[x+3],box[y+3],box[z+3])
  hi.y=Math.max(box[x+4],box[y+4],box[z+4])
  hi.z=Math.max(box[x+5],box[y+5],box[z+5])
}

function nearFace(box:Float32Array,i:number,node:Node) {
  i*=6
  return box[i]<=node.hi.x && box[i+1]<=node.hi.y && box[i+2]<=node.hi.z &&
    box[i+3]>=node.lo.x && box[i+4]>=node.lo.y && box[i+5]>=node.lo.z
}

function nearEdge(box:Float32Array,a:number,b:number,c:number,d:number) {
  a*=6;b*=6;c*=6;d*=6
  for(let k=0;k<3;k++){
    if(Math.max(box[a+k+3],box[c+k+3])<Math.min(box[b+k],box[d+k]) ||
       Math.max(box[b+k+3],box[d+k+3])<Math.min(box[a+k],box[c+k]))return false
  }
  return true
}

const clamp=(x:number)=>Math.max(0,Math.min(1,x))
function difference(out:Vector3,p:Float32Array,i:number,j:number){
  i*=3;j*=3
  return out.set(p[i]-p[j],p[i+1]-p[j+1],p[i+2]-p[j+2])
}
function move(p:Float32Array,i:number,n:Vector3,s:number){
  if(!s)return
  i*=3
  p[i]+=n.x*s;p[i+1]+=n.y*s;p[i+2]+=n.z*s
}

/** Swept contacts in world space. Each vertex and undirected edge has
 * one owner in the tree, even on a triangle fan. Avoid repeated impulses
 * on a shared feature and do no per-frame geometry allocation. */
export class ClothContacts {
  private readonly tree?:Node
  private readonly group:Uint32Array
  private readonly rest:Float32Array
  private readonly box:Float32Array
  private readonly predicted:Float32Array
  private readonly edges=new Set<number>()
  private readonly e=new Vector3()
  private readonly u=new Vector3()
  private readonly v=new Vector3()
  private readonly e0=new Vector3()
  private readonly u0=new Vector3()
  private readonly v0=new Vector3()
  private readonly normal=new Vector3()
  private readonly work=new Vector3()
  private readonly delta=new Vector3()
  private readonly start=new Vector3()
  private readonly initial=new Vector3()
  private old!:Float32Array
  private p!:Float32Array
  private w!:Float32Array
  private r!:Float32Array
  private self=false

  constructor(triangles:Uint32Array,group:Uint32Array,rest:Float32Array){
    this.group=group
    this.box=new Float32Array(6*group.length)
    this.rest=rest.slice()
    this.predicted=new Float32Array(rest.length)
    const faces:Face[]=[]
    const seen=new Uint8Array(group.length)
    const add=(a:number,b:number,c:number)=>{
      const face:Face={a,b,c,vertices:[],edges:[]}
      const edge=(i:number,j:number)=>{
        if(!seen[i]){face.vertices.push(i);seen[i]=1}
        if(i===j)return
        const key=this.key(i,j)
        if(!this.edges.has(key)){
          this.edges.add(key)
          face.edges.push(i,j)
        }
      }
      edge(a,b);edge(b,c);edge(c,a)
      if(a===b && a===c)face.edges.push(a,a)
      faces.push(face)
    }
    for(let i=0;i<triangles.length;i+=3)add(triangles[i],triangles[i+1],triangles[i+2])
    // Unmeshed particles (including isolated strand tips) act as spheres.
    for(let i=0;i<group.length;i++)if(!seen[i])add(i,i,i)
    if(faces.length)this.tree=build(faces,group,rest)
  }

  private key(a:number,b:number){
    return Math.min(a,b)*this.group.length+Math.max(a,b)
  }

  project(previous:Float32Array,positions:Float32Array,invMass:Float32Array,radius:Float32Array,self:boolean){
    if(!this.tree || !self && this.tree.group>=0)return
    this.old=previous;this.p=positions;this.w=invMass;this.r=radius;this.self=self
    // Test against the same swept paths for the entire pass. Otherwise
    // the first impulse can tilt a moving face and create a false crossing
    // for its next corner. Resolve depth against the updated positions.
    this.predicted.set(positions)
    for(let k=0;k<positions.length;k++){
      const i=Math.floor(k/3),j=k+3*i
      this.box[j]=Math.min(positions[k],previous[k])-radius[i]
      this.box[j+3]=Math.max(positions[k],previous[k])+radius[i]
    }
    refit(this.tree,this.box,invMass)
    this.visit(this.tree,this.tree)
  }

  private visit(x:Node,y:Node):void {
    if((!x.movable && !y.movable) || (!this.self && x.group>=0 && x.group===y.group))return
    if(x===y){
      if(x.left && x.right){
        this.visit(x.left,x.left);this.visit(x.right,x.right);this.visit(x.left,x.right)
      }
      return
    }
    if(x.hi.x<y.lo.x || x.hi.y<y.lo.y || x.hi.z<y.lo.z ||
       y.hi.x<x.lo.x || y.hi.y<x.lo.y || y.hi.z<x.lo.z)return
    if(x.count>1 && x.count>=y.count){
      this.visit(x.left!,y);this.visit(x.right!,y)
    }else if(y.count>1){
      this.visit(x,y.left!);this.visit(x,y.right!)
    }else{
      const f=x.face!,g=y.face!
      if(f.a===g.a||f.a===g.b||f.a===g.c||f.b===g.a||f.b===g.b||f.b===g.c||
         f.c===g.a||f.c===g.b||f.c===g.c)return
      if(g.a!==g.b && g.b!==g.c && g.c!==g.a)
        for(const i of f.vertices)if(nearFace(this.box,i,y))this.contact(i,g.a,g.b,g.c,false)
      if(f.a!==f.b && f.b!==f.c && f.c!==f.a)
        for(const i of g.vertices)if(nearFace(this.box,i,x))this.contact(i,f.a,f.b,f.c,false)
      for(let i=0;i<f.edges.length;i+=2)for(let j=0;j<g.edges.length;j+=2){
        const a=f.edges[i],b=g.edges[j],c=f.edges[i+1],d=g.edges[j+1]
        if(nearEdge(this.box,a,b,c,d))this.contact(a,b,c,d,true)
      }
    }
  }

  // Pair a vertex a with triangle bcd, or edge ac with edge bd. Both
  // cases share the separation vector e + s*u - t*v (s<=0 on a face).
  private contact(a:number,b:number,c:number,d:number,edge:boolean){
    const {old,predicted:p,w,r,e,u,v,e0,u0,v0,normal:n,delta,start,initial,work}=this
    if(!r[a]||!r[b]||!r[c]||!r[d]||!(w[a]+w[b]+w[c]+w[d]))return
    const i=edge?a:b
    difference(e,p,a,b);difference(u,p,c,i);difference(v,p,d,b)
    difference(e0,old,a,b);difference(u0,old,c,i);difference(v0,old,d,b)
    const before=n.crossVectors(u0,v0).dot(e0)
    const after=n.crossVectors(u,v).dot(e)
    const bound=2*Math.max(r[a],r[b],r[c],r[d])
    if(before*after>=0 && after*after>bound*bound*n.lengthSq())return
    if(before*after<0){
      // Test the moving features at coplanarity, not just at the end of
      // the step. A rotating triangle has a cubic signed volume in time.
      let lo=0,hi=1,left=before,right=after
      for(let j=0;j<10;j++){
        const t=j===0 || j===9 ? lo+(hi-lo)*left/(left-right) : (lo+hi)*.5
        start.lerpVectors(u0,u,t)
        initial.lerpVectors(v0,v,t)
        const f=n.crossVectors(start,initial).dot(delta.lerpVectors(e0,e,t))
        if(Math.abs(f)<=1e-7*(Math.abs(before)+Math.abs(after)))break
        if(f*before<0){hi=t;right=f}else{lo=t;left=f}
      }
      const den=n.lengthSq()
      const s=-delta.dot(work.crossVectors(initial,n))/den
      const t=delta.dot(work.crossVectors(n,start))/den
      if(edge?s>=0 && s<=1 && t>=0 && t<=1:s<=0 && t>=0 && t-s<=1){
        delta.copy(e).addScaledVector(u,s).addScaledVector(v,-t)
        start.copy(e0).addScaledVector(u0,s).addScaledVector(v0,-t)
        n.multiplyScalar(Math.sign(before)/Math.sqrt(den))
        this.resolve(a,b,c,d,s,t,edge,n)
        return
      }
      n.crossVectors(u,v)
    }
    const uu=u.dot(u),vv=v.dot(v),uv=u.dot(v),eu=e.dot(u),ev=e.dot(v)
    const det=n.lengthSq()
    let s=0,t=0
    if(edge){
      // Closest points on finite segments, including end caps and spheres.
      if(det>1e-12*uu*vv)s=clamp((ev*uv-eu*vv)/det)
      if(vv)t=clamp((ev+s*uv)/vv)
      if(uu)s=clamp((t*uv-eu)/uu)
    }else{
      if(det<=1e-12*uu*vv)return
      s=(ev*uv-eu*vv)/det
      t=(ev*uu-eu*uv)/det
      if(s>0 || t<0 || t-s>1)return
    }
    delta.copy(e).addScaledVector(u,s).addScaledVector(v,-t)
    start.copy(e0).addScaledVector(u0,s).addScaledVector(v0,-t)
    if(edge && det<=1e-12*uu*vv && start.dot(delta)<=0){
      // A collapsed edge has no plane normal. Use the first contact of
      // the swept spheres so a fast strand cannot jump through another.
      const gap=r[a]*(1-s)+r[c]*s+r[b]*(1-t)+r[d]*t
      const step=initial.subVectors(delta,start),length2=step.lengthSq()
      const f=start.dot(step),disc=f*f-length2*(start.lengthSq()-gap*gap)
      if(length2 && disc>=0){
        n.copy(start).addScaledVector(step,clamp((-f-Math.sqrt(disc))/length2))
        if(n.lengthSq()>0){
          this.resolve(a,b,c,d,s,t,edge,n.normalize())
          return
        }
      }
    }
    if(delta.lengthSq()>=bound*bound)return
    // A trajectory ending exactly on a face still has an incident side.
    // Its tangential displacement must not tilt the separation normal.
    if(before && before*after>=0 && det>1e-12*uu*vv && (!edge || s>0 && s<1 && t>0 && t<1))
      n.multiplyScalar(Math.sign(before)/Math.sqrt(det))
    else if(delta.lengthSq()>1e-20)n.copy(delta).normalize()
    else if(start.lengthSq()>1e-20)n.copy(start).normalize()
    else return
    this.resolve(a,b,c,d,s,t,edge,n)
  }

  private resolve(a:number,b:number,c:number,d:number,s:number,t:number,edge:boolean,n:Vector3){
    const {group,edges,w,r,rest,p,initial}=this
    if(group[a]===group[b] && (edges.has(this.key(a,b)) || edges.has(this.key(a,d)) ||
      (edge ? edges.has(this.key(c,b))||edges.has(this.key(c,d)) : edges.has(this.key(a,c)))))return
    const wa=edge?1-s:1,wb=edge?t-1:t-s-1,wc=s,wd=-t
    const margin=Math.abs(wa)*r[a]+Math.abs(wb)*r[b]+Math.abs(wc)*r[c]+Math.abs(wd)*r[d]
    if(this.delta.dot(n)>=margin)return
    const x=3*a,y=3*b,z=3*c,u=3*d
    const distance=n.x*(p[x]*wa+p[y]*wb+p[z]*wc+p[u]*wd)+
      n.y*(p[x+1]*wa+p[y+1]*wb+p[z+1]*wc+p[u+1]*wd)+
      n.z*(p[x+2]*wa+p[y+2]*wb+p[z+2]*wc+p[u+2]*wd)
    if(distance>=margin)return
    initial.set(rest[x]*wa+rest[y]*wb+rest[z]*wc+rest[u]*wd,
      rest[x+1]*wa+rest[y+1]*wb+rest[z+1]*wc+rest[u+1]*wd,
      rest[x+2]*wa+rest[y+2]*wb+rest[z+2]*wc+rest[u+2]*wd)
    // Layers and seam duplicates may intentionally touch in the bind pose.
    // Don't create a separating impulse from their initial overlap alone.
    const clearance=edge?Math.min(margin,Math.max(initial.length(),this.start.length())):
      Math.min(margin,Math.max(Math.abs(initial.dot(n)),Math.abs(this.start.dot(n))))
    const depth=clearance-distance
    if(depth<=0)return
    const ia=w[a]*wa,ib=w[b]*wb,ic=w[c]*wc,id=w[d]*wd
    // Bound leverage next to fully fixed seams. A tiny free contribution
    // must not move an entire triangle several orders of magnitude farther.
    const norm=Math.max(ia*wa+ib*wb+ic*wc+id*wd,.5*Math.max(Math.abs(ia),Math.abs(ib),Math.abs(ic),Math.abs(id)))
    if(!norm)return
    const scale=depth/norm
    move(p,a,n,ia*scale);move(p,b,n,ib*scale);move(p,c,n,ic*scale);move(p,d,n,id*scale)
  }
}
