import type { Item, Model } from '../project'
import type { Slot } from './character'
import { shade } from './paint'
import { bodyControls, defaults, faceShapes, merge, shapeGroups, type Changes, type Recipe } from './recipe'

export type Palette = Partial<Record<Slot, string>>

// The first seven hair colors are natural ones. Brows choose from those.
export const skinTones = ['#fde9dc', '#f8dccb', '#f1c9ae', '#e3ae90', '#d4986f', '#b97a52', '#9d6240', '#7c4829', '#5a331f', '#3d2316']
export const hairColors = ['#1d1a22', '#3a241a', '#6b3f2a', '#9a5a34', '#d9a55c', '#f2d9a0', '#eeeaf2', '#9a9ca8', '#b23a3a', '#f08a3c', '#f29bbd', '#d977a8',
  '#8c6fe0', '#4a5fd0', '#58b8e8', '#3fb6a8', '#7cc46a']
export const eyeColors = ['#5a3a26', '#8a5a2e', '#c98a2c', '#5f9a4a', '#2f9c8f', '#3f8fd0', '#5a6fd8', '#8a5fd0', '#d05a8a', '#c0443c', '#8f98a8']
export const fabricColors = ['#f6f3ee', '#22232b', '#7a7f8c', '#39465e', '#3f6fb0', '#3f8a78', '#c2504a', '#f08a4a', '#f2c84a', '#f2a7b8', '#8a6fd0', '#8a6a4f']

// Clothes that go together, for Shuffle.
const outfits: Changes['outfit'][] = [
  { top: 'sweater', topEase: .6, sleeve: 1, topLength: .35, bottom: 'pleated', bottomLength: .2, flare: .5 },
  { top: 'tank', neckline: .45, topLength: .4, topEase: .05, bottom: 'skirt', bottomLength: .55, flare: .55 },
  { top: 'tank', topLength: .15, bottom: 'pleated', bottomLength: .12, flare: .55, shoes: 'boots' },
  { top: 'tank', topEase: .05, topLength: .25, bottom: 'leggings', bottomLength: .9 },
  { top: 'tee', topEase: .65, sleeve: .42, topLength: .6, bottomEase: .55 },
]

/** Stands the arms down from the open pose the mesh was modeled in. */
export function relaxed(model: Model): [string, Item][] {
  const turns: Record<string, [number, number, number]> = {
    upperarm_l: [4, 0, -33], upperarm_r: [4, 0, 33], lowerarm_l: [-10, 0, -6], lowerarm_r: [-10, 0, 6], clavicle_l: [0, 0, -3], clavicle_r: [0, 0, 3],
    thigh_l: [0, 0, -3], thigh_r: [0, 0, 3], foot_l: [0, 0, 3], foot_r: [0, 0, -3],
  }
  return model.entries.flatMap(e => turns[e.object.name] ? [[e.id, { ...e.initial, rotation: turns[e.object.name] }]] : [])
}

/** Another look for a character. Values cluster near the middle so faces keep their charm. */
export function surprise(): { recipe: Recipe, palette: Palette } {
  const pick = <V>(list: readonly V[]) => list[Math.floor(Math.random() * list.length)]
  const near = (spread: number) => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5 * spread
  const hair = pick(hairColors), masculine = Math.random() < .35
  const shares = [Math.random() ** 2, Math.random() ** 2, Math.random() ** 2]
  const shape = Object.fromEntries(Object.entries(shapeGroups).flatMap(([group, list]) => list.filter(c => c.min! < 0).map(c => [c.key, near(group === 'Proportions' ? .3 : .45)])))
  const face = pick(faceShapes), top = pick(fabricColors)
  const recipe = merge(defaults, {
    body: { ...Object.fromEntries(bodyControls.map(c => [c.key, c.min ? near(.5) : .5 + near(.3)])), gender: masculine ? .9 + Math.random() * .1 : Math.random() * .1,
      age: Math.random() * .15, african: shares[0], asian: shares[1], caucasian: shares[2] },
    shape: { ...shape, mouthCorners: .3 + Math.random() * .4, [face.key]: Math.random() * .4, elfEars: Math.random() < .2 ? .5 + Math.random() * .5 : 0 },
    hair: { style: pick(masculine ? ['short', 'short', 'slick', 'afro', 'bob'] as const : ['bob', 'long', 'long', 'ponytail', 'twintails', 'bun', 'short'] as const),
      length: .2 + Math.random() * .7, wave: Math.random() * .6, volume: .3 + Math.random() * .4, part: near(1), fringe: .35 + Math.random() * .5 },
    outfit: masculine ? { bottom: pick(['trousers', 'shorts'] as const), top: pick(['tee', 'sweater', 'longsleeve'] as const) } : pick(outfits),
    // Brows a shade darker than the hair read better than black ones under bright hair.
    paint: { liner: .2 + Math.random() * .6, lipStrength: .2 + Math.random() * .35, eyes: pick(eyeColors), brows: shade(hair, .72), freckles: Math.random() < .15 ? Math.random() * .6 : 0,
      ...(masculine ? { lipStrength: 0, liner: 0, blush: .05 } : { blush: .3 + Math.random() * .3 }) },
  })
  return { recipe, palette: { Skin: pick(skinTones.slice(0, 8)), Hair: hair, Top: top, Bottom: Math.random() < .3 ? top : pick(fabricColors), Shoes: pick(fabricColors) } }
}
