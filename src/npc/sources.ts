import type { Session } from '../session'
import { npcGlb, type TreLibrary, type NpcDemo, type NpcImport } from './treLibrary'

let linked: TreLibrary | undefined
export const currentLibrary = () => linked
export const linkLibrary = (next?: TreLibrary) => { linked = next }
export type NpcSource = NpcImport & { rebuilt?:boolean, path: string, template?: string, cdf?: string, extra?: string[], archive: string }
export async function loadNpc(s: Session, demo: NpcDemo) {
  const library = linked
  if (!library) throw Error('Choose your client archives in TRE library first.')
  const project = s.doc
  const { glb, ...report } = await npcGlb(library, demo)
  // Only the import record is saved. File handles belong to this tab.
  const source: NpcSource = { path: demo.sat ?? demo.path, template: demo.sat ? demo.path : undefined, cdf: demo.cdf, extra: demo.extra, archive: demo.archive, ...report }
  const check = () => {
    if (s.doc !== project || linked !== library) throw Error('The scene or TRE library changed. Select the appearance again.')
  }
  check()
  await s.importGLB(glb, demo.name, false, 'original', check, source)
  s.switchWorkspace('swg')
  if (/\.(msh|lod|apt|cmp)$/i.test(demo.path)) s.rigMode(false)
  return source
}
export function registration() {
  const path = 'misc/object_template_crc_string_table.iff'
  return linked?.has(path) ? linked.read(path) : undefined
}
