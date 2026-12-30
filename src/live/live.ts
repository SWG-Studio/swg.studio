// The editor's side of a live session. The service in agent/live.mjs puts everyone's edits in
// one order. This keeps two versions of the scene: the one the service confirmed, and that
// one with my unconfirmed edits on top, which is what the user sees.
import { apply, diff, type Patch } from '../../agent/patch.mjs'
import type { Entry } from '../../agent/feed.mjs'
import { AgentLink, applyCommand, type Command } from '../agent'
import { installed } from '../autorig/autorig'
import { makeModel, validate, type Asset, type Item, type Project, type Track, type Vec, type View } from '../project'
import type { Seat, Session } from '../session'
import { toDataUrl } from '../material/files'
import type { Pictures } from '../material/surface'
import { fromTree, sorted, toTree, type Tree } from './tree'

/** An asset as it travels. Its model file or drawing is sent once, separately, under an id. */
type Wire = Omit<Asset, 'source' | 'avatar'> & { source?: string, avatar?: string }
/** Pictures travel the same way. */
type Shared = Omit<Tree, 'assets' | 'images'> & { assets: Record<string, Wire>, images?: Record<string, { name: string, file: string }> }
export type Person = {
  id: string, name: string, color: number, kind: 'person' | 'agent', owner?: boolean, doing?: string
  selected?: string, pointer?: Vec | null, frame?: number, view?: View, away?: boolean
}
type Message =
  | { type: 'welcome', key: string, you: string, state: Shared, blobs: string[], chat: Entry[] }
  | { type: 'chat', entries: Entry[] }
  | { type: 'patch', patch: Patch } | { type: 'ack', id: number }
  | { type: 'people', people: Person[] } | { type: 'here', id: string } & Partial<Person>
  | { type: 'want' | 'have' | 'gone', ids: string[] }
  | { type: 'host', secret: string } | { type: 'none', key: string } | { type: 'refused', reason: string }
  | { type: 'ended' } | { type: 'beat' }

/** Waiting means that nobody who has the scene is there. */
export type LiveState = 'off' | 'starting' | 'live' | 'retrying' | 'waiting' | 'ended' | 'failed'
export const palette = ['#ff8f6b', '#4fc3f7', '#ffd54f', '#81e6a1', '#f48fd0', '#b39dfa', '#5fe0d0', '#ff7a93', '#c5e063', '#8fb1ff']
export const colorOf = (person: Person) => palette[person.color % palette.length]

const version = 1
const chunk = 4 * 1024 * 1024
const ownerStore = 'swgstudio-live', joinedStore = 'swgstudio-live-joined', nameStore = 'swgstudio-name'
const own = (storage: Storage, key: string, value?: string) => {
  try { return value === undefined ? storage.getItem(key) ?? '' : (storage.setItem(key, value), value) } catch { return '' }
}
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export class Live {
  state: LiveState = 'off'
  key = ''
  error = ''
  name = own(localStorage, nameStore)
  you = ''
  people: Person[] = []
  chat: Entry[] = []
  following = ''
  /** Models on their way, and how much of them has arrived from 0 to 1. */
  loading?: { count: number, done: number }
  onNotice: (message: string) => void = () => {}
  owner = false

  private secret = ''
  private socket?: WebSocket
  private entered = false
  private confirmed?: Shared
  private pending: { id: number, patch: Patch }[] = []
  private count = 0
  /** The scene as of the last exchange. Whatever differs from it is my own edit. */
  private base?: Project
  private sending?: number
  private taking?: number
  private stored = new Set<string>()
  private assets = new Map<string, Asset>()
  private ids = new Map<unknown, string>()
  private fetching = new Map<string, number>()
  private uploading = new Set<string>()
  private checked = new WeakSet<object>()
  private host?: AgentLink
  private seats = new Map<string, Seat>()
  private here = ''
  private pointer: Vec | null = null
  private heard = 0
  private version = 0
  private listeners = new Set<() => void>()

  constructor(private studio: Session) {
    studio.subscribe(() => { if (this.entered && studio.doc !== this.base) this.sending ??= window.setTimeout(this.flush, 50) })
    window.setInterval(() => this.report(), 80)
    window.setInterval(() => { if (this.socket && Date.now() - this.heard > 65000) this.socket.close() }, 5000)
    window.addEventListener('pagehide', () => { this.flush(); this.socket?.close() })
    window.addEventListener('pageshow', e => { if (e.persisted && this.key && this.state !== 'off') this.connect() })
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.version
  private emit() { this.version++; this.listeners.forEach(fn => fn()) }
  private set(changes: Partial<Pick<Live, 'state' | 'key' | 'error' | 'people' | 'following' | 'loading' | 'owner'>>) {
    Object.assign(this, changes)
    this.emit()
  }

  /** The shared scene is on screen. */
  get present() { return this.entered }
  get active() { return !['off', 'ended', 'failed'].includes(this.state) }
  get link() { return this.key && new URL('live/' + this.key, document.baseURI).href }
  get others() { return this.people.filter(p => p.id !== this.you) }
  /** Desktop and plain file hosting have no live service. */
  get available() { return !window.agentHost && location.protocol.startsWith('http') }

  // Coming and going

  /** The session in the address bar, and whether to go straight in. */
  static invited() {
    const key = /^#live=([a-f0-9]{40})$/.exec(location.hash)?.[1]
    if (!key) return
    return { key, known: own(sessionStorage, joinedStore) === key || !!Live.secretOf(key) }
  }
  private static secretOf(key: string) {
    const [id, secret] = own(localStorage, ownerStore).split(':')
    return id === key && /^[a-f0-9]{64}$/.test(secret ?? '') ? secret : ''
  }
  rename(name: string) {
    this.name = own(localStorage, nameStore, name.trim().slice(0, 40)) || name.trim().slice(0, 40)
    this.send({ type: 'name', name: this.name })
    this.emit()
  }
  start() {
    this.secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
    this.owner = true
    this.base = this.studio.doc
    this.entered = true
    this.connect()
  }
  join(key: string) {
    this.key = key
    this.secret = Live.secretOf(key)
    this.owner = !!this.secret
    this.studio.guest = !this.owner
    this.connect()
  }
  /** Resolves once the session is running or has failed. */
  settled() {
    return new Promise<void>(resolve => {
      const check = () => { if (this.state !== 'starting') { stop(); resolve() } }
      const stop = this.subscribe(check)
      check()
    })
  }
  /** End the session for everyone. */
  end() {
    this.flush()
    this.send({ type: 'end' })
    this.stop(true)
    void this.studio.exit(true)
    this.set({ state: 'off' })
  }
  async leave(keep: boolean) {
    this.flush()
    this.stop(true)
    this.set({ state: 'off' })
    await this.studio.exit(keep)
  }
  private stop(forget = false) {
    const { socket } = this
    this.socket = undefined
    socket?.close()
    this.unhost()
    clearTimeout(this.sending); clearTimeout(this.taking)
    this.sending = this.taking = undefined
    // A guest who never got in still has their own scene open.
    if (!this.entered) this.studio.guest = false
    this.entered = false
    this.confirmed = this.base = undefined
    this.pending = []
    this.studio.people = undefined
    this.studio.dismiss()
    this.studio.stage.marks = []
    this.studio.stage.request()
    this.assets.clear(); this.ids.clear(); this.seats.clear()
    if (forget) {
      if (Live.secretOf(this.key)) own(localStorage, ownerStore, '')
      own(sessionStorage, joinedStore, '')
      history.replaceState(null, '', location.pathname + location.search)
    }
    Object.assign(this, { key: '', you: '', people: [], chat: [], following: '', loading: undefined })
  }

  private connect() {
    this.socket?.close()
    this.set({ state: this.confirmed ? 'retrying' : this.state === 'waiting' ? 'waiting' : 'starting', error: '' })
    const url = new URL('live/socket', document.baseURI)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    let socket: WebSocket
    try { socket = new WebSocket(url) } catch { return this.fail('This browser blocked the connection to the live session.') }
    this.socket = socket
    this.heard = Date.now()
    let opened = false
    socket.onopen = () => { opened = true; this.hello() }
    socket.onmessage = event => {
      if (this.socket !== socket) return
      this.heard = Date.now()
      this.hear(JSON.parse(event.data))
    }
    socket.onclose = async () => {
      if (this.socket !== socket) return
      this.socket = undefined
      this.unhost()
      if (this.state === 'ended' || this.state === 'failed' || this.state === 'off') return
      if (!opened && !this.confirmed) return this.fail('The live session service did not answer. Check your connection, or that this copy of the studio runs with npm run dev or the Docker image.')
      this.set({ state: this.state === 'waiting' ? 'waiting' : 'retrying' })
      await wait(this.state === 'waiting' ? 3000 : 1000 + Math.random() * 1500)
      if (!this.socket && (this.state === 'retrying' || this.state === 'waiting')) this.connect()
    }
  }
  private fail(error: string) {
    this.stop()
    this.set({ state: 'failed', error })
  }
  private send(message: object) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }
  private hello(state?: Shared) {
    this.send({ type: 'hello', version, key: this.key || undefined, secret: this.secret || undefined, name: this.name || (this.owner ? 'Host' : 'Guest'), was: this.you || undefined, state })
  }

  private hear(message: Message) {
    switch (message.type) {
      case 'none':
        // The person who started it may be the only one who still has the scene.
        if (this.owner && this.studio.live === message.key) this.entered = true
        if (this.entered) return this.hello(this.share())
        // Nobody is there yet. Closing starts the next try.
        this.set({ state: 'waiting' })
        this.socket?.close()
        break
      case 'refused': this.fail(message.reason); break
      case 'ended': {
        const { entered } = this
        this.stop(true)
        if (this.owner) void this.studio.exit(true)
        this.set(entered || !this.owner ? { state: 'ended' } : { state: 'off' })
        break
      }
      case 'welcome': this.welcome(message); break
      case 'patch':
        if (!this.confirmed) break
        this.confirmed = apply(this.confirmed, message.patch)
        this.take()
        break
      case 'ack': {
        const done = this.pending.findIndex(p => p.id === message.id)
        if (done < 0 || !this.confirmed) break
        for (const { patch } of this.pending.splice(0, done + 1)) this.confirmed = apply(this.confirmed, patch)
        this.take()
        break
      }
      case 'chat':
        for (const entry of message.entries) {
          const at = this.chat.findIndex(e => e.id === entry.id)
          this.chat = at < 0 ? [...this.chat.slice(-299), entry] : this.chat.with(at, entry)
        }
        this.emit()
        break
      case 'people': this.meet(message.people); break
      case 'here': {
        const { type: _, id, ...here } = message
        const before = this.people.find(p => p.id === id)
        if (!before) break
        this.people = this.people.map(p => p === before ? { ...p, ...here } : p)
        this.mark()
        // Pointers and cameras move all the time. The viewport follows them without the panels.
        const look = (p: Partial<Person>) => [p.selected, p.away, !!p.pointer].join()
        if (look(before) !== look({ ...before, ...here })) this.emit()
        break
      }
      case 'want': for (const id of message.ids) void this.upload(id); break
      case 'have': message.ids.forEach(id => this.stored.add(id)); this.take(); break
      case 'gone': message.ids.forEach(id => this.stored.delete(id)); break
      case 'host': this.serve(message.secret); break
      case 'beat': this.send({ type: 'beat' }); break
    }
  }
  private welcome({ key, you, state, blobs, chat }: Extract<Message, { type: 'welcome' }>) {
    const { studio } = this
    this.flush()
    this.key = key
    this.you = you
    this.stored = new Set(blobs)
    if (chat.length) this.chat = chat
    this.confirmed = state
    // Edits that were on their way when the connection dropped go out again.
    for (const { id, patch } of this.pending) this.send({ type: 'patch', id, patch })
    this.here = ''
    history.replaceState(null, '', location.pathname + location.search + '#live=' + key)
    own(sessionStorage, joinedStore, key)
    if (this.owner) own(localStorage, ownerStore, key + ':' + this.secret)
    studio.live = key
    if (studio.guest) studio.saved = 'Live session'
    studio.people = () => this.people.map(({ id, name, kind, selected, frame }) => ({ name, kind, you: id === this.acting || undefined, selected: selected || undefined, frame }))
    this.set({ state: 'live' })
    this.take()
  }
  private meet(people: Person[]) {
    const before = new Set(this.people.map(p => p.id)), first = !this.people.length
    this.people = people
    if (!first) for (const { id, name } of this.others) if (!before.has(id)) this.onNotice(`${name} joined`)
    if (this.following && !people.some(p => p.id === this.following)) this.following = ''
    this.mark()
    this.emit()
  }

  // The scene

  private idFor(value: unknown) {
    let id = this.ids.get(value)
    if (!id) this.ids.set(value, id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join(''))
    return id
  }
  private pack(tree: Tree): Shared {
    return { ...tree, images: Object.fromEntries(Object.entries(tree.images).map(([id, { name, data }]) => [id, { name, file: this.idFor(data) }])),
      assets: Object.fromEntries(Object.entries(tree.assets).map(([id, asset]) => {
      this.assets.set(id, asset)
      const { source, avatar, ...rest } = asset, wire: Wire = rest
      if (source) wire.source = this.idFor(source)
      if (avatar) wire.avatar = this.idFor(avatar)
      return [id, wire]
    })) }
  }
  private share() {
    this.pending = []
    this.base = this.studio.doc
    return this.pack(toTree(this.base))
  }
  /** Send what I changed since the last exchange. */
  private flush = () => {
    clearTimeout(this.sending)
    this.sending = undefined
    const { doc } = this.studio
    if (!this.entered || !this.base || !this.confirmed || doc === this.base) return
    const patch = diff(this.pack(toTree(this.base)), this.pack(toTree(doc)))
    this.base = doc
    if (!patch) return
    const edit = { id: ++this.count, patch }
    this.pending.push(edit)
    this.send({ type: 'patch', ...edit })
  }
  /** Show the latest scene soon. Edits that arrive close together are drawn once. */
  private take() { this.taking ??= window.setTimeout(this.show, 16) }
  private show = () => {
    clearTimeout(this.taking)
    this.taking = undefined
    if (!this.confirmed) return
    this.flush()
    const { studio } = this
    const shared = this.pending.reduce((tree, { patch }) => apply(tree, patch), this.confirmed)
    const ready: Tree['assets'] = {}, late = new Set<string>()
    for (const id of sorted(shared.assets as Tree['assets'], shared.order ?? [])) {
      const asset = this.unpack(id, shared.assets[id])
      const model = asset && studio.stage.models.get(id)
      const whole = model && model.entries.every(e => shared.items[e.id]) && [...model.slots.keys()].every(key => shared.materials[key])
      if (asset && whole) ready[id] = asset
      else {
        late.add(id)
        if (!model) void this.fetch(id, shared.assets[id])
      }
    }
    // A material shows its color until its pictures arrive.
    const images: Pictures = {}
    for (const [id, { name, file }] of Object.entries(shared.images ?? {})) {
      const known = this.studio.doc?.images?.[id], data = known?.data ?? this.held(file)
      if (typeof data === 'string') images[id] = known ?? { name, data }
      else void this.fetchPicture(id, file)
    }
    this.progress()
    // A guest sees nothing until the whole scene is there.
    if (!this.entered && late.size) return
    const present = <T>(all: Record<string, T>, mark: string) => late.size ? Object.fromEntries(Object.entries(all).filter(([key]) => !late.has(key.split(mark)[0]))) : all
    const target: Tree = { ...shared, images, assets: ready, items: present(shared.items, '.'), materials: present(shared.materials, ':') }
    target.duration = this.length(target)
    try {
      if (!this.entered) {
        const doc = fromTree(target, { format: 'swgstudio-1' } as Project)
        this.check(doc)
        studio.enter(doc, this.owner ? studio.stage.view : (this.others.find(p => p.view && !p.away) ?? this.others.find(p => p.view))?.view)
        this.entered = true
      } else {
        const patch = diff(toTree(studio.doc), target)
        if (patch) {
          const doc = fromTree(apply(toTree(studio.doc), patch), studio.doc)
          this.check(doc)
          studio.merge(doc)
        }
      }
      this.base = studio.doc
      this.mark()
      this.emit()
    } catch (error) {
      console.error(error)
      this.fail('Something in this session could not be shown, so you left it. Reload to try again.')
    }
  }
  /** One person may shorten the timeline while another adds a later keyframe. */
  private length({ items, duration }: Tree) {
    for (const item of Object.values(items)) for (const track of Object.values(item.keys ?? {})) if (track) duration = Math.max(duration, this.last(track))
    return duration
  }
  private lasts = new WeakMap<Track, number>()
  private last(track: Track) {
    let last = this.lasts.get(track)
    if (last === undefined) this.lasts.set(track, last = Number(Object.keys(track).at(-1) ?? 0))
    return last
  }
  /** Check what changed. The rest passed before. */
  private check(doc: Project) {
    const fresh = Object.entries(doc.items).filter(([, item]) => !this.checked.has(item))
    const items: Record<string, Item> = Object.fromEntries(fresh)
    const assets = doc.assets.filter(a => !this.checked.has(a))
    for (const { id } of assets) items[id] = doc.items[id]
    validate({ ...doc, assets, items })
    for (const [, item] of fresh) this.checked.add(item)
    for (const asset of assets) this.checked.add(asset)
  }

  // Model files

  private unpack(id: string, wire: Wire) {
    const known = this.assets.get(id)
    if (!known) return
    if (!diff(known.recipe, wire.recipe)) return known
    const asset = { ...known, recipe: wire.recipe }
    this.assets.set(id, asset)
    return asset
  }
  private async fetch(id: string, wire: Wire) {
    if (this.fetching.has(id) || [wire.source, wire.avatar].some(file => file && !this.held(file) && !this.stored.has(file))) return
    this.fetching.set(id, 0)
    this.progress()
    try {
      const { key } = this
      const asset = { ...wire, id, source: undefined, avatar: undefined } as Asset
      if (wire.source) asset.source = this.held(wire.source) as string ?? await this.download(id, wire.source, async blob => {
        const url = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(reader.result as string)
          reader.onerror = () => reject(reader.error)
          reader.readAsDataURL(new Blob([blob], { type: 'model/gltf-binary' }))
        })
        return url
      })
      if (wire.avatar) asset.avatar = this.held(wire.avatar) as Asset['avatar'] ?? await this.download(id, wire.avatar, async blob => JSON.parse(await blob.text()))
      const model = await makeModel(asset, this.confirmed?.fps)
      if (this.key !== key) return
      this.studio.stage.models.set(id, model)
      this.assets.set(id, asset)
      this.fetching.delete(id)
      this.show()
    } catch (error) {
      console.error('A model from the live session could not be opened', error)
      await wait(3000)
      this.fetching.delete(id)
      if (this.confirmed) this.take()
    }
  }
  private async fetchPicture(id: string, file: string) {
    if (this.fetching.has(id) || !this.stored.has(file)) return
    this.fetching.set(id, 0)
    try {
      await this.download(id, file, toDataUrl)
      this.fetching.delete(id)
      if (this.confirmed) this.show()
    } catch (error) {
      console.error('A picture from the live session could not be opened', error)
      await wait(3000)
      this.fetching.delete(id)
      if (this.confirmed) this.take()
    }
  }
  private held(file: string) {
    for (const [value, id] of this.ids) if (id === file) return value
  }
  private async download<T>(asset: string, file: string, read: (blob: Blob) => Promise<T>) {
    const response = await fetch(`${this.link}/blob/${file}`, { cache: 'no-store', referrerPolicy: 'no-referrer' })
    if (!response.ok || !response.body) { this.stored.delete(file); throw new Error('The model is not there yet.') }
    const total = Number(response.headers.get('Content-Length')) || 0
    const parts: BlobPart[] = []
    let size = 0
    for (let reader = response.body.getReader(), part; !(part = await reader.read()).done;) {
      parts.push(part.value)
      size += part.value.length
      this.fetching.set(asset, total ? size / total : 0)
      this.progress()
    }
    const value = await read(new Blob(parts))
    this.ids.set(value, file)
    return value
  }
  private async upload(file: string) {
    const value = this.held(file)
    if (value === undefined || this.uploading.has(file)) return
    this.uploading.add(file)
    try {
      const { link, you } = this
      const blob = typeof value === 'string' ? await (await fetch(value)).blob() : new Blob([JSON.stringify(value)])
      for (let offset = 0; offset < blob.size; offset += chunk) {
        const response = await fetch(`${link}/blob/${file}?offset=${offset}&total=${blob.size}&by=${you}`, {
          method: 'POST', body: blob.slice(offset, offset + chunk), headers: { 'Content-Type': 'application/octet-stream' }, referrerPolicy: 'no-referrer',
        })
        if (response.ok) continue
        // Somebody else may be sending the same file.
        if (response.status === 413) this.onNotice((await response.json()).error)
        break
      }
    } catch { /* The service asks again. */ } finally { this.uploading.delete(file) }
  }
  private progress() {
    const parts = [...this.fetching.values()]
    const loading = parts.length ? { count: parts.length, done: Math.round(parts.reduce((a, b) => a + b, 0) / parts.length * 100) / 100 } : undefined
    if (loading?.count !== this.loading?.count || loading?.done !== this.loading?.done) this.set({ loading })
  }

  say(text: string) { return this.send({ type: 'say', text }) }

  // Being there

  point(x: number, y: number) { if (this.state === 'live') this.pointer = this.studio.stage.locate(x, y) }
  unpoint() { this.pointer = null }
  private report() {
    const { studio } = this
    if (this.state !== 'live' || !this.entered || studio.visitor) return
    const round = (v: Vec) => v.map(n => Math.round(n * 1e4) / 1e4) as Vec
    const { eye, target, fov } = studio.stage.view
    const now = { selected: studio.selected, pointer: this.pointer && round(this.pointer), frame: Math.round(studio.frame), away: document.hidden, view: { eye: round(eye), target: round(target), fov } }
    const text = JSON.stringify(now)
    if (text === this.here) return
    if (!this.send({ type: 'here', ...now })) return
    this.here = text
    this.people = this.people.map(p => p.id === this.you ? { ...p, ...now } : p)
  }
  private steering = false
  follow(id: string) {
    if (!this.steering) this.studio.stage.orbit.addEventListener('start', () => { if (this.following) this.set({ following: '' }) })
    this.steering = true
    this.set({ following: this.following === id ? '' : id })
    this.mark()
  }
  /** Show where the others are. */
  private mark() {
    const { stage } = this.studio
    stage.marks = this.others.filter(p => p.selected && stage.entries.has(p.selected)).map(p => ({ id: p.selected!, color: colorOf(p) }))
    const leader = this.others.find(p => p.id === this.following)
    if (leader?.view && this.entered && !this.studio.visitor) {
      if (diff(stage.view, leader.view)) stage.setView(leader.view)
      if (leader.frame !== undefined && leader.frame !== Math.round(this.studio.frame) && !this.studio.playing) this.studio.seek(leader.frame)
    }
    stage.request()
  }

  // Agents

  /** Run the commands of agents that use the live link. The service picks one editor for this. */
  private serve(secret: string) {
    this.unhost()
    this.host = new AgentLink(this.studio, { secret, run: this.run })
    this.host.start()
  }
  private unhost() {
    this.host?.stop()
    this.host = undefined
  }
  private acting = ''
  private run = async (studio: Session, command: Pick<Command, 'tool' | 'args' | 'by'>, _review?: unknown, file?: Blob) => {
    const { by = 'Agent', tool, args } = command
    // Let the user finish a drag first.
    for (let i = 0; i < 80 && (studio.stage.gizmo.dragging || studio.visitor); i++) await wait(100)
    if (tool === 'auto_rig' && args.download === true && !await installed()) throw Error('Downloading the rigging model is up to the people here. Ask one of them to open Auto-rig in the studio once.')
    this.show()
    let seat = this.seats.get(by)
    if (!seat) this.seats.set(by, seat = studio.seat())
    try {
      return await studio.visit(seat, by, () => {
        this.acting = 'agent:' + by
        return applyCommand(studio, command, () => { throw Error('A package can’t be saved from a live session. Ask somebody to choose Export, then SWG rig.') }, file)
      })
    } finally {
      this.acting = ''
      this.flush()
      this.send({ type: 'agent', name: by, selected: seat.selected, frame: seat.frame, view: seat.view })
    }
  }
}
