/** A model as one list of triangles. */
export type Surface = { positions: Float32Array, triangles: Uint32Array }
export type Cube = { center: number[], scale: number }
/** Points on the surface, six numbers each: position, then the direction the surface faces. */
export type Points = Float32Array

/** Repeatable random numbers, so the same model gives the same rig. */
export function random(seed: number) {
  return () => {
    seed = seed + 0x6d2b79f5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

/** The cube that holds every used vertex and any given joints. */
export function fitCube({ positions, triangles }: Surface, joints: number[][] = []): Cube {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
  const include = (x: number, axis: number) => { if (x < low[axis]) low[axis] = x; if (x > high[axis]) high[axis] = x }
  for (const v of triangles) for (let k = 0; k < 3; k++) include(positions[v * 3 + k], k)
  for (const joint of joints) joint.forEach(include)
  const scale = Math.max(...high.map((h, k) => h - low[k])) / 2
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error('This model has no surface to rig.')
  return { center: low.map((l, k) => (l + high[k]) / 2), scale }
}

/** Spreads points evenly over the surface. */
export function scatter({ positions, triangles }: Surface, { center, scale }: Cube, count: number, seed = 1): Points {
  const faces = triangles.length / 3, sums = new Float64Array(faces), normals = new Float32Array(faces * 3)
  const at = (v: number, k: number) => (positions[v * 3 + k] - center[k]) / scale
  let total = 0
  for (let f = 0; f < faces; f++) {
    const [a, b, c] = triangles.subarray(f * 3, f * 3 + 3)
    const ux = at(b, 0) - at(a, 0), uy = at(b, 1) - at(a, 1), uz = at(b, 2) - at(a, 2)
    const vx = at(c, 0) - at(a, 0), vy = at(c, 1) - at(a, 1), vz = at(c, 2) - at(a, 2)
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, length = Math.hypot(nx, ny, nz)
    if (length > 0) normals.set([nx / length, ny / length, nz / length], f * 3)
    sums[f] = total += length || 0
  }
  if (!total) throw new Error('This model has no surface to rig.')
  const next = random(seed), points = new Float32Array(count * 6)
  for (let i = 0; i < count; i++) {
    const target = next() * total
    let low = 0, high = faces - 1
    while (low < high) { const mid = low + high >> 1; if (sums[mid] <= target) low = mid + 1; else high = mid }
    let u = next(), v = next()
    if (u + v > 1) { u = 1 - u; v = 1 - v }
    const [a, b, c] = triangles.subarray(low * 3, low * 3 + 3)
    for (let k = 0; k < 3; k++) {
      points[i * 6 + k] = at(a, k) * (1 - u - v) + at(b, k) * u + at(c, k) * v
      points[i * 6 + 3 + k] = normals[low * 3 + k]
    }
  }
  return points
}

/** Picks points that are as far from each other as possible, from the first `pool` points. */
export function farthest(points: Points, count: number, pool = count * 4): Points {
  pool = Math.min(pool, points.length / 6)
  const distance = new Float64Array(pool).fill(Infinity), picked = new Float32Array(count * 6)
  for (let i = 0, last = 0; i < count; i++) {
    picked.set(points.subarray(last * 6, last * 6 + 6), i * 6)
    const x = points[last * 6], y = points[last * 6 + 1], z = points[last * 6 + 2]
    let best = -1
    for (let p = 0; p < pool; p++) {
      const d = (points[p * 6] - x) ** 2 + (points[p * 6 + 1] - y) ** 2 + (points[p * 6 + 2] - z) ** 2
      if (d < distance[p]) distance[p] = d
      if (distance[p] > best) { best = distance[p]; last = p }
    }
  }
  return picked
}

/** Finds nearby points quickly. */
export class Near {
  private cells = new Map<number, number[]>()
  constructor(private points: Float32Array, private stride: number, private size: number) {
    for (let i = 0; i * stride < points.length; i++) {
      const key = this.key(...this.cell(points[i * stride], points[i * stride + 1], points[i * stride + 2]))
      const cell = this.cells.get(key)
      if (cell) cell.push(i)
      else this.cells.set(key, [i])
    }
  }
  private cell(x: number, y: number, z: number): [number, number, number] { return [Math.floor(x / this.size), Math.floor(y / this.size), Math.floor(z / this.size)] }
  private key(x: number, y: number, z: number) { return (x + 2048) * 16777216 + (y + 2048) * 4096 + z + 2048 }
  /** The closest points, nearest first. `rate` scales each distance or rejects a point with Infinity. */
  find(x: number, y: number, z: number, count: number, rate: (i: number) => number = () => 1) {
    const [cx, cy, cz] = this.cell(x, y, z), found: { i: number, d: number }[] = []
    // A closer point can only hide in the next ring, so one more ring settles it.
    for (let ring = 0, last = Infinity; ring <= last && ring * this.size < 4; ring++) {
      for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
        const edge = Math.abs(i) === ring || Math.abs(j) === ring
        for (let k = -ring; k <= ring; k += edge || !ring ? 1 : 2 * ring) for (const p of this.cells.get(this.key(cx + i, cy + j, cz + k)) ?? []) {
          const o = p * this.stride, d = Math.hypot(this.points[o] - x, this.points[o + 1] - y, this.points[o + 2] - z) * rate(p)
          if (d < Infinity) found.push({ i: p, d })
        }
      }
      if (last === Infinity && found.length >= count) last = ring + 1
    }
    return found.sort((a, b) => a.d - b.d).slice(0, count)
  }
}
