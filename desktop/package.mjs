// Build on the target OS and architecture. The helper, runtime and WebView
// must all match the architecture used by the installer.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { prepare } from './prepare.mjs'

export function configuration(env, version) {
  const { TAURI_SIGNING_PRIVATE_KEY: secret, TAURI_SIGNING_PUBLIC_KEY: key } = env
  if (!!secret !== !!key) throw Error('Provide both Tauri updater keys or omit both for a manual-update build.')
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Use a numeric STUDIO_VERSION such as 1.2.3.')
  return { version, bundle: { createUpdaterArtifacts: !!key && process.platform !== 'darwin' } }
}

export function artifact(productName, platform, arch) {
  const product = productName.replaceAll(' ', '-')
  switch (platform) {
    case 'win32': return ['nsis', '.exe', product + '-Windows.exe']
    case 'linux': return ['appimage', '.AppImage', product + '-Linux.AppImage']
    case 'darwin': return ['dmg', '.dmg', product + '-Mac-' + (arch === 'arm64' ? 'Apple-Silicon' : 'Intel') + '.dmg']
    default: throw Error('Unsupported desktop platform')
  }
}

async function build() {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'))
  const config = configuration(process.env, process.env.STUDIO_VERSION || pkg.version)
  const pack = process.argv.includes('--no-bundle')
  const [kind, ext, name] = artifact(pkg.productName, process.platform, process.arch)
  const run = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' })
  run(process.env.npm_execpath, 'run', 'build')
  await prepare()
  run('node_modules/@tauri-apps/cli/tauri.js', 'build', '--config', JSON.stringify(config),
    ...(pack ? ['--no-bundle'] : ['--bundles', kind]), '--', '--locked')
  if (pack) return

  const folder = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target', 'release/bundle', kind)
  const files = (await readdir(folder)).filter(file => file.endsWith(ext) && file.includes('_' + config.version + '_'))
  if (files.length !== 1) throw Error('Expected one ' + ext + ' package in ' + folder)
  await mkdir('release', { recursive: true })
  for (const suffix of config.bundle.createUpdaterArtifacts ? ['', '.sig'] : ['']) {
    await copyFile(join(folder, files[0] + suffix), join('release', name + suffix))
  }
  if (process.platform === 'win32') {
    // Only include the release executable and the clean staging directory.
    const zip = resolve('release', name.replace(/\.exe$/, '.zip'))
    execFileSync('tar.exe', ['-a', '-c', '-f', zip, '-C', resolve(folder, '../..'), pkg.name + '.exe',
      '-C', resolve('src-tauri'), 'resources'], { stdio: 'inherit' })
    console.log('Created ' + zip)
  }
  console.log('Created release/' + name)
}
if (import.meta.main) await build()
