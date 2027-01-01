import { Euler, MathUtils, Matrix4, Quaternion, Vector3 } from 'three'
import { sample, type Entry, type Item, type Model, type Project, type Track, type Vec } from '../project'
import { continuousEuler } from '../importAnimation'
import { mapBones } from '../kinect/retarget'
import { rest } from '../rig'
import { unpack } from './human'

export type HandTake = { id: string, label: string, group: string, about: string, loop: boolean, frames: number, prop: boolean }
export type Side = 'left' | 'right'
type Header = { version: number, fps: number, bones: [string, [number, number, number, number]][], takes: HandTake[] }
type Library = { header: Header, starts: number[], values: Int16Array }

let loading: Promise<Library> | undefined
/** Finger motion from the Handcraft library. See public/character/LICENSES.txt. */
export function loadHands() {
  loading ??= unpack<Header>('hands.bin').then(({ header, body }) => {
    if (header.version !== 1) throw new Error('Unsupported hand motions. Reload the editor.')
    let at = 0
    const starts = header.takes.map(take => { const start = at; at += header.bones.length * 3 * take.frames; return start })
    return { header, starts, values: new Int16Array(body, 0, at) }
  }).catch(error => { loading = undefined; throw error })
  return loading
}

const fingers = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const
/** Recognizes finger bones such as index_01_l, LeftHandIndex1 and J_Bip_R_Little2. */
export function fingerRole(name: string): { side: Side, bone: string } | undefined {
  const match = /(thumb|index|middle|mid|ring|pinky|little)[^0-9a-z]*(?:proximal|finger)?[^0-9a-z]*0*([1-3])/i.exec(name)
  if (!match || /metacarpal/i.test(name)) return
  const other = name.slice(0, match.index) + ' ' + name.slice(match.index + match[0].length)
  const side = /left/i.test(other) || /(^|[^a-z])l([^a-z]|$)/i.test(other) ? 'left' : /right/i.test(other) || /(^|[^a-z])r([^a-z]|$)/i.test(other) ? 'right' : undefined
  if (!side) return
  const finger = { mid: 'middle', little: 'pinky' }[match[1].toLowerCase()] ?? match[1].toLowerCase()
  return { side, bone: finger + '_0' + match[2] }
}

type Finger = { entry: Entry, source: number, parent: number, offset: Quaternion, between: Quaternion }
export type Hand = { side: Side, wrist: Entry, frame: Quaternion, fingers: Finger[] }

/** Matches a rig's finger bones to the library. Works from measured rest positions, so bone axes can be anything. */
export function findHands(model: Model, doc: Project, { header }: Library): Hand[] {
  const roles = mapBones(model.entries, doc.items[model.entries[0].id].mappings), hands: Hand[] = []
  const space = new Map<Entry, Matrix4>(), byId = new Map(model.entries.map(e => [e.id, e]))
  const place = (entry: Entry): Matrix4 => {
    let matrix = space.get(entry)
    if (!matrix) {
      const { position, rotation, scale } = rest(entry, doc), parent = entry.parent && byId.get(entry.parent)
      matrix = new Matrix4().compose(new Vector3(...position), local(rotation, entry), new Vector3(...scale))
      if (parent) matrix.premultiply(place(parent))
      space.set(entry, matrix)
    }
    return matrix
  }
  const spot = (entry: Entry) => new Vector3().setFromMatrixPosition(place(entry))
  const facing = (entry: Entry) => { const q = new Quaternion(); place(entry).decompose(new Vector3(), q, new Vector3()); return q }
  const names = header.bones.map(([name]) => name), binds = accumulate(header, header.bones.map(([, q]) => new Quaternion(...q)))
  for (const side of ['left', 'right'] as const) {
    const wrist = roles.get(`${side}Hand`)
    if (!wrist) continue
    const found = new Map<string, Entry>()
    for (const entry of model.entries) {
      const role = entry.type === 'bone' && fingerRole(entry.initial.name)
      if (role && role.side === side && !found.has(role.bone)) found.set(role.bone, entry)
    }
    const index = found.get('index_01'), middle = found.get('middle_01') ?? index, outer = found.get('pinky_01') ?? found.get('ring_01') ?? found.get('middle_01')
    if (!index || !middle || !outer || outer === index) continue
    // The library's hand frame: X to the fingertips, Y to the thumb side.
    const x = spot(middle).sub(spot(wrist)).normalize(), across = spot(index).sub(spot(outer))
    const y = across.addScaledVector(x, -across.dot(x)).normalize()
    const frame = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, x.clone().cross(y))), undo = frame.clone().invert()
    const mirror = (q: Quaternion) => side === 'left' ? new Quaternion(-q.x, -q.y, q.z, q.w) : q.clone()
    const list: Finger[] = []
    names.forEach((name, source) => {
      const entry = found.get(name)
      if (!entry) return
      const finger = name.slice(0, -1), joint = +name.at(-1)!, next = found.get(finger + (joint + 1)), last = found.get(finger + (joint - 1))
      const along = (next ? spot(next).sub(spot(entry)) : last ? spot(entry).sub(spot(last)) : x.clone()).applyQuaternion(undo).normalize()
      const bind = mirror(binds[source]), here = undo.clone().multiply(facing(entry))
      const aimed = new Quaternion().setFromUnitVectors(new Vector3(1, 0, 0).applyQuaternion(bind), along).multiply(bind)
      const parent = list.findIndex(f => f.entry.id === entry.parent), holder = byId.get(entry.parent!)!
      list.push({ entry, source, parent, offset: aimed.invert().multiply(here), between: undo.clone().multiply(facing(holder)) })
    })
    if (list.length > 4) hands.push({ side, wrist, frame: undo.multiply(facing(wrist)), fingers: list })
  }
  return hands
}
const local = (rotation: Vec, entry: Entry) => new Quaternion().setFromEuler(new Euler(...rotation.map(MathUtils.degToRad) as Vec, entry.object.rotation.order))

/** Turns rotations stored bone by bone into rotations relative to the hand. */
function accumulate(header: Header, turns: Quaternion[]) {
  const result: Quaternion[] = []
  header.bones.forEach(([name], i) => result.push(i === 0 ? new Quaternion() : name.endsWith('1') ? turns[i].clone() : result[i - 1].clone().multiply(turns[i])))
  return result
}
function read({ header, starts, values }: Library, take: number, frame: number) {
  const { frames } = header.takes[take]
  return header.bones.map((_, bone) => {
    const [x, y, z] = [0, 1, 2].map(c => values[starts[take] + (bone * 3 + c) * frames + frame] / 32767)
    return new Quaternion(x, y, z, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)))
  })
}

/** Local rotations of every finger bone at one frame, and how far the wrist turned. */
function solve(library: Library, hand: Hand, take: number, frame: number) {
  const mirror = (q: Quaternion) => hand.side === 'left' ? q.set(-q.x, -q.y, q.z, q.w) : q
  const turns = read(library, take, frame).map(mirror), all = accumulate(library.header, turns), placed: Quaternion[] = []
  const locals = hand.fingers.map(({ source, parent, offset, between }) => {
    const turn = all[source].multiply(offset)
    placed.push(turn)
    return (parent < 0 ? between : placed[parent]).clone().invert().multiply(turn).normalize()
  })
  return { locals, wrist: hand.frame.clone().invert().multiply(turns[0]).multiply(hand.frame) }
}

/** Keys a take from `start` on. Keys outside its length stay as they are. */
export function bakeHands(library: Library, hands: Hand[], doc: Project, id: string, { start, repeats = 1, wrist = true, speed = 1 }: { start: number, repeats?: number, wrist?: boolean, speed?: number }) {
  const take = library.header.takes.findIndex(t => t.id === id)
  if (take < 0) throw new Error('Unknown hand motion.')
  const { frames } = library.header.takes[take], cycle = Math.max(1, Math.round((frames - 1) / library.header.fps * doc.fps / speed)), end = start + cycle * repeats
  const items = { ...doc.items }
  for (const hand of hands) {
    const entries = [...hand.fingers.map(f => f.entry), ...wrist ? [hand.wrist] : []], tracks: Track[] = entries.map(() => ({})), last: (Vec | undefined)[] = []
    for (let frame = start; frame <= end; frame++) {
      const at = ((frame - start) % cycle || (frame === end ? cycle : 0)) / cycle * (frames - 1)
      const pose = solve(library, hand, take, Math.round(at))
      const base = wrist && local(sample(doc.items[hand.wrist.id], 'rotation', frame), hand.wrist)
      const turns = base ? [...pose.locals, base.multiply(pose.wrist)] : pose.locals
      turns.forEach((q, i) => {
        last[i] = continuousEuler(new Euler().setFromQuaternion(q, entries[i].object.rotation.order), last[i])
        tracks[i][frame] = last[i]!.map(v => Math.round(v * 100) / 100) as Vec
      })
    }
    entries.forEach((entry, i) => {
      const item: Item = items[entry.id], old = Object.entries(item.keys.rotation ?? {}).filter(([frame]) => +frame < start || +frame > end)
      items[entry.id] = { ...item, keys: { ...item.keys, rotation: { ...Object.fromEntries(old), ...tracks[i] } } }
    })
  }
  return { items, end }
}

/** Softly curled fingers, which look natural when no hand motion is set. */
export function restingHands(library: Library, hands: Hand[], doc: Project): [string, Item][] {
  return hands.flatMap(hand => {
    const { locals } = solve(library, hand, library.header.takes.findIndex(t => t.id === 'Rest'), 0)
    return hand.fingers.map(({ entry }, i): [string, Item] => [entry.id, { ...doc.items[entry.id],
      rotation: continuousEuler(new Euler().setFromQuaternion(locals[i], entry.object.rotation.order)) }])
  })
}
