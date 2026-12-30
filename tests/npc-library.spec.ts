import { test, expect } from '@playwright/test'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'
import { buildTre } from '../src/tre'
import { chunk, form, ints, strings } from '../src/swg'
import { indexTreFiles, npcGlb } from '../src/npc/treLibrary'
import { decodeDds } from '../src/npc/dds'
import { encodeDds } from '../src/dds'
import { Block } from '../src/swgImport'
import { paletteColors, type SwgPalette } from '../src/npc/palette'
import { unzipSync } from 'three/addons/libs/fflate.module.js'

const bytes = (value: string) => new TextEncoder().encode(value)
const archive = async (name: string, contents: Record<string, Uint8Array>) => new File([(await buildTre(contents)).blob], name)

test('lookup combines client archives in search order, skips bad files and keeps CRC data local', async () => {
  const path = 'appearance/example_droid.sat', crc = 'misc/object_template_crc_string_table.iff'
  const library = await indexTreFiles([
    await archive('precu_runtime.tre', { [path]: bytes('runtime') }),
    await archive('gr_precu_art_00.tre', { [path]: bytes('base'), 'appearance/mesh/example_droid_l0.mgn': bytes('mesh') }),
    await archive('gr_precu_core.tre', { [crc]: bytes('crc') }),
    new File(['invalid'], 'broken.tre'),
  ])
  expect(library.files).toBe(3)
  expect(library.warnings).toContainEqual(expect.stringContaining('broken.tre'))
  expect(library.search('example', 10, 'models')).toEqual([])
  expect(library.search('example', 10, 'parts').map(d => d.kind)).toEqual(['sat', 'mgn'])
  expect(library.has('APPEARANCE\\example_droid.sat')).toBe(true)
  expect(library.has('../' + path)).toBe(false)
  expect(await library.read(crc)).toEqual(bytes('crc'))
  expect(await library.read(path)).toEqual(bytes('runtime'))
  expect(library.search('Example droid').map(item => item.kind)).toEqual(['sat', 'mgn'])
  expect(library.search('example droid', 1)[0].archive).toBe('precu_runtime.tre')
  await expect(library.read('appearance/missing.sat')).rejects.toThrow(/Missing/)
  await expect(npcGlb(library, library.search('example')[0])).rejects.toThrow()
  const stop = new AbortController()
  stop.abort()
  await expect(indexTreFiles([new File([], 'test.tre')], undefined, stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
})

test('a pasted full path wins over a model sharing its search words', async () => {
  const rodian = 'appearance/rod_m.sat'
  const files = await indexTreFiles([await archive('art.tre', {
    'appearance/a_rod_mechanic.sat': bytes('other'), [rodian]:bytes('actor'),
  })])
  expect(files.search('rod m')).toHaveLength(2)
  expect(files.search('APPEARANCE\\ROD_M.SAT', 1).map(d => d.path)).toEqual([rodian])
})

test('find native face variants by species and either apostrophe spelling', async () => {
  const files = await indexTreFiles([await archive('art.tre', {
    'appearance/twk_f.sat':bytes('a'), 'appearance/zab_m.sat':bytes('b'), 'appearance/sul_f.sat':bytes('c'),
  })])
  for (const name of ['Twi’lek', "Twi'lek", 'Twilek']) expect(files.search(name)[0].path).toBe('appearance/twk_f.sat')
  expect(files.search('Zabrak')[0].path).toBe('appearance/zab_m.sat')
  expect(files.search('Sullustan')[0].path).toBe('appearance/sul_f.sat')
})

test('top mip decoding preserves DXT colors, alpha and bounds on odd-size images', () => {
  for (const alpha of [false, true]) {
    const data = new Uint8ClampedArray(5 * 3 * 4)
    for (let i = 0; i < 15; i++) data.set([255, 0, 0, i % 2 ? 255 : 0], i * 4)
    const dds = encodeDds([{ data, width: 5, height: 3 }], alpha)
    const image = decodeDds(dds)
    expect([image.width, image.height]).toEqual([5, 3])
    expect([...image.rgba.slice(-4)]).toEqual([255, 0, 0, alpha ? 0 : 255])
    expect(image.rgba[7]).toBe(255)
    expect(() => decodeDds(dds.slice(0, -1))).toThrow(/Truncated/)
    expect(() => decodeDds(dds, 14)).toThrow(/Oversized/)
  }
})

declare global {
  interface Window { NpcLibrary: typeof import('../src/npc/treLibrary') }
}

test('palette decoding uses RGB channels only and rejects truncated or oversized color tables', () => {
  const data = new Uint8Array(32), view = new DataView(data.buffer)
  data.set(bytes('RIFF'))
  view.setUint32(4, 24, true)
  data.set(bytes('PAL data'), 8)
  view.setUint32(16, 12, true)
  view.setUint16(20, 0x300, true)
  view.setUint16(22, 2, true)
  data.set([0, 2, 4, 255, 250, 254, 255, 0], 24)
  expect(paletteColors(new Block(data))).toEqual(['#000204', '#fafeff'])
  expect(() => paletteColors(new Block(data.slice(0, -1)))).toThrow()
  view.setUint16(22, 257, true)
  expect(() => paletteColors(new Block(data))).toThrow()
})

const mesh = 'appearance/mesh/hinge.mgn', skeleton = 'appearance/skeleton/hinge.skt'
const model = 'appearance/hinge.sat', clothing = 'appearance/hinge_shirt.sat'

// An animated actor and a wearable can both be SATs and share a skeleton.
function hingeSat(actor: boolean) {
  return form('SMAT', form('0003',
    chunk('INFO', ints(1, 1), new Uint8Array([actor ? 1 : 0])),
    chunk('MSGN', strings([mesh])), chunk('SKTI', strings([skeleton, ''])),
    actor ? chunk('LATX', new Uint8Array([1, 0]), strings([skeleton, 'appearance/lat/hinge.lat']))
      : chunk('LATX', new Uint8Array([0, 0]))))
}

test('a game folder joins split archives and whole model searches exclude wearables and loose meshes', async ({ page }, info) => {
  const files = unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const folder = info.outputPath('game')
  await mkdir(folder, { recursive: true })
  await writeFile(resolve(folder, 'client.cfg'), 'Not a TRE')
  for (const file of await Promise.all([
    archive('appearance.tre', { [model]: hingeSat(true), [clothing]: hingeSat(false) }),
    archive('data_skeletal_mesh_00.tre', { [mesh]: files['hinge.mgn'] }),
    archive('skeleton.tre', { [skeleton]: files['hinge.skt'] }),
  ])) await writeFile(resolve(folder, file.name), new Uint8Array(await file.arrayBuffer()))

  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG game folder').setInputFiles(folder)
  await expect(library.getByText(/3 archives/)).toBeVisible()
  await expect(library.getByRole('button', { name: 'Whole models' })).toHaveAttribute('aria-pressed', 'true')
  const search = library.getByLabel('Search SWG files')
  const entry = (path: string) => library.getByRole('button').filter({ hasText: path })
  await search.fill('hinge')
  await expect(entry(model)).toBeVisible()
  for (const path of [mesh, clothing]) await expect(entry(path)).toHaveCount(0)
  await search.fill(mesh)
  await expect(entry(mesh)).toHaveCount(0)
  await library.getByRole('button', { name: 'Mesh parts' }).click()
  await search.fill('hinge')
  for (const path of [mesh, clothing]) await expect(entry(path)).toBeVisible()
  await expect(entry(model)).toHaveCount(0)
  await library.getByRole('button', { name: 'Whole models' }).click()
  await entry(model).click()
  await library.getByRole('button', { name: 'Open in editor' }).click()
  const report = page.getByRole('dialog', { name: 'Source files' })
  await expect(report.getByText('2 bones')).toBeVisible()
  await report.getByText(/Resolved files/).click()
  for (const path of [model, mesh, skeleton]) await expect(report.locator('li code').filter({ hasText: path })).toBeVisible()
})

test('a loose mesh cannot open until the missing skeleton archive is added', async ({ page }) => {
  const files = unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const inputFile = async (file: File) => ({
    name: file.name, mimeType: 'application/octet-stream', buffer: Buffer.from(await file.arrayBuffer()),
  })
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  const input = library.getByLabel('SWG archives')
  await input.setInputFiles(await inputFile(await archive('data_skeletal_mesh_00.tre', { [mesh]: files['hinge.mgn'] })))
  await expect(library.getByRole('button', { name: 'Whole models' })).toHaveAttribute('aria-pressed', 'true')
  await expect(library.getByRole('button', { name: /hinge\.mgn/ })).toHaveCount(0)
  const parts = library.getByRole('button', { name: 'Mesh parts' })
  await parts.click()
  const open = library.getByRole('button', { name: 'Open in editor' })
  await expect(library.getByRole('alert')).toContainText(skeleton)
  await expect(open).toBeDisabled()
  await input.setInputFiles(await inputFile(await archive('skeleton.tre', { [skeleton]: files['hinge.skt'] })))
  await expect(library.getByText(/2 archives/)).toBeVisible()
  await expect(parts).toHaveAttribute('aria-pressed', 'true')
  await expect(open).toBeEnabled()
  await open.click()
  const report = page.getByRole('dialog', { name: 'Source files' })
  await expect(report.getByText('2 bones')).toBeVisible()
  await expect(report.getByText('Missing shader shader/paint.sht')).toBeVisible()
  await report.getByRole('button', { name: 'Edit NPC' }).click()
  await expect(page.locator('.tree-name').getByText('Hinge', { exact: true })).toBeVisible()
})

// Optional integration coverage. Supply an installed client directory, never
// commit or copy its files. The browser reads only the selected TREs.
test('an original client folder opens Ackbar as one appearance with all three meshes', async ({ page }) => {
  const directory = process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!directory, 'Set NPC_ORIGINAL_TRE_DIR to a local original SWG client folder.')
  test.setTimeout(180000)
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG archives').setInputFiles(resolve(directory!,'data_skeletal_mesh_00.tre'))
  await expect(library.getByText('Only individual parts are linked')).toBeVisible()
  await expect(library.getByText(/Add data_other_00.tre/)).toBeVisible()
  await expect(library.getByRole('button',{name:'Open in editor'})).toHaveCount(0)
  await library.getByRole('button',{name:'Mesh parts'}).click()
  await library.getByLabel('Search SWG files').fill('appearance/mesh/ackbar_body_l1.mgn')
  await expect(library.getByRole('alert')).toContainText('appearance/skeleton/all_b.skt')
  await expect(library.getByRole('button',{name:'Open in editor'})).toBeDisabled()
  await library.getByLabel('SWG game folder').setInputFiles(resolve(directory!))
  await expect(library.getByRole('button',{name:'Whole models'})).toHaveAttribute('aria-pressed','true',{timeout:60000})
  await library.getByRole('button',{name:'Mounts'}).click()
  await library.getByLabel('Search SWG files').fill('appearance/kaadu.sat')
  await expect(library.getByRole('button',{name:'Open in editor'})).toBeEnabled()
  await library.getByRole('button',{name:'Creatures'}).click()
  await library.getByLabel('Search SWG files').fill('appearance/rancor.sat')
  await expect(library.getByRole('button',{name:'Open in editor'})).toBeEnabled()
  await library.getByRole('button',{name:'Whole models'}).click()
  await library.getByLabel('Search SWG files').fill('ackbar')
  await expect(library.getByRole('button', { name: 'Whole models' })).toHaveAttribute('aria-pressed', 'true')
  await expect(library.getByRole('button', { name: /\.(mgn|lmg)/i })).toHaveCount(0)
  await library.getByRole('button', { name: /appearance\/ackbar\.sat/i }).click()
  await library.getByRole('button', { name: 'Open in editor' }).click()
  const report = page.getByRole('dialog', { name: 'Source files' })
  await expect(report.getByText('3 meshes', { exact: true })).toBeVisible({ timeout: 30000 })
  await report.getByText(/Resolved files/).click()
  await expect(report.locator('li code').filter({ hasText: /\.skt$/ }).first()).toBeVisible()
  for (const stem of ['ackbar', 'ackbar_arms', 'ackbar_body'])
    await expect(report.getByText('appearance/mesh/' + stem + '_l0.mgn', { exact: true })).toBeVisible()
})

test('local client SAT, LMG and MGN resolve into textured skinned GLBs', async ({ page }) => {
  const directory = process.env.NPC_TRE_DIR
  test.skip(!directory, 'Set NPC_TRE_DIR to a local SWG client to exercise its archives.')
  test.setTimeout(180000)
  const result = await build({
    configFile: false, logLevel: 'silent',
    build: { write: false, lib: { entry: resolve('src/npc/treLibrary.ts'), name: 'NpcLibrary', formats: ['iife'] } },
  })
  const bundle = Array.isArray(result) ? result[0] : result
  if (!('output' in bundle)) throw Error('Missing test bundle')
  await page.setContent('<input type="file" multiple>')
  await page.addScriptTag({ content: bundle.output[0].code })
  const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
  await page.locator('input').setInputFiles(archives)
  const resultSet = await page.evaluate(async () => {
    const { indexTreFiles, npcGlb } = window.NpcLibrary
    const library = await indexTreFiles(document.querySelector('input')!.files!)
    const faces = ['hum_m','hum_f','zab_m','zab_f','twk_m','twk_f','sul_f'].map(id=>'appearance/'+id+'.sat')
    const samples = [...library.demos,
      ...library.search('object/mobile/shared_dressed_ackbar.iff', 1, 'models'),
      ...library.search('object/mobile/shared_dressed_stormtrooper_m.iff', 1, 'models')]
    for (const path of [...faces.filter(path=>!samples.some(s=>s.path===path)), 'appearance/mesh/protocol_droid.lmg', 'appearance/mesh/protocol_droid_l0.mgn']) {
      const entry = library.search(path).find(item => item.path === path)
      if (entry) samples.push(entry)
    }
    const reports = []
    for (const demo of samples) {
      try {
        const { glb, bones, meshes, textures, paths, warnings, levels, nativeInfo } = await npcGlb(library, demo)
        if (faces.includes(demo.path) && paths.some(p=>p.endsWith('.trt')) &&
          !nativeInfo?.some(line=>line.includes('texture layers') && line.includes('index_color_skin')))
          throw Error('Missing layered skin. ' + warnings.join(' '))
        if (!levels) throw Error('Missing detail count.')
        for (let detail = 1; detail < levels; ++detail) {
          const tier = await npcGlb(library, { ...demo, detail })
          if (tier.detail !== detail || tier.levels !== levels || !tier.bones || !tier.meshes)
            throw Error('Incomplete skeletal LOD ' + detail)
        }
        const data = await glb.arrayBuffer()
        const length = new DataView(data).getUint32(12, true)
        const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)))
        const root = json.nodes[json.scenes[0].nodes[0]]
        const valid = root.extras?.swgRig && root.extras?.swgNpcPath === (demo.sat ?? demo.path) &&
          json.skins.every((s: { joints: number[] }) => s.joints.length === bones) &&
          json.images?.length === textures && paths.includes(demo.path) && paths.every(library.has)
        const targets = json.meshes.flatMap((m: { extras?: { targetNames?: string[] } }) => m.extras?.targetNames ?? [])
        const palettes = json.materials.flatMap((m: { extras?: { swgPalette?: SwgPalette } }) => {
          const p = m.extras?.swgPalette
          return p ? [p.path + ':' + p.index + ':' + p.colors[p.index]] : []
        })
        const rodian = demo.path === 'appearance/rod_m.sat' && library.has('palette/pc_skin_rod.pal')
        if (rodian && (!palettes.includes('palette/pc_skin_rod.pal:0:#495526') || !paths.includes('palette/pc_skin_rod.pal')))
          throw Error('Missing default Rodian skin palette.')
        if (demo.path === 'appearance/cz_protocol_droid.sat' && json.materials.some((m: { alphaMode?: string }) => m.alphaMode === 'MASK'))
          throw Error('Incorrect alpha mask on an opaque CZ droid.')
        reports.push({ path: demo.path, levels, bones, meshes, textures, files: paths.length, blends: targets.length, tints: palettes.length, valid, warnings })
      } catch (error) {
        reports.push({ path: demo.path, error: String(error) })
      }
    }
    return { archives: library.archives.length, files: library.files, warnings: library.warnings, reports }
  })
  console.log(JSON.stringify(resultSet))
  expect(resultSet.reports.length).toBeGreaterThan(0)
  for (const report of resultSet.reports) {
    expect(report.error, report.path).toBeUndefined()
    expect(report.valid, report.path).toBe(true)
    expect(report.bones!, report.path).toBeGreaterThan(0)
    expect(report.textures!, report.path).toBeGreaterThan(0)
    if (/\/(?:rod_m|wke_m|hum_m|hum_f)\.sat$/.test(report.path))
      expect(report.blends!, report.path).toBeGreaterThan(0)
  }
})

test('pre-CU client search opens an editable rig in the actual SWG workspace', async ({ page }) => {
  const directory = process.env.NPC_TRE_DIR
  test.skip(!directory, 'Set NPC_TRE_DIR to the local pre-CU client.')
  const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG archives').setInputFiles(archives)
  await library.getByLabel('Search SWG files').fill('protocol droid')
  await library.getByRole('button', { name: /appearance\/protocol_droid\.sat/ }).click()
  await library.getByRole('button', { name: 'Open in editor' }).click()
  const report = page.getByRole('dialog', { name: 'Source files' })
  await expect(report).toBeVisible({ timeout: 15000 })
  await expect(report.getByText('39 bones')).toBeVisible()
  await expect(report.getByText('2 textures')).toBeVisible()
  await report.getByText(/Resolved files/).click()
  await expect(report.getByText('appearance/mesh/protocol_droid_l0.mgn')).toBeVisible()
  await expect(report.getByText(/DXT[135]/).first()).toBeVisible()
  await report.getByRole('button', { name: 'Edit NPC' }).click()
  await expect(page.locator('.tree-name').getByText('Protocol droid', { exact: true })).toBeVisible()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.tree-name').getByText('Protocol droid', { exact: true })).toHaveCount(0)
  expect(errors).toEqual([])
})

// A valid skinned GLB can still appear almost empty if specular masks
// become alpha cutouts. Compare the rendered pixels before and after Hide.
for (const [id, name] of [['cz_protocol_droid', 'Cz protocol droid'], ['rod_m', 'Rodian male'], ['bantha', 'Bantha']]) {
  test('pre-CU renders the full opaque surface of ' + id, async ({ page }, info) => {
    const directory = process.env.NPC_TRE_DIR
    test.skip(!directory, 'Set NPC_TRE_DIR to the local pre-CU client.')
    const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
    await page.goto('/')
    const library = page.getByRole('dialog', { name: 'SWG Studio' })
    await library.getByLabel('SWG archives').setInputFiles(archives)
    await library.getByLabel('Search SWG files').fill('appearance/' + id + '.sat')
    await library.getByText('appearance/' + id + '.sat', { exact: true }).click()
    await library.getByRole('button', { name: 'Open in editor' }).click()
    await page.getByRole('dialog', { name: 'Source files' }).getByRole('button', { name: 'Edit NPC' }).click()
    const canvas = page.getByLabel('3D viewport', { exact: true })
    const visible = await canvas.screenshot({ path: info.outputPath(id + '.png') })
    await page.getByRole('button', { name: 'Hide ' + name, exact: true }).click()
    await expect(page.getByRole('button', { name: 'Show ' + name, exact: true })).toBeVisible()
    const hidden = await canvas.screenshot()
    const coverage = await page.evaluate(async ([first, second]) => {
      const pixels = async (encoded: string) => {
        const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0))
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
        context.drawImage(image, 0, 0)
        return context.getImageData(0, 0, image.width, image.height).data
      }
      const a = await pixels(first), b = await pixels(second)
      let changed = 0
      for (let i = 0; i < a.length; i += 4) {
        if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) changed++
      }
      return 4 * changed / a.length
    }, [visible.toString('base64'), hidden.toString('base64')])
    console.log(id, 'viewport coverage', coverage)
    expect(coverage).toBeGreaterThan(.01)
    if (id === 'rod_m') {
      await page.getByRole('button', { name: 'Show ' + name, exact: true }).click()
      const material = page.locator('details.swg-events').filter({ hasText: 'shader/rod_m_body.sht' }).first()
      await material.locator('summary').first().click()
      await material.getByText('Native palette · index_color_skin').click()
      const original = material.getByRole('button', { name: 'Palette color 0 #495526', exact: true })
      const change = material.getByRole('button', { name: 'Palette color 1 #616e3b', exact: true })
      await expect(original).toHaveAttribute('aria-pressed', 'true')
      await change.click()
      await expect(change).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Control+z')
      await expect(original).toHaveAttribute('aria-pressed', 'true')
    }
  })
}
