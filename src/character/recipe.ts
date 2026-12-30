/** Everything needed to rebuild a character. Colors that the Material panel owns live on the project instead. */
export type Body = Record<typeof bodyKeys[number], number>
export type Hair = Record<typeof hairKeys[number], number> & { style: HairStyle }
export type Outfit = Record<typeof outfitKeys[number], number> & { top: Top, bottom: Bottom, shoes: Shoes }
export type Paint = Record<typeof paintKeys[number], number> & { eyes: string, lips: string, brows: string }
/** Recipes from before styles existed have none, and are lifelike. */
export type Recipe = { version: 1, style?: Style, body: Body, shape: Record<string, number>, hair: Hair, outfit: Outfit, paint: Paint }
/** Parts of a recipe to change. Anything left out keeps its value. */
export type Changes = { [K in 'body'|'shape'|'hair'|'outfit'|'paint']?: Partial<Recipe[K]> } & { style?: Style }

export const styles = ['anime', 'lifelike'] as const
export type Style = typeof styles[number]
export const bodyKeys = ['gender', 'age', 'muscle', 'weight', 'height', 'proportions', 'bust', 'african', 'asian', 'caucasian'] as const
export const hairStyles = ['none', 'buzz', 'short', 'slick', 'bob', 'long', 'ponytail', 'twintails', 'bun', 'afro'] as const
export const tops = ['none', 'tank', 'tee', 'longsleeve', 'sweater'] as const
export const bottoms = ['none', 'shorts', 'leggings', 'trousers', 'skirt', 'pleated'] as const
export const footwear = ['none', 'sneakers', 'boots'] as const
export type HairStyle = typeof hairStyles[number]
export type Top = typeof tops[number]
export type Bottom = typeof bottoms[number]
export type Shoes = typeof footwear[number]
const hairKeys = ['length', 'volume', 'wave', 'curl', 'fringe', 'part', 'density', 'thickness'] as const
const outfitKeys = ['sleeve', 'topLength', 'topEase', 'neckline', 'bottomLength', 'bottomEase', 'flare'] as const
const paintKeys = ['blush', 'lipStrength', 'browStrength', 'browWidth', 'freckles', 'liner', 'eyeshadow'] as const

export type Control = { key: string, name: string, min?: number, ends?: [string, string] }
const c = (key: string, name: string, ends?: [string, string], min = -1): Control => ({ key, name, ends, min })
export const bodyControls: Control[] = [
  c('gender', 'Build', ['Feminine', 'Masculine'], 0), c('height', 'Height', ['Shorter', 'Taller']), c('weight', 'Weight', ['Slim', 'Heavy'], 0),
  c('muscle', 'Muscle', ['Soft', 'Athletic'], 0), c('age', 'Age', ['20s', '80s'], 0), c('proportions', 'Proportions', ['Everyday', 'Idealized']),
  c('bust', 'Chest', ['Smaller', 'Fuller']),
]
export const ancestry: Control[] = [c('african', 'African', undefined, 0), c('asian', 'Asian', undefined, 0), c('caucasian', 'European', undefined, 0)]
export const shapeGroups: Record<string, Control[]> = {
  Proportions: [c('headSize', 'Head size'), c('neckLength', 'Neck length'), c('neckWidth', 'Neck width'), c('shoulders', 'Shoulders'),
    c('torsoLength', 'Torso length'), c('waist', 'Waist'), c('hips', 'Hips'), c('armLength', 'Arm length'), c('arms', 'Upper arms'),
    c('hands', 'Hand size'), c('legLength', 'Leg length'), c('thighs', 'Thighs'), c('calves', 'Calves'), c('feet', 'Foot size')],
  Head: [c('headWidth', 'Width'), c('faceFullness', 'Fullness'), c('forehead', 'Forehead'), c('cheekbones', 'Cheekbones'), c('cheeks', 'Cheeks'),
    c('jawWidth', 'Jaw width'), c('chinWidth', 'Chin width'), c('chinLength', 'Chin length'), c('chinForward', 'Chin forward')],
  Eyes: [c('eyeSize', 'Size'), c('eyeHeight', 'Openness'), c('eyeSpacing', 'Spacing'), c('eyeTilt', 'Tilt'), c('eyePosition', 'Position'),
    c('browHeight', 'Brow height'), c('browTilt', 'Brow tilt')],
  Nose: [c('noseLength', 'Length'), c('noseWidth', 'Width'), c('noseDepth', 'Depth'), c('noseBridge', 'Bridge'), c('noseTip', 'Tip width'),
    c('noseTurn', 'Tip angle'), c('nostrils', 'Nostrils'), c('nosePosition', 'Position')],
  Mouth: [c('mouthWidth', 'Width'), c('upperLip', 'Upper lip'), c('lowerLip', 'Lower lip'), c('cupidsBow', 'Cupid’s bow'),
    c('mouthCorners', 'Corners'), c('mouthPosition', 'Position')],
  Ears: [c('earSize', 'Size'), c('earAngle', 'Angle'), c('elfEars', 'Pointed', undefined, 0)],
}
export const faceShapes = ['round', 'oval', 'square', 'diamond', 'triangular', 'rectangular'].map(k => c('face-' + k, k[0].toUpperCase() + k.slice(1), undefined, 0))
export const hairControls: Control[] = [c('length', 'Length', ['Short', 'Long'], 0), c('volume', 'Volume', undefined, 0), c('wave', 'Wave', undefined, 0),
  c('curl', 'Curl', undefined, 0), c('fringe', 'Fringe', ['Swept', 'Full'], 0), c('part', 'Parting', ['Left', 'Right']),
  c('thickness', 'Lock width', undefined, 0), c('density', 'Density', undefined, 0)]
export const paintControls: Control[] = [c('browStrength', 'Brows', undefined, 0), c('browWidth', 'Brow width', undefined, 0), c('lipStrength', 'Lip color', undefined, 0),
  c('blush', 'Blush', undefined, 0), c('liner', 'Eyeliner', undefined, 0), c('eyeshadow', 'Eyeshadow', undefined, 0), c('freckles', 'Freckles', undefined, 0)]
export const topControls: Control[] = [c('sleeve', 'Sleeve length', undefined, 0), c('topLength', 'Length', ['Cropped', 'Long'], 0),
  c('topEase', 'Fit', ['Fitted', 'Oversized'], 0), c('neckline', 'Neckline', ['High', 'Low'], 0)]
export const bottomControls: Control[] = [c('bottomLength', 'Length', ['Short', 'Full'], 0), c('bottomEase', 'Fit', ['Fitted', 'Baggy'], 0), c('flare', 'Flare', undefined, 0)]

const shapeKeys = new Map([...Object.values(shapeGroups).flat(), ...faceShapes].map(v => [v.key, v.min!]))
const signed = new Set(['height', 'proportions', 'bust', 'part'])

export const defaults: Recipe = {
  version: 1,
  style: 'anime',
  body: { gender: 0, age: .05, muscle: .55, weight: .42, height: .1, proportions: .5, bust: 0, african: 1 / 3, asian: 1 / 3, caucasian: 1 / 3 },
  shape: {},
  hair: { style: 'long', length: .5, volume: .4, wave: .25, curl: 0, fringe: .35, part: -.3, density: .6, thickness: .45 },
  outfit: { top: 'tee', bottom: 'trousers', shoes: 'sneakers', sleeve: .3, topLength: .5, topEase: .35, neckline: .3, bottomLength: .95, bottomEase: .3, flare: .1 },
  paint: { eyes: '#6b4a2f', lips: '#b5505a', brows: '#3a2a22', blush: .3, lipStrength: .45, browStrength: .8, browWidth: .5, freckles: 0, liner: .3, eyeshadow: 0 },
}

/** Applies changes and keeps every number inside its slider's range. */
export function merge(recipe: Recipe, changes: Changes): Recipe {
  const next = { ...recipe }
  if (changes.style) next.style = changes.style
  for (const key of ['body', 'shape', 'hair', 'outfit', 'paint'] as const)
    if (changes[key]) Object.assign(next, { [key]: { ...recipe[key], ...changes[key] } })
  for (const [key, group] of Object.entries(next)) {
    if (typeof group !== 'object') continue
    for (const [name, value] of Object.entries(group)) {
      if (typeof value !== 'number') continue
      const min = key === 'shape' ? shapeKeys.get(name) ?? 0 : signed.has(name) ? -1 : 0
      if (value < min || value > 1) Object.assign(next, { [key]: { ...next[key as 'body'], [name]: Math.min(1, Math.max(min, value)) } })
    }
  }
  return next
}

export function validRecipe(value: unknown): value is Recipe {
  const recipe = value as Recipe
  if (recipe?.version !== 1) return false
  const numbers = (group: object, keys: readonly string[]) => !!group && typeof group === 'object' && keys.every(key => {
    const n = (group as Record<string, unknown>)[key]
    return typeof n === 'number' && n >= (signed.has(key) ? -1 : 0) && n <= 1
  })
  const color = (v: unknown) => typeof v === 'string' && /^#[\da-f]{6}$/i.test(v)
  const { body, shape, hair, outfit, paint } = recipe
  return (recipe.style === undefined || styles.includes(recipe.style)) && numbers(body, bodyKeys) && numbers(hair, hairKeys) && numbers(outfit, outfitKeys) && numbers(paint, paintKeys)
    && hairStyles.includes(hair.style) && tops.includes(outfit.top) && bottoms.includes(outfit.bottom) && footwear.includes(outfit.shoes)
    && color(paint.eyes) && color(paint.lips) && color(paint.brows)
    && !!shape && typeof shape === 'object' && Object.entries(shape).every(([key, n]) =>
      shapeKeys.has(key) && typeof n === 'number' && n >= shapeKeys.get(key)! && n <= 1)
}

/** Expands the sliders into weights for the packed shape targets. */
export function settings(body: Body, shape: Record<string, number>) {
  const result: [string, number][] = [['smooth', 1]]
  const three = (v: number) => ({ min: Math.max(0, 1 - 2 * v), average: 1 - Math.abs(2 * v - 1), max: Math.max(0, 2 * v - 1) })
  const muscle = three(body.muscle), weight = three(body.weight)
  const total = body.african + body.asian + body.caucasian
  for (const [gender, g] of [['female', 1 - body.gender], ['male', body.gender]] as const) {
    if (!g) continue
    for (const [age, a] of [['young', 1 - body.age], ['old', body.age]] as const) {
      for (const race of ['african', 'asian', 'caucasian'] as const) result.push([`${race}-${gender}-${age}`, g * a * (total ? body[race] / total : 1 / 3)])
      for (const [m, mw] of Object.entries(muscle)) for (const [w, ww] of Object.entries(weight))
        result.push([`${gender}-${age}-${m}muscle-${w}weight`, g * a * mw * ww])
    }
    result.push([`${gender}-${body.height < 0 ? 'min' : 'max'}height`, g * Math.abs(body.height) * .6])
    result.push([`${gender}-${body.proportions < 0 ? 'uncommon' : 'ideal'}`, g * Math.abs(body.proportions)])
  }
  result.push([body.bust < 0 ? 'mincup' : 'maxcup', Math.abs(body.bust) * (1 - body.gender) * .6])
  for (const [key, amount] of Object.entries(shape)) result.push(shapeKeys.get(key) === 0 ? [key, amount] : [key + (amount < 0 ? '-' : '+'), Math.abs(amount)])
  return result
}

export const colorSlots = ['Skin', 'Hair', 'Top', 'Bottom', 'Shoes', 'Soles'] as const
const groups = { body: [...bodyControls, ...ancestry], shape: [...Object.values(shapeGroups).flat(), ...faceShapes], hair: hairControls, outfit: [...topControls, ...bottomControls], paint: paintControls }
const kinds: Record<string, Record<string, readonly string[]>> = { hair: { style: hairStyles }, outfit: { top: tops, bottom: bottoms, shoes: footwear } }

/** Every setting with its range, for agents. */
export function characterOptions() {
  return { style: styles, ...Object.fromEntries(Object.entries(groups).map(([group, controls]) => [group, {
    ...kinds[group], ...(group === 'paint' && { eyes: '#RRGGBB', lips: '#RRGGBB', brows: '#RRGGBB' }),
    ...Object.fromEntries(controls.map(({ key, name, min = 0, ends }) => [key, `${min} to 1, ${name}${ends ? `, ${ends[0]} to ${ends[1]}` : ''}`])),
  }])) }
}
/** Throws a message that names the first setting that doesn't exist or doesn't fit. */
export function checkChanges(changes: Record<string, unknown>) {
  for (const [group, values] of Object.entries(changes)) {
    if (group === 'style') {
      if (!styles.includes(values as Style)) throw new Error(`style can't be ${JSON.stringify(values)}. See list_character_options.`)
      continue
    }
    for (const [key, value] of Object.entries(values as object)) {
      const control = groups[group as keyof typeof groups]?.find(c => c.key === key), choices = kinds[group]?.[key]
      const fits = control ? typeof value === 'number' && value >= control.min! && value <= 1 : choices ? choices.includes(value as string)
        : group === 'paint' && ['eyes', 'lips', 'brows'].includes(key) && typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)
      if (!fits) throw new Error(`${group}.${key} can't be ${JSON.stringify(value)}. See list_character_options.`)
    }
  }
}
