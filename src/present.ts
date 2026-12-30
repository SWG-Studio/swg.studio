// Ways to show a finished model: pulled apart with labels, cut open, filmed and lit.
import * as T from 'three'
import type { Cut, Explode, Model, Project, Shot, Vec, View } from './project'

const offset = new T.Vector3(), rest = new T.Matrix4(), box = new T.Box3()
const axisOf = { x: 0, y: 1, z: 2 } as const

/** The separate pieces of a model that can move away from each other. Skinned pieces follow their bones instead. */
export function pieces(model: Model, items: Project['items']) {
  return model.entries.filter(e => e.parent && e.object instanceof T.Mesh && !(e.object instanceof T.SkinnedMesh) && !items[e.id]?.hidden && !items[e.id]?.deleted)
}

/** How far each piece moves, in its own parent's space, so that the model comes apart without piling up. */
export function spread(model: Model, items: Project['items'], { axis, amount }: Explode) {
  const { root, entries } = model, list = pieces(model, items), moves = new Map<string, T.Vector3>()
  if (!amount || list.length < 2) return moves
  root.updateMatrixWorld(true)
  const inside = root.matrixWorld.clone().invert(), all = new T.Box3()
  const parts = list.map(({ id, object }) => {
    const { geometry } = object as T.Mesh
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    const bounds = geometry.boundingBox!.clone().applyMatrix4(rest.multiplyMatrices(inside, object.matrixWorld))
    all.union(bounds)
    return { id, bounds, center: bounds.getCenter(new T.Vector3()), by: new T.Vector3() }
  })
  const middle = all.getCenter(new T.Vector3()), size = all.getSize(new T.Vector3())
  if (axis === 'out') {
    const far = size.length()
    for (const p of parts) if (p.center.distanceTo(middle) > far * .02) p.by.copy(p.center).sub(middle).multiplyScalar(amount * 1.4)
    // Stay above the floor.
    const low = Math.min(...parts.map(p => p.bounds.min.y + p.by.y))
    for (const p of parts) p.by.y += Math.max(0, all.min.y - low)
  } else {
    const k = axisOf[axis], gap = Math.max(size.getComponent(k) * .12, size.length() * .1), sorted = parts.toSorted((a, b) => a.center.getComponent(k) - b.center.getComponent(k))
    let edge = -Infinity
    for (const p of sorted) {
      const low = p.bounds.min.getComponent(k), next = edge === -Infinity ? low : Math.max(low, edge + gap)
      p.by.setComponent(k, (next - low) * amount)
      edge = next + p.bounds.max.getComponent(k) - low
    }
    if (axis !== 'y') {
      const shift = sorted.at(-1)!.by.getComponent(k) / 2
      for (const p of parts) p.by.setComponent(k, p.by.getComponent(k) - shift)
    }
  }
  const by = new Map(parts.map(p => [p.id, p.by])), parents = new Map(entries.map(e => [e.id, e.parent]))
  for (const { id, object, parent } of list) {
    const move = by.get(id)!.clone()
    // A piece already moves along with the piece it is attached to.
    for (let up = parent; up; up = parents.get(up)) { const carried = by.get(up); if (carried) { move.sub(carried); break } }
    moves.set(id, aim(move, rest.multiplyMatrices(inside, object.parent!.matrixWorld).invert()))
  }
  return moves
}
/** Turns and scales a direction, without the matrix's own offset. */
function aim(v: T.Vector3, m: T.Matrix4) { return v.applyMatrix4(m).sub(offset.setFromMatrixPosition(m)) }

const smooth = (t: number) => t * t * (3 - 2 * t)
/** Keyframes that take a model apart, hold it and put it back together. */
export function explodeKeys(doc: Project, model: Model, explode: Explode): Project['items'] {
  const items = { ...doc.items }, { duration } = doc
  for (const [id, by] of spread(model, items, explode)) {
    const item = items[id], track: Record<number, Vec> = {}
    const at = (frame: number, share: number) => { track[Math.round(frame)] = item.position.map((v, i) => v + by.getComponent(i) * share) as Vec }
    for (let i = 0; i <= 10; i++) {
      at(duration * (.08 + .3 * i / 10), smooth(i / 10))
      at(duration * (.62 + .3 * i / 10), 1 - smooth(i / 10))
    }
    items[id] = { ...item, keys: { ...item.keys, position: track } }
  }
  return items
}

/** The plane that hides one side of the scene. */
export function cutPlane({ axis, at, flip }: Cut, bounds: T.Box3, plane = new T.Plane()) {
  const k = axisOf[axis], low = bounds.min.getComponent(k), high = bounds.max.getComponent(k)
  const where = low + (high - low) * (at + 1) / 2, sign = flip ? 1 : -1
  plane.normal.set(0, 0, 0).setComponent(k, sign)
  plane.constant = -sign * where
  return plane
}

// Camera motion. Views are blended as an orbit around the target, so a turntable stays round.
type Orbit = [x: number, y: number, z: number, distance: number, around: number, up: number, fov: number]
const sphere = new T.Spherical()
function toOrbit({ eye, target, fov }: View): Orbit {
  sphere.setFromVector3(new T.Vector3(...eye).sub(new T.Vector3(...target)))
  return [...target, Math.log(Math.max(1e-4, sphere.radius)), sphere.theta, sphere.phi, fov]
}
function fromOrbit([x, y, z, distance, around, up, fov]: Orbit): View {
  const target = new T.Vector3(x, y, z)
  sphere.set(Math.exp(distance), Math.min(Math.PI - .001, Math.max(.001, up)), around)
  return { eye: new T.Vector3().setFromSpherical(sphere).add(target).toArray(), target: target.toArray(), fov }
}
const orbits = new WeakMap<Shot[], Orbit[]>()
export function viewAt(shots: Shot[], frame: number): View {
  let list = orbits.get(shots)
  if (!list) {
    list = shots.map(toOrbit)
    for (let i = 1; i < list.length; i++) list[i][4] += Math.round((list[i - 1][4] - list[i][4]) / (2 * Math.PI)) * 2 * Math.PI
    orbits.set(shots, list)
  }
  const next = shots.findIndex(s => s.frame > frame)
  if (next === 0) return fromOrbit(list[0])
  if (next < 0) return fromOrbit(list.at(-1)!)
  const i = next - 1, span = shots[next].frame - shots[i].frame, t = (frame - shots[i].frame) / span
  const slope = (k: number, c: number) => {
    const a = Math.max(0, k - 1), b = Math.min(shots.length - 1, k + 1)
    return (list[b][c] - list[a][c]) / (shots[b].frame - shots[a].frame) * span
  }
  const [t2, t3] = [t * t, t ** 3]
  return fromOrbit(list[i].map((v, c) => (2 * t3 - 3 * t2 + 1) * v + (t3 - 2 * t2 + t) * slope(i, c) + (3 * t2 - 2 * t3) * list[next][c] + (t3 - t2) * slope(next, c)) as Orbit)
}

export const shotNames = { turntable: 'Turntable', arc: 'Slow arc', 'push-in': 'Push in', 'pull-back': 'Pull back', rise: 'Rise' } as const
export type ShotName = keyof typeof shotNames
/** Camera keys for a ready-made move around what the camera looks at now. */
export function makeShot(name: ShotName, view: View, duration: number): Shot[] {
  const base = toOrbit(view), steps = Math.min(name === 'turntable' ? 12 : 10, duration)
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps, e = smooth(t), o = [...base] as Orbit
    if (name === 'turntable') o[4] += t * 2 * Math.PI
    if (name === 'arc') o[4] += (e - .5) * 1.2
    if (name === 'push-in') { o[3] += (1 - e) * .55; o[4] += (e - 1) * .25 }
    if (name === 'pull-back') { o[3] -= (1 - e) * .8; o[4] += (e - 1) * .35 }
    if (name === 'rise') { o[5] = T.MathUtils.lerp(Math.PI / 2 - .04, Math.min(o[5], 1.05), e); o[4] += (e - 1) * .4 }
    return { frame: Math.round(t * duration), ...fromOrbit(o) }
  })
}

type Lamp = [position: Vec, color: string, power: number]
type Lighting = { name: string, about: string, environment: Pick<Project['environment'], 'preset' | 'intensity' | 'rotation' | 'exposure'>, lights: [key: Lamp, rim: Lamp, fill: Lamp] }
const room = (preset: string, intensity: number, rotation = 0, exposure = 1) => ({ preset, intensity, rotation, exposure })
export const lightings: Record<string, Lighting> = {
  product: { name: 'Product', about: 'Bright softboxes and a clean edge', environment: room('Studio Softbox', 1, 0, 1.05), lights: [[[-3, 6, 5], '#fff5e9', 1.65], [[2, 4, -4], '#c9cdff', 2.4], [[5, 2, 3], '#ffffff', .5]] },
  soft: { name: 'Soft', about: 'Even light with few shadows', environment: room('Studio Softbox', 1.45), lights: [[[-3, 6, 5], '#ffffff', .6], [[2, 4, -4], '#e8ecff', .8], [[5, 3, 4], '#ffffff', .6]] },
  window: { name: 'Window', about: 'Daylight from one side', environment: room('Studio Softbox', .5, 0, 1.05), lights: [[[-7, 4, 1], '#fff1dc', 3.6], [[3, 5, -4], '#cfe0ff', .8], [[4, 1.5, 4], '#dfe8ff', .35]] },
  dramatic: { name: 'Dramatic', about: 'One strong light and deep shadow', environment: room('Studio Softbox', .16), lights: [[[-5, 5, 1.5], '#ffe2c2', 4.2], [[4, 3.5, -5], '#8fb0ff', 3.2], [[3, 1, 5], '#ffffff', .12]] },
  sunset: { name: 'Sunset', about: 'Low orange sun and violet shade', environment: room('Golden Hour', .8, 65, 1.05), lights: [[[-6, 1.8, 3], '#ff9d5c', 3.6], [[4, 3, -5], '#ff6f7d', 1.8], [[3, 4, 5], '#8c86ff', .5]] },
  edge: { name: 'Edge light', about: 'Dark front with bright outlines', environment: room('Moonlight', .2, 185, .95), lights: [[[0, 5, -6], '#ffffff', 3.5], [[-5, 2.5, -3], '#a9c2ff', 3.2], [[5, 2.5, -3], '#ffd2a8', 3.2]] },
}

export const labelled = (doc: Project) => doc.assets.some(a => doc.items[a.id].explode?.labels && !doc.items[a.id].hidden)
/** Draws a name beside each piece, with a line to it. The viewport, images and movies all use this. */
export function drawLabels(ctx: CanvasRenderingContext2D, doc: Project, models: Map<string, Model>, camera: T.PerspectiveCamera, width: number, height: number) {
  const unit = Math.max(.8, Math.min(width, height) / 720), font = Math.round(13 * unit), row = font * 1.95, edge = 14 * unit
  const spots: { text: string, x: number, y: number }[] = []
  for (const { id } of doc.assets) {
    const model = models.get(id)
    if (!model || !doc.items[id].explode?.labels || doc.items[id].hidden) continue
    for (const { id: part, object } of pieces(model, doc.items).slice(0, 60)) {
      const { geometry } = object as T.Mesh
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      const at = box.copy(geometry.boundingBox!).applyMatrix4(object.matrixWorld).getCenter(new T.Vector3()).project(camera)
      if (Math.abs(at.x) < 1.1 && Math.abs(at.y) < 1.1 && at.z < 1) spots.push({ text: doc.items[part].name, x: (at.x + 1) / 2 * width, y: (1 - at.y) / 2 * height })
    }
  }
  if (!spots.length) return
  const middle = spots.reduce((sum, s) => sum + s.x, 0) / spots.length, half = Math.ceil(spots.length / 2)
  const across = spots.toSorted((a, b) => a.x - b.x), left = new Set(across.filter((s, i) => i < half && s.x <= middle + width * .02))
  const span = Math.max(...spots.map(s => Math.abs(s.x - middle)))
  ctx.save()
  ctx.font = `600 ${font}px Inter Variable, Inter, system-ui, sans-serif`
  ctx.textBaseline = 'middle'
  for (const side of [-1, 1]) {
    const list = spots.filter(s => left.has(s) === (side < 0)).sort((a, b) => a.y - b.y)
    // Names keep the order of their pieces and never overlap.
    const ys = list.map(s => s.y)
    for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + row)
    const over = (ys.at(-1) ?? 0) + row / 2 + edge - height
    if (over > 0) for (let i = ys.length - 1, max = height - edge - row / 2; i >= 0; i--, max -= row) ys[i] = Math.min(ys[i], max)
    list.forEach(({ text, x, y }, i) => {
      const wide = ctx.measureText(text).width + font * 1.3, reach = middle + side * (span + 70 * unit)
      const near = side < 0 ? Math.max(edge + wide, reach) : Math.min(width - edge - wide, reach), start = side < 0 ? near - wide : near, at = ys[i]
      ctx.strokeStyle = 'rgba(235,236,245,.75)'
      ctx.lineWidth = 1.2 * unit
      ctx.beginPath(); ctx.moveTo(near, at); ctx.lineTo(near - side * 14 * unit, at); ctx.lineTo(x, y); ctx.stroke()
      ctx.fillStyle = '#fff'
      ctx.beginPath(); ctx.arc(x, y, 3 * unit, 0, 7); ctx.fill()
      ctx.fillStyle = 'rgba(20,21,27,.86)'
      ctx.beginPath(); ctx.roundRect(start, at - row * .42, wide, row * .84, 6 * unit); ctx.fill()
      ctx.fillStyle = '#f3f3f8'
      ctx.fillText(text, start + font * .65, at + 1)
    })
  }
  ctx.restore()
}

const number = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max
const vector = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(n => number(n, -1e6, 1e6))
export function validExplode(e: unknown): e is Explode {
  const { axis, amount, labels } = (e ?? {}) as Partial<Explode>
  return ['out', 'x', 'y', 'z'].includes(axis as string) && number(amount, 0, 3) && (labels === undefined || typeof labels === 'boolean')
}
export function validCut(c: unknown): c is Cut {
  const { axis, at, flip } = (c ?? {}) as Partial<Cut>
  return ['x', 'y', 'z'].includes(axis as string) && number(at, -1, 1) && (flip === undefined || typeof flip === 'boolean')
}
export function validShots(list: unknown): list is Shot[] {
  return Array.isArray(list) && list.length > 0 && list.length <= 1000 && list.every((s: Partial<Shot> | null, i) => s && Number.isInteger(s.frame) && s.frame! >= 0
    && (!i || s.frame! > list[i - 1].frame) && vector(s.eye) && vector(s.target) && number(s.fov, 1, 170))
}
