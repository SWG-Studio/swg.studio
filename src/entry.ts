import {desktop, production, workspaceUrl, toolsUrl} from './links'
import workspaceIcon from '../branding/workspace-avatar.png'

const tool = location.hostname.split('.')[0]
const editor = desktop || tool === '3d' || location.hash.startsWith('#live=') ||
  ['capture','webgl','pass','rig'].some(key=>new URLSearchParams(location.search).has(key))
const app = tool === 'admin' ? tool : editor ? '3d' : tool === 'world' || tool === 'scene' ? tool : ''
const target = production && (app ? workspaceUrl(app) : toolsUrl)

// Resolve old launcher bookmarks and direct editor links before opening a workspace.
if (target && location.origin !== new URL(target).origin) {
  location.replace(target + location.search + location.hash)
} else {
  if (app) document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href = workspaceIcon
  if (app === 'admin') {
    void import('./admin')
  } else if (app === '3d') {
    document.title = '3D Studio · SWG Studio'
    void import('./main')
  } else {
    void import('./portal')
  }
}
