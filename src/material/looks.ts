// Puts material settings on the models. Standard, Cel, GLB export and previews all read the result.
import * as T from 'three/webgpu'
import { settings, type Pictures, type Setting, type Surface, type Tint } from './surface'
import { recipeOf, Textures, type TextureSet } from './textures'
import { readEye, tintEye } from '../npc/eye'

type Physical = T.MeshPhysicalMaterial
const plain = new T.MeshPhysicalMaterial()
/** Every material can take a coat, sheen, glass and the rest. They cost nothing until they are used. */
export function physical(source: T.MeshStandardMaterial): Physical {
  if (source instanceof T.MeshPhysicalMaterial) return source
  const next = new T.MeshPhysicalMaterial()
  T.MeshStandardMaterial.prototype.copy.call(next, source)
  next.defines = { STANDARD: '', PHYSICAL: '' }
  return next
}

type State = { base: Physical, mark?: string, made: T.Texture[] }
const states = new WeakMap<T.Material, State>()
function stateOf(material: Physical) {
  let state = states.get(material)
  if (!state) states.set(material, state = { base: material.clone(), made: [] })
  return state
}
/** The textures a model came with, for freeing its memory. */
export const originals = (material: T.Material) => { const state = states.get(material); return state ? [state.base, ...state.made] : [] }

const cutout = ({ map, alphaTest, transparent }: Physical) => !!map && (alphaTest > 0 || transparent)
const hasOwn = (material: Physical) => {
  const { base } = stateOf(material)
  return !!(base.map || base.normalMap || base.roughnessMap || base.metalnessMap || base.aoMap || base.emissiveMap || base.vertexColors)
}

/** Changes what a model came with, as a character does when its art style changes. Its settings are put back on top at the next draw. */
export function rebase(material: T.Material, change: Partial<T.MeshStandardMaterial>) {
  Object.assign(material, change, { needsUpdate: true })
  const state = states.get(material)
  if (state) { Object.assign(state.base, change); state.mark = undefined }
}

/** Whether the model came with more than plain numbers, so there is something to keep or hide. */
export const dressed = (material: Physical) => {
  const { base } = stateOf(material)
  return hasOwn(material) || base.clearcoat > 0 || base.sheen > 0 || base.transmission > 0 || base.iridescence > 0 || base.anisotropy > 0 || base.opacity < 1 || base.emissive.getHex() > 0
}
/** The settings a model came with. */
export function originalOf(material: Physical, name: string): Surface {
  const { base } = stateOf(material)
  return { name: base.name || name, color: readEye(base.userData.swgEye)?.color ?? '#' + base.color.getHexString(), metalness: base.metalness, roughness: base.roughness }
}

/** The value a setting has now, including what came with the model. */
export function valueOf(material: Physical | undefined, surface: Surface, key: Setting): number {
  const own = surface[key]
  if (own !== undefined) return own
  if (!material || surface.own === false) return settings[key].usual
  const { base } = stateOf(material)
  if (key === 'glow') return base.userData.glow || base.emissive.getHex() ? Math.min(10, base.emissiveIntensity) : 0
  if (key === 'iridescenceThickness') return Math.min(1000, Math.max(100, base.iridescenceThicknessMaximum))
  if (key === 'anisotropyRotation') return (T.MathUtils.radToDeg(base.anisotropyRotation) % 360 + 360) % 360
  if (key === 'occlusion') return Math.min(1, base.aoMapIntensity)
  if (key === 'relief' || key === 'repeat' || key === 'turn') return settings[key].usual
  return base[key]
}
export function tintOf(material: Physical | undefined, surface: Surface, key: Tint): string {
  const own = surface[key]
  if (own) return own
  const from = material && surface.own !== false ? stateOf(material).base : plain
  if (key === 'emissive') return from.userData.glow || !from.emissive.getHex() ? surface.color : '#' + from.emissive.getHexString()
  const color = '#' + (key === 'sheenColor' ? from.sheenColor : from.attenuationColor).getHexString()
  return key === 'sheenColor' && color === '#000000' ? '#ffffff' : color
}

/** Which effects were on last time. Turning one on or off needs a new shader. */
const shapes = new WeakMap<T.Material, string>()

export class Looks {
  private textures: Textures
  private keys = new Set<string>()
  constructor(changed: () => void) { this.textures = new Textures(changed) }
  ready() { return this.textures.ready() }
  begin() { this.keys.clear() }
  end() { this.textures.tidy(this.keys) }

  /** `tangents` says that the mesh carries its own directions for bumps. */
  apply(material: Physical, surface: Surface, pictures: Pictures = {}, tangents = false) {
    const state = stateOf(material), { base } = state, own = surface.own !== false, from = own ? base : plain
    const key = recipeOf(surface, pictures)
    if (key) this.keys.add(key)
    const set = key ? this.textures.get(key, surface, pictures) : undefined
    // While new textures are being drawn, the old ones stay up.
    const waiting = !!key && !set
    const num = (name: Setting) => valueOf(material, surface, name)

    material.name = surface.name
    const eye=own && !set?.color && base.map && readEye(base.userData.swgEye)
    material.color.set(eye ? '#ffffff' : surface.color)
    material.roughness = surface.roughness
    material.metalness = surface.metalness
    for (const name of ['clearcoat', 'clearcoatRoughness', 'sheen', 'sheenRoughness', 'transmission', 'ior', 'thickness', 'iridescence', 'anisotropy', 'specularIntensity'] as const) material[name] = num(name)
    material.iridescenceThicknessMinimum = from.iridescenceThicknessMinimum
    material.iridescenceThicknessMaximum = surface.iridescenceThickness ?? from.iridescenceThicknessMaximum
    material.anisotropyRotation = T.MathUtils.degToRad(num('anisotropyRotation'))
    material.sheenColor.set(tintOf(material, surface, 'sheenColor'))
    if (surface.sheenColor === undefined && from.sheen) material.sheenColor.copy(from.sheenColor)
    // A tint in the depth needs a distance over which it builds up.
    if (surface.depthColor) { material.attenuationColor.set(surface.depthColor); material.attenuationDistance = Math.max(.01, num('thickness') || 1) }
    else { material.attenuationColor.copy(from.attenuationColor); material.attenuationDistance = from.attenuationDistance }

    const picture = own ? base.emissiveMap : null, lit = set?.emissive ?? picture
    if (surface.emissive !== undefined) material.emissive.set(surface.emissive)
    else if (own && base.userData.glow || surface.glow !== undefined && !from.emissive.getHex()) material.emissive.set(lit ? '#ffffff' : surface.color)
    else if (set?.emissive) material.emissive.set('#ffffff')
    else material.emissive.copy(from.emissive)
    material.emissiveIntensity = surface.glow ?? (set?.emissive && !from.emissive.getHex() ? 1 : from.emissiveIntensity)

    const masked = cutout(base)
    material.opacity = surface.opacity ?? (own || masked ? base.opacity : 1)
    material.transparent = material.opacity < 1 || (own || masked) && base.transparent
    material.depthWrite = surface.opacity === undefined ? own || masked ? base.depthWrite : true : material.opacity === 1 && (!base.transparent || base.depthWrite)
    material.vertexColors = (own || masked) && base.vertexColors
    material.aoMapIntensity = num('occlusion')

    const mark = [key, waiting, surface.mapping, surface.repeat, surface.turn, own, tangents, eye && surface.color, set && Object.values(set).map(t => t?.uuid)].join()
    const relief = num('relief')
    if (!waiting && state.mark !== mark) {
      state.mark = mark
      for (const texture of state.made) texture.dispose()
      state.made = []
      const place = (texture?: T.Texture) => {
        if (!texture) return
        const copy = texture.clone()
        copy.channel = surface.mapping === 'box' ? 1 : 0
        copy.repeat.setScalar(num('repeat'))
        copy.rotation = T.MathUtils.degToRad(num('turn'))
        copy.needsUpdate = true
        state.made.push(copy)
        return copy
      }
      const files: TextureSet = { color: place(set?.color), normal: place(set?.normal), packed: place(set?.packed), emissive: place(set?.emissive) }
      material.map = masked && !surface.maps?.color ? base.map : files.color ?? (own ? base.map : null)
      if (eye && base.map && surface.color!==eye.color) {
        const {rgba,width,height}=tintEye(eye,surface.color)
        const canvas=document.createElement('canvas')
        canvas.width=width
        canvas.height=height
        canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba),width,height),0,0)
        const texture=new T.CanvasTexture(canvas)
        texture.flipY=base.map.flipY
        texture.wrapS=base.map.wrapS
        texture.wrapT=base.map.wrapT
        texture.colorSpace=base.map.colorSpace
        state.made.push(texture)
        material.map=texture
      }
      material.normalMap = files.normal ?? (own ? base.normalMap : null)
      material.roughnessMap = files.packed ?? (own ? base.roughnessMap : null)
      material.metalnessMap = files.packed ?? (own ? base.metalnessMap : null)
      material.aoMap = files.packed ?? (own ? base.aoMap : null)
      material.emissiveMap = files.emissive ?? picture
      for (const name of ['clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'iridescenceMap', 'iridescenceThicknessMap', 'anisotropyMap', 'specularIntensityMap', 'specularColorMap'] as const)
        material[name] = own ? base[name] : null
      material.needsUpdate = true
    }
    // Without its own directions, a model reads green the other way up.
    if (state.made.length && material.normalMap !== base.normalMap) material.normalScale.set(relief, tangents ? relief : -relief)
    else material.normalScale.copy(base.normalScale).multiplyScalar(relief)
    const shape = [material.transparent, material.vertexColors, material.transmission > 0, material.clearcoat > 0, material.sheen > 0, material.iridescence > 0, material.anisotropy > 0].join()
    if (shapes.get(material) !== shape) { if (shapes.has(material)) material.needsUpdate = true; shapes.set(material, shape) }
  }
}

export type Wrapping = 'flat' | 'bumpy' | undefined
/** Whether a mesh needs the texture wrapped around it, and whether that has to carry directions for bumps. */
export function wrapping(geometry: T.BufferGeometry, surfaces: Surface[], pictures: Pictures = {}): Wrapping {
  const bare = !geometry.attributes.uv, wrapped = surfaces.filter(s => (bare || s.mapping === 'box') && recipeOf(s, pictures))
  if (bare && surfaces.some(s => s.anisotropy) || wrapped.some(s => bare || s.pattern || s.photo || s.maps?.normal)) return 'bumpy'
  return wrapped.length ? 'flat' : undefined
}

const point = [new T.Vector3(), new T.Vector3(), new T.Vector3()], a = new T.Vector3(), b = new T.Vector3()
/** A copy of the shape with a texture layout from six sides. One tile covers a meter. */
export function wrap(source: T.BufferGeometry, scale: number, bumpy = true) {
  const { position, normal } = source.attributes, corners = source.index?.count ?? position.count
  const from: number[] = [], sides: number[] = [], known = new Map<number, number>(), index = new Uint32Array(corners)
  for (let i = 0; i + 2 < corners; i += 3) {
    const at = [0, 1, 2].map(k => source.index ? source.index.getX(i + k) : i + k)
    at.forEach((v, k) => point[k].fromBufferAttribute(position, v))
    a.subVectors(point[1], point[0]).cross(b.subVectors(point[2], point[0]))
    const [x, y, z] = [Math.abs(a.x), Math.abs(a.y), Math.abs(a.z)], side = x > y && x > z ? a.x > 0 ? 0 : 1 : y > z ? a.y > 0 ? 2 : 3 : a.z > 0 ? 4 : 5
    at.forEach((v, k) => {
      const id = v * 6 + side
      let next = known.get(id)
      if (next === undefined) { known.set(id, next = from.length); from.push(v); sides.push(side) }
      index[i + k] = next
    })
  }
  const gather = (attribute: T.BufferAttribute | T.InterleavedBufferAttribute) => {
    const { itemSize, normalized, array } = attribute, Kind = (normalized ? Float32Array : array.constructor) as new (n: number) => Float32Array, values = new Kind(from.length * itemSize)
    from.forEach((v, i) => { for (let c = 0; c < itemSize; c++) values[i * itemSize + c] = attribute.getComponent(v, c) })
    return new T.BufferAttribute(values, itemSize)
  }
  const next = new T.BufferGeometry()
  for (const [name, attribute] of Object.entries(source.attributes)) if (name !== 'tangent' && name !== 'uv1') next.setAttribute(name, gather(attribute as T.BufferAttribute))
  for (const [name, list] of Object.entries(source.morphAttributes)) if (name !== 'tangent') (next.morphAttributes as Record<string, T.BufferAttribute[]>)[name] = list!.map(m => gather(m as T.BufferAttribute))
  next.morphTargetsRelative = source.morphTargetsRelative
  next.setIndex(new T.BufferAttribute(index, 1))
  for (const { start, count, materialIndex } of source.groups) next.addGroup(start, count, materialIndex)
  const uv = new Float32Array(from.length * 2), tangent = new Float32Array(from.length * 4)
  from.forEach((v, i) => {
    a.fromBufferAttribute(position, v).multiplyScalar(scale)
    const side = sides[i], sign = side % 2 ? -1 : 1
    if (side < 2) { uv.set([-sign * a.z, -a.y], i * 2); b.set(0, 0, -sign) }
    else if (side < 4) { uv.set([a.x, sign * a.z], i * 2); b.set(1, 0, 0) }
    else { uv.set([sign * a.x, -a.y], i * 2); b.set(sign, 0, 0) }
    if (normal) { a.fromBufferAttribute(normal, v); b.addScaledVector(a, -a.dot(b)); if (b.lengthSq() < 1e-8) b.set(0, 1, 0).addScaledVector(a, -a.y) }
    b.normalize().toArray(tangent, i * 4)
    tangent[i * 4 + 3] = 1
  })
  next.setAttribute('uv1', new T.BufferAttribute(uv, 2))
  if (!source.attributes.uv) next.setAttribute('uv', new T.BufferAttribute(uv.slice(), 2))
  if (bumpy) next.setAttribute('tangent', new T.BufferAttribute(tangent, 4))
  next.boundingBox = source.boundingBox
  next.boundingSphere = source.boundingSphere
  next.userData = { ...source.userData }
  return next
}
/** How large a mesh's own unit is in the scene, without the model's scale. */
export function unitOf(mesh: T.Mesh, root: T.Object3D) {
  mesh.updateWorldMatrix(true, false)
  const matrix = new T.Matrix4()
  if (mesh instanceof T.SkinnedMesh && mesh.skeleton.bones[0]) {
    const bone = mesh.skeleton.bones[0]
    bone.updateWorldMatrix(true, false)
    matrix.multiplyMatrices(bone.matrixWorld, mesh.skeleton.boneInverses[0]).multiply(mesh.bindMatrix)
  } else matrix.copy(mesh.matrixWorld)
  const size = (m: T.Matrix4) => Math.cbrt(Math.abs(m.determinant()))
  return size(matrix) / (size(root.matrixWorld) || 1) || 1
}
