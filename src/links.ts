export const repo = 'https://github.com/SWG-Tools/swg.tools'
export const renderer = 'https://github.com/SWG-Tools/hd-rerender'
export const guide = repo + '/blob/live/docs/agent.md'
export function studioUrl(tool = '') {
  const url = new URL('/', location.href)
  const base = url.hostname.replace(/^(world|scene|3d|www|admin)\./,'')
  const host = /^(127\.0\.0\.1|\[::1\])$/.test(base) ? 'localhost' : base
  url.hostname = tool ? tool+'.'+host : host
  return url.href
}
