import {useMemo,useRef,useState} from 'react'
import {categories,results,type Asset} from './sceneCatalog'

export function AssetPicker({assets,selected,choose,disabled}:{assets:Asset[],selected:string,choose:(a:Asset)=>void,disabled:boolean}){
  const [q,query]=useState(''),[kind,filter]=useState('All'),[offset,page]=useState(0)
  const [open,show]=useState(false),[cursor,focus]=useState(0)
  const input=useRef<HTMLInputElement>(null)
  const {hits,total}=useMemo(()=>results(assets,q,kind,offset),[assets,q,kind,offset])
  function reset(start=0){page(start);focus(0);show(true)}
  function pick(asset:Asset){
    if(!asset.placeable||disabled)return
    choose(asset)
    show(false)
  }
  return <div className="asset-picker" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))show(false)}}>
    <label>Object category<select disabled={disabled} value={kind} onChange={e=>{filter(e.target.value);reset();input.current?.focus()}}>
      {categories.map(c=><option key={c}>{c}</option>)}
    </select></label>
    <label>Search assets<input ref={input} role="combobox" autoComplete="off" disabled={disabled}
      aria-expanded={open} aria-controls="assets" aria-autocomplete="list"
      aria-activedescendant={open&&hits[cursor]?'asset-'+cursor:undefined}
      placeholder="House, rifle, red shirt…" value={q} onFocus={()=>show(true)} onClick={()=>show(true)}
      onChange={e=>{query(e.target.value);reset()}}
      onKeyDown={e=>{
        if(e.key==='Escape')show(false)
        if(e.key==='Enter'&&hits[cursor])pick(hits[cursor])
        if(e.key==='ArrowDown'||e.key==='ArrowUp'){
          e.preventDefault();show(true)
          const next=Math.max(0,Math.min(hits.length-1,cursor+(e.key==='ArrowDown'?1:-1)))
          focus(next)
          document.getElementById('asset-'+next)?.scrollIntoView({block:'nearest'})
        }
      }}/></label>
    <small>Selected · {selected}</small>
    {open&&<div className="asset-menu">
      <div><span role="status">{total?offset+1+'–'+(offset+hits.length)+' of '+total:'No matches'}</span>
      <button disabled={!offset} onClick={()=>reset(offset-40)}>Prev</button>
      <button disabled={offset+40>=total} onClick={()=>reset(offset+40)}>Next</button></div>
      <div id="assets" role="listbox" aria-label="Asset results" key={kind+q+offset}>
        {hits.map((a,i)=><button role="option" key={a.id} id={'asset-'+i} aria-selected={i===cursor}
          aria-disabled={!a.placeable} onClick={()=>pick(a)} onPointerMove={()=>focus(i)}>
          <b>{a.name}</b><small>{a.category} · {a.model===undefined?a.id:'Local'}{!a.placeable?' · Reference only':''}</small>
        </button>)}
      </div>
    </div>}
  </div>
}
