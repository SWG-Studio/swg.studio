// Only stage runtime files. Build directories also contain object files, test
// binaries and (on macOS) transient provisioning and signing inputs.
import { mkdir, realpath, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { stageServices } from './services-build.mjs'

export async function prepare({
  root = resolve(import.meta.dirname, '..'),
  services = stageServices,
} = {}) {
  const source = await realpath(root)
  const resources = join(source, 'src-tauri', 'resources')
  await mkdir(resources, { recursive: true })
  if (await realpath(resources) !== resources) throw new Error('Expected a local Tauri resource directory.')
  for (const name of ['camera', 'kinect', 'scripts', 'services']) {
    await rm(join(resources, name), { force: true, recursive: true })
  }
  await services(join(resources, 'services'))
}

if (import.meta.main) await prepare()
