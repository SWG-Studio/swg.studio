import {
  Bone,Box3,Float32BufferAttribute,Group,Matrix3,Matrix4,Mesh,Skeleton,SkinnedMesh,
  Uint16BufferAttribute,Vector3,VectorKeyframeTrack,type BufferGeometry,type KeyframeTrack,
} from 'three'
import type {Model} from '../project'
import {fitCurves,type Curve} from './boneFit'
import {ShapeMotion} from './shapeMotion'
import type {ScaleCorrection} from './scaleMotion'

export function bakedTargets(mesh:Mesh){
  const count=mesh.userData.swgstudioPhysicsTargets
  return Number.isInteger(count)&&count>0&&count<=(mesh.morphTargetInfluences?.length??0)?count:0
}

// The animated part has been captured by ShapeMotion. Keep the reference
// pose and any static adjustments in the exported geometry.
export function bakeBaseShapes(models:Map<string,Model>,tracks:KeyframeTrack[]){
  const weights=new Map<string,KeyframeTrack>()
  for(let i=tracks.length-1;i>=0;i--){
    if(!tracks[i].name.endsWith('.morphTargetInfluences'))continue
    weights.set(tracks[i].name,tracks[i])
    tracks.splice(i,1)
  }
  const v=new Vector3(),d=new Vector3(),start=new Vector3()
  for(const model of models.values())for(const mesh of model.original.keys()){
    const original=mesh.morphTargetInfluences
    if(!original?.length)continue
    const first=weights.get(mesh.uuid+'.morphTargetInfluences')?.values??original
    const count=original.length-bakedTargets(mesh)
    // Identical source meshes may have different expression presets.
    const g=mesh.geometry=mesh.geometry.clone()
    for(const name of ['position','normal','color'] as const){
      const base=g.attributes[name],morphs=g.morphAttributes[name]
      if(!base||!morphs?.length)continue
      for(let i=0;i<base.count;i++){
        v.copy(start.fromBufferAttribute(base,i))
        for(let k=0;k<count;k++)if(first[k] && morphs[k]){
          d.fromBufferAttribute(morphs[k],i)
          if(!g.morphTargetsRelative)d.sub(start)
          v.addScaledVector(d,first[k])
        }
        if(name==='normal')v.normalize()
        base.setXYZ(i,v.x,v.y,v.z)
      }
    }
    g.morphAttributes={}
    g.boundingBox=null
    g.boundingSphere=null
    mesh.morphTargetDictionary=undefined
    mesh.morphTargetInfluences=undefined
    delete mesh.userData.swgstudioPhysicsTargets
  }
}

// A loose surface can have its own animated transform or sit under a joint.
// Keep that transform on a parent of its new skeleton. glTF ignores the
// transform on a skinned mesh itself.
function bindLoose(model:Model,mesh:Mesh,tracks:KeyframeTrack[],label:string){
  const holder=new Group()
  holder.name=label+'_Mount'
  holder.position.copy(mesh.position)
  holder.quaternion.copy(mesh.quaternion)
  holder.scale.copy(mesh.scale)
  if(mesh===model.root){
    const wrapper=new Group()
    mesh.parent?.add(wrapper)
    wrapper.add(mesh)
    model.root=wrapper
  }
  const parent=mesh.parent!
  parent.remove(mesh)
  parent.add(holder)
  for(const child of [...mesh.children])holder.add(child)
  for(const track of tracks)if(track.name.startsWith(mesh.uuid+'.'))
    track.name=holder.uuid+track.name.slice(mesh.uuid.length)
  const root=new Bone()
  root.name=label+'_Pin'
  root.userData.swgstudioPhysicsBaked=true
  holder.add(root)
  const skin=new SkinnedMesh(mesh.geometry,mesh.material)
  skin.name=mesh.name
  skin.userData=mesh.userData
  skin.bind(new Skeleton([root],[new Matrix4()]),new Matrix4())
  model.root.add(skin)
  model.original.delete(mesh)
  model.original.set(skin,skin.material)
  const p=model.rigMaterials.get(mesh)
  if(p){model.rigMaterials.delete(mesh);model.rigMaterials.set(skin,p)}
  return skin
}

// A separate rigid eye or prop can have transform keys without an initial
// skin. Attach its vertices to a single pin under the animated mount.
export function bindRigid(model:Model,mesh:Mesh,label:string){
  const g=mesh.geometry=mesh.geometry.clone()
  const size=g.attributes.position.count*4
  const weights=new Float32Array(size)
  for(let i=0;i<size;i+=4)weights[i]=1
  g.setAttribute('skinIndex',new Uint16BufferAttribute(new Uint16Array(size),4))
  g.setAttribute('skinWeight',new Float32BufferAttribute(weights,4))
  bindLoose(model,mesh,[],label)
}

export class BoneBake {
  private readonly curves=new Map<number,Curve>()
  private readonly skin
  private readonly bind:Matrix3[]=[]
  private readonly posed:Matrix3[]=[]
  private readonly inverse:Matrix3[]=[]
  private readonly offset=new Vector3()
  private readonly p=new Vector3()
  private readonly work=new Vector3()
  private readonly scale:number
  private readonly reserved:number
  private readonly expressions?:ShapeMotion
  private readonly blended=new Set<number>()

  constructor(private readonly mesh:Mesh,private readonly rest:BufferGeometry,
    private readonly times:Float32Array,private readonly allocate:(bytes:number)=>void,source?:KeyframeTrack){
    this.skin=mesh instanceof SkinnedMesh?mesh:undefined
    this.reserved=bakedTargets(mesh)
    const box=new Box3(),a=rest.attributes.position
    for(let i=0;i<a.count;i++)box.expandByPoint(this.p.fromBufferAttribute(a,i))
    this.scale=Math.max(1e-7,box.getSize(this.p).length())
    if(this.skin){
      const matrix=new Matrix4()
      for(const inv of this.skin.skeleton.boneInverses){
        this.bind.push(new Matrix3().setFromMatrix4(matrix.multiplyMatrices(inv,this.skin.bindMatrix)))
        this.posed.push(new Matrix3())
        this.inverse.push(new Matrix3())
      }
    }
    const authored=(mesh.morphTargetInfluences?.length??0)-this.reserved
    if(source&&authored>0){
      this.expressions=new ShapeMotion(mesh,source,authored,times.length,allocate)
      if(this.skin){
        const weights=rest.attributes.skinWeight
        for(const i of this.expressions.deltas.keys()){
          let n=0
          for(let k=0;k<4;k++)if(weights.getComponent(i,k)>0)n++
          if(n>1)this.blended.add(i)
        }
      }
    }
  }

  private curve(vertex:number,basis?:Float32Array):Curve{
    let slot=0,parent=0,weight=1,capacity=4
    if(this.skin){
      const {skinIndex,skinWeight}=this.skin.geometry.attributes
      weight=0
      capacity=5
      for(let j=0;j<4;j++){
        const w=skinWeight.getComponent(vertex,j)
        if(w>0)capacity--
        if(w>weight){
          slot=j
          parent=skinIndex.getComponent(vertex,j)
          weight=w
        }
      }
      if(!weight)throw Error('Bind unweighted vertices before baking physics into bones.')
    }
    if(!basis)this.allocate(this.times.length*12)
    const c:Curve={vertex,slot,parent,weight,capacity,path:basis??new Float32Array(this.times.length*3),
      kind:basis?'shape':this.expressions?.deltas.has(vertex)?'combined':'physics'}
    this.curves.set(vertex,c)
    return c
  }

  capture(frame:number,geometryChanged=true,scale?:ScaleCorrection){
    const {mesh,skin,rest,offset,p,work}=this
    const {position,skinIndex,skinWeight}=mesh.geometry.attributes
    const base=rest.attributes.position
    this.expressions?.capture(frame)
    // Rigid facial vertices use the shape basis directly in finish(). No
    // need to scan the whole mesh every frame unless the solver wrote to it.
    if(!geometryChanged&&!this.reserved&&!this.blended.size&&!scale)return
    if(skin)for(const [j,bone] of skin.skeleton.bones.entries()){
      const m=this.posed[j].setFromMatrix4(bone.matrixWorld)
      this.inverse[j].copy(m).invert()
      m.multiply(this.bind[j])
    }
    const active=mesh.morphTargetInfluences
    const shapes=mesh.geometry.morphAttributes.position
    for(let i=0;i<position.count;i++){
      offset.set(position.getX(i)-base.getX(i),position.getY(i)-base.getY(i),position.getZ(i)-base.getZ(i))
      // At a joint seam the blended skin matrix changes every frame.
      // Convert the complete shape + physics offset through that matrix.
      if(this.blended.has(i))this.expressions!.add(offset,this.expressions!.deltas.get(i)!,frame)
      // Also allow converting a previously baked SWG Tools GLB into a bone clip.
      if(this.reserved&&active&&shapes){
        for(let k=active.length-this.reserved;k<active.length;k++)if(active[k]&&shapes[k])
          offset.addScaledVector(work.fromBufferAttribute(shapes[k],i),active[k])
      }
      const correction=scale?.offset(i)
      if(offset.lengthSq()===0&&!correction?.lengthSq())continue
      const c=this.curves.get(i)??this.curve(i)
      if(!skin)p.copy(offset)
      else if(c.capacity===4)p.copy(offset).applyMatrix3(this.bind[c.parent])
      else{
        // Move the strongest influence by the entire blended correction,
        // expressed in its parent's local axes. Other weights stay intact.
        p.set(0,0,0)
        for(let j=0;j<4;j++){
          const w=skinWeight.getComponent(i,j)
          if(w)p.addScaledVector(work.copy(offset).applyMatrix3(this.posed[skinIndex.getComponent(i,j)]),w)
        }
        p.applyMatrix3(this.inverse[c.parent]).divideScalar(c.weight)
      }
      if(correction){
        if(skin)correction.applyMatrix3(this.inverse[c.parent]).divideScalar(c.weight)
        p.add(correction)
      }
      if(!Number.isFinite(p.lengthSq()))throw Error('Invalid simulated offset. Check the rig before baking.')
      p.toArray(c.path,frame*3)
    }
  }

  async finish(model:Model,tracks:KeyframeTrack[],label:string,signal?:AbortSignal){
    const face=this.expressions
    if(face)for(const [i,basis] of face.deltas){
      if(this.blended.has(i))continue
      const moving=this.curves.get(i)
      const c=moving??this.curve(i,basis)
      if(this.skin)for(let j=0;j<basis.length;j+=3)
        this.p.fromArray(basis,j).applyMatrix3(this.bind[c.parent]).toArray(basis,j)
      // A vertex may be influenced by both a shape and a contact. Keep
      // one correction so it still fits in the original four skin slots.
      if(moving)face.expand(basis,moving.path)
    }
    if(!this.curves.size){
      face?.dispose(this.allocate)
      return
    }
    const {mesh,times}=this
    const count=this.skin?.skeleton.bones.length??1
    // Aim for 256 weighted joints, allowing large source skeletons to keep
    // all existing joints. Rotation-only pivot links are appended later.
    const limit=Math.min(160,Math.max(96,256-count),65535-count)
    const {helpers,fits}=await fitCurves([...this.curves.values()],this.scale,limit,signal)
    // Instances may share the source geometry but need different skin weights.
    for(const other of model.original?.keys()??[])if(other!==mesh&&other.geometry===mesh.geometry){
      mesh.geometry=mesh.geometry.clone()
      break
    }
    const skin=this.skin??bindLoose(model,mesh,tracks,label)
    const g=skin.geometry
    const {position,skinIndex,skinWeight}=g.attributes
    const indices=new Uint16Array(4*position.count),weights=new Float32Array(indices.length)
    for(let i=0;i<position.count;i++){
      if(!skinIndex){weights[4*i]=1;continue}
      for(let j=0;j<4;j++){
        indices[4*i+j]=skinIndex.getComponent(i,j)
        weights[4*i+j]=skinWeight.getComponent(i,j)
      }
    }
    for(const {curve,shares} of fits){
      const from=curve.vertex*4
      let k=from
      for(let j=0;j<4;j++)if(j!==curve.slot&&weights[from+j]>0){
        indices[k]=indices[from+j]
        weights[k++]=weights[from+j]
      }
      for(const {joint,weight} of shares){
        indices[k]=joint<0?curve.parent:count+joint
        weights[k++]=curve.weight*weight
      }
      for(;k<from+4;k++){indices[k]=0;weights[k]=0}
    }
    g.setAttribute('skinIndex',new Uint16BufferAttribute(indices,4))
    g.setAttribute('skinWeight',new Float32BufferAttribute(weights,4))
    const bones=skin.skeleton.bones.slice(),inverses=skin.skeleton.boneInverses.map(m=>m.clone())
    const pivot=new Vector3(),move=new Matrix4()
    for(const [id,helper] of helpers.entries()){
      const joint=new Bone()
      const prefix=helper.kind==='physics'?label:label.replace(/^Studio_Physics_/,'Studio_Face_')
      joint.name=prefix+'_'+(id+1)
      joint.userData.swgstudioPhysicsBaked=true
      const {vertex,parent}=helper
      let path=helper.path
      if(helper.kind==='shape'){
        this.allocate(times.length*12)
        path=new Float32Array(times.length*3)
        face!.expand(helper.path,path)
      }
      // T(p + offset) * T(-p) * parentInverse gives exactly the offset
      // in parent space. The joint sits at its vertex in the bind pose.
      pivot.fromBufferAttribute(position,vertex).applyMatrix4(skin.bindMatrix).applyMatrix4(inverses[parent])
      joint.position.copy(pivot)
      bones[parent].add(joint)
      bones.push(joint)
      inverses.push(move.makeTranslation(-pivot.x,-pivot.y,-pivot.z).clone().multiply(inverses[parent]))
      for(let j=0;j<path.length;j+=3){
        path[j]+=pivot.x
        path[j+1]+=pivot.y
        path[j+2]+=pivot.z
      }
      tracks.push(new VectorKeyframeTrack(joint.uuid+'.position',times,path))
    }
    // SkeletonUtils clones may share an inverse-bind array with the source.
    skin.bind(new Skeleton(bones,inverses),skin.bindMatrix)
    skin.userData.swgstudioPhysicsBaked=true
    const retained=new Set(helpers)
    for(const {curve} of fits)if(curve.kind!=='shape'&&!retained.has(curve))this.allocate(-curve.path.byteLength)
    face?.dispose(this.allocate)
    this.curves.clear()
  }
}
