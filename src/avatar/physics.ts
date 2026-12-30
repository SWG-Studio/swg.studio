// Local physics3 preview. Distances are in the rig's normalization space,
// input angles in degrees and output twists in radians.
type Axis = 'x' | 'y' | 'angle'
type Signal = Record<Axis, number>
type Force = { x: number, y: number }
type Values = Record<string, number>
type Data = Record<string, unknown>

function invalid(): never { throw new Error('Invalid or unsupported physics3 settings.') }
function object(v: unknown): Data {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Data : invalid()
}
function list(v: unknown) {
  if (!Array.isArray(v) || v.length > 256) invalid()
  return v.map(object)
}
function number(v: unknown, min = -1e6, max = 1e6): number {
  return typeof v === 'number' && v >= min && v <= max ? v : invalid()
}
function parameter(v: unknown) {
  const { Id, Target } = object(v)
  if (Target !== undefined && Target !== 'Parameter') invalid()
  if (typeof Id !== 'string' || !Id.length || Id.length > 256 || Object.hasOwn(Object.prototype, Id)) invalid()
  return Id
}
function axis(v: unknown) {
  const channel: Axis = v === 'X' ? 'x' : v === 'Y' ? 'y' : v === 'Angle' ? 'angle' : invalid()
  return channel
}
function clamp(v: number) { return Math.min(1, Math.max(-1, v)) }
function value(values: Values, id: string) {
  return Object.hasOwn(values, id) && Number.isFinite(values[id]) ? values[id] : 0
}

function suspension(def: Data, rate: number) {
  const normalization = object(def.Normalization)
  const position = object(normalization.Position)
  const inputs = list(def.Input).map(input => {
    const id = parameter(input.Source)
    const key = axis(input.Type)
    const range = key === 'angle' ? object(normalization.Angle) : position
    const gain = number(input.Weight, 0, 100) / 100 * (input.Reflect ? 1 : -1)
    // The source parameter limits live outside physics3. These are the
    // symmetric head/body controls used by the importer. Other inputs use ±1.
    const extent = /^ParamAngle[XYZ]$/.test(id) ? 30 : /^ParamBodyAngle[XYZ]$/.test(id) ? 10 : 1
    return { id, key, extent, gain: key === 'angle' ? gain * Math.PI / 180 : gain,
      min: number(range.Minimum), mid: number(range.Default), max: number(range.Maximum) }
  })
  const links = list(def.Vertices).slice(1).map(vertex => ({
    length: number(vertex.Radius, 1e-9),
    force: (30 * number(vertex.Delay, 0) / rate) ** 2,
    acceleration: number(vertex.Acceleration, 0),
    mobility: number(vertex.Mobility, 0, 1),
    x: 0, y: 0, vx: 0, vy: 0,
    displacement: { x: 0, y: 0, angle: 0 },
  }))
  const outputs = list(def.Output).map(output => {
    const index = number(output.VertexIndex, 1, links.length)
    if (!Number.isInteger(index)) invalid()
    return { id: parameter(output.Destination), key: axis(output.Type), link: links[index - 1],
      gain: number(output.Scale) * (output.Reflect ? -1 : 1),
      weight: number(output.Weight, 0, 100) / 100, previous: 0, current: 0 }
  })
  return { inputs, links, outputs, tilt: 0, threshold: Math.abs(number(position.Maximum)) * .001,
    start: { x: 0, y: 0, angle: 0 }, end: { x: 0, y: 0, angle: 0 } }
}

type Suspension = ReturnType<typeof suspension>

function readInputs(group: Suspension, values: Values) {
  const pose: Signal = group.end
  pose.x = pose.y = pose.angle = 0
  for (const input of group.inputs) {
    const normalized = clamp(value(values, input.id) / input.extent)
    const span = normalized < 0 ? input.mid - input.min : input.max - input.mid
    pose[input.key] += (input.mid + normalized * span) * input.gain
  }
}

function integrate(group: Suspension, t: number, gravity: Force, wind: Force, settle: boolean) {
  const {start, end} = group
  const x = start.x + (end.x - start.x) * t
  const y = start.y + (end.y - start.y) * t
  const angle = start.angle + (end.angle - start.angle) * t
  const c = Math.cos(angle), s = Math.sin(angle)
  // Both vertical corrections in this rig use the already-turned X.
  let px = x * c + y * s, py = y * c - px * s
  const gx = gravity.x * c - gravity.y * s, gy = -gravity.x * s - gravity.y * c
  const slip = (group.tilt - angle) / 5
  const cos = Math.cos(slip), sin = Math.sin(slip)
  group.tilt = angle
  let parentAngle = 0
  for (const link of group.links) {
    const dx = link.x - px, dy = link.y - py
    const fx = gx * link.acceleration + wind.x, fy = gy * link.acceleration + wind.y
    const turnedX = dx * cos - dy * sin
    const tx = settle ? fx : turnedX + link.vx + link.force * fx
    let ty = settle ? fy : turnedX * sin + dy * cos + link.vy + link.force * fy
    if (tx === 0 && ty === 0) ty = 1
    const scale = link.length / Math.hypot(tx, ty)
    let nx = px + tx * scale
    const ny = py + ty * scale
    if (Math.abs(nx) < group.threshold) nx = 0
    link.vx = settle ? 0 : (nx - link.x) * link.mobility
    link.vy = settle ? 0 : (ny - link.y) * link.mobility
    link.x = nx
    link.y = ny
    const heading = Math.atan2(px - nx, ny - py)
    const twist = heading - parentAngle
    link.displacement.x = nx - px
    link.displacement.y = ny - py
    link.displacement.angle = Math.atan2(Math.sin(twist), Math.cos(twist))
    parentAngle = heading
    px = nx
    py = ny
  }
  for (const output of group.outputs) {
    const sample = output.link.displacement[output.key] * output.gain
    output.previous = settle ? sample : output.current
    output.current = sample
  }
}

export class AvatarPhysics {
  private readonly groups: Suspension[]
  readonly outputIds: ReadonlySet<string>
  private readonly rate: number
  private readonly gravity: Force
  private readonly wind: Force
  private lastTime?: number
  private phase = 0

  constructor(settings: unknown) {
    const data = object(settings ?? { PhysicsSettings: [] })
    if (data.Version !== undefined && data.Version !== 3) invalid()
    const meta = object(data.Meta ?? {})
    const forces = object(meta.EffectiveForces ?? {})
    const gravity = object(forces.Gravity ?? { X: 0, Y: -1 })
    const wind = object(forces.Wind ?? { X: 0, Y: 0 })
    this.gravity = { x: number(gravity.X), y: number(gravity.Y) }
    this.wind = { x: number(wind.X), y: number(wind.Y) }
    this.rate = number(meta.Fps ?? 60, 1, 240)
    this.groups = list(data.PhysicsSettings).map(def => suspension(def, this.rate))
    this.outputIds = new Set(this.groups.flatMap(group => group.outputs.map(output => output.id)))
  }

  reset(): void {
    this.lastTime = undefined
    this.phase = 0
  }

  /** Supply a fresh primary pose at an absolute time. A seek starts at equilibrium. */
  apply(values: Values, seconds: number): void {
    if (!Number.isFinite(seconds)) throw new Error('Expected a finite avatar sample time.')
    const elapsed = this.lastTime === undefined ? 0 : seconds - this.lastTime
    const settle = this.lastTime === undefined || elapsed < 0 || elapsed > 1
    this.lastTime = seconds
    const ticks = settle ? 0 : elapsed * this.rate
    const total = settle ? 0 : ticks + this.phase
    const steps = Math.floor(total + 1e-9)
    // Interpolate input at fixed simulation boundaries, independent of display FPS.
    // Collect all inputs first so one group cannot overwrite another's driver.
    for (const group of this.groups) readInputs(group, values)
    for (const group of this.groups) {
      if (settle) {
        Object.assign(group.start, group.end)
        integrate(group, 1, this.gravity, this.wind, true)
      }
      for (let i = 1; i <= steps; i++) {
        integrate(group, Math.min(1, (i - this.phase) / ticks), this.gravity, this.wind, false)
      }
      Object.assign(group.start, group.end)
    }
    this.phase = Math.max(0, total - steps)
    // Interpolate two complete ticks, introducing one fixed step of latency.
    for (const group of this.groups) for (const output of group.outputs) {
      const motion = clamp(output.previous + (output.current - output.previous) * this.phase)
      const base = value(values, output.id)
      values[output.id] = output.weight === 1 ? motion : base + (motion - base) * output.weight
    }
  }
}
