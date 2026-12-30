import type { Cube, Points, Surface } from './surface'
import { Near } from './surface'

export type Skin = { bones: Uint16Array, weights: Float32Array }

/** Joins vertices that share a place, because textures and hard edges split them. */
export function weld({ positions, triangles }: Surface, { center, scale }: Cube) {
  const count = positions.length / 3, index = new Int32Array(count).fill(-1), seen = new Map<string, number>(), first: number[] = []
  const used = new Uint8Array(count)
  for (const v of triangles) used[v] = 1
  for (let v = 0; v < count; v++) {
    if (!used[v]) continue
    const key = [0, 1, 2].map(k => Math.round((positions[v * 3 + k] - center[k]) / scale * 50000)).join()
    let id = seen.get(key)
    if (id === undefined) { seen.set(key, id = first.length); first.push(v) }
    index[v] = id
  }
  const points: Points = new Float32Array(first.length * 6)
  first.forEach((v, i) => { for (let k = 0; k < 3; k++) points[i * 6 + k] = (positions[v * 3 + k] - center[k]) / scale })
  const group = Int32Array.from(first, (_, i) => i)
  const find = (i: number) => { while (group[i] !== i) i = group[i] = group[group[i]]; return i }
  for (let f = 0; f < triangles.length; f += 3) {
    const [a, b, c] = [index[triangles[f]], index[triangles[f + 1]], index[triangles[f + 2]]]
    group[find(b)] = find(a)
    group[find(c)] = find(a)
    const u = [0, 1, 2].map(k => points[b * 6 + k] - points[a * 6 + k]), v = [0, 1, 2].map(k => points[c * 6 + k] - points[a * 6 + k])
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    for (const i of [a, b, c]) for (let k = 0; k < 3; k++) points[i * 6 + 3 + k] += n[k]
  }
  for (let i = 0; i < points.length; i += 6) {
    const length = Math.hypot(points[i + 3], points[i + 4], points[i + 5])
    if (length) for (let k = 3; k < 6; k++) points[i + k] /= length
    else points[i + 4] = 1
  }
  return { index, points, group: group.map((_, i) => find(i)) }
}

/**
 * Carries weights from sampled points to every vertex and keeps the four strongest bones.
 * `values` holds one row per bone with a weight for each sample.
 */
export function spread(values: Float32Array, samples: Points, bones: number, surface: Surface, cube: Cube): Skin {
  const { index, points, group } = weld(surface, cube), count = samples.length / 6, total = points.length / 6
  const near = new Near(samples, 6, .05), full = new Float32Array(bones)
  const best = new Uint16Array(total * 4), share = new Float32Array(total * 4)
  const keep = (i: number) => {
    let sum = 0
    for (let slot = 0; slot < 4; slot++) {
      let top = 0
      for (let b = 1; b < bones; b++) if (full[b] > full[top]) top = b
      if (full[top] < .02 && slot) break
      best[i * 4 + slot] = top
      sum += share[i * 4 + slot] = Math.max(full[top], 1e-6)
      full[top] = -1
    }
    for (let slot = 0; slot < 4; slot++) share[i * 4 + slot] /= sum
  }
  const sums = new Float32Array(count)
  for (let p = 0; p < count; p++) for (let b = 0; b < bones; b++) sums[p] += values[b * count + p]

  // Small loose pieces such as buttons and eyes move as one, so they never bend.
  const boxes = new Map<number, number[]>()
  for (let i = 0; i < total; i++) {
    const box = boxes.get(group[i]) ?? [9, 9, 9, -9, -9, -9]
    for (let k = 0; k < 3; k++) { box[k] = Math.min(box[k], points[i * 6 + k]); box[k + 3] = Math.max(box[k + 3], points[i * 6 + k]) }
    boxes.set(group[i], box)
  }
  const pieces = new Map<number, Float32Array>()
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < total; i++) {
    const [ax, ay, az, bx, by, bz] = boxes.get(group[i])!, small = Math.hypot(bx - ax, by - ay, bz - az) < .09
    if (!small && pass) continue
    if (small && pass) full.set(pieces.get(group[i])!)
    else {
      const [x, y, z, nx, ny, nz] = points.subarray(i * 6, i * 6 + 6)
      full.fill(0)
      // A sample that faces away belongs to another limb or finger, however close it is.
      for (const { i: p, d } of near.find(x, y, z, 8, p => 2.2 - 1.2 * (samples[p * 6 + 3] * nx + samples[p * 6 + 4] * ny + samples[p * 6 + 5] * nz))) {
        const weight = 1 / (d * d + 1e-5) / (sums[p] || 1)
        for (let b = 0; b < bones; b++) full[b] += values[b * count + p] * weight
      }
      const sum = full.reduce((a, b) => a + b, 0) || 1
      for (let b = 0; b < bones; b++) full[b] /= sum
      if (small) {
        const piece = pieces.get(group[i]) ?? new Float32Array(bones)
        for (let b = 0; b < bones; b++) piece[b] += full[b]
        pieces.set(group[i], piece)
        continue
      }
    }
    if (small) { const sum = full.reduce((a, b) => a + b, 0); for (let b = 0; b < bones; b++) full[b] /= sum }
    keep(i)
  }

  const vertices = index.length, out = { bones: new Uint16Array(vertices * 4), weights: new Float32Array(vertices * 4) }
  for (let v = 0; v < vertices; v++) {
    if (index[v] < 0) { out.weights[v * 4] = 1; continue }
    out.bones.set(best.subarray(index[v] * 4, index[v] * 4 + 4), v * 4)
    out.weights.set(share.subarray(index[v] * 4, index[v] * 4 + 4), v * 4)
  }
  return out
}
