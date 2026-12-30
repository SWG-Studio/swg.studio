import {useEffect,useMemo,useRef,useState} from 'react'
import type {Session} from '../session'
import type {TreLibrary} from './treLibrary'
import {controllers,directions,loadMachine,type Inputs,type Machine} from './machine'
import {availableActions,chooseAmbient,playControllers} from './playState'
import {pendingFiles} from './PatchEditor'
import {Player} from './Animations'

type Props={s:Session,library:TreLibrary,root:string,path:string,notify:(text:string)=>void}
const problem=(e:unknown)=>e instanceof Error?e.message:String(e)
type Result=Awaited<ReturnType<typeof playControllers>>
export function StatePanel(props:Props) {
  const {library:base,path}=props
  const patch=pendingFiles(base)
  const [preview,include]=useState(true)
  const library=useMemo<TreLibrary>(()=>!preview||!patch?.size?base:{
    ...base,has:name=>patch.has(name)||base.has(name),
    read:async name=>patch.get(name)??base.read(name)
  },[base,patch,preview])
  const [machines,setMachines]=useState<Machine[]>([]),[warning,warn]=useState('')
  const [choice,select]=useState('')
  useEffect(()=>{
    let active=true
    async function load(){
      const tables=controllers(await library.read(path))
      const loaded:Machine[]=[],errors:string[]=[]
      for(const descriptor of tables) {
        try{loaded.push(await loadMachine(library,descriptor))}
        catch(e){errors.push(problem(e))}
      }
      if(active){
        setMachines(loaded);select('')
        warn(errors.join(' ')||(!loaded.length?'No native controllers in this SAT.':''))
      }
    }
    setMachines([]);warn('')
    load().catch(e=>{if(active)warn(problem(e))})
    return ()=>{active=false}
  },[path,library])
  return <div className="state-panel">
    {!!patch?.size && <label className="generated"><input type="checkbox" checked={preview} onChange={e=>include(e.target.checked)}/>Use queued animation edits</label>}
    {warning && <p role="alert">{warning}</p>}
    {machines.length===0&&!warning&&<p>Reading animation hierarchy…</p>}
    {machines.length>1&&<select aria-label="Animation controller" value={choice} onChange={e=>select(e.target.value)}>
      <option value="">All controllers · {machines.length}</option>
      {machines.map(m=><option key={m.path} value={m.path}>{m.path.split('/').pop()}</option>)}
    </select>}
    {machines.length>0&&<Runner key={choice} {...props} library={library} female={machines.some(m=>/_f_face\.skt$/i.test(m.skeleton))} machines={choice?machines.filter(m=>m.path===choice):machines}/>}
  </div>
}

function Runner({s,library,root,path,notify,machines,female}:Props & {machines:Machine[],female:boolean}){
  const main=machines[0],initial=[...main.states.keys()][0]
  const [state,setState]=useState(initial),[action,pick]=useState('')
  const [input,setInput]=useState<Inputs>({speed:0,direction:4,turn:0,variables:{gender:female||/_f(?:\.|_)/i.test(path)?'f':'m'}})
  const [result,show]=useState<Result>(),[error,fail]=useState(''),[busy,wait]=useState(false)
  const [generated,generate]=useState(false),[serial,restart]=useState(0)
  const current=useRef(initial),request=useRef<AbortController|null>(null)
  const active=useMemo(()=>availableActions(machines,state,input.speed>0),[machines,state,input.speed])
  const [filter,search]=useState('')
  const filtered=active.filter(name=>name===action || filter.toLowerCase().split(/\s+/).every(term=>name.includes(term)))
  const variables=new Map<string,Set<string>>()
  for(const m of machines)for(const [name,values] of m.variables)variables.set(name,new Set([...(variables.get(name)??[]),...values]))
  const fps=s.doc.fps,model=s.stage.models.get(root)!
  useEffect(()=>{
    current.current=initial;show(undefined);generate(false)
    return ()=>request.current?.abort()
  },[fps,model,initial])
  async function run(name:string){
    request.current?.abort()
    const job=request.current=new AbortController()
    s.pause();wait(true);fail('')
    try{
      const r=await playControllers(library,machines,model.entries,fps,current.current,state,input,name,job.signal)
      if(job.signal.aborted)return
      current.current=state
      show(r);restart(n=>n+1)
    }catch(e){if(!job.signal.aborted){show(undefined);fail(problem(e))}}
    finally{if(!job.signal.aborted)wait(false)}
  }
  function reset(){
    request.current?.abort();wait(false);fail('');show(undefined);generate(false)
  }
  function change(p:Partial<Inputs>){
    reset();setInput({...input,...p});pick('')
  }
  const [running,setRunning]=useState(false)
  useEffect(()=>{
    const gen=result?.generator
    if(!generated||!running||!gen||busy)return
    const ms=Math.max(250,(gen.min+Math.random()*(gen.max-gen.min))*1000)
    const timer=setTimeout(()=>{
      const name=chooseAmbient(gen)
      if(name && active.includes(name))void run(name)
      else void run('')
    },ms)
    return ()=>clearTimeout(timer)
  },[result,generated,running,busy])
  return <>
    <small>Current · {current.current.replaceAll('/',' / ')}</small>
    <label>Destination state<select value={state} onChange={e=>{reset();setState(e.target.value);pick('')}}>
      {[...main.states.keys()].sort().map(key=><option key={key} value={key}>{key.replaceAll('/',' / ')}</option>)}
    </select></label>
    {active.length>20&&<input type="search" aria-label="Find state actions" placeholder="Filter actions, e.g. blink" value={filter}
      onChange={e=>{search(e.target.value);if(action){reset();pick('')}}}/>}
    <label>Action · {filtered.length}<select value={action} onChange={e=>{reset();pick(e.target.value)}}>
      <option value="">Loop only</option>
      {filtered.map(key=><option key={key} value={key}>{key.replaceAll('_',' ')}</option>)}
    </select></label>
    <div className="state-grid">
      <label>Speed (m/s)<input type="number" min={0} step={.25} max={50} value={input.speed} onChange={e=>change({speed:Math.min(50,Math.max(0,+e.target.value))})}/></label>
      <label>Direction<select value={input.direction} onChange={e=>change({direction:+e.target.value})}>
        {[...directions].map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select></label>
      <label>Turn<select value={input.turn} onChange={e=>change({turn:+e.target.value})}>
        <option value="0">Straight</option><option value="-1">Left</option><option value="1">Right</option>
      </select></label>
      {[...variables].map(([key,values])=><label key={key}>{key.replaceAll('_',' ')}
        <select value={input.variables[key]??''} onChange={e=>change({variables:{...input.variables,[key]:e.target.value}})}>
          <option value="">Automatic</option>
          {[...values].sort().map(v=><option key={v}>{v}</option>)}
        </select>
      </label>)}
    </div>
    <button className="secondary wide" disabled={busy} onClick={()=>void run(action)}>{busy?'Resolving…':action?'Play action':state!==current.current?'Play transition':'Play state'}</button>
    {error&&<p role="alert">{error}</p>}
    {result&&<div className="motion-player">
      <strong>{[...result.queue,result.clip.path].join(' → ')}</strong>
      {result.hide&&<small>Action requests a hidden held item.</small>}
      {!!result.generator?.choices.length&&<label className="generated"><input type="checkbox" checked={generated} onChange={e=>generate(e.target.checked)}/>Automatic idle actions</label>}
      <Player key={serial} s={s} root={root} clip={result.clip} notify={notify} running={setRunning}/>
      {result.notes.map(n=><small key={n} className="motion-warning">{n}</small>)}
      <details><summary>Resolved files and events</summary>
        {[...new Set([...machines.flatMap(m=>[m.hierarchy,m.path]),...result.sources])].map(p=><small key={p}>{p}</small>)}
        {result.clip.events.map(e=><small key={e.frame+e.name}>Frame {e.frame} · {e.name}</small>)}
      </details>
    </div>}
  </>
}
