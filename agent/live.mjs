import {createWorldRelay} from './world.mjs'
import {createWorldAdmin} from './worldAdmin.mjs'
// Live sessions. Several editors share one scene through a link, https://<studio>/live/<key>.
// People open the link in a browser. Agents use the same link the way they use a private one:
//   GET  <link>          the studio for a browser, a short guide for an agent
//   POST <link>          speak MCP
//   POST <link>/<tool>   call a tool directly
// Editors talk over a WebSocket at /live/socket. This service puts edits in one order, keeps
// the current scene in memory while the session runs and passes model files between editors.
// Nothing is written to disk. See docs/live.md.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { brief, nudge, told, update } from './feed.mjs'
import { apply } from './patch.mjs'
import { HttpError, body, createRelay, editorKey, nameOf, reply } from './relay.mjs'

const MiB = 1024 * 1024
const limits = {
  rooms: 200, people: 24, chat: 300, message: 48 * MiB, state: 48 * MiB, chunk: 4 * MiB, blob: 256 * MiB, room: 512 * MiB,
  // Every session together. Set SWG_LIVE_MEMORY to a number of MiB for a smaller or larger server.
  total: (Number(process.env.SWG_LIVE_MEMORY) || 1024) * MiB,
  hello: 10000, beat: 25000, quiet: 70000, empty: 15 * 60000, upload: 30000, agent: 3 * 60000, reach: 10000,
}
const protocol = 1
const closed = 'Nobody has this live session open. Ask the user to open the link in a browser, then try again.'
const plain = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const label = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value)
const sessionKey = secret => createHash('sha256').update('swg-studio-live:' + secret).digest('hex').slice(0, 40)

/** Keep only what other editors draw, whatever a client sends. */
function presence(input) {
  const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
  const out = {}
  if (typeof input.selected === 'string' && input.selected.length <= 256) out.selected = input.selected
  if (input.pointer === null || vector(input.pointer)) out.pointer = input.pointer
  if (Number.isFinite(input.frame)) out.frame = input.frame
  if (typeof input.away === 'boolean') out.away = input.away
  const { view } = input
  if (view && vector(view.eye) && vector(view.target) && Number.isFinite(view.fov)) out.view = { eye: view.eye, target: view.target, fov: view.fov }
  return out
}

class Session {
  constructor(key, state) {
    this.key = key
    this.state = state
    this.weight = 0
    this.members = new Map()
    this.agents = new Map()
    this.blobs = new Map()
    this.uploads = new Map()
    this.chat = []
    this.emptied = Date.now()
  }
  get size() {
    let size = this.weight
    for (const { data } of this.blobs.values()) size += data.length
    for (const { total } of this.uploads.values()) size += total
    return size
  }
  /** The models and pictures that the scene uses now. */
  get used() {
    const ids = new Set()
    for (const asset of Object.values(this.state.assets ?? {})) for (const id of [asset?.source, asset?.avatar]) if (label(id)) ids.add(id)
    for (const image of Object.values(this.state.images ?? {})) if (label(image?.file)) ids.add(image.file)
    return ids
  }
  get missing() { return [...this.used].filter(id => !this.blobs.has(id) && !this.uploads.has(id)) }
  send(message, except) {
    const text = JSON.stringify(message)
    for (const member of this.members.values()) if (member !== except) member.write(text)
  }
  /** Add to the chat, or update an entry that is already there. */
  log(entry) {
    if (!entry.id) {
      entry = { id: randomUUID(), at: Date.now(), ...entry }
      this.chat = [...this.chat.slice(-limits.chat + 1), entry]
    }
    this.send({ type: 'chat', entries: [entry] })
    return entry
  }
  color() {
    const taken = [...this.members.values(), ...this.agents.values()].map(p => p.color)
    for (let color = 0; ; color++) if (!taken.includes(color)) return color
  }
  get people() {
    return [...this.members.values(), ...this.agents.values()].map(({ id, name, color, kind, owner, doing, here }) => ({ id, name, color, kind, owner, doing, ...here }))
  }
  roster() { this.send({ type: 'people', people: this.people }) }
  /** Ask for model files that the scene needs and nobody has sent. */
  want(member) {
    const ids = this.missing
    if (ids.length) member ? member.send({ type: 'want', ids }) : this.send({ type: 'want', ids })
  }
  makeRoom(bytes, spare) {
    const { used } = this
    const gone = []
    while (this.size + bytes > limits.room || spare() < bytes) {
      const id = [...this.blobs.keys()].find(id => !used.has(id))
      if (!id) throw new HttpError(413, 'This live session has no room left for another model.')
      this.blobs.delete(id)
      gone.push(id)
    }
    if (gone.length) this.send({ type: 'gone', ids: gone })
  }
}

class Member {
  constructor(socket) {
    this.id = randomUUID()
    this.socket = socket
    this.kind = 'person'
    this.here = {}
    this.heard = Date.now()
  }
  write(text) { if (this.socket.readyState === 1) this.socket.send(text) }
  send(message) { this.write(JSON.stringify(message)) }
}

/**
 * Create the agent relay with live sessions. Returns the relay's request handler and an
 * upgrade handler for the WebSocket. Both return false for requests that aren't theirs.
 */
export function createLive() {
  const administration=createWorldAdmin()
  // A static server key alone cannot grant editor access. Require the account registry.
  const world=createWorldRelay('[]',administration.registry,(...args)=>relay.claimCommand(...args))
  const sessions = new Map()
  const ended = new Map()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limits.message, perMessageDeflate: { threshold: 4096 } })
  const spare = () => limits.total - [...sessions.values()].reduce((sum, s) => sum + s.size, 0)

  /** Agents are answered by one of the open editors, which has the 3D engine. */
  async function reach(session) {
    if (session.runner && relay.rooms.has(session.runner.key) && session.members.has(session.runner.member.id)) return session.runner.key
    session.reaching ??= (async () => {
      const candidates = [...session.members.values()].sort((a, b) =>
        Number(!!a.here.away) - Number(!!b.here.away) || Number(!!b.owner) - Number(!!a.owner))
      for (const member of candidates) {
        const secret = randomBytes(32).toString('hex'), key = editorKey(secret)
        session.runner = { member, key }
        member.send({ type: 'host', secret })
        const start = Date.now()
        while (Date.now() - start < limits.reach && session.members.has(member.id)) {
          if (relay.rooms.has(key)) return key
          await new Promise(resolve => setTimeout(resolve, 50))
        }
      }
      session.runner = undefined
      throw new HttpError(503, closed)
    })().finally(() => { session.reaching = undefined })
    return session.reaching
  }
  function meet(session, name, doing) {
    let agent = session.agents.get(name)
    const before = agent?.doing
    if (!agent) session.agents.set(name, agent = { id: 'agent:' + name, name, kind: 'agent', color: session.color(), here: {} })
    agent.seen = Date.now()
    if (doing) agent.doing = doing
    if (before === undefined || before !== agent.doing) session.roster()
  }
  function target(key) {
    const session = sessions.get(key)
    return {
      live: true,
      open: !!session?.members.size,
      greet: name => { if (session) meet(session, nameOf(name)) },
      send: async (tool, args, file, by) => {
        if (!session?.members.size) throw new HttpError(503, closed)
        const name = nameOf(by)
        const from = { by: name, agent: true }
        if (tool === update) {
          meet(session, name)
          const entries = told(args)
          if (!entries.length) throw new HttpError(400, 'Give an instruction, a message, or both.')
          for (const entry of entries) session.log({ ...from, ...entry })
          return { shown: true }
        }
        meet(session, name, tool)
        const entry = session.log({ ...from, kind: 'action', tool, args: brief(args), state: 'doing' })
        try {
          const result = await relay.send(await reach(session), tool, args, file, name)
          session.log(Object.assign(entry, { state: 'done' }))
          const seen = tool !== 'get_scene' || session.chat.some(e => e.by === name && e.agent && e.kind === 'instruction')
          return seen ? result : { ...result, note: nudge }
        } catch (error) {
          session.log(Object.assign(entry, { state: 'failed', error: error.message.slice(0, 300) }))
          throw error
        }
      },
    }
  }

  async function blob(request, response, key, id, url) {
    try {
      const session = sessions.get(key)
      if (!session) throw new HttpError(410, closed)
      if (!label(id)) throw new HttpError(404, 'No such model.')
      if (request.method === 'GET') {
        const found = session.blobs.get(id)
        if (!found) throw new HttpError(404, 'No such model.')
        return reply(response, 200, found.data, { 'Content-Type': 'application/octet-stream', 'Content-Length': found.data.length })
      }
      if (request.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
      // Files arrive in chunks, because a proxy may limit the size and the time of one request.
      const [offset, total] = ['offset', 'total'].map(name => Number(url.searchParams.get(name)))
      const by = url.searchParams.get('by')
      if (!label(by) || !Number.isInteger(offset) || offset < 0 || !(Number.isInteger(total) && total > 0)) throw new HttpError(400, 'Invalid upload.')
      if (session.blobs.has(id)) throw new HttpError(409, 'Already here.')
      if (!session.used.has(id)) throw new HttpError(404, 'The scene does not use this model.')
      let upload = session.uploads.get(id)
      if (!upload || upload.by !== by) {
        if (upload || offset) throw new HttpError(409, 'Somebody else is sending this.')
        if (total > limits.blob) throw new HttpError(413, `A model in a live session can be up to ${limits.blob / MiB} MiB.`)
        session.makeRoom(total, spare)
        session.uploads.set(id, upload = { by, total, data: Buffer.allocUnsafe(total), size: 0 })
      }
      upload.at = Date.now()
      const chunk = await body(request, limits.chunk)
      if (session.uploads.get(id) !== upload || offset !== upload.size || !chunk.length || offset + chunk.length > total) throw new HttpError(409, 'This part does not fit.')
      chunk.copy(upload.data, offset)
      upload.size += chunk.length
      upload.at = Date.now()
      if (upload.size === total) {
        session.uploads.delete(id)
        session.blobs.set(id, { data: upload.data })
        session.send({ type: 'have', ids: [id] })
      }
      reply(response, 200, {})
    } catch (error) { reply(response, error.status ?? 500, { error: error.message }) }
  }

  const relay = createRelay({ live: { target, blob }, administration })

  function leave(session, member) {
    if (!session.members.delete(member.id)) return
    if (session.runner?.member === member) {
      relay.close(session.runner.key, 'The person whose studio was running this left the session. Look at the scene, then try again.')
      session.runner = undefined
    }
    if (!session.members.size) session.emptied = Date.now()
    session.roster()
  }
  function end(session) {
    session.send({ type: 'ended' })
    ended.set(session.key, Date.now())
    if (session.runner) relay.close(session.runner.key, closed)
    sessions.delete(session.key)
    for (const { socket } of session.members.values()) socket.close(1000)
    session.members.clear()
  }

  function hello(member, message) {
    if (message.version !== protocol) return member.send({ type: 'refused', reason: 'The studio was updated. Reload this page.' })
    const owner = typeof message.secret === 'string' && /^[a-f0-9]{64}$/.test(message.secret)
    const key = owner ? sessionKey(message.secret) : message.key
    if (typeof key !== 'string' || !/^[a-f0-9]{40}$/.test(key)) return member.send({ type: 'refused', reason: 'This is not a live session link.' })
    if (ended.has(key)) return member.send({ type: 'ended' })
    let session = sessions.get(key)
    if (!session) {
      // Whoever still has the scene can open it again, for example after the server restarts.
      if (!plain(message.state) || !plain(message.state.assets) || !plain(message.state.items)) return member.send({ type: 'none', key })
      const weight = JSON.stringify(message.state).length
      if (sessions.size >= limits.rooms || spare() < weight) return member.send({ type: 'refused', reason: 'Too many live sessions are open. Try again later.' })
      if (weight > limits.state) return member.send({ type: 'refused', reason: 'This scene is too large for a live session.' })
      sessions.set(key, session = new Session(key, message.state))
      session.weight = weight
    }
    const old = session.members.get(message.was)
    if (old) { leave(session, old); old.socket.close(1000) }
    if (session.members.size >= limits.people) return member.send({ type: 'refused', reason: `This session is full. ${limits.people} people are here.` })
    member.session = session
    member.owner = owner || undefined
    member.name = nameOf(message.name, 'Guest')
    member.color = session.color()
    member.send({ type: 'welcome', key, you: member.id, state: session.state, blobs: [...session.blobs.keys()], chat: session.chat })
    session.members.set(member.id, member)
    session.roster()
    session.want(member)
  }

  function hear(member, message, size) {
    const { session } = member
    if (!session) { if (message.type === 'hello') hello(member, message); return }
    switch (message.type) {
      case 'patch': {
        if (!plain(message.patch)) return
        session.weight += size
        if (session.weight > limits.state) session.weight = JSON.stringify(session.state).length + size
        if (session.weight > limits.state) return end(session)
        session.state = apply(session.state, message.patch)
        session.send({ type: 'patch', patch: message.patch }, member)
        member.send({ type: 'ack', id: message.id })
        if (message.patch.assets || message.patch.images) session.want(member)
        break
      }
      case 'here': {
        const here = presence(message)
        Object.assign(member.here, here)
        const text = JSON.stringify({ type: 'here', id: member.id, ...here })
        // A slow connection skips pointers rather than falling behind on edits.
        for (const other of session.members.values()) if (other !== member && other.socket.bufferedAmount < MiB) other.write(text)
        break
      }
      case 'agent': {
        const agent = member === session.runner?.member && session.agents.get(message.name)
        if (!agent) return
        const here = presence(message)
        Object.assign(agent.here, here)
        session.send({ type: 'here', id: agent.id, ...here })
        break
      }
      case 'name': member.name = nameOf(message.name, 'Guest'); session.roster(); break
      case 'say': {
        const text = typeof message.text === 'string' ? message.text.trim().slice(0, 2000) : ''
        if (text) session.log({ by: member.name, kind: 'message', text })
        break
      }
      case 'end': if (member.owner) end(session); break
    }
  }

  sockets.on('connection', socket => {
    const member = new Member(socket)
    const late = setTimeout(() => { if (!member.session) socket.close(1008) }, limits.hello)
    socket.on('message', data => {
      member.heard = Date.now()
      let message
      try { message = JSON.parse(data.toString()) } catch { return socket.close(1003) }
      if (plain(message)) hear(member, message, data.length)
    })
    socket.on('error', () => {})
    socket.on('close', () => { clearTimeout(late); if (member.session) leave(member.session, member) })
  })

  setInterval(() => {
    const now = Date.now()
    for (const [key, at] of ended) if (now - at > 24 * 3600000) ended.delete(key)
    for (const session of sessions.values()) {
      if (!session.members.size && now - session.emptied > limits.empty) { sessions.delete(session.key); continue }
      for (const member of session.members.values()) {
        if (now - member.heard > limits.quiet || member.socket.bufferedAmount > 128 * MiB) member.socket.terminate()
      }
      for (const [id, upload] of session.uploads) if (now - upload.at > limits.upload) session.uploads.delete(id)
      session.want()
      let changed = false
      for (const [name, agent] of session.agents) if (now - agent.seen > limits.agent) changed = session.agents.delete(name)
      if (changed) session.roster()
    }
  }, 10000).unref()
  setInterval(() => { for (const session of sessions.values()) session.send({ type: 'beat' }) }, limits.beat).unref()

  const route=(request,response)=>administration.http(request,response)||relay(request,response)
  return Object.assign(route, relay, {
    upgrade(request, socket, head) {
      if(request.url==='/live/world'&&!administration.allowsWorld(request)){
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
        return true
      }
      if (world(request,socket,head)) return true
      if (new URL(request.url, 'http://studio').pathname !== '/live/socket') return false
      const { origin, host } = request.headers
      let trusted = false
      try { trusted = new URL(origin).host === host } catch { /* Not a web page. */ }
      if (!trusted) socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      else sockets.handleUpgrade(request, socket, head, client => sockets.emit('connection', client))
      return true
    },
  })
}
