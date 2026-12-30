import * as T from 'three'
import type { Item, Track, Vec } from './project'

// GLTFLoader replaces the track's runtime factory for CUBICSPLINE. Keeping
// the factory also preserves STEP samples and native quaternion SLERP.
type SourceTrack = T.KeyframeTrack & {
  createInterpolant: (() => T.Interpolant) & { isInterpolantFactoryMethodGLTFCubicSpline?: boolean }
}

function nearest(degrees: number, reference: number) {
  return degrees + 360 * Math.round((reference - degrees) / 360)
}

export function continuousEuler(e: T.Euler, previous?: Vec): Vec {
  const angles = [e.x, e.y, e.z].map(T.MathUtils.radToDeg) as Vec
  if (!previous) return angles
  const [first, middle, last] = [...e.order].map(axis => 'XYZ'.indexOf(axis))

  // At gimbal lock the two outer axes coincide. Split the change between
  // them so Three's choice of a zero outer angle doesn't introduce a jump.
  if (Math.abs(Math.abs(angles[middle]) - 90) < .00001) {
    const sign = (['XYZ', 'YZX', 'ZXY'].includes(e.order) ? 1 : -1) * Math.sign(angles[middle])
    const change = angles[first] - previous[first] + sign * (angles[last] - previous[last])
    const half = nearest(change, 0) / 2
    angles[first] = previous[first] + half
    angles[last] = previous[last] + sign * half
  }

  // Crossing ±90° on the middle axis can flip both outer axes by 180°.
  // Unwrap both equivalent Euler representations, then keep the closer one.
  const direct = angles.map((v, i) => nearest(v, previous[i])) as Vec
  const alternate = angles.map((v, i) => nearest(i === middle ? 180 - v : 180 + v, previous[i])) as Vec
  const cost = (v: Vec) => v.reduce((sum, a, i) => sum + (a - previous[i]) ** 2, 0)
  return cost(direct) <= cost(alternate) ? direct : alternate
}

function compact(values: Vec[], tolerance: number): Track {
  const first = values[0], end = values.length - 1
  if (values.every(v => v.every((a, i) => Math.abs(a - first[i]) <= tolerance))) return { 0: first }
  const last = values[end]
  if (values.every((v, frame) => v.every((a, i) =>
    Math.abs(a - T.MathUtils.lerp(first[i], last[i], frame / end)) <= tolerance))) {
    return { 0: first, [end]: last }
  }
  const keys: Track = {}
  values.forEach((v, frame) => {
    if (v.every((a, i) => a === values[frame - 1]?.[i] && a === values[frame + 1]?.[i])) return
    keys[frame] = v
  })
  return keys
}

export type MorphClip={end:number, sample:(frame:number)=>number[]}

export function buildClip(clip: T.AnimationClip, root: T.Object3D, fps: number, morphs=new Map<T.Object3D,MorphClip>()): Map<T.Object3D, Item['keys']> {
  const result = new Map<T.Object3D, Item['keys']>()
  const invalid = new Error('Invalid GLB animation data.')
  const oversized = new Error('GLB animation is too large. Shorten the clip or reduce its animated channels.')
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(clip.duration) || clip.duration < 0) throw invalid
  if (Math.round(clip.duration * fps) > 10_000) throw oversized
  let sourceCount = 0, sampleCount = 0, keyCount = 0
  const q = new T.Quaternion(), euler = new T.Euler()

  for (const track of clip.tracks as SourceTrack[]) {
    const { nodeName, propertyName, propertyIndex } = T.PropertyBinding.parseTrackName(track.name)
    if (propertyIndex || !['position', 'quaternion', 'scale','morphTargetInfluences'].includes(propertyName)) continue
    const node = T.PropertyBinding.findNode(root, nodeName) as T.Object3D | null
    if (!node) continue
    const channel = propertyName === 'quaternion' ? 'rotation' : propertyName === 'scale' ? 'scale' : 'position'
    const rotating = channel === 'rotation'
    const weights=propertyName==='morphTargetInfluences'
    const width=weights?(node instanceof T.Mesh ? node.morphTargetInfluences?.length : 0):rotating?4:3
    if(!width)throw invalid
    const size = width * (track.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline ? 3 : 1)
    const times = track.times
    sourceCount += times.length
    if (sourceCount > 1_000_000) throw oversized
    if (!times.length || track.getValueSize() !== size || !track.values.every(Number.isFinite) ||
        !times.every((t, i) => Number.isFinite(t) && t >= 0 && (!i || t > times[i - 1]))) throw invalid

    const seconds = times[times.length - 1]
    const end = seconds === 0 ? 0 : Math.max(1, Math.round(seconds * fps))
    sampleCount += (end + 1)*(weights?width:1)
    if (end > 10_000 || sampleCount > 1_000_000) throw oversized
    const curve = track.createInterpolant()
    if(weights){
      morphs.set(node,{end,sample(frame){
        const result=Array.from(curve.evaluate(frame>=end?seconds:Math.fround(frame/fps)) as Float32Array)
        if(!result.every(Number.isFinite))throw invalid
        return result
      }})
      continue
    }
    const values: Vec[] = []
    for (let frame = 0; frame <= end; frame++) {
      // Float32 time matches the source timestamps at STEP boundaries.
      const v = curve.evaluate(frame === end ? seconds : Math.fround(frame / fps))
      if (!v.every(Number.isFinite)) throw invalid
      if (rotating) {
        q.fromArray(v)
        if (q.lengthSq() < 1e-15) throw invalid
        euler.setFromQuaternion(q.normalize(), node.rotation.order)
        values.push(continuousEuler(euler, values[frame - 1]))
      } else values.push([v[0], v[1], v[2]])
    }
    const keys = compact(values, rotating ? 1e-4 : 1e-7)
    keyCount += Object.keys(keys).length
    if (keyCount > 200_000) throw oversized
    const channels = result.get(node) ?? {}
    channels[channel] = keys
    result.set(node, channels)
  }
  return result
}
