// Build a private offline copy. Never edit the Webclient checkout or copy game data.
import { mkdir, readdir, readFile, writeFile, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const target = fileURLToPath(new URL('../../public/swgweb/', import.meta.url))
const marker = 'swg-studio.json'
const adapter = 'swg-studio-offline-v1'

function replaceOne(s, match, replacement, file) {
  if (s.split(match).length !== 2) throw Error('Unsupported Webclient revision in ' + file + '. Check docs/swgweb.md.')
  return s.replace(match, replacement)
}

// Patch only stable, single-occurrence boundaries. Reject incompatible builds
// before staging anything. The renderer, archive decoder and checks stay intact.
export function adapt(file, text) {
  const patch = (match, replacement) => { text = replaceOne(text, match, replacement, file) }
  if (file === 'index.html') {
    text = text.replaceAll('./galaxiesreborn.png', '../mark.svg').replace('image/png', 'image/svg+xml')
    text = text.replace('alt="Galaxies Reborn"', 'alt="SWG Studio"')
  } else if (file.endsWith('.css')) {
    text = text.replaceAll('url(./galaxiesreborn.png)', 'url(../mark.svg)')
      .replace('url(./starport.png) center/100% 100%', 'radial-gradient(ellipse at 70% 60%,#194464,#040e1c 68%)')
    if (file === 'game.css') text += '\n#mast {width:100px;aspect-ratio:1} #mast img {top:0} .emblem {background-size:contain;background-position:center}\n'
  } else if (file === 'game.js') {
    patch('const live=!!gateway && !outdated && document.documentElement.hasAttribute("data-zone");',
      'const live=false;\nimport {connectStudio} from "./swg-studio.js";\nconst npcStudio=connectStudio();')
    patch('await reader.mount(files,profile,{game:true})',
      'await (npcStudio ? npcStudio.mount(reader,files,profile) : reader.mount(files,profile,{game:true}))')
    patch('enter({yaw:arrival.yaw},preview);', 'enter({yaw:arrival.yaw},preview);\n    npcStudio?.enter(controller,display,signal);')
  } else if (file === 'mounts.js') {
    const entry = 'export async function prepareMount(files, recipe = null, {game = false} = {}) {'
    patch(entry, 'import {appendArchive} from "./swg-studio.js";\n' + entry +
      '\n  if (game && recipe?.npcArchive) return appendArchive(await prepareMount(files, recipe.profile, {game}), recipe.npcArchive);')
  } else if (file === 'mobile.js') {
    const crc = 'wasm.gear_paths(catalog,Uint32Array.of(look.templateCrc))'
    patch(crc, 'look.npcStudioPath ? [look.npcStudioPath] : ' + crc)
    if (!text.includes('Unknown local NPC template.')) throw Error('Expected Webclient template validation.')
  } else if (file === 'appearance.js') {
    patch('await skeleton(suffix,read,wasm,links,!initial,motion,role)',
      'await skeleton(suffix,read,wasm,links,!initial,motion,role,look.npcStudioPath)')
  } else if (file === 'actor.js') {
    text = 'import {studioGaits} from "./swg-studio.js";\n' + text
    patch('links, combat=false, weaponPath, role)', 'links, combat=false, weaponPath, role, studioPath)')
    patch('wasm.creature_clips(await read(lat))', 'studioGaits(studioPath,base,lat) ?? wasm.creature_clips(await read(lat))')
  } else if (file === 'hud.js') {
    patch('Offline exploration. Sign in to see residents and other players.', 'Offline exploration. Only local preview characters are available.')
    const success = 'label(actor.displayName || "Resident");'
    patch(success, success + '\n        if (look.npcStudioPath) dispatchEvent(new CustomEvent("swg-studio-render",{detail:{path:look.npcStudioPath}}));')
    const failure = 'failedResident(state.peer,e);'
    patch(failure, failure + '\n          if (look.npcStudioPath) { tip(String(e.message ?? e)); dispatchEvent(new CustomEvent("swg-studio-render",{detail:{path:look.npcStudioPath,error:String(e.message ?? e)}})); }')
  }
  return text
}

async function regular(path) {
  if (!(await lstat(path)).isFile()) throw Error('Expected a local file at ' + path)
  return readFile(path)
}

// A local Rust build can include the builder's home directory in panic
// locations. Only replace the directory portion of those diagnostic strings.
// Fixed byte offsets keep WebAssembly data segment pointers and lengths valid.
export function redactBuildPaths(bytes) {
  const contents = bytes.toString('latin1')
  for (const match of contents.matchAll(/(?:[a-z]:[\\/](?![\\/])|\/(?:Users|home)\/)[\x20-\x7e]{1,650}?\.rs/gi)) {
    // Bevy uses crate-relative src paths to resolve embedded shaders.
    const keep = match[0].search(/[\\/](?:\.cargo|\.rustup|crates|src)[\\/]/)
    const end = keep < 0 ? Math.max(match[0].lastIndexOf('\\'), match[0].lastIndexOf('/')) : keep
    bytes.fill(95, match.index, match.index + end)
  }
  if (/[a-z]:[\\/](?:users|documents and settings)[\\/]|\/(?:users|home)\/[a-z][\w.-]+\//i.test(bytes.toString('latin1')))
    throw Error('The Webclient contains a local build path. Rebuild it with --remap-path-prefix.')
  return bytes
}

export async function stage(source) {
  if (!source || resolve(source) === resolve(target)) throw Error('Pass the path to a built Galaxies Reborn Webclient web folder.')
  const names = (await readdir(source)).filter(name => /^[\w-]+\.(?:css|js)$/.test(name))
  const assets = new Map()
  for (const name of ['index.html', ...names]) {
    const bytes = await regular(join(source, name))
    assets.set(name, adapt(name, bytes.toString()))
  }
  for (const file of ['game.js', 'mobile.js', 'mounts.js', 'actor.js', 'appearance.js', 'hud.js', 'archive-worker.js', 'reader.js']) {
    if (!assets.has(file)) throw Error('Missing ' + file + ' in the selected Webclient folder.')
  }
  for (const name of ['web_client', 'world_reader', 'archive_worker']) {
    for (const suffix of ['.js', '_bg.wasm']) {
      const file = 'pkg/' + name + suffix
      const bytes = await regular(join(source, file))
      if (suffix.endsWith('wasm') && !WebAssembly.validate(redactBuildPaths(bytes))) throw Error('Invalid ' + file)
      assets.set(file, bytes)
    }
  }
  assets.set('swg-studio.js', await readFile(new URL('./swgweb-runtime.mjs', import.meta.url)))
  await mkdir(target, { recursive: true })
  if (!(await lstat(target)).isDirectory()) throw Error('Expected a local staging directory.')
  const contents = await readdir(target)
  // Accept a previously staged v1 client when upgrading the adapter name.
  const prior = contents.includes(marker) ? marker : 'npc-studio.json'
  const expected = prior === marker ? adapter : 'npc-studio-offline-v1'
  if (contents.length && JSON.parse(await regular(join(target, prior))).adapter !== expected) {
    throw Error('The SWGWeb output directory belongs to another application.')
  }
  await mkdir(join(target, 'pkg'), { recursive: true })
  if (!(await lstat(join(target, 'pkg'))).isDirectory()) throw Error('Expected a local package directory.')
  assets.set(marker, JSON.stringify({ adapter }))
  for (const [file, bytes] of assets) {
    const path = join(target, file)
    const existing = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (existing && (!existing.isFile() || existing.nlink > 1)) throw Error('Unsafe staging path ' + file)
    await writeFile(path, bytes)
  }
  return assets.size
}

if (import.meta.main) {
  try {
    const count = await stage(process.argv[2])
    console.log('Staged ' + count + ' offline Webclient files in public/swgweb. Run npm run build to include them.')
  } catch (error) {
    console.error('SWGWeb staging failed. ' + error.message)
    process.exitCode = 1
  }
}
