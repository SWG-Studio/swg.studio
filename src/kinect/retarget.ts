import { AnimationClip, MathUtils, Matrix4, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack, Euler, type KeyframeTrack } from 'three'
import type { Entry, Item, Model, Project, Vec } from '../project'
import { buildClip } from '../importAnimation'
import { rest } from '../rig'
import { joints, Steady, SteadyTurn, type Body } from './body'

const sides = ['left','right'] as const
type Side = typeof sides[number]
const limbs = ['UpperArm','LowerArm','Hand','UpperLeg','LowerLeg','Foot'] as const
export type Role = 'hips'|'neck'|'head'|`${Side}${typeof limbs[number]}`
export const roles:Role[] = ['hips','neck','head',...sides.flatMap(side=>limbs.map(limb=>side+limb as Role))]
export const roleName = (role:Role)=>role.replace(/([A-Z])/g,' $1').replace(/^./,c=>c.toUpperCase())

const patterns:[RegExp,string][] = [
  [/^(hips?|pelvis)$/,'hips'],[/^neck\d*$/,'neck'],[/^head$/,'head'],
  [/^(arm|upperarm|uparm)$/,'UpperArm'],[/^(forearm|lowerarm)$/,'LowerArm'],[/^(hand|wrist)$/,'Hand'],
  [/^(upleg|upperleg|thigh)$/,'UpperLeg'],[/^(leg|lowerleg|calf|shin)$/,'LowerLeg'],[/^(foot|ankle)$/,'Foot'],
]

/** Recognizes Mixamo, Meshy, VRM, Unreal and Blender names. GLTFLoader removes dots and colons. */
export function boneRole(name:string):Role|undefined {
  let part = name.replace(/^mixamorig\d*[:_]?/i,'').replace(/^(j_bip_|bip\d*[_ ]*|def[-_]|cc_base_)/i,'').replace(/^c_/i,'')
  let side:Side|undefined
  const take = (pattern:RegExp,found:Side)=>{
    if (!side && pattern.test(part)) { side=found; part=part.replace(pattern,'$1') }
  }
  take(/(^|.)left/i,'left'); take(/(^|.)right/i,'right')
  take(/(^|[_.\- ])l(?=[_.\- ]|$)/i,'left'); take(/(^|[_.\- ])r(?=[_.\- ]|$)/i,'right')
  take(/([a-z_])L$/,'left'); take(/([a-z_])R$/,'right')
  part = part.toLowerCase().replace(/[^a-z0-9]/g,'')
  const match = patterns.find(([pattern])=>pattern.test(part))?.[1]
  if (!match) return
  const central = match===match.toLowerCase()
  return central===!side ? (side??'')+match as Role : undefined
}

export function mapBones(entries:Entry[],chosen:Record<string,string>={}) {
  const bones = entries.filter(e=>e.type==='bone')
  const map = new Map<Role,Entry>()
  for (const bone of bones) {
    const role = boneRole(bone.initial.name)
    if (role && !map.has(role)) map.set(role,bone)
  }
  for (const role of roles) {
    const name = chosen['body.'+role]
    if (name===undefined) continue
    const bone = bones.find(b=>b.initial.name===name)
    if (bone) map.set(role,bone)
    else map.delete(role)
  }
  return map
}

const up = new Vector3(0,1,0), forward = new Vector3(0,0,1)

/** A rotation whose X follows `across` as closely as a Y along `upward` allows. */
function frame(across:Vector3,upward:Vector3) {
  const y = upward.clone().normalize()
  const x = across.clone().addScaledVector(y,-across.dot(y)).normalize()
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,x.clone().cross(y)))
}
/** Head direction from the ears and nose. */
function look(p:Vector3[]) {
  const across = p[joints.leftEar].clone().sub(p[joints.rightEar])
  return frame(across,p[joints.nose].clone().sub(middle(p[joints.leftEar],p[joints.rightEar])).cross(across))
}
const middle = (a:Vector3,b:Vector3)=>a.clone().lerp(b,.5)
const mix = (a:Quaternion,b:Quaternion,t:number)=>a.clone().slerp(b,t)

/** Signed angle that turns `from` onto `to` around `axis`. */
function twist(from:Vector3,to:Vector3,axis:Vector3) {
  const a = from.clone().projectOnPlane(axis), b = to.clone().projectOnPlane(axis)
  return a.lengthSq()<1e-8||b.lengthSq()<1e-8 ? 0 : Math.atan2(a.cross(b).dot(axis),from.clone().projectOnPlane(axis).dot(b))
}

type Rest = { position:Vector3; rotation:Quaternion }
export type Pose = { bones:Quaternion[]; hips?:Vector3 }

/** Degrees. Raise swings a limb forward, out moves it away from the body, and twist rolls it. */
/** A turn as a quaternion, seen from the model's own front. */
export type Turn = [number,number,number,number]
export type LimbStance = {
  raise?:number; out?:number; twist?:number; bend?:number; end?:Vec
  /**
   * Places the hand or foot and lets the elbow or knee follow. X points away from the body.
   * A foot moves from where it rests on the floor, or from the floor below its hip joint, in leg
   * lengths. Give it to both legs, and the hips keep the height in `shift`. Below the hip joints,
   * that height starts from straight legs, since many models rest with bent knees. A hand is measured from its shoulder in arm lengths,
   * from the middle of the chest at shoulder height in arm lengths, or from its hip joint in leg lengths.
   */
  reach?:Vec; from?:'shoulder'|'chest'|'hip'
  /**
   * Full turns of an arm's upper bone, forearm and hand from a T-pose with the palms down.
   * With them, the angles above are not used.
   */
  upper?:Turn; lower?:Turn; hand?:Turn
  /** The way the elbow or knee points. */
  pole?:Vec
  /** How far the toes bend up from the foot, so they stay flat while the heel lifts. */
  toes?:number
  /** The ways a placed hand's fingers and palm face. */
  fingers?:Vec; palm?:Vec
}
/** A pose described without bones, seen from the model's own front. Positive X is the model's left. */
export type Stance = {
  /** Turns of the hips, chest and head from upright, each independent of the others. */
  hips?:Vec|Turn; chest?:Vec|Turn; head?:Vec|Turn
  /** Shift of the hips and height above the floor, in leg lengths. */
  shift?:Vec
  leftArm?:LimbStance; rightArm?:LimbStance; leftLeg?:LimbStance; rightLeg?:LimbStance
}

/**
 * Turns body points into local bone rotations. Every rotation is measured as a
 * change from the model's rest pose, so bones keep their own axes and lengths.
 */
export class Retarget {
  readonly map:Map<Role,Entry>
  /** Moving bones, parents first. */
  readonly bones:Entry[]
  /** Bones between them, such as collarbones, that stay in their rest pose. */
  readonly still:Entry[]
  private spine:Entry[]
  private toes = new Map<Side,Entry>()
  private rests = new Map<Entry,Rest>()
  private stillRests:Quaternion[] = []
  private basis:Quaternion
  private torsoHeight:number
  /** Below 1, movement is smoother and follows later. */
  pace = 1
  private steady = new Map<Entry,SteadyTurn>()
  private travel = new Steady(1,4)
  private rolls:Record<string,number> = {}
  private lastFace?:Quaternion
  private faceTrust = 0
  private origin?:{ turn:Quaternion; hips?:Vector3; ankle?:number; scale:number; look:Quaternion; head?:Quaternion }

  constructor(private model:Model,private doc:Project) {
    this.map = mapBones(model.entries,doc.items[model.entries[0].id].mappings)
    const need = ['hips','leftUpperArm','rightUpperArm','leftUpperLeg','rightUpperLeg'] as Role[]
    const missing = need.filter(role=>!this.map.has(role))
    if (missing.length) throw new Error('Choose these bones under Body bones: '+missing.map(roleName).join(', ')+'.')
    const parents = (entry:Entry)=>{
      const list:Entry[] = []
      for (let e=model.entries.find(p=>p.id===entry.parent);e;e=model.entries.find(p=>p.id===e!.parent)) list.push(e)
      return list
    }
    const hips = this.map.get('hips')!
    const mapped = new Set(this.map.values())
    const neck = this.map.get('neck') ?? this.map.get('head') ?? this.map.get('leftUpperArm')!
    const chain = parents(neck)
    this.spine = (chain.includes(hips) ? chain.slice(0,chain.indexOf(hips)) : []).reverse().filter(e=>!mapped.has(e))
    // An arm hangs from a collarbone. Without a neck bone it isn't part of the spine.
    if (neck===this.map.get('leftUpperArm')) this.spine = this.spine.filter(e=>parents(this.map.get('rightUpperArm')!).includes(e))
    for (const side of sides) {
      const foot = this.map.get(side+'Foot' as Role), toe = foot && model.entries.find(e=>e.type==='bone' && e.parent===foot.id && !mapped.has(e))
      if (toe) this.toes.set(side,toe)
    }
    const moving = new Set([...mapped,...this.spine,...this.toes.values()])
    this.bones = model.entries.filter(e=>moving.has(e))
    const between = new Set(this.bones.flatMap(e=>{ const list=parents(e); return list.includes(hips)?list.slice(0,list.indexOf(hips)):[] }))
    this.still = model.entries.filter(e=>e.type==='bone' && between.has(e) && !moving.has(e))

    this.withRest(()=>{
      this.stillRests = this.still.map(({object})=>object.quaternion.clone())
      const inverse = model.root.matrixWorld.clone().invert()
      for (const entry of model.entries) {
        const matrix = inverse.clone().multiply(entry.object.matrixWorld)
        const position = new Vector3(), rotation = new Quaternion()
        matrix.decompose(position,rotation,new Vector3())
        this.rests.set(entry,{position,rotation})
      }
    })
    const at = (role:Role)=>this.rests.get(this.map.get(role)!)!.position
    const across = at('leftUpperLeg').clone().sub(at('rightUpperLeg'))
    // Models may face any way in their file. Captured movement follows the model's own front.
    this.basis = frame(across.setY(0).lengthSq()>1e-10?across:new Vector3(1,0,0),up)
    this.torsoHeight = middle(at('leftUpperArm'),at('rightUpperArm')).distanceTo(middle(at('leftUpperLeg'),at('rightUpperLeg')))
  }

  private withRest(work:()=>void) {
    const saved = this.model.entries.map(({object:o})=>({o,p:o.position.clone(),q:o.quaternion.clone(),s:o.scale.clone()}))
    for (const entry of this.model.entries) {
      if (entry.type!=='bone') continue
      const {position,rotation,scale} = rest(entry,this.doc)
      entry.object.position.fromArray(position)
      entry.object.quaternion.setFromEuler(new Euler(...rotation.map(MathUtils.degToRad) as Vec,entry.object.rotation.order))
      entry.object.scale.fromArray(scale)
    }
    this.model.root.updateWorldMatrix(true,true)
    try { work() } finally {
      for (const {o,p,q,s} of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s) }
      this.model.root.updateWorldMatrix(true,true)
    }
  }

  /** Uses the current stance as upright, centered and facing forward. */
  calibrate({points:p}:Body,head?:Quaternion) {
    const shoulders = middle(p[joints.leftShoulder],p[joints.rightShoulder]), hips = middle(p[joints.leftHip],p[joints.rightHip])
    const turn = frame(p[joints.leftShoulder].clone().sub(p[joints.rightShoulder]),shoulders.clone().sub(hips)).invert()
    this.steady.clear()
    this.rolls = {}
    this.lastFace = undefined
    this.faceTrust = 0
    this.origin = {
      turn,
      scale:this.torsoHeight/Math.max(.2,shoulders.distanceTo(hips)),
      look:look(p.map(v=>v.clone().applyQuaternion(turn))).invert(),
      head:head && turn.clone().multiply(head).invert(),
    }
  }
  get calibrated() { return !!this.origin }

  /** Pass the seconds since the last body to steady the result. */
  solve({points,confidence}:Body,face?:Quaternion,dt=0):Pose {
    if (!this.origin) throw new Error('Calibrate before solving a pose.')
    const {turn,scale} = this.origin
    // Remove the sensor's tilt, then face the same way as the model.
    const p = points.map(v=>v.clone().applyQuaternion(turn).applyQuaternion(this.basis))
    const at = (role:Role)=>this.rests.get(this.map.get(role)!)!.position
    const seen = (...list:number[])=>Math.min(...list.map(i=>confidence[i]))
    const turns = new Map<Entry,Quaternion>()

    const hips = middle(p[joints.leftHip],p[joints.rightHip]), chest = middle(p[joints.leftShoulder],p[joints.rightShoulder])
    const torso = chest.clone().sub(hips).normalize()
    const restHips = middle(at('leftUpperLeg'),at('rightUpperLeg')), restChest = middle(at('leftUpperArm'),at('rightUpperArm'))
    const restTorso = restChest.clone().sub(restHips).normalize()
    const chestTurn = frame(p[joints.leftShoulder].clone().sub(p[joints.rightShoulder]),torso)
      .multiply(frame(at('leftUpperArm').clone().sub(at('rightUpperArm')),restTorso).invert())
    // A person bends at the waist, so the pelvis takes only half of the lean.
    const pelvis = frame(p[joints.leftHip].clone().sub(p[joints.rightHip]),torso.clone().add(up))
      .multiply(frame(at('leftUpperLeg').clone().sub(at('rightUpperLeg')),restTorso.clone().add(up)).invert())
    const hipTurn = mix(mix(new Quaternion(),chestTurn,.5),pelvis,seen(joints.leftHip,joints.rightHip))
    turns.set(this.map.get('hips')!,hipTurn)
    this.spine.forEach((bone,i)=>turns.set(bone,mix(hipTurn,chestTurn,(i+1)/this.spine.length)))

    const undoBasis = this.basis.clone().invert()
    // Without a readable face, such as in profile, the ears and nose still show where the head points.
    let headTurn = mix(chestTurn,look(p).multiply(this.origin.look).multiply(undoBasis),seen(joints.nose))
    if (face) {
      if (!this.origin.head) this.origin.head = turn.clone().multiply(face).invert()
      this.lastFace = this.basis.clone().multiply(turn).multiply(face).multiply(this.origin.head).multiply(undoBasis)
    }
    // The two disagree a little. Ease between them when the face comes and goes.
    this.faceTrust = MathUtils.lerp(this.faceTrust,face?1:0,dt ? 1-Math.exp(-dt/.2) : 1)
    if (this.lastFace) headTurn = mix(headTurn,this.lastFace,this.faceTrust)
    const neck = this.map.get('neck'), head = this.map.get('head')
    if (neck) turns.set(neck,mix(chestTurn,headTurn,.4))
    if (head) turns.set(head,headTurn)

    const front = forward.clone().applyQuaternion(this.basis)
    for (const side of sides) {
      const joint = (name:'Shoulder'|'Elbow'|'Wrist'|'Pinky'|'Index'|'Hip'|'Knee'|'Ankle'|'Toe')=>joints[`${side}${name}`]
      this.limb(turns,p,chestTurn,[side+'UpperArm',side+'LowerArm',side+'Hand'] as Role[],
        [joint('Shoulder'),joint('Elbow'),joint('Wrist')],front,seen(joint('Shoulder'),joint('Elbow')),seen(joint('Elbow'),joint('Wrist')),dt)
      this.limb(turns,p,hipTurn,[side+'UpperLeg',side+'LowerLeg',side+'Foot'] as Role[],
        [joint('Hip'),joint('Knee'),joint('Ankle')],front.clone().negate(),seen(joint('Hip'),joint('Knee')),seen(joint('Knee'),joint('Ankle')),dt)

      const forearm = this.map.get(side+'LowerArm' as Role), hand = this.map.get(side+'Hand' as Role)
      if (forearm && hand) {
        const base = turns.get(forearm)!
        const along = this.toward(hand,forearm)
        const palm = middle(p[joint('Pinky')],p[joint('Index')]).sub(p[joint('Wrist')])
        const aimed = this.aim(base,along,palm)
        // Arms rest with the thumb side forward. Turn the hand to match its thumb side.
        const axis = palm.clone().normalize()
        const trust = seen(joint('Wrist'),joint('Pinky'),joint('Index'))
        const roll = this.roll(side+'Hand',twist(front.clone().applyQuaternion(aimed),p[joint('Index')].clone().sub(p[joint('Pinky')]),axis),1.7,trust,dt)
        const rolled = new Quaternion().setFromAxisAngle(axis,roll).multiply(aimed)
        const wrist = p[joint('Wrist')].clone().sub(p[joint('Elbow')]).normalize()
        // Half the roll happens along the forearm, as in a real arm.
        turns.set(forearm,new Quaternion().setFromAxisAngle(wrist,roll*.5).multiply(base))
        turns.set(hand,mix(base,rolled,trust))
      }
      const foot = this.map.get(side+'Foot' as Role), shin = this.map.get(side+'LowerLeg' as Role)
      if (foot && shin) {
        const base = turns.get(shin)!
        const child = this.model.entries.find(e=>e.type==='bone' && e.parent===foot.id)
        const along = child ? this.toward(child,foot) : front
        const aimed = this.aim(base,along,p[joint('Toe')].clone().sub(p[joint('Ankle')]))
        turns.set(foot,mix(base,aimed,seen(joint('Ankle'),joint('Toe'))))
      }
    }

    for (const [side,toe] of this.toes) turns.set(toe,turns.get(this.map.get(side+'Foot' as Role)!) ?? new Quaternion())

    if (dt) for (const [entry,value] of turns) {
      let filter = this.steady.get(entry)
      // Hands and feet are small in the picture, so their direction is the least certain.
      const small = sides.some(side=>entry===this.map.get(side+'Hand' as Role) || entry===this.map.get(side+'Foot' as Role))
      if (!filter) this.steady.set(entry,filter = small ? new SteadyTurn(.7,.5) : new SteadyTurn(1.5,1))
      turns.set(entry,filter.next(value,dt,this.pace))
    }

    // Someone seated at a desk may show their hips or feet only later. Measure travel from the first clear view.
    if (seen(joints.leftHip,joints.rightHip)>.5) this.origin.hips ??= hips.clone()
    const lowest = Math.min(p[joints.leftAnkle].y,p[joints.rightAnkle].y)
    if (seen(joints.leftAnkle,joints.rightAnkle)>.5) this.origin.ankle ??= lowest
    const moved = this.origin.hips ? hips.clone().sub(this.origin.hips).multiplyScalar(scale*seen(joints.leftHip,joints.rightHip)) : new Vector3()
    if (dt) moved.copy(this.travel.next(moved,dt,this.pace))
    const hipRest = this.rests.get(this.map.get('hips')!)!.position
    return this.locals(turns,hipRest.clone().add(moved),
      Math.max(0,lowest-(this.origin.ankle??lowest)-.04)*scale,seen(joints.leftAnkle,joints.rightAnkle))
  }

  /** Poses the rig from angles. The lower foot stays on the floor. */
  stand(stance:Stance):Pose {
    const {basis} = this, undo = basis.clone().invert(), turns = new Map<Entry,Quaternion>()
    const degrees = ([x,y,z]:Vec)=>new Quaternion().setFromEuler(new Euler(...[x,y,z].map(MathUtils.degToRad) as Vec,'YXZ'))
    const facing = (turn:Quaternion)=>basis.clone().multiply(turn).multiply(undo)
    const turned = (turn:Vec|Turn)=>turn.length===4 ? new Quaternion(...turn).normalize() : degrees(turn)
    const at = (role:Role)=>this.rests.get(this.map.get(role)!)!.position
    const hipTurn = facing(turned(stance.hips??[0,0,0])), chestTurn = facing(turned(stance.chest??stance.hips??[0,0,0]))
    const headTurn = facing(turned(stance.head??stance.chest??[0,0,0]))
    turns.set(this.map.get('hips')!,hipTurn)
    this.spine.forEach((bone,i)=>turns.set(bone,mix(hipTurn,chestTurn,(i+1)/this.spine.length)))
    const neck = this.map.get('neck'), head = this.map.get('head')
    if (neck) turns.set(neck,mix(chestTurn,headTurn,.4))
    if (head) turns.set(head,headTurn)

    const planted = !!(stance.leftLeg?.reach && stance.rightLeg?.reach && this.map.get('leftFoot') && this.map.get('rightFoot') && this.map.get('leftLowerLeg') && this.map.get('rightLowerLeg'))
    const below = planted && stance.leftLeg!.from==='hip'
    const straight = below ? at('leftUpperLeg').distanceTo(at('leftLowerLeg'))+at('leftLowerLeg').distanceTo(at('leftFoot')) : 0
    const leg = below ? straight : this.map.get('leftFoot') ? at('leftUpperLeg').distanceTo(at('leftFoot')) : this.torsoHeight
    const [x,y,z] = stance.shift ?? [0,0,0]
    const hipRest = at('hips'), stretch = below ? straight-at('leftUpperLeg').y+at('leftFoot').y : 0
    const moved = new Vector3(x,planted?y:0,z).multiplyScalar(leg).applyQuaternion(basis).add(new Vector3(0,stretch,0))
    const hipsAt = hipRest.clone().add(moved)
    /** Where a point of the pelvis or chest ends up. The chest turns around the top of the pelvis chain. */
    const onHips = (point:Vector3)=>point.clone().sub(hipRest).applyQuaternion(hipTurn).add(hipsAt)
    const onChest = (point:Vector3)=>{
      const chain = this.spine.map(bone=>({at:this.rests.get(bone)!.position,turn:turns.get(bone)!}))
      let from = hipRest, turn = hipTurn, place = hipsAt.clone()
      for (const link of chain) { place.add(link.at.clone().sub(from).applyQuaternion(turn)); from = link.at; turn = link.turn }
      return place.add(point.clone().sub(from).applyQuaternion(turn))
    }

    for (const side of sides) for (const arm of [false,true]) {
      const limb = stance[`${side}${arm?'Arm':'Leg'}`] ?? {}
      const {raise=0,out=0,twist:roll=0,bend=0,end=[0,0,0]} = limb
      const [root,middleBone,tip] = (arm ? ['UpperArm','LowerArm','Hand'] : ['UpperLeg','LowerLeg','Foot'])
        .map(name=>this.map.get(side+name as Role))
      if (!root || !middleBone) continue
      const way = side==='left' ? 1 : -1, parent = arm ? chestTurn : hipTurn
      if (arm && limb.upper && limb.lower) {
        // Each bone first turns from where it rests to where a T-pose holds it.
        const level = new Vector3(way,0,0).applyQuaternion(basis)
        const from = (rested:Vector3,turn:Turn)=>facing(turned(turn)).multiply(new Quaternion().setFromUnitVectors(rested,level))
        const forearm = tip ? this.toward(tip,middleBone) : this.toward(middleBone,root)
        turns.set(root,from(this.toward(middleBone,root),limb.upper))
        turns.set(middleBone,from(forearm,limb.lower))
        if (tip) turns.set(tip,from(forearm,limb.hand??limb.lower))
        continue
      }
      const placed = limb.reach && tip && (arm || planted)
      const heading = new Euler().setFromQuaternion(undo.clone().multiply(hipTurn).multiply(basis),'YXZ').y
      // A foot already standing in high heels rolls less.
      const supple = below && !arm ? this.heel(side) : 1, pitch = end[0]*(end[0]<0 ? supple*supple : supple)
      const footTurn = facing(degrees([pitch,(planted?0:MathUtils.radToDeg(heading))+end[1]*way,end[2]*way]))
      let swing = parent.clone().multiply(basis).multiply(degrees([-raise,0,0])).multiply(degrees([0,0,out*way])).multiply(degrees([0,roll*way,0]))
      let local = swing.clone().multiply(degrees([arm?-bend:bend,0,0]))
      if (placed) {
        const facingWay = ([x,y,z]:Vec,turn=parent)=>new Vector3(x*way,y,z).applyQuaternion(basis).applyQuaternion(turn)
        const start = arm ? onChest(at(side+'UpperArm' as Role)) : onHips(at(side+'UpperLeg' as Role))
        let goal:Vector3
        if (!arm) goal = this.sole(side,footTurn,pitch).add(limb.from==='hip' ? at(side+'UpperLeg' as Role).clone().sub(at(side+'Foot' as Role)).setY(0) : new Vector3()).add(new Vector3(limb.reach![0]*way,limb.reach![1],limb.reach![2]).multiplyScalar(leg).applyQuaternion(basis))
        else if (limb.from==='hip') goal = onHips(at(side+'UpperLeg' as Role)).add(new Vector3(limb.reach![0]*way,limb.reach![1],limb.reach![2]).multiplyScalar(leg).applyQuaternion(basis))
        else {
          const origin = limb.from==='chest' ? onChest(at('leftUpperArm').clone().add(at('rightUpperArm')).multiplyScalar(.5)) : start.clone()
          const length = at(side+'UpperArm' as Role).distanceTo(this.rests.get(middleBone)!.position)+this.rests.get(middleBone)!.position.distanceTo(this.rests.get(tip)!.position)
          goal = origin.add(facingWay(limb.reach!).multiplyScalar(length))
        }
        const first = this.hinge(start,goal,at(side+(arm?'UpperArm':'UpperLeg') as Role).distanceTo(this.rests.get(middleBone)!.position),
          this.rests.get(middleBone)!.position.distanceTo(this.rests.get(tip)!.position),facingWay(limb.pole ?? (arm?[.5,-1,-.6]:[.06,0,1])),below && !arm)
        // Both frames share the hinge as X. Y runs back up the bone.
        const across = first.upper.clone().cross(first.lower).multiplyScalar(arm?-1:1).normalize()
        const along = (bone:Vector3)=>{ const y = bone.clone().negate(); return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(across,y,across.clone().cross(y))) }
        swing = along(first.upper)
        local = along(first.lower)
      }
      const down = up.clone().negate(), along = this.toward(middleBone,root)
      const first = down.clone().applyQuaternion(swing)
      const second = down.clone().applyQuaternion(local)
      // Elbows close toward the front and knees toward the back, whichever way the rest pose holds them.
      const front = forward.clone().applyQuaternion(basis).multiplyScalar(arm?1:-1)
      const aimed = this.aim(parent,along,first)
      const angle = twist(along.clone().cross(front).applyQuaternion(aimed),new Vector3(arm?-1:1,0,0).applyQuaternion(swing),first)
      const turn = new Quaternion().setFromAxisAngle(first,angle).multiply(aimed)
      turns.set(root,turn)
      const lower = tip ? this.aim(turn,this.toward(tip,middleBone),second) : turn.clone()
      turns.set(middleBone,lower)
      if (!tip) continue
      if (arm && placed && limb.fingers && limb.palm) {
        const [fingers,palm] = [limb.fingers,limb.palm].map(([x,y,z])=>new Vector3(x*way,y,z).applyQuaternion(basis).applyQuaternion(chestTurn))
        const y = fingers.normalize().negate(), x = palm.addScaledVector(y,-palm.dot(y)).normalize().multiplyScalar(-way)
        const held = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,x.clone().cross(y))).multiply(local.clone().invert())
        // Half the roll happens along the forearm, as in a real arm.
        const rolled = 2*Math.atan2(second.dot(new Vector3(held.x,held.y,held.z)),held.w)
        turns.set(middleBone,new Quaternion().setFromAxisAngle(second,(rolled-2*Math.PI*Math.round(rolled/(2*Math.PI)))*.5).multiply(lower))
        turns.set(tip,held.multiply(lower))
      } else if (arm) {
        // Curl, sideways tilt and roll, measured along the forearm.
        turns.set(tip,local.clone().multiply(degrees([-end[0],end[1]*way,end[2]*way])).multiply(local.clone().invert()).multiply(lower))
      } else {
        turns.set(tip,footTurn)
        const toe = this.toes.get(side)
        if (toe) turns.set(toe,facing(degrees([pitch-(limb.toes??0)*supple,(planted?0:MathUtils.radToDeg(heading))+end[1]*way,end[2]*way])))
      }
    }
    return planted ? this.locals(turns,hipsAt,0,0) : this.locals(turns,hipsAt,y*leg,1)
  }

  /** How much of a bare foot's roll is left to a foot that rests on a raised heel. */
  private heel(side:Side) {
    const toe = this.toes.get(side), ankle = this.rests.get(this.map.get(side+'Foot' as Role)!)!.position
    if (!toe) return 1
    const along = this.rests.get(toe)!.position.clone().sub(ankle), slope = MathUtils.radToDeg(Math.atan2(-along.y,Math.hypot(along.x,along.z)))
    return MathUtils.clamp(1-(slope-20)/60,.3,1)
  }
  /** The ankle of a foot that has turned while its toes or heel stay on the floor. */
  private sole(side:Side,turn:Quaternion,pitch:number) {
    const foot = this.map.get(side+'Foot' as Role)!, ankle = this.rests.get(foot)!.position
    const toe = this.model.entries.find(e=>e.type==='bone' && e.parent===foot.id)
    const ahead = forward.clone().applyQuaternion(this.basis)
    // Without a toe bone, a foot is about a quarter of the leg long, and the ball sits near its front.
    const length = toe ? Math.max(.01,this.rests.get(toe)!.position.clone().sub(ankle).dot(ahead)) : this.torsoHeight*.25
    const ground = Math.min(...sides.map(s=>{ const f = this.map.get(s+'Foot' as Role); return f ? this.rests.get(this.model.entries.find(e=>e.type==='bone' && e.parent===f.id) ?? f)!.position.y : Infinity }))
    const pivot = ankle.clone().addScaledVector(ahead,pitch>0 ? length : -length*.35).setY(Math.min(ground,ankle.y))
    return ankle.clone().sub(pivot).applyQuaternion(turn).add(pivot)
  }
  /** Directions of two bones that reach from `start` to `goal`, with the joint between them toward `pole`. */
  private hinge(start:Vector3,goal:Vector3,a:number,b:number,pole:Vector3,ease=false) {
    const line = goal.clone().sub(start), far = MathUtils.clamp(line.length(),Math.abs(a-b)*1.02+1e-6,(a+b)*(ease ? 1.05 : .9995))
    // Easing into the last bit of a stretch keeps the knee from snapping straight.
    const reach = a+b, eased = ease && far>reach*.988 ? reach*(1-.012*Math.exp((reach*.988-far)/(reach*.012))) : far
    line.normalize()
    const side = pole.clone().addScaledVector(line,-pole.dot(line)).normalize()
    const cos = MathUtils.clamp((a*a+eased*eased-b*b)/(2*a*eased),-1,1)
    const upper = line.clone().multiplyScalar(cos).addScaledVector(side,Math.sqrt(1-cos*cos))
    return {upper,lower:line.multiplyScalar(eased).addScaledVector(upper,-a).normalize()}
  }

  /**
   * Steadies a limb's roll, which a nearly straight limb barely shows. Near half a
   * turn it stays on the side it was on instead of flipping.
   */
  private roll(name:string,angle:number,limit:number,trust:number,dt:number) {
    const turn = 2*Math.PI, last = this.rolls[name] ?? 0
    const roll = MathUtils.clamp(angle-turn*Math.round((angle-last)/turn),-limit,limit)
    const ease = (hz:number)=>1-Math.exp(-turn*hz*dt)
    const next = dt ? MathUtils.lerp(MathUtils.lerp(last,0,ease(.2)*(1-trust)),roll,ease(2)*trust) : roll*trust
    return this.rolls[name] = next
  }
  private toward(to:Entry,from:Entry) {
    return this.rests.get(to)!.position.clone().sub(this.rests.get(from)!.position).normalize()
  }
  /** The smallest extra turn that points a bone along `target`. */
  private aim(base:Quaternion,along:Vector3,target:Vector3) {
    return target.lengthSq()<1e-8 ? base.clone()
      : new Quaternion().setFromUnitVectors(along.clone().applyQuaternion(base),target.clone().normalize()).multiply(base)
  }

  private limb(turns:Map<Entry,Quaternion>,p:Vector3[],parent:Quaternion,names:Role[],[a,b,c]:number[],bend:Vector3,upper:number,lower:number,dt:number) {
    const [root,middleBone,tip] = names.map(name=>this.map.get(name))
    if (!root) return
    if (!middleBone) { turns.set(root,parent.clone()); return }
    const along = this.toward(middleBone,root)
    const first = p[b].clone().sub(p[a]).normalize(), second = p[c].clone().sub(p[b]).normalize()
    let turn = this.aim(parent,along,first)
    // A bent elbow or knee shows how far the limb is rolled. A straight one doesn't.
    const hinge = first.clone().cross(second)
    const certain = MathUtils.smoothstep(hinge.length(),.25,.6)*lower
    const restHinge = along.clone().cross(bend).applyQuaternion(turn)
    const roll = this.roll(names[0],twist(restHinge,hinge,first),2,certain,dt)
    turn = new Quaternion().setFromAxisAngle(first,roll).multiply(turn)
    turn = mix(parent,turn,upper)
    turns.set(root,turn)
    turns.set(middleBone,tip ? mix(turn,this.aim(turn,this.toward(tip,middleBone),second),Math.min(upper,lower)) : turn.clone())
  }

  private locals(turns:Map<Entry,Quaternion>,hipsTarget:Vector3,lift:number,grounded:number):Pose {
    const pose:Pose = {bones:[]}
    this.withRest(()=>{
      const root = this.model.root
      const inverse = root.matrixWorld.clone().invert()
      const inRoot = (object:Entry['object'])=>inverse.clone().multiply(object.matrixWorld)
      const hips = this.map.get('hips')!
      const place = (target:Vector3)=>{
        const parent = inRoot(hips.object.parent as Entry['object'])
        hips.object.position.copy(target.clone().applyMatrix4(parent.invert()))
        hips.object.updateWorldMatrix(true,true)
      }
      for (const bone of this.bones) {
        const object = bone.object
        object.parent!.updateWorldMatrix(true,false)
        const parent = new Quaternion()
        inRoot(object.parent as Entry['object']).decompose(new Vector3(),parent,new Vector3())
        const target = (turns.get(bone) ?? new Quaternion()).clone().multiply(this.rests.get(bone)!.rotation)
        object.quaternion.copy(parent.invert().multiply(target)).normalize()
        object.updateWorldMatrix(false,false)
        pose.bones.push(object.quaternion.clone())
      }
      place(hipsTarget)
      // Legs rarely match the performer's. Keep the lower foot on the floor unless both are lifted.
      const feet = sides.flatMap(side=>this.map.get(side+'Foot' as Role) ?? [])
      if (feet.length && grounded) {
        const drop = Math.min(...feet.map(foot=>
          new Vector3().setFromMatrixPosition(inRoot(foot.object)).y-this.rests.get(foot)!.position.y))
        hipsTarget.y += (lift-drop)*grounded
        place(hipsTarget)
      }
      pose.hips = hips.object.position.clone()
    })
    return pose
  }

  /** Shows a pose without editing the project. Returns a function that puts the bones back. */
  show(pose:Pose) {
    const hips = this.map.get('hips')!.object
    const all = [...this.bones,...this.still]
    const saved = all.map(({object})=>object.quaternion.clone())
    const position = hips.position.clone()
    this.bones.forEach(({object},i)=>object.quaternion.copy(pose.bones[i]))
    this.still.forEach(({object},i)=>object.quaternion.copy(this.stillRests[i]))
    if (pose.hips) hips.position.copy(pose.hips)
    return () => {
      all.forEach(({object},i)=>object.quaternion.copy(saved[i]))
      hips.position.copy(position)
    }
  }

  /** Replaces the captured bones' keys. Keys for hair, tails and other bones stay. */
  bake(doc:Project,take:{time:number;pose:Pose}[]):{items:Project['items'];end:number} {
    const times = take.map(sample=>sample.time)
    const tracks:KeyframeTrack[] = this.bones.map(({object},i)=>
      new QuaternionKeyframeTrack(object.uuid+'.quaternion',times,take.flatMap(({pose})=>pose.bones[i].toArray())))
    const hips = this.map.get('hips')!
    tracks.push(new VectorKeyframeTrack(hips.object.uuid+'.position',times,take.flatMap(({pose})=>pose.hips!.toArray())))
    const baked = buildClip(new AnimationClip('Take',-1,tracks),this.model.root,doc.fps)
    const items = {...doc.items}
    for (const entry of this.bones) {
      const item:Item = items[entry.id]
      items[entry.id] = {...item,keys:{...item.keys,...baked.get(entry.object)}}
    }
    for (const entry of this.still) {
      const item = items[entry.id]
      items[entry.id] = {...item,rotation:rest(entry,doc).rotation,keys:{...item.keys,rotation:undefined}}
    }
    return {items,end:Math.max(1,Math.round(times.at(-1)!*doc.fps))}
  }
}
