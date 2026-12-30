import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, FilePlus2, Search, X } from 'lucide-react'
import { buildTre, readTre, treCrc, treFile } from '../tre'
import { download } from '../session'
import type { TreLibrary } from './treLibrary'
import { decodeDds } from './dds'
import { Fields } from './Fields'
import './patch.css'

type Patch = Map<string, Uint8Array>
type Props = { animate?: (path:string) => void, library: TreLibrary, initial?: string, close: () => void }
// Only explicit additions survive closing the panel. Linking another game
// directory gets a separate queue, with no paths or bytes in browser storage.
const queues = new WeakMap<TreLibrary, Patch>()

export const pendingFiles=(library:TreLibrary):ReadonlyMap<string,Uint8Array>|undefined=>queues.get(library)

export function hasPendingPatch(library?: TreLibrary) {
  return !!library && !!queues.get(library)?.size
}

export function clearPendingPatch(library?: TreLibrary) {
  if (library) queues.delete(library)
}

const mb = 1024 * 1024
const size = (data: Uint8Array) => data.length.toLocaleString() + ' bytes'
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, i) => value === b[i])
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function gamePath(value: string) {
  const path = value.replaceAll('\\', '/').toLowerCase()
  if (path.length > 240 || path.split('/').some(segment =>
    !/^[a-z0-9_+-][a-z0-9_+. -]*$/.test(segment) || /[ .]$/.test(segment) ||
    /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/.test(segment)))
    throw Error('Use a relative game path such as datatables/example.tab. Avoid empty folders, drive letters and parent directories.')
  if (/\.(?:exe|dll|com|msi|scr|bat|cmd|ps1|psm1|sh|js|mjs|cjs|vbs|hta|py|pl|php|lua|jar|lnk|url|html?|svg)$/i.test(path))
    throw Error('Executable files and scripts are unsupported.')
  return path
}

function checkFile(data: Uint8Array) {
  if (!data.length) throw Error('An empty TRE entry deletes a file. Add content first.')
  if (data.length > 32 * mb) throw Error('Choose a file up to 32 MB.')
  const signature = String.fromCharCode(...data.subarray(0, 4))
  if (/^(?:MZ|\x7fELF|#!)/.test(signature)) throw Error('Executable files and scripts are unsupported.')
}

async function verifiedTre(queue: Patch) {
  const { blob } = await buildTre(Object.fromEntries(queue))
  const tre = await readTre(blob)
  if (tre.entries.length !== queue.size) throw Error('Patch file count changed during export.')
  const remaining = new Map(queue)
  for (const entry of tre.entries) {
    const expected = remaining.get(entry.path)
    if (!expected || entry.crc !== treCrc(entry.path) || !equal(expected, await treFile(tre, entry)))
      throw Error('Could not verify the exported file ' + entry.path)
    remaining.delete(entry.path)
  }
  return blob
}

function textPreview(data: Uint8Array) {
  if (data.length > 512 * 1024) return
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/.test(text)) return
    if (text.includes('\r\n') && /(^|[^\r])\n/.test(text)) return
    return { text: text.replace(/^\ufeff/, '').replaceAll('\r\n', '\n'),
      bom: text.startsWith('\ufeff') ? '\ufeff' : '', eol: text.includes('\r\n') ? '\r\n' : '\n' }
  } catch { return }
}

// Bounded and read-only. Unsupported IFF variants still have a hex view.
function hierarchy(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const tag = (offset: number) => String.fromCharCode(...data.subarray(offset, offset + 4))
  if (tag(0) !== 'FORM') return
  const rows: string[] = []
  function scan(i: number, end: number, depth: number) {
    while (i < end && rows.length < 100) {
      if (i + 8 > end) throw Error()
      const type = tag(i), length = view.getUint32(i + 4), next = i + 8 + length
      if (next > end || (type === 'FORM' && length < 4)) throw Error()
      const name = type === 'FORM' ? 'FORM ' + tag(i + 8) : type
      rows.push('  '.repeat(depth) + name.replace(/[^\x20-\x7e]/g, '?') + ' · ' + length + ' bytes')
      if (type === 'FORM' && depth < 10) scan(i + 12, next, depth + 1)
      i = next
    }
  }
  try { scan(0, data.length, 0) } catch { rows.push('Incomplete or unsupported chunk layout') }
  return rows.join('\n') + (rows.length >= 100 ? '\n…' : '')
}

function DdsPreview({ data }: { data: Uint8Array }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const image = useMemo(() => {
    try { return decodeDds(data) } catch { return }
  }, [data])
  useEffect(() => {
    if (image) canvas.current?.getContext('2d')?.putImageData(
      new ImageData(new Uint8ClampedArray(image.rgba.buffer), image.width, image.height), 0, 0)
  }, [image])
  return image ? <figure><canvas aria-label="DDS preview" ref={canvas} width={image.width} height={image.height}/>
    <figcaption>{image.width} × {image.height} pixels</figcaption></figure> : <small>Texture preview unavailable.</small>
}

function hexDump(data: Uint8Array, start: number) {
  const lines = []
  for (let i = start; i < Math.min(data.length, start + 128); i += 16) {
    const row = data.subarray(i, i + 16)
    lines.push(i.toString(16).padStart(8, '0') + '  ' + Array.from(row, n => n.toString(16).padStart(2, '0')).join(' '))
  }
  return lines.join('\n')
}

// Native IFF files store many references as terminated game paths. Only
// offer navigation to paths that exist in the effective archive index.
function linkedPaths(bytes: Uint8Array, library: TreLibrary) {
  const text = new TextDecoder('latin1').decode(bytes.subarray(0,4*mb)).toLowerCase().replaceAll('\\','/')
  const paths = new Set<string>()
  const references = /(?:appearance|object|shader|texture|palette|clientdata|animation|datatables|sound|effect|skeletal|terrain|ui|string|abstract|abstractslot|abstractslotdescriptor|slot|material|environment|collision|scene|particle)\/[a-z0-9_+. /-]{1,480}\.[a-z0-9_]{1,12}(?=\0|$)/g
  for (const [path] of text.matchAll(references)) {
    if (library.has(path)) paths.add(path)
    if (paths.size===2048) break
  }
  return [...paths]
}

function FileEditor({ library, selected, queued, stage, follow }: {
  follow: (path:string)=>void
  library: TreLibrary, selected: string, queued?: Uint8Array, stage: (path: string, data: Uint8Array) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [path, setPath] = useState(selected), [error, fail] = useState('')
  const [data, setData] = useState(queued ?? (selected ? undefined : new Uint8Array()))
  const [loading, wait] = useState(false), [draft, edit] = useState<string>()
  const [address, locate] = useState('0'), [hex, update] = useState('')
  const original = !!selected && library.has(selected)
  useEffect(() => {
    if (!original || queued) return
    let current = true
    library.read(selected).then(bytes => { if (current) setData(bytes) }, error => { if (current) fail(message(error)) })
    return () => { current = false }
  }, [library, original, selected, queued])
  const utf = useMemo(() => data && textPreview(data), [data])
  const tree = useMemo(() => data && hierarchy(data), [data])
  const links = useMemo(()=>data && tree ? linkedPaths(data,library) : [],[data,tree,library])
  const [shown,more] = useState(20)
  const offset = /^(?:\d+|0x[\da-f]+)$/i.test(address) ? Number(address) : NaN
  const inRange = data && offset >= 0 && offset < data.length
  async function replace(file: File) {
    wait(true); fail('')
    try {
      if (file.size > 32 * mb) throw Error('Choose a file up to 32 MB.')
      const replacement = new Uint8Array(await file.arrayBuffer())
      checkFile(replacement)
      setData(replacement); edit(undefined); locate('0'); update('')
    } catch (e) { fail(message(e)) } finally { wait(false) }
  }
  async function saveOriginal() {
    wait(true); fail('')
    try {
      const bytes = await library.read(selected)
      checkFile(bytes)
      download(gamePath(selected).split('/').at(-1)!, new Blob([new Uint8Array(bytes)]))
    } catch (e) { fail(message(e)) } finally { wait(false) }
  }
  function add() {
    if (!data) return
    fail('')
    try {
      const target = gamePath(path)
      if (!selected && library.has(target)) throw Error('This path already exists. Select the original file to replace it.')
      let next = data
      if (utf && draft !== undefined)
        next = new TextEncoder().encode(utf.bom + draft.replaceAll('\n', utf.eol))
      if (hex.trim()) {
        if (!/^[\da-f]{2}(?:\s+[\da-f]{2}){0,127}$/i.test(hex.trim()))
          throw Error('Enter 1–128 hex byte pairs separated by spaces.')
        const bytes = hex.trim().split(/\s+/).map(n => parseInt(n, 16))
        if (!inRange || offset + bytes.length > data.length) throw Error('The edit would extend past the file. Check the byte offset and length.')
        next = data.slice()
        next.set(bytes, offset)
      }
      checkFile(next)
      stage(target, next)
    } catch (e) { fail(message(e)) }
  }
  return <div className="patch-file">
    {selected ? <h3>{selected}</h3> : <label>New game path<input value={path} placeholder="datatables/example.tab"
      maxLength={240} onChange={e => setPath(e.target.value)}/></label>}
    <div className="patch-actions">
      <input type="file" aria-label="Replacement file" hidden ref={input} onChange={e => {
        const file = e.target.files?.[0]
        if (file) void replace(file)
        e.target.value = ''
      }}/>
      {original && <button disabled={loading} onClick={saveOriginal}><Download size={14}/>Save original</button>}
      <button disabled={loading || (!data && !error)} onClick={() => input.current?.click()}>{selected ? 'Choose replacement' : 'Choose file'}</button>
      {data && <small>{size(data)}</small>}
    </div>
    {!!links.length && <details><summary>Linked game files · {links.length}{links.length===2048?'+':''}</summary>
      <div className="patch-results">
        {links.slice(0,shown).map(link=><button key={link} aria-label={'Inspect '+link} onClick={()=>follow(link)}>{link}</button>)}
        {links.length>shown && <button onClick={()=>more(shown+40)}>Show more links</button>}
      </div>
    </details>}
    {data && (!utf || /\.(ui|qst|inc)$/i.test(path)) && <Fields data={data} disabled={!!hex.trim()||loading||draft!==undefined} apply={next=>{setData(next);update('');locate('0')}}/>}
    {tree && <details open><summary>IFF structure</summary><pre>{tree}</pre></details>}
    {data && /\.dds$/i.test(path) && <DdsPreview data={data}/>}
    {utf && <label>Text · UTF-8<textarea aria-label="File text" rows={7} maxLength={524288} spellCheck={false}
      disabled={!!hex.trim() || loading} value={draft ?? utf.text} onChange={e => edit(e.target.value)}/></label>}
    {data && data.length > 0 && <details open={!utf && !tree && !/\.dds$/i.test(path)}>
      <summary>Inspect and edit bytes</summary>
      <small>Enter a decimal or 0x offset. Hex edits replace bytes without resizing. Invalid data can break game assets.</small>
      <label>Byte offset<input value={address} onChange={e => locate(e.target.value)} maxLength={12}/></label>
      <pre>{inRange ? hexDump(data, offset) : 'Offset outside file'}</pre>
      <label>Replacement bytes<input value={hex} onChange={e => update(e.target.value)} disabled={draft !== undefined || loading}
        maxLength={383} placeholder="00 ff 1a"/></label>
    </details>}
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p role="status">Reading file…</p>}
    <button className="primary" onClick={add} disabled={loading || !data}>{queued ? 'Update in patch' : 'Add to patch'}</button>
  </div>
}

const extension = (path:string) => path.match(/\.([^./]+)$/)?.[1] ?? ''
export function PatchEditor({ library, initial, close, animate }: Props) {
  const [type,filter] = useState('*')
  const types = useMemo(()=>{
    const counts = new Map<string,number>()
    for (const path of library.entries) {
      const ext = extension(path)
      counts.set(ext,(counts.get(ext)??0)+1)
    }
    return [...counts].sort(([a],[b])=>a.localeCompare(b))
  },[library])
  const [queue, setQueue] = useState<Patch>(() => queues.get(library) ?? new Map())
  const [selected, select] = useState(initial), [search, query] = useState(''), [limit, expand] = useState(40)
  const [busy, wait] = useState(false), [error, fail] = useState(''), [status, report] = useState('')
  const [trail,remember] = useState<string[]>([])
  const [revision, reload] = useState(0)
  useEffect(() => {
    setQueue(queues.get(library) ?? new Map())
    remember([]); select(initial); filter('*'); query(''); expand(40); fail(''); report('')
  }, [library, initial])
  const results = useMemo(() => {
    const words = search.toLowerCase().replaceAll('\\', '/').trim().split(/\s+/)
    const items: string[] = []
    for (const name of library.entries) {
      if ((type==='*' || extension(name)===type) && words.every(word => name.includes(word))) items.push(name)
      if (items.length > limit) break
    }
    return items
  }, [library, search, limit, type])
  function choose(path?: string, parents:string[]=[]) {
    remember(parents)
    select(path); fail(''); report('')
  }
  function commit(next: Patch) {
    queues.set(library, next); setQueue(next)
  }
  function stage(path: string, data: Uint8Array) {
    if (!selected && queue.has(path)) throw Error('Already in this patch. Select the queued file to update it.')
    const next = new Map(queue).set(path, data)
    if (next.size > 256 || Array.from(next.values()).reduce((sum, bytes) => sum + bytes.length, 0) > 64 * mb)
      throw Error('A patch can contain up to 256 files and 64 MB. Download this patch before adding more.')
    commit(next); choose(path); reload(n => n + 1); report('Added ' + path + ' to this patch.')
  }
  async function save() {
    wait(true); fail(''); report('')
    try {
      const blob = await verifiedTre(queue)
      download('npc_patch.tre', blob)
      report('Verified npc_patch.tre against the queued files.')
    } catch (e) { fail(message(e)) } finally { wait(false) }
  }
  return <section className="npc-patch" aria-label="Patch editor">
    <div className="patch-actions">
      <button onClick={close}><ArrowLeft size={15}/>Back to models</button>
      <h2>Client files</h2>
      <button onClick={() => choose('')}><FilePlus2 size={15}/>New file</button>
    </div>
    <p>Search the linked archives or create a file. Add each edit to your patch before switching files. Your game files stay unchanged.</p>
    <div className="patch-grid">
      <div>
        <label className="npc-query"><Search size={16}/><input aria-label="Search client files" value={search}
          maxLength={240} placeholder="Path, name or extension" onChange={e => { query(e.target.value); expand(40) }}/></label>
        <select className="patch-filter" aria-label="Game file type" value={type} onChange={e=>{filter(e.target.value);expand(40)}}>
          <option value="*">All types · {library.files.toLocaleString()}</option>
          {types.map(([ext,n])=><option key={ext} value={ext}>{ext.toUpperCase() || 'No extension'} · {n.toLocaleString()}</option>)}
        </select>
        <div className="patch-results" role="group" aria-label="Client files">
          {results.slice(0, limit).map(path => <button key={path} aria-pressed={selected === path} onClick={() => choose(path)}>{path}</button>)}
          {!results.length && <p>No matching files.</p>}
          {results.length > limit && <button onClick={() => expand(limit + 40)}>Show more</button>}
        </div>
      </div>
      {selected === undefined ? <div className="patch-empty">Choose a file to view, save or replace it.</div> :
        <div>{selected && <div className="patch-actions">
          {trail.length>0 && <button onClick={()=>choose(trail.at(-1),trail.slice(0,-1))} title={trail.at(-1)}><ArrowLeft size={14}/>Previous file</button>}
          <small>{library.archiveOf?.(selected)}</small>
          {animate && selected.endsWith('.ans') && library.has(selected) && <button onClick={()=>animate(selected)}>Preview original in Animations</button>}
        </div>}
        <FileEditor key={selected + ':' + revision} library={library} selected={selected} queued={queue.get(selected)} stage={stage}
          follow={link=>choose(link,selected?[...trail.slice(-31),selected]:[])}/></div>}
    </div>
    <div className="patch-actions">
      <h3>Patch · {queue.size} {queue.size === 1 ? 'file' : 'files'}</h3>
      <button className="primary" disabled={!queue.size || busy} onClick={save}><Download size={15}/>{busy ? 'Verifying…' : 'Download patch TRE'}</button>
    </div>
    <small>Queued files stay in this session until you change archives or reload. Download saves only the listed files and does not install them.</small>
    <div className="patch-list">
      {Array.from(queue, ([path, data]) => <div key={path} className="patch-actions">
        <button onClick={() => choose(path)}>{path}</button>
        <small>{library.has(path) ? 'Replaces' : 'New'} · {size(data)}</small>
        <button aria-label={'Remove ' + path} disabled={busy} onClick={() => {
          const next = new Map(queue)
          next.delete(path); commit(next); choose(selected === path ? undefined : selected)
        }}><X size={15}/></button>
      </div>)}
    </div>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </section>
}
