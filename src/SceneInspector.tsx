import {useRef} from 'react'
import {axes,type Placement,type Transform,type Triple} from './sceneProject'

export type Tool='place'|'translate'|'rotate'|'scale'
const tools:Record<Tool,string>={place:'Place',translate:'Move',rotate:'Rotate',scale:'Scale'}
const labels={position:'Move · m',rotation:'Rotate · °',scale:'Scale · ×'}

export function SceneInspector({objects,active,select,canExport,fixedScale,ids,all,group,snap,spacing,download,tool,changeTool,update,duplicate,remove,undo,canUndo,disabled}:{
  objects:Placement[],active?:Placement,select:(id:string|null,toggle?:boolean)=>void,tool:Tool,changeTool:(tool:Tool)=>void,
  canExport:boolean,fixedScale:boolean,ids:string[],all:()=>void,group:(join:boolean)=>void,snap:(terrain:boolean,size?:number)=>void,
  spacing:number,download:(format:string)=>void
  update:(value:Transform)=>void,duplicate:()=>void,remove:()=>void,undo:()=>void,canUndo:boolean,disabled:boolean
}){
  const grid=useRef<HTMLInputElement>(null)
  return <fieldset className="scene-inspector" disabled={disabled}>
    <div className="scene-tools">
      {(Object.keys(tools) as Tool[]).map(key=><button key={key} disabled={fixedScale&&key==="scale"} aria-pressed={key===tool}
        onClick={()=>changeTool(key)}>{tools[key]}</button>)}
      <button disabled={!canUndo} onClick={undo}>Undo</button>
    </div>
    <div className="scene-list">
      <select aria-label="Placed objects" value={active?.id||''} onChange={e=>select(e.target.value||null)}>
        <option value="">Select a scene object</option>
        {objects.map((o,i)=><option key={o.id} value={o.id}>{o.snapshotId===undefined?i+1:(o.id==='ws-'+o.snapshotId?'Snapshot #':'Copy of #')+o.snapshotId} · {o.name}</option>)}
      </select>
      <button disabled={!active} onClick={duplicate}>Duplicate</button>
      <button disabled={!active} onClick={remove}>Delete</button>
    </div>
    <div className="scene-tools">
      <button disabled={!objects.length} onClick={all}>Select all</button>
      <button disabled={!active} onClick={()=>select(null)}>Clear selection</button>
      <button disabled={ids.length<2} onClick={()=>group(true)}>Group</button>
      <button disabled={!objects.some(o=>o.group&&ids.includes(o.id))} onClick={()=>group(false)}>Ungroup</button>
    </div>
    <details>
      <summary>{ids.length} selected · Ctrl / Cmd + click or choose here</summary>
      <section className="scene-checks">{objects.map((o,i)=><label key={o.id}>
        <input type="checkbox" checked={ids.includes(o.id)} onChange={()=>select(o.id,true)}/>
        {o.snapshotId===undefined?i+1:(o.id==='ws-'+o.snapshotId?'Snapshot #':'Copy of #')+o.snapshotId} · {o.name}{o.group?' · Group '+(1+objects.findIndex(r=>r.group===o.group)):''}
      </label>)}</section>
    </details>
    <div className="scene-tools">
      <label>Grid (m)<input type="number" ref={grid} key={spacing} min=".01" max="128" step="any" defaultValue={spacing}/></label>
      <button disabled={!active} onClick={()=>snap(false,grid.current?.valueAsNumber)}>Snap to grid</button>
      <button disabled={!active} onClick={()=>snap(true)}>Snap to terrain</button>
    </div>
    {active&&<section className="scene-values">
      {axes.map(key=><section key={key}><strong>{labels[key]}</strong>
        <div>{active[key].map((value,i)=>{
          const axis=(key==='position'?['East','Up','North']:['X','Y','Z'])[i]
          return <label key={active.id+'-'+i+'-'+value}>{axis}
            <input type="number" disabled={fixedScale&&key==="scale"} step="any" defaultValue={+value.toFixed(5)}
              aria-label={key+' '+axis} onKeyDown={e=>{
                if(e.key==='Enter')e.currentTarget.blur()
                if(e.key==='Escape'){e.currentTarget.value=String(value);e.currentTarget.blur()}
              }}
              onBlur={e=>{
                const n=e.currentTarget.valueAsNumber
                if(n!==+value.toFixed(5)){
                  e.currentTarget.value=String(+value.toFixed(5))
                  const next=[...active[key]] as Triple
                  next[i]=n
                  update({...active,[key]:next})
                }
              }}/>
          </label>
        })}</div>
      </section>)}
    </section>}
    <div className="scene-tools">
      <button disabled={!canExport} onClick={()=>download('snapshot')}>Export snapshot .ws</button>
      <button disabled={!canExport} onClick={()=>download('tre')}>Export TRE patch</button>
    </div>
    <small>Snapshot requires unscaled shared templates. Use TRE for custom static props. Both include the planet snapshot.</small>
  </fieldset>
}
