import { useState, type ReactNode } from 'react'
import { Blocks, CircleAlert, CircleCheck, Combine, Copy, Plus, Shapes, Trash2, X } from 'lucide-react'
import { Field, Icon, Menu, Option, Section } from './controls'
import { shapeFields, shapeKinds, shapeNames, startShape, type Axis, type Build, type Field as Setting, type Part, type ShapeKind, type SolidShape, type Step } from './build/recipe'
import { reportOf } from './build/build'
import type { Vec } from './project'
import type { Session } from './session'
import './build.css'

type Run = (action: () => Promise<void>) => void
const short = (n: number) => String(Math.round(n * 1000) / 1000)
const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`

function Row({ name, children }: { name: string, children: ReactNode }) {
  return <div className="prop build-row"><span>{name}</span>{children}</div>
}
function Numbers({ name, value, set, digits = 2, min }: { name: string, value: Vec, set: (v: Vec) => void, digits?: number, min?: number }) {
  return <div className="axis-row"><span>{name}</span>{['X', 'Y', 'Z'].map((axis, i) => <label key={axis}><b>{axis}</b>
    <Field name={`${name} ${axis}`} digits={digits} min={min} value={value[i]} set={n => set(value.map((v, k) => k === i ? n : v) as Vec)}/></label>)}</div>
}
function Choice<V extends string>({ name, value, options, set }: { name: string, value: V, options: readonly (readonly [V, string])[], set: (v: V) => void }) {
  return <Row name={name}><select aria-label={name} value={value} onChange={e => set(e.target.value as V)}>{options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Row>
}
const axes = [['x', 'X'], ['y', 'Y (up)'], ['z', 'Z']] as const
const kinds = shapeKinds.map(kind => [kind, shapeNames[kind]] as const)

/** A list of points, one per line, applied when the box loses focus. */
function Points({ name, value, set, size, least }: { name: string, value: number[][], set: (v: number[][]) => void, size: number, least: number }) {
  const shown = value.map(p => p.map(short).join(', ')).join('\n')
  const [draft, write] = useState<string>(), [wrong, warn] = useState(false)
  return <label className="build-points"><span>{name}</span>
    <textarea aria-label={name} rows={Math.min(8, value.length + 1)} spellCheck={false} aria-invalid={wrong} value={draft ?? shown} onChange={e => { write(e.target.value); warn(false) }}
      onBlur={() => {
        if (draft === undefined || draft === shown) return write(undefined)
        const points = draft.split('\n').filter(line => line.trim()).map(line => line.trim().split(/[\s,]+/).map(Number))
        if (points.length < least || points.some(p => p.length !== size || !p.every(Number.isFinite))) return warn(true)
        write(undefined)
        set(points)
      }}/>
    <small className={wrong ? 'warning' : ''}>{wrong ? `Write at least ${least} lines with ${size} numbers each.` : `One point per line, ${size === 2 ? 'across and up' : 'X, Y and Z'} in meters`}</small>
  </label>
}

function ShapeEditor({ shape, set, label = '' }: { shape: SolidShape, set: (shape: SolidShape) => void, label?: string }) {
  const change = (next: Partial<SolidShape>) => set({ ...shape, ...next })
  const { kind } = shape, fields: Setting[] = shapeFields[kind]
  return <>
    <Choice name={label + 'Shape'} value={kind} options={kinds} set={next => set(startShape(next as ShapeKind))}/>
    {shape.size && <Numbers name={label + 'Size'} value={shape.size} min={.001} digits={3} set={size => change({ size })}/>}
    {fields.filter(f => !(f.key === 'radius' && shape.size)).map(f => {
      const value = shape[f.key as 'radius']
      return <Row key={f.key} name={f.name}><Field name={label + f.name} min={f.min} max={f.max} digits={f.whole ? 0 : f.key === 'twist' ? 1 : 3}
        value={value ?? (f.key === 'top' ? shape.radius! : f.start)} set={n => change({ [f.key]: f.whole ? Math.round(n) : n })}/></Row>
    })}
    {!!shape.wall && <Choice name={label + 'Opening'} value={shape.open ?? 'none'} set={open => change({ open })}
      options={[['none', 'Closed'], ['top', 'Open at the top'], ['bottom', 'Open at the bottom'], ['both', 'Open at both ends']]}/>}
    {shape.profile && <Points name={label + 'Profile'} size={2} least={2} value={shape.profile} set={v => change({ profile: v as [number, number][] })}/>}
    {shape.outline && <Points name={label + 'Outline'} size={2} least={3} value={shape.outline} set={v => change({ outline: v as [number, number][] })}/>}
    {shape.path && <Points name={label + 'Path'} size={3} least={2} value={shape.path} set={v => change({ path: v as Vec[], radii: undefined })}/>}
    {shape.points && <Points name={label + 'Points'} size={3} least={4} value={shape.points} set={v => change({ points: v as Vec[] })}/>}
    {(shape.profile || shape.outline || shape.path) && <label className="mirror"><input type="checkbox" checked={!!shape.smooth} onChange={e => change({ smooth: e.target.checked || undefined })}/>Curve through the points</label>}
  </>
}

type Do = Step['do']
const steps: Record<Do, string> = { cut: 'Cut a hole', add: 'Join a shape', intersect: 'Keep the overlap', repeat: 'Repeat in a row', radial: 'Repeat in a circle', mirror: 'Mirror', bend: 'Bend', twist: 'Twist', taper: 'Taper' }
function newStep(kind: Do, size: number): Step {
  const n = (v: number) => Math.max(.002, Math.round(size * v * 1000) / 1000)
  switch (kind) {
    case 'cut': return { do: kind, shape: { kind: 'cylinder', radius: n(.15), height: n(3) } }
    case 'add': return { do: kind, at: [0, n(.5), 0], shape: { kind: 'cylinder', radius: n(.2), height: n(.4) } }
    case 'intersect': return { do: kind, shape: { kind: 'sphere', radius: n(.6) } }
    case 'repeat': return { do: kind, count: 3, step: [n(1.2), 0, 0] }
    case 'radial': return { do: kind, count: 6 }
    case 'mirror': return { do: kind, axis: 'x' }
    case 'bend': return { do: kind, degrees: 45 }
    case 'twist': return { do: kind, degrees: 90 }
    case 'taper': return { do: kind, scale: .6 }
  }
}

function StepEditor({ step, set, index }: { step: Step, set: (step: Step) => void, index: number }) {
  const label = `Step ${index + 1} `
  switch (step.do) {
    case 'cut': case 'add': case 'intersect': return <>
      <ShapeEditor label={label} shape={step.shape} set={shape => set({ ...step, shape })}/>
      {step.places ? <Points name={label + 'Places'} size={3} least={1} value={step.places} set={v => set({ ...step, places: v as Vec[] })}/>
        : <Numbers name="Position" value={step.at ?? [0, 0, 0]} digits={3} set={at => set({ ...step, at })}/>}
      <Numbers name="Rotation" value={step.turn ?? [0, 0, 0]} digits={1} set={turn => set({ ...step, turn })}/>
      <Row name="Around Y"><Field name={label + 'copies'} digits={0} min={1} max={256} value={step.around?.count ?? 1}
        set={n => set({ ...step, around: n < 2 ? undefined : { ...step.around, count: Math.round(n) } })}/></Row>
    </>
    case 'repeat': return <><Row name="Copies"><Field name={label + 'copies'} digits={0} min={2} max={256} value={step.count} set={n => set({ ...step, count: Math.round(n) })}/></Row>
      <Numbers name="Spacing" value={step.step} digits={3} set={by => set({ ...step, step: by })}/></>
    case 'radial': return <><Row name="Copies"><Field name={label + 'copies'} digits={0} min={2} max={256} value={step.count} set={n => set({ ...step, count: Math.round(n) })}/></Row>
      <Choice name="Around" value={step.axis ?? 'y'} options={axes} set={axis => set({ ...step, axis })}/></>
    case 'mirror': return <Choice name="Across" value={step.axis} options={axes} set={axis => set({ ...step, axis })}/>
    default: return <>
      {step.do === 'taper' ? <Row name="End size"><Field name={label + 'end size'} min={.01} max={10} value={step.scale} set={scale => set({ ...step, scale })}/></Row>
        : <Row name="Degrees"><Field name={label + 'degrees'} digits={1} min={step.do === 'bend' ? -350 : -3600} max={step.do === 'bend' ? 350 : 3600} value={step.degrees} set={degrees => set({ ...step, degrees })}/></Row>}
      <Choice name="Along" value={step.along ?? 'y'} options={axes} set={(along: Axis) => set({ ...step, along })}/></>
  }
}

/** The parts of a built model, or the shape of the selected one. */
export function BuildPanel({ s, run }: { s: Session, run: Run }) {
  const entry = s.entry!, asset = s.doc.assets.find(a => a.id === entry.root), build = asset?.build
  if (!build) return null
  const model = s.stage.models.get(entry.root)!, reports = reportOf(model.root) ?? []
  const part = entry.parent ? build.parts.find(p => p.name === entry.initial.name) : undefined
  const save = (parts: Part[]) => run(async () => { await s.editBuild(asset.id, { ...build, parts } satisfies Build) })
  const pick = (name: string) => s.select(model.entries.find(e => e.parent && e.initial.name === name)!.id)
  if (!part) {
    const named = (base: string) => { let name = base; for (let i = 2; build.parts.some(p => p.name === name); i++) name = `${base} ${i}`; return name }
    const add = (kind: ShapeKind) => run(async () => {
      const name = named(shapeNames[kind]), high = Math.max(0, ...reports.map(r => r.high[1]))
      await s.editBuild(asset.id, { ...build, parts: [...build.parts, { name, at: [0, Math.round((high + .5) * 100) / 100, 0], shape: startShape(kind) }] })
      const id = [...s.stage.models.get(s.entry!.root)!.entries].find(e => e.initial.name === name)?.id
      if (id) s.select(id)
    })
    return <Section name="Parts" icon={Blocks} actions={<span className="small-count">{build.parts.length}</span>}>
      <div className="build-list">{build.parts.map(({ name }) => {
        const report = reports.find(r => r.name === name)
        return <button key={name} onClick={() => pick(name)} title={report?.warnings?.join('\n')}>
          {report?.warnings ? <CircleAlert size={14} className="warning"/> : <CircleCheck size={14}/>}<span>{s.doc.items[model.entries.find(e => e.parent && e.initial.name === name)!.id].name}</span><small>{count(report?.triangles ?? 0, 'triangle')}</small></button>
      })}</div>
      <Menu title="Add part" className="build-add" label={<><Plus size={14}/>Add part</>}>
        {kinds.map(([kind, name]) => <Option key={kind} icon={Shapes} action={() => add(kind)}>{name}</Option>)}
      </Menu>
    </Section>
  }
  const report = reports.find(r => r.name === part.name), list = part.steps ?? []
  const change = (next: Partial<Part>) => save(build.parts.map(p => p === part ? { ...p, ...next } : p))
  const setSteps = (steps: Step[]) => change({ steps: steps.length ? steps : undefined })
  const children = build.parts.filter(p => p.parent === part.name)
  return <>
    <Section name="Shape" icon={Shapes} actions={<>
      <Icon icon={Copy} title="Duplicate part" size={14} action={() => {
        let name = part.name + ' copy'
        while (build.parts.some(p => p.name === name)) name += ' copy'
        const [x, y, z] = part.at ?? [0, 0, 0]
        save([...build.parts, { ...part, name, at: [x + (report?.size[0] ?? .5) * 1.2, y, z] }])
      }}/>
      <Icon icon={Trash2} title="Remove part" size={14} disabled={build.parts.length === 1 || children.length > 0} action={() => save(build.parts.filter(p => p !== part))}/>
    </>}>
      <div key={part.name + JSON.stringify(part.shape)} className="build-shape"><ShapeEditor shape={part.shape} set={shape => change({ shape })}/></div>
      {report && <div className="build-report">
        <p><CircleCheck size={13}/>Solid · {count(report.pieces, 'piece')}{report.holes > 0 && ' · ' + count(report.holes, 'hole')} · {count(report.triangles, 'triangle')}</p>
        <p>{report.size.map(short).join(' × ')} m</p>
        {report.warnings?.map(text => <p className="warning" key={text}><CircleAlert size={13}/>{text}</p>)}
      </div>}
    </Section>
    <Section name="Steps" icon={Combine} actions={<span className="small-count">{list.length}</span>}>
      {list.map((step, i) => <div className="build-step" key={i + step.do + list.length}>
        <div className="build-step-head"><b>{i + 1}</b>{steps[step.do]}<Icon icon={X} title={`Remove step ${i + 1}`} size={13} action={() => setSteps(list.filter((_, k) => k !== i))}/></div>
        <StepEditor step={step} index={i} set={next => setSteps(list.map((old, k) => k === i ? next : old))}/>
      </div>)}
      <Menu title="Add step" className="build-add" label={<><Plus size={14}/>Add step</>}>
        {(Object.keys(steps) as Do[]).map(kind => <Option key={kind} action={() => setSteps([...list, newStep(kind, Math.max(...report?.size ?? [1]))])}>{steps[kind]}</Option>)}
      </Menu>
    </Section>
  </>
}
