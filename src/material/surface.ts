// What a material is made of. Anything that is left out keeps the value that came with the model.

/** Settings that go from one number to another, with their usual value and their name in the panel. */
export const settings = {
  clearcoat: { min: 0, max: 1, usual: 0, name: 'Coat', about: 'A clear layer on top, like car paint or varnish' },
  clearcoatRoughness: { min: 0, max: 1, usual: 0, name: 'Coat roughness', about: 'How blurry the reflections in the coat are' },
  sheen: { min: 0, max: 1, usual: 0, name: 'Sheen', about: 'Soft light at the edges, like velvet' },
  sheenRoughness: { min: 0, max: 1, usual: .5, name: 'Sheen spread', about: 'How far the sheen reaches from the edge' },
  transmission: { min: 0, max: 1, usual: 0, name: 'See-through', about: 'Light passes through and bends, like glass or water' },
  ior: { min: 1, max: 2.333, usual: 1.5, name: 'Refraction', about: 'Water is 1.33, glass 1.5 and diamond 2.33' },
  thickness: { min: 0, max: 5, usual: 0, name: 'Thickness', about: 'How much material light goes through, in meters' },
  iridescence: { min: 0, max: 1, usual: 0, name: 'Rainbow film', about: 'Colors that change with the angle, like a soap bubble' },
  iridescenceThickness: { min: 100, max: 1000, usual: 400, name: 'Film thickness', about: 'In nanometers. It decides which colors show.' },
  anisotropy: { min: 0, max: 1, usual: 0, name: 'Stretch', about: 'Stretches highlights, like brushed metal or hair' },
  anisotropyRotation: { min: 0, max: 360, usual: 0, name: 'Stretch angle', about: 'In degrees' },
  specularIntensity: { min: 0, max: 1, usual: 1, name: 'Reflection', about: 'How strongly surfaces that are not metal reflect' },
  glow: { min: 0, max: 10, usual: 0, name: 'Glow', about: 'Light the surface gives off' },
  opacity: { min: 0, max: 1, usual: 1, name: 'Opacity', about: 'Fades the whole surface, including its reflections' },
  relief: { min: 0, max: 3, usual: 1, name: 'Relief', about: 'How deep the bumps look' },
  occlusion: { min: 0, max: 1, usual: 1, name: 'Crevice shadow', about: 'Darkens the gaps in the texture' },
  repeat: { min: .1, max: 40, usual: 1, name: 'Repeat', about: 'How often the texture repeats' },
  turn: { min: 0, max: 360, usual: 0, name: 'Turn', about: 'Turns the texture, in degrees' },
} as const
export type Setting = keyof typeof settings
export const settingKeys = Object.keys(settings) as Setting[]
export const tints = ['sheenColor', 'depthColor', 'emissive'] as const
export type Tint = typeof tints[number]

export const patterns = {
  brushed: { name: 'Brushed metal' }, scratched: { name: 'Scratched' }, hammered: { name: 'Hammered' },
  rust: { name: 'Rust', colors: ['#b9bcc2', '#8a4526'] },
  flakes: { name: 'Metallic flakes' }, leather: { name: 'Leather' }, pores: { name: 'Skin pores' },
  scales: { name: 'Scales', colors: ['#5f7f4a', '#27351f'] },
  linen: { name: 'Linen' }, denim: { name: 'Denim', colors: ['#2c4168', '#b8c2d2'] }, knit: { name: 'Knit' }, quilted: { name: 'Quilted' },
  carbon: { name: 'Carbon fiber', colors: ['#17181b', '#3a3c42'] },
  wood: { name: 'Wood', colors: ['#a8754a', '#5e3a20'] }, marble: { name: 'Marble', colors: ['#eceae6', '#6f7078'] },
  terrazzo: { name: 'Terrazzo', colors: ['#e2ddd4', '#a5684f'] }, concrete: { name: 'Concrete', colors: ['#a3a19c', '#75736f'] },
  rock: { name: 'Rock', colors: ['#86807a', '#4a4642'] }, tiles: { name: 'Tiles', colors: ['#dfe5e6', '#8d9292'] }, brick: { name: 'Brick', colors: ['#97513c', '#b9b0a4'] },
} as const satisfies Record<string, { name: string, colors?: readonly [string, string] }>
export type PatternKind = keyof typeof patterns
export const colorsOf = (kind: PatternKind) => (patterns[kind] as { colors?: readonly [string, string] }).colors
/** A texture that the editor draws itself. It repeats without a seam. */
export type Pattern = { kind: PatternKind, seed?: number, variation?: number, colors?: [string, string], plain?: boolean }
/** Textures that are worked out from one picture. */
export type Photo = { image: string, seamless?: boolean, even?: number, gloss?: number }
/** Textures from files, by the id of their picture. Packed holds shadow, roughness and metal in red, green and blue. */
export const mapNames = { color: 'Color', normal: 'Normal', roughness: 'Roughness', metalness: 'Metallic', occlusion: 'Occlusion', packed: 'Packed ORM', emissive: 'Glow' } as const
export type MapName = keyof typeof mapNames
export type Maps = Partial<Record<MapName, string>>

export type Surface = { name: string, color: string, metalness: number, roughness: number } & Partial<Record<Setting, number>> & Partial<Record<Tint, string>> & {
  pattern?: Pattern, photo?: Photo, maps?: Maps
  /** Box wraps the texture around the shape from six sides instead of using the model's layout. */
  mapping?: 'uv' | 'box'
  /** False hides the textures and effects that came with the model. */
  own?: boolean
}
/** A picture that materials and lighting use. It lives in the project once, under an id. */
export type Picture = { name: string, data: string }
export type Pictures = Record<string, Picture>

const isColor = (v: unknown) => typeof v === 'string' && /^#[\da-f]{6}$/i.test(v)
const within = (v: unknown, min: number, max: number) => typeof v === 'number' && v >= min && v <= max
const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const optional = (v: unknown, test: (v: unknown) => boolean) => v === undefined || test(v)
const isId = (v: unknown) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v)

/** Says what is wrong with the optional parts of a material. */
export function faultOf(surface: object): string | undefined {
  const s = surface as Record<string, unknown>
  for (const key of settingKeys) {
    const { min, max } = settings[key]
    if (!optional(s[key], v => within(v, min, max))) return `${key} goes from ${min} to ${max}.`
  }
  for (const key of tints) if (!optional(s[key], isColor)) return `${key} should be a color such as #8040c0.`
  if (!optional(s.own, v => typeof v === 'boolean')) return 'own should be true or false.'
  if (!optional(s.mapping, v => v === 'uv' || v === 'box')) return 'mapping should be uv or box.'
  const { pattern, photo, maps } = s
  if (pattern !== undefined) {
    if (!plain(pattern) || typeof pattern.kind !== 'string' || !Object.hasOwn(patterns, pattern.kind)) return `The pattern kind should be one of ${Object.keys(patterns).join(', ')}.`
    if (!optional(pattern.seed, v => Number.isInteger(v) && within(v, 0, 9999)) || !optional(pattern.variation, v => within(v, 0, 1))
      || !optional(pattern.plain, v => typeof v === 'boolean') || !optional(pattern.colors, v => Array.isArray(v) && v.length === 2 && v.every(isColor))) return 'A pattern takes a whole seed from 0 to 9999, a variation from 0 to 1 and two colors.'
  }
  if (photo !== undefined && (!plain(photo) || !isId(photo.image) || !optional(photo.seamless, v => typeof v === 'boolean')
    || !optional(photo.even, v => within(v, 0, 1)) || !optional(photo.gloss, v => within(v, 0, 1)))) return 'The photo settings are not valid.'
  if (maps !== undefined && (!plain(maps) || !Object.entries(maps).every(([key, v]) => Object.hasOwn(mapNames, key) && optional(v, isId)))) return 'The texture maps are not valid.'
}
export function validPicture(p: unknown): p is Picture {
  return plain(p) && typeof p.name === 'string' && p.name.length <= 200 && typeof p.data === 'string'
    && /^data:image\/(png|jpeg|webp|vnd\.radiance);base64,[A-Za-z0-9+/=]+$/.test(p.data)
}
/** The pictures a material needs. */
export function picturesOf({ photo, maps }: Pick<Surface, 'photo' | 'maps'>) {
  return [photo?.image, ...Object.values(maps ?? {})].filter(id => id !== undefined)
}
/** A copy without settings that were cleared. */
export function tidy<S extends Surface>(surface: S): S {
  const next = Object.fromEntries(Object.entries(surface).filter(([, v]) => v !== undefined)) as S
  if (next.maps) {
    next.maps = Object.fromEntries(Object.entries(next.maps).filter(([, v]) => v !== undefined))
    if (!Object.keys(next.maps).length) delete next.maps
  }
  return next
}
/** The changes that turn one whole material into another. */
export function become(from: Surface, to: Surface): Partial<Surface> {
  return { ...Object.fromEntries(Object.keys(from).map(key => [key, undefined])), ...to }
}
