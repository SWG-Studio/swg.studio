import { expect, test, type Page } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { readTre, treFile } from '../src/tre'
import { registryPath } from '../src/npc/package'

const button = (page:Page, name:string) => page.getByRole('button', { name, exact: true })
async function collect(page:Page, action:string) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout:30000 }), button(page, action).click()])
  return readFile(await download.path())
}
test('library starts empty, handles bad archives and fits a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 })
  const models:string[] = []
  page.on('request', request => { if (/\/demo\/|\.glb($|\?)/i.test(request.url())) models.push(request.url()) })
  await page.goto('/')
  const library = page.getByRole('dialog', { name: 'SWG Studio' })
  await expect(library.getByRole('heading')).toHaveText('Open or create a game asset')
  await expect(library.locator('input[type=file]:visible')).toHaveCount(0)
  expect(await library.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await library.getByLabel('SWG archives').setInputFiles({
    name: 'invalid.tre', mimeType: 'application/octet-stream', buffer: Buffer.from('Not an archive'),
  })
  await expect(library.getByRole('alert')).toBeVisible()
  await button(page, 'Open empty editor').click()
  await expect(library).toHaveCount(0)
  await expect(page.locator('.tree-name')).toHaveCount(2)
  expect(models).toEqual([])
})

test('only SWG authoring is offered in the editor and action search', async ({page}) => {
  await page.goto('/')
  await button(page, 'Open empty editor').click()
  await expect(page.getByRole('group',{name:'Workspace',exact:true})).toHaveCount(0)
  await expect(button(page,'Model from parts')).toBeVisible()
  await button(page,'Search actions').click()
  await expect(page.getByText('Pack static asset',{exact:true})).toBeVisible()
  await expect(page.getByText(/Live output|Avatar Rigging|Render movie|Illustrated 3D Avatar|Open layered PSD/)).toHaveCount(0)
})

test('an authored SWG rig produces a client kit and a skinned animated GLB', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Open a project or model').setInputFiles('tests/fixtures/hinge.zip')
  await expect(page.locator('.tree-name').getByText('hinge', { exact: true })).toBeVisible()
  await button(page, 'Pack NPC').click()
  await page.getByLabel('Name in the game').fill('Hinge Test')
  const kit = unzipSync(await collect(page, 'Build install kit'))
  expect(Object.keys(kit)).toContain('Install-Npc.ps1')
  expect(new TextDecoder().decode(kit['VALIDATION.txt'])).toMatch(/Verified \d+ TRE 0005 entries/)
  const tre = await readTre(new Blob([new Uint8Array(kit['studio_npc_hinge_test.tre'])]))
  const files = tre.entries.map(e => e.path)
  expect(files).toContain('object/mobile/shared_npc_hinge_test.iff')
  for (const ext of ['.mgn', '.skt', '.sat', '_idle.ans', '_walk.ans', '_run.ans'])
    expect(files.some(p => p.endsWith(ext)), ext).toBe(true)
  await button(page, 'Export another way').click()
  await page.getByRole('radio', {name:/GLB, no TRE/}).click()
  const glb = await collect(page, 'Save GLB')
  expect(glb.toString('ascii', 0, 4)).toBe('glTF')
  const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
  expect(json.skins[0].joints.length).toBeGreaterThanOrEqual(2)
  expect(json.animations.map((a:{name:string}) => a.name)).toEqual(expect.arrayContaining(['idle','walk','run']))
})

test('a local client can use a native reference, swap a DDS and rebuild an edited NPC', async ({ page }) => {
  const directory = process.env.NPC_TRE_DIR
  test.skip(!directory, 'Set NPC_TRE_DIR to the Pre-CU client directory.')
  test.setTimeout(180000)
  const archives = (await readdir(directory!)).filter(f => /\.tre$/i.test(f)).map(f => resolve(directory!, f))
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles(archives)
  await page.getByLabel('Search SWG files').fill('appearance/rod_m.sat')
  await page.locator('.npc-results button').filter({ hasText:'appearance/rod_m.sat' }).click()
  await button(page, 'Open in editor').click()
  await expect(page.getByText('25 shapes', {exact:true})).toBeVisible()
  const raw = await collect(page, 'Save base rig · GLB')
  const data = JSON.parse(raw.toString('utf8', 20, 20 + raw.readUInt32LE(12)))
  expect(data.meshes.some((m: {extras?:{targetNames?:string[]}}) => m.extras?.targetNames?.length)).toBeTruthy()
  expect(data.images.length).toBeGreaterThan(0)
  expect(data.skins[0].joints.length).toBe(50)
  const originals = unzipSync(await collect(page, 'Save original files · ZIP'))
  expect(Object.keys(originals).some(p => p.endsWith('.pal'))).toBeTruthy()
  await button(page, 'Edit NPC').click()
  await page.locator('.swg-events').filter({hasText:'Native palette'}).first().locator('summary').first().click()
  await page.getByText(/Native palette ·/).first().click()
  const tint = page.getByRole('button', {name:/Palette color 12 /}).first()
  await tint.click()
  await expect(tint).toHaveAttribute('aria-pressed','true')
  await button(page,'Pack NPC').click()
  const appearance = page.getByLabel('Appearance', {exact:true})
  await expect(appearance).toHaveValue('paint')
  await appearance.selectOption('reference')
  await page.getByLabel('Include the linked client').check()
  const reference = unzipSync(await collect(page, 'Build install kit'))
  const archive = Object.keys(reference).find(p => p.endsWith('.tre'))!
  const refTre = await readTre(new Blob([new Uint8Array(reference[archive])]))
  expect(refTre.entries.map(e => e.path)).toContain(registryPath)
  expect(refTre.entries.some(e => e.path.endsWith('.mgn'))).toBe(false)
  await button(page, 'Export another way').click()
  await appearance.selectOption('reskin')
  const texture = await collect(page, 'Save original DDS')
  texture[140] ^= 1
  await page.getByLabel('Replacement DDS').setInputFiles({ name: 'paint.dds', mimeType: 'image/vnd-ms.dds', buffer: texture })
  const reskin = unzipSync(await collect(page, 'Build install kit'))
  const skinTre = await readTre(new Blob([new Uint8Array(reskin[archive])]))
  const dds = skinTre.entries.find(e => e.path.endsWith('_skin.dds'))!
  expect(Buffer.compare(await treFile(skinTre, dds), texture)).toBe(0)
  await button(page, 'Export another way').click()
  await appearance.selectOption('edit')
  const rebuilt = unzipSync(await collect(page, 'Build install kit'))
  const newTre = await readTre(new Blob([new Uint8Array(rebuilt[archive])]))
  expect(newTre.entries.some(e => e.path.endsWith('_idle.ans'))).toBeTruthy()
})
