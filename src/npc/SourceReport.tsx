import { useEffect, useState } from 'react'
import { zipSync } from 'three/addons/libs/fflate.module.js'
import { download, type Session } from '../session'
import { currentLibrary } from './sources'

/** Display the format as stored. The preview uses decoded color maps only. */
export function ddsDescription(bytes: Uint8Array) {
  if (bytes.byteLength < 128) return 'Missing DDS header'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  if (view.getUint32(0, true) !== 0x20534444 || view.getUint32(4, true) !== 124) return 'Invalid DDS header'
  const value = (offset: number) => view.getUint32(offset, true)
  const format = value(80) & 4 ? String.fromCharCode(...bytes.slice(84, 88)) : value(88) + '-bit RGB'
  return value(16) + ' × ' + value(12) + ' · ' + format + ' · ' + (value(28) || 1) + ' mip levels'
}
const sourcePath = /^(?:appearance|shader|texture|palette|clientdata|object)\/(?:[\w-]+\/)*[\w.-]+\.(?:mgn|lmg|sat|skt|dds|sht|ans|ash|lat|eft|iff|apt|pal|cdf|msh|cmp|lod|flr)$/i

export function SourceReport({ s, library, pack, close }: { s: Session, library: () => void, pack: () => void, close: () => void }) {
  const [error, fail] = useState(''), [busy, wait] = useState(false), [info, show] = useState<Record<string, string>>({})
  const asset = s.doc.assets.find(a=>a.id===s.entry?.root && a.npcSource) ?? s.swgSource, source = asset?.npcSource, files = currentLibrary()
  const missing = source?.paths.filter(p => !files?.has(p)) ?? []
  useEffect(() => {
    let closed = false
    async function examine() {
      if (!files || !source) return
      const details: Record<string, string> = {}
      for (const path of source.paths.filter(p => /\.dds$/i.test(p)).slice(0, 48)) {
        if (closed) return
        if (files.has(path)) details[path] = ddsDescription(await files.read(path))
      }
      if (!closed) show(details)
    }
    void examine().catch(e => { if (!closed) fail(String(e)) })
    return () => { closed = true }
  }, [source, files])
  if (!source || !asset) return <section className="avatar-tool npc-report">
    <p>Select a model imported from your TRE library to see its native files, texture formats and preview limits.</p>
    <button className="primary wide" onClick={library}>Open TRE library</button>
  </section>
  const rigid = !source.bones
  let triangles = 0
  const shapes = new Set<string>()
  s.stage.models.get(asset.id)?.root.traverse(object => {
    if (!('isMesh' in object)) return
    const mesh = object as import('three').Mesh
    triangles += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3
    for (const name of Object.keys(mesh.morphTargetDictionary ?? {})) shapes.add(name)
  })
  async function original() {
    if (!source || !files) return
    wait(true); fail('')
    try {
      const out: Record<string, Uint8Array> = {}
      let size = 0
      for (const path of source.paths) {
        if (!sourcePath.test(path)) throw Error('Unexpected asset path. Reopen the source appearance in the library.')
        const bytes = await files.read(path)
        size += bytes.byteLength
        if (size > 128 * 1024 * 1024) throw Error('This source set exceeds 128 MB. Use a native reference instead.')
        out[path] = bytes
      }
      download('swg-source.zip', new Blob([new Uint8Array(zipSync(out, { level: 0 }))], { type: 'application/zip' }))
    } catch (e) { fail(e instanceof Error ? e.message : String(e)) }
    finally { wait(false) }
  }
  return <section className="avatar-tool npc-report">
    <h3>{s.doc.items[asset.id].name}</h3>
    <code>{source.path}</code><p className="fine">Imported from {source.archive}</p>
    {source.template && <p>Client template <code>{source.template}</code></p>}
    {source.cdf && <p>Outfit <code>{source.cdf}</code></p>}
    {source.extra && <p>Fitted outfit · {source.extra.length} wearable groups</p>}
    <div className="npc-counts"><span>{source.meshes} meshes</span><span>{triangles.toLocaleString()} triangles</span><span>{source.bones} bones</span><span>{source.textures} textures</span><span>{shapes.size} shapes</span></div>
    {!!source.levels && <p>Editing LOD {source.detail ?? 0} of {source.levels} detail {source.levels===1?'level':'levels'}. LOD 0 is the closest view.</p>}
    {!!source.nativeInfo?.length && <details><summary>Detail levels, collision and hardpoints</summary><ul>{source.nativeInfo.map((line,i)=><li key={i}>{line}</li>)}</ul></details>}
    {source.warnings.length > 0 && <details open><summary>Preview limits ({source.warnings.length})</summary><ul>{source.warnings.map((w,i)=><li key={i}>{w}</li>)}</ul></details>}
    <details><summary>Resolved files ({source.paths.length})</summary>
      <ul>{source.paths.map(p => <li key={p}><code>{p}</code>{info[p] && <div>{info[p]}</div>}</li>)}</ul>
    </details>
    {rigid && <p>Pack asset keeps native levels, hardpoints, collision and shader links by default. Choose Rebuild for new geometry.</p>}
    {source.path.endsWith('.sat') && <p>For the exact in-game appearance, choose <strong>Original SAT</strong> in Pack NPC. {source.extra ? 'This includes your fitted outfit.' : <>{!source.cdf && <>For material edits, choose <strong>Native materials</strong>. </>}For a texture-only change, choose <strong>Replace DDS</strong>.</>} To include scene edits, choose <strong>Edited model</strong>.</p>}
    {asset.source && /^data:(?:model\/gltf-binary|application\/octet-stream);base64,/.test(asset.source) && <>
      <button className="secondary wide" onClick={() => download(rigid?'asset-base.glb':'npc-base-rig.glb', asset.source!)}>{rigid?'Save base model':'Save base rig'} · GLB</button>
      <p className="fine">{rigid ? 'Includes the imported geometry and color maps before scene edits. Use Save GLB for the edited scene.' : 'Includes the rig, color maps and available shape controls before scene edits. For the edited model with motion clips, use Pack NPC.'}</p>
    </>}
    <p className="fine">The source ZIP copies the listed files unchanged from the currently linked client for local tool use. It excludes scene edits and may still depend on other game files.</p>
    {missing.length ? <button className="secondary wide" onClick={library}>Reconnect archives · {missing.length} missing</button>
      : <button className="secondary wide" disabled={busy} onClick={() => void original()}>Save original files · ZIP</button>}
    {error && <p role="alert">{error}</p>}
    <div className="npc-options"><button className="primary" onClick={close}>{rigid?'Edit asset':'Edit NPC'}</button>{!rigid && files && <button className="secondary" onClick={()=>{close();s.select(asset.id);s.animationMode()}}>Browse animations</button>}<button className="secondary" onClick={pack}>{rigid?'Pack asset':'Pack NPC'}</button></div>
  </section>
}
