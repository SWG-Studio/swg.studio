import { useEffect, useRef, useState } from 'react'
import { Bot, Check, ChevronDown, CircleAlert, LoaderCircle, Lock, MessageSquare, Send, Users } from 'lucide-react'
import type { Entry } from '../agent/feed.mjs'
import type { AgentLink } from './agent'
import { colorOf, type Live } from './live/live'
import type { Session } from './session'
import './chat.css'

type Tab = { id: string, name: string, entries: Entry[], own?: boolean, agent?: boolean }
const store = 'swgstudio-chat'
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

const verbs: Record<string, string> = {
  get_scene: 'Looked over the scene', get_object: 'Looked at', get_preview: 'Took a look at the picture', preview_head_turn: 'Checked a head turn on',
  set_view: 'Moved its camera', select_object: 'Selected', add_primitive: 'Added', set_transform: 'Moved or resized', set_material: 'Changed the material',
  set_light: 'Changed the light', set_environment: 'Changed the lighting', set_visibility: 'Showed or hid', rename_object: 'Renamed', duplicate_object: 'Copied',
  delete_object: 'Deleted', pose_bone: 'Posed', set_keyframe: 'Set a keyframe on', delete_keyframe: 'Removed a keyframe from', seek_frame: 'Moved to a frame',
  set_timeline: 'Changed the timeline', create_character: 'Opened the character sheet', edit_character: 'Shaped', apply_motion: 'Added a motion to', apply_hand_motion: 'Added a hand motion to',
  clear_motion: 'Cleared the motion of', auto_rig: 'Started rigging', get_auto_rig: 'Checked the rigging', set_expression: 'Changed the expression of',
  import_model: 'Added a model', export_model: 'Took a copy of the scene', undo: 'Undid its last change', redo: 'Redid its last change',
  get_workflow: 'Read a guide', build_model: 'Built', get_model_parts: 'Looked at the parts of', edit_model_parts: 'Changed the parts of',
  set_reference: 'Set the reference picture', match_view: 'Lined up its camera with the reference', compare_reference: 'Compared with the reference',
  get_character_sheet: 'Looked at the drawings', compare_character: 'Compared with the drawings',
  image_to_3d: 'Started a model from the picture', get_image_to_3d: 'Checked on the model', check_model: 'Checked', simplify_model: 'Simplified', relight_model: 'Turned on lighting for',
  light_scene: 'Set up the lights', set_exploded_view: 'Changed the exploded view of', set_cutaway: 'Changed the cutaway', set_camera_motion: 'Set the camera motion', set_camera_key: 'Set a camera key',
  list_character_options: 'Read the character options', switch_workspace: 'Switched workspace',
}
/** One plain line about a call. The editor knows the names behind the ids. */
function describe({ tool = '', args = {} }: Entry, s: Session) {
  const { id, focus, ...rest } = args
  const object = s.doc.items[String(id ?? focus)] ?? s.doc.materials[String(id)]
  const details = [object?.name, ...Object.entries(rest).map(([key, value]) => key === 'frame' ? 'frame ' + value : value)].filter(v => v !== undefined)
  return { action: verbs[tool] ?? tool[0]?.toUpperCase() + tool.slice(1).replaceAll('_', ' '), detail: details.join(' · ') }
}

function Line({ entry, s, plain }: { entry: Entry, s: Session, plain: boolean }) {
  if (entry.kind === 'action') {
    const { action, detail } = describe(entry, s)
    return <li className={'action ' + entry.state} title={entry.error}>
      {entry.state === 'doing' ? <LoaderCircle size={13}/> : entry.state === 'failed' ? <CircleAlert size={13}/> : <Check size={13}/>}
      <span>{action}{detail && <b> {detail}</b>}{entry.error && <em>{entry.error}</em>}</span><time>{time(entry.at)}</time></li>
  }
  return <li className={entry.kind}>
    <small>{entry.kind === 'instruction' ? `${entry.by} was asked` : plain ? entry.by : entry.by + ' says'}<time>{time(entry.at)}</time></small>
    <p>{entry.text}</p></li>
}

/** The box in the viewport that shows what each agent was asked and what it is doing. */
export function Chat({ s, live, agent }: { s: Session, live: Live, agent: AgentLink }) {
  const [open, toggle] = useState(() => { try { return localStorage.getItem(store) !== 'closed' && !matchMedia('(max-width:860px)').matches } catch { return true } })
  const [chosen, choose] = useState('')
  const [seen, see] = useState<Record<string, number>>({})
  const [draft, write] = useState('')
  const list = useRef<HTMLUListElement>(null)
  const stuck = useRef(true)

  const tabs: Tab[] = []
  if (live.present) tabs.push({ id: 'everyone', name: 'Everyone', entries: live.chat.filter(e => !e.agent) })
  const group = (entries: Entry[], own: boolean) => {
    const names = new Set(entries.filter(e => e.agent).map(e => e.by))
    if (!own) for (const p of live.people) if (p.kind === 'agent') names.add(p.name)
    if (own && agent.state === 'connected' && !names.size) names.add(agent.name)
    for (const name of names) tabs.push({ id: (own ? 'own:' : 'live:') + name, name, own, agent: true, entries: entries.filter(e => e.agent && e.by === name) })
  }
  group(live.chat, false)
  group(agent.chat, true)
  // Start on the first agent. Other tabs get a dot, so the box doesn't jump around while several agents work.
  const tab = tabs.find(t => t.id === chosen) ?? tabs.find(t => t.agent && t.entries.length) ?? tabs[0]
  const last = tab?.entries.at(-1), count = tab?.entries.length ?? 0
  const talk = (t: Tab) => t.entries.filter(e => e.kind !== 'action').length
  const unread = (t: Tab) => t.id !== (open ? tab?.id : '') && talk(t) > (seen[t.id] ?? 0)

  useEffect(() => { if (open && tab) see(all => ({ ...all, [tab.id]: talk(tab) })) }, [open, tab?.id, count])
  useEffect(() => { stuck.current = true }, [tab?.id, open])
  useEffect(() => { if (stuck.current && list.current) list.current.scrollTop = list.current.scrollHeight }, [tab?.id, count, last?.state, open])
  if (!tab) return null

  const show = (value: boolean) => {
    toggle(value)
    try { localStorage.setItem(store, value ? 'open' : 'closed') } catch { /* It opens again next time. */ }
  }
  if (!open) return <button className="chat-open" onClick={() => show(true)}><MessageSquare size={15}/>Chat{tabs.some(unread) && <i title="New messages"/>}</button>
  const color = (t: Tab) => { const person = live.people.find(p => p.kind === 'agent' && p.name === t.name); return person && !t.own ? colorOf(person) : undefined }
  return <section className="chat" aria-label="Chat">
    <div className="chat-tabs">
      <div role="tablist" aria-label="Conversations">{tabs.map(t => <button key={t.id} role="tab" aria-selected={t === tab} onClick={() => choose(t.id)}
        title={t.own ? 'Your own agent. Only you see this tab.' : t.agent ? 'Everyone in the session sees this tab.' : undefined}>
        {t.agent ? <Bot size={14} style={{ color: color(t) }}/> : <Users size={14}/>}{t.name}{t.own && live.present && <Lock size={11}/>}{unread(t) && <i title="New messages"/>}</button>)}</div>
      <button className="icon" title="Close chat" aria-label="Close chat" onClick={() => show(false)}><ChevronDown size={16}/></button>
    </div>
    <ul ref={list} role="log" onScroll={e => { const { scrollTop, scrollHeight, clientHeight } = e.currentTarget; stuck.current = scrollHeight - scrollTop - clientHeight < 40 }}>
      {tab.entries.map(entry => <Line key={entry.id} entry={entry} s={s} plain={!tab.agent}/>)}
      {!count && <li className="chat-empty">{tab.agent ? 'What this agent is asked and what it does will show here.' : 'Say hello to everyone here. Each agent that joins gets its own tab.'}</li>}
    </ul>
    {!tab.agent && <form onSubmit={e => { e.preventDefault(); if (draft.trim() && live.say(draft)) write('') }}>
      <input value={draft} maxLength={2000} placeholder="Message everyone here" aria-label="Message everyone here" onChange={e => write(e.target.value)}/>
      <button className="icon" title="Send" aria-label="Send" disabled={!draft.trim()}><Send size={15}/></button>
    </form>}
  </section>
}
