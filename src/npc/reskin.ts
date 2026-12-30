import { npcReferenceFiles } from '../swgCharacter'
import type { TreLibrary } from './treLibrary'
import { checkTexture, nativeLinks, validateNpc, type NpcFiles } from './validation'

/** Clone only paths from the selected texture back up to the SAT. No original
 * archive is ever modified. Shared nodes are rewritten once, even across LODs. */
export async function nativeReskin(stem: string, title: string, sat: string, library: TreLibrary, texturePath: string, replacement: Uint8Array, cdf?: string): Promise<NpcFiles> {
  if (!/^appearance\/[\w./ -]+\.sat$/.test(sat) || !/^texture\/[\w./ -]+\.dds$/.test(texturePath) ||
      sat.includes('..') || texturePath.includes('..')) throw Error('Select a native SAT and a texture from its TRE library.')
  const prefix = stem + '_skin', appearance = 'appearance/' + prefix + '.sat', texture = 'texture/' + prefix + '.dds'
  const files = npcReferenceFiles(stem,title,appearance,cdf)
  if (cdf && !library.has(cdf)) throw Error('Missing installed client data: ' + cdf)
  function checkFree(path: string) {
    if (library.has(path)) throw Error('An installed asset uses ' + path + '. Choose a unique NPC file name.')
  }
  for (const path of [...Object.keys(files),appearance,texture]) checkFree(path)
  const format = checkTexture(await library.read(texturePath))
  if (checkTexture(replacement) !== format)
    throw Error('Match the original DDS width, height, DXT format and mip count. Expected ' + format + '.')
  const clones = new Map<string,string>(), visited = new Set<string>()
  let bytes = 0
  async function visit(path: string): Promise<void> {
    if (visited.has(path)) return
    visited.add(path)
    if (path.endsWith('.pal')) return
    if (path.endsWith('.dds')) {
      if (path === texturePath) {
        files[texture] = replacement.slice()
        clones.set(path, texture)
      }
      return
    }
    if (visited.size > 1024) throw Error('The appearance references too many files to clone safely.')
    const data = await library.read(path)
    bytes += data.length
    if (bytes > 96 * 1024 * 1024) throw Error('This appearance exceeds the 96 MB native clone limit.')
    const asset = nativeLinks(path,data)
    for (const ref of asset.references) await visit(ref)
    if (!asset.references.some(ref=>clones.has(ref))) return
    const folder = path.endsWith('.sht') ? 'shader/' : path.endsWith('.trt') ? 'texturerenderer/' : 'appearance/mesh/'
    const clone = path === sat ? appearance : folder + prefix + '_' + clones.size + path.slice(-4)
    checkFree(clone)
    const output = asset.rewrite(clones)
    if (path.endsWith('.mgn') && output.length > 1_000_000) throw Error('The cloned mesh exceeds the client size limit. Use a shorter NPC name.')
    files[clone] = output
    clones.set(path,clone)
  }
  await visit(sat)
  if (!clones.has(sat)) throw Error('That texture is not linked from this appearance. Select a DDS used by the original SAT.')
  validateNpc(stem,files)
  return files
}
