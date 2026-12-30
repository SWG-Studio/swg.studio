import {Matrix3,Matrix4,Mesh,SkinnedMesh,Vector3,type KeyframeTrack,type Object3D} from 'three'
import type {Model} from '../project'

// Scale-driven eyelids and squash/stretch cannot be expressed by turning
// a rigid joint alone. Compare skinning at animated and fixed scales using
// the same deformed vertex, then add the difference to its helper motion.
export class ScaleCorrection {
  private readonly delta: (Matrix4|undefined)[]
  private readonly point=new Vector3()
  private readonly work=new Vector3()
  private readonly displacement=new Vector3()
  private readonly inverse=new Matrix3()

  constructor(private mesh:Mesh,private before:Map<Object3D,Matrix4>){
    const nodes=mesh instanceof SkinnedMesh?mesh.skeleton.bones:[mesh]
    this.delta=nodes.map(node=>before.has(node)?new Matrix4():undefined)
  }

  update(){
    const mesh=this.mesh
    if(!(mesh instanceof SkinnedMesh))this.inverse.setFromMatrix4(mesh.matrixWorld).invert()
    for(const [i,m] of this.delta.entries()){
      if(!m)continue
      const node=mesh instanceof SkinnedMesh?mesh.skeleton.bones[i]:mesh
      m.copy(this.before.get(node)!)
      // Keep the homogeneous component at one for Vector3.applyMatrix4.
      for(let k=0;k<15;k++)m.elements[k]-=node.matrixWorld.elements[k]
      if(mesh instanceof SkinnedMesh)m.multiply(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix)
    }
  }

  offset(i:number){
    const {mesh,point,work,displacement,delta}=this
    Mesh.prototype.getVertexPosition.call(mesh,i,point)
    if(!(mesh instanceof SkinnedMesh))return displacement.copy(point).applyMatrix4(delta[0]!).applyMatrix3(this.inverse)
    const {skinWeight,skinIndex}=mesh.geometry.attributes
    displacement.set(0,0,0)
    for(let k=0;k<4;k++){
      const w=skinWeight.getComponent(i,k)
      const m=delta[skinIndex.getComponent(i,k)]
      if(w&&m)displacement.addScaledVector(work.copy(point).applyMatrix4(m),w)
    }
    return displacement
  }
}

export function scaleMotion(model:Model,scales:Map<string,KeyframeTrack>){
  const fixed=new Map<Object3D,Vector3>()
  for(const {object,initial} of model.entries){
    const t=scales.get(object.uuid)
    if(!t)continue
    if(t.values.every((value,i)=>value===t.values[i%3])){
      object.scale.fromArray(t.values)
      continue
    }
    const rest=new Vector3().fromArray(initial.scale)
    // A closed eyelid may start flattened. Use a nonsingular reference.
    for(let j=0;j<3;j++)if(!rest.getComponent(j))rest.setComponent(j,1)
    fixed.set(object,rest)
  }
  if(!fixed.size)return
  const before=new Map<Object3D,Matrix4>()
  function affected(node:Object3D){
    if(before.has(node))return true
    for(let n:Object3D|null=node;n;n=n.parent)if(fixed.has(n)){
      before.set(node,new Matrix4())
      return true
    }
    return false
  }
  const surfaces=new Map<Mesh,ScaleCorrection>()
  for(const mesh of model.original.keys()){
    const nodes=mesh instanceof SkinnedMesh?mesh.skeleton.bones:[mesh]
    let changed=false
    for(const node of nodes)if(affected(node))changed=true
    if(changed)surfaces.set(mesh,new ScaleCorrection(mesh,before))
  }
  function capture(){
    for(const [node,world] of before)world.copy(node.matrixWorld)
    for(const [node,rest] of fixed)node.scale.copy(rest)
    model.root.updateMatrixWorld(true)
    for(const surface of surfaces.values())surface.update()
  }
  return {surfaces,capture}
}
