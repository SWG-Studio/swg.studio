import {Bone, Box3, InstancedMesh, Matrix3, Matrix4, Mesh, MeshBasicMaterial, Quaternion, SkinnedMesh, Vector3, type Object3D} from 'three'
import {collisionGap, isRigKind, isRigid, preset, type RigMaterial} from '../rigMaterials'
import {isInk, part, positions, type Plan, type Profiles} from '../illustrated/materialMotion'
import {matchInk} from '../illustrated/geometry'

type Ink = { mesh:Mesh; original:Float32Array; corners:Uint32Array }
type Drive = {profile:RigMaterial; origin:Vector3; reach:number}

function drive(node:Object3D|null,profiles:Profiles) {
  while(node){
    if(node.userData.swgstudioPhysicsBaked===true)return
    const explicit=profiles.get(node)
    if(explicit)return explicit
    const kind=node.userData.swgstudioSpring
    if(isRigKind(kind))return preset(kind)
    if(/^CanopyFringe_[LR]_/.test(node.name))return preset('fabric')
    if(!(node instanceof Bone))break
    node=node.parent
  }
}

function moving(p?:RigMaterial):p is RigMaterial {
  return !!p && !isRigid(p.kind) && p.motion>0 && p.pin<1 && collisionGap(p)>0
}

// A single painted body may include both skin and hair. Only the part of the
// skin weighted to accessory joints can receive secondary displacements.
// Negative mask = body, zero = attachment, positive = movable.
function jointWeights(mesh:Mesh,profiles:Profiles,rest:Float32Array){
  const count=rest.length/3
  const drivers:(Drive|undefined)[]=[]
  const {skinIndex,skinWeight}=mesh.geometry.attributes
  const skinned=mesh instanceof SkinnedMesh
  if(skinned){
    if(!mesh.skeleton || !skinIndex || !skinWeight || skinIndex.count!==count || skinWeight.count!==count)return
    const unbind=mesh.bindMatrix.clone().invert()
    for(const [i,bone] of mesh.skeleton.bones.entries()){
      const profile=drive(bone,profiles)
      if(!moving(profile))continue
      const origin=new Vector3().setFromMatrixPosition(mesh.skeleton.boneInverses[i].clone().invert()).applyMatrix4(unbind)
      drivers[i]={profile,origin,reach:0}
    }
  }else{
    const profile=drive(mesh.parent,profiles)
    if(moving(profile) && mesh.parent)
      drivers[0]={profile,origin:mesh.worldToLocal(mesh.parent.getWorldPosition(new Vector3())),reach:0}
  }
  if(!drivers.length)return
  const selected:(Drive|undefined)[]=new Array(count)
  const mask=new Float32Array(count).fill(-1), distance=new Float32Array(count)
  const p=new Vector3()
  for(let i=0;i<count;i++){
    let weight=0,best=0
    if(skinned){
      for(let j=0;j<skinWeight.itemSize;j++){
        const driver=drivers[skinIndex.getComponent(i,j)]
        const w=skinWeight.getComponent(i,j)
        if(!driver || w<=0)continue
        weight+=w
        if(w>best){selected[i]=driver;best=w}
      }
    }else{selected[i]=drivers[0];weight=1}
    const d=selected[i]
    if(!d)continue
    distance[i]=p.fromArray(rest,3*i).distanceTo(d.origin)
    d.reach=Math.max(d.reach,distance[i])
    mask[i]=weight
  }
  const materials:RigMaterial[]=[]
  let free=false
  for(let i=0;i<count;i++){
    const d=selected[i]
    if(!d)continue
    const fraction=distance[i]/Math.max(d.reach,1e-8)
    materials[i]=d.profile
    mask[i]=mask[i]<.08 || fraction<=d.profile.pin ? 0 : mask[i]
    if(mask[i]>0)free=true
  }
  if(free)return {mask,materials}
}

// Rotate the artist's normals by the surface change instead of replacing
// custom shading with the triangulation's raw face normals.
class ClothNormals {
  private readonly source
  private readonly base
  private readonly current
  private readonly a=new Vector3()
  private readonly b=new Vector3()
  private readonly c=new Vector3()
  private readonly q=new Quaternion()

  constructor(private readonly mesh:Mesh,private readonly indices:Uint32Array){
    const normal=mesh.geometry.attributes.normal
    this.source=new Float32Array(3*normal.count)
    this.current=new Float32Array(this.source.length)
    for(let i=0;i<normal.count;i++)this.a.fromBufferAttribute(normal,i).toArray(this.source,3*i)
    this.base=this.measure().slice()
  }
  private measure(){
    const {current,indices,a,b,c}=this
    const position=this.mesh.geometry.attributes.position
    current.fill(0)
    for(let i=0;i<indices.length;i+=3){
      a.fromBufferAttribute(position,indices[i])
      b.fromBufferAttribute(position,indices[i+1]).sub(a)
      c.fromBufferAttribute(position,indices[i+2]).sub(a)
      b.cross(c)
      for(let j=i;j<i+3;j++){
        const k=indices[j]*3
        current[k]+=b.x;current[k+1]+=b.y;current[k+2]+=b.z
      }
    }
    return current
  }
  write(restore:boolean){
    const normal=this.mesh.geometry.attributes.normal
    if(!restore)this.measure()
    for(let i=0;i<normal.count;i++){
      const k=3*i
      this.c.fromArray(this.source,k)
      if(!restore){
        this.a.fromArray(this.base,k).normalize()
        this.b.fromArray(this.current,k).normalize()
        if(this.a.lengthSq() && this.b.lengthSq())this.c.applyQuaternion(this.q.setFromUnitVectors(this.a,this.b))
      }
      normal.setXYZ(i,this.c.x,this.c.y,this.c.z)
    }
    normal.needsUpdate=true
  }
}

// Map a world-space correction through the inverse *blended* skin matrix.
// Applying only the inverse of the mesh transform fails at rotating joints.
export class Binding {
  private readonly linear=new Matrix3()
  private readonly bones:Matrix3[]=[]
  private readonly delta=new Vector3()
  private readonly offset:Float32Array
  private dirty=false
  private readonly normals?:ClothNormals
  readonly attribute
  readonly inkAttribute
  readonly indices
  readonly ids:Int32Array
  readonly samples:number[]=[]
  transfer?:{vertices:Uint32Array;weights:Float32Array}

  constructor(readonly mesh:Mesh,readonly rest:Float32Array,readonly mask:Float32Array,
    readonly materials:RigMaterial[],readonly loose:boolean,readonly ink?:Ink){
    this.attribute=mesh.geometry.attributes.position
    this.inkAttribute=ink?.mesh.geometry.attributes.position
    this.indices=part(mesh,rest).indices
    const normal=mesh.geometry.attributes.normal
    if(loose && normal?.array instanceof Float32Array && normal.itemSize===3 && !(mesh.material instanceof MeshBasicMaterial))
      this.normals=new ClothNormals(mesh,this.indices)
    this.ids=new Int32Array(mask.length).fill(-1)
    this.offset=new Float32Array(rest.length)
  }

  sample(i:number,p:Vector3){
    return this.mesh.getVertexPosition(i,p).applyMatrix4(this.mesh.matrixWorld)
  }

  private inverses(){
    const m=this.mesh
    if(!(m instanceof SkinnedMesh)){
      this.linear.setFromMatrix4(m.matrixWorld).invert()
      return
    }
    const left=new Matrix4().multiplyMatrices(m.matrixWorld,m.bindMatrixInverse)
    const composed=new Matrix4()
    for(let i=0;i<m.skeleton.bones.length;i++){
      const bone=m.skeleton.bones[i]
      composed.multiplyMatrices(left,bone.matrixWorld).multiply(m.skeleton.boneInverses[i]).multiply(m.bindMatrix)
      ;(this.bones[i]??=new Matrix3()).setFromMatrix4(composed)
    }
  }
  private inverse(i:number){
    if(!(this.mesh instanceof SkinnedMesh))return this.linear
    const {skinIndex,skinWeight}=this.mesh.geometry.attributes
    const e=this.linear.elements
    e.fill(0)
    for(let j=0;j<skinWeight.itemSize;j++){
      const w=skinWeight.getComponent(i,j)
      if(!w)continue
      const basis=this.bones[skinIndex.getComponent(i,j)].elements
      for(let k=0;k<9;k++)e[k]+=basis[k]*w
    }
    return this.linear.invert()
  }

  write(x:Float32Array,goal:Float32Array){
    const {delta,attribute,mask,ink,inkAttribute,offset}=this
    let changed=false
    for(const i of this.samples){
      const a=this.ids[i]*3
      if(mask[i]>0 && (x[a]!==goal[a] || x[a+1]!==goal[a+1] || x[a+2]!==goal[a+2])){changed=true;break}
    }
    if(!changed)return
    this.dirty=true
    this.inverses()
    for(let i=0;i<mask.length;i++){
      const a=this.ids[i]*3
      if(mask[i]<=0 || a<0)continue
      if(this.transfer){
        const {vertices,weights}=this.transfer
        delta.set(0,0,0)
        for(let j=3*i;j<3*i+3;j++){
          const n=vertices[j],w=weights[j]
          delta.x+=w*(x[n]-goal[n])
          delta.y+=w*(x[n+1]-goal[n+1])
          delta.z+=w*(x[n+2]-goal[n+2])
        }
      }else delta.set(x[a]-goal[a],x[a+1]-goal[a+1],x[a+2]-goal[a+2])
      delta.applyMatrix3(this.inverse(i))
      if(!Number.isFinite(delta.lengthSq()))delta.set(0,0,0)
      delta.toArray(offset,i*3)
      attribute.setXYZ(i,attribute.getX(i)+delta.x,attribute.getY(i)+delta.y,attribute.getZ(i)+delta.z)
    }
    attribute.needsUpdate=true
    this.normals?.write(false)
    if(ink && inkAttribute){
      for(let i=0;i<ink.corners.length;i++){
        const j=3*ink.corners[i]
        inkAttribute.setXYZ(i,inkAttribute.getX(i)+offset[j],inkAttribute.getY(i)+offset[j+1],inkAttribute.getZ(i)+offset[j+2])
      }
      inkAttribute.needsUpdate=true
    }
  }

  restore(){
    if(!this.dirty)return
    this.dirty=false
    const {attribute,rest,mask,ink,inkAttribute}=this
    this.normals?.write(true)
    for(let i=0;i<mask.length;i++)if(mask[i]>0)attribute.setXYZ(i,rest[3*i],rest[3*i+1],rest[3*i+2])
    attribute.needsUpdate=true
    if(ink && inkAttribute){
      const a=ink.original
      for(let i=0;i<ink.corners.length;i++)inkAttribute.setXYZ(i,a[3*i],a[3*i+1],a[3*i+2])
      inkAttribute.needsUpdate=true
    }
  }
}

export function bindings(plan:Plan,profiles:Profiles){
  const meshes:Mesh[]=[],ink:Mesh[]=[],bindings:Binding[]=[]
  const owners=new Map<ArrayBufferLike,number>(),dynamic=new Map<Mesh,Float32Array>()
  const bounds=new Box3(),box=new Box3()
  plan.root.traverse(o=>{
    if(!(o instanceof Mesh) || !o.geometry.attributes.position)return
    const a=o.geometry.attributes.position
    owners.set(a.array.buffer,(owners.get(a.array.buffer)??0)+1)
    if(isInk(o)){ink.push(o);dynamic.set(o,new Float32Array());return}
    meshes.push(o)
    box.makeEmpty()
    const v=new Vector3()
    for(let i=0;i<a.count;i++)box.expandByPoint(v.fromBufferAttribute(a,i))
    box.applyMatrix4(o.matrixWorld)
    bounds.union(box)
  })
  const size=bounds.getSize(new Vector3())
  const scale=Math.max(size.y,.5*size.x,.5*size.z,1e-5)
  const editable=(m:Mesh)=>{
    const attr=m.geometry.attributes.position
    return !(m instanceof InstancedMesh) && attr.itemSize===3 && attr.array instanceof Float32Array &&
      owners.get(attr.array.buffer)===1 && (!m.morphTargetInfluences?.length || m.geometry.morphTargetsRelative)
  }
  for(const mesh of meshes){
    if(mesh.userData.swgstudioPhysicsBaked===true)continue
    const surface=plan.parts.get(mesh)?.sheet, p=profiles.get(mesh)
    if(surface && moving(p)){
      const [base,outline]=surface.layers
      const mask=base.weights.map(w=>Math.min(1,Math.sqrt(w/surface.freeLength)))
      const border=outline?.corners?{mesh:outline.mesh,original:outline.original,corners:outline.corners}:undefined
      bindings.push(new Binding(mesh,base.original,mask,Array(mask.length).fill(p),true,border))
      dynamic.set(mesh,mask)
      continue
    }
    if(p && !isRigid(p.kind) && collisionGap(p)===0){dynamic.set(mesh,new Float32Array());continue}
    if(!editable(mesh) || mesh.userData.psdLayer)continue
    const original=positions(mesh)
    const driven=jointWeights(mesh,profiles,original)
    if(!driven)continue
    const outlines=ink.filter(o=>o.parent===mesh.parent && o.name.replace(/^(ink|outlines?)[_ ]/i,'')===mesh.name)
    let border:Ink|undefined
    if(outlines.length){
      const line=outlines[0]
      if(outlines.length!==1 || !editable(line))continue
      const vertices=positions(line)
      const corners=matchInk(part(mesh,original),part(line,vertices),scale)
      if(!corners)continue
      border={mesh:line,original:vertices,corners}
    }
    bindings.push(new Binding(mesh,original,driven.mask,driven.materials,false,border))
    dynamic.set(mesh,driven.mask)
  }
  return {bindings,dynamic,scale}
}
