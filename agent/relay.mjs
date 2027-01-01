// Connects agents to an open editor. The editor keeps a long poll open and answers one
// command at a time. An agent holds a link, https://<studio>/agent/<key>, and can
//   GET  <link>          read a short guide
//   POST <link>          speak MCP
//   POST <link>/<tool>   call a tool directly, for agents without MCP
// The editor owns a secret and the link holds its hash, so a link can't impersonate the
// editor. Nothing is stored. Scene data passes through memory only while a call runs.
import { createHash, randomUUID } from 'node:crypto'
import { answer, clientOf, legacy, modern, protocolOf } from './mcp.mjs'
import { guide } from './guide.mjs'
import { prepare, workspaceTools } from './tools.mjs'

const MiB = 1024 * 1024
const limits = { poll: 20000, idle: 45000, call: 50000, calls: 8, rooms: 1000, request: 2 * MiB, result: 16 * MiB, model: 128 * MiB, picture: 16 * MiB, transfers: 4 }
const closed = 'SWG Tools is not open. Ask the user to open it, then try again. If it is open, they can copy a new link from Connect Agent.'
const binary = 'model/gltf-binary'
const exports = { glb: binary }

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

/** A name that is safe to show, whatever a client calls itself. */
export const nameOf = (name, otherwise = 'Agent') => String(name ?? '').replace(/[^\p{L}\p{N} ._()/-]/gu, '').trim().slice(0, 60) || otherwise
export const editorKey = secret => createHash('sha256').update('swg-studio-agent:' + secret).digest('hex').slice(0, 40)

export function reply(response, status, value, headers = {}) {
  if (response.destroyed || response.writableEnded) return
  const raw = Buffer.isBuffer(value) || typeof value === 'string'
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...headers })
  response.end(value === undefined ? undefined : raw ? value : JSON.stringify(value))
}

class Room {
  constructor(key) {
    this.key = key
    this.session = randomUUID()
    this.seen = Date.now()
    this.commands = []
  }
  wake() { this.waiting?.() }
  /** Tell the editor who is there, so the user sees the agent arrive. */
  greet(name) {
    this.agent = nameOf(name)
    this.greeted = false
    this.wake()
  }
  send(tool, args, file, by) {
    if (this.commands.length >= limits.calls) throw new HttpError(429, 'The editor is still busy with earlier calls. Try again in a moment.')
    return new Promise((resolve, reject) => {
      const command = { id: randomUUID(), tool, args, file, by, resolve, reject }
      command.timer = setTimeout(() => {
        this.finish(command)
        reject(new HttpError(504, command.sent ? 'The editor did not answer in time. Look at the scene before you retry.'
          : 'The editor did not pick up this call. Nothing changed. Try again.'))
      }, limits.call)
      this.commands.push(command)
      this.wake()
    })
  }
  finish(command) {
    clearTimeout(command.timer)
    this.commands = this.commands.filter(c => c !== command)
  }
  close(reason) {
    for (const command of this.commands) {
      clearTimeout(command.timer)
      command.reject(new HttpError(409, reason))
    }
    this.commands = []
    this.gone = true
    this.wake()
  }
  /** The next command, repeated until it has a result in case a reply was lost. */
  async poll(cancelled) {
    this.wake()
    const ready = () => this.gone || this.commands.length || this.agent && !this.greeted
    if (!ready()) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, limits.poll)
        const done = this.waiting = () => { clearTimeout(timer); if (this.waiting === done) this.waiting = undefined; resolve() }
        cancelled(done)
      })
    }
    this.seen = Date.now()
    const [command] = this.commands
    if (command) command.sent = true
    this.greeted = true
    return { agent: this.agent, command: command && { id: command.id, tool: command.tool, args: command.args, file: !!command.file, by: command.by } }
  }
}

export async function body(request, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new HttpError(413, `Too large. The limit is ${limit / MiB} MiB.`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
function parse(data) {
  if (!data.length) return {}
  try { return JSON.parse(data.toString()) } catch { throw new HttpError(400, 'The body is not valid JSON.') }
}
const mime = request => (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()

/**
 * Create a Node request handler for everything under /agent/. It returns false for other paths.
 * Set loopback for a server that only this computer can reach. agent/live.mjs passes live to
 * answer agents on /live/ links as well.
 */
export function createRelay({ loopback = false, live, administration } = {}) {
  const rooms = new Map()
  // A world command is eligible for attribution only after delivery to a signed-in
  // editor. Keep a short receipt because HTTP results and socket events can race.
  const accounts=administration?.registry?.accounts
  const receipts=new Map()
  function claimCommand(user,id,tool){
    const receipt=receipts.get(id)
    if(!receipt||receipt.used||receipt.tool!==tool||receipt.room.gone||
      receipt.room.user.sessionId!==user.sessionId||!accounts.valid(user)||receipt.expires<=Date.now())return
    receipt.used=true
    return receipt.room.inviteId
  }
  const sweep = setInterval(() => {
    for(const [id,item] of receipts)if(item.expires<=Date.now()||item.room.gone)receipts.delete(id)
    for (const [key, room] of rooms) {
      if(room.user&&!accounts.valid(room.user)){
        room.close('Account session ended.')
        rooms.delete(key)
        continue
      }
      if (Date.now() - room.seen < limits.idle || room.commands.some(c => c.sent)) continue
      room.close(closed)
      rooms.delete(key)
    }
  }, 10000)
  sweep.unref()
  let transfers = 0
  /** Models are large and held in memory, so only a few can move at once. */
  function transfer(response) {
    if (transfers >= limits.transfers) throw new HttpError(503, 'Other models are being transferred. Try again in a moment.')
    transfers++
    response.once('close', () => { transfers-- })
  }

  async function editor(request, response, action) {
    // Only the desktop editor is on another origin. It is a local file, which sends "null".
    const cors = loopback && request.headers.origin === 'null' ? { 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' } : {}
    if (request.method === 'OPTIONS') {
      return reply(response, 204, undefined, { ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Studio-Session, X-Studio-Command' })
    }
    try {
      if (request.method !== 'POST') throw new HttpError(405, 'Use POST.')
      const secret = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.authorization ?? '')?.[1]
      if (!secret) throw new HttpError(401, 'Missing editor secret.')
      const key = editorKey(secret)
      let room = rooms.get(key)
      if (action === 'open') {
        const data=await body(request, 1024)
        const workspace=request.headers['x-studio-workspace']
        const token=workspace==='world'&&parse(data)?.account
        const user=token&&administration?.openAgent(request,token)
        if (!room && rooms.size >= limits.rooms) throw new HttpError(503, 'Too many studios are connected. Try again later.')
        room?.close('The editor was reloaded or opened in another tab. Look at the scene, then try again.')
        rooms.set(key, room = new Room(key))
        if(['home','scene','world'].includes(workspace))room.workspace=workspace
        if(user){
          room.user=user
          room.inviteId=randomUUID()
        }
        return reply(response, 200, { key, session: room.session,inviteId:room.inviteId }, cors)
      }
      if (!room) throw new HttpError(410, 'Session ended.')
      if (request.headers['x-studio-session'] !== room.session) throw new HttpError(409, 'Another tab is using this link.')
      room.seen = Date.now()
      if (action === 'poll') {
        await body(request, 1024)
        const deliver=await room.poll(cancel => response.once('close', cancel))
        if(room.user){
          if(room.gone||!accounts.valid(room.user))throw new HttpError(401,'Account session ended.')
          const cmd=deliver.command
          if(cmd&&!receipts.has(cmd.id))receipts.set(cmd.id,{room,tool:cmd.tool,expires:Date.now()+limits.call})
        }
        return reply(response, 200, deliver, cors)
      }
      if (action === 'close') {
        rooms.delete(key)
        room.close(closed)
        return reply(response, 200, {}, cors)
      }
      const command = room.commands.find(c => c.sent && c.id === request.headers['x-studio-command'])
      if (action === 'file') {
        if (!command?.file) throw new HttpError(404, 'No such file.')
        return reply(response, 200, command.file, { ...cors, 'Content-Type': binary })
      }
      if (action !== 'result') throw new HttpError(404, 'Not found.')
      const model = mime(request) === binary
      const data = await body(request, model ? limits.model : limits.result)
      const result = model ? { file: data } : parse(data)
      // The call may have timed out. Its result is of no use then.
      if (command && room.commands.includes(command)) {
        room.finish(command)
        if (typeof result.error === 'string') command.reject(new HttpError(422, result.error.slice(0, 2000)))
        else command.resolve(result.file ? result : result.result ?? {})
      }
      reply(response, 200, {}, cors)
    } catch (error) {
      reply(response, error.status ?? 500, { error: error.message }, cors)
    }
  }

  function send(key, name, args, file, by) {
    const room = rooms.get(key)
    if (!room || room.gone) throw new HttpError(503, closed)
    if(room.user&&!accounts.valid(room.user))throw new HttpError(401,'Account session ended.')
    if (!room.agent) room.greet('Agent')
    return room.send(name, args, file, by)
  }
  /** What a private link leads to. A live session offers the same three things. */
  function direct(key) {
    return {
      open: rooms.has(key),
      workspace: rooms.get(key)?.workspace,
      send: (name, args, file) => send(key, name, args, file),
      greet: client => {
        const room = rooms.get(key)
        if (!room || client === room.client) return
        room.client = client
        room.greet(client)
      },
    }
  }

  async function protocol(request, response, to) {
    let message
    try { message = JSON.parse((await body(request, limits.request)).toString()) } catch (error) { if (error.status) throw error }
    const version = request.headers['mcp-protocol-version']
    const fail = (code, text, data) => reply(response, 400, { jsonrpc: '2.0', id: message?.id ?? null, error: { code, message: text, data } })
    if (version && version !== modern && !legacy.includes(version)) {
      return fail(-32022, 'Unsupported protocol version', { supported: [modern, ...legacy], requested: version })
    }
    const claimed = message && protocolOf(message)
    if (claimed === modern || version === modern) {
      const { method, params } = message ?? {}
      const name = request.headers['mcp-name']?.replace(/^=\?base64\?(.*)\?=$/, (_, data) => Buffer.from(data, 'base64').toString())
      if (claimed !== version || request.headers['mcp-method'] !== method || method === 'tools/call' && name !== params?.name) {
        return fail(-32020, 'The MCP headers do not match the request body.')
      }
    }
    const client = message && clientOf(message)
    if (client) to.greet(client)
    // Older clients say their name once. Several agents can share a live link, so hand the name
    // back as the session id, which the client repeats on every call.
    const known = Buffer.from(String(request.headers['mcp-session-id'] ?? ''), 'hex').toString()
    const { status, reply: result } = await answer(message, (name, args) => to.send(name, args, undefined, client || known), to.workspace)
    reply(response, status, result, to.live && client && message.method === 'initialize' ? { 'Mcp-Session-Id': Buffer.from(nameOf(client)).toString('hex') } : {})
  }

  async function call(request, response, to, name, query) {
    const by = query.get('as') ?? undefined
    query.delete('as')
    const found = workspaceTools(to.workspace).find(t => t.name === name)
    if(to.workspace && !found)throw new HttpError(404,'Tool unavailable in this workspace')
    if (request.method !== 'POST' && !(request.method === 'GET' && found?.annotations.readOnlyHint)) {
      throw new HttpError(405, 'Use POST with a JSON body.')
    }
    if (name === 'import_model') {
      if (!to.open) throw new HttpError(503, closed)
      transfer(response)
      const file = await body(request, limits.model)
      if (file.subarray(0, 4).toString('latin1') !== 'glTF') throw new HttpError(400, 'Send the bytes of a binary .glb file as the request body.')
      return reply(response, 200, await to.send(name, { name: (query.get('name') || 'Imported model').slice(0, 80) }, file, by))
    }
    if (name === 'set_reference' && /^image\/(png|jpeg|webp)$/.test(mime(request))) {
      if (!to.open) throw new HttpError(503, closed)
      transfer(response)
      const file = await body(request, limits.picture)
      if (!file.length) throw new HttpError(400, 'Send the bytes of a PNG, JPEG or WebP file as the request body.')
      let args
      try { args = prepare(name, { name: (query.get('name') || 'Reference').slice(0, 80), ...query.has('slot') && { slot: query.get('slot') }, ...query.get('guess') === 'true' && { guess: true } }) } catch (error) { throw new HttpError(400, error.message) }
      return reply(response, 200, await to.send(name, args, file, by))
    }
    if (name === 'export_model') {
      const format = query.get('format') ?? 'glb', height = Number(query.get('height')) || undefined
      if (!Object.hasOwn(exports, format)) throw new HttpError(400, `format should be one of ${Object.keys(exports).join(', ')}.`)
      transfer(response)
      const { file } = await to.send(name, { format, height }, undefined, by)
      return reply(response, 200, file, { 'Content-Type': exports[format], 'Content-Disposition': `attachment; filename="scene.${format === 'obj' ? 'zip' : format}"` })
    }
    if (!found) throw new HttpError(404, `Unknown tool: ${name}`)
    const input = request.method === 'GET' ? Object.fromEntries(query) : parse(await body(request, limits.request))
    let args
    try { args = prepare(name, input, to.workspace) } catch (error) { throw new HttpError(400, error.message) }
    const result = await to.send(name, args, undefined, by)
    if (typeof result.png === 'string') {
      return reply(response, 200, Buffer.from(result.png.replace(/^data:image\/png;base64,/, ''), 'base64'), { 'Content-Type': 'image/png' })
    }
    reply(response, 200, result)
  }

  async function agent(request, response, to, name, url) {
    try {
      // Agents are programs, not web pages. Refuse pages from other sites.
      const { origin } = request.headers
      if (/^https?:/.test(origin ?? '') && new URL(origin).host !== request.headers.host) throw new HttpError(403, 'Untrusted origin.')
      if (name) return await call(request, response, to, name, url.searchParams)
      if (request.method === 'POST') return await protocol(request, response, to)
      // The same live link opens the editor for a person.
      if (to.live && request.method === 'GET' && (request.headers['sec-fetch-dest'] === 'document' || request.headers.accept?.startsWith('text/html'))) {
        const [, , key, slash] = url.pathname.split('/')
        return reply(response, 302, undefined, { Location: (slash === undefined ? '../' : '../../') + '#live=' + key })
      }
      // Older MCP clients probe for an event stream, which this server does not offer.
      if (request.method !== 'GET' || request.headers.accept?.includes('text/event-stream')) throw new HttpError(405, 'Use POST.')
      const secure = request.headers['x-forwarded-proto']?.split(',')[0].trim() === 'https' || request.socket.encrypted
      const link = `${secure ? 'https' : 'http'}://${request.headers.host}${url.pathname.replace(/\/$/, '')}`
      reply(response, 200, guide(link, to), { 'Content-Type': 'text/markdown; charset=utf-8' })
    } catch (error) {
      reply(response, error.status ?? 500, { error: error.message }, error.status === 405 ? { Allow: 'GET, POST' } : {})
    }
  }

  const handler = (request, response) => {
    const url = new URL(request.originalUrl ?? request.url, 'http://studio')
    const [, section, key, name, ...rest] = url.pathname.split('/')
    if (section !== 'agent' && !(live && section === 'live')) return false
    // A site that rebinds its name to this computer still sends its own name.
    if (loopback && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) reply(response, 403, { error: 'Invalid host.' })
    else if (section === 'agent' && key === 'editor' && !rest.length) void editor(request, response, name)
    else if (section === 'live' && /^[a-f0-9]{40}$/.test(key ?? '') && name === 'blob' && rest.length === 1) void live.blob(request, response, key, rest[0], url)
    else if (/^[a-f0-9]{40}$/.test(key ?? '') && !rest.length) void agent(request, response, section === 'live' ? live.target(key) : direct(key), name, url)
    else reply(response, 404, { error: 'This is not an SWG Tools link. Ask the user to copy it again.' })
    return true
  }
  return Object.assign(handler, {
    rooms, send, claimCommand,
    close(key, reason) {
      rooms.get(key)?.close(reason)
      rooms.delete(key)
    },
  })
}
