import type { Model, Project, Vec } from '../project'
import { Retarget, type LimbStance, type Stance, type Turn } from '../kinect/retarget'
import { gaits } from './gaits'

export type BodyMotion = { id: string, label: string, group: 'Everyday' | 'Moving' | 'Expressive' | 'Poses', about: string, seconds: number, at: (phase: number) => Stance }

const turn = Math.PI * 2
const sin = (phase: number, cycles = 1, offset = 0) => Math.sin((phase * cycles + offset) * turn)
/** Rises from 0 to 1 between two moments. */
const ease = (from: number, to: number, t: number) => { const x = Math.min(1, Math.max(0, (t - from) / (to - from))); return x * x * x * (x * (x * 6 - 15) + 10) }
/** Up between a and b, down between c and d. */
const hold = (a: number, b: number, c: number, d: number, t: number) => ease(a, b, t) * (1 - ease(c, d, t))
const rest: LimbStance = { raise: 2, out: 9, bend: 14 }
const stance: LimbStance = { out: 4 }
const blend = (a: LimbStance, b: LimbStance, t: number): LimbStance => ({
  raise: mix(a.raise, b.raise, t), out: mix(a.out, b.out, t), twist: mix(a.twist, b.twist, t), bend: mix(a.bend, b.bend, t),
  end: [0, 1, 2].map(i => mix(a.end?.[i], b.end?.[i], t)) as [number, number, number],
})
const mix = (a = 0, b = 0, t: number) => a + (b - a) * t
const standing = (phase: number): Stance => {
  const breath = sin(phase, 2), sway = sin(phase)
  return {
    hips: [0, sway * 1.5, sway * 1.2], chest: [breath * 1.1, sway * -1, sway * -.8], head: [breath * -.6, sway * 2, 0], shift: [sway * .018, 0, 0],
    leftArm: { ...rest, out: 9 + breath }, rightArm: { ...rest, out: 9 + breath },
    leftLeg: { out: 4 + sway }, rightLeg: { out: 4 - sway },
  }
}

/** Reads evenly spaced samples of a cycle along a smooth curve. */
const sample = (values: number[], phase: number) => {
  const n = values.length, p = (((phase % 1) + 1) % 1) * n, i = Math.floor(p), t = p - i
  const [a, b, c, d] = [-1, 0, 1, 2].map(k => values[(i + k + n) % n])
  return b + t * ((c - a) / 2 + t * (a - 2.5 * b + 2 * c - d / 2 + t * ((d - a) / 2 + 1.5 * (b - c))))
}
/** A recorded gait. The right side repeats the left half a cycle later, mirrored. */
const gait = (id: keyof typeof gaits) => (phase: number): Stance => {
  const data = gaits[id], all = (channels: number[][], p = phase) => channels.map(c => sample(c, p))
  const turn = (channels: number[][], p = phase, mirror = false) => { const [x, y, z, w] = all(channels, p); return (mirror ? [x, -y, -z, w] : [x, y, z, w]) as Turn }
  const leg = (p: number): LimbStance => ({ from: 'hip', reach: all(data.foot, p) as Vec, end: [sample(data.pitch, p), data.turnout, 0], toes: sample(data.toes, p), pole: data.knee as Vec })
  const arm = (p: number, right: boolean): LimbStance => ({ upper: turn(data.upper, p, right), lower: turn(data.lower, p, right), hand: turn(data.hand, p, right) })
  return { hips: turn(data.hips), chest: turn(data.chest), head: turn(data.head), shift: all(data.shift) as Vec,
    leftLeg: leg(phase), rightLeg: leg(phase + .5), leftArm: arm(phase, false), rightArm: arm(phase + .5, true) }
}
const pose = (id: string, label: string, about: string, value: Stance): BodyMotion => ({ id, label, about, group: 'Poses', seconds: 0, at: () => value })

export const bodyMotions: BodyMotion[] = [
  { id: 'idle', label: 'Idle', group: 'Everyday', about: 'Breathing with a slow shift of weight', seconds: 4, at: standing },
  { id: 'look', label: 'Look around', group: 'Everyday', about: 'Glances to one side, then the other', seconds: 5, at: t => {
    const side = hold(.08, .2, .35, .48, t) - hold(.52, .64, .8, .92, t), base = standing(t)
    return { ...base, head: [-3 * Math.abs(side), side * 52, side * -4], chest: [0, side * 16, 0], hips: [0, side * 4, 0] }
  } },
  { id: 'talk', label: 'Talk', group: 'Everyday', about: 'Easy hand gestures for a conversation', seconds: 5, at: t => {
    const a = hold(.04, .16, .42, .55, t), b = hold(.46, .58, .84, .97, t), base = standing(t)
    return { ...base, head: [sin(t, 5) * 3, a * 7 - b * 7, sin(t, 2) * 2],
      rightArm: blend(rest, { raise: 22 + sin(t, 4) * 7, out: 14, twist: -18, bend: 82 + sin(t, 5) * 12, end: [-18, 0, -40] }, a),
      leftArm: blend(rest, { raise: 22 + sin(t, 4) * 7, out: 14, twist: -18, bend: 82 + sin(t, 5) * 12, end: [-18, 0, -40] }, b) }
  } },
  { id: 'sit', label: 'Sit', group: 'Everyday', about: 'Seated at chair height, hands in the lap', seconds: 4, at: t => {
    const breath = sin(t, 2), sway = sin(t)
    const arm = (way: number): LimbStance => ({ reach: [-.03, .17, .37 + way * .03], from: 'hip', pole: [.75, -.5, -.6], fingers: [-.45, -.12, 1], palm: [0, -1, -.1] })
    return { hips: [-6, 0, 0], chest: [breath * 1.2, sway * 1.5, 0], head: [2 - breath * .8, sway * 6, sway * 1.5],
      leftLeg: { raise: 82, out: 3, bend: 84, end: [0, 3, 0] }, rightLeg: { raise: 82, out: 3, bend: 93, end: [5, 3, 0] }, leftArm: arm(1), rightArm: arm(-1) }
  } },
  { id: 'walk', label: 'Walk', group: 'Moving', about: 'A relaxed walk in place that loops', seconds: gaits.walk.seconds, at: gait('walk') },
  { id: 'run', label: 'Run', group: 'Moving', about: 'A quick run in place that loops', seconds: gaits.run.seconds, at: gait('run') },
  { id: 'sneak', label: 'Sneak', group: 'Moving', about: 'Low, careful steps', seconds: gaits.sneak.seconds, at: gait('sneak') },
  { id: 'jump', label: 'Jump', group: 'Moving', about: 'Crouch, leap and land', seconds: 1.8, at: t => {
    const crouch = hold(.08, .26, .3, .38, t) + hold(.6, .68, .74, .95, t) * .75, air = Math.max(0, (t - .36) * (.62 - t)) / .0169, arms = hold(.28, .4, .56, .72, t)
    const leg = { raise: crouch * 52 + air * 8, out: 5, bend: crouch * 98 + air * 22, end: [air * 32, 0, 0] as [number, number, number] }
    const arm = blend({ ...rest, raise: 2 - crouch * 42 }, { raise: 165, out: 12, bend: 12 }, arms)
    return { hips: [crouch * 16, 0, 0], chest: [crouch * 34, 0, 0], head: [crouch * 10 - arms * 10, 0, 0], shift: [0, air * .32, 0], leftLeg: leg, rightLeg: leg, leftArm: arm, rightArm: arm }
  } },
  { id: 'squat', label: 'Squat', group: 'Moving', about: 'One full squat with arms forward', seconds: 2.4, at: t => {
    const down = hold(.08, .42, .54, .9, t), leg = { raise: down * 88, out: 6 + down * 12, bend: down * 112 }, arm = blend(rest, { raise: 84, out: 5, bend: 5 }, down)
    return { hips: [down * 18, 0, 0], chest: [down * 30, 0, 0], head: [down * 6, 0, 0], leftLeg: leg, rightLeg: leg, leftArm: arm, rightArm: arm }
  } },
  { id: 'wave', label: 'Wave', group: 'Expressive', about: 'A friendly hello with the right arm', seconds: 3, at: t => {
    const up = hold(.04, .22, .78, .97, t), base = standing(t)
    return { ...base, chest: [0, 0, up * 3], head: [0, up * -4, up * 6],
      rightArm: blend(rest, { raise: 0, out: 88, twist: 92, bend: 76 + sin(t, 6) * 20, end: [0, sin(t, 6, -.08) * 10, 0] }, up) }
  } },
  { id: 'cheer', label: 'Cheer', group: 'Expressive', about: 'Both arms up with a bounce', seconds: 2, at: t => {
    const up = hold(.02, .2, .82, .98, t), beat = Math.max(0, sin(t, 4)) * up
    const arm = blend(rest, { raise: 0, out: 150 + beat * 14, twist: 90, bend: 26 - beat * 16 }, up), leg = { raise: (1 - beat) * up * 9, out: 6, bend: (1 - beat) * up * 18 }
    return { hips: [0, 0, 0], chest: [-6 * up, 0, 0], head: [-12 * up, 0, 0], shift: [0, beat * .05, 0], leftArm: arm, rightArm: arm, leftLeg: leg, rightLeg: leg }
  } },
  { id: 'clap', label: 'Clap', group: 'Expressive', about: 'Steady applause', seconds: 2, at: t => {
    // The hands meet quickly, stay together for a moment and part more slowly.
    const beat = t * 5 % 1, apart = ease(.1, .55, beat) * (1 - ease(.68, 1, beat)), base = standing(t)
    const arm = (way: number): LimbStance => ({ from: 'chest', reach: [.05 + apart * .27, -.34 - apart * .03 + way * .015, .5], pole: [.55, -1, -.35], fingers: [-.05 + apart * .25, .62, 1], palm: [-1, 0, apart * .25] })
    return { ...base, chest: [2 + (1 - apart) * 1.2, 0, 0], head: [(1 - apart) * 2.5, sin(t) * 3, sin(t) * 2], leftArm: arm(1), rightArm: arm(-1) }
  } },
  { id: 'dance', label: 'Dance', group: 'Expressive', about: 'A side-to-side groove that loops', seconds: 2, at: t => {
    const side = sin(t), dip = (1 + Math.cos(t * 4 * turn)) / 2
    const leg = (way: number) => ({ raise: 12 + dip * 10 + side * way * 4, out: 9 - side * way * 6, bend: 24 + dip * 20 + side * way * 8 })
    const arm = (way: number) => ({ raise: 38 + side * way * 24, out: 26, twist: 16, bend: 96 + side * way * 22, end: [10, 0, 0] as [number, number, number] })
    return { hips: [0, side * 12, side * -8], chest: [5, side * -16, side * 8], head: [dip * 7, side * 12, side * 5], shift: [side * .1, 0, 0], leftLeg: leg(1), rightLeg: leg(-1), leftArm: arm(1), rightArm: arm(-1) }
  } },
  { id: 'bow', label: 'Bow', group: 'Expressive', about: 'A formal bow from the waist', seconds: 3, at: t => {
    const down = hold(.08, .38, .56, .92, t), arm = blend(rest, { raise: 12, out: 5, bend: 8 }, down)
    return { hips: [down * 26, 0, 0], chest: [down * 52, 0, 0], head: [down * 66, 0, 0], shift: [0, 0, down * -.12], leftArm: arm, rightArm: arm, leftLeg: { raise: down * 21, out: 2 }, rightLeg: { raise: down * 21, out: 2 } }
  } },
  { id: 'stretch', label: 'Stretch', group: 'Expressive', about: 'Reaches up and leans each way', seconds: 5, at: t => {
    const up = hold(.03, .2, .82, .98, t), lean = hold(.24, .36, .42, .52, t) - hold(.52, .62, .68, .8, t), arm = blend(rest, { raise: 172, out: 6, bend: 6 }, up)
    return { hips: [0, 0, lean * 4], chest: [up * -5, 0, lean * 22], head: [up * -12, 0, lean * 26], shift: [lean * .05, 0, 0], leftArm: arm, rightArm: arm, leftLeg: stance, rightLeg: stance }
  } },
  pose('relaxed', 'Relaxed', 'Weight on one leg, arms loose', { hips: [0, 0, 4], chest: [0, 4, -2], head: [2, 8, -3], shift: [.05, 0, 0],
    leftArm: { ...rest, bend: 20 }, rightArm: { out: 13, bend: 10 }, leftLeg: { raise: 0, out: 0 }, rightLeg: { raise: 12, out: 11, bend: 20, end: [0, 14, 0] } }),
  pose('hero', 'Hero', 'Feet planted, hands on hips', { chest: [-5, 0, 0], head: [-4, 0, 0],
    leftArm: { raise: -20, out: 46, twist: -58, bend: 100, end: [0, 0, 30] }, rightArm: { raise: -20, out: 46, twist: -58, bend: 100, end: [0, 0, 30] }, leftLeg: { out: 13 }, rightLeg: { out: 13 } }),
  pose('point', 'Point ahead', 'The right arm leads the eye', { hips: [0, 10, 0], chest: [4, 18, 0], head: [0, -6, 0],
    rightArm: { raise: 86, out: 6, bend: 4 }, leftArm: { ...rest, bend: 30 }, leftLeg: { raise: -12, out: 4 }, rightLeg: { raise: 20, out: 4, bend: 16 } }),
  pose('tpose', 'T-pose', 'Arms out, for rigging and export', { leftArm: { out: 90 }, rightArm: { out: 90 } }),
]

/** Bakes a motion to keys on any rig with recognizable body bones. Repeats it to fill `frames`. */
export function bakeBody(model: Model, doc: Project, motion: BodyMotion, repeats: number, speed = 1) {
  const rig = new Retarget(model, doc)
  if (!motion.seconds) return { ...rig.bake(doc, [{ time: 0, pose: rig.stand(motion.at(0)) }, { time: 1 / doc.fps, pose: rig.stand(motion.at(0)) }]), rig }
  const length = Math.max(2, Math.round(motion.seconds / speed * doc.fps))
  const cycle = Array.from({ length }, (_, i) => rig.stand(motion.at(i / length)))
  return { ...rig.bake(doc, Array.from({ length: length * repeats + 1 }, (_, i) => ({ time: i / doc.fps, pose: cycle[i % length] }))), rig }
}

/** Keep the pose without adding playback keys or changing the animation length. */
export function poseItems(model: Model, doc: Project, motion: BodyMotion) {
  const { items, rig } = bakeBody(model, doc, motion, 1)
  for (const bone of rig.bones) {
    const item = items[bone.id], still = Object.fromEntries(Object.entries(item.keys).flatMap(([c, track]) => track ? [[c, Object.values(track)[0]]] : []))
    items[bone.id] = { ...item, ...still, keys: { ...item.keys, position: undefined, rotation: undefined } }
  }
  return items
}
