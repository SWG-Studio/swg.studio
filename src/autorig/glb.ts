import { Matrix4, SkinnedMesh, Vector3, type Mesh, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Skeleton } from './tokens'
import type { Surface } from './surface'
import type { Rig } from './pipeline'

type Node = { name?: string, children?: number[], mesh?: number, skin?: number, translation?: number[], matrix?: number[], extras?: unknown }
type Primitive = { attributes: Record<string, number>, [key: string]: unknown }
type Json = {
  nodes: Node[], meshes: { primitives: Primitive[], [key: string]: unknown }[], scenes: { nodes: number[] }[], scene?: number
  skins?: { joints: number[], inverseBindMatrices?: number, skeleton?: number, name?: string }[]
  accessors: Record<string, unknown>[], bufferViews: Record<string, unknown>[], buffers: { byteLength: number }[]
  animations?: { channels: { target: { node?: number } }[] }[], [key: string]: unknown
}
type Part = { mesh: Mesh, node: number, primitive: number, matrix: Matrix4, first: number, count: number, skinned: boolean, attached: boolean }
/** A GLB opened for rigging, with every mesh merged into one surface in the model's own space. */
export type Opened = { json: Json, body: Uint8Array, parts: Part[], surface: Surface, bones?: Skeleton & { nodes: number[], inverses: Matrix4[] } }

export const pad = (n: number) => Math.ceil(n / 4) * 4

export function read(data: ArrayBuffer): { json: Json, body: Uint8Array } {
  const view = new DataView(data)
  if (data.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error('This model is not a GLB file.')
  let json: Json | undefined, body = new Uint8Array(0)
  for (let at = 12; at + 8 <= data.byteLength;) {
    const length = view.getUint32(at, true), kind = view.getUint32(at + 4, true), bytes = new Uint8Array(data, at + 8, length)
    if (kind === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes))
    else if (kind === 0x4e4942) body = bytes
    at += 8 + length
  }
  if (!json) throw new Error('This GLB is damaged.')
  return { json, body }
}

export function write(json: Json, chunks: Uint8Array[]) {
  const size = chunks.reduce((sum, c) => sum + pad(c.length), 0)
  json.buffers = [{ ...json.buffers?.[0], byteLength: size }]
  const text = new TextEncoder().encode(JSON.stringify(json)), out = new Uint8Array(12 + 8 + pad(text.length) + 8 + size), view = new DataView(out.buffer)
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true)
  view.setUint32(12, pad(text.length), true); view.setUint32(16, 0x4e4f534a, true)
  out.fill(32, 20, 20 + pad(text.length))
  out.set(text, 20)
  let at = 20 + pad(text.length)
  view.setUint32(at, size, true); view.setUint32(at + 4, 0x4e4942, true)
  at += 8
  for (const chunk of chunks) { out.set(chunk, at); at += pad(chunk.length) }
  return out
}

/**
 * Reads the geometry of a GLB. `placed` gives each mesh its place in the editor, in the order the loader
 * finds them, and leaves out the ones that were deleted. Without it, the file's own places are used.
 */
export async function openModel(data: ArrayBuffer, placed?: (Matrix4 | undefined)[]): Promise<Opened> {
  const { json, body } = read(data)
  // Textures play no part here, so skip decoding them.
  const bare = structuredClone(json)
  for (const key of ['materials', 'textures', 'images', 'samplers', 'animations']) delete bare[key]
  for (const mesh of bare.meshes ?? []) for (const primitive of mesh.primitives) delete primitive.material
  const gltf = await new GLTFLoader().parseAsync(write(bare, [body]).buffer, '')
  const meshes: Mesh[] = []
  gltf.scene.traverse(object => { if ((object as Mesh).isMesh) meshes.push(object as Mesh) })
  gltf.scene.updateMatrixWorld(true)
  placed ??= meshes.map(mesh => mesh.matrixWorld)
  if (meshes.length !== placed.length) throw new Error('This model could not be matched to its file. Save the project, open it again and retry.')
  const about = (object: Object3D | null): { nodes?: number, primitives?: number } => object ? gltf.parser.associations.get(object as never) ?? {} : {}
  const parts: Part[] = [], positions: number[][] = [], triangles: number[][] = [], point = new Vector3()
  const joints = new Set((json.skins ?? []).flatMap(s => s.joints))
  let first = 0
  meshes.forEach((mesh, i) => {
    const place = placed![i], { geometry } = mesh, spots = geometry.attributes.position, skinned = mesh instanceof SkinnedMesh
    let owner: Object3D | null = mesh
    while (owner && about(owner).nodes === undefined) owner = owner.parent
    const node = about(owner).nodes, primitive = about(mesh).primitives ?? 0
    if (node === undefined || !spots || (mesh as { isInstancedMesh?: boolean }).isInstancedMesh) return
    let attached = false
    mesh.traverseAncestors(a => { if (joints.has(about(a).nodes ?? -1)) attached = true })
    // A skinned mesh is stored in the space its bones were bound in and ignores its own place.
    const matrix = skinned ? new Matrix4() : place ?? new Matrix4(), list: number[] = []
    for (let v = 0; v < spots.count; v++) { point.fromBufferAttribute(spots, v).applyMatrix4(matrix); list.push(point.x, point.y, point.z) }
    positions.push(list)
    if (place) {
      const { index } = geometry, corners: number[] = []
      for (let k = 0; k < (index?.count ?? spots.count) - 2; k += 3) for (let c = 0; c < 3; c++) corners.push(first + (index ? index.getX(k + c) : k + c))
      triangles.push(corners)
    }
    parts.push({ mesh, node, primitive, matrix, first, count: spots.count, skinned: skinned as boolean, attached })
    first += spots.count
  })
  const flat = new Float32Array(first * 3), corners = new Uint32Array(triangles.reduce((sum, t) => sum + t.length, 0))
  parts.forEach((part, i) => flat.set(positions[i], part.first * 3))
  triangles.reduce((at, list) => { corners.set(list, at); return at + list.length }, 0)
  if (!corners.length) throw new Error('This model has no surface to rig.')

  const opened: Opened = { json, body, parts, surface: { positions: flat, triangles: corners } }
  if (joints.size) {
    const nodes: number[] = [], inverses: Matrix4[] = []
    for (const { mesh } of parts) if (mesh instanceof SkinnedMesh) mesh.skeleton.bones.forEach((bone, k) => {
      const node = about(bone).nodes
      if (node !== undefined && !nodes.includes(node)) { nodes.push(node); inverses.push(mesh.skeleton.boneInverses[k].clone()) }
    })
    const above = new Map(json.nodes.flatMap((n, i) => (n.children ?? []).map(c => [c, i])))
    const parent = (i: number): number => { const up = above.get(i); return up === undefined ? -1 : nodes.includes(up) ? nodes.indexOf(up) : parent(up) }
    if (nodes.length) opened.bones = { nodes, inverses, joints: inverses.map(m => new Vector3().setFromMatrixPosition(m.clone().invert()).toArray()), parents: nodes.map(parent) }
  }
  return opened
}

/** Adds bones and weights to the file. Materials, textures and everything else stay as they are. */
export function bindModel({ json: source, body, parts, bones }: Opened, rig: Rig, keep: boolean) {
  const json = structuredClone(source), chunks = [body]
  let size = pad(body.length)
  json.accessors ??= []; json.bufferViews ??= []
  const shared = new Map<number, number>()
  for (const accessor of json.accessors) if (typeof accessor.bufferView === 'number') shared.set(accessor.bufferView, (shared.get(accessor.bufferView) ?? 0) + 1)
  const store = (data: Uint16Array | Float32Array, type: string, componentType: number, count: number, target?: number, old?: number) => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    // Skin from an earlier run has the same layout, so the new numbers take its place and the file does not grow.
    const before = old === undefined ? undefined : json.accessors[old], view = before && json.bufferViews[before.bufferView as number]
    if (before && view && before.type === type && before.componentType === componentType && before.count === count && !before.sparse && !before.normalized && !before.byteOffset
      && view.byteLength === bytes.length && !view.byteStride && !view.buffer && shared.get(before.bufferView as number) === 1) {
      if (chunks[0] === body) chunks[0] = body.slice()
      chunks[0].set(bytes, view.byteOffset as number ?? 0)
      return old!
    }
    json.bufferViews.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, ...target && { target } })
    json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType, count, type })
    chunks.push(bytes)
    size += pad(bytes.length)
    return json.accessors.length - 1
  }
  const scene = json.scenes[json.scene ?? 0]
  let nodes: number[], inverses: Matrix4[]
  if (keep) ({ nodes, inverses } = bones!)
  else {
    // The old bones go, along with their motion, unless a mesh hangs from them.
    const old = new Set((json.skins ?? []).flatMap(s => s.joints))
    const holds = (i: number): boolean => json.nodes[i].mesh !== undefined || !!json.nodes[i].children?.some(holds)
    const gone = new Set([...old].filter(i => !holds(i)))
    for (const node of json.nodes) if (node.children) { node.children = node.children.filter(i => !gone.has(i)); if (!node.children.length) delete node.children }
    scene.nodes = scene.nodes.filter(i => !gone.has(i))
    if (json.animations) {
      for (const clip of json.animations) clip.channels = clip.channels.filter(c => !old.has(c.target.node ?? -1))
      json.animations = json.animations.filter(clip => clip.channels.length)
      if (!json.animations.length) delete json.animations
    }
    delete json.skins
    const start = json.nodes.length
    nodes = rig.joints.map((_, i) => start + i)
    rig.joints.forEach((joint, i) => {
      const parent = rig.parents[i], children = rig.parents.flatMap((p, c) => p === i ? [start + c] : [])
      json.nodes.push({ name: rig.names[i], translation: joint.map((v, k) => v - (parent < 0 ? 0 : rig.joints[parent][k])), ...children.length && { children } })
      if (parent < 0) scene.nodes.push(start + i)
    })
    inverses = rig.joints.map(([x, y, z]) => new Matrix4().makeTranslation(-x, -y, -z))
  }
  json.skins ??= []
  const skins = new Map<string, number>(), taken = new Set<number>(), meshOf = new Map<number, number>()
  for (const part of parts) {
    // Props that already hang from a bone keep following it.
    if (keep && part.attached && !part.skinned) continue
    const node = json.nodes[part.node]
    let mesh = meshOf.get(part.node)
    if (mesh === undefined) {
      mesh = node.mesh!
      // Copies of one mesh in different places need weights of their own.
      if (taken.has(mesh)) { json.meshes.push(structuredClone(source.meshes[mesh])); mesh = json.meshes.length - 1 }
      taken.add(mesh)
      meshOf.set(part.node, mesh)
      node.mesh = mesh
      const matrices = inverses.flatMap(m => m.clone().multiply(part.matrix).elements), key = matrices.map(Math.fround).join()
      let skin = skins.get(key)
      if (skin === undefined) {
        json.skins.push({ joints: nodes, inverseBindMatrices: store(new Float32Array(matrices), 'MAT4', 5126, nodes.length) })
        skins.set(key, skin = json.skins.length - 1)
      }
      node.skin = skin
    }
    const { attributes } = json.meshes[mesh].primitives[part.primitive], from = part.first * 4, to = from + part.count * 4
    const { JOINTS_0, WEIGHTS_0 } = attributes
    for (const name of Object.keys(attributes)) if (/^(JOINTS|WEIGHTS)_/.test(name)) delete attributes[name]
    attributes.JOINTS_0 = store(rig.skin.bones.slice(from, to), 'VEC4', 5123, part.count, 34962, JOINTS_0)
    attributes.WEIGHTS_0 = store(rig.skin.weights.slice(from, to), 'VEC4', 5126, part.count, 34962, WEIGHTS_0)
  }
  // Skins that no mesh uses any more would only pile up.
  const used = [...new Set(json.nodes.flatMap(node => node.skin ?? []))].sort((a, b) => a - b)
  json.skins = used.map(i => json.skins![i])
  for (const node of json.nodes) if (node.skin !== undefined) node.skin = used.indexOf(node.skin)
  return write(json, chunks)
}
