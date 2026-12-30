import type { Surface } from './surface'

export const groups = ['Metal', 'Paint and plastic', 'Glass and gems', 'Fabric and leather', 'Wood and stone', 'Skin and nature'] as const
export type Preset = Surface & { group: typeof groups[number] }
const preset = (group: Preset['group'], name: string, color: string, metalness: number, roughness: number, more: Partial<Surface> = {}): Preset => ({ group, name, color, metalness, roughness, ...more })

/** The pictures of these are in presets.webp, in this order. Run `npm run swatches` after a change. */
export const presets: Preset[] = [
  preset('Metal', 'Titanium', '#c5ccd6', .86, .26),
  preset('Metal', 'Graphite', '#34363f', .65, .39),
  preset('Metal', 'Copper', '#df885a', .93, .28),
  preset('Metal', 'Gold', '#ffc356', 1, .18),
  preset('Metal', 'Chrome', '#dfe3e8', 1, .04),
  preset('Metal', 'Brushed steel', '#c3c6cb', 1, .42, { anisotropy: .75, pattern: { kind: 'brushed' } }),
  preset('Metal', 'Hammered brass', '#d8a651', 1, .3, { pattern: { kind: 'hammered' }, repeat: 2 }),
  preset('Metal', 'Worn steel', '#a9adb5', 1, .55, { pattern: { kind: 'scratched', variation: .7 }, repeat: 2 }),
  preset('Metal', 'Rusty iron', '#ffffff', 1, .92, { pattern: { kind: 'rust', variation: .6 }, repeat: 2 }),
  preset('Paint and plastic', 'Porcelain', '#e8e9eb', .06, .29),
  preset('Paint and plastic', 'Iris', '#8958ef', .28, .23),
  preset('Paint and plastic', 'Lagoon', '#27989d', .48, .16),
  preset('Paint and plastic', 'Glossy plastic', '#d8342f', 0, .18),
  preset('Paint and plastic', 'Matte rubber', '#25262b', 0, .82),
  preset('Paint and plastic', 'Car paint', '#a10f1d', .55, .42, { clearcoat: 1, clearcoatRoughness: .03, pattern: { kind: 'flakes', variation: .8 }, repeat: 1.5, relief: 1.6 }),
  preset('Paint and plastic', 'Carbon fiber', '#ffffff', .15, .5, { clearcoat: 1, clearcoatRoughness: .05, pattern: { kind: 'carbon' }, repeat: 2 }),
  preset('Paint and plastic', 'Pearl', '#e6d9dc', .45, .26, { iridescence: 1, iridescenceThickness: 380, clearcoat: .7, clearcoatRoughness: .12, sheen: .4, sheenColor: '#ffd9ec', sheenRoughness: .4 }),
  preset('Glass and gems', 'Glass', '#ffffff', 0, .02, { transmission: 1, thickness: .4, ior: 1.5 }),
  preset('Glass and gems', 'Frosted glass', '#eaf4f6', 0, .42, { transmission: 1, thickness: .5, ior: 1.45 }),
  preset('Glass and gems', 'Emerald', '#d6ffe9', 0, .04, { transmission: 1, thickness: 1.2, ior: 1.58, depthColor: '#4fd897', clearcoat: .5 }),
  preset('Glass and gems', 'Soap film', '#ffffff', 0, .02, { transmission: 1, thickness: 0, ior: 1.3, iridescence: 1, iridescenceThickness: 520 }),
  preset('Glass and gems', 'Neon', '#101018', 0, .4, { emissive: '#47e3ff', glow: 2.4 }),
  preset('Fabric and leather', 'Leather', '#5b3423', 0, .62, { pattern: { kind: 'leather' }, repeat: 1.5, clearcoat: .15, clearcoatRoughness: .45 }),
  preset('Fabric and leather', 'Quilted leather', '#1d1d22', 0, .5, { pattern: { kind: 'quilted' }, repeat: 1 }),
  preset('Fabric and leather', 'Linen', '#cfc2a8', 0, .95, { pattern: { kind: 'linen' }, sheen: .3, sheenColor: '#ffffff', sheenRoughness: .7 }),
  preset('Fabric and leather', 'Denim', '#ffffff', 0, .95, { pattern: { kind: 'denim' }, sheen: .25, sheenColor: '#aebfdf', sheenRoughness: .6 }),
  preset('Fabric and leather', 'Knit wool', '#b04a45', 0, 1, { pattern: { kind: 'knit' }, sheen: .6, sheenColor: '#ffb8a8', sheenRoughness: .6 }),
  preset('Fabric and leather', 'Velvet', '#4b1230', 0, .95, { sheen: 1, sheenColor: '#ff7fb4', sheenRoughness: .3 }),
  preset('Fabric and leather', 'Satin', '#3a5fa8', .1, .38, { anisotropy: .6, sheen: .7, sheenColor: '#bcd3ff', sheenRoughness: .35 }),
  preset('Wood and stone', 'Oak', '#ffffff', 0, .7, { pattern: { kind: 'wood', colors: ['#b98a58', '#6f4727'] } }),
  preset('Wood and stone', 'Lacquered walnut', '#ffffff', 0, .6, { pattern: { kind: 'wood', seed: 4, variation: .7, colors: ['#6d452b', '#2c1a10'] }, clearcoat: 1, clearcoatRoughness: .06 }),
  preset('Wood and stone', 'Marble', '#ffffff', 0, .16, { pattern: { kind: 'marble' }, clearcoat: .3 }),
  preset('Wood and stone', 'Terrazzo', '#ffffff', 0, .3, { pattern: { kind: 'terrazzo' } }),
  preset('Wood and stone', 'Concrete', '#ffffff', 0, .92, { pattern: { kind: 'concrete' } }),
  preset('Wood and stone', 'Rock', '#ffffff', 0, .95, { pattern: { kind: 'rock' } }),
  preset('Wood and stone', 'Brick', '#ffffff', 0, .95, { pattern: { kind: 'brick' } }),
  preset('Wood and stone', 'Glazed tiles', '#ffffff', 0, .7, { pattern: { kind: 'tiles', colors: ['#2f7d86', '#c9cdc8'] }, clearcoat: .4 }),
  preset('Skin and nature', 'Skin', '#c98d6c', 0, .5, { pattern: { kind: 'pores' }, repeat: 2, sheen: .25, sheenColor: '#ff9c80', sheenRoughness: .5 }),
  preset('Skin and nature', 'Dragon scales', '#ffffff', .25, .5, { pattern: { kind: 'scales' }, iridescence: .35, iridescenceThickness: 480 }),
  preset('Skin and nature', 'Water', '#e6f7ff', 0, .03, { transmission: 1, thickness: 1, ior: 1.33, depthColor: '#9be2f2' }),
]
export const surfaceOf = ({ group: _, ...surface }: Preset): Surface => surface
