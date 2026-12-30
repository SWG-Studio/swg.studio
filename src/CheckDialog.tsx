import { useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, Download, Info, Minimize2 } from 'lucide-react'
import { budgetOf, checkModel, targets, type Check, type Target } from './check'
import { apps, exportScene, formats } from './exports'
import { download, type Session } from './session'
import './generate.css'

type Props = { s: Session, notify: (text: string) => void }
const count = (n: number) => n.toLocaleString('en-US')

/** Measures a model against what a game, web page or printer can take, and brings it down if needed. */
export function CheckDialog({ s, notify }: Props) {
  const models = s.doc.assets.filter(a => a.kind !== 'Light' && a.kind !== 'Avatar' && !s.doc.items[a.id].deleted)
  const [id, choose] = useState(() => models.find(a => a.id === s.entry?.root)?.id ?? models[0]?.id ?? ''), [target, aim] = useState<Target>('web')
  const [check, tell] = useState<Check>(), [error, fail] = useState(''), [goal, set] = useState<number>(), [busy, wait] = useState(false)
  useEffect(() => {
    let live = true
    tell(undefined); fail('')
    if (id) checkModel(s, id, target).then(c => { if (live) { tell(c); set(undefined) } }, e => { if (live) fail(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [s, id, target])
  if (!models.length) return <p>Add or open a model first.</p>
  const budget = check && budgetOf(check), aimed = goal ?? (check && budget ? Math.min(budget.triangles, Math.round(check.triangles / 2)) : 0)
  return <div className="avatar-tool model-check">
    {models.length > 1 && <label>Model<select value={id} onChange={e => choose(e.target.value)}>{models.map(a => <option key={a.id} value={a.id}>{s.doc.items[a.id].name}</option>)}</select></label>}
    <label>Made for<select value={target} onChange={e => aim(e.target.value as Target)}>{Object.entries(targets).map(([key, { name }]) => <option key={key} value={key}>{name}</option>)}</select></label>
    {error && <p role="alert">{error}</p>}
    {!check && !error && <p>Checking…</p>}
    {check && budget && <>
      <dl>{([['Triangles', check.triangles, budget.triangles], ['Materials', check.materials, budget.materials], ['Largest texture', check.texture, budget.texture], ...check.bones ? [['Bones', check.bones, budget.bones]] : []] as [string, number, number][]).map(([name, value, most]) =>
        <div key={name} className={value > most ? 'over' : ''}><dt>{name}</dt><dd>{name === 'Largest texture' && !value ? 'None' : count(value)}{target !== 'print' && <small> of {count(most)}</small>}</dd></div>)}
        <div><dt>Size</dt><dd>{check.size.join(' × ')} m</dd></div></dl>
      {check.issues.length ? <ul>{check.issues.slice(0, 40).map((issue, i) => <li key={i} className={issue.level}>{issue.level === 'problem' ? <CircleAlert size={14}/> : <Info size={14}/>}<span>{issue.part && <b>{issue.part}: </b>}{issue.text}</span></li>)}</ul>
        : <p className="good"><CircleCheck size={15}/>No problems found.</p>}
      {check.simplify && check.triangles > 500 && <div className="simplify">
        <label>Simplify to<input type="range" min={200} max={check.triangles - 1} step={1} value={aimed} aria-label="Triangles after simplifying" onChange={e => set(Number(e.target.value))}/><output>{count(aimed)} triangles</output></label>
        <button className="secondary wide" disabled={busy} onClick={() => {
          wait(true); fail('')
          import('./simplify').then(m => m.simplify(s, id, aimed)).then(done => { choose(done.id); notify(`${count(done.before)} triangles became ${count(done.after)}. Undo takes it back.`) }, e => fail(e instanceof Error ? e.message : String(e))).finally(() => wait(false))
        }}><Minimize2 size={14}/>{busy ? 'Simplifying…' : 'Simplify'}</button>
      </div>}
    </>}
  </div>
}

export function ExportDialog({ s, close, notify }: Props & { close: () => void }) {
  const [busy, wait] = useState(''), [error, fail] = useState(''), [height, set] = useState('')
  return <div className="avatar-tool export-for">
    {apps.map(({ name, format, about }) => <div key={name} className="export-app"><button disabled={!!busy} onClick={() => {
      wait(name); fail('')
      const tall = Number(height)
      exportScene(s, format, tall > 0 ? tall : undefined).then(({ name: file, file: data }) => { download(file, data); close(); notify(`Saved ${file}`) }, e => fail(e instanceof Error ? e.message : String(e))).finally(() => wait(''))
    }}><strong>{name}</strong><em>{busy === name ? 'Saving…' : formats[format]}</em><Download size={14}/><span>{about}</span></button>
      {format === 'stl' && <label>Printed height<input type="number" min={1} max={2000} placeholder="1 m = 1000" value={height} onChange={e => set(e.target.value)}/>mm</label>}</div>)}
    {error && <p role="alert">{error}</p>}
  </div>
}
