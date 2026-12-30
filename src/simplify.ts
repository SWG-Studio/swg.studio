// Lowers the triangle count of a GLB. Bones, weights, textures, facial shapes and animation stay.
import { MeshoptSimplifier } from 'meshoptimizer/simplifier'
import { pad, read, write } from './autorig/glb'
import type { Session } from './session'

type View = { buffer: number, byteOffset?: number, byteLength: number, byteStride?: number, target?: number }
type Accessor = { bufferView?: number, byteOffset?: number, componentType: number, count: number, type: string, normalized?: boolean, sparse?: Sparse, min?: number[], max?: number[] }
type Sparse = { count: number, indices: { bufferView: number, byteOffset?: number, componentType: number }, values: { bufferView: number, byteOffset?: number } }
const kinds = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array } as const
const parts: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 }

export async function simplifyGLB(data: ArrayBuffer, share: number) {
  await MeshoptSimplifier.ready
  const { json, body } = read(data), accessors = json.accessors as unknown as Accessor[], views = json.bufferViews as unknown as View[]
  if (((json.extensionsRequired ?? []) as string[]).some(name => /draco|meshopt/i.test(name))) throw new Error('This file is compressed in a way that can’t be simplified. Save it as a plain GLB first.')
  const added: Uint8Array[] = []
  /** Tightly packed bytes of an accessor. */
  const bytes = (a: Accessor) => {
    const Kind = kinds[a.componentType as 5126], size = parts[a.type] * Kind.BYTES_PER_ELEMENT, out = new Uint8Array(size * a.count)
    if (a.bufferView === undefined) return { out, size }
    const view = views[a.bufferView], stride = view.byteStride ?? size, fresh = (view.byteOffset ?? 0) < 0
    const from = fresh ? added[-view.byteOffset! - 1] : body, start = (fresh ? 0 : view.byteOffset ?? 0) + (a.byteOffset ?? 0)
    for (let i = 0; i < a.count; i++) out.set(from.subarray(start + i * stride, start + i * stride + size), i * size)
    return { out, size }
  }
  const numbers = (a: Accessor) => {
    const Kind = kinds[a.componentType as 5126], list = new Kind(bytes(a).out.buffer), scale = a.normalized && a.componentType !== 5126 ? 1 / (2 ** (Kind.BYTES_PER_ELEMENT * 8 - (a.componentType === 5120 || a.componentType === 5122 ? 1 : 0)) - 1) : 1
    return Float32Array.from(list, v => v * scale)
  }
  // Some files list only the values that differ, mostly for facial shapes. Write those out in full.
  for (const a of accessors) if (a.sparse) {
    const { count, indices, values } = a.sparse, { out, size } = bytes(a), Index = kinds[indices.componentType as 5123]
    const at = (view: number, offset = 0) => (views[view].byteOffset ?? 0) + offset
    const first = at(indices.bufferView, indices.byteOffset), data = at(values.bufferView, values.byteOffset)
    new Index(body.slice(first, first + count * Index.BYTES_PER_ELEMENT).buffer).forEach((to, i) => out.set(body.subarray(data + i * size, data + (i + 1) * size), to * size))
    views.push({ buffer: 0, byteLength: out.length, byteOffset: -added.length - 1 })
    added.push(out)
    Object.assign(a, { bufferView: views.length - 1, byteOffset: undefined, sparse: undefined })
  }
  const store = (a: Accessor, out: Uint8Array, count: number, target: number) => {
    views.push({ buffer: 0, byteLength: out.length, byteOffset: -added.length - 1, target })
    added.push(out)
    accessors.push({ ...a, bufferView: views.length - 1, byteOffset: undefined, count })
    return accessors.length - 1
  }
  let before = 0, after = 0
  for (const { primitives } of json.meshes) for (const primitive of primitives) {
    if ((primitive.mode ?? 4) !== 4 || primitive.attributes.POSITION === undefined) continue
    const spot = accessors[primitive.attributes.POSITION], positions = numbers(spot)
    const source = typeof primitive.indices === 'number' ? accessors[primitive.indices] : undefined
    const index = source ? Uint32Array.from(new kinds[source.componentType as 5123](bytes(source).out.buffer)) : Uint32Array.from({ length: spot.count }, (_, i) => i)
    before += index.length / 3
    const goal = Math.max(12, Math.floor(index.length / 3 * share)) * 3
    if (index.length <= 36 || goal >= index.length) { after += index.length / 3; continue }
    // Normals and UVs steer the result, so shading and textures stay in place.
    const normals = primitive.attributes.NORMAL === undefined ? undefined : numbers(accessors[primitive.attributes.NORMAL]), uvs = primitive.attributes.TEXCOORD_0 === undefined ? undefined : numbers(accessors[primitive.attributes.TEXCOORD_0])
    const attributes = new Float32Array(spot.count * 5)
    for (let i = 0; i < spot.count; i++) { if (normals) attributes.set(normals.subarray(i * 3, i * 3 + 3), i * 5); if (uvs) attributes.set(uvs.subarray(i * 2, i * 2 + 2), i * 5 + 3) }
    const reduce = (flags: ('Permissive' | 'Prune')[]) => MeshoptSimplifier.simplifyWithAttributes(index, positions, 3, attributes, 5, [.5, .5, .5, 1, 1], null, goal, 1, flags)[0]
    let next = reduce([])
    // Many small islands leave no edges to remove. Let the borders between them move too.
    if (next.length > goal * 1.25) next = reduce(['Permissive', 'Prune'])
    if (!next.length) { after += index.length / 3; continue }
    after += next.length / 3
    const [map, unique] = MeshoptSimplifier.compactMesh(next)
    const pick = (at: number) => {
      const a = accessors[at], { out, size } = bytes(a), wide = pad(size), kept = new Uint8Array(wide * unique)
      for (let i = 0; i < map.length; i++) if (map[i] !== 0xffffffff) kept.set(out.subarray(i * size, (i + 1) * size), map[i] * wide)
      const made = store(a, kept, unique, 34962)
      if (wide !== size) views[accessors[made].bufferView!].byteStride = wide
      if (a.min && a.max && a.type === 'VEC3') {
        const list = numbers(a), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
        for (let i = 0; i < map.length; i++) if (map[i] !== 0xffffffff) for (let c = 0; c < 3; c++) { low[c] = Math.min(low[c], list[i * 3 + c]); high[c] = Math.max(high[c], list[i * 3 + c]) }
        if (!a.normalized) Object.assign(accessors[made], { min: low, max: high })
      }
      return made
    }
    primitive.attributes = Object.fromEntries(Object.entries(primitive.attributes).map(([key, at]) => [key, pick(at)]))
    if (Array.isArray(primitive.targets)) primitive.targets = (primitive.targets as Record<string, number>[]).map(t => Object.fromEntries(Object.entries(t).map(([key, at]) => [key, pick(at)])))
    // compactMesh already rewrote the indices to the kept vertices.
    primitive.indices = store({ componentType: 5125, count: next.length, type: 'SCALAR' }, new Uint8Array(next.slice().buffer), next.length, 34963)
  }
  return { file: new Blob([pack(json, body, views, accessors, added)], { type: 'model/gltf-binary' }), before, after }
}

/** Writes the file again with only the data that is still in use. */
function pack(json: ReturnType<typeof read>['json'], body: Uint8Array, views: View[], accessors: Accessor[], added: Uint8Array[]) {
  const used = new Set<number>(), usedViews = new Map<number, number>(), chunks: Uint8Array[] = []
  for (const { primitives } of json.meshes) for (const p of primitives) {
    for (const at of [...Object.values(p.attributes), ...typeof p.indices === 'number' ? [p.indices] : [], ...(p.targets as Record<string, number>[] ?? []).flatMap(t => Object.values(t))]) used.add(at)
  }
  for (const skin of json.skins ?? []) if (skin.inverseBindMatrices !== undefined) used.add(skin.inverseBindMatrices)
  const samplers = ((json.animations ?? []) as unknown as { samplers: { input: number, output: number }[] }[]).flatMap(a => a.samplers)
  for (const { input, output } of samplers) { used.add(input); used.add(output) }
  const list = [...used].sort((a, b) => a - b), place = new Map(list.map((at, i) => [at, i])), kept: View[] = []
  let size = 0
  const keep = (at: number) => {
    if (!usedViews.has(at)) {
      const view = views[at], start = view.byteOffset ?? 0, data = start < 0 ? added[-start - 1] : body.subarray(start, start + view.byteLength)
      usedViews.set(at, kept.length)
      kept.push({ ...view, byteOffset: size })
      chunks.push(data)
      size += pad(data.length)
    }
    return usedViews.get(at)!
  }
  json.accessors = list.map(at => { const a = accessors[at]; return a.bufferView === undefined ? a : { ...a, bufferView: keep(a.bufferView) } })
  for (const image of (json.images ?? []) as { bufferView?: number }[]) if (image.bufferView !== undefined) image.bufferView = keep(image.bufferView)
  json.bufferViews = kept
  const move = (at: number) => place.get(at)!
  for (const { primitives } of json.meshes) for (const p of primitives) {
    p.attributes = Object.fromEntries(Object.entries(p.attributes).map(([k, at]) => [k, move(at)]))
    if (typeof p.indices === 'number') p.indices = move(p.indices)
    if (Array.isArray(p.targets)) p.targets = (p.targets as Record<string, number>[]).map(t => Object.fromEntries(Object.entries(t).map(([k, at]) => [k, move(at)])))
  }
  for (const skin of json.skins ?? []) if (skin.inverseBindMatrices !== undefined) skin.inverseBindMatrices = move(skin.inverseBindMatrices)
  for (const s of samplers) { s.input = move(s.input); s.output = move(s.output) }
  return write(json, chunks)
}

/** Simplifies a model in the scene to about this many triangles. */
export async function simplify(s: Session, id: string, triangles: number) {
  const asset = s.doc.assets.find(a => a.id === id), model = s.stage.models.get(id)
  if (!asset || !model) throw new Error('Choose a model first.')
  if (asset.kind !== 'GLB' || !asset.source) throw new Error(asset.build ? 'This model is built from parts. Lower the Sides of its round shapes instead.' : 'Only imported and generated GLB models can be simplified.')
  let now = 0
  for (const [mesh] of model.original) now += (mesh.geometry.index ?? mesh.geometry.attributes.position).count / 3
  if (triangles >= now) throw new Error(`This model already has only ${Math.round(now).toLocaleString('en-US')} triangles.`)
  const { file, before, after } = await simplifyGLB(await (await fetch(asset.source)).arrayBuffer(), triangles / now)
  return { id: await s.rebuild(id, file), before: Math.round(before), after: Math.round(after) }
}
