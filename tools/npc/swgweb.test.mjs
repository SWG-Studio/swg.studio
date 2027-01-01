// Optional private integration test. Reads the owner's game archives through a
// browser file picker. No copies of game data, screenshots or login are needed.
import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { build, createServer } from 'vite'
import assert from 'node:assert/strict'
import test from 'node:test'
import { adapt, redactBuildPaths } from './stage-swgweb.mjs'
import { appendArchive, placeResident, studioGaits } from './swgweb-runtime.mjs'

test('staging strips local build directories without losing Bevy shader source references', () => {
  const path = 'C:\\Users\\Builder\\.cargo\\registry\\src\\example\\src\\shader.rs'
  const result = redactBuildPaths(Buffer.from(path)).toString()
  assert.equal(result.length, path.length)
  assert.doesNotMatch(result, /Users|Builder/)
  assert.ok(result.endsWith('example\\src\\shader.rs'))
})

test('only an exported SWG Tools rig uses its own motion filenames', () => {
  const path = 'object/mobile/shared_visitor.iff'
  assert.equal(studioGaits(path, 'appearance/skeleton/all_b.skt', 'appearance/lat/all_m.lat'), undefined)
  assert.deepEqual(studioGaits(path, 'appearance/skeleton/visitor.skt', 'appearance/lat/visitor.lat'),
    ['idle','walk','run'].map(id => 'appearance/animation/visitor_' + id + '.ans'))
})

test('mount keeps the selected base order, including discovery and TOC volumes', () => {
  const tre = new File([], 'npc.tre')
  const files = [new File([], 'base.toc'), new File([], 'base.tre')]
  const rows = [{ id: 0, kind: 'toc', priority: 14, sku: 1, order: 0 }]
  const result = appendArchive({ files, rows, policy: 'Profile' }, tre)
  assert.deepEqual(result.files, [...files, tre])
  assert.deepEqual(result.rows, [...rows, { id: 2, kind: 'tre', priority: 64, sku: 0, order: 65535 }])
  assert.deepEqual(appendArchive({ files, rows: [] }, tre).rows, [])
  assert.throws(() => appendArchive({ files: [tre], rows }, tre), /duplicate/)
  assert.throws(() => appendArchive({ files: Array(128), rows }, tre), /127/)
})

test('offline placement uses the new shared template and mirrors the player position once', () => {
  const npc = { path: 'object/mobile/shared_visitor.iff', name: 'Visitor' }
  const movement = { active: true, pose: { position: [-5, 6, 7], parentId: 0n, yaw: 0 },
    map: { groundHeight: () => 9 }, creatures: new Set(),
    receive(actor) { assert.deepEqual(actor.position, [5, 9, 10]); this.creatures.add(actor.id) } }
  let look
  placeResident(movement, { appearance: value => { look = value } }, npc)
  assert.equal(look.name, npc.name)
  assert.equal(look.npcStudioPath, npc.path)
  assert.equal(look.npc, true)
  assert.ok(movement.creatures.has(look.id))
  assert.throws(() => placeResident(movement, {}, { path: '../shared_npc.iff' }))
  assert.throws(() => placeResident({ ...movement, active: false }, {}, npc))
})

test('the staging tool refuses an unknown client revision', () => {
  for (const name of ['game.js', 'mounts.js', 'mobile.js', 'hud.js'])
    assert.throws(() => adapt(name, 'incompatible version'), /Unsupported Webclient/)
})

const folder = process.env.SWG_ARCHIVES
const channel = process.env.STUDIO_BROWSER || (existsSync(chromium.executablePath()) ? 'chromium' : process.platform === 'win32' ? 'msedge' : 'chrome')

test('a production build without SWGWeb explains how to enable it', { skip: !folder && !process.env.SWG_NO_CLIENT }, async t => {
  const result = await build({
    publicDir: false, logLevel: 'error',
    build: { write: false, rolldownOptions: { input: 'virtual:playtest' } },
    plugins: [{
      name: 'playtest-fixture',
      resolveId(id) { if (id === 'virtual:playtest') return id },
      load(id) {
        if (id === 'virtual:playtest') return [
          'import { createElement } from "react"',
          'import { createRoot } from "react-dom/client"',
          'import { Playtest } from "/src/npc/Playtest.tsx"',
          'createRoot(document.body).render(createElement(Playtest, { archive:new Blob(["example"]), name:"Visitor", path:"object/mobile/shared_visitor.iff" }))',
        ].join('\n')
      },
    }],
  })
  const browser = await chromium.launch({ channel })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const entry = result.output.find(chunk => chunk.isEntry)
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    const chunk = result.output.find(item => '/' + item.fileName === url.pathname)
    if (chunk) return route.fulfill({ contentType: 'text/javascript', body: chunk.code })
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<body><script type="module" src="/' + entry.fileName + '"></script></body>' })
    return route.fulfill({ status: 404 })
  })
  await page.goto('http://127.0.0.1/')
  await page.getByText('Set up SWGWeb').click()
  assert.equal(await page.getByRole('button', { name: /Test offline/ }).isDisabled(), true)
  assert.match(await page.locator('details').innerText(), /node tools\/npc\/stage-swgweb.mjs/)
})

test('real SWGWeb mounts an SWG Tools TRE and resolves its character', { skip: !folder, timeout: 240000 }, async t => {
  const files = (await readdir(folder)).filter(f => /[.]tre$/i.test(f)).map(f => resolve(folder, f))
  assert.ok(existsSync('public/swgweb/swg-studio.json'), 'Stage the Webclient first')
  const server = await createServer({ cacheDir: 'node_modules/.vite-swgweb', server: { host: '127.0.0.1', port: 5242, open: false, watch: null } })
  t.after(() => server.close())
  await server.listen()
  const origin = new URL(server.resolvedUrls.local[0]).origin
  const browser = await chromium.launch({ channel })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const page = await context.newPage()
  context.on('page', tab => tab.on('pageerror', e => console.warn(e.message.slice(0, 250))))
  const fixture = await server.transformIndexHtml('/npc-test.html', `<!doctype html><html><head></head><body>
  <script type="module">
    import { buildTre } from '/src/tre.ts'
    import { npcReferenceFiles, characterFiles } from '/src/swgCharacter.ts'
    import { Vector3, Quaternion } from 'three'
    import { Playtest } from '/src/npc/Playtest.tsx'
    import { createElement } from 'react'
    import { createRoot } from 'react-dom/client'
    const name = 'Local Visitor', path = 'object/mobile/shared_visitor.iff'
    const generated = characterFiles({
      height: 1, joints: [{name:'root', parent:-1, position:new Vector3(), rotation:new Quaternion()}],
      motions: ['idle','walk','run'].map((id, speed) => ({id, speed, loop:true, frames:2,
        positions:[new Float32Array(9)], rotations:[new Float32Array([0,0,0,1,0,0,0,1,0,0,0,1])]})),
      surfaces: [{indices:[0,1,2], positions:[0,0,0,1,0,0,0,1,0], normals:[0,0,1,0,0,1,0,0,1],
        joints:Array(12).fill(0), weights:[1,0,0,0,1,0,0,0,1,0,0,0], uvs:[0,0,1,0,0,1], cutout:false,
        image:[4,2,1].map(width=>({width, height:width, data:new Uint8ClampedArray(width*width*4).fill(255)}))}],
    },'test_rig','Generated Rig')
    const { blob } = await buildTre({...generated, ...npcReferenceFiles('visitor', name, 'appearance/hum_m.sat')})
    createRoot(document.body).render(createElement(Playtest, { name, archive: blob, path }))
  </script></body></html>`)
  await page.route(origin + '/npc-test.html', route => route.fulfill({ contentType: 'text/html', body: fixture }))
  await page.goto(origin + '/npc-test.html')
  const popup = page.waitForEvent('popup')
  await page.getByRole('button', { name: /Test offline/ }).click()
  const client = await popup
  client.on('console', message => { if (message.type() === 'error') console.warn(message.text().slice(0, 340)) })
  await client.waitForFunction(() => document.querySelector('#offline-note')?.textContent.includes('received'))
  await client.evaluate(async () => {
    const { Reader } = await import('/swgweb/reader.js')
    const mount = Reader.prototype.mount
    Reader.prototype.mount = function (files, recipe, opts) {
      globalThis.testNpcFiles = files
      globalThis.testNpcRecipe = recipe
      return mount.call(this, files, recipe, opts)
    }
  })
  await client.locator('#files').setInputFiles(files)
  await client.waitForFunction(() => ['Game files ready', 'Check game files'].includes(document.querySelector('#data-label').textContent))
  assert.equal(await client.locator('#entry-error').innerText(), '')
  assert.match(await page.getByRole('status').textContent(), /mounted/)
  const status = await client.evaluate(async () => {
    // Use the actual worker and decoder, independent of GPU support.
    const { Reader } = await import('/swgweb/reader.js')
    const reader = new Reader()
    const files = globalThis.testNpcFiles
    const mounted = await reader.mount(files, globalThis.testNpcRecipe, { game: true })
    if (mounted.error) throw Error(mounted.error)
    const { actor, error } = await reader.appearance({ npc: true, templateCrc: 0, name: 'Local Visitor',
      npcStudioPath: 'object/mobile/shared_visitor.iff', height: 1, equipment: [] })
    if (error) throw Error(error)
    const rig = await reader.appearance({ npc: true, templateCrc: 0, name: 'Generated Rig',
      npcStudioPath: 'object/mobile/shared_test_rig.iff', height: 1, equipment: [] })
    if (rig.error) throw Error('Generated rig failed. ' + rig.error)
    return { name: actor.displayName, parts: actor.parts.length, animation: actor.samples.byteLength,
      generated: rig.actor.parts.length, samples: rig.actor.samples.byteLength }
  })
  assert.equal(status.name, 'Local Visitor')
  assert.ok(status.parts > 0 && status.animation > 0)
  assert.ok(status.generated > 0 && status.samples > 0)
  console.log('Loaded actor', status)
  if (process.env.SWG_RENDER !== '1') return
  await enterPlanet(page,client)
})

async function enterPlanet(page, client) {
  assert.ok(await client.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter())), 'WebGPU is unavailable')
  await client.locator('#offline').click()
  await client.waitForFunction(() => document.body.dataset.screen === 'creator' || document.getElementById('entry-error')?.textContent, null, { timeout: 75000 })
  assert.equal(await client.locator('#entry-error').textContent(), '')
  await client.locator('#character-name').fill('Tester')
  await client.locator('#create').click()
  console.log('Entering the offline planet')
  await client.waitForFunction(() => document.body.dataset.screen === 'game' || document.getElementById('entry-error')?.textContent || document.getElementById('edit-error')?.textContent, null, { timeout: 110000 })
  assert.equal(await client.locator('#entry-error').textContent(), '')
  assert.equal(await client.locator('#edit-error').textContent(), '')
  await page.waitForFunction(() => /loaded in the offline scene|appearance failed/i.test(document.body.textContent), null, { timeout: 130000 })
  assert.match(await page.locator('.npc-playtest [role=status]').textContent(), /loaded in the offline scene/)
}

// Exercise the actual packaged UI and a complete rebuilt actor in addition to
// the small independent fixture. Both directories are selected by the owner.
const source = process.env.NPC_TRE_DIR, port = Number(process.env.NPC_TEST_PORT)
test('a recolored and rebuilt Rodian enters the offline world from Pack NPC', {
  skip: !source || !folder || !port || process.env.SWG_RENDER !== '1', timeout: 250000,
}, async t => {
  assert.ok(Number.isSafeInteger(port) && port > 0 && port <= 65535)
  const origin = 'http://127.0.0.1:' + port
  const browser = await chromium.launch({channel})
  t.after(() => browser.close())
  const context = await browser.newContext({viewport:{width:1400,height:900}})
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const page = await context.newPage()
  const archives = async dir => (await readdir(dir)).filter(f => /[.]tre$/i.test(f)).map(f => resolve(dir, f))
  const button = name => page.getByRole('button', {name, exact:true})
  await page.goto(origin)
  await page.getByLabel('SWG archives').setInputFiles(await archives(source))
  await page.getByLabel('Search SWG files').fill('appearance/rod_m.sat')
  await page.locator('.npc-results button').filter({hasText:'appearance/rod_m.sat'}).click()
  await button('Open in editor').click()
  assert.match(await page.locator('.npc-report').innerText(), /appearance\/rod_m\.sat/)
  await button('Edit NPC').click()
  const body = page.locator('details.swg-events').filter({hasText:'shader/rod_m_body.sht'}).first()
  await body.locator('summary').first().click()
  await body.getByText('Native palette · index_color_skin').click()
  await body.getByRole('button', {name:'Palette color 1 #616e3b', exact:true}).click()
  await button('Pack NPC').click()
  await page.getByLabel('Appearance', {exact:true}).selectOption('edit')
  await page.getByLabel('Name in the game').fill('Outpost Guide')
  await button('Build install kit').click()
  await page.getByText('object/mobile/shared_npc_outpost_guide.iff', {exact:true}).waitFor()
  const popup = page.waitForEvent('popup')
  await button('Test offline in SWGWeb').click()
  const client = await popup
  await client.waitForFunction(() => document.querySelector('#offline-note')?.textContent.includes('received'))
  await client.locator('#files').setInputFiles(await archives(folder))
  await client.waitForFunction(() => ['Game files ready', 'Check game files'].includes(document.querySelector('#data-label').textContent))
  assert.equal(await client.locator('#entry-error').innerText(), '')
  await enterPlanet(page,client)
})
