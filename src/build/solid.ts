// Turns a build into closed solids with the Manifold geometry library, and measures them.
// It has no dependency on the scene, so tests can run it without a browser.
import type { CrossSection, Manifold, ManifoldToplevel, SimplePolygon } from 'manifold-3d/manifold.js'
import type { Vec } from '../project'
import { limits, type Axis, type Build, type Part, type Point, type SolidShape, type Step } from './recipe'

export type PartReport = {
  name: string, closed: true, pieces: number, holes: number, triangles: number
  /** Cubic meters and meters. The box is in the model's own space. */
  volume: number, size: Vec, low: Vec, high: Vec, warnings?: string[]
}
export type PartMesh = { positions: Float32Array, normals: Float32Array, index: Uint32Array }
export type Solid = { part: Part, mesh: PartMesh, report: PartReport }

const axes: Record<Axis, number> = { x: 0, y: 1, z: 2 }
const round = (n: number) => Math.round(n * 1e5) / 1e5

/** A curve through the points. */
function spline<P extends number[]>(points: P[], closed: boolean, between = 8): P[] {
  const n = points.length, out: P[] = []
  if (n < 3) return points
  const at = (i: number) => closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    for (let k = 0; k < between; k++) {
      const t = k / between
      out.push(b.map((v, j) => .5 * (2 * v + (c[j] - a[j]) * t + (2 * a[j] - 5 * v + 4 * c[j] - d[j]) * t * t + (3 * v - a[j] - 3 * c[j] + d[j]) * t ** 3)) as P)
    }
  }
  if (!closed) out.push(points[n - 1])
  return out
}

class Workshop {
  private made = new Set<{ delete(): void }>()
  constructor(private w: ManifoldToplevel) {}
  keep<S extends { delete(): void }>(solid: S) { this.made.add(solid); return solid }
  /** The library keeps solids in its own memory until they are deleted. */
  clear() { for (const solid of this.made) solid.delete(); this.made.clear() }

  /** From the library's Z up to the studio's Y up. */
  private upright(solid: Manifold) { return this.keep(this.keep(solid).rotate([-90, 0, 0])) }

  private polygon(points: Point[], smooth = false) {
    const list = smooth ? spline(points, true) : points
    return this.keep(this.w.CrossSection.evenOdd([list as SimplePolygon]))
  }
  private grow(area: CrossSection, by: number, join: 'Round' | 'Miter' = 'Round') { return this.keep(area.offset(by, join, 2, 32)) }

  /** Spins a [radius, height] outline around Y. The mirrored half keeps the axis out of rounding and walls. */
  private turned(profile: Point[], { round = 0, wall = 0, open = 'none', sides = 64 }: Partial<SolidShape>) {
    const { CrossSection } = this.w, half = this.polygon(profile)
    let area = this.keep(half.add(this.keep(half.mirror([1, 0]))))
    if (round) {
      const small = this.grow(area, -round, 'Miter')
      if (small.isEmpty()) throw new Error('the rounding is larger than the shape.')
      area = this.grow(small, round)
    }
    if (wall) {
      let inner = this.grow(area, -wall, 'Miter')
      if (inner.isEmpty()) throw new Error('the wall is thicker than the shape.')
      const outer = area.bounds(), room = inner.bounds(), slack = wall * .02
      const mouth = (top: boolean) => {
        const level = top ? room.max[1] - slack : room.min[1] + slack, far = outer.max[0] * 2
        const slice = this.keep(inner.intersect(this.keep(this.keep(CrossSection.square([far, slack], true)).translate([0, level]))))
        const width = slice.isEmpty() ? room.max[0] : slice.bounds().max[0]
        const from = top ? level - slack : outer.min[1] - wall, to = top ? outer.max[1] + wall : level + slack
        inner = this.keep(inner.add(this.keep(this.keep(CrossSection.square([width * 2, to - from], true)).translate([0, (from + to) / 2]))))
      }
      if (open === 'top' || open === 'both') mouth(true)
      if (open === 'bottom' || open === 'both') mouth(false)
      area = this.keep(area.subtract(inner))
    }
    return this.upright(area.revolve(sides))
  }

  private block(size: Vec, round: number) {
    const { Manifold } = this.w
    if (!round) return this.keep(Manifold.cube(size, true))
    if (round * 2 > Math.min(...size) + 1e-9) throw new Error('the rounding is more than half of the shortest side.')
    const r = Math.min(round, Math.min(...size) / 2 - 1e-6), ball = this.keep(Manifold.sphere(r, 24)), corners: Manifold[] = []
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push(this.keep(ball.translate([x * (size[0] / 2 - r), y * (size[1] / 2 - r), z * (size[2] / 2 - r)])))
    return this.keep(Manifold.hull(corners))
  }

  private pipe(path: Vec[], radii: number[], sides: number, closed: boolean) {
    const n = path.length, vertices: number[] = [], triangles: number[] = []
    const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
    const unit = (v: Vec): Vec => { const l = Math.hypot(...v); return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 0] }
    const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const ways = path.map((_, i) => unit(sub(path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)], path[closed ? (i + n - 1) % n : Math.max(0, i - 1)])))
    if (ways.some(way => !Math.hypot(...way))) throw new Error('two neighboring path points are in the same place.')
    // Carry one side direction along the path so the pipe doesn't twist.
    const flat = Math.abs(ways[0][1]) < .9 ? [0, 1, 0] as Vec : [1, 0, 0] as Vec, across: Vec[] = [unit(cross(ways[0], flat))]
    for (let i = 1; i < n; i++) { const a = across[i - 1], w = ways[i], d = dot(a, w); across.push(unit([a[0] - w[0] * d, a[1] - w[1] * d, a[2] - w[2] * d])) }
    let drift = 0
    if (closed) {
      const a = across[n - 1], w = ways[0], d = dot(a, w), end = unit([a[0] - w[0] * d, a[1] - w[1] * d, a[2] - w[2] * d])
      drift = Math.atan2(dot(cross(end, across[0]), w), dot(end, across[0]))
    }
    path.forEach((p, i) => {
      const a = across[i], b = cross(ways[i], a), turn = drift * i / n
      for (let k = 0; k < sides; k++) {
        const angle = k / sides * 2 * Math.PI + turn, c = Math.cos(angle) * radii[i], s = Math.sin(angle) * radii[i]
        vertices.push(p[0] + a[0] * c + b[0] * s, p[1] + a[1] * c + b[1] * s, p[2] + a[2] * c + b[2] * s)
      }
    })
    for (let i = 0; i < (closed ? n : n - 1); i++) for (let k = 0; k < sides; k++) {
      const a = i * sides + k, b = i * sides + (k + 1) % sides, c = (i + 1) % n * sides + k, d = (i + 1) % n * sides + (k + 1) % sides
      triangles.push(a, b, d, a, d, c)
    }
    if (!closed) for (let k = 1; k < sides - 1; k++) triangles.push(0, k + 1, k, (n - 1) * sides, (n - 1) * sides + k, (n - 1) * sides + k + 1)
    const { Manifold, Mesh } = this.w
    return this.keep(new Manifold(new Mesh({ numProp: 3, vertProperties: new Float32Array(vertices), triVerts: new Uint32Array(triangles) })))
  }

  shape(s: SolidShape): Manifold {
    const { Manifold } = this.w, { radius = .5, height = 1, wall = 0, open = 'none', sides = 64 } = s
    switch (s.kind) {
      case 'box': {
        const size = s.size!, outer = this.block(size, s.round ?? 0)
        if (!wall) return outer
        const inner = size.map(n => n - wall * 2) as Vec
        if (inner.some(n => n <= 0)) throw new Error('the wall is thicker than the shape.')
        let room = this.block(inner, Math.max(0, (s.round ?? 0) - wall))
        for (const side of [1, -1]) if (open === 'both' || open === (side > 0 ? 'top' : 'bottom')) {
          // Carry the inside's outline straight out through the wall.
          const cut = this.keep(this.keep(this.keep(room.rotate([90, 0, 0])).project()).extrude(size[1] / 2 + wall))
          const mouth = this.upright(cut)
          room = this.keep(room.add(side > 0 ? mouth : this.keep(mouth.translate([0, -size[1] / 2 - wall, 0]))))
        }
        return this.keep(outer.subtract(room))
      }
      case 'cylinder': return this.turned([[0, -height / 2], [radius, -height / 2], [s.top ?? radius, height / 2], [0, height / 2]], s)
      case 'sphere': {
        const r = s.size ? .5 : radius, steps = Math.max(8, Math.ceil(sides / 2))
        const ball = (r: number) => this.upright(Manifold.sphere(r, Math.max(8, sides)))
        if (s.size) {
          const outer = this.keep(ball(r).scale(s.size))
          if (!wall) return outer
          const inner = s.size.map(n => n - wall * 2) as Vec
          if (inner.some(n => n <= 0)) throw new Error('the wall is thicker than the shape.')
          return this.keep(outer.subtract(this.keep(ball(r).scale(inner))))
        }
        return wall ? this.turned(Array.from({ length: steps + 1 }, (_, i) => { const a = (i / steps - .5) * Math.PI; return [Math.max(0, Math.cos(a) * r), Math.sin(a) * r] as Point }), s) : ball(r)
      }
      case 'capsule': {
        if (height < radius * 2) throw new Error('the height should be at least twice the radius.')
        const ball = this.upright(Manifold.sphere(radius, Math.max(8, sides))), away = height / 2 - radius
        return this.keep(Manifold.hull([this.keep(ball.translate([0, away, 0])), this.keep(ball.translate([0, -away, 0]))]))
      }
      case 'torus': {
        if (s.tube! > radius) throw new Error('the thickness should be smaller than the radius.')
        return this.upright(this.keep(this.keep(this.w.CrossSection.circle(s.tube!, Math.max(8, Math.round(sides / 2)))).translate([radius, 0])).revolve(sides))
      }
      case 'lathe': {
        const line = s.profile!, first = line[0], last = line.at(-1)!
        const curve = s.smooth ? spline(line, false) : line
        // An outline that stops short of the axis is closed straight across.
        const profile = [...first[0] > 0 ? [[0, first[1]] as Point] : [], ...curve.map(p => [Math.max(0, p[0]), p[1]] as Point), ...last[0] > 0 ? [[0, last[1]] as Point] : []]
        return this.turned(profile, s)
      }
      case 'extrude': {
        const depth = s.depth!, r = s.round ?? 0
        let area = this.polygon(s.outline!, s.smooth)
        for (const hole of s.holes ?? []) area = this.keep(area.subtract(this.polygon(hole, s.smooth)))
        if (area.isEmpty()) throw new Error('the outline has no area.')
        const plain = !s.twist && (s.taper ?? 1) === 1, layers = s.twist ? Math.ceil(Math.abs(s.twist) / 6) : 0
        if (wall) {
          let room = this.grow(area, -wall, 'Miter')
          if (room.isEmpty() || depth <= wall * (open === 'none' ? 2 : 1)) throw new Error('the wall is thicker than the shape.')
          const from = open === 'bottom' || open === 'both' ? -depth : -depth / 2 + wall, to = open === 'top' || open === 'both' ? depth : depth / 2 - wall
          return this.keep(this.keep(area.extrude(depth, 0, 0, 1, true)).subtract(this.keep(this.keep(room.extrude(to - from, 0, 0, 1, true)).translate([0, 0, (from + to) / 2]))))
        }
        if (!r || !plain) return this.keep(area.extrude(depth, layers, s.twist ?? 0, s.taper ?? 1, true))
        const small = this.grow(area, -r, 'Miter')
        if (small.isEmpty() || depth <= r * 2) throw new Error('the rounding is larger than the shape.')
        if (small.numVert() > 160) throw new Error('rounding works on outlines of up to 160 points. Use fewer points.')
        return this.keep(this.keep(small.extrude(depth - r * 2, 0, 0, 1, true)).minkowskiSum(this.keep(Manifold.sphere(r, small.numVert() > 40 ? 8 : 16))))
      }
      case 'tube': {
        const points = s.path!, closed = !!s.closed && points.length > 2
        const path = s.smooth ? spline(points, closed) : points
        const radii = s.radii ?? points.map(() => s.radius ?? .05)
        const wide = s.smooth ? spline(radii.map(r => [r]), closed).map(([r]) => Math.max(.0002, r)) : radii
        return this.pipe(path, wide, Math.min(64, s.sides ?? 24), closed)
      }
      case 'gear': {
        const teeth = s.teeth!, unit = radius * 2 / teeth, tip = radius + unit, root = radius - unit * 1.25, points: Point[] = []
        // Tooth flanks follow the involute of a 20 degree pressure angle, so two gears of one tooth size mesh.
        const base = radius * Math.cos(Math.PI / 9), involute = (r: number) => { const a = Math.acos(Math.min(1, base / Math.max(base, r))); return Math.tan(a) - a }
        const half = (r: number) => Math.PI / 2 / teeth * .98 + involute(radius) - involute(r), rows = [root, Math.max(root, base), ...[.25, .5, .75, 1].map(t => Math.max(root, base) + (tip - Math.max(root, base)) * t)]
        for (let i = 0; i < teeth; i++) {
          const middle = i / teeth * 2 * Math.PI, put = (r: number, a: number) => points.push([Math.cos(middle + a) * r, Math.sin(middle + a) * r])
          for (const r of rows) put(r, -Math.max(.0005, half(r)))
          for (const r of rows.toReversed()) put(r, Math.max(.0005, half(r)))
        }
        let area = this.keep(this.w.CrossSection.nonZero([points as SimplePolygon]))
        if (s.bore) {
          if (s.bore >= root) throw new Error('the hole is larger than the gear.')
          area = this.keep(area.subtract(this.keep(this.w.CrossSection.circle(s.bore, 64))))
        }
        return this.upright(area.extrude(height, 0, 0, 1, true))
      }
      case 'thread': {
        const pitch = s.pitch!, turns = height / pitch, deep = Math.min(pitch * .55, radius * .45)
        if (turns > 80) throw new Error('that is more than 80 turns. Use a larger pitch or a shorter length.')
        const outline = Array.from({ length: 48 }, (_, i) => {
          const wave = 1 - Math.abs(i / 24 - 1), r = radius - deep + deep * Math.max(0, Math.min(1, wave * 1.4 - .15)), a = i / 48 * 2 * Math.PI
          return [Math.cos(a) * r, Math.sin(a) * r] as Point
        })
        return this.upright(this.polygon(outline).extrude(height, Math.ceil(turns * 24), turns * 360, 1, true))
      }
      case 'hull': return this.keep(Manifold.hull(s.points!))
    }
  }

  private spun(solid: Manifold, count: number, axis: Axis = 'y') {
    return Array.from({ length: count }, (_, i) => {
      const turn: Vec = [0, 0, 0]
      turn[axes[axis]] = 360 * i / count
      return i ? this.keep(solid.rotate(turn)) : solid
    })
  }
  private warp(solid: Manifold, along: Axis, move: (v: Vec, t: number, length: number, from: number) => void) {
    const a = axes[along], { min, max } = solid.boundingBox(), span = max[a] - min[a]
    const fine = this.keep(solid.refineToLength(Math.max(span / 48, Math.cbrt(Math.abs(solid.volume())) / 24)))
    return this.keep(fine.warp(v => move(v as Vec, (v[a] - min[a]) / span, span, min[a])))
  }

  step(solid: Manifold, step: Step, warn: (text: string) => void): Manifold {
    const { Manifold } = this.w
    switch (step.do) {
      case 'cut': case 'add': case 'intersect': {
        let tool = this.shape(step.shape)
        if (step.turn) tool = this.keep(tool.rotate(step.turn))
        if (step.at) tool = this.keep(tool.translate(step.at))
        let tools = step.places ? step.places.map(p => this.keep(tool.translate(p))) : [tool]
        if (step.around) tools = tools.flatMap(t => this.spun(t, step.around!.count, step.around!.axis))
        if (tools.length > limits.copies) throw new Error(`that makes more than ${limits.copies} copies.`)
        const whole = tools.length > 1 ? this.keep(Manifold.union(tools)) : tools[0], before = solid.volume()
        const next = this.keep(step.do === 'cut' ? solid.subtract(whole) : step.do === 'add' ? solid.add(whole) : solid.intersect(whole))
        if (step.do === 'cut' && Math.abs(before - next.volume()) < Math.abs(before) * 1e-7) warn('This cut misses the part and removes nothing.')
        if (step.do === 'add' && next.volume() - before < Math.abs(before) * 1e-7) warn('This addition is completely inside the part.')
        return next
      }
      case 'repeat': return this.keep(Manifold.union(Array.from({ length: step.count }, (_, i) => this.keep(solid.translate(step.step.map(n => n * i) as Vec)))))
      case 'radial': return this.keep(Manifold.union(this.spun(solid, step.count, step.axis)))
      case 'mirror': { const normal: Vec = [0, 0, 0]; normal[axes[step.axis]] = 1; return this.keep(solid.add(this.keep(solid.mirror(normal)))) }
      case 'twist': {
        const along = step.along ?? 'y', a = axes[along], b = (a + 1) % 3, c = (a + 2) % 3
        return this.warp(solid, along, (v, t) => { const r = step.degrees * Math.PI / 180 * t, x = v[b], y = v[c]; v[b] = x * Math.cos(r) - y * Math.sin(r); v[c] = x * Math.sin(r) + y * Math.cos(r) })
      }
      case 'taper': {
        const along = step.along ?? 'y', a = axes[along], b = (a + 1) % 3, c = (a + 2) % 3
        return this.warp(solid, along, (v, t) => { const k = 1 + (step.scale - 1) * t; v[b] *= k; v[c] *= k })
      }
      case 'bend': {
        const along = step.along ?? 'x', a = axes[along], up = along === 'y' ? 0 : 1, total = step.degrees * Math.PI / 180
        if (Math.abs(total) < 1e-4) return solid
        const { min, max } = solid.boundingBox(), radius = (max[a] - min[a]) / total
        if (total > 0 ? max[up] >= radius : min[up] <= radius) throw new Error('the part is too thick to bend that far.')
        return this.warp(solid, along, (v, t, length, from) => { const turn = (t - .5) * total, r = radius - v[up]; v[a] = from + length / 2 + Math.sin(turn) * r; v[up] = radius - Math.cos(turn) * r })
      }
    }
  }

  part(part: Part, warnings: string[]) {
    let solid: Manifold, where = ''
    try {
      solid = this.shape(part.shape)
      part.steps?.forEach((step, i) => {
        where = `, step ${i + 1} (${step.do})`
        solid = this.step(solid, step, text => warnings.push(`Step ${i + 1}: ${text}`))
        if (solid.status() !== 'NoError' || solid.isEmpty()) throw new Error('nothing is left of the part.')
        if (solid.numTri() > limits.triangles) throw new Error('that makes too many triangles.')
      })
      if (solid.status() !== 'NoError' || solid.isEmpty()) throw new Error('this shape has no volume. Check its points and sizes.')
    } catch (error) {
      throw new Error(`Part "${part.name}"${where}: ${error instanceof Error ? error.message : error}`)
    }
    if (part.pivot) solid = this.keep(solid.translate(part.pivot.map(n => -n) as Vec))
    return solid
  }
  /** The part where it stands in the whole model. */
  placed(solid: Manifold, part: Part, parts: Map<string, Part>): Manifold {
    // Turn around X, then Y, then Z, in the order the studio's X, Y, Z angles are applied to an object.
    let moved = solid
    for (let p: Part | undefined = part; p; p = p.parent === undefined ? undefined : parts.get(p.parent)) {
      const [x, y, z] = p.turn ?? [0, 0, 0]
      if (z) moved = this.keep(moved.rotate([0, 0, z]))
      if (y) moved = this.keep(moved.rotate([0, y, 0]))
      if (x) moved = this.keep(moved.rotate([x, 0, 0]))
      moved = this.keep(moved.translate(originOf(p)))
    }
    return moved
  }
}

/** Where a part's object sits. A pivot moves the origin without moving the shape. */
export function originOf({ at = [0, 0, 0], turn = [0, 0, 0], pivot }: Part): Vec {
  if (!pivot) return at
  let [x, y, z] = pivot
  const [a, b, c] = turn.map(n => n * Math.PI / 180)
  ;[x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)]
  ;[x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)]
  ;[y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)]
  return [at[0] + x, at[1] + y, at[2] + z]
}

const recent = new Map<string, Solid[]>()

/** Builds every part. The same build comes back at once, so undo and reopening are quick. */
export function solve(w: ManifoldToplevel, build: Build): Solid[] {
  const key = JSON.stringify(build.parts.map(({ material: _, ...part }) => part))
  const known = recent.get(key)
  if (known) return known.map((solid, i) => ({ ...solid, part: build.parts[i] }))
  const shop = new Workshop(w)
  try {
    const parts = new Map(build.parts.map(p => [p.name, p])), stood: Manifold[] = []
    let triangles = 0
    const solids = build.parts.map((part): Solid => {
      const warnings: string[] = [], solid = shop.part(part, warnings), shaded = shop.keep(solid.calculateNormals(38)), mesh = shaded.getMesh()
      if ((triangles += mesh.numTri) > limits.triangles) throw new Error(`This model has more than ${limits.triangles.toLocaleString('en-US')} triangles. Lower the sides or use fewer copies.`)
      const positions = new Float32Array(mesh.numVert * 3), normals = new Float32Array(mesh.numVert * 3)
      for (let v = 0; v < mesh.numVert; v++) {
        positions.set(mesh.vertProperties.subarray(v * mesh.numProp, v * mesh.numProp + 3), v * 3)
        normals.set(mesh.vertProperties.subarray(v * mesh.numProp + 3, v * mesh.numProp + 6), v * 3)
      }
      const place = shop.placed(solid, part, parts), { min, max } = place.boundingBox(), pieces = solid.decompose()
      pieces.forEach(p => shop.keep(p))
      stood.push(place)
      // Each separate piece adds one to the count that holes are read from.
      const holes = pieces.reduce((sum, piece) => sum + Math.max(0, piece.genus()), 0)
      return { part, mesh: { positions, normals, index: mesh.triVerts.slice() }, report: {
        name: part.name, closed: true, pieces: pieces.length, holes, triangles: mesh.numTri, volume: Number(solid.volume().toPrecision(6)),
        size: max.map((n, k) => round(n - min[k])) as Vec, low: min.map(round) as Vec, high: max.map(round) as Vec, warnings } }
    })
    // Parts that nearly meet usually should. A person would only notice it in a close-up.
    for (let i = 0; i < stood.length; i++) for (let k = i + 1; k < stood.length; k++) {
      const [a, b] = [solids[i].report, solids[k].report], reach = Math.min(Math.max(...a.size), Math.max(...b.size)) * .03
      if ([0, 1, 2].some(n => a.low[n] > b.high[n] + reach || b.low[n] > a.high[n] + reach)) continue
      const gap = stood[i].minGap(stood[k], reach)
      if (gap > 1e-5 && gap < reach * .999) a.warnings!.push(`Almost touches "${b.name}". The gap is ${Number(gap.toPrecision(2))} m. Move one so they meet, or leave a clear gap.`)
    }
    for (const { report } of solids) if (!report.warnings!.length) delete report.warnings
    recent.set(key, solids)
    if (recent.size > 24) recent.delete(recent.keys().next().value!)
    return solids
  } finally { shop.clear() }
}
