import { useEffect, useRef, useState } from 'react'
import { Columns2, Contrast, Crosshair, Image, Layers, PanelLeftDashed, Scale, X } from 'lucide-react'
import { Icon } from './controls'
import { compare, fit, matchView, type Comparison } from './reference'
import type { Session } from './session'
import './reference.css'

type Mode = 'side' | 'over' | 'wipe' | 'difference'
const modes = [['side', Columns2, 'Beside the model'], ['over', Layers, 'See-through on top'], ['wipe', PanelLeftDashed, 'Slide across'], ['difference', Contrast, 'Difference']] as const

/** The reference picture in the viewport. It covers exactly the area that comparisons look at. */
export function ReferenceView({ s, run, notify, check }: { s: Session, run: (action: () => Promise<void>) => void, notify: (text: string) => void, check: () => void }) {
  const { reference } = s.doc, { stage } = s
  const [mode, show] = useState<Mode>('side'), [amount, set] = useState(.5), [, resize] = useState(0)
  useEffect(() => {
    const observer = new ResizeObserver(() => resize(n => n + 1))
    observer.observe(stage.canvas)
    return () => observer.disconnect()
  }, [stage])
  if (!reference || stage.portrait) return null
  const area = fit(stage.canvas.clientWidth, stage.canvas.clientHeight, reference)
  const place = mode === 'side' ? undefined : { left: area.x, top: area.y, width: area.width, height: area.height }
  return <>
    <img className={'reference ' + mode} src={reference.image} alt={'Reference: ' + reference.name} draggable={false}
      style={{ ...place, ...mode === 'over' && { opacity: amount }, ...mode === 'wipe' && { clipPath: `inset(0 ${(1 - amount) * 100}% 0 0)` } }}/>
    {mode === 'wipe' && <i className="reference-edge" style={{ left: area.x + area.width * amount, top: area.y, height: area.height }}/>}
    <div className="glass reference-bar" role="group" aria-label="Reference picture">
      {modes.map(([key, icon, title]) => <Icon key={key} icon={icon} title={title} active={mode === key} action={() => show(key)}/>)}
      {(mode === 'over' || mode === 'wipe') && <input type="range" min={0} max={1} step={.01} value={amount} aria-label={mode === 'over' ? 'Reference opacity' : 'Slide position'} style={{ backgroundSize: amount * 100 + '% 100%' }} onChange={e => set(Number(e.target.value))}/>}
      <i/>
      <button title="Turn the camera until the model lines up with the reference" onClick={() => run(async () => {
        const { before, after } = await matchView(s)
        notify(after > before ? `The view fits ${after}% now. It was ${before}%.` : 'This view already fits best.')
      })}><Crosshair size={14}/><span>Match view</span></button>
      <button title="Score how close the scene is to the reference" onClick={check}><Scale size={14}/><span>Compare</span></button>
      <Icon icon={X} title="Remove reference" size={14} action={() => s.change({ ...s.doc, reference: undefined })}/>
    </div>
  </>
}

export function CompareDialog({ s }: { s: Session }) {
  const [found, tell] = useState<{ result: Comparison, image: string }>(), [error, fail] = useState('')
  useEffect(() => { compare(s).then(({ result, sheet }) => tell({ result, image: sheet.toDataURL() }), e => fail(e instanceof Error ? e.message : String(e))) }, [s])
  if (error) return <p role="alert">{error}</p>
  if (!found) return <p>Comparing…</p>
  const { score, silhouette, structure, color, hints, weakest } = found.result
  return <div className="compare">
    <img src={found.image} alt="Reference, render and difference side by side"/>
    <div className="compare-scores"><strong>{score}<small>Match</small></strong>
      {[['Silhouette', silhouette], ['Structure', structure], ['Color', color]].map(([name, value]) => value !== undefined && <span key={name}>{value}<small>{name}</small></span>)}</div>
    {hints.length > 0 && <ul>{hints.map(text => <li key={text}>{text}</li>)}</ul>}
    {weakest.length > 0 && <p>Differs most: {weakest.join(', ')}.</p>}
    {silhouette === undefined && <p className="fine">The subject could not be told apart from this picture’s background, so the outline is not scored.</p>}
  </div>
}

/** Nothing to compare yet. */
export function ReferencePicker({ choose }: { choose: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => button.current?.focus(), [])
  return <div className="avatar-tool"><p>Choose a photo or drawing to work from. You can lay it over the view, line up the camera with it and score how close your scene is.</p>
    <button ref={button} className="primary wide" onClick={choose}><Image size={15}/>Choose a picture</button></div>
}
