import {axes,type Placement,type Transform,type Triple} from './sceneProject'

export type Tool='place'|'translate'|'rotate'|'scale'
const tools:Record<Tool,string>={place:'Place',translate:'Move',rotate:'Rotate',scale:'Scale'}
const labels={position:'Move · m',rotation:'Rotate · °',scale:'Scale · ×'}

export function SceneInspector({objects,active,select,tool,changeTool,update,duplicate,remove,undo,canUndo,disabled}:{
  objects:Placement[],active?:Placement,select:(id:string|null)=>void,tool:Tool,changeTool:(tool:Tool)=>void,
  update:(value:Transform)=>void,duplicate:()=>void,remove:()=>void,undo:()=>void,canUndo:boolean,disabled:boolean
}){
  return <fieldset className="scene-inspector" disabled={disabled}>
    <div className="scene-tools">
      {(Object.keys(tools) as Tool[]).map(key=><button key={key} aria-pressed={key===tool}
        onClick={()=>changeTool(key)}>{tools[key]}</button>)}
      <button disabled={!canUndo} onClick={undo}>Undo</button>
    </div>
    <div className="scene-list">
      <select aria-label="Placed objects" value={active?.id||''} onChange={e=>select(e.target.value||null)}>
        <option value="">Select a placed object</option>
        {objects.map((o,i)=><option key={o.id} value={o.id}>{i+1} · {o.name}</option>)}
      </select>
      <button disabled={!active} onClick={duplicate}>Duplicate</button>
      <button disabled={!active} onClick={remove}>Delete</button>
    </div>
    {active&&<section className="scene-values">
      {axes.map(key=><section key={key}><strong>{labels[key]}</strong>
        <div>{active[key].map((value,i)=>{
          const axis=(key==='position'?['East','Up','North']:['X','Y','Z'])[i]
          return <label key={active.id+'-'+i+'-'+value}>{axis}
            <input type="number" step="any" defaultValue={+value.toFixed(5)}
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
  </fieldset>
}
