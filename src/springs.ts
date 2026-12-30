import { Bone, MathUtils, Matrix4, Quaternion, SkinnedMesh, Vector3, type Object3D } from 'three'
import type { Entry, Model } from './project'

/**
 * Lets hair, jewelry and cloth bones swing behind the pose. A GLB opts in through
 * node extras: "spring" on each loose bone and "colliders" on the bones they must
 * not pass through. Lengths are in the bone's own space.
 */
export type SpringSettings = {
  /** How firmly the bone returns to its modeled shape, in Hz. */
  stiffness: number
  /** Share of real gravity. The modeled pose is already at rest under it. */
  gravity: number
  /** 0 swings forever, 1 returns without overshooting. */
  damping: number
  /** End of the bone. Defaults to its first child. */
  tip?: [number, number, number]
  /** Clearance kept from colliders. */
  radius?: number
  /** Widest swing away from the modeled shape, in degrees. */
  limit?: number
}
export type Secondary = { off?: boolean, movement: number, breeze: number }
export const secondaryDefaults: Secondary = { movement: 1, breeze: 1 }

type Collider = { bone: Object3D, from: Vector3, to: Vector3, radius: number, a: Vector3, b: Vector3 }
type Link = {
  bone: Object3D, parent: Object3D, above?: Link
  rest: Quaternion, axis: Vector3, offset: Vector3, length: number
  settings: SpringSettings, preload: Vector3, clearance: number[], phase: number
  root: { from: Matrix4, to: Matrix4 }
  head: Vector3, tail: Vector3, velocity: Vector3, turn: Quaternion, scale: Vector3
}

const step = 1/120
const earth = 9.81
const finite = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max
const isVector = (v: unknown): v is [number, number, number] =>
  Array.isArray(v) && v.length === 3 && v.every(n => finite(n, -1e6, 1e6))

function springOf(object: Object3D): SpringSettings | undefined {
  const s = object.userData.spring
  if (!s || typeof s !== 'object' || !finite(s.stiffness, 0, 30) || !finite(s.gravity, 0, 10) || !finite(s.damping, 0, 5)
    || (s.tip !== undefined && !isVector(s.tip)) || (s.radius !== undefined && !finite(s.radius, 0, 1e6))
    || (s.limit !== undefined && !finite(s.limit, 0, 175))) return
  return s
}

export function validSecondary(v: unknown): v is Secondary {
  const s = v as Secondary
  return !!s && typeof s === 'object' && finite(s.movement, 0, 2) && finite(s.breeze, 0, 3)
    && (s.off === undefined || typeof s.off === 'boolean')
}

function segmentPoint(a: Vector3, b: Vector3, p: Vector3, out: Vector3) {
  out.subVectors(b, a)
  const along = (p.x - a.x) * out.x + (p.y - a.y) * out.y + (p.z - a.z) * out.z
  return out.multiplyScalar(MathUtils.clamp(along / (out.lengthSq() || 1), 0, 1)).add(a)
}

/** Slow drafts at a few unrelated speeds. A looping take gets whole cycles, so the air loops too. */
const drafts = [1.7, 3.1, 1.3, 2.7]

export class Springs {
  movement = secondaryDefaults.movement
  breeze = secondaryDefaults.breeze
  /** Length of a looping take in seconds. */
  loop?: number
  private links: Link[] = []
  private colliders: Collider[] = []
  private roots: Link['root'][] = []
  private anchors: Object3D[] = []
  private last?: number
  private clock = 0
  private remainder = 0
  private fresh = true

  /** Returns nothing for a model without spring bones. */
  static create(model: Pick<Model, 'root' | 'entries'>) {
    const springs = new Springs(model.root, model.entries.filter(e => e.type === 'bone'))
    return springs.links.length ? springs : undefined
  }

  private constructor(private root: Object3D, bones: Entry[]) {
    if (!bones.some(e => springOf(e.object))) return
    root.updateMatrixWorld(true)
    // The bind pose is the modeled shape, whatever pose the file was saved in.
    const bind = new Map<Object3D, Matrix4>()
    root.traverse(node => {
      if (node instanceof SkinnedMesh) node.skeleton.bones.forEach((bone, i) => {
        const inverse = node.skeleton.boneInverses[i]
        if (inverse && !bind.has(bone)) bind.set(bone, node.bindMatrix.clone().invert().multiply(inverse.clone().invert()))
      })
    })
    const base = root.matrixWorld.clone().invert()
    const shape = (o: Object3D) => bind.get(o) ?? base.clone().multiply(o.matrixWorld)
    const spot = (o: Object3D, p: Vector3) => p.clone().applyMatrix4(shape(o))
    for (const { object } of bones) {
      const list: unknown = object.userData.colliders
      if (!Array.isArray(list)) continue
      for (const c of list.slice(0, 16)) if (c && isVector(c.from) && isVector(c.to) && finite(c.radius, 0, 1e6))
        this.colliders.push({ bone: object, from: new Vector3(...c.from), to: new Vector3(...c.to), radius: c.radius, a: new Vector3(), b: new Vector3() })
    }
    const made = new Map<Object3D, Link>()
    for (const { object: bone } of bones) {
      const settings = springOf(bone)
      const parent = bone.parent
      const child = bone.children.find(c => c instanceof Bone)
      const tip = settings?.tip ? new Vector3(...settings.tip) : child?.position.clone()
      if (!settings || !parent || !tip || tip.lengthSq() < 1e-12) continue
      const local = shape(parent).clone().invert().multiply(shape(bone))
      const rest = new Quaternion(), offset = new Vector3()
      local.decompose(offset, rest, new Vector3())
      const head = spot(bone, new Vector3()), tail = spot(bone, tip)
      const axis = tip.clone().normalize().applyQuaternion(rest)
      const turned = new Quaternion()
      shape(parent).decompose(new Vector3(), turned, new Vector3())
      // Holds the modeled shape against gravity, so a curl does not sag at rest.
      const down = new Vector3(0, -1, 0).applyQuaternion(turned.invert())
      const preload = axis.clone().multiplyScalar(down.dot(axis)).sub(down)
      const above = made.get(parent)
      if (!above && !this.anchors.includes(parent)) {
        this.anchors.push(parent)
        this.roots.push({ from: new Matrix4(), to: new Matrix4() })
      }
      const point = new Vector3()
      const link: Link = {
        bone, parent, above, rest, axis, offset, length: tip.length(), settings, preload, phase: (made.size * 2.399) % (2 * Math.PI),
        // Parts modeled close to the body keep that distance instead of being pushed out.
        clearance: this.colliders.map(c => Math.min(c.radius + (settings.radius ?? 0),
          segmentPoint(spot(c.bone, c.from), spot(c.bone, c.to), tail, point).distanceTo(tail))),
        root: above?.root ?? this.roots[this.anchors.indexOf(parent)],
        head, tail, velocity: new Vector3(), turn: new Quaternion(), scale: new Vector3(1, 1, 1),
      }
      made.set(bone, link)
      this.links.push(link)
    }
  }

  get bones() { return this.links.map(l => l.bone) }
  reset() { this.last = undefined }

  /**
   * Continues from the previous call, or settles first after a jump. The caller has
   * already posed the model. "poseAt" poses it for an earlier moment of the same take.
   */
  follow(seconds: number, poseAt?: (seconds: number) => void) {
    const elapsed = this.last === undefined ? -1 : seconds - this.last
    this.last = seconds
    if (elapsed === 0) {
      // The pose was edited in place. Let the loose parts hang from it.
      for (let i = 0; i < 12; i++) this.advance(1/30)
      this.clock = seconds
    } else if (elapsed > 0 && elapsed <= .5) this.advance(elapsed)
    else {
      this.fresh = true
      this.remainder = 0
      const count = poseAt ? 60 : 0
      this.clock = seconds - count / 30
      for (let i = 0; i <= count; i++) {
        poseAt?.(seconds + (i - count) / 30)
        this.advance(i ? 1/30 : 0)
      }
    }
    this.write()
  }

  /** Holds the last result, for redrawing an unchanged pose. */
  hold() { if (this.last !== undefined) this.write() }

  /** Follows a performance in real time. The returned function restores the pose. */
  live(seconds: number) {
    const poses = this.links.map(({ bone }) => bone.quaternion.clone())
    // A stalled camera or hidden tab carries on where it left off.
    if (this.last !== undefined && seconds - this.last > .5) this.last = seconds - .1
    this.follow(seconds)
    return () => this.links.forEach(({ bone }, i) => bone.quaternion.copy(poses[i]))
  }

  private advance(elapsed: number) {
    this.root.updateMatrixWorld(true)
    this.roots.forEach((r, i) => { r.from.copy(r.to); r.to.copy(this.anchors[i].matrixWorld) })
    for (const c of this.colliders) {
      c.a.copy(c.from).applyMatrix4(c.bone.matrixWorld)
      c.b.copy(c.to).applyMatrix4(c.bone.matrixWorld)
    }
    if (this.fresh) {
      this.fresh = false
      this.roots.forEach(r => r.from.copy(r.to))
      this.place(1, true)
      return
    }
    // A fixed step keeps the motion the same at every display rate.
    const total = elapsed + this.remainder
    const steps = Math.floor(total / step + 1e-6)
    this.remainder = Math.max(0, total - steps * step)
    for (let i = 1; i <= steps; i++) {
      this.clock += step
      this.place(i / steps, false)
    }
    // Without a whole step the bones simply ride along with their parents.
    if (!steps) this.roots.forEach(r => r.to.copy(r.from))
  }

  private place(progress: number, settle: boolean) {
    const p0 = new Vector3(), p1 = new Vector3(), q0 = new Quaternion(), q1 = new Quaternion(), s = new Vector3()
    const goal = new Vector3(), force = new Vector3(), near = new Vector3(), direction = new Vector3(), before = new Vector3()
    const push = new Vector3(), carry = new Vector3()
    const parentTurn = new Quaternion(), swing = new Quaternion(), scale = new Vector3()
    const size = this.root.getWorldScale(new Vector3()).y || 1
    const gust = this.breeze * size
    const cycle = this.loop && 2 * Math.PI / this.loop
    const [a, b, c, d] = drafts.map(speed => (cycle ? Math.max(1, Math.round(speed / cycle)) * cycle : speed) * this.clock)
    for (const link of this.links) {
      const { settings, above } = link
      before.copy(link.head)
      if (above) {
        parentTurn.copy(above.turn)
        scale.copy(above.scale)
        link.head.copy(link.offset).multiply(scale).applyQuaternion(parentTurn).add(above.head)
      } else {
        link.root.from.decompose(p0, q0, s)
        link.root.to.decompose(p1, q1, scale)
        parentTurn.copy(q0).slerp(q1, progress)
        link.head.copy(link.offset).multiply(scale).applyQuaternion(parentTurn).add(p0.lerp(p1, progress))
      }
      link.scale.copy(scale)
      const length = link.length * Math.abs(scale.y)
      goal.copy(link.axis).applyQuaternion(parentTurn)
      if (settle) {
        link.tail.copy(goal).multiplyScalar(length).add(link.head)
        link.velocity.set(0, 0, 0)
      } else {
        const rate = 2 * Math.PI * settings.stiffness
        const weight = earth * settings.gravity * size
        // Restoring rate of the spring and the pendulum together sets the damping.
        const natural = Math.sqrt(rate * rate + weight / length)
        carry.subVectors(link.head, before).divideScalar(step)
        link.velocity.sub(carry).multiplyScalar(Math.exp(-2 * settings.damping * natural * step)).add(carry)
        force.copy(goal).multiplyScalar(length).add(link.head).sub(link.tail).multiplyScalar(rate * rate)
        force.y -= weight
        force.add(direction.copy(link.preload).applyQuaternion(parentTurn).multiplyScalar(weight))
        const f = link.phase
        const air = natural * natural * length * gust * .055
        force.x += air * (Math.sin(a + f*.35) + .6*Math.sin(b + f))
        force.z += air * (.7*Math.sin(c + f*.5 + 1) + .5*Math.sin(d + f*1.3))
        link.velocity.addScaledVector(force, step)
        before.copy(link.tail)
        link.tail.addScaledVector(link.velocity, step)
        this.bend(link, goal, length, direction)
        link.velocity.subVectors(link.tail, before).divideScalar(step)
        before.copy(link.tail)
        // Restoring the length can push a bone back in, so repeat a few times.
        for (let pass = 0, touching = true; pass < 4 && touching; pass++) {
          touching = false
          this.colliders.forEach((shape, i) => {
            const reach = link.clearance[i] * size
            segmentPoint(shape.a, shape.b, link.tail, near)
            const gap = direction.subVectors(link.tail, near).length()
            if (gap >= reach || gap < 1e-9) return
            link.tail.copy(near).addScaledVector(direction, reach / gap)
            touching = true
          })
          if (touching) this.bend(link, goal, length, direction)
        }
        push.subVectors(link.tail, before)
        const shove = push.length()
        if (shove > 1e-9) {
          // Slide out of a contact at a limited speed. The correction adds no speed of its
          // own, or a bone caught between two shapes would rattle.
          link.tail.copy(before).addScaledVector(push, Math.min(1, length * .03 / shove))
          push.divideScalar(shove)
          link.velocity.sub(carry)
          link.velocity.addScaledVector(push, -Math.min(0, link.velocity.dot(push))).multiplyScalar(.9).add(carry)
        }
      }
      this.bend(link, goal, length, direction)
      swing.setFromUnitVectors(goal, direction)
      link.turn.copy(swing).multiply(parentTurn).multiply(link.rest)
    }
  }

  /** Brings the end of a bone back to its length and within its widest swing. */
  private bend(link: Link, goal: Vector3, length: number, direction: Vector3) {
    direction.subVectors(link.tail, link.head).normalize()
    const angle = direction.angleTo(goal), widest = MathUtils.degToRad(link.settings.limit ?? 75)
    if (angle > widest) direction.lerp(goal, 1 - widest / angle).normalize()
    link.tail.copy(direction).multiplyScalar(length).add(link.head)
  }

  private write() {
    const parentTurn = new Quaternion(), turned = new Quaternion(), s = new Vector3(), p = new Vector3(), axis = new Vector3()
    for (const { bone, above, root, turn, rest } of this.links) {
      if (above) parentTurn.copy(above.turn)
      else root.to.decompose(p, parentTurn, s)
      turned.copy(rest).invert().multiply(parentTurn.invert()).multiply(turn)
      if (turned.w < 0) turned.set(-turned.x, -turned.y, -turned.z, -turned.w)
      const angle = 2 * Math.acos(Math.min(1, turned.w))
      axis.set(turned.x, turned.y, turned.z).normalize()
      bone.quaternion.copy(rest).multiply(turned.setFromAxisAngle(axis, angle * this.movement)).normalize()
    }
  }
}
