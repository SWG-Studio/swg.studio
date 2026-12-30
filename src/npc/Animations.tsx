import {dispatchMessages,type SwgEvent} from '../swgEvents'
import {StatePanel} from './StatePanel'
import {useEffect, useMemo, useRef, useState} from 'react'
import {ArrowLeft, ArrowRight, FolderOpen, Pause, Play, Repeat, Search, Square, X} from 'lucide-react'
import type {Session} from '../session'
import {currentLibrary} from './sources'
import type {TreLibrary} from './treLibrary'
import {animationCatalog, assignAnimation, filterClips, modelAnimations, placedTracks, readAnimation, replacesAnimation, type NativeClip} from './animation'
import './animations.css'

type Props = {s: Session, openLibrary: () => void, notify: (message: string) => void}
const title = (path:string) => path.split('/').pop()!.replace(/\.ans$/,'').replaceAll('_',' ')
const problem = (e:unknown) => e instanceof Error ? e.message : String(e)
const size = 50

export function Animations(props: Props) {
  const library = currentLibrary()
  if (!library || !animationCatalog(library).length) return <section className="motions">
    <h3>{library ? 'No ANS clips in these archives' : 'Connect your game archives'}</h3>
    <p>Choose your game folder to find animation clips and their skeletons. Open a whole model to preview and edit motion.</p>
    <button className="primary wide" onClick={props.openLibrary}><FolderOpen size={15}/>Browse TRE archives</button>
  </section>
  return <Catalog {...props} library={library}/>
}

function Catalog({s,library,openLibrary,notify}: Props & {library:TreLibrary}) {
  const rig = s.swgSource, model = rig && s.stage.models.get(rig.id)
  const all = animationCatalog(library), source = rig?.npcSource?.path ?? ''
  const [query,search] = useState(''), [page,go] = useState(0)
  const [table,setTable] = useState<Set<string>>(), [warning,warn] = useState('')
  const [local,scope] = useState(false)
  const [machine,setMachine] = useState(false)
  const [choice,pick] = useState(s.animationPath)
  const [loaded,setLoaded] = useState<{clip:NativeClip,model:typeof model,library:TreLibrary}>()
  const [error,fail] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const stateMode=machine && !!rig && source.endsWith('.sat')
  const path = !stateMode && library.has(choice) ? choice : ''
  const fps = s.doc.fps
  const clip = loaded && loaded.model===model && loaded.library===library && loaded.clip.path===path && loaded.clip.fps===fps ? loaded.clip : undefined
  useEffect(()=>{pick(s.animationPath);if(s.animationPath)setMachine(false)},[s.animationPath])
  useEffect(()=>{
    let alive = true
    setTable(undefined); scope(false); go(0); warn('')
    modelAnimations(library,source).then(({clips,missing})=>{
      if (!alive) return
      setTable(new Set([...clips].filter(library.has)))
      if (missing.length) warn('Missing '+missing.join(', ')+'. Add the matching archives.')
    }).catch(e=>{if(alive)warn(problem(e))})
    return ()=>{alive=false}
  },[library,source])
  useEffect(()=>{
    let alive = true
    setLoaded(undefined); fail('')
    if (path && model) readAnimation(library,path,model.entries,fps).then(clip=>{
      if (alive) setLoaded({clip,model,library})
    }).catch(e=>{if(alive) fail(problem(e))})
    return ()=>{alive=false}
  },[library,path,model,fps])
  const results = useMemo(()=>filterClips(all,query,local?table:undefined),[all,query,local,table])
  useEffect(()=>{if(list.current)list.current.scrollTop=0},[page,query,local,library])
  function choose(next:string) {
    s.pause()
    s.animationPath=next
    pick(next)
  }
  const start = page*size
  return <section className="motions" aria-label="Animation library">
    <div className="clip-row">
      <select aria-label="Target rig" value={rig?.id??''} disabled={!rig} onChange={e=>s.select(e.target.value)}>
        {!rig && <option value="">No rig in scene</option>}
        {s.swgRigs.map(r=><option key={r.id} value={r.id}>{s.doc.items[r.id].name}</option>)}
      </select>
      <button className="secondary" title="Open a model or add archives" aria-label="Browse TRE archives" onClick={openLibrary}><FolderOpen size={16}/></button>
    </div>
    {rig && source.endsWith('.sat') && <div className="motion-filters">
      <button aria-pressed={!stateMode} onClick={()=>setMachine(false)}>Clips</button>
      <button aria-pressed={stateMode} onClick={()=>setMachine(true)}>State machine</button>
    </div>}
    {stateMode && rig ? <StatePanel key={rig.id} path={source} root={rig.id} s={s} library={library} notify={notify}/> : <>
    {!rig && <p>Open a <button className="motion-link" onClick={openLibrary}>whole model</button> to play these clips.</p>}
    <div className="motion-filters">
      <button aria-pressed={!local} onClick={()=>{scope(false);go(0)}}>All · {all.length.toLocaleString()}</button>
      <button aria-pressed={local} disabled={!table?.size} onClick={()=>{scope(true);go(0)}}
        title="Clips referenced by this appearance’s logical animation tables">Model table · {table?.size.toLocaleString()??'—'}</button>
    </div>
    {warning && <small>{warning}</small>}
    <label className="motion-search"><Search size={15}/><input type="search" aria-label="Search animations" placeholder="Search clips, e.g. pistol idle"
      value={query} onChange={e=>{search(e.target.value);go(0)}}/></label>
    <div className="clip-row motion-count">
      <span>{results.length ? (start+1)+'–'+Math.min(start+size,results.length)+' of '+results.length.toLocaleString() : 'No matching clips'}</span>
      <button disabled={!page} aria-label="Previous clips" onClick={()=>go(page-1)}><ArrowLeft size={15}/></button>
      <button disabled={start+size>=results.length} aria-label="Next clips" onClick={()=>go(page+1)}><ArrowRight size={15}/></button>
    </div>
    <div className="motion-list" ref={list} role="group" aria-label="Animation clips">
      {results.slice(start,start+size).map(p=><button key={p} aria-label={title(p)} aria-pressed={path===p} title={p+' · '+library.archiveOf?.(p)}
        onClick={()=>choose(p)}><Play size={12}/><span>{title(p)}</span>{table?.has(p)&&!local&&<small>Model</small>}</button>)}
      {!results.length && <button onClick={()=>{search('');scope(false);go(0)}}>Show all clips</button>}
    </div>
    {path ? <div className="motion-player">
      <div className="clip-row"><strong title={path}>{title(path)}</strong><button aria-label="Close clip" onClick={()=>choose('')}><X size={15}/></button></div>
      <small>{library.archiveOf?.(path)}</small>
      {error ? <p role="alert">{error}</p> : clip && rig ? <Player key={path+rig.id} s={s} root={rig.id} clip={clip} notify={notify}/> : rig && <p role="status">Reading clip…</p>}
    </div> : <p>Select a clip to preview. Assign it to edit bone keys on the timeline.</p>}
    </>}
  </section>
}

export function Player({s,root,clip,notify,running}: Pick<Props,'s'|'notify'> & {root:string,clip:NativeClip,running?:(play:boolean)=>void}) {
  const [playing,play] = useState(true), [loop,repeat] = useState(true)
  const [frame,seek] = useState<number|null>(0), [speed,rate] = useState(1)
  const [travel,move] = useState(false)
  useEffect(()=>{running?.(playing&&loop)},[playing,loop,running])
  const [message,signal]=useState<SwgEvent>()
  const current = useRef(0)
  const hidden=frame!==null&&clip.hideHeld&&frame>=clip.hideHeld[0]&&frame<clip.hideHeld[1]
  useEffect(()=>{
    if(!hidden)return
    const held=new Set<import('three').Object3D>()
    for(const entry of s.stage.models.get(root)?.entries??[]){
      if(entry.type!=='bone'||!/^hold_[lr]$/i.test(entry.object.userData.swgJoint??entry.object.name))continue
      for(const child of entry.object.children)if(child.type!=='Bone'&&child.visible){
        held.add(child);child.visible=false
      }
    }
    s.stage.request()
    return ()=>{for(const o of held)o.visible=true;s.stage.request()}
  },[s,root,hidden])
  const doc = s.doc, at = s.frame, timeline = s.playing, item = doc.items[root]
  const tracks = useMemo(()=>placedTracks(clip,root,item,travel),[clip,root,item,travel])
  function scrub(next:number|null) {
    current.current=next??0
    seek(next)
  }
  function stop() { play(false); scrub(null); signal(undefined) }
  // A timeline command, edit or undo takes control back from the preview.
  const last = useRef({doc,at,timeline})
  useEffect(()=>{
    if(last.current.doc!==doc || last.current.at!==at || timeline) stop()
    last.current={doc,at,timeline}
  },[doc,at,timeline])
  useEffect(()=>{
    if (frame!==null && !timeline && s.doc===doc && !s.stage.busy && !s.stage.baking && !s.stage.exporting) s.stage.seek(at,{frame,tracks})
  },[s,doc,at,tracks,frame,timeline])
  useEffect(()=>()=>{if(s.stage.ready && !s.stage.baking && !s.stage.exporting)s.stage.seek(s.frame)},[s,clip,frame===null])
  useEffect(()=>{
    if (!playing || timeline) return
    let id=0
    const start=performance.now(), from=current.current
    let emitted=from===0?-1:from
    const tick=(now:number)=>{
      const next=from+Math.floor((now-start)*clip.fps*speed/1000)
      if(next>emitted){
        const cue=dispatchMessages(root,clip.events,emitted,next,clip.end,loop?clip.repeatFrom??0:undefined,'preview')
        if(cue)signal(cue)
        emitted=next
      }
      if(!loop && next>=clip.end){scrub(clip.end);play(false);return}
      const repeat=clip.repeatFrom??0
      scrub(next<clip.end?next:repeat+(next-repeat)%(clip.end-repeat))
      id=requestAnimationFrame(tick)
    }
    id=requestAnimationFrame(tick)
    return ()=>cancelAnimationFrame(id)
  },[playing,clip,speed,loop,timeline])
  function assign() {
    if (replacesAnimation(doc,root,clip,travel) && !confirm('Replace matching motion tracks and this rig’s SWG event list from frame 0? You can undo this edit.')) return
    stop()
    const focus = [...clip.tracks].find(([,track])=>Object.values(track).some(keys=>Object.keys(keys).length>1))
    s.change(assignAnimation(doc,root,clip,travel),false,focus?.[0]??root)
    s.seek(0)
    notify('Assigned '+title(clip.path)+' · Edit keys in the timeline or undo to restore.')
  }
  return <>
    <p>{clip.matched}/{clip.total} joints · {(clip.end/clip.fps).toFixed(2)} s · {clip.events.length} events</p>
    {message&&<small className="motion-event">Last event · {message.name} · frame {message.frame}</small>}
    {clip.matched<clip.total && <small className="motion-warning">Skipped {clip.total-clip.matched} unmatched · {clip.missing.slice(0,3).join(', ')}{clip.missing.length>3?'…':''}</small>}
    <div className="clip-row">
      <input type="range" aria-label="Preview frame" min={0} max={clip.end} value={frame??0} disabled={timeline}
        onChange={e=>{play(false);scrub(+e.target.value)}}/>
      <small>{frame??0} / {clip.end}</small>
    </div>
    <div className="clip-row">
      <button className="secondary" aria-label={playing?'Pause preview':'Play preview'} disabled={timeline}
        onClick={()=>{if(!playing && (frame===null||frame===clip.end))scrub(0);play(!playing)}}>{playing?<Pause size={15}/>:<Play size={15}/>}</button>
      <button aria-label="Stop preview" disabled={frame===null} onClick={stop}><Square size={14}/></button>
      <button aria-label="Loop preview" aria-pressed={loop} onClick={()=>repeat(!loop)}><Repeat size={16}/></button>
      <select aria-label="Preview speed" value={speed} onChange={e=>rate(+e.target.value)}>
        {[.25,.5,1,1.5,2].map(n=><option key={n} value={n}>{n}×</option>)}
      </select>
      {clip.travel && <label title="Include root movement"><input type="checkbox" checked={travel} onChange={e=>move(e.target.checked)}/>Travel</label>}
    </div>
    <button className="primary wide" onClick={assign}>{clip.matched<clip.total?'Assign matching joints':'Assign to timeline'}</button>
  </>
}
