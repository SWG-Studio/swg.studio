export const repo = 'https://github.com/SWG-Tools/swg.tools'
export const renderer = 'https://github.com/SWG-Tools/hd-rerender'
export const guide = repo + '/blob/live/docs/agent.md'

// Keep preview deployments and localhost on their own domain, protocol and port.
const base = location.hostname.replace(/^(world|scene|3d|www|admin)\./, '')
// The launcher is on swg.tools. Editors and server administration stay on swg.studio.
export const production = base === 'swg.tools' || base === 'swg.studio'
const host = /^(127\.0\.0\.1|\[::1\])$/.test(base) ? 'localhost' : base
const local = new URL('/', location.href)
local.hostname = host

export const desktop = !!window.agentHost || location.protocol === 'tauri:' || location.hostname === 'tauri.localhost'
export const toolsUrl = production || desktop
  ? 'https://swg.tools/' : local.href

export function workspaceUrl(tool: string) {
  if (production) return 'https://' + tool + '.swg.studio/'
  const url = new URL(local)
  url.hostname = tool + '.' + host
  return url.href
}
