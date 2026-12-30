import type { Session } from '../session'
import { readTre, treFile, trePath, type Tre, type TreEntry } from '../tre'
import { loadAppearance } from './appearance'
import { actorKinds, isGarment } from './kinds'
import { Block } from '../swgImport'
import { readOutfitTemplate } from './outfit'

export type Catalog = 'models' | 'outfits' | 'mounts' | 'creatures' | 'weapons' | 'objects' | 'parts'
export type NpcDemo = { path: string, name: string, archive: string, kind: 'npc' | 'sat' | 'lmg' | 'mgn' | 'msh' | 'lod' | 'cmp' | 'apt', sat?: string, cdf?: string, extra?: string[], detail?:number }
export const isStatic = (demo: NpcDemo) => /^(msh|lod|cmp|apt)$/.test(demo.kind)
export type TreLibrary = {
  files: number, archives: string[], warnings: string[], demos: NpcDemo[]
  entries: readonly string[], volumes: readonly File[], models: number, parts: number, counts: Record<Catalog, number>
  search: (query: string, limit?: number, scope?: Catalog | 'all') => NpcDemo[]
  archiveOf?: (path: string) => string | undefined
  has: (path: string) => boolean
  read: (path: string) => Promise<Uint8Array>
}
export type NpcImport = { detail?:number, levels?:number, nativeInfo?:string[], warnings: string[], meshes: number, bones: number, textures: number, paths: string[] }

// Only identifiers. The user's own local archives supply the models.
export const demoPaths = [
  'appearance/protocol_droid.sat', 'appearance/bantha.sat', 'appearance/rod_m.sat',
  'appearance/pit_droid.sat', 'appearance/rancor.sat', 'appearance/wke_m.sat',
  'appearance/kaadu.sat', 'appearance/tauntaun.sat', 'appearance/dewback.sat',
  'appearance/hum_m.sat', 'appearance/hum_f.sat', 'appearance/massiff.sat', 'appearance/cz_protocol_droid.sat',
] as const
const names: Record<string, string> = {
  rod_m: 'Rodian male', rod_f: 'Rodian female', wke_m: 'Wookiee male', wke_f: 'Wookiee female',
  hum_m: 'Human male', hum_f: 'Human female', twi_m: 'Twi’lek male', twi_f: 'Twi’lek female',
  twk_m: 'Twi’lek male', twk_f: 'Twi’lek female', zab_m: 'Zabrak male', zab_f: 'Zabrak female',
  sul_m: 'Sullustan male', sul_f: 'Sullustan female',
}
const displayName = (path: string) => {
  const stem = path.slice(path.lastIndexOf('/') + 1, -4)
  return Object.hasOwn(names, stem) ? names[stem] : stem.replaceAll('_', ' ').replace(/^\w/, c => c.toUpperCase())
}
const label = (text: string) => text.toLowerCase().replace(/[’']/g, '').replace(/[_\-./\\]+/g, ' ').trim()
const kindRank = { npc:0, sat:1, apt:2, cmp:3, lod:4, msh:5, lmg:6, mgn:7 }
const weapons = /^(?:wp_|weapon_|lightsaber|saber_)/
const lower = (file: File) => file.name.toLowerCase()
export function mergeVolumes(previous: readonly File[], incoming: readonly File[]) {
  const byName = new Map(previous.map(file => [lower(file), file]))
  for (const file of incoming) byName.set(lower(file), file)
  return [...byName.values()]
}
// Read low precedence first, matching Pre-CU's searchTree order. For other
// clients keep the selection order, so the last selected patch wins.
function priority(file: File) {
  const name = file.name.toLowerCase()
  if (name === 'bottom.tre' || name === 'swgsource_3.0.tre') return 0
  const sku = name.match(/^data_sku1_(\d+)\.tre$/)
  if (sku) return +sku[1] >= 6 ? 10 + +sku[1] : 13
  if (name.startsWith('data_')) return 1
  const patch = name.match(/^patch_(sku1_)?(\d+)(?:_(\d+))?\.tre$/)
  if (patch) {
    const version = +patch[2]
    if (version < 11) return version + 2
    if (version === 11) return Math.max(14, 12 + (+patch[3] || 0) * 2)
    return 19 + 2 * (version - 12) + Number(!!patch[1])
  }
  if (name === 'default_patch.tre') return 25
  if (name.startsWith('gr_later_')) return 20
  if (name === 'gr_precu_compat.tre') return 40
  if (name.startsWith('gr_precu_')) return 30
  if (name === 'precu_runtime.tre') return 50
  return 60
}
const pathOk = (path: string) => path.length <= 512 && !/^[\\/]|[\x00-\x1f:]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)
const key = (path: string) => pathOk(path) ? trePath(path) : ''

/** Hold File handles and offsets. No body, texture or audio data is read until requested. */
export async function indexTreFiles(files: Iterable<File>, progress?: (done: number, total: number, name: string) => void, signal?: AbortSignal): Promise<TreLibrary> {
  const selected = mergeVolumes([], Array.from(files).filter(f => /\.tre$/i.test(f.name))).sort((a, b) => priority(a) - priority(b))
  if (!selected.length) throw Error('Choose one or more local .tre archives.')
  if (selected.length > 512) throw Error('Choose up to 512 TRE archives at once.')
  const archives: string[] = [], warnings: string[] = [], volumes: File[] = []
  const index = new Map<string, { tre: Tre, entry: TreEntry, archive: string }>()
  let total = 0
  for (const [i, file] of selected.entries()) {
    signal?.throwIfAborted()
    progress?.(i, selected.length, file.name)
    let tre: Tre
    try {
      const header = new DataView(await file.slice(0, 36).arrayBuffer())
      if (header.byteLength < 36) throw Error('Incomplete TRE header.')
      if (header.getUint32(0) === 0x45455254 && header.getUint32(4) === 0x36303030)
        throw Error('Version 0006 is unsupported. Select standalone TRE archives with an internal version 0004 or 0005 directory.')
      // Bound compressed and uncompressed directory allocations before inflating.
      for (const offset of [20, 28, 32]) if (header.getUint32(offset, true) > 64 * 1024 * 1024)
        throw Error('Directory exceeds the 64 MB safety limit.')
      if (header.getUint32(8, true) > 500_000) throw Error('Directory exceeds 500,000 entries.')
      tre = await readTre(file, { skipDigests: true })
    } catch (e) {
      warnings.push(file.name + ' — ' + (e instanceof Error ? e.message : String(e)))
      continue
    }
    total += tre.entries.length
    if (total > 1_000_000) throw Error('Choose fewer TRE archives. The index supports one million entries.')
    archives.push(file.name); volumes.push(file)
    for (const [j, entry] of tre.entries.entries()) {
      if (j && !(j % 16384)) {
        await new Promise(resolve => setTimeout(resolve, 0))
        signal?.throwIfAborted()
      }
      const path = key(entry.path)
      if (!path) continue
      // An empty patch entry removes a file from previous archives.
      if (!entry.length) index.delete(path)
      else index.set(path, { tre, entry, archive: file.name })
    }
  }
  signal?.throwIfAborted()
  progress?.(selected.length, selected.length, selected.at(-1)!.name)
  if (!archives.length) throw Error(warnings[0] ?? 'No readable TRE archives.')
  const candidates: NpcDemo[] = []
  const counts = { models:0, outfits:0, mounts:0, creatures:0, weapons:0, objects:0, parts:0 }
  const catalogs = new Map<NpcDemo, Catalog[]>()
  const add = (item:NpcDemo, ...tags:Catalog[]) => {
    candidates.push(item); catalogs.set(item,tags)
    for (const tag of tags) counts[tag]++
  }
  const library: TreLibrary = {
    files:index.size, archives, volumes, warnings, entries:[...index.keys()], counts, models:0, parts:0, demos:[],
    search(query, limit = 60, scope = 'all') {
      if (limit <= 0) return []
      const requested = key(query.trim()), words = label(query).split(/\s+/)
      const accepts = (d:NpcDemo) => scope === 'all' || catalogs.get(d)!.includes(scope)
      const exact = requested && byPath.get(requested)
      if (exact) return accepts(exact) ? [exact] : []
      const named = requested && candidates.find(item => accepts(item) && item.name.toLowerCase() === requested)
      const matches:NpcDemo[] = named ? [named] : []
      for (let i=0; i<candidates.length && matches.length<limit; i++) {
        const d = candidates[i]
        if (d!==named && accepts(d) && words.every(word=>searchable[i].includes(word))) matches.push(d)
      }
      return matches
    },
    archiveOf: path => index.get(key(path))?.archive,
    has: path => index.has(key(path)),
    async read(path) {
      const item = index.get(key(path))
      if (!item) throw Error('Missing ' + path + '. Include the other art and core TRE archives from this client.')
      const { tre, entry } = item
      if (entry.length > 32 * 1024 * 1024 || entry.stored > 32 * 1024 * 1024)
        throw Error('The archive entry exceeds the 32 MB limit for NPCs. ' + path)
      return treFile(tre, entry)
    },
  }
  // Most SATs in a standard client are wearables. The primary skeleton's
  // animation-table binding identifies a standalone actor. Inspect only small
  // headers and mobile templates here, never the geometry or texture payloads.
  const metadata: NpcDemo[] = []
  const staticFiles: NpcDemo[] = []
  const primaries = new Set<string>()
  let bytes = 0
  for (const [path,{archive,entry}] of index) {
    if (path.length>240) continue
    const mobile = /^object\/mobile\/shared_[\w-]+\.iff$/.test(path)
    if (!mobile && !/^appearance\/[\w./ -]+\.(?:sat|lmg|mgn|msh|lod|apt|cmp)$/.test(path)) continue
    const kind = mobile ? 'npc' : path.slice(-3) as NpcDemo['kind']
    const item = { path, archive, kind, name:displayName(path) }
    if (kind==='sat'||mobile) {
      if (entry.length<=262144 && entry.stored<=262144 && metadata.length<24000 && (bytes+=entry.length)<=64*1024*1024)
        metadata.push(item)
      else if (!mobile) add(item,'parts')
    } else if (isStatic(item)) staticFiles.push(item)
    else if (kind==='lmg' && isGarment(path) && !index.has('appearance/'+path.split('/').pop()!.replace('.lmg','.sat'))) add(item,'outfits','parts')
    else add(item,'parts')
  }
  let rejected = 0
  const actors: NpcDemo[] = []
  for (let i=0;i<metadata.length;i+=24) {
    signal?.throwIfAborted()
    if (!(i%240)) progress?.(i,metadata.length,'model definitions')
    await Promise.all(metadata.slice(i,i+24).map(async item => {
      try {
        if (item.kind==='npc') {
          const data = await readOutfitTemplate(library,item.path)
          if (data && library.has(data.cdf) && library.has(data.sat)) {
            const name = displayName(item.path.replace(/shared_(?:dressed_)?/, ''))
            actors.push({...item,...data,name})
          }
          return
        }
        const sat = new Block(await library.read(item.path)).one('SMAT').one('0003')
        const info = sat.one('INFO')
        if (!isGarment(item.path) && info.int()>0 && info.int(4)>0 && (info.data[8] || sat.all('LATX').some(v=>v.data.length>=2 && v.view.getUint16(0,true)>0))) {
          primaries.add(item.path)
          add(item,'models',...actorKinds(item.path,sat))
        } else if (isGarment(item.path)) add(item,'outfits','parts')
        else add(item,'parts')
      } catch {
        rejected++
        if (item.kind==='sat') add(item,'parts')
      }
    }))
  }
  for (const actor of actors) if (primaries.has(actor.sat!)) add(actor,'models','outfits')
  if (rejected) warnings.push(rejected+' unsupported model definitions were left out of Whole models.')
  // APT and LOD identify a complete object. Suppress duplicate low-detail MSHs
  // from normal browsing while keeping every individual part available.
  const stemOf = (d:NpcDemo) => d.path.split('/').pop()!.slice(0,-4).replace(/_l\d+$/,'')
  const grouped = new Set<string>()
  staticFiles.sort((a,b)=>kindRank[a.kind]-kindRank[b.kind] || a.path.localeCompare(b.path))
  for (const item of staticFiles) {
    const stem=stemOf(item)
    if (grouped.has(stem) || index.has(`appearance/${stem}.sat`) || (/_part\d+$/.test(stem) && index.has('appearance/'+stem.replace(/_part\d+$/,'')+'.apt'))) add(item,'parts')
    else {
      grouped.add(stem)
      add(item, weapons.test(stem) ? 'weapons' : 'objects')
    }
  }
  candidates.sort((a,b) => a.name.localeCompare(b.name) || kindRank[a.kind]-kindRank[b.kind] || a.path.localeCompare(b.path))
  const byPath = new Map(candidates.map(d=>[d.path,d]))
  const searchable = candidates.map(d=>label([d.path,d.name,d.sat,d.cdf].join(' ')))
  library.models = counts.models; library.parts = counts.parts
  library.demos = demoPaths.flatMap(path=>primaries.has(path) ? byPath.get(path)! : [])
  return library
}

export async function npcGlb(library: TreLibrary, demo: NpcDemo): Promise<NpcImport & { glb: Blob }> {
  if (isStatic(demo)) return (await import('./staticMesh')).staticGlb(library,demo.path,demo.detail)
  return loadAppearance(library, demo.sat ?? demo.path, demo.cdf, demo.sat ? demo.path : undefined, demo.extra, demo.detail)
}

export async function importNpc(s: Session, library: TreLibrary, demo: NpcDemo, replace = false): Promise<NpcImport> {
  const original = s.doc
  const { glb, ...report } = await npcGlb(library, demo)
  if (original !== s.doc) throw Error('The scene changed while reading the NPC. Select it again to import.')
  await s.importGLB(glb, demo.name, replace)
  return report
}
