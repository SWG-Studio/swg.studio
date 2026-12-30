import {dispatchMessages} from './swgEvents'
import { Box3, SkinnedMesh } from 'three'
import { BodyPlayer } from './live/bodyTake'
import { type Workspace, type Channel, type Item, type Pass, type Project, type Surface, type Transform, type Kind, type Model, type Entry, type Vec, type View,
  append, makeModel, workspaces, sample, setPose, starter, validate } from './project'
import { Stage, home, type Tool } from './stage'
import { Portrait } from './portrait'
import { rest } from './rig'
import { updateCharacter, refit } from './character/edit'
import { merge, type Changes } from './character/recipe'
import { relaxed, type Palette } from './character/presets'
import { bakeBody, bodyMotions, poseItems } from './character/motion'
import { bakeHands, findHands, loadHands, restingHands, type Side } from './character/hands'
import { carry } from './live/tree'
import { unpack } from './unpack'
import { lightings, viewAt } from './present'
import { checkBuild, type Build } from './build/recipe'
import { dressed, originalOf, originals } from './material/looks'
import { become, picturesOf, tidy, type Pictures } from './material/surface'

type Snapshot = { doc: Project, selected: string }
/** One editor's place at the scene. An agent in a live session gets its own, so it doesn't move the user's. */
export type Seat = Pick<Session, 'previous' | 'future' | 'selected' | 'slot' | 'frame' | 'workspace' | 'rig'> & { view: View, doc: Project }
/** Live sessions keep the scene under the session's key, so a stale copy never reopens it. */
type Saved = Project & { live?: string }

function storage(data?: Saved) {
  return new Promise<Saved | undefined>((resolve, reject) => {
    // Preserve local autosaves from before the SWG Studio rename.
    const request = indexedDB.open('npc-studio', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('workspace')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('workspace', data ? 'readwrite' : 'readonly')
      const store = tx.objectStore('workspace')
      const record = data ? store.put(data, 'current') : store.get('current')
      tx.oncomplete = () => { db.close(); resolve(data ? undefined : record.result as Saved) }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  })
}

function dataUrl(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(new Blob([file], { type: 'model/gltf-binary' }))
  })
}

declare global {
  interface Window { studioSave?: (name:string,content:string|Blob)=>Promise<void> }
}
export function download(name: string, content: string | Blob) {
  if (window.studioSave) {
    void window.studioSave(name,content).catch(error=>alert('Could not save this file. '+String(error)))
    return
  }
  const link = document.createElement('a')
  link.href = typeof content === 'string' ? content : URL.createObjectURL(content)
  link.download = name
  link.click()
  if (typeof content !== 'string') setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}

/** A rebuilt model gets new ids. Finds the same part in it, so a selection survives somebody else's edit. */
function follow(old: Project, now: Project, id: string) {
  if (!id || now.items[id]) return id
  const was = old.assets.find(a => id === a.id || id.startsWith(a.id + '.'))
  const next = was && now.assets.find(a => a.kind === was.kind && !old.items[a.id] && now.items[a.id]?.name === old.items[was.id]?.name)
  if (!next) return id
  if (id === was.id) return next.id
  return Object.keys(now.items).find(key => key.startsWith(next.id + '.') && now.items[key].name === old.items[id]?.name) ?? next.id
}

export class Session {
  stage!: Stage
  doc!: Project
  // Only this exact, unedited document is the disposable launch sample.
  // A reopened project may also contain headphones and have no undo history.
  private launchScene?: Project
  get isLaunchScene() { return this.doc === this.launchScene }
  previous: Snapshot[] = []
  future: Snapshot[] = []
  selected = ''
  slot = ''
  tool: Tool = 'select'
  pass: Pass = 'final'
  workspace: Workspace = 'swg'
  rig = false
  animations = false
  animationPath = ''
  get swgRigs() {
    return this.doc.assets.filter(a => a.kind==='GLB' && !this.doc.items[a.id].deleted && this.stage.models.get(a.id)?.bindings.length)
  }
  get swgSource() {
    const rigs=this.swgRigs
    return rigs.find(a=>a.id===this.entry?.root) ??
      rigs.find(a=>this.stage.models.get(a.id)?.root.children[0]?.userData.swgRig) ?? rigs[0]
  }
  get rigs() { return this.swgRigs }
  get activeRig() { return this.swgSource }
  switchWorkspace(next: Workspace) {
    if (next !== 'swg') throw Error('SWG Studio only supports the SWG workspace.')
    this.workspace=next
    this.rigMode(!!this.swgSource)
  }
  playing = false
  frame = 0
  loop = true
  saved: 'Saved locally' | 'Saving…' | 'Save to file' | 'Live session' = 'Saved locally'
  /** The live session this scene belongs to. */
  live?: string
  /** A guest's own scene stays in the browser untouched while they visit somebody else's. */
  guest = false
  people?: () => object[]
  /** An agent is at work on something that takes a moment. */
  visitor = ''
  private seats = new Set<Seat>()
  private version = 0
  private listeners = new Set<() => void>()
  private pending?: Snapshot
  private saveTimer?: number
  private playId = 0
  private capture = false

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.version
  emit = () => { this.version++; this.listeners.forEach(fn => fn()) }
  /** The pictures that are still in use. Undo may need the others, but a saved file doesn't. */
  private get pictures(): Pictures | undefined {
    const { images, materials, environment } = this.doc
    if (!images) return
    const used = new Set([environment.panorama, ...Object.values(materials).flatMap(picturesOf)]), kept = Object.entries(images).filter(([id]) => used.has(id))
    return kept.length ? Object.fromEntries(kept) : undefined
  }
  get entry() { return this.stage?.entries.get(this.selected) }
  get item() { return this.doc.items[this.selected] }
  get materialId() { return this.entry?.slots.includes(this.slot) ? this.slot : this.entry?.slots[0] }
  get material() { return this.materialId ? this.doc.materials[this.materialId] : undefined }
  get filename() { return this.doc.name.replace(/[^\p{L}\p{N}._ -]/gu, '_').trim() || 'Studio' }
  get data(): Project { return { ...this.doc, images:this.pictures, editor:{workspace:this.workspace,selected:this.selected,rig:this.rig}, view: this.stage.view } }

  async init(canvas: HTMLCanvasElement, capture: boolean) {
    this.capture = capture
    this.stage = new Stage(canvas)
    this.stage.clean = capture
    await this.stage.init()
    const q = new URLSearchParams(location.search)
    const pass = q.get('pass')
    if (pass === 'wire' || pass === 'clay') this.pass = pass
    let restored = false
    if (!capture) {
      try {
        const saved = await storage()
        if (saved) { await this.load(saved, false); this.live = saved.live; restored = true }
      } catch (error) { console.warn('Could not restore workspace', error); this.saved = 'Save to file' }
    }
    if (!restored) {
      await this.reset(true, false)
      this.launchScene = this.doc
    }
    this.stage.select = id => this.select(id)
    this.stage.edit = end => {
      if (end) return this.finish()
      if (!this.entry) return
      const c = this.tool === 'translate' ? 'position' : this.tool === 'rotate' ? 'rotation' : 'scale'
      this.adjust({ [c]: this.stage.transformOf(this.selected)[c] }, true)
    }
    this.stage.cameraChange = () => { if (!this.capture) this.queueSave() }
    if (capture) {
      const render = async (t: number, pass: Pass) => {
        this.mode(pass)
        this.stage.seek((t * this.doc.fps) % this.doc.duration)
        this.film((t * this.doc.fps) % this.doc.duration)
        if(q.get('performance')==='acting') {
          const head=[...this.stage.entries.values()].find(e=>e.type==='bone' && this.stage.models.get(e.root)?.avatar)
          if(head) {
            if(this.stage.portrait?.head!==head) this.stage.portrait=new Portrait(this.stage,head)
            this.stage.portrait.acting=true
            this.stage.portrait.seconds=t%10
          }
        }
        this.stage.draw()
        await new Promise(requestAnimationFrame)
      }
      await render(Number(q.get('t') || 0), this.pass)
      window.studioCapture = { frame: render, load: async doc => { await this.load(doc, false); await this.stage.settle() }, swatch: (surface, size) => this.stage.swatch(surface, undefined, size) }
    } else {
      if (q.has('t')) this.seek(Math.round(Number(q.get('t')) * this.doc.fps) % this.doc.duration)
      window.addEventListener('pagehide', () => { if (this.saveTimer) this.persist() })
    }
    this.emit()
  }

  private queueSave() {
    if (this.capture || this.guest) return
    if (this.saved !== 'Saving…') { this.saved = 'Saving…'; this.emit() }
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.persist(), 400)
  }
  /** Finishes a pending autosave. False means the scene is only in memory. */
  async saveNow() {
    clearTimeout(this.saveTimer)
    await this.persist()
    return this.saved !== 'Save to file'
  }
  private async persist() {
    this.saveTimer = undefined
    if (this.guest) return
    try {
      await storage({ ...this.data, live: this.live })
      if (!this.saveTimer) this.saved = 'Saved locally'
    } catch { this.saved = 'Save to file' }
    this.emit()
  }
  private sync() {
    this.stage.configure(this.doc, this.selected, this.pass, this.tool, this.rig)
    this.emit()
  }
  private get current(): Snapshot { return { doc: this.doc, selected: this.selected } }
  private restore(state: Snapshot) {
    this.doc = state.doc
    this.selected = state.selected
    this.slot = ''
    this.frame = Math.min(this.doc.duration, this.frame)
    this.stage.frame = this.frame
    this.sync()
    this.queueSave()
  }
  private record(snapshot: Snapshot) {
    this.previous.push(snapshot)
    if (this.previous.length > 50) this.previous.shift()
    this.future = []
    this.queueSave()
    this.prune()
  }
  private prune() {
    const kept = [this, ...this.seats].flatMap(({ previous, future }) => [...previous, ...future])
    const live = new Set([...kept, this.current, ...this.pending ? [this.pending] : []].flatMap(s => s.doc.assets.map(a => a.id)))
    for (const [id, model] of this.stage.models) {
      if (live.has(id)) continue
      release(model)
      this.stage.models.delete(id)
    }
  }
  finish = () => {
    if (this.pending) { this.record(this.pending); this.pending = undefined; this.emit() }
  }
  change(doc: Project, live = false, id = this.selected) {
    this.pause()
    this.pending ??= this.current
    this.doc = doc
    this.selected = id
    if (!live) this.finish()
    this.sync()
  }
  /** What was selected when somebody else replaced it. */
  private lost?: { doc: Project, id: string, until: number }
  /** Take in changes from other people. My own history stays, and undoing it leaves their work alone. */
  merge(doc: Project) {
    const move = carry(this.doc, doc), shift = (state: Snapshot) => ({ ...state, doc: move(state.doc) })
    this.previous = this.previous.map(shift)
    this.future = this.future.map(shift)
    if (this.pending) this.pending = shift(this.pending)
    if (doc.fps !== this.doc.fps || doc.duration !== this.doc.duration) this.pause()
    // The old model goes first, and the rebuilt one follows once it has loaded here.
    const now = Date.now(), from = this.selected ? { doc: this.doc, id: this.selected, until: now + 10_000 } : this.lost
    this.selected = from && from.until > now ? follow(from.doc, doc, from.id) : ''
    this.doc = doc
    this.settle()
    this.lost = this.selected ? undefined : from
    this.prune()
    this.queueSave()
  }
  private settle() {
    if (!this.item || this.item.deleted) this.selected = ''
    this.frame = this.stage.frame = Math.min(this.doc.duration, this.frame)
    this.sync()
  }
  /** Open the scene of a live session. Its objects keep their ids, which everyone shares. */
  enter(doc: Project, view?: View) {
    this.previous = []
    this.future = []
    this.pending = undefined
    this.workspace = 'swg'
    this.replace({ ...doc, view }, false, '')
    if (!view) this.stage.focus('')
    this.prune()
  }
  /** Leave a live session as a guest, with a copy of its scene or back to the scene from before. */
  async exit(keep: boolean) {
    this.live = undefined
    this.guest = false
    const own = keep ? undefined : await storage().catch(() => undefined)
    if (!keep) {
      if (own) await this.load(own, false)
      else await this.reset(true, false)
      this.previous = []
      this.future = []
    }
    this.queueSave()
    this.emit()
  }
  private get place(): Seat {
    const { previous, future, selected, slot, frame, workspace, rig, doc } = this
    return { previous, future, selected, slot, frame, workspace, rig, view: this.stage.view, doc }
  }
  /** A new seat that starts with the user's view of the scene and no history. */
  seat() {
    const seat: Seat = { ...this.place, previous: [], future: [] }
    this.seats.add(seat)
    return seat
  }
  /** Take the agents' seats away. */
  dismiss() { this.seats.clear() }
  /** Do something from another seat, then put everything back where the user had it. */
  async visit<R>(seat: Seat, name: string, act: () => Promise<R>): Promise<R> {
    if (this.visitor) throw new Error('Another agent is making a change. Try again in a moment.')
    const { playing } = this
    this.finish()
    this.pause()
    const mine = this.place
    this.seats.add(mine)
    this.visitor = name
    this.sit(seat)
    try { return await act() } finally {
      this.finish()
      this.pause()
      Object.assign(seat, this.place)
      this.visitor = ''
      this.sit(mine)
      this.seats.delete(mine)
      if (playing) this.play()
    }
  }
  private sit(seat: Seat) {
    const move = carry(seat.doc, this.doc), shift = (state: Snapshot) => ({ ...state, doc: move(state.doc) })
    this.previous = seat.previous.map(shift)
    this.future = seat.future.map(shift)
    this.selected = follow(seat.doc, this.doc, seat.selected)
    this.slot = seat.slot
    this.frame = seat.frame
    this.workspace = seat.workspace
    this.rig = !this.animations && seat.rig
    this.stage.setView(seat.view)
    this.settle()
  }
  undo = () => {
    this.finish()
    const state = this.previous.pop()
    if (!state) return
    this.pause()
    this.future.push(this.current)
    this.restore(state)
  }
  redo = () => {
    const state = this.future.pop()
    if (!state) return
    this.pause()
    this.previous.push(this.current)
    this.restore(state)
  }
  select(id: string) {
    if (!this.doc.items[id] && id) return
    this.finish()
    this.lost = undefined
    this.selected = id
    this.slot = ''
    if (!this.animations && this.entry?.type === 'bone') this.rig = true
    this.sync()
    this.queueSave()
  }
  use(tool: Tool) { this.tool = tool; this.sync() }
  mode(pass: Pass) { this.pass = pass; this.sync() }
  animationMode(path = '') {
    this.animationPath = path
    this.rig = false
    this.animations = true
    this.sync()
  }
  rigMode(on: boolean) { this.animations = false; this.rig = on; this.sync(); this.queueSave() }

  patch(changes: Partial<Item>, live = false, id = this.selected) {
    if (!this.doc.items[id]) return
    this.change({ ...this.doc, items: { ...this.doc.items, [id]: { ...this.doc.items[id], ...changes } } }, live)
  }
  adjust(change: Partial<Transform>, live = false) {
    if (!this.item) return
    this.patch(setPose(this.item, change, this.frame), live)
  }
  /** Changes a material. Undefined takes a setting back to what came with the model. */
  surface(change: Partial<Surface>, live = false, pictures?: Pictures, id = this.materialId) {
    if (!id) return
    this.change({ ...this.doc, images: pictures ? { ...this.doc.images, ...pictures } : this.doc.images,
      materials: { ...this.doc.materials, [id]: tidy({ ...this.doc.materials[id], ...change }) } }, live)
  }
  // A native customization variable may drive separate body, face and limb shaders.
  paletteTint(root:string, palette:import('./npc/palette').SwgPalette, color:string) {
    const model = this.stage.models.get(root)
    if (!model) return
    const materials = { ...this.doc.materials }
    for (const [id, slot] of model.slots) {
      const tint = slot.userData.swgPalette
      if (tint?.path === palette.path && tint.variable === palette.variable && materials[id])
        materials[id] = tidy({ ...materials[id], color })
    }
    this.change({ ...this.doc, materials })
  }
  /** Gives a surface a whole material, in place of everything it had. */
  useMaterial(surface: Surface, pictures?: Pictures, id = this.materialId) {
    const material = id && this.stage.models.get(id.split(':')[0])?.slots.get(id)
    if (!material) return
    this.surface(become(this.doc.materials[id], { ...surface, own: dressed(material) ? false : undefined }), false, pictures, id)
  }
  resetMaterial(id = this.materialId) {
    const material = id && this.stage.models.get(id.split(':')[0])?.slots.get(id)
    if (material) this.surface(become(this.doc.materials[id], originalOf(material, this.doc.materials[id].name)), false, undefined, id)
  }
  environment(change: Partial<Project['environment']>, live = false) {
    this.change({ ...this.doc, environment: { ...this.doc.environment, ...change } }, live)
  }
  /** Sets up a key, rim and fill light. It reuses the lights in the scene and hides the ones it doesn't need. */
  async light(name: string) {
    const lighting = lightings[name]
    if (!lighting) throw new Error('Choose one of these light setups: ' + Object.keys(lightings).join(', ') + '.')
    const spare = this.doc.assets.filter(a => a.kind === 'Light').length
    const fresh = await Promise.all(lighting.lights.slice(spare).map(async () => {
      const asset = { id: crypto.randomUUID(), kind: 'Light' as const }
      return { asset, model: await makeModel(asset) }
    }))
    let doc = this.doc
    for (const { asset, model } of fresh) { this.stage.models.set(asset.id, model); doc = append(doc, asset, model, 'Light') }
    const items = { ...doc.items }
    doc.assets.filter(a => a.kind === 'Light').forEach(({ id }, i) => {
      if (!lighting.lights[i]) { items[id] = { ...items[id], hidden: true }; return }
      const [position, color, intensity] = lighting.lights[i]
      items[id] = { ...items[id], name: ['Key Light', 'Rim Light', 'Fill Light'][i], position, light: { color, intensity }, hidden: undefined, keys: {} }
    })
    this.change({ ...doc, items, environment: { ...doc.environment, ...lighting.environment } })
  }
  /** Keeps the current view as a camera keyframe, or removes the one that is there. */
  cameraKey(frame = Math.round(this.frame)) {
    const shots = this.doc.environment.camera ?? [], rest = shots.filter(s => s.frame !== frame)
    if (rest.length === shots.length) rest.push({ frame, ...this.stage.view })
    this.environment({ camera: rest.length ? rest.sort((a, b) => a.frame - b.frame) : undefined })
  }
  key(channel: Channel, frame: number, to?: number) {
    if (!this.item) return
    const track = { ...this.item.keys[channel] }
    const value = sample(this.item, channel, frame)
    if (to !== undefined) { delete track[frame]; track[to] = value }
    else if (track[frame]) delete track[frame]
    else track[frame] = value
    this.patch({ [channel]: value, keys: { ...this.item.keys, [channel]: track } })
    if (to !== undefined) this.seek(to)
  }
  remove() {
    const entry = this.entry
    if (!entry || entry.type === 'bone') return
    if (entry.parent) {
      const items = { ...this.doc.items, [this.selected]: { ...this.item, deleted: true } }
      this.change({ ...this.doc, items }, false, entry.root)
    } else {
      const root = entry.root
      const assets = this.doc.assets.filter(a => a.id !== root)
      const items = Object.fromEntries(Object.entries(this.doc.items).filter(([id]) => id.split('.')[0] !== root))
      const materials = Object.fromEntries(Object.entries(this.doc.materials).filter(([id]) => id.split(':')[0] !== root))
      this.change({ ...this.doc, items, materials, assets }, false, assets[0]?.id || '')
    }
  }

  async add(kind: Kind, source?: string, name: string = kind, duplicate?: string, placement: 'original' | 'starter' = 'original', beforeCommit?: () => void, npcSource?: import('./npc/sources').NpcSource) {
    const original = this.doc.assets.find(a=>a.id===duplicate)
    const asset = { id: crypto.randomUUID(), kind, source, avatar:original?.avatar, recipe:original?.recipe, build:original?.build, npcSource:npcSource ?? original?.npcSource }
    const model = await makeModel(asset,this.doc.fps)
    beforeCommit?.()
    this.stage.models.set(asset.id, model)
    const count = this.doc.assets.filter(a => a.kind === kind).length
    const label = kind === 'GLB' && !duplicate ? this.uniqueName(this.doc, name) : count ? name + ' ' + (count+1) : name
    const doc = append(this.doc, asset, model, label)
    if (placement === 'starter') this.prepareAvatar(doc, asset.id, model)
    if (duplicate && this.doc.items[duplicate]) {
      for (const e of model.entries) doc.items[e.id] = { ...this.doc.items[e.id.replace(asset.id,duplicate)] }
      for (const id of model.slots.keys()) doc.materials[id] = this.doc.materials[id.replace(asset.id,duplicate)]
      const item = doc.items[asset.id]
      item.name += ' copy'
      item.position = [item.position[0] + .6, item.position[1], item.position[2]]
    }
    this.change(doc, false, asset.id)
    if (!duplicate && kind !== 'Light') {
      if (placement === 'starter') this.stage.align([.12,.08,1])
      this.stage.focus()
      if (model.root.children[0]?.userData.swgRig) this.switchWorkspace('swg')
      else if (kind === 'GLB' && model.entries.some(e => e.type === 'bone')) this.rigMode(true)
    }
  }
  /** The character being edited: the selected one, or the first in the scene. */
  get characterAsset() {
    const all = this.doc.assets.filter(a => a.kind==='Character')
    return all.find(a => a.id===this.entry?.root) ?? all[0]
  }
  private uniqueName(doc: Project, name: string) {
    const names = new Set(doc.assets.filter(a => !doc.items[a.id].deleted).map(a => doc.items[a.id].name))
    let unique = name
    for (let n = 2; names.has(unique); n++) unique = name+' '+n
    return unique
  }
  /** Bundled avatars start in a standing pose. Imported files keep their supplied pose and location. */
  private prepareAvatar(doc: Project, id: string, model: Model) {
    // These GLBs are centered at the hips. Translate the root, leaving the skeleton's bind offsets alone.
    model.root.updateMatrixWorld(true)
    const box = new Box3().setFromObject(model.root, true)
    const item = doc.items[id], [x,y,z] = item.position
    const lift = -box.min.y
    doc.items[id] = { ...item, position: [x,y+lift,z] }
    box.min.y += lift
    box.max.y += lift
    this.placeStarter(doc, id, box)
    doc.items = poseItems(model, doc, bodyMotions.find(m => m.id === 'relaxed')!)
  }
  /** Find room for a starter without moving existing models or adding an undo step. */
  private placeStarter(doc: Project, id: string, body: Box3) {
    const occupied = doc.assets.flatMap(a => {
      if (a.id === id || a.kind === 'Light' || doc.items[a.id].deleted || doc.items[a.id].hidden) return []
      const box = this.stage.bounds(a.id)
      return box ? [box] : []
    })
    if (!occupied.length) return
    const gap = .2
    let shift = 0
    for (const { min, max } of occupied.sort((a,b) => a.min.x - b.min.x)) {
      if (body.max.z < min.z || body.min.z > max.z || body.max.y < min.y || body.min.y > max.y) continue
      if (body.max.x + shift + gap < min.x) break
      shift = Math.max(shift, max.x + gap - body.min.x)
    }
    const item = doc.items[id], [x,y,z] = item.position
    if (shift > 0) doc.items[id] = { ...item, position: [x+shift,y,z] }
  }
  private recolor(doc: Project, id: string, palette: Palette) {
    this.stage.models.get(id)!.slots.forEach((material, key) => {
      const color = palette[material.userData.slot as keyof Palette]
      if (color) doc.materials[key] = { ...doc.materials[key], color }
    })
  }
  editCharacter(id: string, changes: Changes, live = false, palette?: Palette) {
    const asset = this.doc.assets.find(a => a.id===id), model = this.stage.models.get(id)
    if (!asset?.recipe || !model) throw new Error('Choose a character first.')
    const recipe = merge(asset.recipe, changes)
    const before = new Map(model.entries.map(e => [e.id, e.initial.position]))
    updateCharacter(model, recipe)
    const doc = { ...this.doc, items: refit(model, this.doc.items, before), materials: { ...this.doc.materials },
      assets: this.doc.assets.map(a => a===asset ? { ...asset, recipe } : a) }
    if (palette) this.recolor(doc, id, palette)
    this.change(doc, live)
  }
  /** Plays a body motion on a rig. It starts at frame 0 and loops through the timeline. */
  applyMotion(id: string, motionId: string, speed = 1) {
    const model = this.stage.models.get(id), motion = bodyMotions.find(m => m.id===motionId)
    if (!model || !motion) throw new Error('Choose a character and a motion.')
    const { fps } = this.doc, length = motion.seconds ? Math.max(2, Math.round(motion.seconds/speed*fps)) : 1
    // Other animated objects keep the timeline's length. Alone, a character sets it.
    const shared = Object.entries(this.doc.items).some(([key, item]) => key.split('.')[0]!==id && Object.values(item.keys).some(track => track && Object.keys(track).length>1))
    const repeats = Math.max(1, Math.ceil((shared ? this.doc.duration : 4*fps)/length))
    const { items, end } = motion.seconds ? bakeBody(model, this.doc, motion, repeats, speed)
      : { items: poseItems(model, this.doc, motion), end: this.doc.duration }
    // Hair and cloth settle into the new pose instead of being thrown there from the old one.
    model.springs?.reset()
    this.change({ ...this.doc, items, duration: motion.seconds ? shared ? Math.max(this.doc.duration, end) : end : this.doc.duration })
    this.seek(0)
  }
  /** Adds a hand motion at the playhead. */
  async applyHands(id: string, take: string, sides: Side[] = ['left','right'], options: { wrist?: boolean, speed?: number, fill?: boolean } = {}) {
    const model = this.stage.models.get(id)
    if (!model) throw new Error('Choose a character first.')
    const library = await loadHands(), hands = findHands(model, this.doc, library).filter(hand => sides.includes(hand.side))
    if (!hands.length) throw new Error('This rig has no finger bones the studio can recognize.')
    const start = Math.round(this.frame), frames = library.header.takes.find(t => t.id===take)?.frames ?? 1
    const cycle = (frames-1)/library.header.fps*this.doc.fps/(options.speed ?? 1)
    const { items, end } = bakeHands(library, hands, this.doc, take, { start, ...options, repeats: options.fill ? Math.max(1, Math.floor((this.doc.duration-start)/cycle)) : 1 })
    this.change({ ...this.doc, items, duration: Math.max(this.doc.duration, end) })
    this.seek(start)
  }
  /** Removes every key and returns a rig to its resting stance. */
  async clearMotion(id: string) {
    const model = this.stage.models.get(id)
    if (!model) return
    const library = model.character && await loadHands()
    const doc = { ...this.doc, items: { ...this.doc.items } }
    for (const entry of model.entries) if (entry.type==='bone') doc.items[entry.id] = { ...doc.items[entry.id], ...rest(entry, doc), keys: {} }
    if (library) {
      for (const [key, item] of relaxed(model)) doc.items[key] = { ...doc.items[key], rotation: item.rotation }
      for (const [key, item] of restingHands(library, findHands(model, doc, library), doc)) doc.items[key] = item
    }
    this.change(doc)
    this.seek(0)
  }
  async duplicate() {
    const asset = this.doc.assets.find(a => a.id === this.entry?.root)
    if (asset) await this.add(asset.kind, asset.source, this.doc.items[asset.id].name, asset.id)
  }
  async importGLB(file: Blob, name: string, replace = false, placement: 'original' | 'starter' = 'original', beforeCommit?: () => void, npcSource?: import('./npc/sources').NpcSource) {
    const original = this.doc
    const source = await dataUrl(await unpack(file))
    beforeCommit?.()
    if (replace) {
      const fresh = await starter(this.stage.models, true)
      const asset = { id: crypto.randomUUID(), kind: 'GLB' as const, source, npcSource }
      const model = await makeModel(asset)
      beforeCommit?.()
      if (this.doc !== original) throw new Error('The scene changed while the model was loading. Try again.')
      this.stage.models.set(asset.id, model)
      const doc = append({ ...fresh, name }, asset, model, name)
      if (placement === 'starter') this.prepareAvatar(doc, asset.id, model)
      this.workspace='swg'
      this.replace(doc, true, asset.id)
      this.rigMode(true)
      this.stage.align(placement === 'starter' ? [.12,.08,1] : [0,0,1])
      this.stage.focus()
    } else await this.add('GLB', source, name, undefined, placement, beforeCommit, npcSource)
  }
  /** Swaps the file behind a model after its bones or weights changed. Names, places and materials stay. */
  async rebuild(id: string, file: Blob) {
    const old = this.stage.models.get(id), asset = this.doc.assets.find(a => a.id === id)
    if (!old || !asset) throw new Error('Choose a model first.')
    const next = { ...asset, id: crypto.randomUUID(), source: await dataUrl(file),
      npcSource:asset.npcSource && {...asset.npcSource, rebuilt:true} }
    const model = await makeModel(next, this.doc.fps)
    this.stage.models.set(next.id, model)
    const added = append(this.doc, next, model, this.doc.items[id].name), items = { ...added.items }, materials = { ...added.materials }
    // With the same bones, everything keeps its settings and keyframes. New bones start fresh, and the rest is found by name.
    const kept = model.entries.length === old.entries.length && model.entries.every((e, i) => e.type === old.entries[i].type && e.initial.name === old.entries[i].initial.name)
    const waiting = new Map<string, string[]>(), carried = (e: Entry) => kept || e.type !== 'bone'
    for (const entry of old.entries.filter(carried)) waiting.set(entry.initial.name, [...waiting.get(entry.initial.name) ?? [], entry.id])
    for (const entry of model.entries.filter(carried)) {
      const before = waiting.get(entry.initial.name)?.shift()
      if (before) items[entry.id] = this.doc.items[before]
    }
    for (const entry of old.entries) delete items[entry.id]
    const slots = [...old.slots.keys()], same = model.slots.size === old.slots.size
    const named = new Map<string, string[]>()
    for (const [key, { name }] of old.slots) named.set(name, [...named.get(name) ?? [], key])
    ;[...model.slots].forEach(([key, { name }], i) => {
      const from = same ? slots[i] : named.get(name)?.shift()
      if (from) materials[key] = this.doc.materials[from]
    })
    for (const key of slots) delete materials[key]
    const assets = this.doc.assets.map(a => a === asset ? next : a)
    this.change({ ...added, assets, items, materials }, false, next.id)
    return next.id
  }
  /** Adds a model that is described by its parts and stays editable. */
  async addBuild(build: Build, name = 'Model') {
    checkBuild(build)
    const asset = { id: crypto.randomUUID(), kind: 'Build' as const, build }
    const model = await makeModel(asset)
    this.stage.models.set(asset.id, model)
    this.change(append(this.doc, asset, model, name), false, asset.id)
    this.stage.focus()
    return asset.id
  }
  /** Rebuilds a model from changed parts. What people did to the other parts in the scene stays. */
  async editBuild(id: string, build: Build) {
    checkBuild(build)
    const before = this.doc.assets.find(a => a.id === id)
    if (!before?.build) throw new Error('Choose a model that was built from parts.')
    const next = { ...before, id: crypto.randomUUID(), build }
    const model = await makeModel(next)
    // Somebody else may have changed the scene by now.
    const asset = this.doc.assets.find(a => a.id === id), old = this.stage.models.get(id)
    if (!asset || !old || asset.build !== before.build) throw new Error('The model changed while it was being rebuilt. Try again.')
    this.stage.models.set(next.id, model)
    const added = append(this.doc, next, model, this.doc.items[id].name), items = { ...added.items }, materials = { ...added.materials }
    const parts = new Map(old.entries.map(e => [e.parent ? e.initial.name : '', e]))
    let selected: string = next.id
    for (const entry of model.entries) {
      const from = parts.get(entry.parent ? entry.initial.name : '')
      if (!from) continue
      if (from.id === this.selected) selected = entry.id
      const item = this.doc.items[from.id]
      items[entry.id] = moved(item, from.initial, entry.initial)
    }
    // Colors that were changed by hand stay, unless the part asks for a new look.
    const looks = new Map([...old.slots].map(([key, material]) => [material.userData.look, key]))
    for (const [key, material] of model.slots) {
      const from = looks.get(material.userData.look)
      if (from) materials[key] = this.doc.materials[from]
    }
    for (const entry of old.entries) delete items[entry.id]
    for (const key of old.slots.keys()) delete materials[key]
    this.change({ ...added, assets: this.doc.assets.map(a => a === asset ? next : a), items, materials }, false, selected)
    return next.id
  }
  private replace(doc: Project, record: boolean, selected = doc.assets[0]?.id || '') {
    this.pause()
    this.animations = false
    this.rig = false
    this.tool = 'select'
    this.frame = this.stage.frame = 0
    if (record && this.doc) this.change(doc,false,selected)
    else { this.doc = doc; this.selected = selected; this.sync() }
    this.stage.setView(doc.view || home)
  }
  async reset(empty: boolean, record = true) {
    const doc=await starter(this.stage.models, empty)
    this.workspace='swg'
    this.replace(doc, record, empty ? '' : undefined)
  }
  async load(data: Project, record = true) {
    validate(data)
    // Remap IDs when opening a second copy so undo retains the original runtime instances.
    const doc: Project = { ...data, items: {}, materials: {}, assets: [] }
    const editor=data.editor
    const restore=editor && workspaces.includes(editor.workspace) && typeof editor.rig==='boolean'
    let selected=restore && editor.selected===''?'':undefined
    const models = new Map<string,Model>()
    for (const input of data.assets) {
      const asset = { ...input, id: crypto.randomUUID() }
      const model = await makeModel(asset,data.fps)
      const take = data.items[input.id].bodyTake
      if (take) new BodyPlayer(take, model)
      models.set(asset.id,model)
      doc.assets.push(asset)
      for (const entry of model.entries) {
        const oldId=entry.id.replace(asset.id,input.id)
        const item = data.items[oldId]
        if(restore && editor.selected===oldId && !item?.deleted) selected=entry.id
        if (!item) throw new Error('Missing scene object in project.')
        if (item.morphs && item.morphs.length !== entry.initial.morphs?.length) throw new Error('Mismatched expression shapes.')
        doc.items[entry.id] = item
      }
      for (const key of model.slots.keys()) {
        const mat = data.materials[key.replace(asset.id,input.id)]
        if (!mat) throw new Error('Missing project material.')
        doc.materials[key] = mat
      }
    }
    models.forEach((model,id) => this.stage.models.set(id,model))
    const swg=doc.assets.find(a=>models.get(a.id)?.root.children[0]?.userData.swgRig)
    this.workspace='swg'
    const fallback=swg
    this.replace(doc, record, selected??fallback?.id)
    if(restore?editor.rig:!!swg) this.rigMode(true)
  }
  seek = (frame: number) => {
    this.pause()
    this.frame = Math.max(0,Math.min(this.doc.duration,frame))
    this.stage.seek(this.frame)
    this.film()
    this.emit()
  }
  /** Moves the camera along its keyframes, if it has any. */
  film(frame = this.frame) {
    const { camera } = this.doc.environment
    if (camera) this.stage.look(viewAt(camera, frame))
  }
  pause() {
    cancelAnimationFrame(this.playId)
    if (this.playing) { this.playing = false; this.emit() }
  }
  play = () => {
    if (this.playing) return this.pause()
    this.playing = true
    const { fps, duration } = this.doc
    const start = performance.now(), from = this.frame >= duration ? 0 : this.frame
    let emitted=from===0?-1:from
    const cues=Object.entries(this.doc.items).filter(([,item])=>item.swgEvents?.length)
    const tick = (now: number) => {
      const raw = Math.max(0,from + Math.floor((now - start) * fps/1000))
      if(raw>emitted){
        for(const [root,item] of cues)dispatchMessages(root,item.swgEvents!,emitted,raw,duration,this.loop?0:undefined,'timeline')
        emitted=raw
        if(!this.playing)return
      }
      if (!this.loop && raw >= duration) return this.seek(duration)
      const frame = raw % duration
      if (this.frame !== frame) { this.frame = frame; this.stage.seek(frame); this.film(); this.emit() }
      this.playId = requestAnimationFrame(tick)
    }
    tick(start)
    this.emit()
  }
}

/** A part's place after its recipe changed. Keyframes move along with it. */
function moved(item: Item, from: Transform, to: Transform): Item {
  const next = { ...item, keys: { ...item.keys } }
  for (const channel of ['position', 'rotation'] as const) {
    const by = to[channel].map((v, i) => v - from[channel][i])
    if (by.every(v => Math.abs(v) < 1e-9)) continue
    next[channel] = to[channel]
    const track = item.keys[channel]
    if (track) next.keys[channel] = Object.fromEntries(Object.entries(track).map(([frame, v]) => [frame, v.map((n, i) => n + by[i]) as Vec]))
  }
  return next
}

export function release(model: Model) {
  model.avatar?.dispose()
  model.character?.dispose()
  for (const [mesh, {raw,wrapped}] of model.wraps) {
    mesh.geometry = raw
    wrapped.dispose()
  }
  for (const [mesh, {solid,wire}] of model.wires) {
    if (!model.wraps.has(mesh)) mesh.geometry = solid
    wire.dispose()
  }
  for (const [mesh, {solid,hull}] of model.hulls) {
    if (!model.wraps.has(mesh)) mesh.geometry = solid
    hull.dispose()
  }
  for (const [mesh, materials] of model.original) {
    if (mesh instanceof SkinnedMesh) mesh.skeleton.dispose()
    mesh.geometry.dispose()
    for (const mat of [materials].flat().flatMap(m => [m, ...originals(m)])) {
      for (const tex of Object.values(mat)) if (tex?.isTexture) tex.dispose()
      mat.dispose()
    }
  }
}

declare global {
  interface Window {
    studioCapture?: {
      frame: (seconds: number, pass: Pass) => Promise<void>
      load: (project: Project) => Promise<void>
      swatch: (surface: Surface, size: number) => Promise<string>
    }
  }
}
