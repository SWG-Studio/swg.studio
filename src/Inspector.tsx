import { SkinnedMesh } from 'three'
import { useState } from 'react'
import {Animations} from './npc/Animations'
import { Bone, Box, Clapperboard, ChevronDown, Ellipsis, Focus, Image, Link2, Link2Off, Move3d, RotateCcw, SlidersHorizontal, Sun, Trash2, Copy, DiamondPlus, Blend, Cuboid, Globe, X } from 'lucide-react'
import { Color, Field, Icon, Menu, Option, Section, Slider } from './controls'
import { riggable } from './autorig/autorig'
import { Ball } from './Library'
import { MaterialActions, SurfaceControls } from './MaterialPanel'
import { isUnlit, relight } from './material/relight'
import { BuildPanel } from './BuildPanel'
import { LightSetup } from './PresentPanel'
import { celDefaults, celRanges, validShader, channels, lookOf, pose, zero, type Look, type Vec } from './project'
import { correctJoint, rest } from './rig'
import { validEvents, type SwgEvent } from './swgEvents'
import type { Session } from './session'

function TransformPanel({ s }: {s:Session}) {
  const [lock,setLock] = useState(true)
  const values = pose(s.item,s.frame)
  const light = !!s.item.light
  function reset() {
    s.adjust(rest(s.entry!,s.doc))
  }
  return <Section name={s.entry?.type === 'bone' ? 'Bone transform' : 'Transform'} icon={Move3d}
    actions={<Icon icon={RotateCcw} title="Reset transform to rest" action={reset} size={14}/>}>
    {channels.map(c => {
      if (light && c !== 'position') return null
      const name = c[0].toUpperCase()+c.slice(1)
      return <div className="axis-row" key={c}>
        <span>{name}{c === 'scale' && <Icon icon={lock ? Link2 : Link2Off} title={lock?'Unlink axes':'Link axes'} action={()=>setLock(!lock)} size={12}/>}</span>
        {['X','Y','Z'].map((axis,i) => <label key={axis}>
          <b>{axis}</b>
          <Field name={name+' '+axis} digits={c==='rotation'?1:2} value={values[c][i]} set={n => {
            const vec = [...values[c]] as Vec
            if (c==='scale' && lock) {
              const factor = n/(vec[i] || 1)
              vec.forEach((v,k) => vec[k] = v*factor)
            }
            vec[i] = n
            s.adjust({ [c]:vec })
          }}/>
        </label>)}
      </div>
    })}
    {s.entry?.type === 'bone' && <button className="secondary wide" onClick={() => s.key('rotation',s.frame)}>
      <DiamondPlus size={15}/>{s.item.keys.rotation?.[s.frame] ? 'Remove rotation key' : 'Key rotation'} at {s.frame}
    </button>}
    {s.entry?.type === 'bone' && <JointEditor s={s}/>}
  </Section>
}

function JointEditor({s}:{s:Session}) {
  const bone = s.entry!
  const model = s.stage.models.get(bone.root)!
  if (!model.bindings.some(b=>b.id===bone.id)) return null
  const offset = s.item.jointOffset ?? zero
  function change(v:Vec) { s.change(correctJoint(s.doc,model,bone,v)) }
  return <details className="joint">
    <summary>Correct joint pivot</summary>
    <p>Offset the pivot in local meters. The skin and child joints stay in place in the rest pose.</p>
    <div className="axis-row">
      {['X','Y','Z'].map((axis,i) => <label key={axis}>
        <b>{axis}</b><Field name={'Joint offset '+axis} digits={3} value={offset[i]} set={n=>{
          const v = [...offset] as Vec
          v[i] = n
          change(v)
        }}/>
      </label>)}
      <Icon icon={RotateCcw} title="Reset pivot" size={14} action={()=>change(zero)}/>
    </div>
  </details>
}

function MaterialPanel({s,notify}: {s:Session;notify:(text:string)=>void}) {
  const material = s.material!
  return <Section name="Material" icon={Blend} actions={
    <><MaterialActions {...{s,notify}}/><span className="small-count" title="Material slots">{s.entry!.slots.length}</span></>}>
    <div className="slot">
      <Ball mat={material}/>
      <select aria-label="Material slot" value={s.materialId} onChange={e => {s.slot=e.target.value;s.emit()}}>
        {s.entry!.slots.map(id => <option value={id} key={id}>{s.doc.materials[id].name}</option>)}
      </select><ChevronDown size={14}/>
    </div>
    <SurfaceControls key={s.materialId} surface={material} material={s.stage.models.get(s.entry!.root)!.slots.get(s.materialId!)} pictures={s.doc.images}
      change={(change,live,pictures)=>s.surface(change,live,pictures)} finish={s.finish} notify={notify}/>
  </Section>
}

function Unlit({s,run,notify}: {s:Session;run:(fn:()=>Promise<void>)=>void;notify:(text:string)=>void}) {
  const entry = s.entry, model = entry && s.stage.models.get(entry.root)
  if (!model || s.doc.assets.find(a => a.id === entry.root)?.kind !== 'GLB' || !isUnlit(model, entry)) return null
  return <Section name="Material" icon={Blend}>
    <p className="unlit-note">This model is painted and ignores lights, so its materials can’t be changed yet.</p>
    <button className="secondary wide" onClick={() => run(async () => {
      const { materials } = await relight(s, entry.root)
      notify(`${materials} ${materials === 1 ? 'material reacts' : 'materials react'} to light now. Undo brings the painted look back.`)
    })}>Make it react to light</button>
  </Section>
}

function Environment({s,run,panorama}: {s:Session;run:(fn:()=>Promise<void>)=>void;panorama:()=>void}) {
  const { environment: env } = s.doc
  const names = ['Studio Softbox','Golden Hour','Moonlight']
  return <Section name="Environment" icon={Sun}>
    <LightSetup s={s} run={run}/>
    <div className="slot env">
      <i className={'environment e'+names.indexOf(env.preset)}/>
      <select aria-label="Lighting preset" value={env.preset} onChange={e => {
        const preset = e.target.value
        const [intensity,rotation,exposure] = [[1,0,1],[1.15,65,1.15],[.65,185,.65]][names.indexOf(preset)]
        s.environment({preset,intensity,rotation,exposure})
      }}>{names.map(name=><option key={name}>{name}</option>)}</select>
      <ChevronDown size={14}/>
    </div>
    {env.panorama && s.doc.images?.[env.panorama] ? <div className="panorama"><Globe size={14}/><span title={s.doc.images[env.panorama].name}>{s.doc.images[env.panorama].name}</span>
        <Icon icon={X} title="Remove panorama" size={14} action={()=>s.environment({panorama:undefined})}/></div>
      : <button className="secondary wide" onClick={panorama} title="Reflections and light from a photographed place"><Globe size={14}/>Light with an HDR panorama</button>}
    <Slider name="Intensity" value={env.intensity} max={3} set={(intensity,live)=>s.environment({intensity},live)} finish={s.finish}/>
    <Slider name="Rotation" value={env.rotation} max={360} digits={0} set={(rotation,live)=>s.environment({rotation},live)} finish={s.finish}/>
    <Slider name="Exposure" value={env.exposure} max={2} min={.1} set={(exposure,live)=>s.environment({exposure},live)} finish={s.finish}/>
    <CelLook s={s}/>
  </Section>
}

const celSliders=[['shadow','Shadow edge',2],['outline','Outline',1],['rim','Rim light',2],['shine','Highlights',2]] as const

function CelLook({s}:{s:Session}) {
  const { cel=celDefaults } = s.doc.environment, look = lookOf(s.doc)
  return <>
    <div className="slot">
      <select aria-label="Render look" value={look} onChange={e=>s.environment({look:e.target.value as Look})}>
        <option value="standard">Standard shading</option>
        <option value="cel">Cel shading</option>
      </select>
      <ChevronDown size={14}/>
    </div>
    {look==='cel' && celSliders.map(([key,name,digits])=>
      <Slider key={key} name={name} value={cel[key]} min={celRanges[key][0]} max={celRanges[key][1]} digits={digits}
        set={(value,live)=>s.environment({cel:{...cel,[key]:value}},live)} finish={s.finish}/>)}
  </>
}

function SurfaceShader({s,id}:{s:Session,id:string}) {
  const item=s.doc.items[id],source=s.stage.entries.get(id)!.object.userData.swgShader??''
  const entry=s.stage.entries.get(id)!, slot=entry.slots[0]
  const palette=s.stage.models.get(entry.root)?.slots.get(slot)?.userData.swgPalette as import('./npc/palette').SwgPalette | undefined
  const tint=palette && typeof palette.path==='string' && typeof palette.variable==='string' &&
    Array.isArray(palette.colors) && palette.colors.length<=256 &&
    palette.colors.every(c=>typeof c==='string' && /^#[\da-f]{6}$/i.test(c)) ? palette : undefined
  const current=item.swgShader??source
  const [value,setValue]=useState(current)
  const path=value.trim()
  const valid=!path||validShader(path)
  return <details className="swg-events">
    <summary>{item.name} · {current||'Vertex colors'}</summary>
    {tint && <details>
      <summary>Native palette · {tint.variable}</summary>
      <p className="muted-note">{tint.path} · Tint matching surfaces together for Edited model or GLB.</p>
      <div className="npc-colors">{tint.colors.map((color,i)=><button key={i} type="button"
        title={i+' · '+color} aria-label={'Palette color '+i+' '+color} aria-pressed={s.doc.materials[slot]?.color===color}
        style={{background:color}} onClick={()=>s.paletteTint(entry.root,tint,color)}/>)}</div>
    </details>}
    <p className="muted-note">This shader path applies to the rig ZIP. Pack NPC rebuilds materials for an edited model.</p>
    <form onSubmit={e=>{e.preventDefault();if(valid)s.patch({swgShader:path},false,id)}}>
      <input aria-label={'Shader for '+item.name} placeholder="shader/metal.sht" value={value}
        maxLength={240} aria-invalid={!valid} onChange={e=>setValue(e.target.value)}/>
      <button disabled={!valid||path===current}>Apply</button>
    </form>
    <p className="muted-note">{valid?'Leave blank to bake vertex colors.':'Use a path like shader/metal.sht.'}</p>
    <button className="secondary wide" disabled={item.swgShader===undefined}
      onClick={()=>s.patch({swgShader:undefined},false,id)}>Reset shader</button>
    <button className="secondary wide" onClick={()=>{s.select(id);s.rigMode(false)}}>Edit surface</button>
  </details>
}

function EventPanel({s,id}:{s:Session,id:string}){
  const [name,setName]=useState('')
  const item=s.doc.items[id],events=item.swgEvents??[]
  const frame=Math.round(s.frame)
  const next=[...events,{name:name.trim(),frame}].sort((a,b)=>a.frame-b.frame)
  const change=(swgEvents:SwgEvent[])=>s.change({...s.doc,items:{...s.doc.items,[id]:{...item,swgEvents}}})
  return <details className="swg-events" open={events.length>0||undefined}>
    <summary>SWG events · {events.length}</summary>
    <form onSubmit={e=>{e.preventDefault();if(validEvents(next))change(next)}}>
      <input value={name} onChange={e=>setName(e.target.value)} placeholder="Message name" aria-label="SWG message" maxLength={128}/>
      <button disabled={!validEvents(next)}>Add at {frame}</button>
    </form>
    {events.map(event=><div key={event.name+':'+event.frame}>
      <button onClick={()=>s.seek(event.frame)}>{event.frame} · {event.name}</button>
      <Icon title={'Remove '+event.name+' at '+event.frame} icon={Trash2} action={()=>change(events.filter(e=>e!==event))}/>
    </div>)}
  </details>
}

type WorkspaceTools = {createRig:()=>void,openSwg:()=>void,autoRig:()=>void}

function RigPanel({s,createRig,openSwg,autoRig}:WorkspaceTools & {s:Session}) {
  const rigs=s.swgRigs
  const plain=riggable(s) && !s.stage.models.get(s.entry!.root)!.entries.some(e=>e.type==='bone' || e.initial.morphs?.length)
  const active=plain?undefined:s.swgSource
  const bones = active && s.stage.models.get(active.id)!.entries.filter(e => e.type==='bone' && !s.doc.items[e.id].deleted)
  const entries=active?s.stage.models.get(active.id)!.entries:[]
  const travel=entries.find(e=>e.object.userData.swgLocomotion)
  function depth(id: string):number {
    const p = s.stage.entries.get(id)?.parent
    return p && s.stage.entries.get(p)?.type === 'bone' ? 1+depth(p) : 0
  }
  return <div id="rig-controls" tabIndex={-1}>
    {active && bones ? <>
      <div className="rig-title"><Bone size={16}/>
        <select aria-label="Active rig" value={active.id} onChange={e=>s.select(e.target.value)}>
          {rigs.map(r=><option key={r.id} value={r.id}>{s.doc.items[r.id].name}</option>)}
        </select><span>{bones.length} {bones.length===1?'bone':'bones'}</span>
      </div>
      <Section name="SWG rig" icon={Bone}>
        <button className="secondary wide" onClick={()=>{s.select(travel?.id??active.id);s.rigMode(false)}}>Edit {travel?'locomotion':'model motion'}</button>
        {entries.filter(e=>e.object instanceof SkinnedMesh && !s.doc.items[e.id].deleted).map(e=>
          <SurfaceShader key={e.id+':'+s.doc.items[e.id].swgShader} s={s} id={e.id}/>)}
      </Section>
      <EventPanel s={s} id={active.id} key={'events'+active.id}/>
      {s.entry?.type==='bone' && s.entry.root===active.id ? <TransformPanel key={s.selected} s={s}/> : !!bones.length && !active.avatar && <p className="muted-note">Select a bone to edit its local pose.</p>}
      <div className="bones">
        {bones.map(e=><button className={s.selected===e.id?'selected':''} key={e.id}
          style={{paddingLeft:12+Math.min(depth(e.id),8)*12}} onClick={()=>{ s.select(e.id); s.use('rotate') }}>
          <Bone size={14}/>{s.doc.items[e.id].name}
        </button>)}
      </div>
    </> : plain?<div className="rig-start">
      <Bone size={32}/><h3>{s.doc.items[s.entry!.root].name} has no bones yet</h3>
      <p>Auto-rig finds the body, limbs and tail, and attaches the skin so the model can be posed.</p>
      <button className="primary wide" onClick={autoRig}>Auto-rig this model</button>
    </div> : <div className="rig-start">
      <Bone size={32}/><h3>Open an SWG rig</h3>
      <p>Select an appearance from your game archives or open a zipped MGN and SKT pair.</p>
      <button className="primary wide" onClick={createRig}>Browse TRE archives</button>
      <button className="secondary wide" onClick={openSwg}>Choose rig ZIP</button>
    </div>}
  </div>
}

export function Inspector({s,run,panorama,notify,...tools}: WorkspaceTools & {
  s:Session;run:(fn:()=>Promise<void>)=>void;panorama:()=>void;notify:(text:string)=>void
}) {
  const { entry,item } = s
  const Glyph = item?.light ? Sun : entry?.type==='bone' ? Bone : entry?.type==='part' ? Cuboid : Box
  return <>
    <div className="tabs inspector-tabs">
      <button className={!s.rig&&!s.animations?'current':''} onClick={()=>s.rigMode(false)}><SlidersHorizontal size={15}/>Inspector</button>
      <button className={s.rig?'current':''} onClick={()=>{
        if (!s.stage.models.get(s.entry?.root || '')?.entries.some(e => e.type==='bone' || e.initial.morphs?.length)) {
          const bone = [...s.stage.entries.values()].find(e=>e.type==='bone' || e.initial.morphs?.length)
          if (bone) s.select(bone.root)
        }
        s.rigMode(true)
      }}><Bone size={15}/>Rigging</button>
      <button className={s.animations?'current':''} onClick={()=>s.animationMode(s.animationPath)}><Clapperboard size={15}/>Animations</button>
    </div>
    <div className="properties">
      {s.animations ? <Animations s={s} openLibrary={tools.createRig} notify={notify}/> : s.rig ? <RigPanel {...{s,...tools}}/> : <>
        {entry && item ? <>
          <div className="object-title">
            <Glyph size={19}/>
            <input key={s.selected+item.name} aria-label="Object name" defaultValue={item.name} readOnly={entry.type==='bone'} maxLength={80}
              onKeyDown={e => { if (e.key==='Enter') e.currentTarget.blur() }}
              onBlur={e=>{ const name = e.currentTarget.value.trim() || item.name; e.currentTarget.value=name; if (name!==item.name) s.patch({name}) }}/>
            <Menu title="Object actions" className="mini" align="right" label={<Ellipsis size={17}/>}>
              <Option icon={Focus} action={()=>s.stage.focus()}>Frame selection</Option>
              <Option icon={Copy} action={()=>run(()=>s.duplicate())}>Duplicate assembly</Option>
              <Option icon={Trash2} action={()=>s.remove()} disabled={entry.type==='bone'}>Delete</Option>
            </Menu>
          </div>
          <TransformPanel s={s}/>
          <BuildPanel s={s} run={run}/>
          {s.material ? <MaterialPanel {...{s,notify}}/> : <Unlit {...{s,run,notify}}/>}
          {item.light && <Section name="Directional light" icon={Sun}>
            <Color name="Color" value={item.light.color} set={(color,live)=>s.patch({ light:{...s.item.light!,color} },live)} finish={s.finish}/>
            <Slider name="Light power" max={8} value={item.light.intensity} set={(intensity,live)=>s.patch({light:{...s.item.light!,intensity}},live)} finish={s.finish}/>
          </Section>}
        </> : <div className="object-title"><Image size={17}/>Scene settings</div>}
        <Environment {...{s,run,panorama}}/>

      </>}
    </div>
  </>
}
