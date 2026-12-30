import * as T from 'three'
import { validSheet, type Sheet } from './sheet/spec'
import {validEvents,type SwgEvent} from './swgEvents'
import {validMotion,type Motion} from './avatar/motion'
import {validBodyTake,type BodyTake} from './live/bodyTake'
import { createHeadphones } from './model/headphones'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { buildClip, type MorphClip } from './importAnimation'
import { collectBindings, restoreBindPose } from './rig'
import { protectedJoint } from './illustrated/materialMotion'
import { identifyMaterials, validRigMaterial, type Assignment, type RigMaterial } from './rigMaterials'
import type { AvatarData, Values } from './avatar/keyforms'
import type { AvatarRig } from './avatar/rig'
import { Springs, validSecondary, type Secondary } from './springs'
import { validCorrections, type Corrections } from './avatar/corrections'
import type { Character } from './character/character'
import { validRecipe, type Recipe } from './character/recipe'
import { validCut, validExplode, validShots } from './present'
import { validBuild, type Build } from './build/recipe'
import { faultOf, validPicture, type Pictures, type Surface } from './material/surface'
import { physical, type Wrapping } from './material/looks'
import { readEye } from './npc/eye'

export const shapes = ['Cube', 'Sphere', 'Cylinder', 'Torus', 'Cone', 'Plane'] as const
export type Shape = typeof shapes[number]
export type Kind = Shape | 'Headphones' | 'GLB' | 'Light' | 'Avatar' | 'Character' | 'Build'
export type Vec = [number, number, number]
export const channels = ['position', 'rotation', 'scale'] as const
export type Channel = typeof channels[number]
export type Pass = 'final' | 'clay' | 'wire'
export type Track = Record<number, Vec>
export type Transform = Record<Channel, Vec>
export type Item = Transform & {
  rigMaterial?: RigMaterial
  swgEvents?:SwgEvent[]
  swgShader?:string
  name: string
  hidden?: boolean
  deleted?: boolean
  jointOffset?: Vec
  morphs?: number[]
  mappings?: Record<string,string>
  parameters?: Values
  motion?: Motion
  bodyTake?: BodyTake
  illustrated?: boolean
  corrections?: Corrections
  secondary?: Secondary
  explode?: Explode
  keys: Partial<Record<Channel, Track>>
  light?: { color: string, intensity: number }
}
export type { Surface } from './material/surface'
export type Asset = { id: string, kind: Kind, npcSource?: import('./npc/sources').NpcSource, source?: string, avatar?: AvatarData, recipe?: Recipe, build?: Build }
export type Look = 'standard' | 'cel'
/** Explicit render choices win. New anime characters default to cel shading. */
export const lookOf = ({ environment, assets, items }: Project): Look =>
  environment.look ?? (assets.some(a => a.recipe?.style === 'anime' && !items[a.id]?.deleted) ? 'cel' : 'standard')
/** Shadow is the cosine where light turns to shade. Outline is in pixels at 1080p. */
export type CelSettings = { shadow: number, outline: number, rim: number, shine: number }
export const celDefaults: CelSettings = { shadow: .12, outline: 2, rim: .6, shine: .8 }
export const celRanges: Record<keyof CelSettings, [number, number]> = { shadow: [-1, 1], outline: [0, 8], rim: [0, 2], shine: [0, 2] }
/** A model shown in separate pieces. Out moves them away from the middle, and an axis lines them up. */
export type Explode = { amount: number, axis: 'out' | 'x' | 'y' | 'z', labels?: boolean }
/** Hides one side of the scene. At goes from -1 to 1 across it. */
export type Cut = { axis: 'x' | 'y' | 'z', at: number, flip?: boolean }
/** A camera keyframe. */
export type Shot = View & { frame: number }
/** The picture that the scene is compared with. */
export type Reference = { image: string, width: number, height: number, name: string }
export type View = { eye: Vec, target: Vec, fov: number }
export const workspaces = ['assets', 'character', 'avatar', 'swg'] as const
export type Workspace = typeof workspaces[number]
export type Project = {
  editor?: { workspace: Workspace, selected: string, rig: boolean }
  format: 'swgstudio-1'
  name: string
  assets: Asset[]
  items: Record<string, Item>
  materials: Record<string, Surface>
  /** Pictures that materials and lighting use, by id. */
  images?: Pictures
  environment: { preset: string, intensity: number, rotation: number, exposure: number, look?: Look, cel?: CelSettings, cut?: Cut, camera?: Shot[],
    /** A panorama that lights the scene, by the id of its picture. */
    panorama?: string }
  fps: number
  duration: number
  view?: View
  reference?: Reference
  /** Drawings of one character from several sides. */
  sheet?: Sheet
}
export const zero: Vec = [0, 0, 0]

export function transform(object: T.Object3D): Transform {
  return {
    position: object.position.toArray(),
    rotation: [object.rotation.x, object.rotation.y, object.rotation.z].map(T.MathUtils.radToDeg) as Vec,
    scale: object.scale.toArray(),
  }
}

// Edits replace tracks, so cached sorted frame indices are safe across undo and redo.
const indices = new WeakMap<Track,number[]>()
export function sample(item: Item, channel: Channel, time: number): Vec {
  const track = item.keys[channel]
  if (!track) return item[channel]
  if (track[time]) return track[time]
  let frames = indices.get(track)
  if (!frames) {
    frames = Object.keys(track).map(Number)
    indices.set(track,frames)
  }
  if (!frames.length) return item[channel]
  let right = 0, hi = frames.length
  while (right < hi) {
    const mid = (hi + right) >>> 1
    if (frames[mid] < time) right = mid + 1
    else hi = mid
  }
  if (right === frames.length) return track[frames.at(-1)!]
  const end = frames[right]
  if (!right || time === end) return track[end]
  const start = frames[right - 1]
  return track[start].map((v, i) => T.MathUtils.lerp(v, track[end][i], (time - start) / (end - start))) as Vec
}

export function pose(item: Item, time: number): Transform {
  return { position: sample(item, 'position', time), rotation: sample(item, 'rotation', time), scale: sample(item, 'scale', time) }
}

export function setPose(item: Item, updates: Partial<Transform>, frame: number): Item {
  const next = { ...item, keys: { ...item.keys } }
  for (const channel of channels) {
    const value = updates[channel]
    if (!value) continue
    const keys = next.keys[channel]
    if (keys && Object.keys(keys).length) next.keys[channel] = { ...keys, [frame]: value }
    else next[channel] = value
  }
  return next
}

function geometry(shape: Shape) {
  switch (shape) {
    case 'Cube': return new T.BoxGeometry(1.4, 1.4, 1.4)
    case 'Sphere': return new T.SphereGeometry(0.85, 64, 40)
    case 'Cylinder': return new T.CylinderGeometry(0.73, 0.73, 1.5, 64)
    case 'Cone': return new T.ConeGeometry(0.84, 1.6, 64)
    case 'Plane': return new T.PlaneGeometry(3, 3).rotateX(-Math.PI / 2)
    case 'Torus': return new T.TorusGeometry(.7, .27, 32, 96)
  }
}

export interface Entry {
  rigDefault?: Assignment
  morphClip?:MorphClip
  id: string, root: string, object: T.Object3D, type: 'bone' | 'part' | 'mesh' | 'group' | 'light',
  parent?: string, slots: string[], initial: Item
  /** The pose a bone was saved in, when the file was saved away from its rest pose. */
  posed?: Transform
}

// Use the same sampling rules for viewport playback and offline simulation.
export function seekEntry({object,morphClip,initial}:Entry,item:Item,time:number,dragging=false) {
  if(morphClip && object instanceof T.Mesh && object.morphTargetInfluences){
    const values=morphClip.sample(time)
    values.forEach((v,i)=>{object.morphTargetInfluences![i]=v+(item.morphs?.[i]??0)-(initial.morphs?.[i]??0)})
  }
  if(dragging)return
  const p=pose(item,time)
  object.position.fromArray(p.position)
  object.rotation.set(...p.rotation.map(T.MathUtils.degToRad) as Vec)
  object.scale.fromArray(p.scale)
}

export type Model = {
  rigMaterials: Map<T.Object3D,RigMaterial>
  // Embedded glTF paint is copied verbatim when building an illustrated avatar.
  sourceMaterials?: Map<T.Material, number>
  avatar?: AvatarRig
  character?: Character
  springs?: Springs
  root: T.Object3D
  entries: Entry[]
  slots: Map<string, T.MeshPhysicalMaterial>
  original: Map<T.Mesh, T.Material | T.Material[]>
  pick: Map<T.Object3D, string>
  bindings: ReturnType<typeof collectBindings>
  hulls: Map<T.Mesh, { solid: T.BufferGeometry, hull: T.BufferGeometry }>
  wires: Map<T.Mesh, { solid:T.BufferGeometry, wire:T.BufferGeometry }>
  /** Shapes with a texture wrapped around them, and the shape the model came with. */
  wraps: Map<T.Mesh, { raw:T.BufferGeometry, wrapped:T.BufferGeometry, mode:Wrapping }>
}

export async function makeModel(asset: Asset, fps = 30): Promise<Model> {
  const { id, kind, source } = asset
  let root: T.Object3D
  let avatar: AvatarRig | undefined
  let character: Character | undefined
  let sourceMaterials: Model['sourceMaterials']
  let animated = new Map<T.Object3D, Item['keys']>()
  const morphs=new Map<T.Object3D,MorphClip>()
  let posed = new Map<T.Object3D, Transform>()
  if (kind === 'Headphones') {
    root = createHeadphones()
  } else if (kind === 'GLB' && source) {
    const manager = new T.LoadingManager()
    manager.setURLModifier(url => {
      if (/^(blob:|data:)/.test(url)) return url
      throw new Error('Use a GLB with embedded textures and buffers.')
    })
    const data = await (await fetch(source)).arrayBuffer()
    const gltf = await new GLTFLoader(manager).parseAsync(data, '')
    root = gltf.scene
    posed = restoreBindPose(root)
    sourceMaterials = new Map()
    for (const [object, association] of gltf.parser.associations)
      if (object instanceof T.Material && association?.materials !== undefined)
        sourceMaterials.set(object, association.materials)
    if (gltf.animations[0]) animated = buildClip(gltf.animations[0], root, fps,morphs)
  } else if (kind === 'Avatar') {
    if (!asset.avatar) throw new Error('Missing art meshes.')
    const { AvatarRig } = await import('./avatar/rig')
    avatar = await AvatarRig.create(asset.avatar)
    root = avatar.root
  } else if (kind === 'Character') {
    if (!asset.recipe) throw new Error('Missing character recipe.')
    const { Character } = await import('./character/character')
    character = await Character.create(asset.recipe)
    root = character.root
  } else if (kind === 'Build') {
    if (!asset.build) throw new Error('Missing model parts.')
    const { makeBuild } = await import('./build/build')
    root = await makeBuild(asset.build)
  } else if (kind === 'Light') {
    root = new T.DirectionalLight(0xffffff, 1.5)
    root.position.set(4, 6, 3)
  } else if (kind !== 'GLB') {
    const mat = new T.MeshStandardMaterial({ color: 0xd0cedc, metalness: .18, roughness: .4, side: T.DoubleSide })
    mat.name = 'Porcelain'
    root = new T.Mesh(geometry(kind), mat)
    root.position.y = kind === 'Plane' ? 0 : 1
  } else throw new Error('Missing model data.')

  const entries: Entry[] = []
  const pick = new Map<T.Object3D, string>()
  const slots = new Map<string, T.MeshPhysicalMaterial>()
  const upgraded = new Map<T.Material, T.Material>()
  const upgrade = (material: T.Material) => {
    if (!(material instanceof T.MeshStandardMaterial)) return material
    let next = upgraded.get(material)
    if (!next) {
      upgraded.set(material, next = physical(material))
      const source = sourceMaterials?.get(material)
      if (source !== undefined) sourceMaterials?.set(next, source)
    }
    return next
  }
  const slotIds = new Map<T.Material, string>()
  const original = new Map<T.Mesh, T.Material | T.Material[]>()
  const visit = (object: T.Object3D, parent?: Entry) => {
    let current = parent
    const bone = object instanceof T.Bone
    if (!parent || bone || animated.has(object) || typeof object.userData.psdFolder === 'string' || (object.parent === root && kind === 'Headphones') ||
      (object instanceof T.Mesh && (kind === 'GLB' || kind === 'Build' || avatar || character))) {
      const layer = object.userData.psdLayer
      const splitMesh = object instanceof T.Mesh && /^Hips_\d+$/.test(object.name) && object.material?.name
      const name = object === root ? kind : typeof layer?.name === 'string' ? layer.name :
        typeof object.userData.psdFolder === 'string' ? object.userData.psdFolder :
        splitMesh || (bone || kind === 'Build' ? object.name : object.name.replaceAll('_',' ')) || (bone ? 'Bone ' : 'Mesh ') + entries.length
      if (layer && object instanceof T.Mesh && Number.isInteger(layer.order)) {
        object.renderOrder = layer.order + 1
        for (const material of [object.material].flat()) material.toneMapped = false
      }
      current = {
        id: parent ? id + '.' + entries.length : id, root: id, object, parent: parent?.id, slots: [], posed: posed.get(object),
        morphClip:morphs.get(object),
        type: bone ? 'bone' : object instanceof T.Light ? 'light' : parent ? 'part' : object instanceof T.Mesh ? 'mesh' : 'group',
        initial: { name, ...transform(object), keys: animated.get(object) || {},
          hidden: layer?.hidden === true || undefined,
          morphs: object instanceof T.Mesh ? object.morphTargetInfluences?.slice() : undefined,
          light: object instanceof T.Light ? { color: '#ffffff', intensity: object.intensity } : undefined },
      }
      entries.push(current)
    }
    if (object instanceof T.Mesh) {
      // A raised hand or independently skinned cuff can be completely outside
      // the rest-pose bounding sphere, especially in a close camera crop.
      if(object instanceof T.SkinnedMesh && object.userData.swgstudioPaint===true)
        object.frustumCulled=false
      if (kind==='GLB' && object.userData.swgstudioIllustrated===true) entries[0].initial.illustrated=true
      pick.set(object, current!.id)
      object.material = Array.isArray(object.material) ? object.material.map(upgrade) : upgrade(object.material)
      original.set(object, object.material)
      for (const mat of [object.material].flat()) {
        if (!(mat instanceof T.MeshPhysicalMaterial)) continue
        if (!slotIds.has(mat)) {
          const key = id + ':' + slots.size
          slots.set(key, mat)
          slotIds.set(mat, key)
        }
        const key = slotIds.get(mat)!
        for (const owner of [current!, entries[0]]) if (!owner.slots.includes(key)) owner.slots.push(key)
      }
    }
    for (const child of object.children) visit(child, current)
  }
  visit(root)
  for (const entry of entries) entry.slots.sort((a, b) =>
    Number(slots.get(b)?.name === 'Satin titanium') - Number(slots.get(a)?.name === 'Satin titanium'))
  const springs = kind === 'GLB' ? Springs.create({ root, entries }) : undefined
  const model: Model = { sourceMaterials, rigMaterials:new Map(), root, entries, pick, slots, original, avatar, character, springs, bindings:collectBindings(root,entries), hulls:new Map(), wires:new Map(), wraps:new Map() }
  if(kind==='GLB'||avatar||character)identifyMaterials(model,protectedJoint)
  return model
}

export function append(project: Project, asset: Asset, model: Model, name: string): Project {
  const items = { ...project.items }
  const materials = { ...project.materials }
  let duration = project.duration
  for (const entry of model.entries) {
    items[entry.id] = entry.posed ? { ...entry.initial, ...entry.posed } : entry.initial
    if(entry.morphClip)duration=Math.max(duration,entry.morphClip.end)
    for (const track of Object.values(entry.initial.keys)) {
      duration = Math.max(duration,Number(Object.keys(track).at(-1)) || 0)
    }
  }
  items[asset.id] = { ...items[asset.id], name }
  const events=model.root.children[0]?.userData.swgEvents
  if(validEvents(events)&&events.length){
    items[asset.id].swgEvents=events
    duration=Math.max(duration,...events.map(e=>e.frame))
  }
  model.slots.forEach((mat, key) => {
    materials[key] = { name: mat.name || 'Material ' + (Number(key.split(':')[1]) + 1),
      color: readEye(mat.userData.swgEye)?.color ?? '#' + mat.color.getHexString(), metalness: mat.metalness, roughness: mat.roughness }
  })
  return { ...project, duration, assets: [...project.assets, asset], items, materials }
}

export async function starter(models: Map<string, Model>, empty = false) {
  let doc: Project = {
    format: 'swgstudio-1', name: empty ? 'Untitled' : 'Pulse Headphones',
    assets: [], items: {}, materials: {}, fps: 30, duration: 240,
    environment: { preset: 'Studio Softbox', intensity: 1, rotation: 0, exposure: 1 },
  }
  async function add(kind: Kind, name: string) {
    const asset = { id: crypto.randomUUID(), kind }
    const model = await makeModel(asset)
    models.set(asset.id, model)
    doc = append(doc, asset, model, name)
    return doc.items[asset.id]
  }
  if (!empty) {
    const hero = await add('Headphones', 'Headphones')
    hero.keys = { rotation: { 0: zero, 60: [0,90,0], 120: [0,180,0], 180: [0,270,0], 240: [0,360,0] } }
  }
  const key = await add('Light', 'Key Light')
  key.position = [-3, 6, 5]
  key.light = { color: '#fff5e9', intensity: 1.65 }
  const rim = await add('Light', 'Rim Light')
  rim.position = [2, 4, -4]
  rim.light = { color: '#c9cdff', intensity: 2.4 }
  return doc
}

export function validShader(path:unknown):path is string {
  return typeof path==='string' && path.length<=240 && /^shader\/(?:[\w-]+\/)*[\w.-]+\.sht$/i.test(path)
}

export function validReference(r: unknown): r is Reference {
  const { image, width, height, name } = (r ?? {}) as Partial<Reference>
  return typeof image === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(image) && typeof name === 'string' && [width, height].every(n => Number.isInteger(n) && n! > 0 && n! <= 8192)
}

/** Pictures are large, so each one is checked once. */
const pictures = new WeakSet<object>()
export function validate(project: Project) {
  const validNumber = (n: number) => typeof n === 'number' && Number.isFinite(n)
  const vector = (v: Vec) => Array.isArray(v) && v.length === 3 && v.every(validNumber)
  const error = new Error('Invalid SWG Studio project file.')
  if (project?.format !== 'swgstudio-1' || !Array.isArray(project.assets) || typeof project.name !== 'string'
    || !Number.isInteger(project.duration) || project.duration < 1 || project.duration > 100000
    || !validNumber(project.fps) || project.fps < 1 || project.fps > 240
    || !['Studio Softbox','Golden Hour','Moonlight'].includes(project.environment?.preset)
    || ![project.environment.rotation, project.environment.intensity, project.environment.exposure].every(validNumber)
    || (project.view && !(vector(project.view.eye) && vector(project.view.target) && validNumber(project.view.fov)))) throw error
  const { look, cel, cut, camera } = project.environment
  if (cut !== undefined && !validCut(cut) || camera !== undefined && !validShots(camera)) throw error
  if (project.reference !== undefined && !validReference(project.reference)) throw error
  if (project.sheet !== undefined && !validSheet(project.sheet, validReference)) throw error
  if (project.environment.panorama !== undefined && typeof project.environment.panorama !== 'string') throw error
  for (const image of Object.values(project.images ?? {})) if (!pictures.has(image)) {
    if (!validPicture(image)) throw error
    pictures.add(image)
  }
  if (look !== undefined && look !== 'standard' && look !== 'cel') throw error
  if (cel !== undefined && (!cel || typeof cel !== 'object' || (Object.keys(celRanges) as (keyof CelSettings)[]).some(key =>
    !validNumber(cel[key]) || cel[key] < celRanges[key][0] || cel[key] > celRanges[key][1]))) throw error
  const seen = new Set()
  for (const asset of project.assets) {
    if (![...shapes, 'Light', 'GLB', 'Headphones','Avatar','Character','Build'].includes(asset.kind)
      || !/^[a-zA-Z0-9-]+$/.test(asset.id) || seen.has(asset.id) || !project.items[asset.id]
      || (asset.kind === 'Character' && !validRecipe(asset.recipe))
      || (asset.kind === 'Build' && !validBuild(asset.build))
      || (asset.kind === 'GLB' && !/^data:(?:model\/gltf-binary|application\/octet-stream);base64,/.test(asset.source || ''))) throw error
    const source = asset.npcSource
    if (source !== undefined && (!source || asset.kind !== 'GLB' || typeof source.path !== 'string' || typeof source.archive !== 'string'
        || (source.extra !== undefined && (source.cdf !== undefined || source.template !== undefined || !source.path.endsWith('.sat') || !Array.isArray(source.extra) || !source.extra.length || source.extra.length > 32
          || new Set(source.extra).size !== source.extra.length || source.extra.some((p:unknown)=>typeof p !== 'string' || p.length>240 || p.includes('..') || !/^appearance\/mesh\/(?:[\w -]+\/)*[\w. -]+\.(?:lmg|mgn)$/.test(p))))
        || (source.cdf !== undefined && (typeof source.cdf !== 'string' || !/^clientdata\/npc\/[\w-]+\.cdf$/.test(source.cdf)))
        || (source.template !== undefined && (typeof source.template !== 'string' || !/^object\/mobile\/shared_[\w-]+\.iff$/.test(source.template)))
        || (source.rebuilt !== undefined && typeof source.rebuilt!=='boolean')
        || (source.levels !== undefined && (!Number.isInteger(source.levels) || source.levels<1 || source.levels>32))
        || (source.detail !== undefined && (!Number.isInteger(source.detail) || source.detail<0 || source.detail>=(source.levels ?? 1)))
        || ![source.paths, source.warnings, source.nativeInfo ?? []].every(list => Array.isArray(list) && list.length <= 4096 && list.every(x => typeof x === 'string' && x.length <= 2048))
        || ![source.bones, source.meshes, source.textures].every(n => Number.isSafeInteger(n) && n >= 0))) throw error
    seen.add(asset.id)
  }
  for (const [id,item] of Object.entries(project.items)) {
    if(item.rigMaterial!==undefined && !validRigMaterial(item.rigMaterial))throw error
    if(item.bodyTake!==undefined && (!validBodyTake(item.bodyTake) ||
      !project.assets.some(a=>a.id===id && (a.kind==='GLB'||a.kind==='Character'))))throw error
    if(item.illustrated!==undefined && typeof item.illustrated!=='boolean')throw error
    if(item.swgShader!==undefined && item.swgShader!=='' && !validShader(item.swgShader))throw error
    if(item.swgEvents!==undefined&&!validEvents(item.swgEvents))throw error
    if (item.parameters && Object.values(item.parameters).some(v=>!validNumber(v))) throw error
    if (item.motion!==undefined&&!validMotion(item.motion)) throw error
    if (item.corrections !== undefined && !validCorrections(item.corrections)) throw error
    if (item.secondary !== undefined && !validSecondary(item.secondary)) throw error
    if (item.explode !== undefined && !validExplode(item.explode)) throw error
    if (item.jointOffset && !vector(item.jointOffset)) throw error
    if (item.morphs && (!Array.isArray(item.morphs) || !item.morphs.every(validNumber))) throw error
    if (item.mappings && Object.values(item.mappings).some(v=>typeof v !== 'string')) throw error
    if (typeof item.name !== 'string' || !item.keys || (item.light && (!validNumber(item.light.intensity) || typeof item.light.color !== 'string'))) throw error
    for (const channel of channels) {
      if (!vector(item[channel])) throw error
      for (const [frame, v] of Object.entries(item.keys[channel] || {}))
        if (!Number.isInteger(+frame) || +frame < 0 || +frame > project.duration || !vector(v)) throw error
    }
  }
  for (const mat of Object.values(project.materials)) if (typeof mat.name !== 'string' || typeof mat.color !== 'string'
    || !validNumber(mat.roughness) || !validNumber(mat.metalness) || faultOf(mat)) throw error
}
