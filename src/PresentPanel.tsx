import { useEffect, useRef } from 'react'
import { Clapperboard, DiamondPlus, Film, Layers2, Scissors, Trash2 } from 'lucide-react'
import { Icon, Section, Slider } from './controls'
import { drawLabels, explodeKeys, labelled, lightings, makeShot, pieces, shotNames, type ShotName } from './present'
import type { Cut, Explode } from './project'
import type { Session } from './session'

/** Names beside the pieces of a labelled model, drawn after every frame. */
export function Labels({ s }: { s: Session }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const { stage } = s, canvas = ref.current!
    const draw = () => {
      const shown = labelled(stage.project) && !stage.portrait
      canvas.hidden = !shown
      if (!shown) return
      const { clientWidth: w, clientHeight: h } = stage.canvas, ratio = window.devicePixelRatio
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio) }
      const ctx = canvas.getContext('2d')!
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      drawLabels(ctx, stage.project, stage.models, stage.camera, canvas.width, canvas.height)
    }
    stage.drawn.add(draw)
    stage.request()
    return () => { stage.drawn.delete(draw) }
  }, [s])
  return <canvas ref={ref} className="part-labels" aria-hidden="true" hidden/>
}

function Pick({ name, value, options, set }: { name: string, value: string, options: [string, string][], set: (v: string) => void }) {
  return <div className="prop build-row"><span>{name}</span><select aria-label={name} value={value} onChange={e => set(e.target.value)}>
    {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div>
}

function ExplodedView({ s }: { s: Session }) {
  const id = s.entry?.root, model = id && s.stage.models.get(id)
  if (!id || !model || pieces(model, s.doc.items).length < 2) return null
  const { explode = { amount: 0, axis: 'out' } as Explode } = s.doc.items[id]
  const set = (change: Partial<Explode>, live = false) => {
    const next = { ...explode, ...change }
    s.patch({ explode: next.amount || next.labels || next.axis !== 'out' ? next : undefined }, live, id)
  }
  return <Section name="Exploded view" icon={Layers2}>
    <Slider name="Distance" value={explode.amount} max={2} set={(amount, live) => set({ amount }, live)} finish={s.finish}/>
    <Pick name="Direction" value={explode.axis} set={axis => set({ axis: axis as Explode['axis'] })}
      options={[['out', 'Away from the middle'], ['y', 'Stacked upward'], ['x', 'In a row, sideways'], ['z', 'In a row, front to back']]}/>
    <label className="mirror"><input type="checkbox" checked={!!explode.labels} onChange={e => set({ labels: e.target.checked || undefined })}/>Show part names</label>
    <button className="secondary wide" onClick={() => {
      s.change({ ...s.doc, items: explodeKeys({ ...s.doc, items: { ...s.doc.items, [id]: { ...s.doc.items[id], explode: explode.labels ? { ...explode, amount: 0 } : undefined } } }, model, { ...explode, amount: explode.amount || 1 }) })
      s.seek(0)
      s.play()
    }}><Film size={15}/>Animate apart and back</button>
  </Section>
}

function Cutaway({ s }: { s: Session }) {
  const { cut } = s.doc.environment
  const set = (change: Partial<Cut>, live = false) => s.environment({ cut: { axis: 'x', at: 0, ...cut, ...change } }, live)
  return <Section name="Cutaway" icon={Scissors}>
    <Pick name="Cut across" value={cut?.axis ?? ''} options={[['', 'Off'], ['x', 'Side to side'], ['y', 'Top to bottom'], ['z', 'Front to back']]}
      set={axis => axis ? set({ axis: axis as Cut['axis'] }) : s.environment({ cut: undefined })}/>
    {cut && <><Slider name="Position" value={cut.at} min={-1} max={1} set={(at, live) => set({ at }, live)} finish={s.finish}/>
      <label className="mirror"><input type="checkbox" checked={!!cut.flip} onChange={e => set({ flip: e.target.checked || undefined })}/>Keep the other side</label></>}
  </Section>
}

function CameraMotion({ s }: { s: Session }) {
  const { camera } = s.doc.environment, frame = Math.round(s.frame), here = camera?.some(shot => shot.frame === frame)
  return <Section name="Camera motion" icon={Clapperboard} actions={camera && <Icon icon={Trash2} size={14} title="Remove camera motion" action={() => s.environment({ camera: undefined })}/>}>
    <Pick name="Move" value={camera ? 'keys' : ''} options={[camera ? ['keys', `${camera.length} camera key${camera.length === 1 ? '' : 's'}`] : ['', 'Still'], ...Object.entries(shotNames)]}
      set={name => {
        if (!Object.hasOwn(shotNames, name)) return
        s.environment({ camera: makeShot(name as ShotName, s.stage.view, s.doc.duration) })
        s.seek(0)
        s.play()
      }}/>
    <button className="secondary wide" onClick={() => s.cameraKey()}><DiamondPlus size={15}/>{here ? 'Remove camera key' : 'Key this view'} at {frame}</button>
    <p className="muted-note present-note">Moves start from your current view. Playback and movies follow them.</p>
  </Section>
}

export function LightSetup({ s, run }: { s: Session, run: (action: () => Promise<void>) => void }) {
  return <div className="light-setups" role="group" aria-label="Light setups">{Object.entries(lightings).map(([key, { name, about }]) =>
    <button key={key} title={about} onClick={() => run(() => s.light(key))}>{name}</button>)}</div>
}

export function PresentPanel({ s }: { s: Session }) {
  return <><ExplodedView s={s}/><Cutaway s={s}/><CameraMotion s={s}/></>
}
