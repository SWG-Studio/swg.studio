import type { Human } from './human'
import type { Body } from './recipe'
import { smooth, type Vec } from './garments'

/** A curve through points that never turns back between them, so a shape pushed through it cannot fold. */
function curve(points: [number, number][]) {
  const n = points.length, slope = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]))
  const tangent = points.map((_, i) => i === 0 ? slope[0] : i === n - 1 ? slope[n - 2] : slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2)
  for (let i = 0; i < n - 1; i++) {
    if (!slope[i]) { tangent[i] = tangent[i + 1] = 0; continue }
    const a = tangent[i] / slope[i], b = tangent[i + 1] / slope[i], size = Math.hypot(a, b)
    if (size > 3) { tangent[i] = 3 * a / size * slope[i]; tangent[i + 1] = 3 * b / size * slope[i] }
  }
  const at = (x: number) => {
    if (x <= points[0][0]) return points[0][1] + (x - points[0][0]) * tangent[0]
    if (x >= points[n - 1][0]) return points[n - 1][1] + (x - points[n - 1][0]) * tangent[n - 1]
    let i = 0
    while (x > points[i + 1][0]) i++
    const [x0, y0] = points[i], [x1, y1] = points[i + 1], w = x1 - x0, t = (x - x0) / w
    return y0 * (2 * t ** 3 - 3 * t * t + 1) + tangent[i] * w * (t ** 3 - 2 * t * t + t) + y1 * (3 * t * t - 2 * t ** 3) + tangent[i + 1] * w * (t ** 3 - t * t)
  }
  /** The input that gives a value. Only for curves that keep rising. */
  const back = (y: number) => {
    let low = points[0][0] - 20, high = points[n - 1][0] + 20
    for (let i = 0; i < 40; i++) { const middle = (low + high) / 2; if (at(middle) < y) low = middle; else high = middle }
    return (low + high) / 2
  }
  return Object.assign(at, { back })
}
/** 1 between b and c, fading to 0 at a and d. */
const band = (v: number, a: number, b: number, c: number, d: number) => smooth(a, b, v) * (1 - smooth(c, d, v))

// All numbers below are centimeters on the base head, measured from the point between the eyes:
// x to the character's left, y up, z forward. `fit` scales them to the head at hand.

/** Where heights around an eye go. The lids open to about three times their height, mostly downward. */
const tall = curve([[-6, -6], [-4.2, -4.2], [-2.2, -2.95], [-.5, -1.9], [0, -.34], [.55, 1.3], [1.7, 2.3], [3.6, 3.75], [5, 5]])
/** Where widths around an eye go, from the eye's own center. Negative is toward the nose. */
const wide = curve([[-3.4, -3.4], [-2.8, -2.8], [-1.45, -1.72], [0, .03], [1.35, 1.78], [3.2, 3.3], [4.4, 4.4]])
/** Heights of the whole head. The face below the eyes is shorter and the neck longer. */
const lift = curve([[-21, -21], [-17.5, -17.5], [-11, -8.6], [-2.3, -2.3], [1, 1]])
/** Width of the head at each height, after `lift`: full cheeks, a small chin and a slim neck. */
const taper = curve([[-19, 1], [-17.5, 1], [-13.5, .82], [-10.5, .74], [-8.6, .88], [-8, .86], [-7.03, .8], [-6.31, .82], [-5.59, .88],
  [-4.14, 1], [-2.3, 1.15], [0, 1.22], [6, 1.2], [11.2, 1.15], [13, 1.15]])
/** How far the front of the face moves forward at each height: a fuller forehead, and a mouth and chin that sit back. */
const profile = curve([[-12.5, -.9], [-10.5, -.85], [-8.5, -.8], [-6.5, -.7], [-5, -.4], [-3.7, 0], [0, 0], [2.5, .15], [5, .45], [8, .7], [10, .5], [11.2, 0], [12, 0]])
/** How much of the face's relief is kept at each height: little around the mouth, more around the eyes, all of the forehead. */
const relief = curve([[-12, .3], [-9.5, .3], [-8.3, .12], [-5.2, .12], [-4.4, .18], [-3.7, .42], [-1.5, .45], [-.5, .7], [2, .7], [3.5, 1], [9, 1]])
const style = {
  /** How much of the eye's bulge and of the hollow around it is kept. */
  depth: .5,
  /** The eyes face a little outward, as the face curves away. Slope of that plane. */
  tilt: .176,
  /** How much narrower the nose and the mouth are. */
  nose: .25, mouth: .42,
  /** Size of the head against the body. */
  head: 1.24,
  /** How much the face is shaded like a ball instead of by its own slopes. */
  round: .7,
  /** How much of that shading's turn to the sides and downward is kept. Less leaves the cheeks lit when the light comes from one side. */
  flat: .5,
  /** Iris: half sizes in a fully opened eye, before the head widens. */
  iris: { width: .98, height: 1.52 },
}
/** How far an anime figure's build differs from a lifelike one with the same sliders. */
const build = { shoulders: -.3, neckWidth: -.2, waist: -.35, hips: -.1, arms: -.35, hands: -.25, legLength: .4, thighs: -.3, calves: -.3, feet: -.3, torsoLength: -.2 }
/**
 * Anime figures are slim, with long legs and small hands and feet. Every slider then works from that as its middle.
 * Broad builds keep more of their shoulders and arms.
 */
export function slender(body: Body, shape: Record<string, number>): [Body, Record<string, number>] {
  const next = { ...shape }, share = 1 - body.gender * .4
  for (const [key, by] of Object.entries(build)) next[key] = Math.max(-1, Math.min(1, (shape[key] ?? 0) + by * share))
  return [{ ...body, muscle: body.muscle * .7, weight: body.weight + (.3 - body.weight) * .35 }, next]
}

/** The face seen from the front as a grid of depths. Cells are this many centimeters. */
const cell = .4, columns = 41, rows = 69

export type Fit = ReturnType<Anime['fit']>
/** A point on the skin between two vertices, with its place in the skin picture. */
export type Spot = { a: number, b: number, t: number, uv: [number, number] }

/** Turns the lifelike base head into an anime one: a larger head, big flat eyes, a small nose and mouth, a small chin. */
export class Anime {
  /** Skin of the head and neck. */
  private skin: number[]
  /** For each of them, the ones it shares an edge with, by their place in `skin`. */
  private links: Uint32Array[]
  /** The eyeballs of the base mesh. */
  private balls: number[]
  /** The edge of each eye opening, from the inner corner to the outer one. Left eye first. */
  readonly rims: { upper: Spot[], lower: Spot[] }[]
  /** Where the lips meet, as a loop around the mouth. */
  readonly lips: Spot[]
  /** The tip of the nose in the skin picture. */
  readonly nose: [number, number]
  /** The inside of the mouth: skin behind the lips, and how far each vertex lies from them in centimeters. */
  private pouch: { v: number, depth: number }[]
  /** Where the face painter draws lash lines, the mouth and the nose. */
  get marks() {
    const places = (spots: Spot[]) => spots.map(spot => spot.uv)
    return { rims: this.rims.map(({ upper, lower }) => ({ upper: places(upper), lower: places(lower) })), lips: places(this.lips), nose: this.nose }
  }

  constructor(private human: Human) {
    const { rest, vertex, uv } = human, triangles = human.triangles('body'), total = uv.length / 2
    const floor = human.point(rest, 'head')[1] - .13
    this.skin = [...new Set(Array.from(triangles, corner => vertex[corner]))].filter(v => rest[v * 3 + 1] > floor)
    this.balls = [...new Set(Array.from(human.triangles('eyes'), corner => vertex[corner]))]
    const own = new Map(this.skin.map((v, i) => [v, i])), links = this.skin.map(() => new Set<number>())
    for (let i = 0; i < triangles.length; i += 3) for (let k = 0; k < 3; k++) {
      const a = own.get(vertex[triangles[i + k]]), b = own.get(vertex[triangles[i + (k + 1) % 3]])
      if (a !== undefined && b !== undefined) { links[a].add(b); links[b].add(a) }
    }
    this.links = links.map(set => Uint32Array.from(set))
    const at = (corner: number, k: number) => rest[vertex[corner] * 3 + k]
    const spot = (from: number, to: number, t: number): Spot => ({ a: vertex[from], b: vertex[to], t,
      uv: [uv[from] + (uv[to] - uv[from]) * t, uv[total + from] + (uv[total + to] - uv[total + from]) * t] })
    /** Which way a triangle faces: above 0 is toward the front. */
    const facing = (i: number) => (at(triangles[i + 1], 0) - at(triangles[i], 0)) * (at(triangles[i + 2], 1) - at(triangles[i], 1))
      - (at(triangles[i + 1], 1) - at(triangles[i], 1)) * (at(triangles[i + 2], 0) - at(triangles[i], 0))

    // Eye openings: from the middle of the eye, the first skin a ray meets is the edge of a lid.
    this.rims = [1, -1].map(side => {
      const eye = human.point(rest, side > 0 ? 'eye_l' : 'eye_r'), near: number[] = []
      for (let i = 0; i < triangles.length; i += 3) {
        const corners = [0, 1, 2].map(k => triangles[i + k])
        if (corners.every(c => Math.abs(at(c, 0) - eye[0]) < .028 && Math.abs(at(c, 1) - eye[1]) < .018) && facing(i) > 0
          && corners.reduce((sum, c) => sum + at(c, 2), 0) / 3 > eye[2] + .003) near.push(i)
      }
      const count = 120, hits: Spot[] = []
      for (let n = 0; n < count; n++) {
        // Angle 0 points to the outer corner on both sides, and angles rise over the upper lid.
        const angle = n / count * Math.PI * 2, dx = Math.cos(angle) * side, dy = Math.sin(angle)
        let first = Infinity, hit: Spot | undefined
        for (const i of near) for (let k = 0; k < 3; k++) {
          const from = triangles[i + k], to = triangles[i + (k + 1) % 3]
          const px = at(from, 0) - eye[0], py = at(from, 1) - eye[1], qx = at(to, 0) - at(from, 0), qy = at(to, 1) - at(from, 1)
          const cross = dx * qy - dy * qx
          if (Math.abs(cross) < 1e-12) continue
          const along = (px * qy - py * qx) / cross, t = (px * dy - py * dx) / cross
          if (along > 1e-5 && along < first && t >= 0 && t <= 1) { first = along; hit = spot(from, to, t) }
        }
        hits.push(hit!)
      }
      return { upper: hits.slice(0, count / 2 + 1).reverse(), lower: [...hits.slice(count / 2), hits[0]] }
    })

    // Lips: the fold where skin that faces forward turns into the mouth.
    const edges = new Map<number, number[]>(), mouth = human.point(rest, 'eye_l')[1] - .0655
    for (let i = 0; i < triangles.length; i += 3) for (let k = 0; k < 3; k++) {
      const from = triangles[i + k], to = triangles[i + (k + 1) % 3]
      if (![from, to].every(c => Math.abs(at(c, 0)) < .032 && Math.abs(at(c, 1) - mouth) < .017 && at(c, 2) > human.point(rest, 'eye_l')[2] + .01)) continue
      const key = Math.min(vertex[from], vertex[to]) * 65536 + Math.max(vertex[from], vertex[to])
      if (!edges.has(key)) edges.set(key, [])
      // A side that faces forward remembers its own corners, because those carry the lip's place in the skin picture.
      edges.get(key)!.push(facing(i) > 0 ? from : -1, facing(i) > 0 ? to : -1)
    }
    const next = new Map<number, Spot[]>()
    for (const sides of edges.values()) {
      if (sides.length !== 4 || (sides[0] < 0) === (sides[2] < 0)) continue
      const [from, to] = sides[0] < 0 ? sides.slice(2) : sides
      for (const [here, there] of [[from, to], [to, from]]) {
        if (!next.has(vertex[here])) next.set(vertex[here], [])
        next.get(vertex[here])!.push(spot(there, there, 0))
      }
    }
    // The inside of the mouth has its own patch of the skin picture. Lips have corners in it and outside it.
    const [left, bottom, width, height] = human.layout.mouth, sides = new Map<number, number>()
    for (const corner of triangles) {
      const within = uv[corner] > left - .004 && uv[corner] < left + width + .004 && uv[total + corner] > bottom - .004 && uv[total + corner] < bottom + height + .004
      sides.set(vertex[corner], (sides.get(vertex[corner]) ?? 0) | (within ? 1 : 2))
    }
    const seam = [...sides].filter(([, side]) => side === 3).map(([v]) => v)
    this.pouch = [...sides].filter(([, side]) => side === 1).map(([v]) => ({ v,
      depth: Math.min(...seam.map(s => Math.hypot(rest[v * 3] - rest[s * 3], rest[v * 3 + 1] - rest[s * 3 + 1], rest[v * 3 + 2] - rest[s * 3 + 2]))) * 100 }))
    // The nose tip is the skin farthest forward on the midline.
    let tip = this.skin[0]
    for (const v of this.skin) if (Math.abs(rest[v * 3]) < 1e-4 && rest[v * 3 + 2] > rest[tip * 3 + 2]) tip = v
    const corner = vertex.indexOf(tip)
    this.nose = [uv[corner], uv[total + corner]]
    this.lips = []
    const start = [...next.keys()][0], seen = new Set<number>()
    for (let v: number | undefined = start; v !== undefined && !seen.has(v);) {
      seen.add(v)
      const onward: Spot | undefined = next.get(v)!.find(s => !seen.has(s.a)) ?? (seen.size > 2 ? next.get(v)!.find(s => s.a === start) : undefined)
      if (!onward) break
      this.lips.push(onward)
      v = onward.a
    }
  }

  /** The reshaping for one body. It is measured from that body's own eyes and crown, so every slider still works. */
  fit(body: Float32Array) {
    const { human } = this, l = human.point(body, 'eye_l'), r = human.point(body, 'eye_r'), crown = human.point(body, 'head_top')
    const ex = (l[0] - r[0]) / 2, ey = (l[1] + r[1]) / 2, ez = (l[2] + r[2]) / 2
    // One centimeter of the base head, in this body's meters.
    const unit = (crown[1] - ey) / 11.2, apart = ex / unit
    // The eyeball of the base mesh. The lids rest on it.
    const eyes = this.balls.filter(v => human.rest[v * 3] > 0)
    const sizes = eyes.map(v => Math.hypot(body[v * 3] - l[0], body[v * 3 + 1] - l[1], body[v * 3 + 2] - l[2])).sort((a, b) => a - b)
    const ball = sizes[sizes.length >> 1] / unit

    /** Opens the eyes. Takes meters and gives centimeters from the point between the eyes. */
    const open = (x: number, y: number, z: number): Vec => {
      const side = x < 0 ? -1 : 1
      let a = side * x / unit - apart, b = (y - ey) / unit, c = (z - ez) / unit
      const front = smooth(-5.5, -2.5, c)
      if (front > 0 && b > -6 && b < 6) {
        const across = band(a, -2.9, -1.5, 1.6, 3.4), along = band(b, -3, -1, 1, 3)
        const a1 = a + along * front * smooth(0, .4, a + apart) * (wide(a) - a)
        b += across * front * (tall(b) - b)
        a = a1
        // Press the eye and the hollow it sits in toward a plane, so the eye lies flat in the face.
        const flat = band(a, -3, -1.9, 2.2, 3.3) * band(b, -3.8, -2.3, 1.7, 3.2) * front
        const plane = ball - style.tilt * a
        c = plane + (c - plane) * (1 - (1 - style.depth) * flat)
      }
      return [side * (a + apart), b, c]
    }

    // A lifelike face has a muzzle, a nose and deep eye sockets. Measure how far each spot stands out from
    // a smoothed copy of the face, so that relief can be turned down.
    const depth = new Float32Array(columns * rows).fill(NaN), half = columns >> 1, middle = rows >> 1
    // The eyeballs count as part of the face's surface. Without them each eye opening would be a pit.
    for (const v of [...this.skin, ...this.balls]) {
      const [X, Y, Z] = open(body[v * 3], body[v * 3 + 1], body[v * 3 + 2])
      if (Z < -3.5) continue
      const i = Math.round(X / cell) + half, j = Math.round(Y / cell) + middle
      for (let q = Math.max(0, j - 1); q <= Math.min(rows - 1, j + 1); q++) for (let p = Math.max(0, i - 1); p <= Math.min(columns - 1, i + 1); p++)
        if (!(depth[q * columns + p] >= Z)) depth[q * columns + p] = Z
    }
    const blur = (from: Float32Array, reach: number) => {
      const size = Math.ceil(reach * 2.5), weights = Array.from({ length: size * 2 + 1 }, (_, i) => Math.exp(-.5 * ((i - size) / reach) ** 2))
      let grid = from
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const next = new Float32Array(grid.length).fill(NaN)
        for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
          let sum = 0, total = 0
          for (let k = -size; k <= size; k++) {
            const p = i + dx * k, q = j + dy * k
            if (p < 0 || q < 0 || p >= columns || q >= rows) continue
            const value = grid[q * columns + p]
            if (value === value) { sum += value * weights[k + size]; total += weights[k + size] }
          }
          if (total > .2) next[j * columns + i] = sum / total
        }
        grid = next
      }
      return grid
    }
    const fine = blur(depth, .9), soft = blur(depth, 4.2)
    const bump = fine.map((value, i) => value === value && soft[i] === soft[i] ? value - soft[i] : 0)
    const sample = (grid: Float32Array, X: number, Y: number) => {
      const x = Math.min(columns - 1.001, Math.max(0, X / cell + half)), y = Math.min(rows - 1.001, Math.max(0, Y / cell + middle))
      const i = Math.floor(x), j = Math.floor(y), s = x - i, t = y - j, at = j * columns + i
      return (grid[at] * (1 - s) + grid[at + 1] * s) * (1 - t) + (grid[at + columns] * (1 - s) + grid[at + columns + 1] * s) * t
    }

    /** Moves a point of the lifelike head to its place on the anime head. Positions are meters. */
    const move = (x: number, y: number, z: number): Vec => {
      if (y < ey - 19 * unit) return [x, y, z]
      let [X, Y, Z] = open(x, y, z)
      const far = Math.abs(X), face = (1 - smooth(4.8, 6.4, far)) * band(Y, -12, -10.5, 5, 8) * smooth(-4.5, -1.5, Z)
      if (face > 0) {
        // How far the face stands out from its smoothed self here, and how far this point lies from the face's surface.
        // Lips and nostrils are flattened with it. What lies deeper, such as the inside of the mouth, keeps its depth.
        const out = sample(bump, X, Y), own = Z - sample(fine, X, Y)
        Z += face * (relief(Y) - 1) * (out + (own === own ? own * (1 - smooth(.25, .6, Math.abs(own))) : 0))
        X *= 1 - style.nose * band(Y, -5.4, -4.6, -1, 1.4) * (1 - smooth(1.1, 2.5, far)) * smooth(.15, .7, out) * face
      }
      Z += profile(Y) * (1 - smooth(3, 6.5, far)) * smooth(-4, -1, Z)
      X *= 1 - style.mouth * band(Y, -9.2, -7.9, -5.2, -4.5) * (1 - smooth(2.7, 4.4, far)) * smooth(-8.5, -6, Z)
      // Shoulders stay where they are. Only the head and neck change from here on.
      const column = 1 - smooth(6.5, 10, far) * (1 - smooth(-12, -8, Y))
      Y += (lift(Y) - Y) * column
      const width = 1 + (taper(Y) - 1) * column
      X *= width
      // The neck stays round as it gets slimmer.
      Z = -11.3 + (Z + 11.3) * (1 + (width - 1) * (1 - smooth(-10.5, -8.6, Y)))
      const grow = 1 + smooth(-15.5, -9.5, Y) * (style.head - 1) * column
      return [X * grow * unit, ey + (-12.5 + (Y + 12.5) * grow) * unit, ez + (-10.5 + (Z + 10.5) * grow) * unit]
    }

    /**
     * Tucks the inside of the mouth in behind the lips of an anime head. On the lifelike head it reaches far behind
     * the cheeks. Left that wide, it would come out through the small chin when the jaw drops.
     */
    const tuck = (moved: Float32Array) => {
      const size = unit * style.head
      const middle = this.lips.reduce((sum, { a, b, t }) => sum + moved[a * 3 + 1] + (moved[b * 3 + 1] - moved[a * 3 + 1]) * t, 0) / this.lips.length
      for (const { v, depth } of this.pouch) {
        const share = smooth(.15, 1, depth), at = v * 3
        moved[at] *= 1 - .5 * share
        moved[at + 1] = middle + (moved[at + 1] - middle) * (1 - .35 * share)
        moved[at + 2] -= .35 * share * size
      }
    }
    const scales = new Map<number, Vec>()
    /**
     * Where a face shape's movement of one vertex goes on the anime head. `from` is the lifelike head.
     * Around the eyes the moved point is reshaped again, so lids still meet when they close. From the nose down a movement
     * is only scaled, by how much the head grew or shrank around that vertex. Shapes then add up the way they do on the
     * lifelike head, and an open mouth stays as narrow as a closed one, inside the small chin.
     */
    const carry = (v: number, from: Float32Array, d: Vec): Vec => {
      const x = from[v * 3], y = from[v * 3 + 1], z = from[v * 3 + 2], lower = 1 - smooth(-4.6, -3.2, (y - ey) / unit)
      const result: Vec = [0, 0, 0]
      if (lower < 1) {
        const a = move(x, y, z), b = move(x + d[0], y + d[1], z + d[2])
        for (let k = 0; k < 3; k++) result[k] = (b[k] - a[k]) * (1 - lower)
      }
      if (lower > 0) {
        let scale = scales.get(v)
        if (!scale) {
          // Sideways it is how much narrower the head is here, which changes gently from one vertex to the next.
          // Depth is measured behind the face, where nothing is flattened: lips and the mouth behind them move alike.
          const e = unit * .05, deep = ez - 6 * unit, out = Math.max(Math.abs(x), e)
          scales.set(v, scale = [move(out, y, z)[0] / out, (move(x, y + e, z)[1] - move(x, y - e, z)[1]) / (2 * e),
            (move(x, y, deep + e)[2] - move(x, y, deep - e)[2]) / (2 * e)])
        }
        for (let k = 0; k < 3; k++) result[k] += d[k] * scale[k] * lower
      }
      return result
    }
    // Lids that blink and squint at once pass through where the eyeball's front is. Set back a little, the eye stays behind them.
    const back = .1 * unit * style.head
    /** A point of the eyeball's front, given by where it lies in the opened eye. `raise` lifts it off the ball. */
    const onEye = (side: number, a: number, b: number, raise = 0): Vec => {
      const x = wide.back(a), y = tall.back(b)
      const [X, Y, Z] = move(side * (x + apart) * unit, ey + y * unit, ez + Math.sqrt(Math.max(.3, ball * ball - x * x - y * y)) * unit)
      return [X, Y, Z + raise * unit * style.head - back]
    }
    /** A point of the eyeball of the base mesh, by its angles from straight ahead. */
    const onBall = (side: number, away: number, around: number): Vec => {
      const flat = Math.sin(away) * ball
      const [X, Y, Z] = move(side * (flat * Math.cos(around) + apart) * unit, ey + flat * Math.sin(around) * unit, ez + Math.cos(away) * ball * unit)
      return [X, Y, Z - back]
    }
    /**
     * The lash lines of both eyes as ribbons on the lid edges: a thick upper one that ends in a wing, and a thin lower one.
     * Every point names the spot of skin it rides on, so it follows the lids when they blink.
     */
    const lashes = (moved: Float32Array) => {
      const position: number[] = [], index: number[] = [], rides: Spot[] = [], size = unit * style.head
      const place = ({ a, b, t }: Spot): Vec => [0, 1, 2].map(k => moved[a * 3 + k] + (moved[b * 3 + k] - moved[a * 3 + k]) * t) as Vec
      this.rims.forEach(({ upper, lower }, eye) => {
        const side = eye ? -1 : 1
        const put = (p: Vec, on: Spot) => { position.push(...p); rides.push(on); return rides.length - 1 }
        // Mirroring the right eye turns its triangles around.
        const face = (a: number, b: number, c: number) => index.push(a, side > 0 ? b : c, side > 0 ? c : b)
        const ribbon = (spots: Spot[], up: number, thick: (s: number) => number, lean: number) => {
          const line = spots.map(place), rows: [number, number][] = []
          line.forEach((p, i) => {
            const before = line[Math.max(0, i - 1)], after = line[Math.min(line.length - 1, i + 1)]
            const length = Math.hypot(after[0] - before[0], after[1] - before[1]) || 1
            // Across the line, pointing away from the eye.
            const nx = -(after[1] - before[1]) / length * side * up, ny = (after[0] - before[0]) / length * side * up
            const w = thick(i / (line.length - 1)) * size
            rows.push([put([p[0] - nx * .03 * size, p[1] - ny * .03 * size, p[2] + .025 * size], spots[i]),
              put([p[0] + nx * w, p[1] + ny * w, p[2] + .025 * size + w * lean], spots[i])])
            if (i) { const [a, b] = rows[i - 1], [c, d] = rows[i]; if (up > 0) { face(a, c, b); face(b, c, d) } else { face(a, b, c); face(b, d, c) } }
          })
          return { line, rows }
        }
        const top = ribbon(upper, 1, s => .05 + .3 * smooth(0, .8, s) - .08 * smooth(.9, 1, s), .35)
        // The wing carries on past the outer corner, up and away.
        const corner = top.line.at(-1)!, last = upper.at(-1)!, [low, high] = top.rows.at(-1)!
        // Its tip follows the lid a little way in from the corner, so it comes down when the eye closes.
        const tip = put([corner[0] + side * .62 * size, corner[1] + .3 * size, corner[2] - .2 * size], upper[Math.round((upper.length - 1) * .78)])
        const under = put([corner[0] + side * .2 * size, corner[1] - .07 * size, corner[2] - .02 * size], last)
        face(low, under, high); face(under, tip, high)
        ribbon(lower.slice(Math.round(lower.length * .3)), -1, s => .035 + .06 * s, .1)
      })
      return { position: Float32Array.from(position), index: Uint32Array.from(index), rides }
    }
    // Only the front of the head. Ears, scalp and neck keep the directions they point in.
    const fronts = Float32Array.from(this.skin, v => (1 - smooth(6, 7.5, Math.abs(body[v * 3]) / unit))
      * band((body[v * 3 + 1] - ey) / unit, -11.8, -10.5, 8, 10.5) * smooth(-8, -5, (body[v * 3 + 2] - ez) / unit))
    /**
     * Toon shading turns every small slope into a hard-edged patch. Evening out the directions the face points in
     * leaves one clean shadow that follows the head, with the nose and lips drawn by lines instead.
     */
    const normals = (moved: Float32Array, normal: Float32Array) => {
      const { skin, links } = this, count = skin.length, eye = human.point(moved, 'eye_l'), size = unit * style.head
      // The middle of the head. Directions away from it describe a ball.
      const center = [0, eye[1] - 1.5 * size, eye[2] - 7.5 * size]
      let now = new Float32Array(count * 3), next = new Float32Array(count * 3)
      skin.forEach((v, i) => { for (let k = 0; k < 3; k++) now[i * 3 + k] = normal[v * 3 + k] })
      for (let pass = 0; pass < 48; pass++) {
        for (let i = 0; i < count; i++) {
          let x = now[i * 3], y = now[i * 3 + 1], z = now[i * 3 + 2]
          for (const j of links[i]) { x += now[j * 3]; y += now[j * 3 + 1]; z += now[j * 3 + 2] }
          const size = Math.hypot(x, y, z) || 1
          next[i * 3] = x / size; next[i * 3 + 1] = y / size; next[i * 3 + 2] = z / size
        }
        [now, next] = [next, now]
      }
      const result = normal.slice()
      skin.forEach((v, i) => {
        const share = fronts[i]
        if (!share) return
        const away = [0, 1, 2].map(k => moved[v * 3 + k] - center[k]), reach = Math.hypot(...away) || 1
        let length = 0
        for (let k = 0; k < 3; k++) {
          // Turned toward the front as well, so light from one side or from above leaves the cheeks lit.
          const ball = now[i * 3 + k] * (1 - style.round) + away[k] / reach * style.round
          const even = k === 0 || k === 1 && ball < 0 ? ball * style.flat : ball
          const value = normal[v * 3 + k] + (even - normal[v * 3 + k]) * share
          result[v * 3 + k] = value; length += value * value
        }
        length = Math.sqrt(length) || 1
        for (let k = 0; k < 3; k++) result[v * 3 + k] /= length
      })
      return result
    }
    /**
     * Ink outlines for the skin, as two numbers per vertex of the body: how strong the line is, and whether it shows only
     * where the surface is seen edge-on. An outline appears wherever skin turns away from the viewer, which on a face is
     * also beside the nose, around the lips and in every fold of a smile. Those lines are painted instead. Only the ridge
     * down the middle keeps a line, and only for a viewer at the side, so a profile still has one.
     */
    // Measured here, on the head as it came in. Callers move that head afterwards.
    const inner = Float32Array.from(this.skin, v => {
      const X = Math.abs(body[v * 3]) / unit, Y = (body[v * 3 + 1] - ey) / unit, Z = (body[v * 3 + 2] - ez) / unit
      // The bridge of the nose between the eyes, widening below them to take in the folds beside the mouth.
      const reach = 1.9 + 1.5 * (1 - smooth(-3.4, -2.2, Y))
      return (1 - smooth(reach, reach + 1.2, X)) * band(Y, -9, -8.2, .8, 2) * smooth(-3, -1.5, Z)
    })
    // How far a vertex is from the ridge down the middle. The ridge is narrow between the eyes, where the hollows beside it would draw lines.
    const aside = Float32Array.from(this.skin, v => {
      const wide = 1 - smooth(-4.2, -3.2, (body[v * 3 + 1] - ey) / unit)
      return smooth(.9 + .2 * wide, 1.4 + .8 * wide, Math.abs(body[v * 3]) / unit)
    })
    const lines = (normal: Float32Array) => {
      const weights = new Float32Array(body.length / 3 * 2)
      for (let v = 0; v < weights.length; v += 2) weights[v] = 1
      this.skin.forEach((v, i) => {
        weights[v * 2] = 1 - inner[i] * Math.max(smooth(.34, .64, Math.abs(normal[v * 3])), aside[i])
        weights[v * 2 + 1] = inner[i]
      })
      return weights
    }
    // The iris follows the opening between the lids: it sits on the lower lid, and a narrower eye has a smaller one.
    const edge = ({ a, b, t }: Spot) => open(...[0, 1, 2].map(k => body[a * 3 + k] + (body[b * 3 + k] - body[a * 3 + k]) * t) as Vec)
    const [upper, lower] = [this.rims[0].upper, this.rims[0].lower].map(spots => spots.map(edge))
    const low = lower[lower.length >> 1][1], high = Math.max(...upper.map(p => p[1])), across = [...upper, ...lower].map(p => p[0] - apart)
    const scale = Math.max(.6, Math.min(1.15, ((high - low) / 3.1) ** .55))
    const iris = { x: (Math.min(...across) + Math.max(...across)) / 2 - .11, y: low + (.23 + style.iris.height) * scale, width: style.iris.width * scale, height: style.iris.height * scale }
    return { move, tuck, carry, onEye, onBall, lashes, normals, lines, unit, iris }
  }
}
