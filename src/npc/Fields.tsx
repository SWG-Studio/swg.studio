import {useMemo,useState} from 'react'
import {inspectFields,scalar,updateField,type Field,type Kind,type Schema} from './structured'

type Props={data:Uint8Array,apply:(data:Uint8Array)=>void,disabled:boolean}
export function Fields({data,apply,disabled}:Props){
  const result=useMemo(()=>{
    try{return inspectFields(data)}
    catch(e){return e instanceof Error?e.message:'Unsupported file version.'}
  },[data])
  if(!result)return null
  if(typeof result!=='string'&&!result.fields.length&&!result.chunks.length)return <small>{result.title}</small>
  if(typeof result==='string')return <small>Field view unavailable · {result}</small>
  return <Editor schema={result} {...{data,apply,disabled}}/>
}

function Editor({schema,data,apply,disabled}:Props & {schema:Schema}){
  const [query,search]=useState(''),[limit,more]=useState(30)
  const [selected,pick]=useState<number>(),[raw,mode]=useState(!schema.fields.length)
  const [kind,type]=useState<Kind>('float'),[offset,locate]=useState('0')
  const [value,edit]=useState(''),[message,report]=useState('')
  const rows=useMemo(()=>{
    const results:{label:string,index:number}[]=[]
    const terms=query.toLowerCase().trim().split(/\s+/)
    const length=raw?schema.chunks.length:schema.fields.length
    for(let index=0;index<length && results.length<=limit;index++){
      const label=raw?schema.chunks[index].name:schema.fields[index].label+' · '+schema.fields[index].value
      const text=label.toLowerCase()
      if(terms.every(term=>text.includes(term)))results.push({label:label.slice(0,180),index})
    }
    return results
  },[schema,query,limit,raw])
  const chunk=raw && selected!==undefined?schema.chunks[selected]?.node:undefined
  function read(i:number|undefined,k:Kind,at:string):Field|undefined{
    if(i===undefined)return
    if(!raw)return schema.fields[i]
    if(!/^\d+$/.test(at))return
    try{return scalar(schema.chunks[i].node,+at,k)}catch{return}
  }
  const field=read(selected,kind,offset)
  function choose(i?:number,k=kind,at='0'){
    pick(i);locate(at);type(k);edit(read(i,k,at)?.value??'');report('')
  }
  function commit(){
    if(!field)return
    try{
      const next=updateField(data,field,value)
      apply(next);report('Field applied. Add this file to the patch to keep your changes.')
    }catch(e){report(e instanceof Error?e.message:String(e))}
  }
  return <details className="native-fields">
    <summary>{schema.title} · {schema.fields.length.toLocaleString()} fields{schema.chunks.length?' · '+schema.chunks.length+' chunks':''}</summary>
    {!!schema.chunks.length && !!schema.fields.length && <div className="patch-actions">
      <button aria-pressed={!raw} onClick={()=>{mode(false);search('');choose()}}>Named fields</button>
      <button aria-pressed={raw} onClick={()=>{mode(true);search('');choose()}}>Chunk values</button>
    </div>}
    <input type="search" aria-label="Find field" value={query} placeholder="Find a field or value" maxLength={120}
      onChange={e=>{search(e.target.value);more(30)}}/>
    <div className="patch-results" role="group" aria-label="Native fields">
      {rows.slice(0,limit).map(({label,index})=><button key={index} aria-pressed={selected===index}
        onClick={()=>choose(index)}>{label}</button>)}
      {rows.length>limit && <button onClick={()=>more(limit+30)}>More fields</button>}
      {!rows.length && <small>No matching fields</small>}
    </div>
    {chunk && <>
      <small>Advanced · {chunk.bytes.length} bytes. Choose a little-endian type and offset inside this chunk. Check the format before changing values.</small>
      <select className="patch-filter" aria-label="Value type" value={kind} onChange={e=>choose(selected,e.target.value as Kind,offset)}>
        <option value="float">Float32</option><option value="int">Int32</option><option value="short">UInt16</option><option value="byte">UInt8</option>
      </select>
      <label>Offset in chunk<input type="number" min="0" max={chunk.bytes.length-1} value={offset} onChange={e=>choose(selected,kind,e.target.value)}/></label>
      {!field && <p>Choose an offset with room for this value.</p>}
    </>}
    {field && <fieldset disabled={disabled}>
      <legend>{field.label}</legend>
      {field.kind==='flag'?<select className="patch-filter" value={value} aria-label="Field value" onChange={e=>edit(e.target.value)}>
        <option value="0">Off</option><option value="1">On</option></select>:
        field.kind==='localized'||field.kind==='source'?<textarea value={value} aria-label="Field value" rows={4} onChange={e=>edit(e.target.value)}/>:
        <input type={field.kind==='color'?'color':'text'} aria-label="Field value" value={value} onChange={e=>edit(e.target.value)}/>}
      <button disabled={value===field.value} onClick={commit}>Apply field</button>
    </fieldset>}
    {message&&<p role="status">{message}</p>}
  </details>
}
