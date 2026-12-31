import {useEffect,useMemo,useRef,useState} from 'react'
import * as T from 'three/webgpu'
import {Map as MapIcon,Box,FolderOpen,Undo2,Redo2,Download,Layers,Focus,Search,Copy,Trash2,Plus} from 'lucide-react'
import SceneBuilder from './SceneBuilder'
import {WorldMap,type MapView} from './WorldMap'
import {connect} from './sceneArchive'
import {snapshot,type SnapshotRoot} from './sceneExport'
import {orientation} from './sceneEdit'
import {planets,type Triple} from './sceneProject'
import {form,chunk,ints} from './swg'
import {buildTre,readTre,treFile} from './tre'
import {useWorkspace} from './workspaceBridge'
import './world.css'

type Frame={data:Uint8Array,selection?:number}
const empty=()=>form('WSNP',form('0001',form('NODS'),chunk('OTNL',ints(0))))
const limit=16*1024*1024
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
  const [planet,choose]=useState('Tatooine'),[files,mount]=useState<File[]>([])
  const [terrain,setTerrain]=useState<Uint8Array>(),[atlas,setAtlas]=useState<HTMLCanvasElement>()
  const [frame,setFrame]=useState<Frame>(()=>({data:empty()}))
  const [past,history]=useState<Frame[]>([]),[future,redo]=useState<Frame[]>([])
  const [view,setView]=useState<MapView>(initial),[region,enter]=useState(false)
  const [grid,showGrid]=useState(true),[labels,showLabels]=useState(true)
  const [query,search]=useState(''),[page,browse]=useState(0),[filter,category]=useState('all')
  const [template,setTemplate]=useState(''),[error,fail]=useState(''),[busy,report]=useState('')
  const [source,setSource]=useState('Untitled')
  const input=useRef<HTMLInputElement>(null)
  const {selection,data}=frame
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
  const blank=source==='Untitled'&&!past.length&&!roots.size
  function update(v:MapView){setView({east:clamp(v.east),north:clamp(v.north),zoom:Math.min(256,Math.max(.5,v.zoom))})}
  function attempt(fn:()=>unknown){try{fail('');fn()}catch(e){fail(String(e))}}
  function commit(bytes:Uint8Array,id?:number){
    if(bytes.length>limit)throw Error('World exceeds 16 MB.')
    history([...past.slice(-Math.min(29,Math.floor(64000000/bytes.length))),frame])
    redo([]);setFrame({data:bytes,selection:id});fail('')
  }
  function step(forward:boolean){
    const stack=forward?future:past,last=stack.at(-1)
    if(!last)throw Error('No more edits.')
    if(forward){history([...past,frame]);redo(stack.slice(0,-1))}
    else{redo([...future,frame]);history(stack.slice(0,-1))}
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
  function edit(action:string,id=selection,value?:Triple|number){
    if(id===undefined||!roots.has(id))throw Error('Select an object first.')
    const doc=snapshot(data),o=doc.roots.get(id)!
    let next:number|undefined=id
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
    return next===undefined?{deleted:'ws-'+id}:describe(next,snapshot(bytes).roots.get(next)!)
  }
  function add(asset:string,position:Triple){
    if(!/^object\/(?:[\w-]+\/)+shared_[\w.-]+\.iff$/.test(asset)||asset.length>240||asset.includes('..'))
      throw Error('Use a shared template path such as object/static/item/shared_item_tool_radio.iff.')
    if(!position.every(n=>Number.isFinite(n)&&Math.abs(n)<=32768))throw Error('Invalid position.')
    const doc=snapshot(data),key=doc.add(asset,new T.Quaternion(),new T.Vector3(...position))
    const bytes=doc.finish()
    commit(bytes,key)
    return describe(key,snapshot(bytes).roots.get(key)!)
  }
  function reset(bytes:Uint8Array,name:string,target:string){
    if(bytes.length>limit)throw Error('World exceeds 16 MB.')
    snapshot(bytes)
    setFrame({data:bytes});history([]);redo([]);setSource(name);choose(target)
    setView(initial);browse(0);search('');category('all');setAtlas(undefined);setTerrain(undefined)
  }
  async function open(list:File[],target=planet){
    if(!list.length)return
    if(past.length&&!confirm('Replace this world and its unsaved edits?'))return
    report('Opening world…');fail('')
    let reader:Awaited<ReturnType<typeof connect>>|undefined
    try{
      const loose=list.find(f=>/\.ws$/i.test(f.name))
      const game=list.filter(f=>/\.(tre|toc|cfg|json)$/i.test(f.name))
      const trn=list.find(f=>/\.trn$/i.test(f.name))
      if((loose?.size??0)>limit||(trn?.size??0)>limit)throw Error('World or terrain exceeds 16 MB.')
      const name=loose?.name.split('.')[0]??trn?.name.split('.')[0]
      const world=planets.find(p=>p.toLowerCase()===name?.toLowerCase())??target
      const path='snapshot/'+world.toLowerCase()+'.ws'
      let bytes=loose?new Uint8Array(await loose.arrayBuffer()):undefined
      if(game.length===1&&/\.tre$/i.test(game[0].name)&&!bytes){
        const tre=await readTre(game[0],{filter:n=>n.toLowerCase()===path,skipDigests:true})
        const entry=tre.entries[0]
        if(entry&&entry.length<=limit)bytes=Uint8Array.from(await treFile(tre,entry))
      }
      if(!bytes&&game.length){
        reader=await connect(game)
        bytes=Uint8Array.from(await reader.read(path))
      }
      if(bytes)reset(bytes,loose?.name??path,world)
      else if(!trn||world!==planet)throw Error('Choose a snapshot or matching planet archives.')
      if(bytes)mount(game)
      if(trn)setTerrain(new Uint8Array(await trn.arrayBuffer()))
      if(game.length)try{
        reader??=await connect(game)
        const tile=await reader.map(world.toLowerCase())
        const canvas=document.createElement('canvas')
        canvas.width=tile.width;canvas.height=tile.height
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(tile.rgba),tile.width,tile.height),0,0)
        setAtlas(canvas)
      }catch{/* Standalone patches often contain only the snapshot. */}
    }catch(e){fail(String(e))}
    finally{reader?.reader.close();report('')}
  }
  async function download(format:string){
    const patch=format==='tre',path='snapshot/'+filename
    const blob=patch?(await buildTre({[path]:data})).blob:new Blob([Uint8Array.from(data)])
    const a=document.createElement('a')
    a.download=patch?'studio_'+planet.toLowerCase()+'.tre':filename
    a.href=URL.createObjectURL(blob);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000)
    return {filename:a.download,path,bytes:blob.size,objects:roots.size}
  }
  useEffect(()=>{
    function shortcut(e:KeyboardEvent){
      if(region||busy||e.target instanceof HTMLInputElement||e.target instanceof HTMLSelectElement)return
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
  useWorkspace(async({tool,args})=>{
    if(tool==='get_scene')return {workspace:'world',planet,source,busy,error,objects:roots.size,view,selected,
      actions:['search_world','inspect_hierarchy','select_object','move_object','rotate_object','duplicate_object','delete_object','place_template','set_radius','undo','redo','export_scene']}
    if(busy)throw Error('Wait until loading completes.')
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
    if(tool==='undo'||tool==='redo')return step(tool==='redo')
    if(tool==='export_scene')return download(String(args.format))
    if(tool==='place_template')return add(String(args.path),args.position as Triple)
    if(['move_object','rotate_object','duplicate_object','delete_object','set_radius'].includes(tool))
      return edit(tool,id,(args.position??args.rotation??args.radius) as Triple|number)
    throw Error('Open a 3D region to use regional tools.')
  },!region)
  if(region)return <SceneBuilder world={{planet,files,terrain,data:blank?undefined:data,east:Math.round(view.east),north:Math.round(view.north),
    back:bytes=>{if(bytes)commit(bytes);enter(false)}}}/>
  return <main className="world-desk">
    <section className="world-bar">
      <h1><Layers size={19}/> World Builder</h1>
      <select aria-label="World planet" value={planet} disabled={!!busy} onChange={e=>{
        const target=e.target.value
        if(files.length)void open(files,target)
        else if(!past.length||confirm('Start a new world?'))reset(empty(),'Untitled',target)
      }}>{planets.map(p=><option key={p}>{p}</option>)}</select>
      <input type="file" hidden multiple ref={input} aria-label="World files" accept=".ws,.tre,.toc,.cfg,.json,.trn"
        onChange={e=>{void open(Array.from(e.target.files??[]));e.target.value=''}}/>
      <button disabled={!!busy} onClick={()=>input.current?.click()}><FolderOpen/>Open files</button>
      <button title="New empty snapshot" disabled={!!busy} onClick={()=>{if(!roots.size||confirm('Create an empty planet snapshot?'))reset(empty(),'New world',planet)}}><Plus/>New</button>
      <button aria-label="Undo" disabled={!past.length||!!busy} onClick={()=>step(false)}><Undo2/></button>
      <button aria-label="Redo" disabled={!future.length||!!busy} onClick={()=>step(true)}><Redo2/></button>
      <span className="spacer"/>
      <button disabled={!!busy||blank} onClick={()=>void download('snapshot').catch(e=>fail(String(e)))}><Download/>Save .ws</button>
      <button disabled={!!busy||blank} onClick={()=>void download('tre').catch(e=>fail(String(e)))}>Export TRE</button>
      <button className="accent" disabled={!!busy} onClick={()=>enter(true)}><Box/>3D region</button>
    </section>
    <div className="world-layout" inert={!!busy}>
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
        {blank&&<section className="world-start">
          <Layers size={28}/><h2>Open a world</h2>
          <p>Select a .ws file or your planet’s TRE archives. Include a matching .trn to use local terrain in 3D.</p>
          <div className="world-row">
            <button className="accent" onClick={()=>input.current?.click()}>Browse files</button>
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
          {field('Visibility radius (m)',selected.radius,n=>attempt(()=>edit('set_radius',selection,n)))}
          <small>Portal CRC {selected.portalCRC}</small>
          <div className="world-row">
            <button onClick={()=>attempt(()=>edit('duplicate_object'))}><Copy/>Duplicate</button>
            <button onClick={()=>attempt(()=>edit('delete_object'))}><Trash2/>Delete</button>
          </div>
          <button onClick={()=>setTemplate(selected.asset)}>Use this template</button>
        </>:<p>Select an object on the map or in the list to edit its transform and visibility. Drag the selected point to move it.</p>}
        <h2>Place object</h2>
        <input list="world-templates" aria-label="Shared template" value={template} placeholder="object/…/shared_….iff" onChange={e=>setTemplate(e.target.value)}/>
        <datalist id="world-templates">{Array.from(new Set(rows.map(([,o])=>o.asset))).map(n=><option key={n} value={n}/>)}</datalist>
        <button disabled={!template||!!busy} onClick={()=>attempt(()=>add(template,[view.east,0,view.north]))}><Plus/>Place at center</button>
        <small>New objects start at height 0. Use the 3D region to snap to terrain.</small>
      </aside>
    </div>
    <section className="world-status">{busy||source} · {planet} · {roots.size.toLocaleString()} roots · {past.length} undo steps
      {terrain?' · Local terrain':''}{error&&<span role="alert">{error}</span>}</section>
  </main>
}
