import { test, expect, type Page } from '@playwright/test'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { chunk, form, ints, join, strings } from '../src/swg'
import { Block, buildSwgSkin } from '../src/swgImport'
import { buildTre } from '../src/tre'
import { actorKinds, isGarment } from '../src/npc/kinds'
import { outfitCdf, readOutfit, readOutfitTemplate } from '../src/npc/outfit'
import { indexTreFiles } from '../src/npc/treLibrary'

const mobile = 'object/mobile/shared_dressed_guard.iff'
const sat = 'appearance/soldier.sat'
const cdf = 'clientdata/npc/client_shared_npc_armor_s01.cdf'
const file = (name: string) => chunk('MESH', strings([name]))
const outfit = (...wear: Uint8Array[]) => form('CLDF', form('0000', ...wear))
const field = (key: string, value: string) => chunk('XXXX', strings([key]), new Uint8Array([1]), strings([value]))
const template = form('SCOT', form('STOT', form('SHOT', form('0010',
  field('appearanceFilename', sat), field('clientDataFile', cdf)))))
const library = async (bytes: Uint8Array) => {
  const body = form('SMAT', form('0003', chunk('INFO', ints(1, 1), new Uint8Array([1])),
    chunk('SKTI', strings(['appearance/skeleton/all_b.skt', ''])),
    chunk('MSGN', strings(['appearance/mesh/soldier.lmg']))))
  const tre = await buildTre({ [mobile]: template, [sat]: body, [cdf]: bytes })
  return indexTreFiles([new File([tre.blob], 'guard.tre')])
}

test('a dressed mobile uses the explicit SAT and ordered WEAR entries, including multi-mesh clothing', async () => {
  const paths = ['chest', 'sleeve_r', 'sleeve_l'].map(part => 'appearance/mesh/' + part + '.lmg')
  const files = await library(outfit(
    chunk('CSND', strings(['hit', 'sound/guard.snd'])),
    form('WEAR', file(paths[0]), chunk('WCSI', strings(['/private/index_color_1']), ints(6))),
    form('WEAR', file(paths[1].toUpperCase().replaceAll('/', '\\')), file(paths[2]))))
  expect(await readOutfitTemplate(files, mobile)).toEqual({ sat, cdf })
  expect(files.search(mobile, 1, 'models')[0]).toMatchObject({ path: mobile, sat, cdf, kind: 'npc' })
  expect(await readOutfit(files, cdf)).toEqual(paths)
})

test('native CDF contains distinct wearable generators, in order, with no inherited client effects', async () => {
  const coat = 'appearance/mesh/coat_m.lmg', gloves = 'appearance/mesh/gloves_m.mgn'
  const bytes = outfitCdf([coat, gloves, coat.toUpperCase()])
  expect(bytes).toEqual(outfit(form('WEAR', file(coat)), form('WEAR', file(gloves))))
  expect(await readOutfit(await library(bytes), cdf)).toEqual([coat, gloves])
  for (const invalid of [[], [sat], ['appearance/mesh/../coat.lmg'], [coat + '\0'], Array(33).fill(coat)])
    expect(() => outfitCdf(invalid)).toThrow()
})

test('outfit parser ignores sounds and rejects malformed or excessive mesh references', async () => {
  expect(await readOutfit(await library(outfit(chunk('CSND', strings(['test.lmg'])))), cdf)).toEqual([])
  for (const payload of [
    file('appearance/mesh/../bad.lmg'), file('appearance/mesh/file.iff'),
    chunk('MESH', new TextEncoder().encode('appearance/mesh/truncated.lmg')),
    join(...Array.from({ length: 33 }, () => file('appearance/mesh/more.lmg'))),
  ]) {
    await expect(readOutfit(await library(outfit(form('WEAR', payload))), cdf)).rejects.toThrow(/mesh|outfit/i)
  }
})

test('native actor categories use the rig and the species, with garments kept separate', () => {
  const kinds = (name: string, rig: string) => actorKinds('appearance/' + name + '.sat',
    new Block(chunk('SKTI', strings(['appearance/skeleton/' + rig + '.skt', '']))))
  expect(kinds('ackbar', 'all_b')).toEqual([])
  expect(kinds('ra7', 'protocol_droid')).toEqual([])
  expect(kinds('pv_speeder_bike', 'pv_speeder_bike')).toEqual(['mounts'])
  expect(kinds('kaadu_hue', 'kaadu')).toEqual(['mounts', 'creatures'])
  expect(kinds('mawgax', 'kaadu')).toEqual(['creatures'])
  expect(isGarment('appearance/ith_goggles_s01_f.sat')).toBe(true)
  expect(isGarment('appearance/mesh/armor_marine_chest_plate_m.lmg')).toBe(true)
  expect(isGarment('appearance/mesh/ackbar_arms.lmg')).toBe(false)
})

function shorts(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 2)
  values.forEach((value, i) => bytes.writeInt16LE(value, 2 * i))
  return bytes
}

test('armor only occludes lower layers by zone name, including partial and whole mesh rejection', async () => {
  const files = unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const sk = new Block(files['hinge.skt']).one('SLOD').one('0000').one('SKTM').one('0002')
  const source = new Block(files['hinge.mgn']).one('SKMG').one('0004')
  const part = source.one('PSDT'), tris = part.one('PRIM').one('ITL ')
  const fields = (b: Block, names: string[]) => names.map(name => chunk(name, b.one(name).data))
  const layer = (level: number, coverage: number[], reverse = false) => {
    const info = chunk('INFO', source.one('INFO').data.subarray(0, 36), shorts(2, 2, coverage.length, level))
    const zones = chunk('OZN ', strings(reverse ? ['chest', 'arm'] : ['arm', 'chest']))
    // Four triangles have no zone, four need just arm, and four need arm AND chest.
    const triangles = Array.from({ length: 12 }, (_, i) =>
      join(shorts(i % 3 - 1), tris.data.subarray(4 + 12 * i, 16 + 12 * i)))
    const surface = form('PSDT', ...fields(part, ['NAME', 'PIDX', 'NIDX', 'TXCI']),
      form('TCSF', part.one('TCSF').data), form('PRIM', chunk('INFO', ints(1)), chunk('OITL', ints(12), ...triangles)))
    return new Block(join(info, ...fields(source, ['SKTM', 'XFNM', 'POSN', 'TWHD', 'TWDT', 'NORM']),
      zones, chunk('FOZC', shorts(2, 0, 1)), chunk('OZC ', shorts(1, 0, 2, 0, 1)),
      chunk('ZTO ', shorts(...coverage)), surface))
  }
  function render(meshes: Block[], cull = true) {
    const { surfaces } = buildSwgSkin([{ sk, attach: '' }], meshes, () => true, new Set(), cull)
    for (const surface of surfaces) expect(surface.skeleton).toBe(surfaces[0].skeleton)
    return surfaces.map(s => s.geometry.index!.count / 3)
  }
  const body = layer(0, []), sleeve = layer(1, [1], true), vest = layer(1, [1])
  expect(render([body, sleeve], false)).toEqual([12, 12])
  expect(render([body, sleeve])).toEqual([8, 12])
  expect(render([sleeve, body, vest])).toEqual([12, 12])
  expect(() => render([body, layer(1, [2])])).toThrow()
})

async function packOutfit(page: Page, base: string, generators: string[]) {
  await page.getByRole('dialog', { name: 'Source files' }).getByRole('button', { name: 'Pack NPC' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: 'New TRE' }).click()
  await expect(dialog.getByLabel('Appearance')).toHaveValue('reference')
  await dialog.getByLabel('File name').fill('test_outfit')
  const saving = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save TRE' }).click()
  const download = await saving
  const archive = new File([new Uint8Array(await readFile(await download.path()))], download.suggestedFilename())
  const files = await indexTreFiles([archive])
  const name = 'clientdata/npc/studio_test_outfit.cdf'
  expect(await readOutfitTemplate(files, 'object/mobile/shared_test_outfit.iff')).toEqual({ sat: base, cdf: name })
  expect(await readOutfit(files, name)).toEqual(generators)
  expect(files.has(base)).toBe(false)
  for (const path of generators) expect(files.has(path)).toBe(false)
}

async function openWardrobeFixture(page: Page, dressed = false) {
  const files = unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const skt = 'appearance/skeleton/hinge.skt', other = 'appearance/skeleton/other.skt'
  const shirt = 'appearance/mesh/shirt_s01_m.lmg', cuff = 'appearance/mesh/cuff.mgn'
  const coat = 'appearance/mesh/coat_test.lmg'
  const actor = sat
  const model = (paths: string[], skeleton = skt, primary = false) => form('SMAT', form('0003',
    chunk('INFO', ints(paths.length, 1), new Uint8Array([Number(primary)])),
    chunk('MSGN', strings(paths)), chunk('SKTI', strings([skeleton, '']))))
  const lod = (path: string) => form('MLOD', form('0000', chunk('INFO', shorts(1)), chunk('NAME', strings([path]))))
  const tre = await buildTre({
    [actor]: model(['appearance/mesh/hinge.mgn'], skt, true),
    ...(dressed ? {
      [mobile]: template, [cdf]: outfit(form('WEAR', file(coat), file(cuff), chunk('WCSI', strings(['/private/index_color_1']), ints(3)))),
    } : {}),
    [skt]: files['hinge.skt'], [other]: files['hinge.skt'], 'appearance/mesh/hinge.mgn': files['hinge.mgn'],
    'appearance/shirt_s01_m.sat': model([shirt, cuff]), [shirt]: lod('appearance/mesh/shirt_s01_m_l0.mgn'),
    'appearance/mesh/shirt_s01_m_l0.mgn': files['hinge.mgn'], [cuff]: files['hinge.mgn'],
    [coat]: lod('appearance/mesh/coat_test_l0.mgn'), 'appearance/mesh/coat_test_l0.mgn': files['hinge.mgn'],
    'appearance/helmet_test.sat': model([cuff], other),
    'appearance/pants_missing.sat': model(['appearance/mesh/missing.lmg']),
  })
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG archives').setInputFiles({
    name: 'dress.tre', mimeType: 'application/octet-stream', buffer: Buffer.from(await tre.blob.arrayBuffer()),
  })
  await library.getByLabel('Search SWG files').fill(dressed ? mobile : actor)
  await library.getByRole('button', { name: dressed ? 'Edit outfit' : 'Build outfit' }).click()
  return { library, actor, shirt, cuff, coat }
}

test('edit a multi-mesh outfit without reapplying the old CDF or saving an empty outfit', async ({ page }) => {
  const { library, actor, shirt, cuff } = await openWardrobeFixture(page, true)
  const panel = library.getByRole('region', { name: 'Edit outfit' })
  await expect(panel).toContainText('Original dye and effect overrides are left out.')
  const rows = panel.getByRole('group', { name: 'Selected pieces' }).getByRole('button')
  await expect(rows).toHaveText(['Coat test', 'Cuff'])
  await rows.first().click()
  await rows.first().click()
  const open = panel.getByRole('button', { name: 'Open dressed model' })
  await expect(open).toBeDisabled()
  await panel.getByLabel('Search wardrobe').fill('shirt')
  await panel.getByRole('button').filter({ hasText: 'appearance/shirt_s01_m.sat' }).click()
  await expect(panel.getByRole('status')).toHaveText('2 of 32 outfit meshes')
  await open.click()
  const source = page.getByRole('dialog', { name: 'Source files' })
  await expect(source.getByText('3 meshes', { exact: true })).toBeVisible()
  await expect(source).not.toContainText(cdf)
  await packOutfit(page, actor, [shirt, cuff])
})

test('build a new outfit from garment appearances and loose LMGs, rejecting missing and incompatible pieces', async ({ page }) => {
  const { library, actor, shirt, cuff, coat } = await openWardrobeFixture(page)
  const panel = library.getByRole('region', { name: 'Build an outfit' })
  const add = async (path: string) => {
    await panel.getByLabel('Search wardrobe').fill(path)
    await panel.getByRole('button').filter({ hasText: path }).click()
  }
  const open = panel.getByRole('button', { name: 'Open dressed model' })
  await expect(open).toBeDisabled()
  await add('appearance/pants_missing.sat')
  await expect(panel.getByRole('alert')).toContainText('missing.lmg')
  await add('appearance/helmet_test.sat')
  await expect(panel.getByRole('alert')).toContainText('other.skt')
  await expect(open).toBeDisabled()
  await add('appearance/shirt_s01_m.sat')
  await expect(panel.getByRole('status')).toHaveText('2 of 32 outfit meshes')
  await add(coat)
  await expect(panel.getByRole('status')).toHaveText('3 of 32 outfit meshes')
  await panel.getByRole('button', { name: /Remove coat/i }).click()
  await expect(panel.getByRole('status')).toHaveText('2 of 32 outfit meshes')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await open.click()
  const source = page.getByRole('dialog', { name: 'Source files' })
  await expect(source.getByText('3 meshes', { exact: true })).toBeVisible()
  await source.getByText(/Resolved files/).click()
  for (const path of [actor, shirt, cuff]) await expect(source.locator('li code').filter({ hasText: path })).toBeVisible()
  await expect(source.locator('li code').filter({ hasText: coat })).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await packOutfit(page, actor, [shirt, cuff])
})

test('edit an installed Pre-CU outfit and save the remaining pieces in order with the new garment', async ({ page }) => {
  const directory = process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!directory, 'Set NPC_ORIGINAL_TRE_DIR to the original Pre-CU TRE directory.')
  test.setTimeout(180000)
  const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG archives').setInputFiles(archives)
  await library.getByLabel('Search SWG files').fill('object/mobile/shared_dressed_ackbar.iff')
  await library.getByRole('button', { name: 'Edit outfit' }).click()
  const selected = library.getByRole('group', { name: 'Selected pieces' }).getByRole('button')
  await expect(selected).toHaveText(['Armor marine chest plate m', 'Shirt s27 m', 'Pants s05 m', 'Shoes s03 m'])
  await library.getByLabel('Search wardrobe').fill('appearance/shirt_s27_m.sat')
  const shirt = library.getByRole('button').filter({ hasText: 'appearance/shirt_s27_m.sat' })
  await expect(shirt).toHaveAttribute('aria-pressed', 'true')
  await shirt.click()
  await library.getByLabel('Search wardrobe').fill('appearance/vest_s01_m.sat')
  await library.getByRole('button').filter({ hasText: 'appearance/vest_s01_m.sat' }).click()
  await expect(selected).toHaveText(['Armor marine chest plate m', 'Pants s05 m', 'Shoes s03 m', 'Vest s01 m'])
  await library.getByRole('button', { name: 'Open dressed model' }).click()
  const report = page.getByRole('dialog', { name: 'Source files' })
  await expect(report.getByText('7 meshes', { exact: true })).toBeVisible({ timeout: 30000 })
  await report.getByText(/Resolved files/).click()
  await expect(report.locator('li code').filter({ hasText: 'shirt_s27_m' })).toHaveCount(0)
  const pieces = ['armor_marine_chest_plate_m', 'pants_s05_m', 'shoes_s03_m', 'vest_s01_m']
  await packOutfit(page, 'appearance/ackbar.sat', pieces.map(piece => 'appearance/mesh/' + piece + '.lmg'))
})

test('a custom outfit reproduces the installed Pre-CU clothing geometry and saves ordered client references', async ({ page }) => {
  const directory = process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!directory, 'Set NPC_ORIGINAL_TRE_DIR to the original Pre-CU TRE directory.')
  test.setTimeout(180000)
  const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG archives').setInputFiles(archives)
  const base = 'appearance/ackbar.sat'
  await library.getByLabel('Search SWG files').fill(base)
  await library.getByRole('button').filter({ hasText: base }).click()
  await library.getByRole('button', { name: 'Build outfit' }).click()
  const pieces = ['armor_marine_chest_plate_m', 'shirt_s27_m', 'pants_s05_m', 'shoes_s03_m']
  for (const piece of pieces) {
    const name = 'appearance/' + piece + '.sat'
    await library.getByLabel('Search wardrobe').fill(name)
    const add = library.getByRole('button').filter({ hasText: name })
    await add.click()
    await expect(add).toHaveAttribute('aria-pressed', 'true')
  }
  await library.getByRole('button', { name: 'Open dressed model' }).click()
  const report = page.getByRole('dialog', { name: 'Source files' })
  await expect(report.getByText('3,774 triangles', { exact: true })).toBeVisible({ timeout: 30000 })
  await packOutfit(page, base, pieces.map(piece => 'appearance/mesh/' + piece + '.lmg'))
})

for (const [name, base, generators, bones, triangles] of [
  ['ackbar', 'ackbar', 7, 50, '3,774'], ['stormtrooper_m', 'hum_m', 14, 53, '3,480'],
] as const) test('original dressed ' + name + ' loads the outfit on a single rig and culls covered triangles', async ({ page }) => {
  const directory = process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!directory, 'Set NPC_ORIGINAL_TRE_DIR to the original Pre-CU TRE directory.')
  test.setTimeout(180000)
  const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await library.getByLabel('SWG archives').setInputFiles(archives)
  const path = 'object/mobile/shared_dressed_' + name + '.iff'
  await library.getByLabel('Search SWG files').fill(path)
  await library.getByRole('button').filter({ hasText: path }).click()
  await library.getByRole('button', { name: 'Open in editor' }).click()
  const source = page.getByRole('dialog', { name: 'Source files' })
  await expect(source).toBeVisible({ timeout: 30000 })
  for (const expected of [generators + ' meshes', bones + ' bones', triangles + ' triangles'])
    await expect(source.getByText(expected, { exact: true })).toBeVisible()
  await source.getByText(/Resolved files/).click()
  for (const expected of [path, 'appearance/' + base + '.sat', 'clientdata/npc/client_shared_npc_dressed_' + name + '.cdf'])
    await expect(source.locator('li code').filter({ hasText: expected })).toBeVisible()
})
