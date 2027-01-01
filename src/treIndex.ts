import { readTre, trePath, type Tre, type TreEntry } from './tre'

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
export const treKey = (path: string) => pathOk(path) ? trePath(path) : ''

/** Hold File handles and offsets. No body, texture or audio data is read until requested. */
export type TreLocation = { tre: Tre, entry: TreEntry, archive: string }
// A filtered directory retains patch deletions, but never the File or its payloads.
export type TreDirectories = Map<string, {size:number, lastModified:number, version:string, entries:TreEntry[]}>
export async function indexTreDirectories(files: Iterable<File>, options: {
  paths?: ReadonlySet<string>, cached?: TreDirectories,
  progress?: (done: number, total: number, name: string) => void, signal?: AbortSignal
} = {}) {
  const { paths, progress, signal } = options
  const selected = mergeVolumes([], Array.from(files).filter(f => /\.tre$/i.test(f.name))).sort((a, b) => priority(a) - priority(b))
  if (!selected.length) throw Error('Choose one or more local .tre archives.')
  if (selected.length > 512) throw Error('Choose up to 512 TRE archives at once.')
  const archives: string[] = [], warnings: string[] = [], volumes: File[] = []
  const index = new Map<string, TreLocation>()
  const directories: TreDirectories = new Map()
  let total = 0
  for (const [i, file] of selected.entries()) {
    signal?.throwIfAborted()
    progress?.(i, selected.length, file.name)
    let tre: Tre
    const cached = paths && options.cached?.get(file.name)
    if (cached && cached.size === file.size && cached.lastModified === file.lastModified) {
      tre = { blob: file, version: cached.version, entries: cached.entries, filtered: true }
    } else try {
      const header = new DataView(await file.slice(0, 36).arrayBuffer())
      if (header.byteLength < 36) throw Error('Incomplete TRE header.')
      if (header.getUint32(0) === 0x45455254 && header.getUint32(4) === 0x36303030)
        throw Error('Version 0006 is unsupported. Select standalone TRE archives with an internal version 0004 or 0005 directory.')
      // Bound compressed and uncompressed directory allocations before inflating.
      for (const offset of [20, 28, 32]) if (header.getUint32(offset, true) > 64 * 1024 * 1024)
        throw Error('Directory exceeds the 64 MB safety limit.')
      if (header.getUint32(8, true) > 500_000) throw Error('Directory exceeds 500,000 entries.')
      tre = await readTre(file, { skipDigests: true, filter: paths ? name => paths.has(treKey(name)) : undefined })
    } catch (e) {
      warnings.push(file.name + ' — ' + (e instanceof Error ? e.message : String(e)))
      continue
    }
    if (paths) directories.set(file.name, {
      size: file.size, lastModified: file.lastModified, version: tre.version, entries: tre.entries
    })
    total += tre.entries.length
    if (total > 1_000_000) throw Error('Choose fewer TRE archives. The index supports one million entries.')
    archives.push(file.name); volumes.push(file)
    for (const [j, entry] of tre.entries.entries()) {
      if (j && !(j % 16384)) {
        await new Promise(resolve => setTimeout(resolve, 0))
        signal?.throwIfAborted()
      }
      const path = treKey(entry.path)
      if (!path) continue
      // An empty patch entry removes a file from previous archives.
      if (!entry.length) index.delete(path)
      else index.set(path, { tre, entry, archive: file.name })
    }
  }
  signal?.throwIfAborted()
  progress?.(selected.length, selected.length, selected.at(-1)!.name)
  if (!archives.length) throw Error(warnings[0] ?? 'No readable TRE archives.')
  return { index, volumes, archives, warnings, directories }
}
