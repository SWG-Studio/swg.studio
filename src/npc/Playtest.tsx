import { useEffect, useRef, useState } from 'react'
import { ExternalLink, MonitorPlay } from 'lucide-react'

type PlaytestProps = {
  archive?: Blob | Uint8Array | ArrayBuffer | null
  path?: string
  name: string
}

const template = /^object\/mobile\/shared_[a-z0-9_-]{1,120}\.iff$/
const client = '/swgweb/'
const maxArchive = 128 * 1024 * 1024

export function Playtest({ archive, name, path }: PlaytestProps) {
  const [available, ready] = useState<boolean>()
  const [status, report] = useState('')
  const cleanup = useRef<() => void>(() => {})
  useEffect(() => {
    const controller = new AbortController()
    fetch(client + 'swg-studio.json', { signal: controller.signal, cache: 'no-store', redirect: 'error' })
      .then(response => response.ok ? response.json() : null)
      .then(info => ready(info?.adapter === 'swg-studio-offline-v1'))
      .catch(() => { if (!controller.signal.aborted) ready(false) })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    report('')
    return () => cleanup.current()
  }, [archive, path, name])

  const size = archive instanceof Blob ? archive.size : archive?.byteLength ?? 0
  const issue = !size ? 'Build the NPC package to test it here.'
    : !path || !template.test(path) ? 'The package needs a shared mobile template.'
    : size > maxArchive ? 'Reduce the TRE to 128 MiB or less for a local playtest.'
    : !window.isSecureContext || typeof BroadcastChannel === 'undefined' ? 'Open SWG Studio over HTTPS or localhost for a private playtest.'
    : available === false ? 'This installation needs the offline SWGWeb client.'
    : !available ? 'Checking for the offline client…' : ''

  function launch() {
    if (issue || !archive) return
    cleanup.current()
    const token = crypto.randomUUID().replaceAll('-', '')
    const channel = new BroadcastChannel('swg-studio-' + token)
    const tab = window.open(client + 'index.html#swg-studio=' + token, '_blank')
    if (!tab) {
      channel.close()
      report('Allow this site to open a new tab and try again.')
      return
    }
    tab.opener = null
    let sent = false
    const timeout = window.setTimeout(() => {
      stop()
      report('SWGWeb did not respond. Check its installation and reload the playtest.')
    }, 30000)
    const closed = window.setInterval(() => {
      if (tab.closed) {
        stop()
        report('Playtest closed.')
      }
    }, 1000)
    function stop() {
      clearInterval(closed)
      clearTimeout(timeout)
      channel.close()
    }
    cleanup.current = stop
    channel.onmessage = ({ data }) => {
      if (data?.state === 'ready' && !sent) {
        sent = true
        const tre = archive instanceof Blob ? archive : new Blob([new Uint8Array(archive!)])
        channel.postMessage({ state: 'attach', archive: tre, name, path })
      } else if (data?.state === 'closed') {
        stop()
        report('Playtest closed.')
      } else if (sent && ['attached', 'mounted', 'loading', 'rendered', 'failed'].includes(data?.state) &&
                 typeof data.message === 'string') {
        clearTimeout(timeout)
        report(data.message.slice(0, 300))
      }
    }
    report('Waiting for the offline SWGWeb client…')
  }

  return <section className="npc-playtest" aria-label="SWGWeb offline playtest">
    <button type="button" className="secondary" onClick={launch} disabled={!!issue}>
      <MonitorPlay size={16}/>Test offline in SWGWeb<ExternalLink size={13}/>
    </button>
    <p role="status">{issue || status || 'Open your game folder in the new tab, select Play offline and enter a planet. Your NPC appears nearby.'}</p>
    {available === false && <details><summary>Set up SWGWeb</summary>
      <p>Ask the host to stage a built Galaxies Reborn Webclient. From the SWG Studio folder, run <code>node tools/npc/stage-swgweb.mjs "path/to/Webclient/web"</code> and rebuild the app. You can still save your TRE.</p>
    </details>}
  </section>
}
