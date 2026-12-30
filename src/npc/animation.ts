import * as T from 'three'
import {Block, motion} from '../swgImport'
import {buildClip} from '../importAnimation'
import type {Entry, Item, Project, Vec} from '../project'
import type {SwgEvent} from '../swgEvents'
import type {TreLibrary} from './treLibrary'

const catalogs = new WeakMap<TreLibrary, string[]>()
export function animationCatalog(library: TreLibrary) {
  let paths = catalogs.get(library)
  if (!paths) {
    paths = library.entries.filter(path => path.endsWith('.ans')).sort()
    catalogs.set(library, paths)
  }
  return paths
}

export function filterClips(paths: string[], query: string, table?: Set<string>) {
  const words = query.trim().toLowerCase().replaceAll('\\','/').split(/\s+/)
  return paths.filter(path => (!table || table.has(path)) && words.every(word => path.includes(word)))
}

// Logical animation tables can wrap clips in blends, speed selectors and
// direction controllers. Collect concrete references inside those forms too.
function references(bytes: Uint8Array, ext: 'lat'|'ans') {
  const text = new TextDecoder('latin1').decode(bytes).replaceAll('\\','/').toLowerCase()
  return new Set(text.match(new RegExp('(?:appearance/|animation/)[a-z0-9_./ -]{1,480}\\.'+ext+'(?=\\0|$)','g')) ?? [])
}

export async function modelAnimations(library: TreLibrary, path: string) {
  const clips = new Set<string>(), missing: string[] = []
  if (path.endsWith('.sat') && library.has(path)) {
    const tables = references(await library.read(path),'lat')
    if (tables.size > 16) throw Error('Too many animation tables for one appearance.')
    for (const table of tables) {
      if (!library.has(table)) { missing.push(table); continue }
      for (const clip of references(await library.read(table),'ans')) clips.add(clip)
    }
  }
  return {clips, missing}
}

type Tracks = Pick<Item['keys'],'position'|'rotation'>
export type NativeClip = {
  path: string, end: number, fps: number, matched: number, total: number, missing: string[],
  speed?:number, repeatFrom?:number, hideHeld?:[number,number], tracks: Map<string,Tracks>, events: SwgEvent[], travel?: Tracks
}

export async function readAnimation(library: TreLibrary, path: string, entries: Entry[], fps: number): Promise<NativeClip> {
  if (!path.endsWith('.ans') || !library.has(path)) throw Error('Choose a clip in the linked game archives.')
  const file = new Block(await library.read(path))
  const packed = file.all('CKAT').length
  if (!packed && !file.all('KFAT').length) throw Error('Unsupported ANS format. Inspect the file in All files.')
  const data = packed ? file.one('CKAT').one('0001') : file.one('KFAT').one('0003')
  const poses = data.one('XFRM').all('XFIN')
  const names = new Set(poses.map(p => p.text(0,p.data.indexOf(0)).toLowerCase()))
  const group = new T.Group(), targets = new Map<T.Bone,Entry>()
  // Decode on detached rest transforms. The visible rig might be posed,
  // mid-playback or edited while an archive read is in flight.
  for (const entry of entries) {
    if (entry.type !== 'bone') continue
    const {object,initial} = entry
    const name = String(object.userData.swgJoint ?? object.name).toLowerCase()
    if (!names.delete(name)) continue
    const bone = new T.Bone()
    bone.name = name
    bone.position.fromArray(initial.position)
    bone.rotation.set(...initial.rotation.map(T.MathUtils.degToRad) as Vec)
    const post = object.userData.swgPost ?? [0,0,0,1]
    if (!Array.isArray(post) || post.length !== 4 || !post.every(Number.isFinite) || Math.abs(Math.hypot(...post)-1) > .001)
      throw Error('Invalid joint orientation. Reopen the model from TRE.')
    bone.userData.swgPost = post
    targets.set(bone,entry)
    group.add(bone)
  }
  if (!targets.size) throw Error('No matching joints. Choose another rig or a clip from its model table.')
  const events: SwgEvent[] = []
  const clip = motion(file,[...targets.keys()],undefined,fps,events,group)
  const keys = buildClip(clip,group,fps)
  const tracks = new Map<string,Tracks>()
  for (const [bone,entry] of targets) {
    const track = keys.get(bone)
    // A constant identity channel is still an instruction to return to bind.
    tracks.set(entry.id,{
      position: track?.position ?? {0:entry.initial.position},
      rotation: track?.rotation ?? {0:entry.initial.rotation}
    })
  }
  const speed=data.all('LOCT')[0]?.float(0)??0
  return {path, speed, end: Math.max(1,Math.round(clip.duration*fps)), fps, tracks, events,
    matched: targets.size, total: poses.length, missing: [...names], travel: keys.get(group)}
}

// Root motion is relative to the character's placement in the scene.
export function placedTracks(clip: NativeClip, root: string, item: Item, travel: boolean) {
  const tracks = new Map(clip.tracks)
  if (travel && clip.travel) {
    const offset = new T.Vector3().fromArray(item.position), scale = new T.Vector3().fromArray(item.scale)
    const rot = new T.Quaternion().setFromEuler(new T.Euler(...item.rotation.map(T.MathUtils.degToRad) as Vec))
    const placed: Tracks = {}
    if (clip.travel.position) placed.position = Object.fromEntries(Object.entries(clip.travel.position).map(([frame,p]) =>
      [frame,new T.Vector3(...p).multiply(scale).applyQuaternion(rot).add(offset).toArray()]))
    if (clip.travel.rotation) {
      const q = new T.Quaternion(), e = new T.Euler()
      let prev = item.rotation
      placed.rotation = {}
      for (const [frame,r] of Object.entries(clip.travel.rotation)) {
        e.set(...r.map(T.MathUtils.degToRad) as Vec)
        e.setFromQuaternion(q.setFromEuler(e).premultiply(rot))
        prev = [e.x,e.y,e.z].map((v,i) => {
          const deg = T.MathUtils.radToDeg(v)
          return deg + 360*Math.round((prev[i]-deg)/360)
        }) as Vec
        placed.rotation[+frame] = prev
      }
    }
    tracks.set(root,placed)
  }
  return tracks
}

export function replacesAnimation(doc: Project, root: string, clip: NativeClip, travel: boolean) {
  const item = doc.items[root]
  return !!item.swgEvents?.length || [...placedTracks(clip,root,item,travel)].some(([id,channels]) =>
    Object.keys(channels).some(k=>k in doc.items[id].keys))
}

export function assignAnimation(doc: Project, root: string, clip: NativeClip, travel: boolean) {
  if (doc.fps !== clip.fps || !doc.items[root]) throw Error('The scene changed. Reload the clip.')
  const items = {...doc.items}
  const tracks = placedTracks(clip,root,items[root],travel)
  for (const [id,channels] of tracks) {
    if (!items[id] || (id !== root && !id.startsWith(root+'.'))) throw Error('The rig changed. Select the clip again.')
    items[id] = {...items[id],keys:{...items[id].keys,...channels}}
  }
  items[root] = {...items[root],swgEvents:clip.events}
  // Preserve the range of other animated objects, camera cuts and events.
  const shared = doc.environment.camera || Object.entries(items).some(([id,item]) =>
    (id !== root && item.swgEvents?.length) || Object.keys(item.keys).some(k => !(k in (tracks.get(id) ?? {}))))
  return {...doc,items,duration:shared ? Math.max(doc.duration,clip.end) : clip.end}
}
