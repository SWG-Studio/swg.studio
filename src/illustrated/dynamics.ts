import { Euler, MathUtils, Quaternion, Vector3, type Object3D } from 'three'
import type { RigMaterial } from '../rigMaterials'
import { motionPlan, type Profiles, type MotionKind, type LooseSurface } from './materialMotion'
import { ClothSimulation } from '../cloth/simulation'
export { materialMotionSupport } from './materialMotion'

type Strand = {
  node: Object3D
  kind: MotionKind
  profile?: RigMaterial
  sheet?: LooseSurface
  depth: number
  side: number
  saved: Quaternion
  angle: Vector3
  velocity: Vector3
}
type Driver = {
  previous: Quaternion; strands: Strand[]
  pivot: Vector3; speed: Vector3; lag: Vector3
}
type MotionScope = 'all' | 'surfaces'

// Radians per joint. Hair and jewelry share vertices with the painted body.
const limits = { hair: .04, jewelry: .04, tail: .09, ear: .09, fabric: .058, silk: .078, fur: .024, leather: .03 }
const frequency = { hair: 16, jewelry: 20, tail: 11, ear: 28, fabric: 13, silk: 10, fur: 20, leather: 21 }

/** Generated joints use model-aligned bind axes. Read the first rigid parent
 * so the motion of one link never feeds back into the driver of another. */
export class IllustratedDynamics {
  private readonly drivers = new Map<Object3D, Driver>()
  private readonly rotation = new Quaternion()
  private readonly delta = new Quaternion()
  private readonly spin = new Vector3()
  private readonly pivot = new Vector3()
  private readonly speed = new Vector3()
  private readonly swing = new Vector3()
  private height=1
  private readonly down = new Vector3()
  private readonly goal = new Vector3()
  private readonly angles = new Euler()
  private last?: number
  private posed = false
  private readonly unassigned: Profiles = new Map()
  private plan?: ReturnType<typeof motionPlan>
  private scope: MotionScope = 'all'
  private cloth?: ClothSimulation

  constructor(private readonly root: Object3D, private readonly keyed?: ReadonlySet<Object3D>) {}

  private configure(profiles: Profiles, plan: ReturnType<typeof motionPlan>, scope: MotionScope) {
    this.plan = plan
    this.scope = scope
    this.drivers.clear()
    this.cloth=ClothSimulation.create(plan,profiles)
    this.last = undefined
    // Normalize translational inertia using bind length, including any
    // scale applied by the importer. The same take may be in cm or metres.
    const head=this.root.getObjectByName('mixamorigHead')??this.root.getObjectByName('mixamorig:Head')
    const hips=this.root.getObjectByName('mixamorigHips')??this.root.getObjectByName('mixamorig:Hips')
    if(head&&hips)this.height=Math.max(1e-5,head.getWorldPosition(this.pivot).distanceTo(hips.getWorldPosition(this.speed))/.32)
    const { parts } = plan
    for (const [node, part] of parts) {
      // Keep the complete plan for detecting meshes with accessory joints,
      // even when playback already supplies those joints' final rotations.
      if ((scope === 'surfaces' && !part.sheet) || this.keyed?.has(node)) continue
      let depth = 0, parent = part.parent
      while (parts.has(parent) && parent.parent) {
        depth++
        parent = parent.parent
      }
      const driver = this.drivers.get(parent) ?? { previous:new Quaternion(), strands:[] as Strand[],
        pivot:new Vector3(),speed:new Vector3(),lag:new Vector3() }
      driver.strands.push({
        node, kind: part.kind, sheet: part.sheet, profile: profiles.get(node), depth, side: node.position.x < 0 ? -1 : 1,
        saved: new Quaternion(), angle: new Vector3(), velocity: new Vector3()
      })
      this.drivers.set(parent, driver)
    }
  }

  update(now: number, profiles: Profiles = this.unassigned, scope: MotionScope = 'all') {
    this.restore()
    const plan = motionPlan(this.root, profiles)
    if (plan !== this.plan || scope !== this.scope) this.configure(profiles, plan, scope)
    if ((!this.drivers.size && !this.cloth) || !Number.isFinite(now)) return
    const elapsed = (now - (this.last ?? now)) / 1000
    const reset = this.last === undefined || elapsed < 0 || elapsed > .25
    this.last = now
    this.posed = true
    // Substep slow camera frames so the spring stays stable at low frame rates.
    const steps = Math.max(1, Math.ceil(elapsed * 120))
    const dt = elapsed / steps
    for (const [parent, { previous, strands, pivot, speed, lag }] of this.drivers) {
      parent.getWorldQuaternion(this.rotation)
      parent.getWorldPosition(this.pivot)
      // A head or shoulder can translate with nearly zero angular velocity.
      // Filter in world space, then express the trailing force in parent axes.
      if(reset){
        speed.set(0,0,0)
        lag.set(0,0,0)
      }else if(elapsed>0){
        this.speed.subVectors(this.pivot,pivot).multiplyScalar(1/(elapsed*this.height)).clampLength(0,1.2)
        const alpha=1-Math.exp(-elapsed*18)
        lag.lerp(this.swing.subVectors(speed,this.speed),alpha)
        speed.lerp(this.speed,alpha)
      }
      pivot.copy(this.pivot)
      const q = this.delta.copy(previous).invert().multiply(this.rotation)
      this.spin.set(q.x, q.y, q.z).multiplyScalar(reset || !elapsed ? 0 : (q.w < 0 ? -2 : 2) / elapsed)
        .clampLength(0, 5)
      previous.copy(this.rotation)
      this.down.set(0, -1, 0).applyQuaternion(this.rotation.invert())
      this.swing.copy(lag).applyQuaternion(this.rotation)
      for (const { node, kind, depth, side, saved, angle, velocity, profile, sheet } of strands) {
        saved.copy(node.quaternion)
        const t = now / 1000
        const { spin, down, goal } = this
        goal.copy(spin).multiplyScalar(kind === 'tail' ? -.006 : -.012)
        if (kind === 'tail') {
          const phase = t * 1.8 - .48 * depth
          goal.z += .026 * Math.sin(phase) + .007 * spin.y
          if (profile) goal.y += .026 * Math.sin(phase)
          goal.x += .008 * Math.sin(phase * .7)
        } else if (kind === 'ear') {
          const twitch = Math.max(0, Math.sin(1.85 * t + side * .12)) ** 28
          goal.z -= side * (.047 * twitch + .006 * Math.sin(t * 2))
        } else {
          const flexibleDrop=kind==='silk'&&node.name.includes('Feather')
          const pull = flexibleDrop?.44:kind === 'jewelry' ? .24 : .07
          const inertia=flexibleDrop?.52:kind==='jewelry'?.33:kind==='hair'?.24:.15
          goal.x -= down.z * pull + this.swing.z * inertia
          const sway = kind === 'silk' ? .014 : kind === 'fabric' ? .009 : .004
          goal.z += down.x * pull + this.swing.x * inertia + (flexibleDrop?.035:.009) * spin.y + sway * Math.sin(2.4 * t - .4 * depth)
        }
        if (profile) {
          // Loose surfaces apply pin per vertex. With joints, reduce the
          // swing nearest the anchor, leaving the end of a chain freer.
          const free = sheet ? 1 : Math.min(1, (depth + 1) * (1 - profile.pin))
          goal.multiplyScalar(profile.motion * (1.3 - .74 * profile.stiffness) * free)
        }
        goal.clampLength(0, limits[kind])
        if (reset) {
          angle.copy(goal)
          velocity.set(0, 0, 0)
        } else {
          const speed = frequency[kind] * (profile ? .6 + .9 * profile.stiffness : 1) / (1 + depth * .12)
          const damping = profile ? .34 + 1.9 * profile.damping : 1.36
          for (let step = 0; step < steps; step++) {
            velocity.multiplyScalar(1 - damping * speed * dt)
              .addScaledVector(goal, speed * speed * dt).addScaledVector(angle, -speed * speed * dt)
            angle.addScaledVector(velocity, dt).clampLength(0, limits[kind])
          }
        }
        if (sheet) sheet.bend(angle)
        else node.quaternion.multiply(this.delta.setFromEuler(this.angles.set(angle.x, angle.y, angle.z)))
      }
    }
    if(this.cloth){
      this.root.updateMatrixWorld(true)
      this.cloth.update(elapsed,reset)
    }
  }

  restore() {
    if (!this.posed) return
    this.cloth?.restore()
    for (const { strands } of this.drivers.values())
      for (const { node, saved, sheet } of strands) {
        if (sheet) sheet.restore()
        else node.quaternion.copy(saved)
      }
    this.posed = false
  }
}

/** Keep gaze inside closing painted eyelids and seal the lip seam. The body
 * camera filter already applies these factors before smoothing, so only cap
 * the residual signal in that path. Recorded bone takes are already final. */
export function illustratedWeight(name: string, value: number, weights: Record<string, number>, filtered = false) {
  const closure = name === 'jawOpen' ? weights.mouthClose : name.startsWith('eyeLook') ?
    name.endsWith('Left') ? weights.eyeBlinkLeft : weights.eyeBlinkRight : undefined
  if (!closure) return value
  const open = 1 - MathUtils.clamp(closure, 0, 1)
  return filtered ? Math.min(value, open) : value * open
}
