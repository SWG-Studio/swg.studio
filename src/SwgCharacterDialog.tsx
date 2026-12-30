import { useEffect, useMemo, useRef, useState } from 'react'
import { zipSync } from 'three/addons/libs/fflate.module.js'
import { currentLibrary, registration } from './npc/sources'
import { preserveMobileCollision } from './npc/skeletalCollision'
import { outfitCdf } from './npc/outfit'
import { nativePaint } from './npc/skeletalPaint'
import { nativeReskin } from './npc/reskin'
import { ddsDescription } from './npc/SourceReport'
import { checkTexture } from './npc/validation'
import { Playtest } from './npc/Playtest'
import { npcPackage, registryPath, validateNpc } from './npc/package'
import { npcReferenceFiles, characterFiles, characterGlb, gameCharacter, planMotions, readClips, roles, type Motions } from './swgCharacter'
import { buildTre, readTre, treCrc, type Tre } from './tre'
import { download, type Session } from './session'
import './autorig.css'

type Output = 'kit' | 'new' | 'add' | 'glb' | 'zip'
const outputs: { id: Output, title: string, about: string }[] = [
  { id: 'kit', title: 'Client install kit', about: 'Verified TRE, installation and removal script, validation report and offline test.' },
  { id: 'new', title: 'New TRE', about: 'One archive with only this character. Best for sharing or testing.' },
  { id: 'add', title: 'Add to a TRE', about: 'Saves a copy of an archive you choose, with the character added.' },
  { id: 'glb', title: 'GLB, no TRE', about: 'Model and motions for compatible glTF clients.' },
  { id: 'zip', title: 'Loose files', about: 'The same SWG files in folders, zipped, for editing or packing yourself.' },
]
const required = ['idle', 'walk', 'run']
const plain = (name: string) => name.toLowerCase().replace(/\.[a-z]+$/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)
const megabytes = (size: number) => size > 1e9 ? (size/1e9).toFixed(1)+' GB' : size > 1e6 ? Math.round(size/1e6)+' MB' : Math.max(1, Math.round(size/1e3))+' KB'
type Done = { output: Output, file: string, size: number, template: string, name: string, report: string, archive?: Blob }

export const swgCharacters = (s: Session) => s.doc.assets.filter(a => (a.kind === 'GLB' || a.kind === 'Character') && !s.doc.items[a.id].deleted && s.stage.models.get(a.id)?.bindings.length)

// Default to the least destructive export that includes the user's edits.
// Missing source data and changed topology require the explicit rebuild path.
function defaultAppearance(s:Session,id:string) {
  const source=s.doc.assets.find(a=>a.id===id)?.npcSource, model=s.stage.models.get(id)
  if (!model || !source?.path.endsWith('.sat') || !currentLibrary()?.has(source.path) || source.rebuilt) return 'edit'
  let paint=false
  for (const entry of model.entries) {
    const item=s.doc.items[entry.id]
    if (!item || item.deleted || item.hidden || item.jointOffset || item.motion || item.bodyTake || item.morphs?.some(v=>v!==0)
      || Object.keys(item.keys).length || (['position','rotation','scale'] as const).some(k=>item[k].some((v,i)=>v!==entry.initial[k][i]))) return 'edit'
    const color=entry.object.userData.swgOriginalColor
    if (item.swgShader!==undefined) paint=true
    if (!entry.parent || !entry.slots.length) continue
    if (!color) return 'edit'
    for (const slot of entry.slots) {
      const surface=s.doc.materials[slot]
      if (surface && (surface.color!==color || surface.maps || surface.pattern || surface.photo)) paint=true
    }
  }
  return paint ? (source.extra || source.cdf ? 'edit' : 'paint') : 'reference'
}

export function SwgCharacter({ s, close, autoRig }: { s: Session, close: () => void, autoRig: () => void }) {
  const models = swgCharacters(s)
  const [chosen, choose] = useState(() => models.find(a => a.id === s.entry?.root)?.id ?? models.at(-1)?.id ?? '')
  const title = s.doc.items[chosen]?.name ?? ''
  const provenance = models.find(a => a.id === chosen)?.npcSource
  const sat = provenance?.path
  const maps = provenance?.paths.filter(p => /^texture\/(?:[\w-]+\/)*[\w.-]+\.dds$/i.test(p)) ?? []
  const [levels, setLevels] = useState(4)
  const [clothing, setClothing] = useState('')
  const [hardpoints, setHardpoints] = useState<'auto'|'none'>('auto')
  const [collision, setCollision] = useState<'auto'|'inherit'>('auto')
  const [appearance, setAppearance] = useState(()=>defaultAppearance(s,chosen))
  const [texture, pickTexture] = useState(''), [replacement, replaceTexture] = useState<File>()
  const [stock, setStock] = useState<Uint8Array>()
  const [unsupported, skip] = useState<string[]>([])
  const [includeTable, include] = useState(false)
  const [output, setOutput] = useState<Output>('kit'), [label, setLabel] = useState(title), [stem, setStem] = useState(plain(title))
  const [clips, setClips] = useState<Awaited<ReturnType<typeof readClips>>>(), [loaded, load] = useState(false)
  const [picked, pick] = useState<Motions>({}), [tre, setTre] = useState<Tre & { name: string }>()
  const [busy, work] = useState(false), [error, fail] = useState(''), [done, finish] = useState<Done>()
  const input = useRef<HTMLInputElement>(null), model = s.stage.models.get(chosen)

  useEffect(() => {
    let current = true
    load(false); pick({}); setLabel(title); setStem(plain('npc_' + title)); setAppearance(defaultAppearance(s,chosen)); pickTexture(''); replaceTexture(undefined); fail('')
    // Meshes with unusual data still export from the timeline.
    readClips(s.doc.assets.find(a => a.id === chosen)?.source).catch(() => undefined).then(found => { if (current) { setClips(found); load(true) } })
    return () => { current = false }
  }, [chosen])
  const original = !!sat?.endsWith('.sat') && appearance !== 'edit' && output !== 'glb'
  const reskin = original && appearance === 'reskin'
  const paint = original && appearance === 'paint' && !provenance?.extra && !provenance?.cdf
  useEffect(() => {
    let cancelled = false
    setStock(undefined)
    if (!reskin) return
    async function read() {
      const files = currentLibrary()
      if (!files) throw Error('Reconnect your client archives in TRE library first.')
      let found = false
      skip([])
      for (const path of maps.slice(0, 64)) {
        if (cancelled) return
        try {
          const data = await files.read(path)
          if (cancelled) return
          checkTexture(data)
          if (!found) {
            found = true
            pickTexture(selected => selected || path)
          }
        } catch {
          if (!cancelled) skip(prev => [...prev,path])
        }
      }
      if (!found && !cancelled) fail('Choose a supported texture. Replacement requires a 2D DXT1, DXT3 or DXT5 map with a full mip chain up to 2 MB.')
    }
    void read().catch(e => { if (!cancelled) fail(e instanceof Error ? e.message : String(e)) })
    return () => { cancelled = true }
  }, [reskin, provenance])
  useEffect(() => {
    let cancelled = false
    setStock(undefined)
    replaceTexture(undefined)
    if (!reskin || !texture) return
    async function loadSelected() {
      const files = currentLibrary()
      if (!files) throw Error('Reconnect your TRE library.')
      const data = await files.read(texture)
      checkTexture(data)
      if (!cancelled) setStock(data)
    }
    void loadSelected().catch(e => { if (!cancelled) fail(e instanceof Error ? e.message : String(e)) })
    return () => { cancelled = true }
  }, [reskin, texture])
  const registry = currentLibrary()?.has(registryPath)
  const plan = useMemo(() => model && loaded ? planMotions(clips, model, s.doc) : undefined, [model, clips, loaded])
  const motions: Motions = { ...plan?.motions, ...picked }
  const ready = roles.filter(r => motions[r.id])

  if (!models.length) return <div className="avatar-tool auto-rig">
    <p>Open a TRE appearance or import a GLB with a skeleton. A model without bones needs Auto-rig first.</p>
    <button className="primary wide" onClick={autoRig}>Auto-rig a model</button>
    <button className="secondary wide" onClick={close}>Close</button>
  </div>
  if (done) return <section className="avatar-tool auto-rig npc-report">
    <h3 role="status">{done.file} · {megabytes(done.size)}</h3>
    {done.output === 'glb' ? <p>Open this GLB in your target client and check its motion clips.</p> : <>
      {done.output === 'kit' ? <p>Extract the ZIP into its own folder. Review README.txt and VALIDATION.txt before installing on a test client.</p>
        : <p>Keep a backup when replacing assets. Use the client install kit for registration and removal instructions.</p>}
      <p>Shared template for the server operator</p>
      <pre className="copyable">{done.template}</pre>
      {done.archive && <Playtest name={done.name} path={done.template} archive={done.archive}/>}
      <details><summary>Validation and dependencies</summary><pre>{done.report}</pre></details>
      <p className="fine">The server still controls the NPC’s spawn, AI and stats. Test with a matching client before distribution.</p>
    </>}
    <div className="npc-options"><button className="primary" onClick={close}>Done</button>
    <button className="secondary" onClick={() => { replaceTexture(undefined); finish(undefined) }}>Export another way</button></div>
  </section>

  async function openTre(file?: File) {
    if (!file) return
    fail('')
    try { setTre({ ...await readTre(file), name: file.name }) } catch (e) { setTre(undefined); fail(e instanceof Error ? e.message : String(e)) }
  }
  async function save() {
    if (!model || busy || (output === 'add' && !tre)) return
    work(true); fail('')
    const project = s.doc
    await new Promise(r => setTimeout(r, 30))
    try {
      const name = label.trim(), template = 'object/mobile/shared_' + stem + '.iff'
      const result = (file: string, blob: Blob, report = '', archive?: Blob) => {
        if (project !== s.doc) throw Error('Your scene changed. Review the changes and build again.')
        download(file, blob)
        finish({ output, file, size: blob.size, template, report, archive, name })
      }
      const source = original ? sat : undefined
      if (source && (!currentLibrary()?.has(source) || (provenance?.cdf && !currentLibrary()?.has(provenance.cdf)))) throw Error('Reconnect the original client TREs before using this appearance.')
      if (output === 'kit' && currentLibrary()?.has(template))
        throw Error('This template is already installed. Choose a unique file name for your NPC.')
      const character = source ? undefined : await gameCharacter(model, project, clips, motions, output==='glb'
        ? {levels:1,hardpoints:'none',collision:'inherit'}
        : {levels,hardpoints,collision,clothing,library:currentLibrary()})
      if (output === 'glb' && character) {
        result(stem + '.glb', await characterGlb(character, name))
        return
      }
      if (reskin && (!replacement || !stock || replacement.size > 2_000_000))
        throw Error('Choose a matching replacement DDS of up to 2 MB.')
      const fitted = source && provenance?.extra ? 'clientdata/npc/studio_'+stem+'.cdf' : undefined
      if (fitted && currentLibrary()?.has(fitted)) throw Error('This outfit file is already installed. Choose a unique file name.')
      const files = paint && provenance ? await nativePaint(stem,name,provenance,currentLibrary()!,model,project)
        : reskin && source
        ? await nativeReskin(stem, name, source, currentLibrary()!, texture, new Uint8Array(await replacement!.arrayBuffer()), provenance?.cdf)
        : source ? npcReferenceFiles(stem, name, source, fitted ?? provenance?.cdf) : characterFiles(character!, stem, name)
      if (source && provenance) await preserveMobileCollision(files,stem,provenance,currentLibrary()!)
      if (fitted) files[fitted] = outfitCdf(provenance!.extra!)
      const report = validateNpc(stem, files, source ? currentLibrary() : undefined)
      if (output === 'kit') {
        const bundle = await npcPackage(stem, name, files, { crcTable: includeTable ? await registration() : undefined })
        result(bundle.name, new Blob([new Uint8Array(bundle.archive)], { type: 'application/zip' }), bundle.report, bundle.tre)
        return
      }
      if (output === 'zip') {
        result(stem + '-swg.zip', new Blob([new Uint8Array(zipSync(files))], { type: 'application/zip' }), report)
        return
      }
      const built = await buildTre(files, output === 'add' ? tre : undefined)
      const message = 'Added ' + (built.added - built.replaced) + ' new files and replaced ' + built.replaced + '. The archive holds ' + built.total.toLocaleString() + ' files.'
      result(output === 'add' ? tre!.name : stem + '.tre', built.blob, report + '\n' + message, built.blob)
    } catch (e) { fail(e instanceof Error ? e.message : String(e)) } finally { work(false) }
  }
  const clash = output === 'add' && tre && new Set(tre.entries.map(e => e.crc)).has(treCrc(`object/mobile/shared_${stem}.iff`))
  return <form className="avatar-tool auto-rig" onSubmit={e => { e.preventDefault(); void save() }}>
    {models.length > 1 && <label>Character<select aria-label="Character to export" value={chosen} onChange={e => choose(e.target.value)}>
      {models.map(a => <option key={a.id} value={a.id}>{s.doc.items[a.id].name}</option>)}
    </select></label>}
    <div className="rig-choices swg-outputs" role="radiogroup" aria-label="Save as">
      {outputs.map(o => <button type="button" key={o.id} role="radio" aria-checked={output === o.id} onClick={() => { setOutput(o.id); if (o.id === 'glb') replaceTexture(undefined); fail('') }}><strong>{o.title}</strong><span>{o.about}</span></button>)}
    </div>
    {sat?.endsWith('.sat') && output !== 'glb' && <>
      <label>Appearance<select aria-label="Appearance" value={appearance} onChange={e => { setAppearance(e.target.value); pickTexture(''); replaceTexture(undefined); fail('') }}>
        <option value="edit">Edited model · rebuild the rig and materials</option>
        <option value="reference">Original SAT · {provenance?.extra?'include fitted outfit':'use the installed appearance'}</option>
        {!provenance?.extra && !provenance?.cdf && <option value="paint">Native materials · keep original LODs and rig</option>}
        {!!maps.length && !provenance?.extra && <option value="reskin">Replace DDS · keep native rig and shaders</option>}
      </select></label>
      {paint ? <p className="fine">Apply material edits to the original geometry and keep the client’s detail levels, skeleton, hardpoints and animations. Use a native palette swatch on a customizable surface. In-game customization can override its default. Other scene edits are excluded.</p>
      : reskin ? <div className="npc-reskin">
        <p className="fine">{provenance?.cdf ? 'Replace a base SAT texture. To patch a wearable texture, use All files in the library.' : 'Change one texture across the original detail levels.'} This preserves native animation and excludes other scene edits.</p>
        <label>Original texture<select value={texture} onChange={e => { setStock(undefined); pickTexture(e.target.value); fail('') }}>
          {maps.slice(0,64).map(path => <option key={path} value={path} disabled={unsupported.includes(path)}>
            {path}{unsupported.includes(path) ? ' · unsupported' : ''}
          </option>)}
        </select></label>
        {stock && <>
          <div>{ddsDescription(stock)}</div>
          <button type="button" className="secondary wide" onClick={() =>
            download(texture.split('/').pop()!, new Blob([new Uint8Array(stock)]))}>Save original DDS</button>
          <p className="fine">Edit the DDS in Blender or another texture editor. Match its dimensions, compression and mip levels. Keep alpha masks intact.</p>
          <label>Replacement DDS<input key={texture} type="file" accept=".dds" required
            onChange={e => { replaceTexture(e.target.files?.[0]); fail('') }}/></label>
        </>}
      </div> : original ? <p className="fine">Uses {sat}{provenance?.cdf ? ' and its installed outfit' : ''} from your client, with all its original detail levels, shaders and animations. {provenance?.extra ? 'The package includes a new outfit file that references the selected clothing.' : 'Only the name and template change.'} Scene edits are excluded.</p>
        : <p className="fine">Rebuilds from the visible rig. The current shape is baked into the mesh. Original SAT keeps native shaders, blend targets and animation tables.</p>}
    </>}
    {output === 'kit' && (registry ? <label className="npc-registry"><input type="checkbox" checked={includeTable} onChange={e => include(e.target.checked)}/>Include the linked client’s template registry with this NPC added. For use with this client build only.</label>
      : <p className="fine">No template registry linked. Add the client compatibility TRE in TRE library for registration, or ask the server operator to register the shared template.</p>)}
    {output === 'add' && <div className="tre-file">
      <button type="button" className="secondary wide" onClick={() => input.current?.click()}>{tre ? 'Choose another TRE' : 'Choose a TRE'}</button>
      <input ref={input} hidden type="file" accept=".tre" aria-label="TRE archive" onChange={e => { void openTre(e.target.files?.[0]); e.target.value = '' }}/>
      {tre && <p className="fine">{tre.name} · {tre.entries.length.toLocaleString()} files · {megabytes(tre.blob.size)}</p>}
      {clash && <p className="warning">This TRE already has a character with that file name. It will be replaced.</p>}
    </div>}
    <label>Name in the game<input value={label} maxLength={80} required onChange={e => { setLabel(e.target.value); setStem(plain('npc_' + e.target.value)) }}/></label>
    <label>File name<input value={stem} maxLength={40} required pattern="[a-z0-9_]+" title="Lower-case letters, numbers and underscores" onChange={e => setStem(e.target.value)}/></label>
    {!original && output!=='glb' && <details className="rig-settings">
      <summary>Game details · up to {levels} LOD{levels===1?'':'s'} · {hardpoints==='auto'?'hardpoints':'no hardpoints'} · {collision==='auto'?'fit collision':'inherited collision'}</summary>
      <label>Detail levels<select value={levels} onChange={e=>setLevels(Number(e.target.value))}>
        {[1,2,3,4].map(n=><option value={n} key={n}>{n===1?'1 · full detail only':n+' · progressively reduced meshes'}</option>)}
      </select></label>
      <label>Clothing occlusion<select value={clothing} onChange={e=>setClothing(e.target.value)}>
        <option value="">Keep imported clothing zones</option>
        <option value="appearance/hum_m.sat">Fit to human male body</option>
        <option value="appearance/hum_f.sat">Fit to human female body</option>
        {sat?.endsWith('.sat') && !/^appearance\/hum_[mf]\.sat$/.test(sat) && <option value={sat}>Fit to original body</option>}
        <option value="off">No clothing zones</option>
      </select></label>
      <p className="fine">{clothing==='off'?'Wearables will not hide this body.':clothing
        ? 'Use a bare body in the same rest pose as the linked reference. Fitting projects its zones onto all visible surfaces. Inspect cuffs and seams in game.'
        : 'Native zones follow edits at every detail level. For a custom body without zones, choose a linked reference to fit them.'}</p>
      <label>Hardpoints<select value={hardpoints} onChange={e=>setHardpoints(e.target.value==='auto'?'auto':'none')}>
        <option value="auto">Keep matching attachments or use known bones</option><option value="none">Omit hardpoints</option>
      </select></label>
      <label>Mobile collision<select value={collision} onChange={e=>setCollision(e.target.value==='auto'?'auto':'inherit')}>
        <option value="auto">Fit to the character</option><option value="inherit">Inherit the mobile template settings</option>
      </select></label>
      <p className="fine">The client tests hits on the skinned surface. Mobile movement uses the creature template. Check attachment positions in the target client.</p>
    </details>}
    {!original && <details className="rig-settings">
      <summary>{plan ? `${ready.length} motions: ${ready.map(r => r.label.toLowerCase()).join(', ')}` : 'Reading motions…'}</summary>
      {plan && roles.map(role => <label key={role.id} className="motion-row">{role.label}<select aria-label={role.label+' motion'} value={motions[role.id] ?? ''}
        onChange={e => pick({ ...picked, [role.id]: e.target.value || undefined })}>
        {!required.includes(role.id) && <option value="">None</option>}
        {plan.sources.map(source => <option key={source.id} value={source.id}>{source.label}</option>)}
      </select></label>)}
    </details>}
    {error && <p role="alert">{error}</p>}
    <button className="primary wide" disabled={busy || (reskin && (!replacement || !stock)) || (!original && !plan) || !label.trim() || !stem || output === 'add' && !tre}>{busy ? 'Building…' : output === 'kit' ? 'Build install kit' : output === 'glb' ? 'Save GLB' : output === 'zip' ? 'Save files' : 'Save TRE'}</button>
  </form>
}
