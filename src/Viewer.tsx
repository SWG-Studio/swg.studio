import {useWorkspace} from './workspaceBridge'
import {lazy,Suspense,useEffect,useRef,useState} from 'react'

const Sandbox=lazy(()=>import('./SceneBuilder'))
const places=[
  {id:'theed',name:'Theed starport',planet:'Naboo',coords:'−4861, 4151'},
  {id:'eisley',name:'Mos Eisley',planet:'Tatooine',coords:'3470, −4884'}
]
const modes=['Standard','Standard + PBR','HD + PBR']

function NativeScene(){
  const frame=useRef<HTMLIFrameElement>(null)
  const [place,choose]=useState(places[0])
  const [mode,setMode]=useState(0)
  const [initialMode,setInitialMode]=useState(0)
  const [status,setStatus]=useState('loading')
  const [attempt,retry]=useState(0)
  const send=(type:string)=>frame.current?.contentWindow?.postMessage({type,mode,style:0},location.origin)
  useEffect(()=>{
    function receive(e:MessageEvent){
      if(e.origin!==location.origin || e.source!==frame.current?.contentWindow)return
      if(e.data?.type==='viewer-ready')setStatus('ready')
      if(e.data?.type==='viewer-failed')setStatus('failed')
    }
    window.addEventListener('message',receive)
    const timeout=setTimeout(()=>setStatus(s=>s==='loading'?'slow':s),90000)
    return ()=>{clearTimeout(timeout);window.removeEventListener('message',receive)}
  },[place,attempt])
  useEffect(()=>{
    if(status==='ready')send('viewer-mode')
  },[status,mode])

  useWorkspace(async({tool,args})=>{
    if(tool==='get_scene')return {workspace:'Game scenes',place,status,mode,locations:places,actions:['view_location','render_mode'],tip:'For local archives, open Editable sandbox.'}
    if(tool==='view_location'){
      const p=places.find(p=>p.id===args.spot)
      if(!p)throw Error('Unknown location')
      if(place!==p){setStatus('loading');setInitialMode(mode);choose(p)}
      return {spot:p.id}
    }
    if(tool==='render_mode'){setMode(Number(args.mode));return {mode:args.mode}}
    throw Error('Open Editable sandbox to use this tool.')
  })
  return <>
    <p>Explore a packaged game scene. Drag to orbit and scroll to zoom. Requires WebGPU and compressed texture support.</p>
    <div className="workbench">
      <aside>
        <strong>Choose a location</strong>
        {places.map(p=><button key={p.id} aria-pressed={place===p} onClick={()=>{
          if(place!==p){setStatus('loading');setInitialMode(mode);choose(p)}
        }}><b>{p.planet} · {p.name}</b><small>{p.coords}</small></button>)}
        <label>Render mode<select value={mode} onChange={e=>setMode(+e.target.value)}>
          {modes.map((name,i)=><option key={name} value={i}>{name}</option>)}
        </select></label>
        <button disabled={status!=='ready'} onClick={()=>send('viewer-home')}>Reset view</button>
        <small>Scene archives download on selection. Open the editable sandbox to load your own TREs, place objects and export PNGs.</small>
        {(status==='failed'||status==='slow')&&<>
          <span role="alert">{status==='failed'?'Scene unavailable. Check the scene panel for details.':'Still loading the scene.'}</span>
          <button onClick={()=>{setStatus('loading');setInitialMode(mode);retry(n=>n+1)}}>Retry scene</button>
        </>}
      </aside>
      <iframe key={place.id+attempt} ref={frame} title={place.name}
        onLoad={()=>{
          const doc=frame.current?.contentDocument
          if(doc)doc.title=place.name+' · Scene Builder'
          if(!doc?.getElementById('bevy-canvas')||doc.body.dataset.state==='failed')setStatus('failed')
          else if(doc.body.dataset.state==='ready')setStatus('ready')
        }}
        src={`/assetviewer/scene/viewer-scene.html?spot=${place.id}&mode=${initialMode}&style=0&shine=15&rough=35&sky=0&time=600&v=4`}/>
    </div>
  </>
}

export default function Viewer(){
  const [sandbox,toggle]=useState(false)
  return <>
    <main className="builder">
      <h1>Scene Builder</h1>
      <div className="scene-tabs">
        <button aria-pressed={!sandbox} onClick={()=>toggle(false)}>Game scenes</button>
        <button aria-pressed={sandbox} onClick={()=>toggle(true)}>Editable sandbox</button>
      </div>
      {!sandbox&&<NativeScene/>}
    </main>
    {sandbox&&<Suspense fallback={<main>Loading sandbox…</main>}><Sandbox/></Suspense>}
  </>
}
