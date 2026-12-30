#!/usr/bin/env node
// Read local TRE content in an isolated browser tab. Only aggregate numbers
// and optional asset names/metadata leave the page. No GLB or TRE is saved.
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'

const [directory, address, option, ...rest] = process.argv.slice(2)
if (!directory || !address || (option && option !== '--details') || rest.length) {
  console.error('Usage: node tools/npc/analyze.mjs <client-directory> <local-vite-url> [--details]')
  process.exit(2)
}
const url = new URL(address)
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.protocol !== 'http:' ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash)
  throw Error('Use a local, trusted SWG Studio Vite development server, e.g. http://127.0.0.1:5297/.')
const files = (await readdir(directory, { withFileTypes: true }))
  .filter(entry => entry.isFile() && /\.tre$/i.test(entry.name))
  .map(entry => resolve(directory, entry.name)).sort()
if (!files.length) throw Error('No .tre files found in the supplied directory.')

const channel = process.env.STUDIO_BROWSER || (existsSync(chromium.executablePath()) ? 'chromium'
  : process.platform === 'win32' ? 'msedge' : 'chrome')
const browser = await chromium.launch({ channel })
try {
  const page = await browser.newPage({ acceptDownloads: false, serviceWorkers: 'block' })
  // Do not load the editor, persist a project or accept requests to other origins.
  await page.route('**/*', route => {
    const request = route.request(), target = new URL(request.url())
    if (target.origin !== url.origin || request.method() !== 'GET') return route.abort()
    if (target.pathname === '/__npc_analysis__')
      return route.fulfill({ contentType: 'text/html', body: '<input type="file" multiple accept=".tre">' })
    return route.continue()
  })
  await page.goto(new URL('/__npc_analysis__', url).href)
  await page.locator('input').setInputFiles(files)
  const report = await page.evaluate(async details => {
    const { indexTreFiles, npcGlb, demoPaths } = await import('/src/npc/treLibrary.ts')
    const library = await indexTreFiles(document.querySelector('input').files)
    const appearances = [], unavailable = demoPaths.filter(path => !library.has(path))
    const dds = async path => {
      const bytes = await library.read(path)
      if (bytes.length < 128) throw Error('Truncated DDS ' + path)
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
      const u32 = at => view.getUint32(at, true)
      if (u32(0) !== 0x20534444 || u32(4) !== 124 || u32(76) !== 32) throw Error('Invalid DDS header ' + path)
      return {
        path, width: u32(16), height: u32(12), mips: Math.max(1, u32(28)),
        format: u32(80) & 4 ? String.fromCharCode(...bytes.subarray(84, 88)) : u32(88) + '-bit RGB',
      }
    }
    for (const demo of library.demos) {
      try {
        const { glb, paths, warnings, meshes, textures } = await npcGlb(library, demo)
        const data = await glb.arrayBuffer(), header = new DataView(data)
        if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(8, true) !== data.byteLength)
          throw Error('Invalid GLB header.')
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, header.getUint32(12, true))))
        const joints = new Set(json.skins.flatMap(skin => skin.joints))
        const targets = new Set(json.meshes.flatMap(mesh => mesh.extras?.targetNames ?? []))
        let vertices = 0, triangles = 0, morphSlots = 0
        for (const mesh of json.meshes) for (const p of mesh.primitives) {
          if ((p.mode ?? 4) !== 4) throw Error('Expected triangles.')
          const count = json.accessors[p.attributes.POSITION].count
          vertices += count
          triangles += (p.indices === undefined ? count : json.accessors[p.indices].count) / 3
          morphSlots += p.targets?.length ?? 0
        }
        const bySuffix = suffix => paths.filter(path => path.endsWith(suffix))
        const lods = bySuffix('.lmg'), generators = bySuffix('.mgn'), shaders = bySuffix('.sht')
        const palettes = bySuffix('.pal'), maps = []
        for (const path of bySuffix('.dds')) maps.push(await dds(path))
        const sizes = [...new Set(maps.map(m => m.width + 'x' + m.height))].sort()
        const formats = [...new Set(maps.map(m => m.format))].sort()
        const mips = [...new Set(maps.map(m => m.mips))].sort((a, b) => a - b)
        appearances.push({
          path: demo.path, vertices, triangles, bones: joints.size, morphs: targets.size, morphSlots,
          meshes, surfaces: json.meshes.length, textures, tints: json.materials.filter(m => m.extras?.swgPalette).length,
          lods: lods.length, generators: generators.length, shaders: shaders.length, palettes: palettes.length,
          dds: maps.length, sizes, formats, mips, warnings,
          ...(details && { files: { lods, generators, shaders, palettes, maps } }),
        })
      } catch (error) { appearances.push({ path: demo.path, error: String(error) }) }
    }
    return { archives: library.archives.length, indexed: library.files, warnings: library.warnings, unavailable, appearances }
  }, option === '--details')
  console.log(JSON.stringify(report, null, 2))
  if (!report.appearances.length || report.appearances.some(row => row.error)) process.exitCode = 1
} finally {
  await browser.close()
}
