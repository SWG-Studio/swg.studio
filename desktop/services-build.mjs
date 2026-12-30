// Run with the official Node distribution for the target OS and architecture.
// Only built-in Node modules are used, so there is no runtime npm install.
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

export async function stageServices(directory = resolve(import.meta.dirname, '../src-tauri/resources/services')) {
  if (process.release.name !== 'node' || Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Build desktop services with Node.js 24 or later.')
  }
  const { TAURI_ENV_ARCH, TAURI_ENV_PLATFORM, NODE_LICENSE_FILE } = process.env
  const arch = ({ x64: 'x86_64', arm64: 'aarch64', ia32: 'x86' })[process.arch] ?? process.arch
  const platform = ({ win32: 'windows', darwin: 'macos' })[process.platform] ?? process.platform
  if ((TAURI_ENV_ARCH && TAURI_ENV_ARCH !== arch) || (TAURI_ENV_PLATFORM && TAURI_ENV_PLATFORM !== platform)) {
    throw new Error('Use Node.js for the same operating system and architecture as the desktop target.')
  }
  const binary = join(directory, process.platform === 'win32' ? 'node.exe' : 'node')
  await mkdir(join(directory, 'desktop'), { recursive: true })
  await mkdir(join(directory, 'agent'), { recursive: true })
  await copyFile(process.execPath, binary)
  if (process.platform !== 'win32') await chmod(binary, 0o755)
  const bin = dirname(process.execPath)
  const candidates = NODE_LICENSE_FILE ? [NODE_LICENSE_FILE] : [join(bin, 'LICENSE'), resolve(bin, '../LICENSE'), resolve(bin, '../share/doc/node/LICENSE')]
  let license
  for (const file of candidates) {
    const text = await readFile(file, 'utf8').catch(() => '')
    if (text.includes('Node.js') && text.includes('Permission is hereby granted')) { license = text; break }
  }
  if (!license && (process.env.CI || NODE_LICENSE_FILE)) throw new Error('Set NODE_LICENSE_FILE to the LICENSE from the Node.js ' + process.version + ' distribution.')
  await writeFile(join(directory, 'NODE-LICENSE.txt'), license || 'Node.js ' + process.version + '\nhttps://github.com/nodejs/node/blob/' + process.version + '/LICENSE\n')
  await copyFile(join(import.meta.dirname, 'services.mjs'), join(directory, 'desktop/services.mjs'))
  for (const name of ['relay', 'mcp', 'guide', 'tools', 'workflows']) {
    const file = 'agent/' + name + '.mjs'
    await copyFile(resolve(import.meta.dirname, '..', file), join(directory, file))
  }
  return binary
}

if (typeof import.meta.main !== 'boolean') throw new Error('Build desktop services with Node.js 24.2 or later.')
if (import.meta.main) await stageServices()
