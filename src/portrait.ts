import * as T from 'three'
import type { Entry, Model, Project, Vec } from './project'
import type { Stage } from './stage'
import { expressionCount } from './rigMaterials'
import { IllustratedDynamics, illustratedWeight } from './illustrated/dynamics'
import { actingAt } from './avatar/performance'
import {sampleMotion,type Motion} from './avatar/motion'

// Input names are kept independent of entity IDs and can be rebound in the inspector.
export const faceChannels = [
  'browDownLeft','browDownRight','browInnerUp','browOuterUpLeft','browOuterUpRight','cheekPuff','cheekSquintLeft','cheekSquintRight',
  ...['Blink','LookDown','LookIn','LookOut','LookUp','Squint','Wide'].flatMap(k=>['eye'+k+'Left','eye'+k+'Right']),
  'jawForward','jawLeft','jawOpen','jawRight','mouthClose','mouthDimpleLeft','mouthDimpleRight','mouthFrownLeft','mouthFrownRight',
  'mouthFunnel','mouthLaugh','mouthLeft','mouthLowerDownLeft','mouthLowerDownRight','mouthPressLeft','mouthPressRight','mouthPucker',
  'mouthRight','mouthRollLower','mouthRollUpper','mouthShrugLower','mouthShrugUpper','mouthSmileLeft','mouthSmileRight',
  'mouthStretchLeft','mouthStretchRight','mouthUpperUpLeft','mouthUpperUpRight','noseSneerLeft','noseSneerRight',
]

export function automatic(name:string) {
  const normalized = name.toLowerCase().replace(/[^a-z]/g,'')
  return faceChannels.find(key=>key.toLowerCase()===normalized) ?? ''
}

export function shapeNames(entry:Entry) {
  if(!(entry.object instanceof T.Mesh))return {}
  const names=entry.object.morphTargetDictionary??{}
  if(!entry.object.userData.swgstudioPhysicsTargets)return names
  const count=expressionCount(entry)
  return Object.fromEntries(Object.entries(names).filter(([,i])=>i<count))
}

/** Finds the shapes on a model that respond to a set of expression weights. */
export function expressionTargets(entries:Entry[],project:Project,weights:Record<string,number>) {
  const targets:{weights:number[],index:number,value:number}[]=[]
  for (const entry of entries) {
    const mesh=entry.object
    if (!(mesh instanceof T.Mesh) || !mesh.morphTargetInfluences) continue
    const mapping = project.items[entry.id].mappings
    for (const [name,index] of Object.entries(shapeNames(entry))) {
      const value = weights[mapping?.[name] ?? automatic(name)]
      if (typeof value === 'number') targets.push({weights:mesh.morphTargetInfluences,index,
        value:mesh.userData.swgstudioFace===true ? illustratedWeight(name,value,weights) : value})
    }
  }
  return targets
}

// Original diagnostic movement. Degrees and timings are chosen for review, not
// estimates of the camera or pose parameters in the reference.
const turns = [
  [0,0,0,0],[.42,0,0,0],[1.35,-30,-2,1],[1.95,-26,-8,1],
  [2.6,0,-3,0],[3.15,31,-2,0],[3.65,29,-7,-2],
  [4.35,0,0,0],[4.95,-6,13,4],[5.35,-4,5,3],[6,0,0,0],
]
export function turnAt(time:number) {
  const i = Math.max(1,turns.findIndex(key=>key[0]>=time))
  const start=turns[i-1], end=turns[i]
  const t = T.MathUtils.smootherstep(time,start[0],end[0])
  const [yaw,pitch,roll] = start.slice(1).map((a,k)=>T.MathUtils.lerp(a,end[k+1],t))
  return new T.Quaternion().setFromEuler(new T.Euler(...[pitch,yaw,roll].map(T.MathUtils.degToRad) as Vec,'YXZ'))
}

export class Portrait {
  previewLabel='Head turn'
  protected readonly springs:IllustratedDynamics
  onExit?:()=>void
  live = false
  motion?:Motion
  capture?:(now:number)=>void
  seconds = 0
  acting = false
  camera = new T.PerspectiveCamera(23,1,.001,2000)
  rotation = new T.Quaternion()
  weights:Record<string,number> = {}
  model:Model
  layered:boolean
  constructor(stage:Stage, public head:Entry) {
    if (head.type!=='bone') throw new Error('Select a head bone.')
    this.model=stage.models.get(head.root)!
    const root=this.model.root
    this.springs=new IllustratedDynamics(root)
    this.layered=this.model.entries.some(e=>e.object.userData.psdLayer)
    root.updateMatrixWorld(true)
    const box = new T.Box3().setFromObject(root,true)
    if (box.isEmpty()) throw new Error('Model has no visible geometry.')
    const height = Math.max(.01,box.max.y-box.min.y)
    const anchor = head.object.getWorldPosition(new T.Vector3())
    const crown = T.MathUtils.clamp(box.max.y-anchor.y, height*.122, height*.52)
    const target = anchor.clone()
    target.y += crown*(this.model.avatar ? .267 : .39)
    const distance = crown * (this.model.avatar ? .84 : .96) / Math.tan(T.MathUtils.degToRad(this.camera.fov/2))
    this.camera.position.copy(target).add(new T.Vector3(0,0,distance))
    this.camera.lookAt(target)
    this.camera.far = Math.max(100,distance+height*2)
  }
  render(stage:Stage) {
    const {object:bone} = this.head
    const q = bone.quaternion.clone()
    const world = bone.parent!.getWorldQuaternion(new T.Quaternion())
    const take=this.acting ? actingAt(this.seconds) : undefined
    const rotation=take?new T.Quaternion().setFromEuler(new T.Euler(
      T.MathUtils.degToRad(-take.ParamAngleY*.65),T.MathUtils.degToRad(take.ParamAngleX),
      T.MathUtils.degToRad(-take.ParamAngleZ*.57),'YXZ')):this.rotation
    const delta = this.layered ? new T.Quaternion().slerp(rotation,.48) : rotation
    const hidden = stage.world.children.filter(o=>o!==this.model.root && !(o instanceof T.Light) && o.visible)
    const restore:{weights:number[],index:number,value:number}[]=[]
    let relax:(()=>void)|undefined
    this.camera.aspect = stage.camera.aspect
    this.camera.zoom = Math.min(1,this.camera.aspect/.96)
    this.camera.updateProjectionMatrix()
    try {
      hidden.forEach(o=>o.visible=false)
      const avatar=this.model.avatar
      if(avatar) {
        const manual=stage.project.items[this.head.root].parameters??{}
        if(take) {
          for(const p of avatar.parameters)take[p.id]=(take[p.id]??p.default)+(manual[p.id]??p.default)-p.default
          avatar.pose(take,undefined,undefined,this.seconds)
        } else if(this.motion){
          const weights=sampleMotion(this.motion,this.seconds,this.rotation)
          avatar.pose(manual,this.rotation,weights,this.seconds)
        } else avatar.pose(manual,this.rotation,
          this.live?this.weights:undefined,this.live?performance.now()/1000:this.seconds)
        avatar.masksFor(stage.renderer,this.camera)
        stage.render(this.camera)
        return
      }
      // Convert world-space motion to the head's parent space even on a rotated armature.
      bone.quaternion.copy(world).invert().multiply(delta).multiply(world).multiply(q)
      const expressions=take?{
        eyeBlinkLeft:1-take.ParamEyeLOpen,eyeBlinkRight:1-take.ParamEyeROpen,
        eyeLookOutLeft:Math.max(0,take.ParamEyeBallX),eyeLookInRight:Math.max(0,take.ParamEyeBallX),
        eyeLookOutRight:Math.max(0,-take.ParamEyeBallX),eyeLookInLeft:Math.max(0,-take.ParamEyeBallX),
        eyeLookUpLeft:Math.max(0,take.ParamEyeBallY),eyeLookUpRight:Math.max(0,take.ParamEyeBallY),
        eyeLookDownLeft:Math.max(0,-take.ParamEyeBallY),eyeLookDownRight:Math.max(0,-take.ParamEyeBallY),
        jawOpen:take.ParamMouthOpenY,mouthSmileLeft:take.ParamMouthForm,mouthSmileRight:take.ParamMouthForm,
      } as Record<string,number>:this.weights
      for (const {weights,index,value} of expressionTargets(this.model.entries,stage.project,expressions)) {
        restore.push({ weights,index,value:weights[index] })
        weights[index]=value
      }
      const now=this.live?performance.now():this.seconds*1000
      relax=stage.springs(this.head.root)?.live(now/1000)
      this.springs.update(now,this.model.rigMaterials)
      stage.render(this.camera)
    } finally {
      this.springs.restore()
      relax?.()
      bone.quaternion.copy(q)
      for (const {weights,index,value} of restore) weights[index]=value
      hidden.forEach(o=>o.visible=true)
      this.model.root.updateMatrixWorld(true)
    }
  }
}
