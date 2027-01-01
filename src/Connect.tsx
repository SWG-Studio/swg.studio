import { useEffect, useState, useSyncExternalStore } from 'react'
import { Check, CircleAlert, Copy, Download, ExternalLink, Link, Terminal, type LucideIcon } from 'lucide-react'
import type { AgentLink } from './agent'
import { download } from './session'
import './connect.css'
import {guide,renderer} from './links'

const words = (tool: string) => (tool[0].toUpperCase() + tool.slice(1)).replaceAll('_', ' ').replace(/\bswg\b/g, 'SWG')
const examples = ['“Find whole creatures in my linked TREs.”', '“Check the selected SWG rig and list its shaders.”', '“Build a low-detail cargo crate for a Tatooine outpost.”', '“Compare this outfit with my reference.”']

export function agentLabel(agent: AgentLink) {
  return agent.state === 'connected' ? 'Agent connected' : agent.state === 'retrying' && agent.link ? 'Agent reconnecting' : 'Connect Agent'
}

/** What someone pastes into an agent's chat to let it in. */
export const inviteTo = (link: string) => `Connect to my SWG Studio 3D scene. Run curl on this link to read the guide, then follow it: ${link}`

function encode(value: object) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
}

function Way({ icon: Glyph, label, note, done, href, onClick }: {
  icon: LucideIcon, label: string, note: string, done: string, href?: string, onClick: () => void
}) {
  const inside = <><Glyph size={15}/><span>{label}</span><small role={done ? 'status' : undefined}>{done ? <><Check size={12}/>{done}</> : note}</small></>
  return href
    ? <a className="way" href={href} target={window.agentHost || href.startsWith('https:') ? '_blank' : undefined} rel="noreferrer" onClick={onClick}>{inside}</a>
    : <button type="button" className="way" onClick={onClick}>{inside}</button>
}

export function Connect({ agent, close }: { agent: AgentLink, close: () => void }) {
  useSyncExternalStore(agent.subscribe, agent.snapshot)
  const [hint, say] = useState<{ id: string, text: string }>()
  const { state, link, name, error, activity, pending } = agent
  // Opening this dialog is the only step. The link does nothing until someone shares it.
  useEffect(() => { if (agent.state === 'off') agent.start() }, [agent])

  async function copy(id: string, text: string, done: string) {
    agent.remember()
    try {
      await navigator.clipboard.writeText(text)
      say({ id, text: done })
    } catch { say({ id: 'manual', text: 'Your browser blocked copying. Select the link below and copy it.' }) }
  }
  const local = /^http:\/\/(127\.0\.0\.1|(?:[a-z0-9-]+\.)?localhost)[:/]/.test(link)
  const server = { type: 'http', url: link }
  const workspace = agent.workspace === 'home' ? 'SWG Tools launcher' : 'SWG Studio workspace'
  const invite = agent.workspace ? `Connect to my ${workspace}. Read the private guide at ${link}` : inviteTo(link)

  // The desktop app opens links in the system. A browser hands custom schemes to the app and stays on the page.
  const opens = (id: string, href: string) => ({ href, done: hint?.id === id ? hint.text : '', onClick: () => { agent.remember(); say({ id, text: 'Approve it there' }) } })
  const runs = (id: string, onClick: () => void) => ({ done: hint?.id === id ? hint.text : '', onClick })

  if (state === 'failed') return <p role="alert" className="connect-problem"><CircleAlert size={16}/>{error}</p>
  if (state === 'moved') return <>
    <p>Another tab or window is using your agent link. Agents see the scene in that one.</p>
    <button className="primary wide" onClick={agent.start}>Use this tab instead</button>
  </>
  return <div className="connect">
    <p className={'connect-state ' + state} role="status"><i/>
      {state === 'connected' ? <span><strong>{name}</strong> is connected</span>
        : state === 'ready' ? 'Ready. Waiting for your agent' : state === 'retrying' ? 'Connection lost. Trying again…' : 'Getting your link…'}
    </p>

    {pending && <div className="connect-package">
      <p>Your agent prepared <strong>{pending.name}</strong> ({Math.ceil(pending.blob.size / 1024)} KiB)</p>
      <button className="primary" onClick={() => { const file = agent.settle(true); if (file) download(file.name, file.blob) }}><Download size={15}/>Save SWG package</button>
      <button className="secondary" onClick={() => agent.settle(false)}>Discard</button>
    </div>}

    {state === 'connected' && <section>
      <h3>Latest activity</h3>
      {activity.length ? <ul className="connect-activity">{activity.map(({ id, tool, at, error }) =>
        <li key={id} title={error}>{error ? <CircleAlert size={13}/> : <Check size={13}/>}{words(tool)}{error && <em>{error}</em>}
          <time>{new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></li>)}</ul>
        : <p>Nothing yet. Ask your agent to look at your scene.</p>}
      <p>{agent.workspace?'Actions are limited to this workspace.':'You see every change live. Undo reverses it.'}</p>
    </section>}

    <details open={state !== 'connected' || undefined} key={state === 'connected' ? 'more' : 'setup'}>
      <summary hidden={state !== 'connected'}>Connect another agent</summary>
      <button className="primary wide connect-copy" autoFocus disabled={!link}
        onClick={() => copy('link', invite, 'Copied. Now paste it into your agent’s chat')}>
        {hint?.id === 'link' ? <><Check size={17}/>{hint.text}</> : <><Link size={17}/>Copy link for your agent</>}
      </button>
      <p className="connect-note">Paste it into Claude Code, Codex, Cursor or any agent that can run commands. It connects by itself.</p>
      {hint?.id === 'manual' && <p role="alert" className="connect-problem">{hint.text}</p>}
      <input readOnly value={link} aria-label="Agent link" placeholder="Getting your link…" onFocus={e => e.currentTarget.select()}/>

      <h3>Or add it to an app for good</h3>
      <div className="ways">
        {link.startsWith('https:') && <Way icon={ExternalLink} label="Claude" note="Web, desktop and phone" {...opens('claude',
          'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=SWG%20Studio&connectorUrl=' + encodeURIComponent(link))}/>}
        <Way icon={Download} label="Claude Desktop" note="Download and open" {...runs('desktop', async () => {
          const { desktopExtension } = await import('./desktopExtension')
          agent.remember()
          download('SWG Studio.mcpb', desktopExtension(link))
          say({ id: 'desktop', text: 'Open the file to install' })
        })}/>
        <Way icon={Terminal} label="Claude Code" note="Copy the command" {...runs('code', () =>
          copy('code', `claude mcp add --transport http --scope user swg-studio ${link}`, 'Copied. Run it in a terminal'))}/>
        <Way icon={Terminal} label="Codex" note="Copy the command" {...runs('codex', () =>
          copy('codex', `codex mcp add swg-studio --url ${link}`, 'Copied. Run it in a terminal'))}/>
        <Way icon={ExternalLink} label="Cursor" note="Add with one click" {...opens('cursor',
          'cursor://anysphere.cursor-deeplink/mcp/install?name=swg-studio&config=' + encodeURIComponent(encode(server)))}/>
        <Way icon={ExternalLink} label="VS Code" note="Add with one click" {...opens('vscode',
          'vscode:mcp/install?' + encodeURIComponent(JSON.stringify({ name: 'swg-studio', ...server })))}/>
        <Way icon={Copy} label="Another app" note="Copy MCP settings" {...runs('json', () =>
          copy('json', JSON.stringify({ mcpServers: { 'swg-studio': server } }, null, 2), 'Copied. Paste in its settings'))}/>
      </div>
      {state !== 'connected' && <><h3>Then try asking</h3><ul className="connect-examples">{(agent.workspace==='scene'?['Find houses and weapons in my linked archives.','Show me the current scene.']:agent.workspace?['What tools are available here?']:examples).map(text => <li key={text}>{text}</li>)}</ul></>}
    </details>

    <p className="connect-note"><a href={guide} target="_blank" rel="noreferrer">Agent instructions</a> · <a href={renderer} target="_blank" rel="noreferrer">HD texture renderer</a></p>
    <p className="connect-note">{local ? 'This link works on this computer only, while the studio is open. ' : 'The link works while the studio is open. '}
      {agent.workspace==='world'||agent.workspace==='home'?'This workspace is read-only.':'Anyone with this link can inspect and edit the current scene. Share only with trusted agents.'}</p>
    <button className="secondary wide" disabled={!link} onClick={() => {
      agent.stop()
      if (state === 'connected') return close()
      say(undefined)
      agent.start()
    }}>{state === 'connected' ? 'Disconnect and retire this link' : 'Get a new link'}</button>
  </div>
}
