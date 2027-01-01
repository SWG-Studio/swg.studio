import { useEffect, useState, useSyncExternalStore } from 'react'
import { Bone, Shuffle, Sparkles } from 'lucide-react'
import { installed, removeModel, riggable, rigger, type RigMode } from './autorig/autorig'
import type { Session } from './session'
import './autorig.css'

const choices: { mode: RigMode, title: string, about: string }[] = [
  { mode: 'new', title: 'Make a new skeleton', about: 'Finds the limbs, fingers and tail, then attaches the skin.' },
  { mode: 'keep', title: 'Keep the bones, redo the skin', about: 'Fixes a model that tears or stretches when it moves.' },
]

export function AutoRig({ s, close, notify, animate }: { s: Session, close: () => void, notify: (text: string) => void, animate: () => void }) {
  const models = s.doc.assets.filter(a => riggable(s, a.id))
  const [chosen, choose] = useState(() => riggable(s)?.id ?? models[0]?.id ?? '')
  const [ready, check] = useState<boolean>(), [mirror, setMirror] = useState(true), [attempt, retry] = useState(1)
  const { progress, result, error, ...last } = useSyncExternalStore(rigger.subscribe, rigger.snapshot)
  const id = models.some(a => a.id === chosen) ? chosen : models[0]?.id ?? ''
  const boned = !!s.stage.models.get(id)?.entries.some(e => e.type === 'bone')
  const [mode, pick] = useState<RigMode>(), active = (boned && mode) || (boned ? 'keep' : 'new')
  useEffect(() => {
    // An older result was already announced.
    rigger.clear()
    installed().then(check, () => check(false))
    // A finished result has been read once the window closes. A run in progress carries on.
    return () => rigger.clear()
  }, [])

  function start(seed: number, wanted = active, target = id) {
    retry(seed)
    rigger.run(s, target, wanted, { mirror, seed }).then(() => { choose(s.selected); check(true); s.rigMode(true) }, () => {})
  }

  if (!models.length) return <div className="avatar-tool auto-rig">
    <p>Open a GLB model first, then come back here to give it bones. Characters made in the editor are already rigged.</p>
    <button className="primary wide" onClick={close}>Got it</button>
  </div>
  if (progress) return <div className="avatar-tool auto-rig">
    <strong aria-live="polite">{progress.step}</strong>{last.name && <p className="fine">{last.name}</p>}
    <progress aria-label="Rigging progress" max={1} value={progress.done}/>
    <p className="fine">{progress.detail ?? 'Your model stays on this computer.'}</p>
    {progress.slow && <p className="warning">This browser can’t use a graphics card here, so rigging can take 10 minutes or more. Chrome, Edge or the desktop app with a graphics card is much faster.</p>}
    <button className="secondary wide" onClick={() => rigger.cancel()}>Cancel</button>
    <p className="fine">You can close this window and keep working. A note appears when the rig is ready.</p>
  </div>
  if (result) return <div className="avatar-tool auto-rig">
    <p role="status"><strong>{last.name} is rigged with {result.bones} bones.</strong>{' '}
      {result.person ? result.fingers ? 'The body and fingers are named, so body and hand motions work.' : 'The body is named, so body motions work.' : 'Select a bone in the view and rotate it to pose the model.'}</p>
    {result.person && <button className="primary wide" onClick={() => { close(); animate() }}><Sparkles size={15}/>Pack NPC</button>}
    <button className={(result.person ? 'secondary' : 'primary') + ' wide'} onClick={() => { close(); notify('Click a bone to pose it.') }}><Bone size={15}/>Pose the bones</button>
    {last.mode === 'new' && <button className="secondary wide" onClick={() => {
      s.undo()
      const back = riggable(s)?.id ?? id
      choose(back)
      start(attempt + 1, 'new', back)
    }}><Shuffle size={15}/>Try a different skeleton</button>}
    <p className="fine">Undo returns the model as it was.</p>
  </div>
  return <div className="avatar-tool auto-rig">
    <p>Give a model bones so it can be posed and animated. It works for people, animals and objects.</p>
    {models.length > 1 && <label>Model<select aria-label="Model to rig" value={id} onChange={e => { choose(e.target.value); pick(undefined) }}>
      {models.map(a => <option key={a.id} value={a.id}>{s.doc.items[a.id].name}</option>)}</select></label>}
    {boned && <div className="rig-choices" role="radiogroup" aria-label="What to make">{choices.toReversed().map(({ mode, title, about }) =>
      <button key={mode} role="radio" aria-checked={active === mode} onClick={() => pick(mode)}><strong>{title}</strong><span>{about}</span></button>)}</div>}
    {active === 'new' && <label className="check"><input type="checkbox" checked={mirror} onChange={e => setMirror(e.target.checked)}/>Match the left and right side</label>}
    {error && <p role="alert">{error}</p>}
    <button className="primary wide" disabled={ready === undefined} onClick={() => start(attempt)}><Bone size={15}/>
      {ready === false ? 'Download and rig' : active === 'keep' ? 'Redo the skin' : 'Rig this model'}</button>
    <p className="fine">{ready === false ? 'The first time downloads the rigging model, about 1.1 GB, and keeps 650 MB on this computer. ' : ''}Your model stays on this computer. Uses SkinTokens by VAST AI Research.</p>
    {ready && <button className="quiet" onClick={() => { rigger.close(); void removeModel().then(() => { check(false); notify('The rigging model was removed. It downloads again the next time you rig.') }) }}>Remove the downloaded rigging model (650 MB)</button>}
  </div>
}
