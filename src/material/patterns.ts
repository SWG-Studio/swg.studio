// Draws the built-in textures. Every pattern repeats without a seam. The numbers come out the
// same on every computer, so a project only stores the settings.
import { colorsOf, type Pattern, type PatternKind } from './surface'

/** What a surface is like at each point. Height goes from 0 to 1. Mix goes from the first color to the second. */
export type Field = { size: number, height: Float32Array, mix?: Float32Array, rough: Float32Array, metal?: Float32Array, bump: number }
export type Sheets = { size: number, color?: Uint8ClampedArray<ArrayBuffer>, normal: Uint8ClampedArray<ArrayBuffer>, packed: Uint8ClampedArray<ArrayBuffer> }

const { abs, floor, min, max, sin, sqrt, PI, hypot } = Math
const clamp = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v
const step = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t) }
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

function tools(seed: number) {
  const hash = (x: number, y: number, n: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(n + seed * 31, 1274126177)
    h = Math.imul(h ^ h >>> 13, 1103515245)
    return ((h ^ h >>> 16) >>> 0) / 4294967296
  }
  /** Smooth noise from 0 to 1 that repeats after `px` and `py` cells. */
  const noise = (u: number, v: number, px: number, py = px, n = 0) => {
    const x = u * px, y = v * py, x0 = floor(x), y0 = floor(y), fx = x - x0, fy = y - y0
    const a = ((x0 % px) + px) % px, b = (a + 1) % px, c = ((y0 % py) + py) % py, d = (c + 1) % py
    const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10), sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
    return lerp(lerp(hash(a, c, n), hash(b, c, n), sx), lerp(hash(a, d, n), hash(b, d, n), sx), sy)
  }
  const cloud = (u: number, v: number, px: number, octaves: number, n = 0, py = px) => {
    let sum = 0, weight = .5, total = 0
    for (let i = 0; i < octaves; i++) { sum += noise(u, v, px << i, py << i, n + i) * weight; total += weight; weight *= .5 }
    return sum / total
  }
  /** The nearest and second nearest of points scattered one to a cell, and a number that belongs to the nearest. */
  const out = { near: 0, next: 0, id: 0 }
  const cells = (u: number, v: number, p: number, n = 0, jitter = 1) => {
    const x = u * p, y = v * p, x0 = floor(x), y0 = floor(y)
    let near = 9, next = 9, id = 0
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const cx = ((x0 + i) % p + p) % p, cy = ((y0 + j) % p + p) % p
      const dx = x0 + i + .5 + (hash(cx, cy, n) - .5) * jitter - x, dy = y0 + j + .5 + (hash(cx, cy, n + 1) - .5) * jitter - y, d = dx * dx + dy * dy
      if (d < near) { next = near; near = d; id = hash(cx, cy, n + 2) } else if (d < next) next = d
    }
    out.near = sqrt(near); out.next = sqrt(next); out.id = id
    return out
  }
  return { hash, noise, cloud, cells }
}
type Tools = ReturnType<typeof tools>
/** h height, r roughness, m mix of the two colors, k how much of it is metal. */
type Point = { h: number, r: number, m: number, k: number }

/** Bump is the height of the relief as a part of the texture's width. */
const draw: Record<PatternKind, { bump: number, metal?: boolean, at: (p: Point, u: number, v: number, t: Tools, w: number) => void }> = {
  brushed: { bump: .0009, at(p, u, v, { noise }, w) {
    const line = noise(u, v, 3, 512, 1) * .6 + noise(u, v, 9, 256, 2) * .4
    p.h = line; p.r = 1 - (.25 + .5 * w) * line * noise(u, v, 4, 24, 3)
  } },
  scratched: { bump: .0035, at(p, u, v, { noise, cloud }, w) {
    let cut = 0
    // Whole-number slopes keep each family of scratches seamless.
    for (const [a, b, n] of [[1, 3, 1], [-2, 1, 5], [3, 1, 9], [-1, 2, 13]]) {
      const across = u * a + v * b, along = u * b - v * a
      cut = max(cut, step(.9 - w * .06, .985, noise(across, along, 72, 2, n)) * step(.35, .6, noise(across, along, 7, 5, n + 1)))
    }
    p.h = 1 - cut; p.r = clamp(.6 + .4 * cut + (cloud(u, v, 5, 4, 20) - .5) * w * .8)
  } },
  hammered: { bump: .022, at(p, u, v, { cells, noise }, w) {
    const { near } = cells(u, v, 9, 0, .55 + w * .45)
    p.h = min(1, near * near * 1.9) * .92 + noise(u, v, 40) * .08; p.r = .75 + .25 * noise(u, v, 24, 24, 4)
  } },
  rust: { bump: .006, metal: true, at(p, u, v, { cloud, noise }, w) {
    const patch = cloud(u, v, 4, 6, 0), edge = .68 - w * .36, on = step(edge - .05, edge + .05, patch + (noise(u, v, 90, 90, 9) - .5) * .08)
    p.k = 1 - on; p.m = on * (.55 + .45 * cloud(u, v, 24, 3, 30)); p.r = lerp(.42 + .2 * cloud(u, v, 8, 3, 40), 1, on)
    p.h = lerp(.35, .45 + .55 * cloud(u, v, 32, 4, 50), on)
  } },
  flakes: { bump: .0022, at(p, u, v, { cells }, w) {
    const { id } = cells(u, v, 110)
    p.h = .5; p.r = 1 - id * (.2 + .4 * w); p.m = id
  } },
  leather: { bump: .0075, at(p, u, v, { cells, noise, cloud }, w) {
    const x = u + (noise(u, v, 9, 9, 7) - .5) * .02, y = v + (noise(u, v, 9, 9, 8) - .5) * .02
    const { near, next } = cells(x, y, 34, 0, .9), gap = next - near, crease = step(.35, .75, cloud(u, v, 3, 3, 30)) * w
    p.h = step(0, .3, gap) * (.8 - .25 * crease) + noise(u, v, 128, 128, 11) * .1; p.r = 1 - .28 * step(0, .4, gap) * (1 - crease * .5)
  } },
  pores: { bump: .0022, at(p, u, v, { cells, cloud }, w) {
    const { near, next } = cells(u, v, 52), a = step(.05, .35, next - near), hole = step(.02, .22, cells(u, v, 40, 8).near)
    p.h = .55 * a + .45 * hole; p.r = 1 - .16 * a * hole - w * .2 * cloud(u, v, 5, 3, 21)
  } },
  scales: { bump: .02, at(p, u, v, { hash }, w) {
    const n = 14, row = v * n * 2
    let h = 0, id = 0, reach = 0
    // Rows overlap like roof tiles. The highest row that covers a point wins.
    for (let k = 1; k >= -1; k--) {
      const r = floor(row) + k, x = u * n + (((r % 2) + 2) % 2) * .5, c = floor(x), dx = x - c - .5, dy = (row - r) * .5, d = hypot(dx * 1.05, dy * .8 - .1)
      if (dy >= 0 && d < .54) { h = .35 + .65 * (1 - d / .54) ** .6 * (.55 + .45 * clamp(dy * 1.4)); id = hash(((c % n) + n) % n, ((r % (n * 2)) + n * 2) % (n * 2), 3); reach = d / .54; break }
    }
    p.h = h; p.m = clamp(step(.45, 1, reach) + (id - .5) * w); p.r = .7 + .3 * reach
  } },
  linen: { bump: .0055, at(p, u, v, { noise, hash }, w) {
    const n = 56, x = u * n, y = v * n, over = (floor(x) + floor(y)) % 2 === 0
    const thick = .5 + w * .5 * ((over ? hash(floor(x), 0, 1) : hash(0, floor(y), 2)) - .5)
    const a = sin((over ? x % 1 : y % 1) * PI), b = sin((over ? y % 1 : x % 1) * PI)
    p.h = clamp(a ** thick * (.5 + .5 * b) * .9 + noise(u, v, over ? 256 : 128, over ? 128 : 256, 4) * .12); p.r = 1 - .12 * p.h
  } },
  denim: { bump: .0045, at(p, u, v, { cloud, hash }, w) {
    const n = 90, x = floor(u * n), y = floor(v * n), over = (x + y) % 3 !== 0
    const a = sin(u * n % 1 * PI), b = sin(v * n % 1 * PI)
    p.h = over ? sqrt(a) * (.6 + .4 * b) : .45 * sqrt(b); p.m = clamp((over ? .08 + hash(x, 0, 1) * .16 : .85) + (cloud(u, v, 5, 4, 7) - .5) * w * 1.1); p.r = 1 - .08 * p.h
  } },
  knit: { bump: .02, at(p, u, v, { noise }, w) {
    const nx = 16, ny = 20, x = u * nx % 1, side = x < .5 ? 1 : -1, across = x < .5 ? x * 2 : x * 2 - 1
    // Two slanted strands make each V.
    const y = (v * ny + (side > 0 ? across : 1 - across) * .9) % 1
    p.h = clamp(sin(across * PI) ** .6 * sin(y * PI) ** .5 + (noise(u, v, 200, 200, 2) - .5) * (.1 + .25 * w)); p.r = 1 - .1 * p.h
  } },
  quilted: { bump: .035, at(p, u, v, { noise }, w) {
    const a = abs(((u + v) * 4 % 1 + 1) % 1 - .5) * 2, b = abs(((u - v) * 4 % 1 + 1) % 1 - .5) * 2
    const d = min(1 - a, 1 - b), seam = d < .05 && sin((u + v) * PI * 128) * sin((u - v) * PI * 128) > 0 ? .1 : 0
    p.h = clamp(sin(min(1, d) * PI / 2) ** .55 * .95 + seam + (noise(u, v, 60) - .5) * .06 * w); p.r = 1 - .2 * p.h
  } },
  carbon: { bump: .004, at(p, u, v, { noise }, w) {
    const n = 24, x = u * n, y = v * n, warp = ((floor(x) - floor(y)) % 4 + 4) % 4 < 2
    const across = (warp ? x : y) % 1, along = ((warp ? y - floor(x) : x - floor(y) + 2) % 4 + 4) % 4 / 2 % 1
    const fiber = noise(u, v, warp ? 512 : 48, warp ? 48 : 512, 2)
    p.h = sin(across * PI) ** .5 * (.75 + .25 * sin(along * PI)); p.m = clamp((warp ? .75 : .15) + (fiber - .5) * (.3 + .4 * w)); p.r = (warp ? .8 : 1) - fiber * .15
  } },
  wood: { bump: .0035, at(p, u, v, { noise, cloud }, w) {
    // Long rings that drift across the grain.
    const drift = cloud(u, v, 2, 4, 0, 4) * (1.2 + w * 3), ring = ((v * 7 + drift) % 1 + 1) % 1, late = step(.45, .95, ring) * (1 - step(.95, 1, ring))
    const fiber = noise(u, v, 6, 256, 9) * .5 + noise(u, v, 16, 512, 10) * .5, pore = step(.78, .86, noise(u, v, 24, 300, 14))
    p.m = clamp(late * .62 + fiber * .35 + pore * .35 - .08); p.h = clamp(.85 - late * .2 - pore * .55 - fiber * .15); p.r = 1 - .18 * late
  } },
  marble: { bump: .0006, at(p, u, v, { cloud }, w) {
    const bend = cloud(u, v, 3, 5, 0) - .5, bend2 = cloud(u, v, 3, 5, 40) - .5
    const vein = (n: number, a: number, b: number, push: number) => { const s = abs(sin(PI * (u * a + v * b) + push * PI)); return (1 - s) ** n }
    const strong = cloud(u, v, 4, 3, 70)
    p.m = clamp(vein(26 - 14 * w, 2, 1, bend * 5) * strong * 1.5 + vein(40, -3, 4, bend2 * 7) * .55 + (cloud(u, v, 4, 5, 90) - .45) * (.25 + .5 * w))
    p.h = 1 - p.m * .4; p.r = .8 + .2 * p.m
  } },
  terrazzo: { bump: .0004, at(p, u, v, { cells, noise }, w) {
    let chip = 0, tone = 0
    for (const [n, k, size] of [[9, 0, .34], [19, 10, .3], [38, 20, .28]]) {
      const c = cells(u + (noise(u, v, 40, 40, k + 3) - .5) * .008, v, n, k), radius = size * (.35 + .65 * c.id) * (.6 + .6 * w)
      if (!chip && c.id > .3 && c.near < radius && c.next - c.near > .06) { chip = 1; tone = .35 + .65 * (c.id * 7 % 1) }
    }
    p.m = chip ? tone : noise(u, v, 128) * .06; p.h = 1 - chip * .3; p.r = chip ? .75 : 1
  } },
  concrete: { bump: .005, at(p, u, v, { cloud, cells, hash }, w) {
    const big = cloud(u, v, 3, 6, 0), c = cells(u, v, 26, 20), hole = c.id > .72 - w * .25 ? 1 - step(.05, .06 + c.id * .14, c.near) : 0
    p.h = clamp(.62 + (cloud(u, v, 24, 4, 40) - .5) * .5 - hole * .6); p.m = clamp((big - .5) * (1 + 2 * w) + .4 + hole * .5 + (hash(floor(u * 512), floor(v * 512), 5) - .5) * .12); p.r = .86 + .14 * big
  } },
  rock: { bump: .05, at(p, u, v, { cloud, cells }, w) {
    const x = u + (cloud(u, v, 4, 4, 60) - .5) * .12, y = v + (cloud(u, v, 4, 4, 70) - .5) * .12, c = cells(x, y, 5)
    const face = c.id * .25 + step(0, .5, c.next - c.near) * .3, fine = cloud(u, v, 8, 6, 0)
    p.h = clamp(face * (.5 + w * .5) + fine * .6); p.m = clamp(1.15 - p.h * 1.5 + (cloud(u, v, 6, 5, 30) - .5) * .9); p.r = .85 + .15 * fine
  } },
  tiles: { bump: .012, at(p, u, v, { hash, cloud }, w) {
    const n = 4, x = u * n, y = v * n, d = min(x % 1, 1 - x % 1, y % 1, 1 - y % 1), on = step(.018, .034, d), id = hash(floor(x), floor(y), 1)
    p.h = on * (.8 + .2 * step(.03, .09, d)); p.m = 1 - on + on * (id * .28 + cloud(u, v, 6, 4, 9) * .22) * w; p.r = lerp(1, .3 + .1 * id, on)
  } },
  brick: { bump: .022, at(p, u, v, { hash, cloud, noise }, w) {
    const rows = 12, y = v * rows, r = floor(y), x = u * 4 + (r % 2) * .5, c = floor(x) % 4, wob = (noise(u, v, 40, 40, 5) - .5) * .03
    const d = min((x % 1) * 3, (1 - x % 1) * 3, y % 1, 1 - y % 1) + wob, on = step(.07, .13, d), id = hash(c, r, 1)
    p.h = on * (.72 + .28 * cloud(u, v, 32, 4, 9)) + (1 - on) * noise(u, v, 128) * .15; p.m = 1 - on + on * clamp((id - .5) * w * .5 + (cloud(u, v, 24, 4, 20) - .5) * .4)
    p.r = .9 + .1 * noise(u, v, 60, 60, 8)
  } },
}

export function field({ kind, seed = 0, variation = .5 }: Pattern, size: number): Field {
  const { bump, metal, at } = draw[kind], t = tools(seed), count = size * size, p: Point = { h: 0, r: 1, m: 0, k: 1 }
  const height = new Float32Array(count), rough = new Float32Array(count), mix = colorsOf(kind) || kind === 'flakes' ? new Float32Array(count) : undefined, share = metal ? new Float32Array(count) : undefined
  for (let y = 0, i = 0; y < size; y++) for (let x = 0; x < size; x++, i++) {
    at(p, (x + .5) / size, (y + .5) / size, t, variation)
    height[i] = p.h; rough[i] = p.r
    if (mix) mix[i] = p.m
    if (share) share[i] = p.k
  }
  return { size, height, rough, mix: colorsOf(kind) ? mix : undefined, metal: share, bump }
}

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
/** Bumps as directions, with green pointing up the picture as in glTF. */
export function normals(height: Float32Array, size: number, bump: number) {
  const data = new Uint8ClampedArray(size * size * 4), k = bump * size / 2
  for (let y = 0, i = 0; y < size; y++) {
    const up = (y + size - 1) % size * size, down = (y + 1) % size * size, row = y * size
    for (let x = 0; x < size; x++, i += 4) {
      const nx = (height[row + (x + size - 1) % size] - height[row + (x + 1) % size]) * k, ny = (height[down + x] - height[up + x]) * k, s = 127.5 / sqrt(nx * nx + ny * ny + 1)
      data[i] = 127.5 + nx * s; data[i + 1] = 127.5 + ny * s; data[i + 2] = 127.5 + s; data[i + 3] = 255
    }
  }
  return data
}
/** Crevice shadow in red, roughness in green and metal in blue, as in glTF. */
export function pack({ size, height, rough, metal, bump }: Field) {
  const data = new Uint8ClampedArray(size * size * 4), depth = min(.75, bump * 45)
  for (let i = 0; i < size * size; i++) {
    const low = 1 - height[i]
    data[i * 4] = 255 * (1 - depth * low * low); data[i * 4 + 1] = 255 * rough[i]; data[i * 4 + 2] = metal ? 255 * metal[i] : 255; data[i * 4 + 3] = 255
  }
  return data
}
export function drawPattern(pattern: Pattern, size: number): Sheets {
  const f = field(pattern, size), colors = pattern.plain ? undefined : pattern.colors ?? colorsOf(pattern.kind)
  let color: Uint8ClampedArray<ArrayBuffer> | undefined
  if (f.mix && colors) {
    const [a, b] = colors.map(rgb)
    color = new Uint8ClampedArray(size * size * 4)
    for (let i = 0; i < f.mix.length; i++) { for (let c = 0; c < 3; c++) color[i * 4 + c] = lerp(a[c], b[c], clamp(f.mix[i])); color[i * 4 + 3] = 255 }
  }
  return { size, color, normal: normals(f.height, size, f.bump), packed: pack(f) }
}
