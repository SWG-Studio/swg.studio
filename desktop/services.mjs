// Private stdin/stdout helper for the desktop app. The only listener is the
// existing loopback MCP relay, started when the editor enables Connect Agent.
import { createServer } from 'node:http'
import { createRelay } from '../agent/relay.mjs'

const MiB = 1024 * 1024
const maxFrame = 128 * MiB + 64 * 1024
function headersOf(headers = {}, extra = []) {
  return Object.fromEntries(['Authorization', 'Content-Type', ...extra]
    .flatMap(key => typeof headers[key] === 'string' ? [[key, headers[key]]] : []))
}

export function createServices({ fetch = globalThis.fetch, port = 47831 } = {}) {
  let server, starting
  async function start() {
    const relay = createRelay({ loopback: true })
    const listener = createServer((request, response) => {
      if (!relay(request, response)) response.writeHead(404).end()
    })
    try {
      await new Promise((resolve, reject) => {
        listener.once('error', reject)
        listener.listen(port, '127.0.0.1', resolve)
      })
      server = listener
      return { base: 'http://127.0.0.1:' + server.address().port + '/agent/' }
    } catch (error) {
      starting = undefined
      return { error: error.code === 'EADDRINUSE'
        ? 'Another program is using port ' + port + '. Close any other SWG Tools or agent window and try again.'
        : 'The agent connection could not start.' }
    }
  }
  async function handle(meta, data = Buffer.alloc(0)) {
    switch (meta.service) {
      case 'start': return starting ??= start()
      case 'editor': {
        if (!server?.listening || !['open', 'poll', 'file', 'result', 'close'].includes(meta.action)) throw new Error('Unknown request.')
        const { base } = await starting
        const response = await fetch(base + 'editor/' + meta.action, {
          method: 'POST', headers: headersOf(meta.headers, ['X-Studio-Session', 'X-Studio-Command']),
          body: data, redirect: 'error', signal: AbortSignal.timeout(60000),
        })
        return { status: response.status, type: response.headers.get('content-type'), body: Buffer.from(await response.arrayBuffer()) }
      }
      default: throw new Error('Unknown request.')
    }
  }
  return { handle, close() { server?.close(); server?.closeAllConnections() } }
}

// Each message has an 8-byte little-endian envelope (id, length), one JSON
// line and optional raw bytes. Concurrent long polls must not block replies.
function serve() {
  const { handle, close } = createServices()
  function reply(id, { body = Buffer.alloc(0), ...meta }) {
    const info = Buffer.from(JSON.stringify(meta) + '\n')
    const header = Buffer.alloc(8)
    header.writeUInt32LE(id)
    header.writeUInt32LE(info.length + body.length, 4)
    process.stdout.write(header)
    process.stdout.write(info)
    if (body.length) process.stdout.write(body)
  }
  async function dispatch(id, bytes) {
    try {
      const end = bytes.indexOf(10)
      if (end < 0 || end > 64 * 1024) throw new Error('Invalid request.')
      const meta = JSON.parse(bytes.toString('utf8', 0, end))
      reply(id, await handle(meta, bytes.subarray(end + 1)))
    } catch {
      // Never echo a provider URL, key, editor secret or user data.
      reply(id, { error: 'The service request failed.' })
    }
  }
  let envelope
  process.stdin.on('readable', () => {
    for (;;) {
      envelope ??= process.stdin.read(8)
      if (!envelope) return
      const length = envelope.readUInt32LE(4)
      if (!length || length > maxFrame) process.exit(1)
      const bytes = process.stdin.read(length)
      if (!bytes) return
      void dispatch(envelope.readUInt32LE(), bytes)
      envelope = undefined
    }
  })
  // A parent that crashes or exits still closes its end of the pipe.
  process.stdin.on('end', () => { close(); process.exit(0) })
}

if (import.meta.main) serve()
