import { useMemo, useState } from 'react'
import { zipSync } from 'three/addons/libs/fflate.module.js'
import { download, type Session } from '../session'
import { chunk, form, strings } from '../swg'
import { buildTre } from '../tre'
import { previewMarkers } from './markerPreview'
import type { StaticOptions, Marker } from './staticWrite'
import { currentLibrary } from './sources'
import { indexTreFiles } from './treLibrary'

export function staticAssets(s: Session) {
  return s.doc.assets.filter(a => a.kind!=='Light' && a.kind!=='Avatar' && !s.doc.items[a.id]?.deleted && s.stage.models.get(a.id)?.bindings.length===0)
}
const nameOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9_]+/g,'_').slice(0,40)

function assetStem(s:Session, id:string) {
  const title=s.doc.items[id].name
  return nameOf(/^wp[ _]/i.test(title) ? 'wp_studio_'+title.slice(3) : 'studio_'+title).replace(/_+$/,'')
}

export function PackStatic({s, exportGLB}: {s:Session, exportGLB:()=>void}) {
  const models=staticAssets(s)
  const [choice, select] = useState(()=>models.find(m=>m.id===s.entry?.root)?.id ?? models.at(-1)?.id)
  const [stem, rename] = useState(()=>choice ? assetStem(s,choice) : '')
  const [native, keep] = useState(()=>!models.find(m=>m.id===choice)?.npcSource?.rebuilt), [levels, setLevels]=useState(3), [distance, setDistance]=useState('')
  const [collision, setCollision]=useState<StaticOptions['collision']>('solid')
  const [sockets,setSockets]=useState<StaticOptions['attachments']|'auto'>('auto')
  const [shader,setShader]=useState<StaticOptions['shader']>('auto')
  const [markers, setMarkers]=useState<Marker[]>([])
  const [info, showInfo]=useState<string[]>([])
  const [override, replace] = useState(false), [busy, wait]=useState(false)
  const [error, fail]=useState(''), [report, done]=useState('')
  const asset=models.find(m=>m.id===choice), model=choice && s.stage.models.get(choice)
  const path=asset?.npcSource?.path, library=currentLibrary()
  const original=path && /^appearance\/(?:[\w-]+\/)*[\w-]+\.(?:msh|apt|lod|cmp)$/.test(path) && library?.has(path) ? path : undefined
  const preserve=!!path && native
  const canOverride=original && (preserve || !original.endsWith('.cmp'))
  const target=override && canOverride ? original : 'appearance/'+stem+'.apt'
  const single=target.endsWith('.msh')
  const attachments=sockets==='auto' ? (stem.startsWith('wp_')?'weapon':path?'existing':'prop') : sockets
  const [review, reviewing]=useState(false)
  const suggested=useMemo(()=>review && model ? previewMarkers(model,preserve?'existing':attachments) : [],[review,model,preserve,attachments])
  function reset() { done('');fail('');showInfo([]) }
  async function pack(zip:boolean) {
    if (!model || !asset || busy || !stem) return
    const project=s.doc
    wait(true); reset()
    try {
      const { staticFiles, staticGlb } = await import('./staticMesh')
      let files:Record<string,Uint8Array>
      if (preserve) {
        if (!library || !original) throw Error('Link the original game folder to preserve its native data.')
        const {preserveStatic}=await import('./preserveStatic')
        files=await preserveStatic(model,project,library,asset.npcSource!,stem,override,markers)
      } else {
        files=await staticFiles(model,project,stem,{collision,markers,shader,attachments,levels:single?1:levels,
          distance:distance && levels>1 && !single ? Number(distance) : undefined})
        const generated=Object.keys(files).find(p=>p.endsWith('.lod')) ?? 'appearance/mesh/'+stem+'.msh'
        if (target.endsWith('.apt')) files[target]=form('APT ',form('0000',chunk('NAME',strings([generated]))))
        else if (target!==generated) {
          if (target.slice(-4)!==generated.slice(-4)) throw Error('This direct LOD replacement needs at least two distinct levels. Use a new appearance for a simpler model.')
          files[target]=files[generated]
          delete files[generated]
        }
      }
      for (const name of Object.keys(files)) {
        if (library?.has(name) && !(override && name===original))
          throw Error('The client already contains '+name+'. Choose a different file name.')
      }
      const {blob}=await buildTre(files)
      const verified=await indexTreFiles([new File([blob],stem+'.tre')])
      const linked=preserve && library ? {...verified,
        has:(p:string)=>verified.has(p)||library.has(p),
        read:(p:string)=>verified.has(p)?verified.read(p):library.read(p)} : verified
      const counts:string[]=[], dependencies=new Set<string>(), notes=new Set<string>()
      let total=1
      for (let i=0;i<total;i++) {
        const check=await staticGlb(linked,target,i)
        total=check.levels ?? 1
        if (!check.meshes) throw Error('No geometry in LOD '+i+'.')
        for (const message of check.warnings) {
          if (!preserve || /missing |unsupported native appearance/i.test(message)) throw Error(message)
          notes.add(message)
        }
        for (const path of check.paths) dependencies.add(path)
        for (const line of check.nativeInfo ?? []) notes.add(line)
        const data=await check.glb.arrayBuffer()
        const gltf=JSON.parse(new TextDecoder().decode(new Uint8Array(data,20,new DataView(data).getUint32(12,true))))
        let faces=0
        for (const mesh of gltf.meshes) for (const p of mesh.primitives) faces+=gltf.accessors[p.indices].count/3
        counts.push('LOD '+i+' · '+faces.toLocaleString()+' triangles')
      }
      if (Object.keys(files).some(p=>!dependencies.has(p))) throw Error('A file is unreachable from the exported appearance.')
      for (const p of dependencies) if (!verified.has(p)) notes.add('Requires installed '+p)
      showInfo([...counts,...notes])
      if (project!==s.doc || library!==currentLibrary()) throw Error('The scene or library changed. Review the model and build again.')
      if (zip) download(stem+'-swg.zip',new Blob([new Uint8Array(zipSync(files))],{type:'application/zip'}))
      else download(stem+'.tre',blob)
      done('Reopened and checked '+Object.keys(files).length+' files. '+(override ? 'Load this patch ahead of the original archives to see the replacement.' : 'Use the appearance path above in your client template.'))
    } catch(e) { fail(e instanceof Error?e.message:String(e)) }
    finally { wait(false) }
  }
  if (!models.length) return <section className="avatar-tool"><p>Open a prop or weapon, import a rigid GLB or use Model from parts first. For a rigged model, use Pack NPC.</p></section>
  return <section className="avatar-tool auto-rig npc-report" onChange={reset}>
    <label>Asset<select disabled={busy} value={choice} onChange={e=>{
      const id=e.target.value
      select(id); rename(assetStem(s,id)); replace(false); keep(!models.find(m=>m.id===id)?.npcSource?.rebuilt);setMarkers([]);setSockets('auto');reset()
    }}>{models.map(a=><option key={a.id} value={a.id}>{s.doc.items[a.id].name}</option>)}</select></label>
    <label>File name<input value={stem} maxLength={40} disabled={busy} onChange={e=>{rename(nameOf(e.target.value)); done('');fail('')}}/></label>
    {path && <label>Source data<select disabled={busy} value={preserve?'native':'rebuild'} onChange={e=>{keep(e.target.value==='native');replace(false)}}>
      <option value="native">Preserve native levels, collision and shaders</option>
      <option value="rebuild">Rebuild from visible geometry</option>
    </select></label>}
    {canOverride && <label className="npc-check"><input type="checkbox" checked={override} disabled={busy} onChange={e=>{replace(e.target.checked);done('');fail('')}}/>Replace this appearance in a separate patch</label>}
    <code>{target}</code>
    {!override && <small className="fine">Start the file name with wp_ to list a new weapon under Weapons.</small>}
    <p>{override ? 'Every object using this path will use the replacement while the patch is active. Your original TREs stay unchanged.' : 'Creates a new appearance. Assign it to an object template to use it in game. Server rules and weapon stats are separate.'}</p>
    {preserve ? <p className="fine">{original ? 'Keeps all source LODs, distances, collision, hardpoints and shader links. Move, rotate or scale the whole object. Changes to native material colors and supported color maps use private shader copies. For independent part edits or replacement geometry, choose Rebuild.' : 'Reconnect the original client folder to preserve native files, or choose Rebuild.'}</p>
      : <details className="native-setup">
        <summary>Game geometry · {single?1:levels} LOD{single||levels===1?'':'s'} · {collision} collision · {attachments} hardpoints</summary>
        <fieldset disabled={busy}>
        <label>Detail levels<select disabled={single} value={single?1:levels} onChange={e=>setLevels(Number(e.target.value))}>
          {[1,2,3,4,5,6].map(n=><option key={n} value={n}>{n===1?'1 · full detail only':'Up to '+n+' · reduce with distance'}</option>)}
        </select></label>
        {levels>1 && !single && <label>First switch distance in meters<input type="number" placeholder="Automatic from size" min={0.1} step={0.1} max={10000} value={distance} onChange={e=>setDistance(e.target.value)}/></label>}
        <p className="fine">{single?'A direct MSH replacement has one detail level. Choose a new appearance to generate a LOD group.':'The editor skips levels that would duplicate the previous geometry.'}</p>
        <label>Collision<select value={collision} onChange={e=>setCollision(e.target.value as StaticOptions['collision'])}>
          <option value="solid">Solid · mesh and movement</option>
          <option value="mesh">Mesh only · ray tests</option><option value="box">Box · fit bounds</option>
          <option value="sphere">Sphere · fit bounds</option><option value="none">None</option>
        </select></label>
        {collision==='solid' && <p className="fine">Keeps the triangles and fits a simple shape to block movement. Check openings and narrow gaps in game.</p>}
        {collision==='mesh' && <p className="fine">Players can walk through a mesh alone in PRE-CU. Choose Solid to block movement.</p>}
        <label>Shader<select value={shader} onChange={e=>setShader(e.target.value as StaticOptions['shader'])}>
          <option value="auto">Automatic · opaque or cutout</option><option value="opaque">Opaque</option><option value="cutout">Alpha cutout</option>
        </select></label>
        <label>Hardpoints<select value={sockets} onChange={e=>setSockets(e.target.value as typeof sockets)}>
          <option value="auto">Automatic · {attachments}</option><option value="weapon">Weapon · muzzle, scope and stock</option>
          <option value="prop">Prop · attach at base</option><option value="existing">Imported markers only</option><option value="none">None</option>
        </select></label>
        <p className="fine">Uses the current transform and visible surfaces. Weapon presets assume a barrel facing +Z. Imported hardpoints take priority. Use the hardpoint controls below to adjust placement. Rebuilding replaces custom effects, original collision and distance meshes.</p>
      </fieldset></details>}
    <details className="native-setup" onToggle={e=>reviewing(e.currentTarget.open)}>
      <summary>Place or override hardpoints ({markers.length})</summary>
      <p className="fine">Use a matching name to override a point. Enter final SWG coordinates in meters and XYZ rotations in degrees. SWG X is the opposite of editor X.</p>
      {suggested.map(p=><button key={p.name} className="secondary wide point-value"
        disabled={busy || markers.length>=64 || markers.some(m=>m.name.toLowerCase()===p.name.toLowerCase())}
        onClick={()=>{reset();setMarkers([...markers,p])}}>
        <strong>{p.name}</strong> <span>{[p.x,p.y,p.z].map(v=>v.toFixed(3)).join(' / ')}</span> Edit
      </button>)}
      {markers.map((point,i)=><div className="point-edit" key={i}>
        <label>Hardpoint name<input disabled={busy} value={point.name} placeholder="muzzle" onChange={e=>setMarkers(markers.map((m,j)=>j===i?{...m,name:e.target.value}:m))}/></label>
        <div className="point-grid">{(['x','y','z','rx','ry','rz'] as const).map(key=><label key={key}>{key.toUpperCase()}
          <input type="number" step={key.length===1?0.001:1} disabled={busy} value={Number.isNaN(point[key])?'':point[key]}
            onChange={e=>setMarkers(markers.map((m,j)=>j===i?{...m,[key]:e.target.valueAsNumber}:m))}/>
        </label>)}</div>
        <button disabled={busy} onClick={()=>{reset();setMarkers(markers.filter((_,j)=>i!==j))}}>Remove override</button>
      </div>)}
      <button className="secondary wide" disabled={busy || markers.length>=64} onClick={()=>{reset();setMarkers([...markers,{name:'',x:0,y:0,z:0,rx:0,ry:0,rz:0}])}}>Add hardpoint</button>
    </details>
    <p className="fine">SWG output uses native materials and color maps. Editor-only lighting and physical material controls do not transfer.</p>
    <div className="npc-options">
      <button className="primary" disabled={busy || !stem || preserve && !original} onClick={()=>void pack(false)}>{busy?'Checking…':'Save TRE'}</button>
      <button className="secondary" disabled={busy || !stem || preserve && !original} onClick={()=>void pack(true)}>Loose files · ZIP</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {report && <p role="status">{report}</p>}
    {info.length>0 && <details open><summary>Verified levels and dependencies</summary><ul>{info.map((line,i)=><li key={i}>{line}</li>)}</ul></details>}
    <button className="secondary wide" disabled={busy} onClick={exportGLB}>Export scene · GLB</button>
  </section>
}
