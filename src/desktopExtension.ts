import { zipSync, strToU8 } from 'three/addons/libs/fflate.module.js'
import main from '../agent/desktop-extension.mjs?raw'
import mcp from '../agent/mcp.mjs?raw'
import tools from '../agent/tools.mjs?raw'
import workflows from '../agent/workflows.mjs?raw'

/** A Claude Desktop extension that already knows this studio's link. Opening the file installs it. */
export function desktopExtension(link: string) {
  const manifest = {
    manifest_version: '0.3', name: 'swg-studio', display_name: 'SWG Studio', version: '1.0.0',
    description: 'See and edit the 3D scene that is open in SWG Studio.',
    author: { name: 'SWG Studio' },
    server: {
      type: 'node', entry_point: 'server/desktop-extension.mjs',
      mcp_config: { command: 'node', args: ['${__dirname}/server/desktop-extension.mjs'], env: { SWG_STUDIO_LINK: link } },
    },
    tools_generated: true,
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=18.0.0' } },
  }
  const files = {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    'server/desktop-extension.mjs': strToU8(main), 'server/mcp.mjs': strToU8(mcp), 'server/tools.mjs': strToU8(tools), 'server/workflows.mjs': strToU8(workflows),
  }
  return new Blob([new Uint8Array(zipSync(files))], { type: 'application/zip' })
}
