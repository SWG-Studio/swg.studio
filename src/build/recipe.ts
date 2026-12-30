// What a built model is made of. People edit these numbers in the Inspector and agents send
// them with build_model. src/build/solid.ts turns them into closed solids.
import type { Vec } from '../project'

export type Axis = 'x' | 'y' | 'z'
export type Point = [number, number]
type Hollow = { wall?: number, open?: 'none' | 'top' | 'bottom' | 'both' }
export type SolidShape = Hollow & {
  kind: ShapeKind
  size?: Vec, radius?: number, top?: number, height?: number, tube?: number, round?: number, sides?: number
  profile?: Point[], outline?: Point[], holes?: Point[][], depth?: number, smooth?: boolean, twist?: number, taper?: number
  path?: Vec[], radii?: number[], closed?: boolean
  teeth?: number, bore?: number, pitch?: number, points?: Vec[]
}
type Tool = { shape: SolidShape, at?: Vec, turn?: Vec, places?: Vec[], around?: { count: number, axis?: Axis } }
export type Step =
  | { do: 'cut' | 'add' | 'intersect' } & Tool
  | { do: 'repeat', count: number, step: Vec }
  | { do: 'radial', count: number, axis?: Axis }
  | { do: 'mirror', axis: Axis }
  | { do: 'bend' | 'twist', degrees: number, along?: Axis }
  | { do: 'taper', scale: number, along?: Axis }
export type Finish = { name?: string, color?: string, metalness?: number, roughness?: number, opacity?: number, glow?: number }
export type Part = {
  name: string, shape: SolidShape, steps?: Step[], material?: Finish
  /** Where the part's own origin sits, inside its parent if it has one. */
  at?: Vec, turn?: Vec, parent?: string
  /** The point of the shape that the part turns around, such as a hinge. */
  pivot?: Vec
}
export type Build = { parts: Part[] }

export type Field = { key: string, name: string, min: number, max: number, start: number, whole?: boolean, optional?: boolean }
const length = (key: string, name: string, start: number, optional = false): Field => ({ key, name, min: optional ? 0 : .001, max: 100, start, optional })
const sides: Field = { key: 'sides', name: 'Sides', min: 3, max: 256, start: 64, whole: true, optional: true }
const wall = length('wall', 'Wall', 0, true), round = length('round', 'Rounding', 0, true)

/** The numbers of each shape. The Inspector draws its fields from this list. */
export const shapeFields = {
  box: [round, wall],
  cylinder: [length('radius', 'Radius', .5), length('top', 'Top radius', .5, true), length('height', 'Height', 1), round, wall, sides],
  sphere: [length('radius', 'Radius', .5), wall, sides],
  capsule: [length('radius', 'Radius', .25), length('height', 'Height', 1), sides],
  torus: [length('radius', 'Radius', .5), length('tube', 'Thickness', .15), sides],
  lathe: [wall, sides],
  extrude: [length('depth', 'Depth', .2), round, wall, { key: 'twist', name: 'Twist', min: -3600, max: 3600, start: 0, optional: true }, { key: 'taper', name: 'End size', min: .01, max: 10, start: 1, optional: true }],
  tube: [length('radius', 'Radius', .05), sides],
  gear: [{ key: 'teeth', name: 'Teeth', min: 6, max: 120, start: 20, whole: true }, length('radius', 'Radius', .5), length('height', 'Thickness', .15), length('bore', 'Hole radius', .1, true)],
  thread: [length('radius', 'Radius', .1), length('height', 'Length', .5), length('pitch', 'Pitch', .04)],
  hull: [],
} satisfies Record<string, Field[]>
export type ShapeKind = keyof typeof shapeFields
export const shapeKinds = Object.keys(shapeFields) as ShapeKind[]
export const shapeNames: Record<ShapeKind, string> = {
  box: 'Box', cylinder: 'Cylinder', sphere: 'Sphere', capsule: 'Capsule', torus: 'Ring', lathe: 'Turned profile', extrude: 'Flat outline',
  tube: 'Pipe', gear: 'Gear', thread: 'Screw thread', hull: 'Wrapped points',
}
const needs: Partial<Record<ShapeKind, string[]>> = {
  box: ['size'], cylinder: ['radius', 'height'], capsule: ['radius', 'height'], torus: ['radius', 'tube'], lathe: ['profile'], extrude: ['outline', 'depth'],
  tube: ['path'], gear: ['teeth', 'radius', 'height'], thread: ['radius', 'height', 'pitch'], hull: ['points'],
}
const extras: Partial<Record<ShapeKind, string[]>> = { box: ['size', 'open'], cylinder: ['open'], sphere: ['size', 'open'], lathe: ['profile', 'smooth', 'open'],
  extrude: ['outline', 'holes', 'smooth', 'open'], tube: ['path', 'radii', 'smooth', 'closed'], hull: ['points'] }

export const limits = { parts: 64, steps: 32, copies: 256, points: 1024, triangles: 500_000 }

const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const number = (v: unknown, min = -1000, max = 1000): v is number => typeof v === 'number' && v >= min && v <= max
const tuple = (v: unknown, size: number, min = -1000): boolean => Array.isArray(v) && v.length === size && v.every(n => number(n, min))
const tuples = (v: unknown, size: number, least: number): boolean => Array.isArray(v) && v.length >= least && v.length <= limits.points && v.every(p => tuple(p, size))
const axis = (v: unknown) => v === 'x' || v === 'y' || v === 'z'

function only(value: Record<string, unknown>, keys: string[], where: string) {
  const extra = Object.keys(value).find(key => !keys.includes(key) && value[key] !== undefined)
  if (extra) throw new Error(`${where} has no setting called ${extra}. It can have ${keys.join(', ')}.`)
}
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message) }

function checkShape(shape: unknown, where: string) {
  check(plain(shape), `${where} needs a shape such as {"kind": "box", "size": [1, 1, 1]}.`)
  const kind = shape.kind as ShapeKind
  check(shapeKinds.includes(kind), `${where} has an unknown shape kind. Use one of ${shapeKinds.join(', ')}.`)
  const fields: Field[] = shapeFields[kind]
  only(shape, ['kind', ...fields.map(f => f.key), ...extras[kind] ?? []], `${where} (${kind})`)
  const missing = needs[kind]?.find(key => shape[key] === undefined)
  check(!missing, `${where} (${kind}) needs ${missing}.`)
  for (const { key, min, max, whole } of fields) {
    const value = shape[key]
    if (value !== undefined) check(number(value, min, max) && (!whole || Number.isInteger(value)), `${where}: ${key} should be ${whole ? 'a whole number ' : ''}from ${min} to ${max}.`)
  }
  if (kind === 'sphere') check(shape.radius !== undefined || shape.size !== undefined, `${where} (sphere) needs radius or size.`)
  if (shape.size !== undefined) check(tuple(shape.size, 3, .0005), `${where}: size should be three positive numbers in meters.`)
  if (shape.profile !== undefined) check(tuples(shape.profile, 2, 2) && (shape.profile as Point[]).every(p => p[0] >= 0), `${where}: profile should be at least two [radius, height] points with a radius of 0 or more.`)
  if (shape.outline !== undefined) check(tuples(shape.outline, 2, 3), `${where}: outline should be at least three [x, y] points.`)
  if (shape.holes !== undefined) check(Array.isArray(shape.holes) && shape.holes.length <= 64 && shape.holes.every(h => tuples(h, 2, 3)), `${where}: holes should be a list of outlines.`)
  if (shape.path !== undefined) check(tuples(shape.path, 3, 2), `${where}: path should be at least two [x, y, z] points.`)
  if (shape.points !== undefined) check(tuples(shape.points, 3, 4), `${where}: points should be at least four [x, y, z] points.`)
  if (shape.radii !== undefined) check(Array.isArray(shape.radii) && shape.radii.length === (shape.path as Vec[]).length && shape.radii.every(r => number(r, .0005, 100)), `${where}: radii should have one positive number for each path point.`)
  if (shape.open !== undefined) check(['none', 'top', 'bottom', 'both'].includes(shape.open as string), `${where}: open should be none, top, bottom or both.`)
  for (const key of ['smooth', 'closed']) check(shape[key] === undefined || typeof shape[key] === 'boolean', `${where}: ${key} should be true or false.`)
}

function checkStep(step: unknown, where: string) {
  check(plain(step), `${where} should be an object with "do".`)
  const whole = (v: unknown) => number(v, 2, limits.copies) && Number.isInteger(v)
  switch (step.do) {
    case 'cut': case 'add': case 'intersect':
      only(step, ['do', 'shape', 'at', 'turn', 'places', 'around'], where)
      checkShape(step.shape, where)
      for (const key of ['at', 'turn']) check(step[key] === undefined || tuple(step[key], 3), `${where}: ${key} should be three numbers.`)
      check(step.places === undefined || tuples(step.places, 3, 1) && (step.places as Vec[]).length <= limits.copies, `${where}: places should be a list of up to ${limits.copies} [x, y, z] points.`)
      if (step.around !== undefined) check(plain(step.around) && whole(step.around.count) && (step.around.axis === undefined || axis(step.around.axis)), `${where}: around should be like {"count": 6, "axis": "y"}.`)
      break
    case 'repeat': only(step, ['do', 'count', 'step'], where); check(whole(step.count) && tuple(step.step, 3), `${where}: repeat needs count and step [x, y, z].`); break
    case 'radial': only(step, ['do', 'count', 'axis'], where); check(whole(step.count) && (step.axis === undefined || axis(step.axis)), `${where}: radial needs a count from 2 to ${limits.copies}.`); break
    case 'mirror': only(step, ['do', 'axis'], where); check(axis(step.axis), `${where}: mirror needs axis x, y or z.`); break
    case 'bend': case 'twist': only(step, ['do', 'degrees', 'along'], where); check(number(step.degrees, step.do === 'bend' ? -350 : -3600, step.do === 'bend' ? 350 : 3600) && (step.along === undefined || axis(step.along)), `${where}: ${step.do} needs degrees.`); break
    case 'taper': only(step, ['do', 'scale', 'along'], where); check(number(step.scale, .01, 10) && (step.along === undefined || axis(step.along)), `${where}: taper needs a scale from 0.01 to 10.`); break
    default: throw new Error(`${where} should do one of cut, add, intersect, repeat, radial, mirror, bend, twist or taper.`)
  }
}

/** Throws a message that names the part and the setting to fix. */
export function checkBuild(build: unknown): asserts build is Build {
  check(plain(build) && Array.isArray(build.parts) && build.parts.length > 0, 'A model needs at least one part.')
  check(build.parts.length <= limits.parts, `A model can have up to ${limits.parts} parts. Split it into several models.`)
  const parts = build.parts as unknown[], seen = new Map<string, Part>()
  parts.forEach((part, i) => {
    check(plain(part) && typeof part.name === 'string' && part.name.trim() && part.name.length <= 80, `Part ${i + 1} needs a name of up to 80 characters.`)
    const where = `Part "${part.name}"`
    check(!seen.has(part.name), `Two parts are called "${part.name}". Give each part its own name.`)
    seen.set(part.name, part as unknown as Part)
    only(part, ['name', 'shape', 'steps', 'material', 'at', 'turn', 'parent', 'pivot'], where)
    checkShape(part.shape, where)
    check(part.steps === undefined || Array.isArray(part.steps) && part.steps.length <= limits.steps, `${where} can have up to ${limits.steps} steps.`)
    ;(part.steps as unknown[] | undefined)?.forEach((step, k) => checkStep(step, `${where}, step ${k + 1}`))
    for (const key of ['at', 'turn', 'pivot']) check(part[key] === undefined || tuple(part[key], 3), `${where}: ${key} should be three numbers.`)
    check(part.parent === undefined || typeof part.parent === 'string', `${where}: parent should be the name of another part.`)
    if (part.material !== undefined) {
      const m = part.material
      check(plain(m), `${where}: material should be an object.`)
      only(m, ['name', 'color', 'metalness', 'roughness', 'opacity', 'glow'], `${where} material`)
      check(m.color === undefined || typeof m.color === 'string' && /^#[a-f0-9]{6}$/i.test(m.color), `${where}: color should be #RRGGBB.`)
      check(m.name === undefined || typeof m.name === 'string' && m.name.length <= 80, `${where}: material name is too long.`)
      for (const key of ['metalness', 'roughness', 'opacity']) check(m[key] === undefined || number(m[key], 0, 1), `${where}: ${key} should be from 0 to 1.`)
      check(m.glow === undefined || number(m.glow, 0, 10), `${where}: glow should be from 0 to 10.`)
    }
  })
  for (const part of seen.values()) {
    const chain = new Set<string>()
    for (let up: Part | undefined = part; up; up = up.parent === undefined ? undefined : seen.get(up.parent)) {
      check(!chain.has(up.name), `Part "${part.name}" is its own parent.`)
      chain.add(up.name)
      check(up.parent === undefined || seen.has(up.parent), `Part "${up.name}" has a parent "${up.parent}" that is not in this model.`)
    }
  }
}
export function validBuild(build: unknown): build is Build {
  try { checkBuild(build); return true } catch { return false }
}

/** Something sensible to start from when a person adds a part or a cut. */
export function startShape(kind: ShapeKind, scale = 1): SolidShape {
  const n = (v: number) => Math.round(v * scale * 1000) / 1000
  const numbers = Object.fromEntries((shapeFields[kind] as Field[]).filter(f => !f.optional).map(f => [f.key, f.whole ? f.start : n(f.start)]))
  const p = (list: number[][]) => list.map(v => v.map(n))
  const extra = {
    box: { size: [n(1), n(1), n(1)] }, extrude: { outline: p([[-.5, -.5], [.5, -.5], [.5, 0], [0, 0], [0, .5], [-.5, .5]]) },
    lathe: { profile: p([[.3, 0], [.4, .3], [.22, .75], [.3, 1]]), smooth: true },
    tube: { path: p([[-.5, 0, 0], [0, .4, 0], [.5, 0, 0]]), smooth: true }, hull: { points: p([[-.5, 0, -.5], [.5, 0, -.5], [.5, 0, .5], [-.5, 0, .5], [0, .8, 0]]) },
  }[kind as 'box']
  return { kind, ...numbers, ...extra } as SolidShape
}
