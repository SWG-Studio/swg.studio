import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowUpFromLine, Blocks, ChevronDown, CircleAlert, CircleCheck, Download, FilePlus, FolderOpen, Keyboard, Layers, Menu as Bars, Mouse, PlugZap, Redo2, Save, Undo2, X, PersonStanding, Search, User, Package, ShieldCheck } from 'lucide-react'
import '@fontsource-variable/inter'
import './style.css'
import './workspace.css'
import { StudioSwitcher } from './StudioSwitcher'
import studioIcon from '../branding/workspace-avatar.png'
import { channels, shapes, type Channel, type Kind, type Shape } from './project'
import { Session, download } from './session'
import { home } from './stage'
import { AgentLink } from './agent'
import { Connect, agentLabel } from './Connect'
import { Live } from './live/live'
import { Chat } from './Chat'
import { Invitation, Tags } from './Share'
import { Menu, Option, Icon } from './controls'
import { Library, AddMenu } from './Library'
import { Inspector } from './Inspector'
import { WorkspaceGuide } from './WorkspaceGuide'
import { dragged, keep, MaterialMaker, pickFiles, texturesOf } from './MaterialPanel'
import { readMaterial, readTextures } from './material/files'
import { readPanorama } from './material/panorama'
import { CompareDialog, ReferencePicker, ReferenceView } from './ReferenceView'
import { readReference } from './reference'
import { CheckDialog } from './CheckDialog'
import { Labels } from './PresentPanel'
import { labelled } from './present'
import { Timeline } from './Timeline'
import { Viewport } from './Viewport'
import { AutoRig } from './AutoRig'
import { SwgCharacter } from './SwgCharacterDialog'
import { LibraryDialog } from './npc/LibraryDialog'
import { PackStatic, staticAssets } from './npc/PackStatic'
import { SourceReport } from './npc/SourceReport'
import { Commands, type Command } from './Commands'
import { blank } from './build/samples'
import { rigger } from './autorig/autorig'

const s = new Session()
const agent = new AgentLink(s)
const live = new Live(s)
const capture = new URLSearchParams(location.search).has('capture')
const invited = capture ? undefined : Live.invited()

function Modal({title,close,children}: {title:string;close:()=>void;children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(()=>{ref.current?.showModal()},[])
  return <dialog ref={ref} onCancel={close} aria-label={title} onClick={e=>{ if(e.target===ref.current) close() }}>
    <div className="modal-content">
      <div className="modal-heading">{title}<Icon icon={X} title="Close dialog" action={close}/></div>
      {children}
    </div>
  </dialog>
}

function Status({show}:{show:(name:string)=>void}) {
  let vertices=0, triangles=0, objects=0
  for (const asset of s.doc.assets) {
    const model=s.stage.models.get(asset.id)!
    for (const [mesh] of model.original) {
      let visible=true
      mesh.traverseAncestors(o=>{if (!o.visible) visible=false})
      if (!mesh.visible || !visible) continue
      objects++
      const g=mesh.geometry
      vertices+=g.attributes.position.count
      triangles+=Math.floor((g.index||g.attributes.position).count/3)
    }
  }
  return <footer>
    <span><i className="online"/>{s.stage.backend}</span>
    <i className="divider"/>
    <span className="stats">{objects} meshes</span>
    <span className="stats">{vertices.toLocaleString('en-US')} verts</span>
    <span className="stats">{triangles.toLocaleString('en-US')} tris</span>
    <span className="push hint"><Mouse size={13}/>Drag to orbit</span>
    <span className="hint">Right drag to pan</span><span className="hint">Scroll to zoom</span>
    <i className="divider"/>
    <button onClick={()=>show('Keyboard shortcuts')}><Keyboard size={14}/>Shortcuts</button>
    <button className={agent.state==='connected'?'linked':''} onClick={()=>show('Connect Agent')}><PlugZap size={14}/>{agentLabel(agent)}</button>
  </footer>
}

function Editor() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [ready,setReady] = useState(false)
  const [error,fail] = useState('')
  const [modal,show] = useState('')
  const [collapsed,collapse] = useState(false)
  const [fullscreen,expand] = useState(false)
  const [panel,showPanel] = useState('')
  const workspace=s.workspace
  const [notice,toast] = useState('')
  const [starting,start] = useState<false | File[]>(false)
  const [searching,search] = useState(false)
  const [busy,lock] = useState(false)
  const [resolution,choose] = useState('1920x1080')
  const timer = useRef<number>(undefined)
  useSyncExternalStore(s.subscribe,s.snapshot)
  useSyncExternalStore(agent.subscribe,agent.snapshot)
  useSyncExternalStore(live.subscribe,live.snapshot)
  const [invitation,answer] = useState(invited)
  // What to do with the live session when something is about to replace the whole scene.
  const [replacing,ask] = useState<()=>void>()
  const shown=useRef(modal)
  shown.current=modal
  // Rigging carries on when its window is closed, or is started by an agent. Say how it ended.
  useEffect(()=>rigger.subscribe(()=>{
    const {name,result,error}=rigger.state
    if(shown.current==='Auto-rig')return
    if(result)notify(`${name} is rigged with ${result.bones} bones. Undo takes it back.`)
    else if(error)notify(`${name} could not be rigged. ${error}`)
  }),[])
  useEffect(()=>{
    agent.onNotice=notify
    s.init(canvas.current!,capture).then(()=>{
      setReady(true)
      if(capture)return
      if (s.isLaunchScene && !invited) start([])
      live.onNotice=notify
      if(invited?.known){answer(undefined);live.join(invited.key)}
      agent.resume()
    }).catch(err=>{console.error(err);fail(String(err))})
  },[])

  function notify(message:string) {
    toast(message)
    clearTimeout(timer.current)
    timer.current=window.setTimeout(()=>toast(''),3500)
  }
  async function run(action:()=>Promise<void>) {
    if (busy) return
    s.pause()
    lock(true)
    try { await action() }
    catch(err) { console.error(err); notify(err instanceof Error ? err.message : String(err)) }
    finally { lock(false) }
  }
  function importFile(accept='.tre,.glb,.swgs,.swgstudio,.etek,.json,.zip,.png,.jpg,.jpeg,.webp,.hdr,.exr,.swgstudiomat') {
    file.current!.accept=accept
    file.current!.click()
  }
  /** Everyone in a live session shares one scene, so replacing it needs a second look. */
  function fresh(action:()=>void) {
    show('')
    if(live.active)ask(()=>action)
    else action()
  }
  function open(input?:File) {
    if (!input) return
    if (/\.psd$/i.test(input.name)) return notify('Open a TRE archive, SWG ZIP or GLB model.')
    if (/\.tre$/i.test(input.name)) return showStart([input])
    show('')
    if(live.active && /\.(swgs|swgstudio|etek|json|psd)$/i.test(input.name))ask(()=>()=>load(input))
    else load(input)
  }
  function load(input:File) {
    void run(async()=>{
      if(input.name.toLowerCase().endsWith('.zip')){
        const {openSwg}=await import('./swgImport')
        await s.importGLB(await openSwg(input,s.doc.fps),input.name.replace(/(-swg)?\.zip$/i,''))
        s.switchWorkspace('swg')
      } else if (/\.(hdr|exr)$/i.test(input.name)) {
        const id=crypto.randomUUID(),picture=await readPanorama(input,input.name)
        s.change({...s.doc,images:{...s.doc.images,[id]:picture},environment:{...s.doc.environment,panorama:id}})
        return notify(input.name+' lights the scene now.')
      } else if (/\.swgstudiomat$/i.test(input.name)) {
        const {surface,pictures}=await readMaterial(input)
        await keep(s,surface,pictures)
        return notify(surface.name+' is in My materials.')
      } else if (/\.(png|jpe?g|webp)$/i.test(input.name)) {
        const reference=await readReference(input,input.name)
        s.change({...s.doc,reference})
        return notify('Reference added. Match view lines up the camera with it.')
      } else if (input.name.toLowerCase().endsWith('.glb')) await s.importGLB(input,input.name.slice(0,-4))
      else {
        await s.load(JSON.parse(await input.text()))
      }
      notify('Opened '+input.name)
    })
  }
  /** Several pictures dropped at once are the textures of one material. */
  function dress(files:File[],id=s.materialId) {
    void run(async()=>{
      if(!id)throw Error('Select a mesh first, then drop its textures.')
      const found=await readTextures(files)
      s.surface({...texturesOf(found.maps),pattern:undefined,photo:undefined,maps:found.maps},false,found.pictures,id)
      notify('Added the textures.'+(found.skipped.length?' Left out '+found.skipped.join(', ')+'.':''))
    })
  }
  const panorama=async()=>open((await pickFiles('.hdr,.exr'))[0])
  const newMaterial=()=>toolDialog('New material')
  function save() {
    download(s.filename+'.swgs',new Blob([JSON.stringify(s.data)],{type:'application/json'}))
  }
  const exportGLB=()=>run(async()=>{download(s.filename+'.glb',await s.stage.exportGLB())})
  function add(kind:Kind) { void run(()=>s.add(kind)); showPanel('') }
  const build=()=>{
    showPanel('')
    void run(async()=>{
      await s.addBuild(blank,'Model')
      notify('Select a part to change its size, cut holes or add to it.')
    })
  }
  const picture=()=>{importFile('.png,.jpg,.jpeg,.webp')}
  // Come back to the dialog that asked for the picture.
  const comparison=()=>toolDialog(s.doc.reference?'Compare with reference':'Reference picture')
  const close=()=>show('')
  const shortcuts=()=>show('Keyboard shortcuts')
  const workspaceGuide=()=>show('Workspace guide')
  const toggleScreen=()=>{showPanel('');expand(v=>!v)}
  const toolDialog=(name:string)=>{s.pause();s.stage.portrait?.onExit?.();show(name)}
  const autoRig=()=>toolDialog('Auto-rig')
  const newScene=()=>fresh(()=>run(async()=>{await s.reset(true)}))
  const chooseAvatar=()=>showStart()
  function showStart(archives:File[]=[]){
    s.pause()
    s.stage.portrait?.onExit?.()
    close()
    start(archives)
  }
  const duplicate=()=>run(()=>s.duplicate())
  function commands():Command[] {
    return [
      {group:'File',name:'TRE library',words:'home archive welcome game demo import npc appearance client',run:()=>showStart()},
      {group:'File',name:'New scene',words:'empty blank',run:newScene},
      {group:'File',name:'Open TRE, SWG ZIP, project or GLB',words:'import load file',shortcut:'Ctrl O',run:()=>importFile()},
      {group:'File',name:'Save project',words:'download swgs swgstudio',shortcut:'Ctrl S',run:save},
      {group:'Rigging',name:'Animations',words:'play preview timeline motion clip ans lat tre',run:()=>s.animationMode()},
      {group:'Rigging',name:'Auto-rig a model',words:'skeleton bones skin weights skintokens unirig automatic',run:autoRig},
      {group:'Export',name:'Check model',words:'quality triangles polygon budget simplify decimate lod game ready validate',run:()=>toolDialog('Check model')},
      {group:'Export',name:'Pack static asset',words:'weapon prop mesh appearance msh apt tre swg',run:()=>toolDialog('Pack static asset')},
      {group:'Export',name:'Pack and test NPC',words:'star wars galaxies tre glb install swgweb playtest offline npc',run:()=>toolDialog('SWG character')},
      {group:'Export',name:'Export SWG package',words:'star wars galaxies mgn skt',run:()=>toolDialog('SWG rig package')},
      ...shapes.map(kind=>({group:'Add',name:'Add '+kind.toLowerCase(),words:'shape primitive object',run:()=>add(kind)})),
      {group:'Add',name:'Model from parts',words:'cad parametric solid boolean cut hole build procedural',run:()=>build()},
      {group:'Add',name:'Add light',words:'directional lamp sun',run:()=>add('Light')},
      {group:'Edit',name:'Undo',shortcut:'Ctrl Z',disabled:!s.previous.length,run:s.undo},
      {group:'Edit',name:'Redo',shortcut:'Ctrl Y',disabled:!s.future.length,run:s.redo},
      {group:'Edit',name:'Duplicate selection',words:'copy clone',shortcut:'Ctrl D',disabled:!s.item,run:duplicate},
      {group:'Edit',name:'Rename project',run:title},
      {group:'View',name:'Frame selection',words:'focus zoom center',shortcut:'F',run:()=>s.stage.focus()},
      {group:'View',name:'Reset view',words:'camera home',run:()=>s.stage.setView(home)},
      {group:'View',name:'Isolate viewport',words:'fullscreen hide panels',shortcut:'Tab',run:toggleScreen},
      {group:'View',name:'Standard shading',words:'look realistic',run:()=>s.environment({look:'standard'})},
      {group:'Reference',name:'Add reference picture',words:'photo image blueprint drawing overlay',run:picture},
      {group:'View',name:'Play or pause',words:'timeline animation',shortcut:'Space',run:s.play},
      {group:'SWG',name:'Source files',words:'dependencies archives',run:()=>toolDialog('Source files')},
      {group:'Help',name:'Connect Agent',words:'mcp claude ai assistant',run:()=>show('Connect Agent')},
      {group:'Help',name:'Keyboard shortcuts',words:'keys hotkeys',shortcut:'?',run:shortcuts},
      {group:'Help',name:'Workspace guide',words:'learn help onboarding',shortcut:'F1',run:workspaceGuide},
    ]
  }

  useEffect(()=>{
    if (!ready || capture) return
    const press = (e:KeyboardEvent) => {
      const k=e.key.toLowerCase(), mod=e.ctrlKey||e.metaKey
      if (mod && k==='k' && !modal && !starting) { e.preventDefault(); return search(v=>!v) }
      if (modal || busy || invitation || replacing || s.visitor || starting || searching || (e.target as Element)?.matches('input,select,textarea,[contenteditable]')) return
      if (mod && k==='z') { e.preventDefault(); return e.shiftKey?s.redo():s.undo() }
      if (mod && k==='y') { e.preventDefault(); return s.redo() }
      if (mod && k==='s') { e.preventDefault(); return save() }
      if (mod && k==='o') { e.preventDefault(); return importFile() }
      if (mod && k==='d') { e.preventDefault(); return void duplicate() }
      if (mod || e.altKey) return
      if (k==='escape') { showPanel('');expand(false);s.use('select') }
      if (k==='tab' && (e.target===document.body || e.target===canvas.current)) {e.preventDefault();toggleScreen()}
      if (k===' ' && !e.repeat && !(e.target as Element).matches('button')) {e.preventDefault();s.play()}
      if (k==='delete' || k==='backspace') s.remove()
      if (k==='f') s.stage.focus()
      if (k==='f1') { e.preventDefault(); return workspaceGuide() }
      if (k==='?') shortcuts()
      if (k==='arrowright' || k==='arrowleft') s.seek(s.frame+(k==='arrowright'?1:-1))
      for (const [index,key] of ['q','w','e','r','h'].entries()) if(k===key) s.use((['select','translate','rotate','scale','pan'] as const)[index])
    }
    window.addEventListener('keydown',press)
    return ()=>window.removeEventListener('keydown',press)
  },[ready,modal,busy,starting,searching,invitation,replacing])

  const ui=ready && !capture
  const rigid=ui && staticAssets(s).some(a=>a.id===s.entry?.root)
  const pack=()=>toolDialog(rigid?'Pack static asset':'SWG character')
  const addOptions=<AddMenu add={add} importFile={()=>importFile('.glb')} rig={chooseAvatar}/>
  const files=<>
    <Option icon={PersonStanding} action={()=>showStart()}>TRE library</Option>
    <Option icon={FilePlus} action={newScene}>New scene</Option>
    <Option icon={FolderOpen} action={()=>importFile()} shortcut="Ctrl O">Open a file…</Option>
    <Option icon={Layers} action={()=>importFile('.zip')}>Import SWG package…</Option>
    <Option icon={Save} action={save} shortcut="Ctrl S">Save project…</Option>
    <hr/>
    <Option action={pack} icon={Package}>{rigid?'Pack asset':'Pack and test NPC'}</Option>
    <Option action={()=>build()} icon={Blocks}>Build a prop or weapon</Option>
    <Option action={()=>show('Connect Agent')} icon={PlugZap}>Connect Agent</Option>
  </>
  const title = () => show('Rename project')
  return <div className={'app'+(capture?' capture':'')+(fullscreen?' fullscreen':'')+(panel?' open-'+panel:'')}
    onDragOver={e=>e.preventDefault()}
    onDrop={e=>{
      e.preventDefault()
      const kind=e.dataTransfer.getData('text/shape') as Shape
      if (shapes.includes(kind)) add(kind)
      else if (e.dataTransfer.getData('text/material')) {
        const found=dragged(e.dataTransfer.getData('text/material')), hit=s.stage.under(e.clientX,e.clientY)
        if(!found)return
        if(!hit?.id||!hit.material)return notify('Drop the material on an object.')
        s.select(hit.id)
        s.slot=hit.material
        s.useMaterial(...found)
      }
      else if (e.dataTransfer.files.length>1&&[...e.dataTransfer.files].every(f=>/\.(png|jpe?g|webp)$/i.test(f.name))) dress([...e.dataTransfer.files])
      else if ([...e.dataTransfer.files].some(f=>/\.tre$/i.test(f.name))) showStart([...e.dataTransfer.files])
      else open(e.dataTransfer.files[0])
    }}>
    {ui && <header key="header" inert={!!starting}>
      <StudioSwitcher current="3d"/>
      <nav>
        <Menu label={<><span>File</span><Bars size={18}/></>} title="File" className="file-menu">{files}</Menu>
        <Menu label="Edit" title="Edit">
          <Option action={s.undo} disabled={!s.previous.length} shortcut="Ctrl Z">Undo</Option>
          <Option action={s.redo} disabled={!s.future.length} shortcut="Ctrl Y">Redo</Option>
          <hr/><Option action={duplicate} disabled={!s.item} shortcut="Ctrl D">Duplicate assembly</Option>
          <Option action={()=>s.remove()} disabled={!s.item || s.entry?.type==='bone'} shortcut="Del">Delete</Option>
          <Option action={autoRig}>Auto-rig…</Option>
          <Option action={title}>Rename project</Option>
        </Menu>
        <Menu label="Add" title="Add">{addOptions}</Menu>
        <Menu label="View" title="View">
          <Option action={()=>s.stage.setView(home)}>Reset view</Option>
          <Option action={()=>s.stage.focus()} shortcut="F">Frame selection</Option>
          <Option action={toggleScreen} shortcut="Tab">Isolate viewport</Option>
          <Option action={()=>collapse(!collapsed)} checked={!collapsed}>Timeline</Option>
          <Option action={picture}>{s.doc.reference?'Change reference picture…':'Add reference picture…'}</Option>
          <hr/>{(['final','clay','wire'] as const).map((mode,i)=><Option key={mode} checked={s.pass===mode} action={()=>s.mode(mode)}>{['Final','Clay','Wireframe'][i]}</Option>)}
        </Menu>
        <Menu label="Help" title="Help">
          <Option action={workspaceGuide} shortcut="F1">Workspace guide</Option>
          <Option action={()=>showStart()}>TRE library</Option><Option action={()=>search(true)} shortcut="Ctrl K">Search actions</Option>
          <Option action={shortcuts}>Keyboard shortcuts</Option>
          <Option action={()=>show('Connect Agent')}>Connect Agent</Option>
        </Menu>
        <button className="find" title="Search actions" aria-label="Search actions" onClick={()=>search(true)}><Search size={14}/><span>Search</span><kbd>Ctrl K</kbd></button>
      </nav>
      <button className="project-name" onClick={title} title={'Rename project · '+s.saved}>
        <span>{s.doc.name}</span><ChevronDown size={13}/>
        {s.saved==='Save to file' ? <CircleAlert size={15}/> : <CircleCheck size={14} className={s.saved==='Saving…'?'saving':''}/>}
      </button>
      <div className="top-actions">
        <Icon title="Undo" action={s.undo} disabled={!s.previous.length} icon={Undo2} size={17}/>
        <Icon title="Redo" action={s.redo} disabled={!s.future.length} icon={Redo2} size={17}/>
        <i className="divider"/>

        <Menu label={<><ArrowUpFromLine size={15}/><span>Export</span></>} title="Export" align="right" className="export-menu">
          <Option action={()=>toolDialog('Check model')} icon={ShieldCheck}>Check model…</Option>
          <Option action={()=>toolDialog('Pack static asset')} icon={Package}>SWG prop or weapon · TRE or ZIP</Option>
          <Option action={()=>toolDialog('SWG character')} icon={User}>SWG character · TRE or GLB</Option>
          <Option action={()=>toolDialog('SWG rig package')} icon={Layers}>SWG rig · MGN + SKT</Option>
          <Option action={save} icon={Download}>SWG Tools · .swgs</Option>
        </Menu>
        <button className="primary" onClick={pack} title={rigid?'Pack a prop or weapon':'Pack and test NPC'}><Package size={16}/>{rigid?'Pack asset':'Pack NPC'}</button>
      </div>
    </header>}
    {ui&&<div className="workspaces" data-mode={workspace}>
      <div className="mode-tools" role="group" aria-label="Workspace tools">
          <button title="TRE library" onClick={chooseAvatar}><Layers size={15}/>TRE library</button>
          <button onClick={()=>build()}><Blocks size={15}/>Model from parts</button>
          <button onClick={()=>importFile('.zip,.glb')}><FolderOpen size={15}/>Import</button>
          <button onClick={()=>toolDialog('Source files')}><ShieldCheck size={15}/>Source files</button>
      </div>
    </div>}
    {ui && <aside className="left" key="left">
      <Library {...{s,live,add,addOptions,notify}} make={newMaterial}/>
    </aside>}
    <main key="viewport">
      <canvas ref={canvas} aria-label="3D viewport" tabIndex={-1} onPointerMove={e=>live.point(e.clientX,e.clientY)} onPointerLeave={()=>live.unpoint()}/>
      {ui && <ReferenceView {...{s,run,notify}} check={comparison}/>}
      {ui && labelled(s.doc) && <Labels s={s}/>}
      {ui && <Tags {...{s,live}}/>}
      {ui && <Chat {...{s,live,agent}}/>}
      {ui && <Viewport {...{s,fullscreen,toggleScreen,showPanel}}/>}
      {!ready && <div className="loading">{error ? <><h3>Couldn’t start the 3D viewport</h3><p>{error}</p>
        <button className="secondary" onClick={()=>location.search='?webgl'}>Retry with WebGL 2</button></> : <><img src={studioIcon} alt=""/>Loading SWG Studio…</>}</div>}
    </main>
    {ui && <>
      <aside className="right">
        <Inspector {...{panorama,notify,s,run,autoRig}} openSwg={()=>importFile('.zip')} createRig={chooseAvatar}/>
      </aside>
      {panel && <button className="scrim" aria-label="Dismiss panel" onClick={()=>showPanel('')}/>}
      <Timeline frame={s.frame} duration={s.doc.duration} fps={s.doc.fps} playing={s.playing} loop={s.loop} collapsed={collapsed}
        onCollapse={()=>collapse(!collapsed)} onToggleLoop={()=>{s.loop=!s.loop;s.emit()}} onSeek={s.seek}
        onTogglePlay={s.play} onFps={fps=>s.change({...s.doc,fps})}
        tracks={s.item?channels.filter(c=>!s.item.light || c==='position').map(c=>({id:c,name:c[0].toUpperCase()+c.slice(1),keys:Object.keys(s.item.keys[c]||{}).map(Number)})):[]}
        onToggleKey={(c,f)=>s.key(c as Channel,f)} onMoveKey={(c,f,t)=>s.key(c as Channel,f,t)}/>
      <Status show={show}/>
      <input hidden type="file" ref={file} onChange={e=>{open(e.target.files?.[0]); e.target.value=''}}/>
      {busy && <div className="busy">Working…</div>}
      {s.visitor && <div className="visiting"><div className="busy">{s.visitor} is making a change…</div></div>}
      <Invitation {...{s,live,invited:invitation,replacing}} answered={()=>answer(undefined)} replaced={()=>ask(undefined)}/>
      {!modal && notice && <div role="status" className="toast">{notice}</div>}
      {starting && <LibraryDialog s={s} initial={starting} close={()=>start(false)}
        create={()=>{start(false);build()}} open={f=>{start(false);open(f)}} inspect={()=>{showPanel('');toolDialog('Source files')}}/>}
      {searching && <Commands commands={commands()} close={()=>search(false)}/>}
      {modal && <Modal title={modal} close={close}>
        {modal==='New material' && <MaterialMaker {...{s,close,notify}}/>}
        {modal==='Compare with reference' && <CompareDialog s={s}/>}
        {modal==='Reference picture' && <ReferencePicker choose={picture}/>}
        {modal==='Check model' && <CheckDialog {...{s,notify}}/>}
        {modal==='Auto-rig' && <AutoRig {...{s,close,notify}} animate={()=>toolDialog('SWG character')}/>}
        {modal==='Pack static asset' && <PackStatic {...{s,exportGLB}}/>}
        {modal==='Source files' && <SourceReport s={s} library={chooseAvatar} pack={pack} close={close}/>}
        {modal==='SWG character' && <SwgCharacter {...{s,close,autoRig}}/>}
        {modal==='SWG rig package' && <form className="avatar-tool" onSubmit={e=>{
          e.preventDefault()
          const data=new FormData(e.currentTarget)
          const name=String(data.get('asset')),shader=String(data.get('shader'))
          close()
          void run(async()=>{
            const source=s.swgRigs.find(a=>a.id===data.get('rig'))
            const model=source && s.stage.models.get(source.id)
            if(!model)throw Error('Choose a skinned model to export.')
            const {swgBundle}=await import('./swg')
            const items=new Map(model.entries.map(entry=>[entry.object,s.doc.items[entry.id]]))
            const pack=swgBundle(model.root,name,shader,{fps:s.doc.fps,items,loop:data.has('loop'),objects:data.has('objects'),
              preserveShaders:data.has('preserveShaders'),rootMotion:data.has('rootMotion')})
            download(pack.name,pack.blob)
          })
        }}>
          <p>Export the rig and motion. Enter one shader to override all surfaces. With no override or imported shaders, the editor generates a vertex-color shader. Textures and morph targets are excluded.</p>
          {s.swgSource?<label>Source rig<select name="rig" aria-label="SWG source rig" defaultValue={s.swgSource.id}>
            {s.swgRigs.map(a=><option key={a.id} value={a.id}>{s.doc.items[a.id].name}</option>)}
          </select></label>:<p role="status">Choose a TRE appearance or import a skinned GLB or SWG rig package first.</p>}
          <label>Asset name<input name="asset" defaultValue="work_unit" required/></label>
          <label>Existing shader without .sht (optional)<input name="shader" placeholder="Generate vertex-color shader"/></label>
          <label className="swg-loop"><input type="checkbox" name="preserveShaders" defaultChecked/> Keep assigned surface shaders when blank</label>
          <label className="swg-loop"><input type="checkbox" name="loop" defaultChecked/> Loop keyed motion or hold the edited pose</label>
          <label className="swg-loop"><input type="checkbox" name="rootMotion"/> Use top-level model keys for locomotion</label>
          <label className="swg-loop"><input type="checkbox" name="objects" defaultChecked/> Include Pre-CU tangible object templates</label>
          <button className="primary wide" disabled={!s.swgSource}>Export SWG package</button>
        </form>}
        {modal==='Rename project' && <form onSubmit={e=>{
          e.preventDefault()
          const name=String(new FormData(e.currentTarget).get('project')).trim()
          if (name) s.change({...s.doc,name})
          close()
        }}><input autoFocus maxLength={80} name="project" aria-label="Project name" defaultValue={s.doc.name}/>
          <button className="primary wide">Rename</button>
        </form>}
        {modal==='Workspace guide' && <WorkspaceGuide workspace={workspace} connect={()=>show('Connect Agent')}/>}
        {modal==='Keyboard shortcuts' && <div className="shortcuts">{[
          ['Select / move / rotate / scale','Q  W  E  R'],['Pan','H'],['Frame selection','F'],['Play or pause','Space'],['Step frame','←  →'],
          ['Isolate viewport','Tab'],['Duplicate assembly','Ctrl D'],['Delete object','Del'],['Undo / redo','Ctrl Z / Y'],['Save project','Ctrl S'],['Open file','Ctrl O'],['Search every action','Ctrl K'],
        ].map(([label,shortcut])=><div key={label}>{label}<kbd>{shortcut}</kbd></div>)}</div>}
        {modal==='Connect Agent' && <Connect agent={agent} close={close}/>}
        {notice && modal!=='Connect Agent' && <p role="status">{notice}</p>}
      </Modal>}
    </>}
  </div>
}
createRoot(document.getElementById('root')!).render(<Editor/>)
