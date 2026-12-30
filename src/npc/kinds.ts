import type { Block } from '../swgImport'

const stem = (path: string) => path.toLowerCase().split(/[\\/]/).pop()!.replace(/\.(sat|lmg|skt)$/, '')

// The client stores both wearables and actors directly under appearance/.
// Some hats and helmets even have an animation binding for a face skeleton.
const garment = /(?:^|_)(?:apron|armor|arm_band|backpack|bag|bandolier|bangs|beard|belt|bicep|bikini|bodysuit|boots?|bracelet|bracer|bustier|cape|cloak|coat|dress|earrings?|gloves|goggles|hair|hat|headdress|helmet|hood|jacket|leggings|mask|necklace|pants|pauldron|rank|robe|shirt|shoes|shoulder_pad|skirt|underwear|vest|wearable)(?:_|$)/
export function isGarment(path: string) {
  if (!/\.(sat|lmg)$/i.test(path)) return false
  const name = stem(path)
  if (name === 'armor_bantha' || /^(?:dewback|varactyl)_armor$/.test(name)) return false
  return garment.test(name) || /^(?:imp_(?:grand_)?(?:admiral|director|general)|imperial_officer_m)$/.test(name)
}

// Native SKTI families distinguish animals from named NPCs, humanoids,
// vehicles, props and droids. Keep unknown rigs in Whole models only.
const wildlife = new Set([
  'acklay', 'bantha', 'bat', 'bear', 'bird_finch', 'bird_giant', 'bird_turkey_baz_nitch',
  'bird_turkey_nuna', 'bird_turkey_pharple', 'butterfly', 'camel', 'canine', 'cat_domestic',
  'cat_predatory', 'dewback', 'dinosaurid', 'dragonfly', 'elephant', 'fambaa', 'frog',
  'giraffe', 'goat', 'gorax', 'griffon', 'horse', 'insect_basic', 'insect_mantis',
  'insect_moth', 'kaadu', 'lizard_basic', 'lizard_giant', 'monstrosity', 'mynock',
  'pig', 'rabbit', 'rancor', 'rat', 'reek', 'sarlacc', 'simian_ape', 'simian_monkey',
  'snake_basic', 'spider', 'tauntaun',
])

// Species represented in datatables/mount/valid_scale_range.iff. Sharing a
// skeleton is insufficient: e.g. the kaadu and mawgax use the same rig.
// Include their untinted equivalents for browsing, regardless of server rules.
const mounts = new Set([
  'bantha', 'binjinphant_mount', 'blurrg', 'bol', 'bolotaur', 'brackaset', 'carrion_spat',
  'cu_pa', 'dewback', 'eopie', 'falumpaset', 'graul', 'gronda', 'gualar', 'kaadu',
  'kashyyyk_bantha', 'kwi', 'lava_flea', 'monstrosity', 'mutated_borgax', 'mutated_cupa',
  'mutated_dewback', 'mutated_rancor', 'nerf', 'rancor', 'snorbal', 'tauntaun', 'thune',
  'tulrus', 'varactyl',
])

export function actorKinds(path: string, sat: Block): ('mounts' | 'creatures')[] {
  const name = stem(path)
  if (isGarment(path)) return []
  const kinds: ('mounts' | 'creatures')[] = []
  const skeleton = sat.all('SKTI')[0]
  const rig = skeleton && stem(skeleton.text(0, 241).split('\0')[0])
  const species = name.replace(/^armor_/, '').replace(/(?:_(?:saddle|hue|armor|armored))+$/, '')
  if (mounts.has(species) || name.startsWith('pv_') || /_saddle(?:_|$)/.test(name)) kinds.push('mounts')
  if (rig && (wildlife.has(rig) || rig.startsWith('pt_ambient_'))) kinds.push('creatures')
  return kinds
}
