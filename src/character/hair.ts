import type { Human } from './human'
import type { Hair } from './recipe'
import { normals, smooth, type Piece, type Vec } from './garments'

export type HairPiece = Piece & { uv: Float32Array, color: Float32Array }
type Root = { a: number, b: number, c: number, u: number, v: number, angle: number, height: number, seed: number, layer: number }

export const add = (a: Vec, b: Vec, k = 1): Vec => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
export const sub = (a: Vec, b: Vec) => add(a, b, -1)
export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const unit = (a: Vec): Vec => { const n = Math.hypot(...a) || 1; return [a[0] / n, a[1] / n, a[2] / n] }
export const mix = (a: number, b: number, t: number) => a + (b - a) * t
/** A direction from the middle of the head. Azimuth 0 is the front, polar 0 the top. */
export const aim = (azimuth: number, polar: number): Vec => [Math.sin(polar) * Math.sin(azimuth), Math.cos(polar), Math.sin(polar) * Math.cos(azimuth)]
/** A direction on the shortest way between two others. */
export const between = (a: Vec, b: Vec, t: number): Vec => {
  const angle = Math.acos(Math.max(-1, Math.min(1, dot(a, b)))), sine = Math.sin(angle)
  return sine < 1e-4 ? a : unit([0, 1, 2].map(k => (a[k] * Math.sin((1 - t) * angle) + b[k] * Math.sin(t * angle)) / sine) as Vec)
}
export function random(seed: number) {
  return () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
}

/** Grows locks from fixed points on the scalp, so a style survives any change to the head. */
export class Stylist {
  private roots: Root[] = []
  /** The scalp, clipped along the hairline. Points lie between two body vertices. */
  readonly cap: { a: number, b: number, t: number }[] = []
  readonly capIndex: number[] = []
  private head: number[]

  constructor(private human: Human) {
    const { rest } = human, triangles = human.triangles('body'), next = random(7)
    const crown = human.point(rest, 'head_top'), eye = human.point(rest, 'eye_l'), head = human.point(rest, 'head')
    const unitHeight = crown[1] - eye[1], z = head[2] + .012
    /** Above 0 inside the hairline. It dips behind the ears and at the nape. */
    const inside = (v: number) => {
      const x = rest[v * 3], y = rest[v * 3 + 1], angle = Math.abs(Math.atan2(x, rest[v * 3 + 2] - z)) / Math.PI
      const line = angle < .28 ? mix(.6, .46, smooth(0, .28, angle)) : angle < .42 ? mix(.46, .16, smooth(.28, .42, angle))
        : angle < .62 ? mix(.16, .12, smooth(.42, .62, angle)) : mix(.12, -.62, smooth(.62, .8, angle))
      return (y - eye[1]) / unitHeight - line
    }
    const known = new Map<string, number>()
    const point = (a: number, b: number, t: number) => {
      const key = a + '-' + b
      if (!known.has(key)) { known.set(key, this.cap.length); this.cap.push({ a, b, t }) }
      return known.get(key)!
    }
    this.head = Array.from(triangles, corner => human.vertex[corner]).filter((_, i, all) => {
      const start = i - i % 3
      return [0, 1, 2].every(k => rest[all[start + k] * 3 + 1] > head[1] - .01 && Math.abs(rest[all[start + k] * 3]) < .083)
    })
    const areas: number[] = [], list: { ids: number[], angle: number, height: number }[] = []
    let total = 0
    for (let i = 0; i < triangles.length; i += 3) {
      const ids = [0, 1, 2].map(k => human.vertex[triangles[i + k]])
      if (ids.some(v => rest[v * 3 + 1] < head[1] - .02 || Math.abs(rest[v * 3]) > .12)) continue
      const depth = ids.map(inside)
      if (Math.max(...depth) < 0) continue
      const p = ids.map(v => [rest[v * 3], rest[v * 3 + 1], rest[v * 3 + 2]] as Vec)
      const middle = p.reduce((a, b) => add(a, b)).map(v => v / 3) as Vec
      const face = cross(sub(p[1], p[0]), sub(p[2], p[0]))
      // Ears fold back on themselves. Only surfaces facing away from the skull grow hair.
      if (dot(unit(face), unit([middle[0], middle[1] - eye[1] - .02, middle[2] - z])) < .35) continue
      const shape: number[] = []
      ids.forEach((v, k) => {
        const next = (k + 1) % 3
        if (depth[k] >= 0) shape.push(point(v, v, 0))
        if (depth[k] >= 0 !== depth[next] >= 0) shape.push(v < ids[next] ? point(v, ids[next], depth[k] / (depth[k] - depth[next])) : point(ids[next], v, depth[next] / (depth[next] - depth[k])))
      })
      for (let k = 2; k < shape.length; k++) this.capIndex.push(shape[0], shape[k - 1], shape[k])
      if (Math.min(...depth) < 0) continue
      total += Math.hypot(...face)
      areas.push(total)
      list.push({ ids, angle: Math.atan2(middle[0], middle[2] - z) / Math.PI, height: (middle[1] - eye[1]) / unitHeight })
    }
    for (let i = 0; i < 3600; i++) {
      const pick = next() * total, { ids, angle, height } = list[Math.min(list.length - 1, areas.findIndex(v => v >= pick))]
      let u = next(), v = next()
      if (u + v > 1) { u = 1 - u; v = 1 - v }
      this.roots.push({ a: ids[0], b: ids[1], c: ids[2], u, v, angle, height, seed: next(), layer: next() })
    }
  }

  make(style: Hair, body: Float32Array, bodyNormals: Float32Array): HairPiece | undefined {
    if (style.style === 'none') return
    const { human } = this, point = (name: string) => human.point(body, name)
    const crown = point('head_top'), eye = point('eye_l'), headJoint = point('head'), neck = point('neck_01'), chest = point('spine_03')
    const size = (crown[1] - eye[1]) / .12
    const center: Vec = [0, mix(eye[1], crown[1], .22), headJoint[2] + .012]
    const collide = this.collider(body, center, neck)
    const bones = Object.fromEntries(human.bones.map(([name], i) => [name, i]))
    const position: number[] = [], normal: number[] = [], uv: number[] = [], color: number[] = [], bone: number[] = [], weight: number[] = [], index: number[] = []
    const shoulder = mix(neck[1], chest[1], .35)
    const vertex = (p: Vec, n: Vec, s: number, t: number, tone: number) => {
      position.push(...p); normal.push(...n); uv.push(s, t); color.push(tone, tone, tone)
      const head = smooth(shoulder - .06, headJoint[1] - .01, p[1])
      bone.push(bones.head, bones.spine_03, 0, 0); weight.push(head, 1 - head, 0, 0)
    }
    const kind = style.style, tied = kind === 'ponytail' || kind === 'twintails' || kind === 'bun', combed = kind === 'long' || kind === 'bob' || kind === 'short'

    // A thin cap hides skin between locks.
    for (const { a, b, t } of this.cap) {
      const read = (from: Float32Array) => [0, 1, 2].map(k => mix(from[a * 3 + k], from[b * 3 + k], t)) as Vec
      const n = unit(read(bodyNormals)), p = add(read(body), n, kind === 'buzz' ? .0025 + style.length * .005 : .0018)
      vertex(p, n, .5, .02, kind === 'buzz' ? .9 : .7)
    }
    index.push(...this.capIndex)

    const tie = (x: number): Vec => kind === 'bun' ? [0, center[1] + .098 * size, center[2] - .062 * size]
      : kind === 'twintails' ? [Math.sign(x || 1) * .085 * size, center[1] + .045 * size, center[2] - .05 * size]
        : [0, center[1] + .055 * size, center[2] - .118 * size]
    const partX = style.part * .042 * size
    const count = kind === 'buzz' || combed ? 0 : Math.round((kind === 'afro' ? 2400 : 800) + style.density * 1100)
    const floor = kind === 'bob' ? mix(eye[1] - .045, neck[1] - .02, style.length) : mix(neck[1] - .04, chest[1] - .28, style.length)

    const lock = (path: Vec[], { seed, layer, clump, steps, gathered = false, goal = center, width: wider }: { seed: number, layer: number, clump: number, steps: number, gathered?: boolean, goal?: Vec, width: number }) => {
      const spine = Array.from({ length: Math.min(steps + 1, path.length) }, (_, i) => {
        const at = (i / Math.min(steps, path.length - 1)) ** 1.3 * (path.length - 1), k = Math.min(path.length - 2, Math.floor(at))
        return k < 0 ? path[0] : add(path[k], sub(path[k + 1], path[k]), at - k)
      })
      if (spine.length < 3) return

      const turns = kind === 'afro' ? 1.5 + style.curl * 2.5 : 1.2 + style.curl * 7, amount = style.wave * .016 + style.curl * .013 + (kind === 'afro' ? .008 : 0)
      const width = (kind === 'afro' ? .0065 + style.thickness * .004 : .007 + style.thickness * .02) * (.7 + seed * .6) * size * (gathered ? .85 : 1) * wider
      const tone = .84 + Math.sin(seed * 311) * .1 + layer * .08, first = position.length / 3
      spine.forEach((at, i) => {
        const s = i / (spine.length - 1), tangent = unit(sub(spine[Math.min(spine.length - 1, i + 1)], spine[Math.max(0, i - 1)]))
        const low = at[1] < center[1] - .1 ? center[1] - .1 : at[1]
        let out = unit(sub(at, [gathered && s > .4 ? goal[0] : center[0], low - .0, center[2] - (at[1] < center[1] - .1 ? .02 : 0)]))
        out = unit(add(out, tangent, -dot(out, tangent)))
        const across = cross(tangent, out), swing = clump + s * turns * Math.PI * 2, wide = amount * smooth(.2, .7, s)
        const q = add(add(at, across, Math.sin(swing) * wide), out, (Math.cos(swing) * .7 + .7) * wide)
        const taper = width * Math.sqrt(Math.max(.02, 1 - s ** 4)) * mix(.55, 1, smooth(0, .15, s))
        const shade = tone * mix(.86, 1.05, smooth(0, .5, s))
        const soft = unit(add(out, at[1] > center[1] ? unit(sub(at, center)) : out, kind === 'afro' ? 1.2 : .5))
        vertex(add(q, across, -taper), unit(add(soft, across, -.28)), 0, s, shade)
        vertex(add(q, out, taper * .14), soft, .5, s, shade)
        vertex(add(q, across, taper), unit(add(soft, across, .28)), 1, s, shade)
        if (i) for (const k of [0, 1]) {
          const base = first + (i - 1) * 3 + k
          index.push(base, base + 1, base + 3, base + 1, base + 4, base + 3)
        }
      })
    }
    if (combed) this.comb(style, { size, center, collide, partX, floor, lock })

    for (const root of this.roots.slice(0, count)) {
      const { a, b, c, u, v, angle, seed } = root, w = 1 - u - v
      let p = [0, 1, 2].map(k => body[a * 3 + k] * w + body[b * 3 + k] * u + body[c * 3 + k] * v) as Vec
      const n = unit([0, 1, 2].map(k => bodyNormals[a * 3 + k] * w + bodyNormals[b * 3 + k] * u + bodyNormals[c * 3 + k] * v) as Vec)
      const goal = tie(p[0])
      const layer = kind === 'afro' ? 0 : .002 + (root.layer * .3 + Math.min(1.2, Math.max(0, root.height)) * .6) * (.004 + style.volume * .024) * (tied ? .45 : 1)
      const reach = kind === 'afro' ? .025 + style.length * .11 : kind === 'slick' ? .1 + style.length * .1 : .3 + style.length * .5
      const steps = kind === 'afro' ? 12 : 24
      let direction: Vec, gathered = 0
      if (kind === 'afro') direction = n
      else if (tied) direction = unit(add(sub(goal, p), n, .03))
      else direction = unit([p[0] * 2, .25, -1])
      const fall = kind === 'slick' ? .035 : .11, path: Vec[] = [p]
      const stride = kind === 'afro' ? reach / 14 : .009 * size
      for (let walked = 0, i = 0; walked < reach && i < 160; walked += stride, i++) {
        if (kind === 'afro') direction = unit(add(direction, [Math.sin(seed * 60 + i * .5) * .3, Math.sin(seed * 90 + i * .8) * .3, Math.cos(seed * 70 + i * .5) * .3], .5))
        else if (tied && !gathered) {
          const away = sub(goal, p)
          walked = 0
          direction = unit(away)
          if (Math.hypot(...away) < stride * 1.3) {
            gathered = path.length
            p = add(goal, unit([Math.sin(seed * 40), Math.cos(seed * 53), Math.sin(seed * 71)]), .012)
            path.push(p)
            direction = unit([goal[0] * 5 + Math.sin(seed * 40) * .4, .5, kind === 'twintails' ? -.15 : -1 + Math.cos(seed * 40) * .3])
            continue
          }
        } else if (kind === 'bun') {
          const turn = (path.length - gathered) * .24
          if (turn > 5.5) break
          const ball = add(goal, [0, .034, -.014]), spin = turn + seed * 6.28, tilt = seed * 9
          const axis = unit([Math.sin(tilt), .7, Math.cos(tilt)]), across = unit(cross(axis, [0, 0, 1])), up = cross(axis, across)
          p = add(add(add(ball, across, Math.cos(spin) * .044), up, Math.sin(spin) * .044), axis, (seed - .5) * .03)
          path.push(p)
          continue
        } else {
          direction = add(direction, [0, -1, 0], fall)
          // Hair hugs the skull until it passes the jaw.
          const loose = collide.gap(p) - layer - .004
          if (loose > 0 && !gathered) direction = add(direction, unit(sub(p, center)), -Math.min(.3, loose * 9))
          direction = unit(direction)
        }
        p = add(p, direction, stride)
        if (kind !== 'afro') {
          const held = collide.push(p, gathered ? .006 : layer * smooth(0, .12, walked) + .002, true)
          if (held !== p) { p = held; direction = unit(add(unit(sub(p, path.at(-1)!)), [0, -1, 0], p[1] < center[1] - .075 ? .5 : 0)) }
        }
        path.push(p)
      }
      lock(path, { seed, layer: root.layer, clump: Math.round(angle * 9) * 1.7 + Math.round(root.height * 5) * 2.3 + seed * .4, steps, gathered: gathered > 0, goal, width: 1 })
    }
    const p = Float32Array.from(position), result = {
      position: p, normal: Float32Array.from(normal), index: Uint32Array.from(index), uv: Float32Array.from(uv), color: Float32Array.from(color),
      bone: Uint16Array.from(bone), weight: Float32Array.from(weight),
    }
    if (kind === 'buzz') result.normal = normals(p, result.index)
    return result
  }

  /**
   * Combs loose styles in coherent layers. Every lock follows its neighbors from the parting or the crown,
   * so the hair reads as one falling surface instead of crossed strips.
   */
  private comb(style: Hair, { size, center, collide, partX, floor, lock }: {
    size: number, center: Vec, collide: ReturnType<Stylist['collider']>, partX: number, floor: number,
    lock(path: Vec[], options: { seed: number, layer: number, clump: number, steps: number, width: number }): void
  }) {
    const next = random(11), short = style.style === 'short', pi = Math.PI
    const lift = .003 + style.volume * .026, step = .009 * size
    /** Follows the skull between two directions. Height grows away from the root. */
    const over = (from: Vec, to: Vec, height: number, rise = .35) => {
      const count = Math.max(4, Math.round(Math.acos(Math.max(-1, Math.min(1, dot(from, to)))) * .1 / .008))
      return Array.from({ length: count + 1 }, (_, i) => {
        const t = i / count, way = between(from, to, t)
        return add(center, way, collide.radius(way) + .003 + height * smooth(0, rise, t))
      })
    }
    const columns = Math.round((22 + style.density * 18) * (1.15 - style.thickness * .3)), layers = 3
    if (short) {
      // Rings from the nape up to the crown. Each one covers the roots of the ring below.
      const rings = [1.5, 1.12, .74, .36, .08]
      rings.forEach((polar, ring) => {
        const count = Math.round(columns * 2 * Math.max(.45, Math.sin(polar + .5)))
        for (let i = 0; i < count; i++) {
          const seed = next(), azimuth = ((i + seed * .7) / count * 2 - 1) * pi, away = Math.abs(azimuth) / pi
          const face = 1 - smooth(.2, .34, away), limit = mix(mix(1.5, 2.1, smooth(.45, .75, away)), .98 + style.fringe * .22, face) + (seed - .5) * .12
          if (polar > limit - .25) continue
          const sweep = azimuth - style.part * .55 * face * (ring > 2 ? 1 : .5), end = Math.min(limit, polar + .45 + style.length * .75 + (seed - .5) * .2)
          lock(over(aim(azimuth, polar), aim(sweep, end), lift * (.35 + ring * .16) + seed * .0015), { seed, layer: seed, clump: azimuth * 4 + ring, steps: 9, width: 1.5 })
        }
      })
      return
    }
    const start = .27 * pi
    for (const side of [-1, 1]) for (let layer = 0; layer < layers; layer++) for (let i = 0; i < columns; i++) {
      const seed = next(), t = (i + seed * .5) / columns, azimuth = side * mix(start + (layers - layer) * .02, pi * 1.01, t)
      const root = unit([partX / size / .1 * (1 - smooth(.5, 1, t)) + side * .015, 1, mix(.62, -.85, t)])
      const path = over(root, aim(azimuth, 1.62), lift * (.4 + layer * .3) + seed * .0012, .55), behind = t > .36
      let p = path.at(-1)!
      const end = floor + (seed - .5) * .035 + (layers - 1 - layer) * .014 - (behind ? 0 : -.012)
      // Below the ears it hangs free, leaning in slightly, and parts over the shoulders.
      while (p[1] > end && path.length < 200) {
        const lean = smooth(0, .08, center[1] - p[1]) * (1 - smooth(.08, .2, center[1] - p[1])) * .12
        p = [p[0] - p[0] * lean * .3, p[1] - step, p[2] - (p[2] - center[2]) * lean * .2]
        p = collide.push(p, layer * .004 + seed * .002 + .003, behind)
        path.push(p)
      }
      // Ease the bends where the hair meets the shoulders.
      for (let pass = 0; pass < 6; pass++) for (let k = path.length - 2; k > 12; k--) path[k] = [0, 1, 2].map(c => path[k][c] * .5 + (path[k - 1][c] + path[k + 1][c]) * .25) as Vec
      lock(path, { seed, layer: layer / 2, clump: azimuth * 5, steps: 26, width: 1.5 })
    }
    if (style.fringe < .05) return
    const brow = mix(1.2, 1.66, style.fringe), count = Math.round(columns * (.5 + style.fringe * .6))
    for (let layer = 0; layer < 2; layer++) for (let i = 0; i < count; i++) {
      const seed = next(), t = (i + seed * .6) / count * 2 - 1, azimuth = t * .29 * pi
      const end = brow + (seed - .5) * .09 + Math.abs(t) ** 3 * .25 - layer * .04
      const root = unit([partX / size / .1 + t * .22, 1, .42])
      lock(over(root, aim(azimuth - style.part * .12, end), lift * .8 + .002 + layer * .002 + seed * .001, .6), { seed, layer: .5 + layer / 2, clump: azimuth * 5, steps: 12, width: 1.25 })
    }
  }

  /** A radius map of the skull, with front and back depth maps of the neck and shoulders. */
  collider(body: Float32Array, center: Vec, neck: Vec) {
    const { human } = this, wide = 64, tall = 32, skull = new Float32Array(wide * tall), jaw = center[1] - .075
    const turn = (x: number, z: number) => (Math.atan2(x, z) / (2 * Math.PI) + 1) % 1 * wide
    const lean = (o: Vec, r: number) => Math.acos(Math.max(-1, Math.min(1, o[1] / r))) / Math.PI * tall
    const cells = 44, half = .22, rows = 44, bottom = neck[1] - .5, top = center[1] - .05
    const front = new Float32Array(cells * rows).fill(-1), back = new Float32Array(cells * rows).fill(1)
    for (let v = 0; v < human.vertices; v++) {
      const p: Vec = [body[v * 3], body[v * 3 + 1], body[v * 3 + 2]]
      if (p[1] < top && p[1] > bottom && Math.abs(p[0]) < half) {
        const cx = Math.round((p[0] / half + 1) / 2 * (cells - 1)), cy = Math.round((top - p[1]) / (top - bottom) * (rows - 1))
        for (let y = Math.max(0, cy - 1); y <= Math.min(rows - 1, cy + 1); y++) for (let x = Math.max(0, cx - 1); x <= Math.min(cells - 1, cx + 1); x++) {
          front[y * cells + x] = Math.max(front[y * cells + x], p[2]); back[y * cells + x] = Math.min(back[y * cells + x], p[2])
        }
      }
    }
    // Sample inside each triangle, because vertices alone miss many directions.
    for (let i = 0; i < this.head.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => [0, 1, 2].map(n => body[this.head[i + k] * 3 + n] - center[n]) as Vec)
      for (let u = 0; u <= 4; u++) for (let v = 0; v <= 4 - u; v++) {
        const o = [0, 1, 2].map(n => (a[n] * u + b[n] * v + c[n] * (4 - u - v)) / 4) as Vec, r = Math.hypot(...o)
        const at = Math.min(tall - 1, Math.floor(lean(o, r))) * wide + Math.floor(turn(o[0], o[2])) % wide
        skull[at] = Math.max(skull[at], r)
      }
    }
    // Fill the few cells that are left, then soften facets.
    for (let pass = 0; pass < 4; pass++) {
      const old = skull.slice()
      for (let y = 0; y < tall; y++) for (let x = 0; x < wide; x++) {
        let sum = 0, count = 0
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const v = old[Math.max(0, Math.min(tall - 1, y + dy)) * wide + (x + dx + wide) % wide]
          if (v) { sum += v; count++ }
        }
        if (count && (pass > 2 || !old[y * wide + x])) skull[y * wide + x] = sum / count
      }
    }
    const surface = (o: Vec, r: number) => {
      const y = Math.max(0, Math.min(tall - 1.001, lean(o, r) - .5)), x = turn(o[0], o[2]) - .5 + wide, y0 = Math.floor(y), x0 = Math.floor(x)
      const at = (row: number, column: number) => skull[row * wide + column % wide]
      return mix(mix(at(y0, x0), at(y0, x0 + 1), x - x0), mix(at(y0 + 1, x0), at(y0 + 1, x0 + 1), x - x0), y - y0)
    }
    return {
      radius: (way: Vec) => surface(way, 1),
      /** Distance above the skull, or 0 below it. */
      gap(p: Vec) {
        const o = sub(p, center), r = Math.hypot(...o)
        return p[1] > jaw ? Math.max(0, r - surface(o, r)) : 0
      },
      /** Returns the same point when it is already outside. */
      push(p: Vec, gap: number, behind: boolean): Vec {
        const o = sub(p, center), r = Math.hypot(...o)
        if (p[1] > jaw) {
          const limit = surface(o, r) + gap
          return r < limit ? add(center, o, limit / r) : p
        }
        if (p[1] < bottom || Math.abs(p[0]) > half) return p
        const at = Math.round((top - p[1]) / (top - bottom) * (rows - 1)) * cells + Math.round((p[0] / half + 1) / 2 * (cells - 1))
        const near = front[at] + .012 + gap, far = back[at] - .012 - gap
        if (front[at] < back[at] || p[2] > near || p[2] < far) return p
        // Hair parts over the shoulders and slides to the chest or the back.
        return [p[0], p[1], behind ? Math.max(far, p[2] - .011) : Math.min(near, p[2] + .011)]
      },
    }
  }
}
