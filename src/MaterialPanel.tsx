import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { BookmarkPlus, Check, Dices, Download, ImagePlus, Images, Replace, RotateCcw, X } from 'lucide-react'
import type { MeshPhysicalMaterial } from 'three'
import { Color, Icon, Slider } from './controls'
import { download, type Session } from './session'
import { extension, readPicture, readTextures, writeMaterial } from './material/files'
import { library } from './material/library'
import { dressed, tintOf, valueOf } from './material/looks'
import sheet from './material/presets.webp'
import { groups, presets, surfaceOf } from './material/presets'
import { colorsOf, mapNames, patterns, settings, tidy, type MapName, type PatternKind, type Pictures, type Setting, type Surface, type Tint } from './material/surface'
import './material/material.css'

/** Asks for files without keeping an input on the page. */
export function pickFiles(accept: string, multiple = false) {
  return new Promise<File[]>(resolve => {
    const input = document.createElement('input')
    Object.assign(input, { type: 'file', accept, multiple })
    input.onchange = () => resolve([...input.files ?? []])
    input.oncancel = () => resolve([])
    input.click()
  })
}
export const imageTypes = '.png,.jpg,.jpeg,.webp'

/** The picture of a built-in material. */
export function Swatch({ index }: { index: number }) {
  const rows = Math.ceil(presets.length / 8)
  return <i className="swatch" style={{ backgroundImage: `url(${sheet})`, backgroundSize: `800% ${rows * 100}%`, backgroundPosition: `${index % 8 / 7 * 100}% ${Math.floor(index / 8) / (rows - 1) * 100}%` }}/>
}

type Change = (change: Partial<Surface>, live?: boolean, pictures?: Pictures) => void
type Source = 'none' | 'pattern' | 'photo' | 'maps'

function Group({ name, state, open, children }: { name: string, state?: string, open?: boolean, children: ReactNode }) {
  // It opens when an effect is turned on, and stays open when a slider passes zero.
  const [shown, show] = useState(!!open), before = useRef(open)
  useEffect(() => { if (open && !before.current) show(true); before.current = open }, [open])
  return <details className="surface-group" open={shown} onToggle={e => show(e.currentTarget.open)}><summary>{name}{state && <em>{state}</em>}</summary><div>{children}</div></details>
}

/** Every setting of a material. The Inspector edits a model with it, and the material maker a draft. */
export function SurfaceControls({ surface, material, pictures = {}, change, finish, notify }: {
  surface: Surface, material?: MeshPhysicalMaterial, pictures?: Pictures, change: Change, finish: () => void, notify: (text: string) => void
}) {
  const { pattern, photo, maps } = surface
  const [asked, ask] = useState<Source>()
  const source: Source = pattern ? 'pattern' : photo ? 'photo' : maps ? 'maps' : asked ?? 'none'
  const value = (key: Setting) => valueOf(material, surface, key)
  const slide = (key: Setting) => <div title={settings[key].about} key={key}><Slider name={settings[key].name} value={value(key)} min={settings[key].min} max={settings[key].max}
    digits={settings[key].max >= 300 ? 0 : 2} set={(v, live) => change({ [key]: v }, live)} finish={finish}/></div>
  const tint = (key: Tint, name: string) => <Color name={name} value={tintOf(material, surface, key)} set={(v, live) => change({ [key]: v }, live)} finish={finish}/>
  const state = (key: Setting) => value(key) !== settings[key].usual ? (key === 'opacity' ? Math.round(value(key) * 100) + '%' : 'On') : undefined
  const attempt = async (act: () => Promise<void>) => { try { await act() } catch (error) { notify(error instanceof Error ? error.message : String(error)) } }
  const choosePhoto = () => attempt(async () => {
    const [file] = await pickFiles(imageTypes)
    if (!file) return
    const id = crypto.randomUUID()
    change({ pattern: undefined, maps: undefined, photo: { ...photo, image: id }, color: '#ffffff' }, false, { [id]: await readPicture(file, file.name) })
  })
  const chooseFiles = () => attempt(async () => {
    const files = await pickFiles(imageTypes + ',.zip', true)
    if (!files.length) return
    const found = await readTextures(files)
    change({ ...texturesOf(found.maps), pattern: undefined, photo: undefined, maps: { ...maps, ...found.maps } }, false, found.pictures)
    notify(`Added ${Object.keys(found.maps).map(key => mapNames[key as MapName].toLowerCase()).join(', ')}.${found.skipped.length ? ` Left out ${found.skipped.join(', ')}.` : ''}`)
  })
  const chooseMap = (key: MapName) => attempt(async () => {
    const [file] = await pickFiles(imageTypes)
    if (!file) return
    const id = crypto.randomUUID()
    change({ maps: { ...maps, [key]: id } }, false, { [id]: await readPicture(file, file.name) })
  })
  const switchTo = (next: Source) => {
    ask(next)
    if (next === source) return
    change({ pattern: next === 'pattern' ? { kind: 'leather' } : undefined, photo: undefined, maps: undefined })
    if (next === 'photo') void choosePhoto()
    if (next === 'maps') void chooseFiles()
  }
  const colors = pattern && !pattern.plain ? pattern.colors ?? colorsOf(pattern.kind) : undefined
  const set = (next: Partial<NonNullable<Surface['pattern']>>, live = false) => change({ pattern: tidyPattern({ ...pattern!, ...next }) }, live)
  return <div className="surface-controls">
    <Color name="Base color" value={surface.color} set={(color, live) => change({ color }, live)} finish={finish}/>
    <Slider name="Metallic" value={surface.metalness} set={(metalness, live) => change({ metalness }, live)} finish={finish}/>
    <Slider name="Roughness" value={surface.roughness} set={(roughness, live) => change({ roughness }, live)} finish={finish}/>
    {material && dressed(material) && <label className="surface-check" title="Textures and effects that came with the model. A pattern or photo covers them where it has its own.">
      <input type="checkbox" checked={surface.own !== false} onChange={e => change({ own: e.target.checked ? undefined : false })}/>Keep the model’s own textures</label>}
    <Group name="Texture" open state={source === 'none' ? undefined : source === 'pattern' ? patterns[pattern!.kind].name : source === 'photo' ? 'Photo' : 'Files'}>
      <div className="surface-pick"><select aria-label="Texture source" value={source} onChange={e => switchTo(e.target.value as Source)}>
        <option value="none">No added texture</option><option value="pattern">Built-in pattern</option><option value="photo">Made from a photo</option><option value="maps">Texture files</option></select></div>
      {pattern && <>
        <div className="surface-pick"><select aria-label="Pattern" value={pattern.kind} onChange={e => set({ kind: e.target.value as PatternKind, colors: undefined, plain: undefined })}>
          {Object.entries(patterns).map(([key, { name }]) => <option key={key} value={key}>{name}</option>)}</select>
          <Icon icon={Dices} title="Another version of this pattern" action={() => set({ seed: Math.floor(Math.random() * 10000) })}/></div>
        <Slider name="Variation" value={pattern.variation ?? .5} set={(variation, live) => set({ variation }, live)} finish={finish}/>
        {colors && (['First color', 'Second color'] as const).map((name, i) => <Color key={name} name={name} value={colors[i]} finish={finish}
          set={(color, live) => set({ colors: colors.map((c, k) => k === i ? color : c) as [string, string] }, live)}/>)}
        {colorsOf(pattern.kind) && <label className="surface-check"><input type="checkbox" checked={!pattern.plain} onChange={e => set({ plain: e.target.checked ? undefined : true })}/>Use the pattern’s colors</label>}
      </>}
      {source === 'photo' && <>
        <button className="surface-photo" onClick={choosePhoto}>{photo && pictures[photo.image] ? <><img src={pictures[photo.image].data} alt=""/>Choose another photo</> : <><ImagePlus size={15}/>Choose a photo of a surface</>}</button>
        {photo ? <>
          <label className="surface-check"><input type="checkbox" checked={photo.seamless !== false} onChange={e => change({ photo: { ...photo, seamless: e.target.checked } })}/>Hide the seams</label>
          <Slider name="Even light" value={photo.even ?? .6} set={(even, live) => change({ photo: { ...photo, even } }, live)} finish={finish}/>
          <Slider name="Shine detail" value={photo.gloss ?? .4} set={(gloss, live) => change({ photo: { ...photo, gloss } }, live)} finish={finish}/>
        </> : <p>Take it straight on, in soft light. Color, bumps and roughness are worked out from it.</p>}
      </>}
      {source === 'maps' && <>
        <button className="secondary wide" onClick={chooseFiles}><Images size={15}/>Add texture files or a ZIP</button>
        {maps ? <div className="surface-maps">{(Object.keys(mapNames) as MapName[]).map(key => {
          const id = maps[key], picture = id ? pictures[id] : undefined
          return <div className="surface-map" key={key}>{picture ? <img src={picture.data} alt=""/> : null}
            <span>{mapNames[key]}<small title={picture?.name}>{picture?.name ?? (id ? 'Missing' : 'None')}</small></span>
            <Icon icon={picture ? Replace : ImagePlus} size={14} title={`${picture ? 'Replace' : 'Add'} ${mapNames[key].toLowerCase()} texture`} action={() => void chooseMap(key)}/>
            {id && <Icon icon={X} size={14} title={`Remove ${mapNames[key].toLowerCase()} texture`} action={() => change({ maps: { ...maps, [key]: undefined } })}/>}</div>
        })}</div> : <p>Files are sorted by name, such as wood_color, wood_normal and wood_roughness. Sets from Poly Haven, ambientCG and Substance work as they are.</p>}
      </>}
      {(pattern || photo || maps || material?.normalMap) && slide('relief')}
      {(pattern || photo || maps) && <>
        {slide('occlusion')}{slide('repeat')}{slide('turn')}
        <div className="prop"><span>Placement</span><select className="surface-select" aria-label="Placement" value={surface.mapping ?? 'uv'} onChange={e => change({ mapping: e.target.value === 'box' ? 'box' : undefined })}>
          <option value="uv">The model’s layout</option><option value="box">Wrapped from six sides</option></select></div>
      </>}
    </Group>
    <Group name="Clear coat" state={state('clearcoat')} open={value('clearcoat') > 0}>{slide('clearcoat')}{slide('clearcoatRoughness')}</Group>
    <Group name="Fabric sheen" state={state('sheen')} open={value('sheen') > 0}>{slide('sheen')}{slide('sheenRoughness')}{tint('sheenColor', 'Sheen color')}</Group>
    <Group name="Glass and liquid" state={state('transmission')} open={value('transmission') > 0}>{slide('transmission')}{slide('ior')}{slide('thickness')}{tint('depthColor', 'Tint in depth')}</Group>
    <Group name="Metal grain and film" state={state('anisotropy') ?? state('iridescence')} open={value('anisotropy') > 0 || value('iridescence') > 0}>
      {slide('anisotropy')}{slide('anisotropyRotation')}{slide('iridescence')}{slide('iridescenceThickness')}</Group>
    <Group name="Glow and opacity" state={state('glow') ?? state('opacity')} open={value('glow') > 0 || value('opacity') < 1}>
      {slide('glow')}{tint('emissive', 'Glow color')}{slide('opacity')}{slide('specularIntensity')}</Group>
  </div>
}
function tidyPattern(pattern: NonNullable<Surface['pattern']>) { return Object.fromEntries(Object.entries(pattern).filter(([, v]) => v !== undefined)) as typeof pattern }
/** Texture files say everything themselves, so the sliders they replace start at full. */
export function texturesOf(maps: NonNullable<Surface['maps']>): Partial<Surface> {
  return { ...maps.color && { color: '#ffffff' }, ...(maps.roughness || maps.packed) && { roughness: 1 }, ...(maps.metalness || maps.packed) && { metalness: 1 } }
}

/** Keeps a material for other projects. */
export async function keep(s: Session, surface: Surface, pictures: Pictures = {}) {
  await library.save({ surface, pictures: Object.fromEntries(Object.entries(pictures).filter(([id]) => usedBy(surface).has(id))), swatch: await s.stage.swatch(surface, pictures, 192) })
}
const usedBy = ({ photo, maps }: Surface) => new Set([photo?.image, ...Object.values(maps ?? {})])

export function MaterialActions({ s, notify }: { s: Session, notify: (text: string) => void }) {
  const surface = s.material!
  return <>
    <Icon icon={BookmarkPlus} size={14} title="Save to My materials" action={() => {
      const { own: _, ...kept } = surface
      keep(s, kept, s.doc.images).then(() => notify(`${surface.name} is in My materials.`), error => notify(error.message))
    }}/>
    <Icon icon={RotateCcw} size={14} title="Reset material" action={() => s.resetMaterial()}/>
  </>
}

const fresh: Surface = { name: 'My material', color: '#c9ccd6', metalness: 0, roughness: .45 }
export function MaterialMaker({ s, close, notify }: { s: Session, close: () => void, notify: (text: string) => void }) {
  const [surface, write] = useState<Surface>(fresh), [pictures, hold] = useState<Pictures>({}), [picture, show] = useState(''), [saved, mark] = useState(false)
  const latest = useRef(surface), busy = useRef(false), extra = useRef(pictures)
  latest.current = surface
  extra.current = pictures
  useEffect(() => {
    mark(false)
    if (busy.current) return
    busy.current = true
    void (async () => {
      // Draws the newest state, however many changes came in while it was at work.
      for (let drawn: Surface | undefined; drawn !== latest.current;) { drawn = latest.current; show(await s.stage.swatch(drawn, extra.current, 384)) }
    })().catch(error => console.error(error)).finally(() => { busy.current = false })
  }, [surface])
  const change: Change = (next, _, more) => { if (more) hold(old => ({ ...old, ...more })); write(old => tidy({ ...old, ...next })) }
  const mine = useSyncExternalStore(library.subscribe, library.snapshot)
  const start = (key: string) => {
    const found = mine.find(m => m.id === key), base = key === '' ? fresh : found?.surface ?? surfaceOf(presets[Number(key)])
    if (found) hold(old => ({ ...old, ...found.pictures }))
    write(old => ({ ...base, name: old.name }))
  }
  const named = { ...surface, name: surface.name.trim() || fresh.name }
  return <div className="material-maker">
    <div className="material-look">
      {picture ? <img className="preview" src={picture} alt="Preview of the material on a ball"/> : <div className="preview"/>}
      <label>Name<input value={surface.name} maxLength={80} aria-label="Material name" onChange={e => { const name = e.target.value; write(old => ({ ...old, name })) }}/></label>
      <label>Start from<select aria-label="Start from" defaultValue="" onChange={e => start(e.target.value)}><option value="">Plain</option>
        {mine.length > 0 && <optgroup label="My materials">{mine.map(m => <option key={m.id} value={m.id}>{m.surface.name}</option>)}</optgroup>}
        {groups.map(group => <optgroup key={group} label={group}>{presets.map((p, i) => p.group === group && <option key={i} value={i}>{p.name}</option>)}</optgroup>)}</select></label>
      <button className="primary wide" disabled={!s.material} onClick={() => { s.useMaterial(named, pictures); close() }}>{s.material ? `Use on ${s.item.name}${s.entry!.slots.length > 1 ? ' · ' + s.material.name : ''}` : 'Select a mesh to use it'}</button>
      <div className="pair">
        <button className="secondary" onClick={() => keep(s, named, pictures).then(() => { mark(true); notify(`${named.name} is in My materials.`) }, error => notify(error.message))}>{saved ? <Check size={14}/> : <BookmarkPlus size={14}/>}{saved ? 'Saved' : 'Save'}</button>
        <button className="secondary" onClick={() => download(named.name.replace(/[^\p{L}\p{N}._ -]/gu, '_') + extension, writeMaterial({ surface: named, pictures }))}><Download size={14}/>As a file</button>
      </div>
    </div>
    <SurfaceControls {...{ surface, pictures, change, notify }} finish={() => {}}/>
  </div>
}

/** The Materials tab: built-in materials by kind, and the person's own. */
export function MaterialLibrary({ s, make, notify }: { s: Session, make: () => void, notify: (text: string) => void }) {
  const [group, choose] = useState('All'), mine = useSyncExternalStore(library.subscribe, library.snapshot)
  const use = (surface: Surface, pictures?: Pictures) => s.material ? s.useMaterial(surface, pictures) : notify('Select a mesh with a material first.')
  const own = group === 'All' || group === 'My materials' ? mine : []
  return <>
    <div className="library-bar"><select aria-label="Material kind" value={group} onChange={e => choose(e.target.value)}>{['All', 'My materials', ...groups].map(name => <option key={name}>{name}</option>)}</select>
      <button className="secondary" onClick={make}>New material</button></div>
    <div className="tiles materials">
      {own.map(({ id, surface, pictures, swatch }) => <div className="tile-box" key={id}>
        <button className="tile" title={`Use ${surface.name}. Drag it onto any object.`} draggable onDragStart={e => e.dataTransfer.setData('text/material', id)} onClick={() => use(surface, pictures)}>
          <img className="swatch" src={swatch} alt="" draggable={false}/><span>{surface.name}</span></button>
        <div className="tile-tools"><Icon icon={Download} size={12} title={`Save ${surface.name} as a file`} action={() => download(surface.name.replace(/[^\p{L}\p{N}._ -]/gu, '_') + extension, writeMaterial({ surface, pictures }))}/>
          <Icon icon={X} size={12} title={`Remove ${surface.name} from My materials`} action={() => { void library.remove(id); notify(`${surface.name} was removed. Models that use it keep it.`) }}/></div></div>)}
      {group === 'My materials' && !mine.length && <p className="muted-note">Nothing here yet. Choose New material, or use the bookmark in the Material panel to keep one you like.</p>}
      {presets.map((preset, i) => (group === 'All' || group === preset.group) && <button className="tile" key={preset.name} title={`Use ${preset.name}. Drag it onto any object.`}
        draggable onDragStart={e => e.dataTransfer.setData('text/material', String(i))} onClick={() => use(surfaceOf(preset))}><Swatch index={i}/><span>{preset.name}</span></button>)}
    </div>
  </>
}
/** What a dragged tile stands for. */
export function dragged(key: string): [Surface, Pictures?] | undefined {
  const mine = library.items.find(m => m.id === key), preset = /^\d+$/.test(key) ? presets[Number(key)] : undefined
  return mine ? [mine.surface, mine.pictures] : preset && [surfaceOf(preset)]
}
