import type { Parameter, Values } from './keyforms'

export type Corrections = Partial<Record<'left' | 'right' | 'up' | 'down', [number, number]>>

const validPixel = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 10000

export function validCorrections(value: unknown): value is Corrections {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([side, offset]) =>
      ['left', 'right', 'up', 'down'].includes(side) && Array.isArray(offset) &&
      offset.length === 2 && validPixel(offset[0]) && validPixel(offset[1]))
}

const neutral = [0, 0] as const

// Native rigs use ±30 by convention. Respect asymmetric control ranges when
// provided, so a reduced range can still reach the full authored correction.
function weight(angle: number, range?: Parameter) {
  const end = range ? (angle < 0 ? -range.min : range.max) : 30
  const t = end > 0 ? Math.min(1, Math.abs(angle) / end) : 0
  return t * t * (3 - 2 * t)
}

/** Add independent yaw and pitch corrections in PSD pixels (+X right, +Y down). */
export function correctionAt(offsets: Corrections | undefined, values: Values, parameters: Parameter[]): readonly [number, number] {
  if (!offsets) return neutral
  const x = values.ParamAngleX ?? 0, y = values.ParamAngleY ?? 0
  const yaw = (x < 0 ? offsets.left : offsets.right) ?? neutral
  const pitch = (y < 0 ? offsets.down : offsets.up) ?? neutral
  const a = weight(x, parameters.find(p => p.id === 'ParamAngleX'))
  const b = weight(y, parameters.find(p => p.id === 'ParamAngleY'))
  return [a * yaw[0] + b * pitch[0], a * yaw[1] + b * pitch[1]]
}
