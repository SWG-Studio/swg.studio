import type { Human } from './human'
import type { Outfit } from './recipe'

/** A finished piece of clothing in the rest pose, ready to skin. */
export type Piece = { position: Float32Array, normal: Float32Array, index: Uint32Array, bone: Uint16Array, weight: Float32Array }
type Level = { a: number[], b: number[], t: number[] }
type Shell = { source: number[], levels: Level[], index: number[], bone: Uint16Array, weight: Float32Array }
/** Signed distance from a seam in the neutral body. Fabric is kept where it is negative. */
type Seam = (vertex: Sample) => number
type Sample = { x: number, y: number, z: number, arm: number, head: number }
export type Vec = [number, number, number]

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
export const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }

export function normals(position: Float32Array, index: ArrayLike<number>) {
  const result = new Float32Array(position.length)
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3
    const ux = position[b] - position[a], uy = position[b + 1] - position[a + 1], uz = position[b + 2] - position[a + 2]
    const vx = position[c] - position[a], vy = position[c + 1] - position[a + 1], vz = position[c + 2] - position[a + 2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
    for (const at of [a, b, c]) { result[at] += x; result[at + 1] += y; result[at + 2] += z }
  }
  for (let i = 0; i < result.length; i += 3) {
    const length = Math.hypot(result[i], result[i + 1], result[i + 2]) || 1
    result[i] /= length; result[i + 1] /= length; result[i + 2] /= length
  }
  return result
}

/** Cuts clothes from the body suit that comes with the base mesh, so they follow every body shape. */
export class Tailor {
  private cache = new Map<string, Shell>()
  private suit: { source: number[], index: number[], level: Level }
  private samples: Sample[]
  private joint: (name: string) => Vec

  constructor(private human: Human) {
    this.joint = name => human.point(human.rest, name)
    const armBones = new Set(human.bones.flatMap(([name], i) => /arm|hand|index|middle|ring|pinky|thumb/.test(name) ? [i] : []))
    this.samples = Array.from({ length: human.vertices }, (_, v) => {
      let arm = 0, head = 0
      for (let k = 0; k < 4; k++) {
        const share = human.weight[v * 4 + k] / 255, bone = human.bone[v * 4 + k]
        if (armBones.has(bone)) arm += share
        if (human.bones[bone][0] === 'head') head += share
      }
      return { x: human.rest[v * 3], y: human.rest[v * 3 + 1], z: human.rest[v * 3 + 2], arm, head }
    })
    const source: number[] = [], slot = new Map<number, number>()
    const triangles = Array.from(human.triangles('suit'), corner => {
      const v = human.vertex[corner]
      if (!slot.has(v)) { slot.set(v, source.length); source.push(v) }
      return slot.get(v)!
    })
    // The suit is coarse. One round of curved subdivision keeps silhouettes smooth.
    const level: Level = { a: [], b: [], t: [] }, middles = new Map<number, number>(), index: number[] = []
    const middle = (a: number, b: number) => {
      const key = Math.min(a, b) * 65536 + Math.max(a, b)
      if (!middles.has(key)) {
        middles.set(key, source.length + level.a.length)
        level.a.push(a); level.b.push(b); level.t.push(.5)
      }
      return middles.get(key)!
    }
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = triangles.slice(i, i + 3), ab = middle(a, b), bc = middle(b, c), ca = middle(c, a)
      index.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca)
    }
    this.suit = { source, index, level }
  }

  private along(points: string[], t: number): { at: Vec, direction: Vec } {
    const [a, b] = points.slice(Math.min(points.length - 2, Math.floor(t))).map(this.joint), u = t - Math.min(points.length - 2, Math.floor(t))
    const d = b.map((v, i) => v - a[i]) as Vec, length = Math.hypot(...d)
    return { at: a.map((v, i) => mix(v, b[i], u)) as Vec, direction: d.map(v => v / length) as Vec }
  }
  /** Sleeve end. 0 is the shoulder, 1 the elbow and 2 the wrist. */
  private sleeve(t: number): Seam {
    const { at, direction: d } = this.along(['upperarm_l', 'lowerarm_l', 'hand_l'], t)
    return v => v.arm > .3 ? (Math.abs(v.x) - at[0]) * d[0] + (v.y - at[1]) * d[1] + (v.z - at[2]) * d[2] : -.2
  }
  private above(y: number, arms: number): Seam { return v => v.arm > .3 ? arms : y - v.y }
  private below(y: number): Seam { return v => v.arm > .3 ? .2 : v.y - y }
  private collar(depth: number): Seam {
    const [, y, z] = this.joint('neck_01')
    // An egg around the base of the neck. Lower necklines stretch it down the chest.
    return v => {
      if (v.y > y + .06 || v.head > .05) return .2
      const front = smooth(-.02, .05, v.z - z), side = .066 + depth * .035
      // The opening widens upward, so cloth never climbs the sides of the neck.
      return side + Math.max(0, v.y - y + .015) * 1.6 - Math.hypot(v.x, (v.z - z) * (1 - front * .8), Math.max(0, y - .012 - v.y) * side / (.05 + front * (.012 + depth * .11)))
    }
  }
  /** Leg end. 0 is the crotch and 1 the ankle. */
  private leg(t: number) { return mix(this.joint('thigh_l')[1] - .09, this.joint('foot_l')[1] + .015, t) }
  private get waist() { return mix(this.joint('spine_01')[1], this.joint('spine_02')[1], .35) }

  private midriff: Seam = v => v.arm > .3 ? -.2 : .5 * (this.joint('spine_03')[1] - .03 - this.waist + .02) - Math.abs(v.y - .5 * (this.joint('spine_03')[1] - .03 + this.waist - .02))

  private seams(kind: string, o: Outfit): Seam[] {
    const hem = mix(this.waist + .1, this.joint('thigh_l')[1] - .16, o.topLength)
    switch (kind) {
      case 'base': return [this.sleeve(.04), this.collar(.75), this.above(this.leg(.1), .2), this.midriff]
      case 'tank': return [this.sleeve(.05), this.collar(.25 + o.neckline * .75), this.above(hem, -.2)]
      case 'tee': case 'longsleeve': case 'sweater': return [this.sleeve(mix(.12, 1.95, o.sleeve)), this.collar(kind === 'sweater' ? o.neckline * .5 - .15 : o.neckline * .8), this.above(hem, -.2)]
      case 'shorts': return [this.below(this.waist), this.above(this.leg(mix(.03, .5, o.bottomLength)), .2)]
      case 'leggings': case 'trousers': return [this.below(this.waist), this.above(this.leg(mix(.2, 1, o.bottomLength)), .2)]
      case 'sneakers': return [this.below(this.joint('foot_l')[1] + .012)]
      case 'boots': return [this.below(this.joint('foot_l')[1] + .2)]
    }
    return [() => 1]
  }
  /** How far each body vertex lies inside a garment, for hiding skin that can't be seen. */
  covered(kind: string, outfit: Outfit) {
    const seams = this.seams(kind, outfit)
    return (vertex: number) => {
      let most = -1
      for (const seam of seams) most = Math.max(most, seam(this.samples[vertex]))
      return most < -.014
    }
  }

  private cut(kind: string, outfit: Outfit): Shell {
    const key = [kind, outfit.sleeve, outfit.topLength, outfit.neckline, outfit.bottomLength].join()
    const known = this.cache.get(key)
    if (known) return known
    const { human, suit } = this, seams = this.seams(kind, outfit)
    const { source, level } = suit
    const points: Sample[] = source.map(v => this.samples[v])
    level.a.forEach((a, i) => {
      const p = points[a], q = points[level.b[i]]
      points.push(between(p, q, .5))
    })
    const measure = (p: Sample) => Math.max(...seams.map(seam => seam(p))), field = points.map(measure)
    const clip: Level = { a: [], b: [], t: [] }, edges = new Map<number, number>(), index: number[] = []
    const cross = (a: number, b: number) => {
      const id = Math.min(a, b) * 65536 + Math.max(a, b)
      if (!edges.has(id)) {
        edges.set(id, points.length + clip.a.length)
        // Bisect, because seams curve between the points of a coarse mesh.
        let low = 0, high = 1
        for (let k = 0; k < 9; k++) {
          const t = (low + high) / 2
          if (measure(between(points[a], points[b], t)) < 0 === field[a] < 0) low = t
          else high = t
        }
        clip.a.push(a); clip.b.push(b); clip.t.push((low + high) / 2)
      }
      return edges.get(id)!
    }
    for (let i = 0; i < suit.index.length; i += 3) {
      const triangle = suit.index.slice(i, i + 3), shape: number[] = []
      triangle.forEach((v, k) => {
        const next = triangle[(k + 1) % 3]
        if (field[v] < 0) shape.push(v)
        if (field[v] < 0 !== field[next] < 0) shape.push(cross(v, next))
      })
      for (let k = 2; k < shape.length; k++) index.push(shape[0], shape[k - 1], shape[k])
    }
    const levels = [level, clip], count = points.length + clip.a.length
    const bone = new Uint16Array(count * 4), weight = new Float32Array(count * 4)
    source.forEach((v, i) => { for (let k = 0; k < 4; k++) { bone[i * 4 + k] = human.bone[v * 4 + k]; weight[i * 4 + k] = human.weight[v * 4 + k] / 255 } })
    let at = source.length
    for (const { a, b, t } of levels) for (let i = 0; i < a.length; i++, at++) blend(bone, weight, a[i], b[i], t[i], at)
    const shell = { source, levels, index, bone, weight }
    if (this.cache.size > 60) this.cache.clear()
    this.cache.set(key, shell)
    return shell
  }

  make(kind: string, outfit: Outfit, body: Float32Array, bodyNormals: Float32Array): Piece | undefined {
    if (kind === 'none') return
    if (kind === 'skirt' || kind === 'pleated') return this.skirt(kind === 'pleated', outfit, body)
    const shell = this.cut(kind, outfit)
    const count = shell.source.length + shell.levels.reduce((n, l) => n + l.a.length, 0)
    const position = new Float32Array(count * 3), normal = new Float32Array(count * 3)
    shell.source.forEach((v, i) => {
      for (let c = 0; c < 3; c++) { position[i * 3 + c] = body[v * 3 + c]; normal[i * 3 + c] = bodyNormals[v * 3 + c] }
    })
    let at = shell.source.length
    for (const { a, b, t } of shell.levels) for (let i = 0; i < a.length; i++, at++) {
      const p = a[i] * 3, q = b[i] * 3, u = t[i], o = at * 3
      let da = 0, db = 0, length = 0
      for (let c = 0; c < 3; c++) {
        position[o + c] = mix(position[p + c], position[q + c], u)
        length += (normal[o + c] = mix(normal[p + c], normal[q + c], u)) ** 2
      }
      // Project onto both tangent planes and average, as in Phong tessellation.
      for (let c = 0; c < 3; c++) { da += (position[o + c] - position[p + c]) * normal[p + c]; db += (position[o + c] - position[q + c]) * normal[q + c] }
      for (let c = 0; c < 3; c++) {
        position[o + c] -= .6 * (da * normal[p + c] * (1 - u) + db * normal[q + c] * u)
        normal[o + c] /= Math.sqrt(length) || 1
      }
    }
    const top = ['tank', 'tee', 'longsleeve', 'sweater'].includes(kind), trousers = kind === 'trousers' || kind === 'shorts'
    const ease = kind === 'base' ? .0015 : kind === 'leggings' ? .004 : kind === 'sneakers' || kind === 'boots' ? .007
      : trousers ? .006 + outfit.bottomEase * .012 : .005 + outfit.topEase * (kind === 'sweater' ? .015 : .008)
    const waistband = this.human.point(body, 'thigh_l')[1]
    for (let i = 0; i < count; i++) {
      // Trousers lie flat above the hips, so a top can hang over them.
      const amount = trousers ? mix(ease, .003, smooth(waistband - .06, waistband + .02, position[i * 3 + 1])) : ease
      for (let c = 0; c < 3; c++) position[i * 3 + c] += normal[i * 3 + c] * amount
    }
    const used = [...new Set(shell.index)]
    const joint = (name: string) => this.human.point(body, name)
    const arm = (i: number) => { let sum = 0; for (let k = 0; k < 4; k++) if (/arm|hand/.test(this.human.bones[shell.bone[i * 4 + k]][0])) sum += shell.weight[i * 4 + k]; return sum }
    if (top) {
      const arms = new Map(used.map(i => [i, arm(i)])), loose = outfit.topEase, cuff = kind === 'sweater'
      const [, chest] = joint('spine_03'), [, hips, z] = joint('pelvis')
      hang(position, used.filter(i => arms.get(i)! < .5), [[0, chest - .02, z], [0, hips - .25, z]], .35 + loose * .6, loose * .02, .006 + loose * .006, cuff ? .03 : 0)
      for (const side of 'lr') {
        const sign = side === 'l' ? 1 : -1
        hang(position, used.filter(i => position[i * 3] * sign > 0 && arms.get(i)! >= .5),
          [joint('upperarm_' + side), joint('lowerarm_' + side), joint('hand_' + side)], .1 + loose * .5, loose * .018, .003 + loose * .005, cuff ? .03 : 0)
      }
    }
    if (trousers) {
      const loose = outfit.bottomEase, crotch = joint('thigh_l')[1] - .07
      for (const side of 'lr') {
        const sign = side === 'l' ? 1 : -1, ids = used.filter(i => position[i * 3] * sign > 0 && position[i * 3 + 1] < crotch)
        hang(position, ids, [joint('thigh_' + side), joint('calf_' + side), joint('foot_' + side)], .25 + loose * .65, loose * .03 + outfit.flare * .07, .002 + loose * .006, 0)
        for (const i of ids) if (position[i * 3] * sign < .003) position[i * 3] = sign * .003
      }
    }
    return hem({ position, normal, index: Uint32Array.from(shell.index), bone: shell.bone, weight: shell.weight }, kind === 'base' ? .001 : kind === 'sweater' ? .006 : .0035)
  }

  /** A tube around the hips. Its rows start at the waist and never narrow. */
  private skirt(pleated: boolean, { bottomLength, flare, bottomEase }: Outfit, body: Float32Array): Piece {
    const { human } = this, joint = (name: string) => human.point(body, name)
    const waist = mix(joint('spine_01')[1], joint('spine_02')[1], .35), ankle = joint('foot_l')[1], [, hip, z] = joint('pelvis')
    const end = mix(hip - .16, ankle + .03, bottomLength), rows = 28, around = pleated ? 144 : 96
    const radii = Array.from({ length: rows + 1 }, () => new Float32Array(around))
    const knee = joint('calf_l')[1]
    for (const v of this.suit.source) {
      const y = body[v * 3 + 1]
      // Below the knees the legs spread in the rest pose. Following them would make a tent.
      if (this.samples[v].arm > .2 || y > waist + .02 || y < Math.max(end, knee) - .03) continue
      const x = body[v * 3], dz = body[v * 3 + 2] - z, r = Math.hypot(x, dz), row = clamp((waist - y) / (waist - end)) * rows
      const slot = Math.round((Math.atan2(x, dz) / (2 * Math.PI) + 1) * around) % around, spread = Math.ceil(around / 24)
      for (let k = -spread; k <= spread; k++) {
        const s = (slot + k + around) % around, reach = r * Math.cos(k / around * 2 * Math.PI)
        for (const n of [Math.floor(row), Math.ceil(row)]) radii[n][s] = Math.max(radii[n][s], reach)
      }
    }
    const position: number[] = [], bone: number[] = [], weight: number[] = [], index: number[] = []
    const ids = Object.fromEntries(human.bones.map(([name], i) => [name, i]))
    let previous = new Float32Array(around)
    for (let row = 0; row <= rows; row++) {
      const s = row / rows, y = mix(waist, end, s), drop = (waist - y)
      const ring = radii[row].map((r, k) => Math.max(r, previous[k]))
      const even = ring.map((_, k) => { let sum = 0; for (let j = -4; j <= 4; j++) sum += ring[(k + j + around) % around]; return Math.max(ring[k], sum / 9) })
      previous = even
      for (let k = 0; k < around; k++) {
        const angle = k / around * 2 * Math.PI, open = smooth(.05, .3, drop)
        const fold = pleated ? ((k % 6) / 6 - .5) * .026 * smooth(.02, .12, drop)
          : (Math.sin(angle * 9 + 1) + .6 * Math.sin(angle * 14 + 2.4)) * .014 * open * (.25 + flare + bottomEase * .5)
        const r = even[k] + .009 + bottomEase * .015 * open + drop * (.04 + flare * .75) + fold
        const x = Math.sin(angle) * r
        position.push(x, y, z + Math.cos(angle) * r)
        const left = smooth(-.09, .09, x), follow = smooth(.04, .35, drop) * .8, low = follow * smooth(hip - knee, hip - ankle, drop) * .5
        bone.push(ids.pelvis, ids.thigh_l, ids.thigh_r, left > .5 ? ids.calf_l : ids.calf_r)
        weight.push(1 - follow, Math.max(0, follow * left - (left > .5 ? low : 0)), Math.max(0, follow * (1 - left) - (left > .5 ? 0 : low)), low)
        if (row < rows) {
          const a = row * around + k, b = row * around + (k + 1) % around
          index.push(a, a + around, b, b, a + around, b + around)
        }
      }
    }
    const p = Float32Array.from(position)
    return hem({ position: p, normal: p, index: Uint32Array.from(index), bone: Uint16Array.from(bone), weight: Float32Array.from(weight) }, .0035)
  }

  /** Flat soles traced around each foot, so characters stand on them instead of in them. */
  soles(kind: string, outfit: Outfit, shoes: Piece | undefined, body: Float32Array): Piece | undefined {
    if (!shoes || kind === 'none') return
    const position: number[] = [], bone: number[] = [], weight: number[] = [], index: number[] = []
    const names = this.human.bones.map(([name]) => name), low = Math.min(...shoes.index.reduce((set, i) => set.add(shoes.position[i * 3 + 1]), new Set<number>()))
    for (const side of ['l', 'r'] as const) {
      const sign = side === 'l' ? 1 : -1, ball = this.human.point(body, 'ball_' + side)[2]
      const points = [...new Set(shoes.index)].filter(i => shoes.position[i * 3] * sign > 0 && shoes.position[i * 3 + 1] < low + .05)
        .map(i => [shoes.position[i * 3], shoes.position[i * 3 + 2]] as [number, number])
      const outline = resample(hull(points), 48)
      const cx = outline.reduce((n, p) => n + p[0], 0) / outline.length, cz = outline.reduce((n, p) => n + p[1], 0) / outline.length
      const profile: [number, number][] = [[-.004, .02], [.004, .018], [.006, .008], [.005, -.02], [.001, -.024], [-1, -.024]]
      const start = position.length / 3
      profile.forEach(([grow, y], row) => outline.forEach(([x, z], k) => {
        const dx = x - cx, dz = z - cz, length = Math.hypot(dx, dz) || 1, scale = grow === -1 ? 0 : 1 + grow / length
        position.push(cx + dx * scale, low + y, cz + dz * scale)
        const toe = smooth(ball - .03, ball + .03, cz + dz * scale)
        bone.push(names.indexOf('foot_' + side), names.indexOf('ball_' + side), 0, 0)
        weight.push(1 - toe, toe, 0, 0)
        if (row < profile.length - 1) {
          const n = outline.length, a = start + row * n + k, b = start + row * n + (k + 1) % n
          index.push(a, a + n, b, b, a + n, b + n)
        }
      }))
    }
    const p = Float32Array.from(position)
    return { position: p, normal: normals(p, index), index: Uint32Array.from(index), bone: Uint16Array.from(bone), weight: Float32Array.from(weight) }
  }
}

function between(p: Sample, q: Sample, t: number): Sample {
  return { x: mix(p.x, q.x, t), y: mix(p.y, q.y, t), z: mix(p.z, q.z, t), arm: mix(p.arm, q.arm, t), head: mix(p.head, q.head, t) }
}

function blend(bone: Uint16Array, weight: Float32Array, a: number, b: number, t: number, to: number) {
  const sums = new Map<number, number>()
  for (const [from, share] of [[a, 1 - t], [b, t]]) for (let k = 0; k < 4; k++) {
    const w = weight[from * 4 + k] * share
    if (w) sums.set(bone[from * 4 + k], (sums.get(bone[from * 4 + k]) ?? 0) + w)
  }
  const best = [...sums].sort((p, q) => q[1] - p[1]).slice(0, 4), total = best.reduce((n, p) => n + p[1], 0) || 1
  best.forEach(([id, w], k) => { bone[to * 4 + k] = id; weight[to * 4 + k] = w / total })
}

/**
 * Lets fabric fall from the widest part above it instead of clinging. Measures the
 * widest radius along a limb, then moves each point toward it.
 */
function hang(position: Float32Array, ids: number[], axis: Vec[], drape: number, widen: number, fold: number, cuff: number) {
  if (!ids.length) return
  const lengths = axis.slice(1).map((p, i) => Math.hypot(...p.map((v, c) => v - axis[i][c]))), total = lengths.reduce((a, b) => a + b, 0)
  const rows = 32, bins = 40, widest = new Float32Array((rows + 1) * bins)
  const main = axis.at(-1)!.map((v, i) => v - axis[0][i]) as Vec, vertical = Math.abs(main[1]) / Math.hypot(...main) > .8
  const locate = (i: number) => {
    const p = [position[i * 3], position[i * 3 + 1], position[i * 3 + 2]]
    let best = { s: 0, center: axis[0], distance: Infinity }, walked = 0
    lengths.forEach((length, k) => {
      const a = axis[k], d = axis[k + 1].map((v, c) => (v - a[c]) / length)
      const along = clamp(p.reduce((n, v, c) => n + (v - a[c]) * d[c], 0), k ? 0 : -.3, k === lengths.length - 1 ? length + .3 : length)
      const center = a.map((v, c) => v + d[c] * along) as Vec, distance = Math.hypot(...p.map((v, c) => v - center[c]))
      if (distance < best.distance) best = { s: walked + along, center, distance }
      walked += length
    })
    const offset = p.map((v, c) => v - best.center[c]) as Vec
    // Arms point sideways in the rest pose, so measure around them from the front and top.
    const angle = Math.atan2(vertical ? offset[0] : offset[1], offset[2])
    return { i, s: best.s, offset, r: best.distance, turn: (angle / (2 * Math.PI) + 1) % 1 * bins }
  }
  const list = ids.map(locate), end = Math.max(...list.map(p => p.s))
  for (const { s, r, turn } of list) {
    if (s < 0) continue
    const row = Math.min(rows, Math.round(s / total * rows))
    for (let k = -1; k <= 1; k++) { const at = row * bins + (Math.round(turn) + k + bins) % bins; widest[at] = Math.max(widest[at], r) }
  }
  for (let row = 1; row <= rows; row++) for (let k = 0; k < bins; k++) widest[row * bins + k] = Math.max(widest[row * bins + k], widest[(row - 1) * bins + k] * .995)
  const read = (row: number, turn: number) => {
    const r0 = Math.floor(row), k0 = Math.floor(turn), fr = row - r0, fk = turn - k0
    const at = (r: number, k: number) => { let sum = 0; for (let j = -2; j <= 2; j++) sum += widest[Math.min(rows, r) * bins + (k + j + bins) % bins]; return sum / 5 }
    return mix(mix(at(r0, k0), at(r0, k0 + 1), fk), mix(at(r0 + 1, k0), at(r0 + 1, k0 + 1), fk), fr)
  }
  for (const { i, s, offset, r, turn } of list) {
    if (s <= 0 || r < 1e-5) continue
    const start = smooth(0, .12, s), angle = turn / bins * 2 * Math.PI
    let next = mix(r, Math.max(r, read(Math.min(rows, s / total * rows), turn)), drape * start) + widen * start * (s / total)
    next += fold * start * (Math.sin(angle * 4 + s * 22) * .5 + Math.sin(angle * 7 - s * 31 + 2) * .35 + Math.sin(s * 70 + Math.sin(angle * 2) * 2) * .3)
    if (cuff) next = mix(Math.min(next, r + .004), next, smooth(cuff * .6, cuff * 1.6, end - s))
    for (let c = 0; c < 3; c++) position[i * 3 + c] += offset[c] * (Math.max(next, r) / r - 1)
  }
}

/** Drops unused vertices and folds each open edge inward so fabric has visible thickness. */
function hem(piece: Piece, thickness: number): Piece {
  const { position, index } = piece, normal = normals(position, index)
  const slot = new Map<number, number>(), kept: number[] = [], ids: number[] = []
  for (const v of index) {
    if (!slot.has(v)) { slot.set(v, kept.length); kept.push(v) }
    ids.push(slot.get(v)!)
  }
  const edges = new Map<number, [number, number]>()
  for (let i = 0; i < ids.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = ids[i + k], b = ids[i + (k + 1) % 3]
    if (!edges.delete(b * 1048576 + a)) edges.set(a * 1048576 + b, [a, b])
  }
  const inner = new Map<number, number>(), extra: number[] = []
  const fold = (v: number) => {
    if (!inner.has(v)) { inner.set(v, kept.length + extra.length); extra.push(v) }
    return inner.get(v)!
  }
  for (const [a, b] of edges.values()) { const c = fold(a), d = fold(b); ids.push(b, a, c, b, c, d) }
  const all = [...kept, ...extra.map(v => kept[v])], result: Piece = {
    position: new Float32Array(all.length * 3), normal: new Float32Array(all.length * 3), index: Uint32Array.from(ids),
    bone: new Uint16Array(all.length * 4), weight: new Float32Array(all.length * 4),
  }
  all.forEach((v, i) => {
    const inside = i >= kept.length
    for (let c = 0; c < 3; c++) {
      result.position[i * 3 + c] = position[v * 3 + c] - (inside ? normal[v * 3 + c] * thickness : 0)
      result.normal[i * 3 + c] = normal[v * 3 + c] * (inside ? -1 : 1)
    }
    for (let k = 0; k < 4; k++) { result.bone[i * 4 + k] = piece.bone[v * 4 + k]; result.weight[i * 4 + k] = piece.weight[v * 4 + k] }
  })
  return result
}

function hull(points: [number, number][]) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: [number, number][]) => {
    const out: [number, number][] = []
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = out.slice(-2)
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break
        out.pop()
      }
      out.push(p)
    }
    return out.slice(0, -1)
  }
  // Clockwise seen from above, so the soles face outward.
  return [...half(points), ...half([...points].reverse())].reverse()
}
function resample(loop: [number, number][], count: number) {
  const lengths = loop.map((p, i) => Math.hypot(p[0] - loop[(i + 1) % loop.length][0], p[1] - loop[(i + 1) % loop.length][1]))
  const total = lengths.reduce((a, b) => a + b, 0)
  let i = 0, walked = 0
  return Array.from({ length: count }, (_, k): [number, number] => {
    const at = k / count * total
    while (walked + lengths[i] < at) walked += lengths[i++]
    const t = (at - walked) / lengths[i], a = loop[i], b = loop[(i + 1) % loop.length]
    return [mix(a[0], b[0], t), mix(a[1], b[1], t)]
  })
}
