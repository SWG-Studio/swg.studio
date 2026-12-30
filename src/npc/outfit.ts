import { Block } from '../swgImport'
import { chunk, form, strings } from '../swg'
import { trePath } from '../tre'
import type { TreLibrary } from './treLibrary'

const clientData = /^clientdata\/npc\/[\w. -]+\.cdf$/
const mobile = /^object\/mobile\/(?:[\w -]+\/)*shared_[\w. -]+\.iff$/
const appearance = /^appearance\/(?:[\w -]+\/)*[\w. -]+\.sat$/
const wearable = /^appearance\/mesh\/(?:[\w -]+\/)*[\w. -]+\.(lmg|mgn)$/

function reference(raw: string, type: RegExp) {
  const path = raw.replaceAll('\\', '/').toLowerCase()
  if (path.length > 240 || path.includes('..') || !type.test(path)) throw Error('Invalid SWG outfit reference.')
  return trePath(path)
}

/** The compiled mobile template links a base appearance to its client data.
 * Keep both from the same template. Most NPC filenames don't identify a species. */
export async function readOutfitTemplate(library: TreLibrary, path: string): Promise<{ sat: string, cdf: string } | undefined> {
  const bytes = await library.read(reference(path, mobile))
  if (bytes.length > 256 * 1024) throw Error('Oversized SWG mobile template.')
  const creature = new Block(bytes).all('SCOT')[0]
  const object = creature?.all('STOT')[0]?.all('SHOT')[0]
  if (!object) return
  const version = object.all('0010')[0] ?? object.all('0009')[0] ?? object.all('0008')[0] ?? object.all('0007')[0]
  if (!version) return
  let sat: string | undefined, cdf: string | undefined
  for (const field of version.all('XXXX')) {
    const end = field.data.indexOf(0)
    // A value type of 1 is a literal string. Other types may inherit a value.
    if (end < 0 || field.data[end + 1] !== 1 || field.data.at(-1) !== 0) continue
    const key = field.text(0, end)
    if (key !== 'appearanceFilename' && key !== 'clientDataFile') continue
    const value = field.text(end + 2, -1)
    if (!value) continue
    if (key === 'appearanceFilename') {
      if (sat || !/\.sat$/i.test(value)) return
      sat = reference(value, appearance)
    } else {
      if (cdf || !/^clientdata[\\/]npc[\\/]/i.test(value)) return
      cdf = reference(value, clientData)
    }
  }
  if (sat && cdf) return { sat, cdf }
}

/** A WEAR form can contain several MESH chunks. Preserve their file order.
 * Surface tints and palette overrides (WCSI/PALV) are separate from geometry. */
export async function readOutfit(library: TreLibrary, path: string): Promise<string[]> {
  const bytes = await library.read(reference(path, clientData))
  if (bytes.length > 1024 * 1024) throw Error('Oversized SWG client data.')
  const body = new Block(bytes).one('CLDF').one('0000')
  const meshes: string[] = []
  for (const item of body.all('WEAR')) {
    for (const mesh of item.all('MESH')) {
      if (meshes.length >= 32) throw Error('This outfit has more than 32 meshes.')
      if (mesh.data.length > 241 || mesh.data.at(-1) !== 0) throw Error('Invalid SWG outfit mesh.')
      meshes.push(reference(mesh.text(0, -1), wearable))
    }
  }
  return meshes
}

/** Write a minimal native client data file. Each wearable adds a skeletal
 * mesh generator, with no custom dye, audio or unrelated effects. */
export function outfitCdf(generators: string[]): Uint8Array {
  if (!generators.length || generators.length > 32) throw Error('Choose between 1 and 32 outfit meshes.')
  const paths = new Set(generators.map(path => reference(path, wearable)))
  const entries = [...paths].map(path => form('WEAR', chunk('MESH', strings([path]))))
  return form('CLDF', form('0000', ...entries))
}
