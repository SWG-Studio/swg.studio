import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Bot, Check, CircleAlert, Copy, Eye, Link, LogOut, PlugZap, Users } from 'lucide-react'
import { colorOf, type Live, type Person } from './live/live'
import type { Session } from './session'
import './share.css'

const initials = (name: string) => name.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase() || '?'
const words = (tool: string) => tool.replaceAll('_', ' ')

function Face({ person }: { person: Person }) {
  return <i className={'face' + (person.away ? ' away' : '')} style={{ background: colorOf(person) }}>{person.kind === 'agent' ? <Bot size={14}/> : initials(person.name)}</i>
}

/** Everyone else in the session, in the header. Choosing one follows their view. */
export function Faces({ live }: { live: Live }) {
  const { others, following } = live
  if (!others.length) return null
  return <div className="faces" role="group" aria-label="People here">
    {others.slice(0, 4).map(person => {
      const title = following === person.id ? `Stop following ${person.name}` : `See what ${person.name} sees`
      return <button key={person.id} title={title} aria-label={title} aria-pressed={following === person.id} onClick={() => live.follow(person.id)}><Face person={person}/></button>
    })}
    {others.length > 4 && <span>+{others.length - 4}</span>}
  </div>
}

/** Name tags in the viewport. They move with the scene, so they are placed after every frame. */
export function Tags({ s, live }: { s: Session, live: Live }) {
  const tags = useRef(new Map<string, HTMLDivElement>())
  const { others, following, loading, state } = live
  useEffect(() => {
    const { stage } = s
    const follow = () => {
      for (const [id, tag] of tags.current) {
        const person = live.people.find(p => p.id === id)
        let point = person?.pointer
        if (person && !point && person.selected) {
          const box = stage.bounds(person.selected)
          if (box) point = [(box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2]
        }
        const at = point && !stage.portrait && stage.locus(point)
        tag.hidden = !at
        if (at) tag.style.transform = `translate(${at[0]}px,${at[1]}px)`
      }
    }
    stage.drawn.add(follow)
    return () => { stage.drawn.delete(follow) }
  }, [s, live])
  const leader = others.find(p => p.id === following)
  return <>
    <div className="tags" aria-hidden="true">{others.map(person => <div key={person.id} hidden className={person.pointer ? 'pointing' : ''}
      ref={tag => { if (tag) tags.current.set(person.id, tag); else tags.current.delete(person.id) }} style={{ color: colorOf(person) }}>
      <svg width="15" height="17" viewBox="0 0 15 17"><path d="M1 1 14 8.5 7.6 10 4.6 16Z" fill="currentColor" stroke="#17181d"/></svg>
      <span>{person.name}</span></div>)}</div>
    {leader && <button className="follow" style={{ borderColor: colorOf(leader) }} onClick={() => live.follow(leader.id)}><Eye size={14}/>Following {leader.name} · Stop</button>}
    {live.active && (state === 'retrying' || loading) && <p className="live-note" role="status">
      {state === 'retrying' ? 'Connection lost. Your changes will be sent when it is back.'
        : `Getting ${loading!.count === 1 ? 'a model' : loading!.count + ' models'}… ${loading!.done ? Math.round(loading!.done * 100) + '%' : ''}`}</p>}
  </>
}

function Name({ live }: { live: Live }) {
  const [draft, write] = useState(live.name)
  return <label className="live-name">Your name
    <input value={draft} maxLength={40} placeholder="So others know who you are" onChange={e => write(e.target.value)} onBlur={() => { if (draft !== live.name) live.rename(draft) }}
      onKeyDown={e => { if (e.key === 'Enter' && !e.currentTarget.form) e.currentTarget.blur() }}/></label>
}

export function Share({ live, close }: { live: Live, close: () => void }) {
  const [hint, say] = useState('')
  const { state, link, people, you, owner, error } = live
  async function copy(id: string, text: string) {
    try { await navigator.clipboard.writeText(text); say(id) } catch { say('manual') }
  }
  if (!live.available) return <p className="connect-problem"><CircleAlert size={16}/>Live sessions run in the web version of the studio, because other people need an address they can reach.
    Choose File, then Save project, and open the file there.</p>
  if (!live.active) return <div className="live">
    <p>Work on this scene together. Anyone with the link can open it in a browser, see every change as it happens and edit it with you. AI agents can use the same link.</p>
    {state === 'failed' && <p role="alert" className="connect-problem"><CircleAlert size={16}/>{error}</p>}
    <Name live={live}/>
    <button className="primary wide live-main" autoFocus onClick={async () => {
      live.start()
      await live.settled()
      if (live.link) await copy('link', live.link)
    }}><Link size={17}/>Start and copy link</button>
  </div>
  const local = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(link)
  const invite = `Join my live SWG Studio session and work on the 3D scene with me. Run curl on this link to read the guide, then follow it: ${link}`
  return <div className="live">
    <p className={'connect-state ' + (state === 'live' ? 'connected' : 'retrying')} role="status"><i/>
      {state === 'live' ? 'Live. Everyone here sees the same scene' : state === 'starting' ? 'Starting…' : 'Connection lost. Trying again…'}</p>
    <button className="primary wide live-main" autoFocus disabled={!link} onClick={() => copy('link', link)}>
      {hint === 'link' ? <><Check size={17}/>Link copied. Send it to anyone</> : <><Copy size={17}/>Copy link</>}</button>
    <button className="secondary wide" disabled={!link} onClick={() => copy('agent', invite)}>
      {hint === 'agent' ? <><Check size={15}/>Copied. Paste it into your agent’s chat</> : <><PlugZap size={15}/>Copy invitation for an AI agent</>}</button>
    {hint === 'manual' && <p role="alert" className="connect-problem">Your browser blocked copying. Select the link below and copy it.</p>}
    <input readOnly value={link} aria-label="Live link" onFocus={e => e.currentTarget.select()}/>
    {local && <p className="connect-problem"><CircleAlert size={16}/>This link works on this computer only. To invite others, share from a studio with a web address.</p>}
    <h3>Here now</h3>
    <ul className="live-people">{people.map(person => <li key={person.id}><Face person={person}/>
      <span>{person.name}{person.id === you && ' (you)'}</span>
      <small>{person.kind === 'agent' ? person.doing ? 'Agent · ' + words(person.doing) : 'Agent' : person.away ? 'Away' : person.owner ? 'Host' : ''}</small></li>)}</ul>
    <Name live={live}/>
    <p className="connect-note">Undo only takes back your own changes. {owner
      ? 'The link works while somebody has the scene open. Anyone who has it can edit, so share it only with people you trust.'
      : 'Your own scene is safe in this browser and comes back when you leave.'}</p>
    {owner ? <button className="secondary wide" onClick={() => { live.end(); close() }}>End session for everyone</button>
      : <Leaving live={live} done={close}/>}
  </div>
}

function Leaving({ live, done }: { live: Live, done: () => void }) {
  const leave = async (keep: boolean) => { done(); await live.leave(keep) }
  return <div className="live-choice">
    <button className="secondary wide" onClick={() => leave(false)}><LogOut size={15}/>Leave and go back to my scene</button>
    <button className="secondary wide" onClick={() => leave(true)}>Leave with a copy of this scene</button>
    <p className="connect-note">A copy replaces the scene you had open before.</p>
  </div>
}

function Window({ title, children, cancel }: { title: string, children: ReactNode, cancel?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); cancel?.() }}>
    <div className="modal-content"><div className="modal-heading">{title}</div><div className="live">{children}</div></div>
  </dialog>
}

/** Everything a live session needs to ask: joining, waiting, an ending, and replacing the scene. */
export function Invitation({ s, live, invited, answered, replacing, replaced }: {
  s: Session, live: Live, invited?: { key: string, known: boolean }, answered: () => void, replacing?: () => void, replaced: () => void
}) {
  const { state, error, loading, owner } = live
  const [waiting, wait] = useState(false)
  const inside = live.present
  useEffect(() => {
    if (state === 'live' && inside || state === 'off' || owner && state !== 'waiting') return wait(false)
    if (state === 'starting' || state === 'waiting' || state === 'live') wait(true)
  }, [state, inside, owner])
  const quit = () => { wait(false); void live.leave(false) }
  if (invited && !invited.known) return <Window title="Join a live session">
    <p>You were invited to work on a 3D scene together. Everyone sees each other’s changes as they happen. Your own scene stays safe in this browser.</p>
    <form method="dialog" onSubmit={e => {
      e.preventDefault()
      live.rename(String(new FormData(e.currentTarget).get('name')))
      answered()
      live.join(invited.key)
    }}>
      <label className="live-name">Your name<input name="name" autoFocus maxLength={40} defaultValue={live.name} placeholder="So others know who you are"/></label>
      <button className="primary wide live-main"><Users size={17}/>Join</button>
      <button type="button" className="secondary wide" onClick={() => { history.replaceState(null, '', location.pathname + location.search); answered() }}>Not now</button>
    </form>
  </Window>
  if (state === 'ended' || state === 'failed' && (s.guest || waiting)) {
    const title = state === 'ended' ? 'The live session has ended' : 'You left the live session'
    const choose = (keep: boolean) => { wait(false); void live.leave(keep) }
    return <Window title={title}>
      {state === 'failed' && <p>{error}</p>}
      {s.guest ? <><p>You can go back to the scene you had before, or keep a copy of this one instead.</p>
        <button className="primary wide" onClick={() => choose(false)}>Go back to my scene</button>
        <button className="secondary wide" onClick={() => choose(true)}>Keep a copy of this scene</button></>
        : <>{state === 'ended' && <p>Ask for a new link to work together again.</p>}<button className="primary wide" onClick={() => choose(true)}>OK</button></>}
    </Window>
  }
  if (waiting && live.active) return <Window title={state === 'waiting' ? 'Nobody is here yet' : 'Joining…'}>
    <p role="status">{state === 'waiting' ? 'The scene opens by itself as soon as somebody who has it opens the link.'
      : loading ? `Getting the scene… ${loading.done ? Math.round(loading.done * 100) + '%' : ''}` : 'Connecting to the live session…'}</p>
    <button className="secondary wide" onClick={quit}>Cancel</button>
  </Window>
  if (replacing) return <Window title="Replace the scene for everyone?" cancel={replaced}>
    <p>You are in a live session, so everyone here would see the new scene instead of this one. You can undo it.</p>
    <button className="primary wide" onClick={() => { replaced(); replacing() }}>Replace for everyone</button>
    <button className="secondary wide" onClick={async () => { replaced(); if (owner) live.end(); else await live.leave(true); replacing() }}>{owner ? 'End the session and open it for me' : 'Leave the session and open it for me'}</button>
    <button className="secondary wide" onClick={replaced}>Cancel</button>
  </Window>
  return null
}
