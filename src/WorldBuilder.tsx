import {useEffect,useMemo,useRef,useState} from 'react'
import * as T from 'three/webgpu'
import {Map as MapIcon,Box,FolderOpen,Undo2,Redo2,Download,Layers,Focus,Search,Copy,Trash2,Plus} from 'lucide-react'
import SceneBuilder from './SceneBuilder'
import {WorldMap,type MapView} from './WorldMap'
import {useWorldSnapshots} from './WorldSnapshots'
import type {SnapshotScan} from './worldFolder'
import {decodeDds} from './npc/dds'
import {TerrainPanel} from './TerrainPanel'
import {terrainFile,type Heights,type Brush} from './terrainEdit'
import {connect,terrainSampler} from './sceneArchive'
import {snapshot,type SnapshotRoot} from './sceneExport'
import {orientation} from './sceneEdit'
import {planets,type Triple} from './sceneProject'
import {form,chunk,ints} from './swg'
import {buildTre,readTre,treFile,type Tre,type TreEntry} from './tre'
import {useWorkspace,useAgentAccount} from './workspaceBridge'
import WorldAccount from './WorldAccount'
import {engines,liveSnapshot,useWorldServer,type LiveProp} from './worldServer'
import {studioUrl} from './links'
import './world.css'

type Frame={data:Uint8Array,selection?:number,terrain?:Uint8Array,terrainChanged?:boolean}
const empty=()=>form('WSNP',form('0001',form('NODS'),chunk('OTNL',ints(0))))
const limit=16*1024*1024
function readWorldEntry({tre,entry}:{tre:Tre,entry:TreEntry}){
  if(Math.max(entry.length,entry.stored)>limit)throw Error(entry.path+' exceeds 16 MB.')
  return treFile(tre,entry)
}
const clamp=(n:number)=>Math.max(-8192,Math.min(8192,n))
const initial={east:0,north:0,zoom:.9}
const title=(path:string)=>path.split('/').at(-1)!.replace(/^shared_/,'').replace(/\.iff$/,'').replaceAll('_',' ')
function describe(id:number,o:SnapshotRoot){
  const r=new T.Euler().setFromQuaternion(o.q),deg=180/Math.PI
  const view=new DataView(o.bytes.buffer,o.bytes.byteOffset)
  return {id:'ws-'+id,snapshotId:id,asset:o.asset,position:o.position.toArray(),rotation:[r.x*deg,r.y*deg,r.z*deg] as Triple,
    radius:view.getFloat32(76,true),portalCRC:view.getUint32(80,true),descendants:o.bytes.length/84-1}
}
function field(label:string,value:number,set:(n:number)=>void){
  return <label key={label}>{label}<input type="number" key={value} defaultValue={+value.toFixed(4)} step="any"
    onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
    onBlur={e=>{
      const n=e.target.valueAsNumber
      e.target.value=String(+value.toFixed(4))
      if(Number.isFinite(n)&&n!==+value.toFixed(4))set(n)
    }}/></label>
}

export default function WorldBuilder(){
  const [planet,choose]=useState('Tatooine')
  const [archives,mount]=useState<File[]|SnapshotScan>([])
  const scan=Array.isArray(archives)?undefined:archives
  const files=Array.isArray(archives)?archives:archives.volumes
  const [terrainMode,showTerrain]=useState(false)
  const [sample,setSample]=useState<Heights>()
  const sampler=useRef<Promise<Heights>|null>(null)
  const [atlas,setAtlas]=useState<HTMLCanvasElement>()
  const [frame,setFrame]=useState<Frame>(()=>({data:empty()}))
  const [past,history]=useState<Frame[]>([]),[future,redo]=useState<Frame[]>([])
  const [view,setView]=useState<MapView>(initial),[region,enter]=useState(false)
  const [grid,showGrid]=useState(true),[labels,showLabels]=useState(true)
  const [query,search]=useState(''),[page,browse]=useState(0),[filter,category]=useState('all')
  const [template,setTemplate]=useState(''),[error,fail]=useState(''),[busy,report]=useState('Checking for a saved folder…')
  const [source,setSource]=useState('Untitled')
  const input=useRef<HTMLInputElement>(null)
  const {finder,last,reconnect,pickFolder,remember}=useWorldSnapshots({busy:!!busy,report,fail,choose,open})
  const server=useWorldServer(),grant=server.grant
  useAgentAccount(server.authToken)
  const [serverPanel,panel]=useState(false)
  const [linked,link]=useState<{grant:NonNullable<typeof grant>,revision:string,templates:string[],saved:Uint8Array}>()
  const attached=!!grant&&linked?.grant===grant
  const locked=!!linked&&(!attached||!grant?.agents)
  const serverStatus={state:grant?'verified':server.connecting?'pending':'disconnected',...grant,
    loaded:attached,revision:attached?linked?.revision:undefined,templates:attached&&grant?.agents?linked?.templates:undefined}

  const {selection,data,terrain}=frame
  const surface=useMemo(()=>terrain&&terrainFile(terrain),[terrain])
  useEffect(()=>{
    if(!terrain||sample)return
    let live=true
    sampler.current=terrainSampler()
    sampler.current.then(h=>{if(live)setSample(()=>h)}).catch(()=>{if(live)fail('Unable to load the terrain sampler. Check the scene loader connection.')})
    return ()=>{live=false}
  },[!!terrain])
  function editTerrain(bytes:Uint8Array){
    const result=terrainFile(bytes)
    commit(data,selection,bytes,true)
    return {layers:result.edits,bytes:bytes.length}
  }
  const {roots,hierarchy}=useMemo(()=>snapshot(data),[data])
  const rows=useMemo(()=>Array.from(roots),[roots])
  const active=selection===undefined?undefined:roots.get(selection)
  const selected=active&&describe(selection!,active)
  const layer=useMemo(()=>filter==='all'?roots:new Map(rows.filter(([,o])=>o.asset.startsWith('object/'+filter+'/'))),[roots,filter,rows])
  const visible=useMemo(()=>Array.from(layer).filter(([id,o])=>
    query.toLowerCase().split(/\s+/).every(word=>(id+' '+o.asset).includes(word))),[layer,query])
  const children=useMemo(()=>selection===undefined?[]:hierarchy(selection),[hierarchy,selection])
  const current=Math.min(page,Math.max(0,Math.ceil(visible.length/80)-1))
  const filename=planet.toLowerCase()+'.ws'
  const blank=source==='Untitled'&&!roots.size
  function update(v:MapView){setView({east:clamp(v.east),north:clamp(v.north),zoom:Math.min(256,Math.max(.5,v.zoom))})}
  function attempt(fn:()=>unknown){try{fail('');fn()}catch(e){fail(String(e))}}
  function commit(bytes:Uint8Array,id?:number,trn=terrain,terrainChanged=frame.terrainChanged){
    if(bytes.length>limit)throw Error('World exceeds 16 MB.')
    history([...past.slice(-Math.min(29,Math.floor(64000000/(bytes.length+(trn?.length??0))))),frame])
    redo([]);setFrame({data:bytes,selection:id,terrain:trn,terrainChanged});fail('')
  }
  function step(forward:boolean,commandId?:string){
    const stack=forward?future:past,last=stack.at(-1)
    if(!last)throw Error('No more edits.')
    if(forward){history([...past,frame]);redo(stack.slice(0,-1))}
    else{redo([...future,frame]);history(stack.slice(0,-1))}
    if(attached)server.draft(forward?'redo':'undo',!!commandId,last.data,commandId)
    setFrame(last)
    return {selection:last.selection===undefined?null:'ws-'+last.selection}
  }
  function select(id?:number,focus=false){
    const root=id===undefined?undefined:roots.get(id)
    if(id!==undefined&&!root)throw Error('Unknown snapshot ID.')
    setFrame({...frame,selection:id})
    if(root&&focus)update({east:root.position.x,north:root.position.z,zoom:Math.max(16,view.zoom)})
    return root?describe(id!,root):null
  }
  function edit(action:string,id=selection,value?:Triple|number,commandId?:string){
    if(id===undefined||!roots.has(id))throw Error('Select an object first.')
    const doc=snapshot(data),o=doc.roots.get(id)!
    let next:number|undefined=id
    if(linked&&action==='set_radius')throw Error('The private layer only stores transforms and templates.')
    if(action==='delete_object'){doc.roots.delete(id);next=undefined}
    else if(action==='set_radius')doc.setRadius(id,Number(value))
    else{
      const pos=action==='move_object'?new T.Vector3(...value as Triple):o.position.clone()
      if(action==='duplicate_object')pos.x+=2
      if(!pos.toArray().every(n=>Number.isFinite(n)&&Math.abs(n)<=32768))throw Error('Invalid world position.')
      const q=action==='rotate_object'?orientation(value as Triple):o.q
      if(!Number.isFinite(q.lengthSq()))throw Error('Invalid rotation.')
      next=doc.edit(id,action==='duplicate_object',q,pos)
    }
    const bytes=doc.finish()
    commit(bytes,next)
    if(attached)server.draft(action,!!commandId,bytes,commandId)
    return next===undefined?{deleted:'ws-'+id}:describe(next,snapshot(bytes).roots.get(next)!)
  }
  function add(asset:string,position:Triple,commandId?:string){
    if(linked&&!linked.templates.includes(asset))throw Error('Choose a template approved by the server.')
    if(!/^object\/(?:[\w-]+\/)+shared_[\w.-]+\.iff$/.test(asset)||asset.length>240||asset.includes('..'))
      throw Error('Use a shared template path such as object/static/item/shared_item_tool_radio.iff.')
    if(!position.every(n=>Number.isFinite(n)&&Math.abs(n)<=32768))throw Error('Invalid position.')
    const doc=snapshot(data),key=doc.add(asset,new T.Quaternion(),new T.Vector3(...position))
    const bytes=doc.finish()
    commit(bytes,key)
    if(attached)server.draft('place_template',!!commandId,bytes,commandId)
    return describe(key,snapshot(bytes).roots.get(key)!)
  }
  function reset(bytes:Uint8Array,name:string,target:string){
    if(bytes.length>limit)throw Error('World exceeds 16 MB.')
    snapshot(bytes)
    link(undefined);setTemplate('');setFrame({data:bytes});history([]);redo([]);setSource(name);choose(target)
    setView(initial);browse(0);search('');category('all');setAtlas(undefined);showTerrain(false)
  }
  useEffect(()=>{
    if(linked&&!server.authToken){
      enter(false)
      reset(empty(),'Untitled',planet)
    }
  },[server.authToken,linked])
  function beginPair(){
    panel(true)
    return server.connect()
  }
  async function loadServer(commandId?:string,replace=false){
    if(!grant)throw Error('Complete server verification first.')
    if((past.length||roots.size||terrain)&&!replace)throw Error('Save your work first. Set replace only with permission.')
    report('Loading verified server objects…');fail('')
    try{
      const result=await server.call('load',!!commandId,undefined,commandId)
      const bytes=liveSnapshot(result.objects!)
      if(!Array.isArray(result.templates)||result.templates.length>512||
        !result.templates.every(path=>typeof path==='string'&&path.length<=200))throw Error('Invalid server template catalog.')
      const target=planets.find(p=>p.toLowerCase()===grant.planet)!
      reset(bytes,engines[grant.engine]+' · '+grant.host,target)
      link({grant,revision:result.revision,templates:result.templates,saved:bytes})
      if(target!==planet)mount([])
      return {revision:result.revision,count:result.objects!.length,planet:target,templates:result.templates}
    }finally{report('')}
  }
  async function saveServer(commandId?:string,expected?:string){
    if(!attached||!linked||!grant||grant.planet!==planet.toLowerCase())throw Error('Load this server layer first.')
    if(expected!==linked.revision)throw Error('Review the current server revision first.')
    if(roots.size>500)throw Error('The live layer supports up to 500 props.')
    const objects:LiveProp[]=rows.map(([id,{asset,position,q,bytes}])=>{
      if(bytes.length!==84||!linked.templates.includes(asset))throw Error('Only approved, standalone server props can be saved.')
      return {id,asset,position:position.toArray(),q:[q.w,q.x,-q.y,-q.z]}
    })
    report('Waiting for server acknowledgement…');fail('')
    try{
      const result=await server.call('save',!!commandId,{objects,revision:linked.revision},commandId)
      if(result.count!==objects.length)throw Error('Unexpected acknowledgement. Reload this layer.')
      link({...linked,revision:result.revision,saved:data})
      return {count:result.count,revision:result.revision}
    }finally{report('')}
  }
  async function open(input:File[]|SnapshotScan,target=planet){
    const list=Array.isArray(input)?input:input.volumes
    if(!list.length)return
    if(past.length&&!confirm('Replace this world and its unsaved edits?'))return
    report('Opening world…');fail('')
    let reader:Awaited<ReturnType<typeof connect>>|undefined
    try{
      const loose=list.find(f=>/\.ws$/i.test(f.name))
      const game=list.filter(f=>/\.(tre|toc|cfg|json)$/i.test(f.name))
      const trn=list.find(f=>/\.trn$/i.test(f.name))
      if((loose?.size??0)>limit||(trn?.size??0)>limit)throw Error('World or terrain exceeds 16 MB.')
      if(loose&&trn&&loose.name.split('.')[0].toLowerCase()!==trn.name.split('.')[0].toLowerCase())throw Error('Choose matching snapshot and terrain names.')
      const name=loose?.name.split('.')[0]??trn?.name.split('.')[0]
      const world=planets.find(p=>p.toLowerCase()===name?.toLowerCase())??target
      const path='snapshot/'+world.toLowerCase()+'.ws'
      const terrainPath='terrain/'+world.toLowerCase()+'.trn'
      const found=Array.isArray(input)?undefined:input.worlds.get(world)
      let heights:Uint8Array|undefined=trn?new Uint8Array(await trn.arrayBuffer()):undefined
      let bytes:Uint8Array|undefined=loose?new Uint8Array(await loose.arrayBuffer()):undefined
      if(found){
        bytes=await readWorldEntry(found.snapshot)
        if(found.terrain)try{heights=await readWorldEntry(found.terrain)}
        catch{fail('Snapshot loaded. Could not read terrain from '+found.terrain.archive+'.')}
      }else if(game.length===1&&/\.tre$/i.test(game[0].name)){
        const tre=await readTre(game[0],{filter:n=>[path,terrainPath].includes(n.toLowerCase()),skipDigests:true})
        for(const entry of tre.entries){
          if(entry.path.toLowerCase()===path)bytes??=await readWorldEntry({tre,entry})
          else heights??=await readWorldEntry({tre,entry})
        }
      }
      if(!found&&game.length&&(!bytes||!heights)&&!(game.length===1&&(bytes||heights))){
        reader=await connect(game)
        if(!bytes)bytes=await reader.read(path).catch(()=>undefined)
        if(!heights)heights=await reader.read(terrainPath).catch(()=>undefined)
      }
      if(!bytes&&!heights)throw Error('Choose a snapshot, terrain file or matching planet archives.')
      if(heights){
        try{terrainFile(heights)}catch(e){
          if(trn||!bytes)throw e
          heights=undefined;fail('Snapshot loaded. Terrain version is unsupported.')
        }
      }
      if(bytes||world!==planet){
        const label=found?path+' · '+found.snapshot.archive:loose?.name??path
        reset(bytes??empty(),bytes?label:'Untitled',world)
        mount(Array.isArray(input)?game:input)
      }
      if(heights){
        if(!bytes&&world===planet){history([]);redo([])}
        if(!bytes&&world!==planet)setSource('Untitled')
        setFrame(f=>({...f,terrain:heights,terrainChanged:false}))
        showTerrain(!bytes)
      }
      if(!Array.isArray(input))await remember(input,world)
      if(game.length&&(!found||found.map))try{
        const tile=found?.map?decodeDds(await readWorldEntry(found.map)):
          await (reader??=await connect(game)).map(world.toLowerCase())
        const canvas=document.createElement('canvas')
        canvas.width=tile.width;canvas.height=tile.height
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(tile.rgba),tile.width,tile.height),0,0)
        setAtlas(canvas)
      }catch{/* Standalone patches often contain only the snapshot. */}
    }catch(e){fail(String(e))}
    finally{reader?.reader.close();report('')}
  }
  async function download(format:string){
    const onlyTerrain=format==='trn'||format==='terrain-tre'||(format==='tre'&&blank&&!!terrain)
    const patch=format==='tre'||format==='terrain-tre'
    const terrainName=planet.toLowerCase()+'.trn',terrainPath='terrain/'+terrainName
    if(onlyTerrain&&!terrain)throw Error('Load terrain first.')
    if(!onlyTerrain&&blank)throw Error('Open or create a snapshot first.')
    const path=onlyTerrain?terrainPath:'snapshot/'+filename
    const payload=onlyTerrain?terrain!:data
    const entries:Record<string,Uint8Array>={[path]:payload}
    if(patch&&frame.terrainChanged&&terrain)entries[terrainPath]=terrain
    const blob=patch?(await buildTre(entries)).blob:new Blob([Uint8Array.from(payload)])
    const a=document.createElement('a')
    a.download=patch?(onlyTerrain?'terrain_':'studio_')+planet.toLowerCase()+'.tre':onlyTerrain?terrainName:filename
    a.href=URL.createObjectURL(blob);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    return {filename:a.download,path,paths:Object.keys(entries),bytes:blob.size,objects:roots.size}
  }
  useEffect(()=>{
    function shortcut(e:KeyboardEvent){
      if(region||busy||document.querySelector('dialog[open]')||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement)return
      if(e.key==='Delete'&&active)attempt(()=>edit('delete_object'))
      if(e.key.toLowerCase()==='f'&&active&&!e.ctrlKey&&!e.metaKey)select(selection,true)
      if(!e.ctrlKey&&!e.metaKey)return
      const key=e.key.toLowerCase()
      if(!['d','z','y'].includes(key))return
      e.preventDefault()
      attempt(()=>key==='d'?edit('duplicate_object'):step(key==='y'||e.shiftKey))
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  })
  useWorkspace(async({tool,args,id:commandId})=>{
    if(tool==='server_status')return serverStatus
    if(tool==='connect_server'&&!busy)return beginPair()
    if(tool==='disconnect_server'&&!busy){
      if(grant&&!grant.agents)throw Error('Agent access is disabled.')
      server.disconnect();return {disconnected:true}
    }
    if(locked)throw Error('Agent access to this private layer is disabled.')
    if(tool==='load_server'&&!busy)return loadServer(commandId,args.replace===true)
    if(tool==='save_server'&&!busy)return saveServer(commandId,String(args.revision))
    if(tool==='get_scene')return {workspace:'world',server:serverStatus,terrain:!!terrain,terrainMode,planet,source,busy,error,objects:roots.size,view,selected,
      actions:['server_status','connect_server','load_server','save_server','disconnect_server','get_terrain','sample_height','sculpt_terrain','paint_texture','set_water_level','export_terrain','search_world','inspect_hierarchy','select_object','move_object','rotate_object','duplicate_object','delete_object','place_template','set_radius','undo','redo','export_scene']}
    if(busy)throw Error('Wait until loading completes.')
    if(['get_terrain','sample_height','sculpt_terrain','paint_texture','set_water_level','export_terrain'].includes(tool)){
      if(!surface||!terrain)throw Error('Open a .trn file or matching TRE archives in World Builder.')
      if(tool==='get_terrain')return {planet,halfWidth:surface.half,samplerReady:!!sample,layers:surface.edits,
        families:surface.families,tables:surface.tables.map(({label,level,enabled,shader},id)=>({id,label,level,enabled,shader}))}
      if(tool==='export_terrain')return download(args.format==='tre'?'terrain-tre':'trn')
      if(tool==='set_water_level'){
        const id=Number(args.table)
        const next=surface.water(id,Number(args.level),args.enabled as boolean|undefined,args.shader as string|undefined)
        return {...editTerrain(next),level:terrainFile(next).tables[id].level}
      }
      const east=Number(args.east),north=Number(args.north)
      const samplerFn=sample??(tool==='sample_height'||args.mode==='smooth'?await (sampler.current??terrainSampler()):undefined)
      if(tool==='sample_height'){
        return {east,north,height:samplerFn!(terrain,-east,north,1,2)[4]}
      }
      const mode=tool==='paint_texture'?'paint':args.mode as Brush['mode']
      if(!['paint','smooth'].includes(mode)&&args.amount===undefined)throw Error('Provide a height amount in meters.')
      const result=editTerrain(surface.stroke({mode,radius:Number(args.radius),amount:Number(args.amount??0),
        feather:Number(args.feather??.5),family:Number(args.family)},[[east,north]],samplerFn))
      update({...view,east,north});showTerrain(true)
      return result
    }
    if(tool==='inspect_hierarchy'){
      const key=args.id===undefined?selection:Number(String(args.id).replace(/^ws-/,''))
      if(key===undefined)throw Error('Select a snapshot root first.')
      const nodes=hierarchy(key),offset=Number(args.offset??0)
      return {total:nodes.length,children:nodes.slice(offset,offset+100)}
    }
    if(tool==='search_world'){
      const q=String(args.query??'').toLowerCase(),offset=Number(args.offset??0)
      const found=rows.filter(([key,o])=>(key+' '+o.asset).includes(q))
      return {total:found.length,hits:found.slice(offset,offset+60).map(([key,o])=>describe(key,o))}
    }
    const id=args.id===undefined?selection:Number(String(args.id).replace(/^ws-/,''))
    if(tool==='select_object')return {selected:select(args.id===undefined?undefined:id,true)}
    if(tool==='undo'||tool==='redo')return step(tool==='redo',commandId)
    if(tool==='export_scene')return download(String(args.format))
    if(tool==='place_template')return add(String(args.path),args.position as Triple,commandId)
    if(['move_object','rotate_object','duplicate_object','delete_object','set_radius'].includes(tool))
      return edit(tool,id,(args.position??args.rotation??args.radius) as Triple|number,commandId)
    throw Error('Open a 3D region to use regional tools.')
  },!region)
  if(region)return <SceneBuilder world={{planet,files,terrain,agentLocked:locked,data:blank?undefined:data,east:Math.round(view.east),north:Math.round(view.north),
    audit:attached?server.regionEdit:undefined,back:bytes=>{
      if(bytes){
        commit(bytes)
        if(attached)server.draft('region',false,bytes)
      }
      enter(false)
    }}}/>
  return <main className="world-desk">
    <section className="world-bar">
      <h1><Layers size={19}/> World Builder</h1>
      <select aria-label="World planet" value={planet} disabled={!!busy} onChange={e=>{
        const target=e.target.value
        if(files.length)void open(archives,target)
        else if(!past.length||confirm('Start a new world?'))reset(empty(),'Untitled',target)
      }}>{planets.map(p=><option key={p} disabled={scan&&!scan.worlds.has(p)}>{p}</option>)}</select>
      {finder}
      <input type="file" hidden multiple ref={input} aria-label="World files" accept=".ws,.tre,.toc,.cfg,.json,.trn"
        onChange={e=>{void open(Array.from(e.target.files??[]));e.target.value=''}}/>
      <button disabled={!!busy} onClick={()=>input.current?.click()}><FolderOpen/>Open files</button>
      <button title="New empty snapshot" disabled={!!busy} onClick={()=>{if(!roots.size&&!terrain||confirm('Create an empty planet snapshot?'))reset(empty(),'New world',planet)}}><Plus/>New</button>
      <button aria-label="Undo" disabled={!past.length||!!busy} onClick={()=>step(false)}><Undo2/></button>
      <button aria-label="Redo" disabled={!future.length||!!busy} onClick={()=>step(true)}><Redo2/></button>
      <span className="spacer"/>
      <button disabled={!!busy||blank} onClick={()=>void download('snapshot').catch(e=>fail(String(e)))}><Download/>Save .ws</button>
      <button disabled={!!busy||(blank&&!terrain)} onClick={()=>void download('tre').catch(e=>fail(String(e)))}>Export TRE</button>
      <button aria-pressed={serverPanel} onClick={()=>panel(!serverPanel)}>{grant?'Verified server':'Live server'}</button>
      <button disabled={!terrain||!!busy} aria-pressed={terrainMode} onClick={()=>showTerrain(!terrainMode)}>Terrain</button>
      <button className="accent" disabled={!!busy} onClick={()=>enter(true)}><Box/>3D region</button>
    </section>
    {serverPanel&&<section className="world-bar server-panel">
      <WorldAccount account={server.account}/>
      {grant?.auditing&&<small>Server activity and layer edits are logged.</small>}
      {grant?<><strong>{engines[grant.engine]} · {grant.host}</strong>
        <small>{grant.planet} · {grant.write?'Read/write':'Read only'} · Agents {grant.agents?'enabled':'off'} · Expires {new Date(grant.expires).toLocaleTimeString()}</small>
        <button disabled={!!busy} onClick={()=>{
          if((past.length||roots.size||terrain)&&!confirm('Replace the open world with the verified server layer?'))return
          void loadServer(undefined,true).catch(e=>fail(String(e)))
        }}>{attached?'Reload objects':'Load server objects'}</button>
        <button className="accent" disabled={!!busy||!attached||!grant.write||linked?.saved===data} onClick={()=>{
          if(confirm('Replace the private layer on '+grant.host+' with '+roots.size+' objects?'))
            void saveServer(undefined,linked?.revision).catch(e=>fail(String(e)))
        }}>Save to server</button>
        {attached&&<small>{linked?.saved===data?'In sync':'Local edits'} · {linked?.revision.slice(0,8)}</small>}
      </>:server.connecting?<><strong>Waiting for server operator</strong>
        {server.code&&<><code>{server.code}</code><button onClick={()=>void navigator.clipboard.writeText(server.code).catch(()=>fail('Copy the code manually.'))}>Copy code</button></>}
        <small>Enter this code in the approved server console within three minutes.</small></>:<>
        <strong>Private development realms</strong>
        <small>Core3 · SWG Source · Bevy. Requires a registered operator and running Studio add-on.</small>
        <button className="accent" disabled={!!busy||!server.canPair} onClick={()=>attempt(beginPair)}>Request pairing</button>
        {server.error&&<span role="alert">{server.error}</span>}
      </>}
      <a href="https://github.com/SWG-Studio/swg.studio/blob/live/docs/private-worlds.md" target="_blank" rel="noreferrer">Operator guide ↗</a>
      <a href={studioUrl('admin')} target="_blank" rel="noreferrer">Server admin ↗</a>
      {(server.connecting||grant)&&<button disabled={!!busy} onClick={()=>server.disconnect()}>{grant?'Disconnect':'Cancel'}</button>}
    </section>}
    {terrainMode&&surface&&terrain?<TerrainPanel key={planet+source} terrain={surface} bytes={terrain} sample={sample} view={view}
      update={update} exit={()=>showTerrain(false)} change={fn=>attempt(()=>editTerrain(fn()))}
      download={format=>void download(format).catch(e=>fail(String(e)))}/>:<div className="world-layout" inert={!!busy}>
      <aside>
        <h2>World objects <span>{visible.length.toLocaleString()}</span></h2>
        <div className="world-row"><Search/><input placeholder="Template or network ID" aria-label="Search world" value={query} onChange={e=>{search(e.target.value);browse(0)}}/></div>
        <select aria-label="Object layer" value={filter} onChange={e=>{category(e.target.value);browse(0)}}>
          <option value="all">All layers</option>
          {Array.from(new Set(rows.map(([,o])=>o.asset.split('/')[1]))).sort().map(c=><option key={c}>{c}</option>)}
        </select>
        <div className="tree">
          {!rows.length&&<p>Open a planet snapshot or a set of TRE archives. You can also start with an empty world and place a shared template.</p>}
          {visible.slice(current*80,current*80+80).map(([id,o])=><button key={id} title={o.asset}
            aria-pressed={selection===id} onClick={()=>select(id,true)}><Box/><span>{title(o.asset)}</span><small>{id}</small></button>)}
        </div>
        <div className="world-row"><button disabled={!current} onClick={()=>browse(current-1)}>Prev</button>
          <small>{current+1} / {Math.max(1,Math.ceil(visible.length/80))}</small><button disabled={(current+1)*80>=visible.length} onClick={()=>browse(current+1)}>Next</button></div>
      </aside>
      <section className="world-center">
        <div className="world-bar"><MapIcon/> Planet map <span className="spacer"/>
          <button aria-pressed={grid} onClick={()=>showGrid(!grid)}>Grid</button>
          <button aria-pressed={labels} onClick={()=>showLabels(!labels)}>Labels</button>
          <button disabled={!active} onClick={()=>select(selection,true)}><Focus/>Frame</button>
        </div>
        {blank&&!terrain&&<section className="world-start">
          <Layers size={28}/><h2>Open a world</h2>
          {busy?<p role="status">{busy}</p>:last?<>
            <p>Last world · {last.folder.name} / {last.planet}</p>
            <button className="accent" onClick={reconnect}><FolderOpen/>{last.folder.handle?'Reconnect to '+last.planet:'Reselect '+last.folder.name}</button>
            <button onClick={pickFolder}>Choose another folder</button>
          </>:<>
            <p>Scan your game folder to find planet snapshots, terrain and maps in local TREs.</p>
            <button className="accent" onClick={pickFolder}><FolderOpen/>Scan game folder</button>
          </>}
          <div className="world-row">
            <button onClick={()=>input.current?.click()}>Browse files</button>
            <button onClick={()=>reset(empty(),'New world',planet)}>Start empty</button>
          </div>
        </section>}
        <WorldMap roots={layer} view={view} update={update} selected={selection} select={select}
          move={(id,p)=>attempt(()=>edit('move_object',id,p))} atlas={atlas} grid={grid} labels={labels}/>
        <div className="world-bar">
          {field('East',view.east,east=>update({...view,east}))}{field('North',view.north,north=>update({...view,north}))}
          <span className="spacer"/><small>Click to center · Drag to pan · Scroll to zoom</small>
        </div>
      </section>
      <aside>
        <h2>Inspector</h2>
        {selected?<><strong>{title(selected.asset)}</strong><code>{selected.asset}</code>
          <small>Network ID {selection} · {selected.descendants} nested nodes</small>
          {!!children.length&&<details className="world-nodes"><summary>Cells and contents</summary>
            {children.map(n=><div key={n.id} title={n.asset} style={{paddingLeft:n.depth*12}}>
              {title(n.asset)} <small>#{n.id} · cell {n.cell}</small>
            </div>)}
          </details>}
          {(['position','rotation'] as const).map(key=><section key={key}><h3>{key==='position'?'World position · m':'Rotation · °'}</h3>
            <div className="world-row">{selected[key].map((v,i)=>field((key==='position'?['E','Up','N']:['X','Y','Z'])[i],v,n=>{
              const values=[...selected[key]] as Triple
              values[i]=n
              attempt(()=>edit(key==='position'?'move_object':'rotate_object',selection,values))
            }))}</div></section>)}
          {!linked&&field('Visibility radius (m)',selected.radius,n=>attempt(()=>edit('set_radius',selection,n)))}
          <small>Portal CRC {selected.portalCRC}</small>
          <div className="world-row">
            <button onClick={()=>attempt(()=>edit('duplicate_object'))}><Copy/>Duplicate</button>
            <button onClick={()=>attempt(()=>edit('delete_object'))}><Trash2/>Delete</button>
          </div>
          <button onClick={()=>setTemplate(selected.asset)}>Use this template</button>
        </>:<p>Select an object on the map or in the list to edit its transform and visibility. Drag the selected point to move it.</p>}
        <h2>Place object</h2>
        {linked?<select aria-label="Approved template" value={template} onChange={e=>setTemplate(e.target.value)}>
          <option value="">Choose an approved prop</option>
          {linked.templates.map(path=><option key={path} value={path}>{path}</option>)}
        </select>:<input list="world-templates"  aria-label="Shared template" value={template} placeholder="object/…/shared_….iff" onChange={e=>setTemplate(e.target.value)}/>}
        <datalist id="world-templates">{Array.from(new Set(rows.map(([,o])=>o.asset))).map(n=><option key={n} value={n}/>)}</datalist>
        <button disabled={!template||!!busy} onClick={()=>attempt(()=>add(template,[view.east,0,view.north]))}><Plus/>Place at center</button>
        <small>New objects start at height 0. Use the 3D region to snap to terrain.</small>
      </aside>
    </div>}
    <section className="world-status">{busy||(blank&&terrain?planet.toLowerCase()+'.trn':source)} · {planet} · {roots.size.toLocaleString()} roots · {past.length} undo steps
      {terrain?' · Local terrain':''}{error&&<span role="alert">{error}</span>}</section>
  </main>
}
