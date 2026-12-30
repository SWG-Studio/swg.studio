import { useState, type CSSProperties } from 'react'
import { Bone, Box, Boxes, ChevronDown, ChevronRight, Eye, EyeOff, Layers3, Plus, Search, Sun, Triangle, X } from 'lucide-react'
import { shapes, type Shape, type Surface, type Kind } from './project'
import { Icon, Menu, Option } from './controls'
import { MaterialLibrary } from './MaterialPanel'
import type { Session } from './session'
import { colorOf, type Live } from './live/live'

export function Ball({ mat }: { mat: Surface }) {
  return <i className="ball" style={{ '--tone':mat.color, '--shine':1-mat.roughness, '--metal':mat.metalness } as CSSProperties}/>
}

function ShapePreview({ kind }: { kind: Shape }) {
  return <svg className="shape" viewBox="0 0 54 54">
    <defs>
      <linearGradient id={'body'+kind}><stop stopColor="#878997"/><stop offset=".32" stopColor="#dbdce3"/><stop offset=".9" stopColor="#777888"/><stop offset="1" stopColor="#9496a4"/></linearGradient>
      <radialGradient id={'cap'+kind} cx=".32" cy=".23" r=".8"><stop stopColor="#fafaff"/><stop offset=".84" stopColor="#787a88"/><stop offset="1" stopColor="#9b9ca9"/></radialGradient>
    </defs>
    {kind === 'Cube' && <><path fill="#d7d8df" d="M7 15 26 6 47 15 28 25Z"/><path fill="#b0b1bd" d="M7 15 28 25 28 48 7 37Z"/><path fill="#7a7c89" d="M28 25 47 15 47 37 28 48Z"/></>}
    {kind === 'Sphere' && <circle cx="27" cy="27" r="21" fill="url(#capSphere)"/>}
    {kind === 'Cylinder' && <><path d="M10 14 V39 A17 8 0 0 0 44 39 V14Z" fill="url(#bodyCylinder)"/><ellipse cx="27" cy="14" rx="17" ry="8" fill="#e2e2e9"/></>}
    {kind === 'Torus' && <ellipse cx="27" cy="27" rx="18" ry="11" transform="rotate(-25 27 27)" fill="none" stroke="url(#capTorus)" strokeWidth="12"/>}
    {kind === 'Cone' && <path d="M27 4 7 39 A20 9 0 0 0 47 39Z" fill="url(#bodyCone)"/>}
    {kind === 'Plane' && <path d="M1 27 24 12 53 26 31 42Z" fill="url(#capPlane)"/>}
  </svg>
}

export function AddMenu({ add, importFile, rig }: { add:(kind:Kind)=>void; importFile:()=>void; rig:()=>void }) {
  return <>
    {shapes.map(kind => <Option key={kind} icon={Box} action={() => add(kind)}>{kind}</Option>)}
    <hr/><Option icon={Sun} action={() => add('Light')}>Directional light</Option>
    <Option icon={Bone} action={rig}>NPC from TRE…</Option>
    <Option icon={Boxes} action={importFile}>Import GLB…</Option>
  </>
}

export function Library({s,live,add,addOptions,notify,make}: {
  s:Session; live:Live; add:(kind:Kind)=>void; addOptions:React.ReactNode; notify:(text:string)=>void; make:()=>void
}) {
  const [search,filter] = useState('')
  const [collapsed,fold] = useState<string[]>([])
  const [materials,tab] = useState(true)
  const { items, assets } = s.doc

  return <>
    <div className="panel-title"><Layers3 size={16}/>Scene
      <Menu title="Add object" label={<Plus size={17}/>} align="right" className="push mini">{addOptions}</Menu>
    </div>
    <div className="search">
      <Search size={14}/><input aria-label="Search scene" placeholder="Search objects…" value={search} onChange={e=>filter(e.target.value)}/>
      {!!search && <Icon icon={X} title="Clear search" action={()=>filter('')} size={13}/>}
    </div>
    <div className="tree">
      {assets.flatMap(({id:root}) => {
        const entries = s.stage.models.get(root)!.entries.filter(e => !items[e.id].deleted && e.type !== 'bone')
        const hasParts = entries.length > 1
        const closed = collapsed.includes(root)
        return entries.map(({id, type, parent}) => {
          const item = items[id]
          if (search && !item.name.toLowerCase().includes(search.toLowerCase())) return null
          if (parent && closed && !search) return null
          const Glyph = type === 'light' ? Sun : type === 'part' ? Triangle : Box
          return <div className={'tree-row ' + type + (s.selected === id ? ' selected' : '') + (item.hidden || items[root].hidden ? ' muted' : '')} key={id}>
            {hasParts && !parent ? <Icon icon={closed ? ChevronRight : ChevronDown} title={closed ? 'Expand group' : 'Collapse group'}
              action={() => fold(closed ? collapsed.filter(key=>key!==root) : [...collapsed,root])} size={14}/> : <i/>}
            <button className="tree-name" title={item.name} onClick={() => s.select(id)} onDoubleClick={() => s.stage.focus(id)}>
              <Glyph size={15}/><span>{item.name}</span>
            </button>
            {live.others.filter(p => p.selected === id).map(p => <em key={p.id} title={p.name+' has this selected'} style={{ background: colorOf(p) }}/>)}
            <Icon title={(item.hidden ? 'Show ' : 'Hide ')+item.name} icon={item.hidden ? EyeOff : Eye}
              action={()=>s.patch({ hidden: !item.hidden },false,id)} size={14}/>
          </div>
        })
      })}
      {(!assets.length || (search && !Object.values(items).some(i=>!i.deleted && i.name.toLowerCase().includes(search.toLowerCase()))))
        && <p className="muted-note">{search ? 'No matching objects' : 'Add an object to begin'}</p>}
    </div>
    <div className="library">
      <div className="tabs"><button className={materials?'current':''} onClick={()=>tab(true)}>Materials</button>
        <button className={!materials?'current':''} onClick={()=>tab(false)}>Primitives</button></div>
      {materials ? <MaterialLibrary {...{s,make,notify}}/> : <div className="tiles">
        {shapes.map(kind =>
          <button className="tile" key={kind} draggable onDragStart={e=>e.dataTransfer.setData('text/shape',kind)} onClick={()=>add(kind)}>
            <ShapePreview kind={kind}/><span>{kind}</span>
          </button>)}
      </div>}
    </div>
  </>
}
