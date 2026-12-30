import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createServices } from './services.mjs'

const MiB = 1024 * 1024
const file = Buffer.from([103, 108, 84, 70, 0, 10, 13, 255])

test('SWG desktop services reject unrelated generator requests', async () => {
  const {handle} = createServices()
  for(const service of ['meshy','local','hyper3d']) await assert.rejects(handle({service}), /Unknown request/)
})

test('loopback agent starts on demand, checks the editor session and transfers binary commands', { timeout: 10000 }, async t => {
  const services = createServices({ port: 0 })
  t.after(services.close)
  const editor = { service: 'editor', action: 'open' }
  await assert.rejects(services.handle(editor))
  const { base } = await services.handle({ service: 'start' })
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/agent\/$/)
  assert.equal((await services.handle({ service: 'start' })).base, base)
  assert.equal((await services.handle(editor)).status, 401)
  const headers = { Authorization: 'Bearer ' + 'a'.repeat(64), 'Content-Type': 'application/json' }
  const post = (action, data) => services.handle({ ...editor, action, headers }, data)
  await assert.rejects(post('../unknown'))
  const { key, session } = JSON.parse((await post('open')).body)
  assert.equal((await post('file')).status, 409)
  headers['X-Studio-Session'] = session
  const poll = post('poll')
  const imported = fetch(base + key + '/import_model', { method: 'POST', body: file })
  const { command } = JSON.parse((await poll).body)
  assert.equal(command.tool, 'import_model')
  headers['X-Studio-Command'] = command.id
  assert.deepEqual((await post('file')).body, file)
  await post('result', Buffer.from('{"result":{"ok":true}}'))
  assert.deepEqual(await (await imported).json(), { ok: true })
  const waiting = post('poll')
  await post('close')
  assert.ok([200, 410].includes((await waiting).status))
  assert.equal((await post('poll')).status, 410)
})

// A pipe can split one frame across multiple chunks or deliver several
// frames at once. Consume partial chunks before waiting for another one.
function readBytes(stream) {
  const chunks = stream[Symbol.asyncIterator]()
  let buffered = Buffer.alloc(0)
  return async size => {
    while (buffered.length < size) {
      const { done, value } = await chunks.next()
      if (done) throw Error('Incomplete service reply.')
      buffered = Buffer.concat([buffered, value])
    }
    const data = buffered.subarray(0, size)
    buffered = buffered.subarray(size)
    return data
  }
}

test('service test reader handles split, combined and truncated replies', async () => {
  async function* chunks() {
    yield Buffer.from([1])
    yield Buffer.from([2, 3, 4, 5])
  }
  const read = readBytes(chunks())
  assert.deepEqual(await read(2), Buffer.from([1, 2]))
  assert.deepEqual(await read(2), Buffer.from([3, 4]))
  await assert.rejects(read(2), /Incomplete service reply/)
})

test('the editor adapter and helper exchange framed binary IPC without leaking errors', { timeout: 10000 }, async t => {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'services.mjs')], { windowsHide: true })
  t.after(() => child.kill())
  const closed = once(child, 'close')
  const read = readBytes(child.stdout)
  let id = 0
  const window = { __TAURI_INTERNALS__: {
    async invoke(command, data) {
      assert.equal(command, 'service_request')
      const envelope = Buffer.alloc(8)
      envelope.writeUInt32LE(++id)
      envelope.writeUInt32LE(data.byteLength, 4)
      child.stdin.write(envelope)
      child.stdin.write(new Uint8Array(data))
      const header = await read(8)
      assert.equal(header.readUInt32LE(), id)
      return new Uint8Array(await read(header.readUInt32LE(4)))
    },
  } }
  window.top = window
  const adapter = await readFile(new URL('../src-tauri/services.js', import.meta.url), 'utf8')
  runInNewContext(adapter, { window, Blob, TextEncoder, TextDecoder, ArrayBuffer, Uint8Array, Response })
  for(const key of ['meshy','localModels','hyper3d']) assert.equal(window[key],undefined)
  await assert.rejects(window.agentHost.post('poll', { headers: {} }), { message: 'The service request failed.' })
  child.stdin.end()
  assert.equal((await closed)[0], 0)
})
