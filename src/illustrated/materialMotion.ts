import { Bone, Box3, Euler, InstancedMesh, Mesh, SkinnedMesh, Vector3, type Object3D } from 'three'
import type { RigMaterial } from '../rigMaterials'
import { matchInk } from './geometry'
import type { BoneSpec, Part } from './types'

export type Profiles = ReadonlyMap<Object3D, RigMaterial>
export type MotionKind = NonNullable<BoneSpec['secondary']> | Exclude<RigMaterial['kind'], 'rigid' | 'metal'>

function anatomy(node: Object3D) {
  if (!(node instanceof Bone)) return false
  if (/^Canopy(?:Fringe|Elbow)_/i.test(node.name) || node.userData.canopyElbowFraction != null) return true
  const id = node.name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^mixamorig\d*/, '')
  return /^(?:left|right|l|r)?(?:root|armature|hips?|pelvis|spine|chest|upperchest|neck|head|jaw|eyes?|shoulder|clavicle|(?:upper|fore|lower)?arm|elbow|wrist|palm|hand(?:thumb|index|middle|ring|little|pinky)?|(?:up|upper|lower)?leg|thigh|shin|knee|ankle|foot|heel|toe(?:base)?)\d*(?:l|r|end)?$/.test(id)
}

// Keep anatomy, its ancestors and the existing sleeve solvers independent
// of accessory edits. A tagged hair root is still safe to adjust.
function drivesBody(node: Object3D): boolean {
  return anatomy(node) || node.children.some(drivesBody)
}

export function protectedJoint(node: Object3D): boolean {
  return node instanceof Bone && drivesBody(node)
}

function kindOf(node: Object3D, profile?: RigMaterial): MotionKind | undefined {
  if(node.userData.swgstudioPhysicsBaked===true)return
  if (profile) {
    if (profile.kind === 'metal' || profile.kind === 'rigid' || !profile.motion || profile.pin === 1) return
    return profile.kind
  }
  const tagged = node.userData.swgstudioSpring
  if (node instanceof Bone && (tagged === 'hair' || tagged === 'jewelry' || tagged === 'ear' ||
    tagged === 'tail' || tagged === 'fabric' || tagged === 'silk')) return tagged
}

type Position = Mesh['geometry']['attributes'][string]
type Surface = { mesh: Mesh; position: Position; original: Float32Array; weights: Float32Array; corners?:Uint32Array }

export function positions(mesh: Mesh) {
  const a = mesh.geometry.attributes.position
  const values = new Float32Array(3 * a.count)
  for (let i = 0; i < a.count; ++i) {
    values[3 * i] = a.getX(i)
    values[3 * i + 1] = a.getY(i)
    values[3 * i + 2] = a.getZ(i)
  }
  return values
}

export function part(mesh: Mesh, positions: Float32Array): Part {
  const index = mesh.geometry.index
  const indices = index ? new Uint32Array(index.array) : Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
  return { name: mesh.name, materialName: '', positions, indices, normals: new Float32Array() }
}

// Skin and morph data remain untouched. Use a temporary offset in bind
// space for a loose, separately painted surface with no accessory joints.
// Preserve the exact paint-to-ink offset, even when the winding is reversed.
export class LooseSurface {
  private readonly offset = new Vector3()
  private readonly turn = new Euler()
  constructor(readonly layers: Surface[], private readonly direction: Vector3, readonly freeLength:number) {}
  bend(angle: Vector3) {
    const { x, y, z } = this.offset.copy(this.direction)
      .applyEuler(this.turn.set(angle.x, angle.y, angle.z)).sub(this.direction)
    for (const { position, original, weights } of this.layers) {
      for (let i = 0; i < weights.length; ++i) {
        const k = weights[i]
        if (!k) continue
        const j = i * 3
        position.setXYZ(i, original[j] + k * x, original[j + 1] + k * y, original[j + 2] + k * z)
      }
      position.needsUpdate = true
    }
  }
  restore() {
    for (const { position, original, weights } of this.layers) {
      for (let i = 0; i < weights.length; ++i) if (weights[i])
        position.setXYZ(i, original[i * 3], original[i * 3 + 1], original[i * 3 + 2])
      position.needsUpdate = true
    }
  }
}

function surface(mesh: Mesh, profile: RigMaterial, parent: Object3D, paintHeight: number, ink?: Mesh) {
  const { kind, pin } = profile
  const position = mesh.geometry.attributes.position
  const original = positions(mesh)
  const box = new Box3().setFromArray(original), size = box.getSize(new Vector3())
  // Hanging fabric, hair and pendants attach at the top. Tails can project
  // sideways or behind the hips. Find the end nearest the bind-space joint.
  let axis = 1, sign = -1
  if (kind === 'tail') {
    axis = size.z >= Math.max(size.x, size.y) ? 2 : size.x > size.y ? 0 : 1
    const pivot = new Vector3()
    if (mesh instanceof SkinnedMesh && parent instanceof Bone) {
      const inverse = mesh.skeleton.boneInverses[mesh.skeleton.bones.indexOf(parent)]
      if (inverse) pivot.setFromMatrixPosition(inverse.clone().invert()).applyMatrix4(mesh.bindMatrix.clone().invert())
    } else mesh.worldToLocal(parent.getWorldPosition(pivot))
    if (pivot.getComponent(axis) < box.getCenter(new Vector3()).getComponent(axis)) sign = 1
  }
  const length = size.getComponent(axis)
  if (!Number.isFinite(length) || length <= 0) return
  const start = (sign === 1 ? box.min : box.max).getComponent(axis)
  const weights = new Float32Array(position.count)
  for (let i = 0; i < position.count; ++i) {
    const free = Math.max(0, sign * (original[i * 3 + axis] - start) / length - pin)
    // Pendants swing as one link. Soft parts bend more near their ends.
    weights[i] = length * free * (kind === 'jewelry' ? 1 : free / Math.max(1 - pin, 1e-6))
  }
  const layers:Surface[] = [{ mesh, position, original, weights }]
  if (ink) {
    const outline = positions(ink)
    // Illustrated ink thickness is relative to the character, even for
    // a small earring. Both layers share the same mesh bind space.
    const size = mesh.userData.swgstudioPaint ? Math.max(length, paintHeight) : length
    const corners = matchInk(part(mesh, original), part(ink, outline), size)
    if (!corners) return
    layers.push({ mesh:ink, corners, position: ink.geometry.attributes.position, original: outline,
      weights: Float32Array.from(corners, vertex => weights[vertex]) })
  }
  return new LooseSurface(layers, new Vector3().setComponent(axis, sign), length * (1-pin))
}

type MotionPart = { parent: Object3D; kind: MotionKind; sheet?: LooseSurface }
export type Plan = { root: Object3D; parts: Map<Object3D, MotionPart>; excluded: Map<Object3D, string>; current: () => boolean; fringe:boolean }
const plans = new WeakMap<Profiles, Plan>()

export function isInk(mesh: Mesh) {
  return mesh.userData.swgstudioInk === true || /^(ink|outlines?)[_ ]/i.test(mesh.name)
}

function skinDriver(mesh: SkinnedMesh, hasSpring: (joint: Object3D) => boolean) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes
  if (!mesh.skeleton || !skinIndex || !skinWeight || skinIndex.count !== skinWeight.count) return
  const mass = new Map<Bone, number>()
  for (let i = 0; i < skinIndex.count; ++i) for (let j = 0; j < skinIndex.itemSize; ++j) {
    const value = skinWeight.getComponent(i, j)
    if (value <= 0) continue
    const bone = mesh.skeleton.bones[skinIndex.getComponent(i, j)]
    if (!bone) return
    if (!mass.has(bone) && (hasSpring(bone) || /^Canopy(?:Fringe|Elbow)_/.test(bone.name))) return
    mass.set(bone, (mass.get(bone) ?? 0) + value)
  }
  // A long coat can span many joints. Protect combined head-to-foot body
  // geometry without rejecting garments solely on the number of joints.
  if (mass.size>8){
    const anatomy=[...mass.keys()].map(b=>b.name).join(' ')
    if(/head|jaw|eye/i.test(anatomy) && /leg|thigh|foot|toe/i.test(anatomy)) return
  }
  return [...mass.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
}

export function motionPlan(root: Object3D, profiles: Profiles): Plan {
  const cached = plans.get(profiles)
  if (cached?.root === root && cached.current()) return cached
  const parts = new Map<Object3D, MotionPart>(), excluded = new Map<Object3D, string>()
  const owners = new Map<ArrayBufferLike, number>(), outlines: Mesh[] = []
  const paint = new Box3(), watched = new Map<Mesh, Position>()
  let fringe=false
  root.traverse(node => {
    if (node instanceof Mesh) {
      const { attributes, boundingBox } = node.geometry
      if (node.userData.swgstudioPaint && boundingBox) paint.union(boundingBox)
      const buffer = attributes.position?.array.buffer
      if (buffer) owners.set(buffer, (owners.get(buffer) ?? 0) + 1)
      const ink = isInk(node)
      if (ink) outlines.push(node)
      watched.set(node, attributes.position)
    }
    if (!(node instanceof Bone) || !node.parent) return
    if(/^CanopyFringe_[LR]_/.test(node.name))fringe=true
    const kind = kindOf(node, profiles.get(node))
    if (!kind) return
    if (protectedJoint(node)) excluded.set(node, 'This joint already drives the body or a sleeve.')
    else parts.set(node, { parent: node.parent, kind })
  })
  const hasSpring = (node: Object3D | null): boolean => {
    for (let joint = node; joint; joint = joint.parent)
      if (parts.has(joint) || joint instanceof Bone && (joint.userData.spring||profiles.has(joint)||joint.userData.swgstudioPhysicsBaked===true)) return true
    return false
  }
  const separate = (mesh: Mesh) => {
    const pos = mesh.geometry.attributes.position
    return !(mesh instanceof InstancedMesh) && pos?.itemSize === 3 && pos.array instanceof Float32Array &&
      owners.get(pos.array.buffer) === 1 && !mesh.morphTargetInfluences?.length &&
      !mesh.userData.swgstudioFace && !mesh.userData.psdLayer && !Array.isArray(mesh.material)
  }
  for (const [node, profile] of profiles) {
    const kind = kindOf(node, profile)
    if (!kind || !(node instanceof Mesh)) continue
    if (isInk(node)) { excluded.set(node, 'Edit the painted surface to move its outline.'); continue }
    if (!separate(node)) { excluded.set(node, 'Use a separate surface without shared geometry or face shapes.'); continue }
    const parent = node instanceof SkinnedMesh ? skinDriver(node, hasSpring) : node.parent
    if (!parent || hasSpring(parent)) {
      excluded.set(node, 'This mesh follows the skeleton. Adjust its accessory bones instead.')
      continue
    }
    const ink = outlines.filter(o => o.parent === node.parent && o.name.replace(/^(ink|outlines?)[_ ]/i, '') === node.name)
    const sheet = ink.length > 1 || ink[0] && !separate(ink[0]) ? undefined :
      surface(node, profile, parent, paint.max.y - paint.min.y, ink[0])
    if (sheet) parts.set(node, { parent, kind, sheet })
    else excluded.set(node, 'This surface needs room to bend and a matching outline.')
  }
  // Wire display uses a separate non-indexed geometry. Rebind when the
  // display pass changes so preview never writes to the wrong buffer.
  const current = () => {
    for (const [mesh, pos] of watched) if (mesh.geometry.attributes.position !== pos) return false
    return true
  }
  const plan = { root, parts, excluded, current, fringe }
  plans.set(profiles, plan)
  return plan
}

export function materialMotionSupport(root: Object3D, profiles: Profiles) {
  return motionPlan(root, profiles).excluded
}
