import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Box, Check, ChevronRight, FileArchive, FolderOpen, Layers, MonitorPlay, Search, ShieldCheck, X } from 'lucide-react'
import { toolsUrl } from '../links'
import { indexTreFiles, isStatic, mergeVolumes, type Catalog, type NpcDemo } from './treLibrary'
import { animationCatalog } from './animation'
import { inspectGeometry } from './appearance'
import { Wardrobe } from './Wardrobe'
import { PatchEditor, clearPendingPatch, hasPendingPatch } from './PatchEditor'
import { currentLibrary, linkLibrary, loadNpc } from './sources'
import type { Session } from '../session'
import './npc.css'

const categories: [Catalog,string][] = [['models','Whole models'],['outfits','Outfits'],['mounts','Mounts'],['creatures','Creatures'],['weapons','Weapons'],['objects','Props'],['parts','Mesh parts']]
const problem = (e: unknown) => e instanceof Error ? e.message : String(e)
const count = (n:number, word:string) => n.toLocaleString()+' '+word+(n===1?'':word==='mesh'?'es':'s')
const archives = (files:File[]) => files.filter(f=>/\.tre$/i.test(f.name) && (!f.webkitRelativePath || f.webkitRelativePath.split('/').length===2))

async function droppedFolder(entry:FileSystemDirectoryEntry) {
  const reader=entry.createReader(), files:File[]=[]
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((ok,fail)=>reader.readEntries(ok,fail))
    if (!batch.length) return files
    for (const item of batch) if (item.isFile && /\.tre$/i.test(item.name)) {
      files.push(await new Promise<File>((ok,fail)=>(item as FileSystemFileEntry).file(ok,fail)))
      if (files.length>512) throw Error('Choose a folder with at most 512 TRE archives.')
    }
  }
}

export function LibraryDialog({s, initial, close, open, create, inspect}: {
  s: Session, initial?: File[], close: () => void, open: (file: File) => void, create: () => void, inspect: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), project = useRef<HTMLInputElement>(null)
  const [library, setLibrary] = useState(currentLibrary)
  const [query, search] = useState(''), [busy, wait] = useState(''), [error, fail] = useState(''), [over, hover] = useState(false)
  const [wardrobe, dress] = useState<NpcDemo>()
  const [picked, pick] = useState<NpcDemo>()
  const task = useRef<AbortController | null>(null)
  const folder = useRef<HTMLInputElement>(null)
  const [scope, category] = useState<Catalog>('models'), [limit, show] = useState(80)
  const [patch, browse] = useState<string>()
  const [view, chooseDetail] = useState<{item:NpcDemo,detail:number}>()
  const [status, report] = useState<{item:NpcDemo, detail:number, levels?:number, text?:string, issue?:string}>()
  const results = useMemo(() => {
    if (!library) return []
    const found = library.search(query.trim(), limit+1, scope)
    if (scope!=='models'||query.trim()) return found
    return [...new Set([...library.demos,...found])]
  },[scope,library,query,limit])
  const selected = results.find(d => d.path===picked?.path) ?? results[0]
  const detail = selected && view?.item===selected ? view.detail : 0
  const checked = selected && status?.item===selected && status.detail===detail ? status : undefined
  const linked = !!library
  const missingBase = library?.archives.some(f=>/^data_skeletal_mesh_/i.test(f)) && !library?.archives.some(f=>/^data_other_00\.tre$/i.test(f))
  const hint = missingBase ? 'Add data_other_00.tre for the model definitions and skeletons. Include the texture and patch archives for outfits and materials.'
    : 'Choose the game folder containing the core, art, skeleton, texture and patch TREs, or add the missing archives below.'
  useEffect(()=>{
    if (!selected || !library || busy) return
    let cancelled = false
    if (isStatic(selected)) void import('./staticMesh').then(m=>m.resolveStatic(library,selected.path,true,detail)).then(result=>{
      if (!cancelled) report({item:selected,detail,levels:result.levels,text:count(result.meshes,'mesh')+' · Static model'})
    }).catch(e=>{ if (!cancelled) report(last=>({item:selected,detail,levels:last?.item===selected?last.levels:undefined,issue:problem(e)})) })
    else void inspectGeometry(library,{...selected,detail}).then(result=>{
      if (!cancelled) report({item:selected,detail,levels:result.levels,text:[count(result.meshes,'mesh'),count(result.skeletons,'skeleton'), result.missingShaders ? 'Missing shaders' : ''].filter(Boolean).join(' · ')})
    }).catch(e=>{ if (!cancelled) report(last=>({item:selected,detail,levels:last?.item===selected?last.levels:undefined,issue:problem(e)})) })
    return ()=>{ cancelled=true }
  },[library,selected,busy,detail])
  const other = s.doc.assets.some(a => a.kind !== 'Light' && !s.doc.items[a.id]?.deleted)
  function switchScope(next:Catalog) {
    chooseDetail(undefined); category(next); pick(undefined); search(''); show(80); fail('')
  }
  const changeLibrary = () => !hasPendingPatch(library) || window.confirm('Changing archives will discard your pending file patch. Continue?')
  async function link(files:File[], replace=false) {
    if (busy) return
    if (files.length===1 && /\.(glb|zip|swgs|swgstudio|etek|json)$/i.test(files[0].name)) return open(files[0])
    const next=archives(files)
    if (!next.length) return fail('No TRE archives found. Select the folder that directly contains your game’s .tre files.')
    if (!changeLibrary()) return
    const combined=replace ? next : mergeVolumes(library?.volumes ?? [],next)
    const controller = new AbortController()
    task.current = controller
    wait('Reading archive directories…'); fail('')
    try {
      const found = await indexTreFiles(combined, (i, n, file) => wait('Indexing ' + file + ' · ' + i + ' / ' + n), controller.signal)
      if (controller.signal.aborted) return
      clearPendingPatch(library)
      linkLibrary(found)
      s.emit()
      setLibrary(found); report(undefined)
      if (library && !replace && !library.models && found.models && scope==='parts') switchScope('models')
      else if (!library || replace) switchScope(found.models || (!found.counts.objects && !found.counts.weapons) ? 'models' : found.counts.weapons ? 'weapons' : 'objects')
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : String(e))
    } finally { if (task.current === controller) { task.current = null; wait('') } }
  }
  async function add(demo: NpcDemo) {
    if (busy || !library || !checked || checked.issue || (checked.item!==demo && wardrobe?.path!==demo.path)) return
    wait('Resolving ' + demo.path + '…'); fail('')
    try {
      // A fitted outfit replaces the mobile template's wearables. Keep the
      // underlying SAT as its source so the old CDF is never applied twice.
      const fitted = demo.extra && demo.sat ? library.search(demo.sat,1,'models')[0] : undefined
      if (demo.extra && demo.sat && fitted?.path!==demo.sat) throw Error('Reconnect the base model before changing this outfit.')
      await loadNpc(s, fitted ? {...fitted, name:demo.name, extra:demo.extra} : {...demo,detail:demo.extra ? 0 : detail})
      close()
      inspect()
    } catch (e) { fail(e instanceof Error ? e.message : String(e)) }
    finally { wait('') }
  }
  useEffect(() => {
    const dialog = modal.current!
    folder.current!.setAttribute('webkitdirectory','')
    dialog.showModal()
    dialog.querySelector<HTMLButtonElement>('.npc-drop')?.focus({ preventScroll: true })
    if (initial?.length) void link(initial)
    return () => { task.current?.abort(); dialog.close() }
  }, [])
  return <dialog className="npc-library" aria-label="SWG Tools" ref={modal} aria-busy={!!busy}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}
    onDragOver={e => { e.preventDefault(); e.stopPropagation(); hover(true) }}
    onDragLeave={() => hover(false)}
    onDrop={e => {
      e.preventDefault(); e.stopPropagation(); hover(false)
      if (patch!==undefined || wardrobe || busy) return
      const entry=e.dataTransfer.items[0]?.webkitGetAsEntry?.()
      if (entry?.isDirectory) void droppedFolder(entry as FileSystemDirectoryEntry).then(files=>link(files,true)).catch(e=>fail(problem(e)))
      else void link([...e.dataTransfer.files])
    }}>
    <div className="npc-head"><img src="./mark.svg" alt=""/><strong>SWG Tools</strong><a href={toolsUrl} target="_blank" rel="noreferrer">swg.tools ↗</a>
      <button aria-label="Close library" disabled={!!busy} onClick={close}><X size={17}/></button>
    </div>
    <input ref={folder} type="file" aria-label="SWG game folder" hidden multiple onChange={e => {
      if (e.target.files?.length) void link([...e.target.files],true)
      e.target.value=''
    }}/>
    <input ref={input} type="file" multiple accept=".tre" hidden aria-label="SWG archives" onChange={e => { void link([...e.target.files ?? []]); e.target.value = '' }}/>
    <input ref={project} type="file" accept=".swgs,.swgstudio,.etek,.json,.glb,.zip" hidden aria-label="Open a project or model" onChange={e => { const file = e.target.files?.[0]; if (file) open(file); e.target.value = '' }}/>
    {library && patch!==undefined ? <PatchEditor animate={path=>{close();s.animationMode(path)}} library={library} initial={patch||undefined} close={()=>browse(undefined)}/> :
    library && wardrobe ? <Wardrobe library={library} base={wardrobe} key={wardrobe.path} busy={!!busy} error={error} close={()=>{dress(undefined);fail('')}}
      open={extra=>void add({...wardrobe,extra,name:wardrobe.name+' outfit'})}/> :
    <div className="npc-body">
      <div className={linked?'npc-intro npc-linked':'npc-intro'}>
        <div className="npc-tag">Star Wars Galaxies</div>
        <h1>{linked ? 'Game library' : 'Open or create a game asset'}</h1>
        {!linked && <p>Open a complete character, outfit, mount, creature, weapon or prop from your game. You can also import a GLB for conversion or build a prop from parts.</p>}
      </div>
      {!library ? <>
        <button className={'npc-drop'+(over?' over':'')} disabled={!!busy} onClick={()=>folder.current?.click()}>
          <FolderOpen size={27}/><span><strong>Choose game folder</strong><small>Select the folder containing your TREs. The editor links models, skeletons, clothing and textures across archives.</small></span><ArrowRight size={18}/>
        </button>
        <button className="npc-choose-tre" disabled={!!busy} onClick={()=>input.current?.click()}><FileArchive size={17}/>Choose TRE archives</button>
      </> : <>
        <div className="npc-index"><div><Check size={15}/>{count(library.archives.length,'archive')} · {count(library.files,'file')}</div>
          <button disabled={!!busy} onClick={()=>folder.current?.click()}>Choose game folder</button>
          <button disabled={!!busy} onClick={()=>input.current?.click()}>Add archives</button>
          <button disabled={!!busy} onClick={()=>{if (!changeLibrary()) return;clearPendingPatch(library);linkLibrary(undefined);s.emit();setLibrary(undefined);switchScope('models')}}>Disconnect</button></div>
        <div className="npc-categories" role="group" aria-label="Asset categories">
          {categories.map(([id,name])=><button key={id} disabled={!!busy} aria-pressed={scope===id} onClick={()=>switchScope(id)}>{name}</button>)}
          <button disabled={!!busy} onClick={()=>{close();s.animationMode()}}>Animations · {animationCatalog(library).length.toLocaleString()}</button>
          <button disabled={!!busy} onClick={()=>browse('')}>All files</button>
        </div>
        <label className="npc-query"><Search size={17}/><input placeholder={scope==='models'?'Search complete models by name or path':'Search by name or file path'} aria-label="Search SWG files"
          value={query} disabled={!!busy} onChange={e=>{chooseDetail(undefined);pick(undefined);show(80);search(e.target.value);fail('')}}/>
          <small>{library.counts[scope].toLocaleString()} total</small></label>
        {scope==='outfits' && <p className="npc-note">Select a dressed NPC to edit its outfit, or open a garment on its own. To start fresh, <button onClick={()=>switchScope('models')}>choose a base model</button> and select Build outfit.</p>}
        {scope==='parts' && <p className="npc-note">These files may contain only one body part or detail level. Use Whole models for assembled characters.</p>}
        {results.length ? <>
          <div key={scope+query} className="npc-results" role="group" aria-label="TRE appearances">
            {results.slice(0,limit).map(d=><button key={d.path} disabled={!!busy} aria-pressed={selected?.path===d.path} onClick={()=>{chooseDetail(undefined);pick(d);fail('')}}>
              <b>{d.kind.toUpperCase()}</b><span><strong>{d.name}{d.cdf?' · Outfit':''}</strong><small title={d.path}>{d.path}</small></span>{selected?.path===d.path && <Check size={16}/>}
            </button>)}
            {results.length>limit && <button className="npc-more" onClick={()=>show(limit+80)}>Show more</button>}
          </div>
          {selected && <div className="npc-choice"><span><strong>{selected.name}</strong>{checked?.text ?? (checked?.issue?'Incomplete model':'Checking files…')}<small>{selected.archive}</small></span>
            {status?.item===selected && (status.levels ?? 0)>1 && <label className="native-detail">Detail
              <select disabled={!!busy} aria-label="Detail level" value={detail} onChange={e=>{chooseDetail({item:selected,detail:Number(e.target.value)});fail('')}}>
                {Array.from({length:status.levels!},(_,i)=><option key={i} value={i}>LOD {i}{i===0?' · Near':i===status.levels!-1?' · Far':''}</option>)}
              </select></label>}
            {(selected.kind==='npc' || scope==='models' && selected.kind==='sat') && <button className="secondary" disabled={!!busy || !checked || !!checked.issue} onClick={()=>{dress(selected);fail('')}}>{selected.cdf?'Edit outfit':'Build outfit'}</button>}
            <button disabled={!!busy || !checked || !!checked.issue} className="primary" onClick={()=>void add(selected)}>{other?'Add to scene':'Open in editor'}<ArrowRight size={16}/></button></div>}
          {checked?.issue && !busy && <div className="npc-missing" role="alert"><strong>{checked.issue}</strong><p>{hint}</p>
            <button onClick={()=>input.current?.click()}>Add missing archives</button> <button onClick={()=>browse(selected.path)}>Inspect file</button></div>}
        </> : <div className="npc-missing">
          {scope==='models' && !library.models ? <>
            <strong>{library.parts ? 'Only individual parts are linked' : 'No character definitions found'}</strong>
            <p>{hint}</p>
            <button disabled={!!busy} onClick={()=>folder.current?.click()}>Link game folder</button>
          </> : <><strong>{query?'No matching assets in this category':'No assets in this category'}</strong>
            <p>Try another category or search the entire library in All files.</p>
            <button onClick={()=>browse('')}>Browse all files</button></>}
        </div>}
        {library.warnings.length>0 && <details><summary>{library.warnings.length} archive notices</summary>{library.warnings.map((w,i)=><p key={i}>{w}</p>)}</details>}
      </>}
      {busy && <div className="npc-index" role="status">{busy}{task.current && <button onClick={() => task.current?.abort()}>Cancel</button>}</div>}
      {error && <div role="alert">{error}{library && selected && !busy && <p><button onClick={()=>browse(selected.path)}>Inspect file</button> or add the missing archives above.</p>}</div>}
      <div className="npc-other">
        <button disabled={!!busy} onClick={() => project.current?.click()}><FolderOpen size={19}/><span><strong>Open a file</strong><small>Project, GLB or SWG rig ZIP</small></span><ChevronRight size={16}/></button>
        <button disabled={!!busy} onClick={create}><Box size={19}/><span><strong>Build a prop or weapon</strong><small>Model from parts</small></span><ChevronRight size={16}/></button>
      </div>
      {!library && <div className="npc-flow"><span><Box size={14}/>Model & rig</span><ChevronRight size={13}/><span><Layers size={14}/>Pack for SWG</span><ChevronRight size={13}/><span><MonitorPlay size={14}/>Test offline</span></div>}
    </div>}
    <div className="npc-bottom"><span><ShieldCheck size={15}/>TRE files stay on this device.</span><button disabled={!!busy} onClick={close}>{other ? 'Return to scene' : 'Open empty editor'}<ArrowRight size={14}/></button></div>
  </dialog>
}
