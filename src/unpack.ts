// Turns a Draco-compressed GLB, such as Rodin's, into a plain one. This happens once, when a model comes in,
// so everything that reads the file later (rigging, simplifying, exports, live guests) works the same on it.
import type { BufferGeometry, InterleavedBufferAttribute, TypedArray } from 'three'
import { pad, read, write } from './autorig/glb'

const name = 'KHR_draco_mesh_compression'
const kinds: Record<number, string> = { 5120: 'Int8Array', 5121: 'Uint8Array', 5122: 'Int16Array', 5123: 'Uint16Array', 5125: 'Uint32Array', 5126: 'Float32Array' }
type View = { buffer: number, byteOffset?: number, byteLength: number, byteStride?: number, target?: number }
/** Left out of the published types. */
type Decoder = { decodeDracoFile: (data: ArrayBuffer, done: (geometry: BufferGeometry) => void, ids: Record<string, number>, types: Record<string, string>, space: undefined, failed: (error: unknown) => void) => Promise<void> }
type Packed = { bufferView: number, attributes: Record<string, number> }

/** The text at the start of a GLB, which lists what is in it. */
async function listing(file: Blob) {
  const head = new DataView(await file.slice(0, 20).arrayBuffer())
  if (head.byteLength < 20 || head.getUint32(0, true) !== 0x46546c67) return ''
  return file.slice(20, 20 + head.getUint32(12, true)).text()
}

/** Returns a file that is not compressed as it is. */
export async function unpack(file: Blob): Promise<Blob> {
  if (!(await listing(file)).includes(`"${name}"`)) return file
  const { json, body } = read(await file.arrayBuffer())
  const views = json.bufferViews as unknown as View[], chunks = views.map(view => body.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength))
  const { DRACOLoader } = await import('three/addons/loaders/DRACOLoader.js'), loader = new DRACOLoader() as InstanceType<typeof DRACOLoader> & Decoder
  const store = (array: TypedArray, stride?: number, target?: number) => {
    chunks.push(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
    views.push({ buffer: 0, byteLength: array.byteLength, byteStride: stride, target })
    return views.length - 1
  }
  const emptied = new Set<number>()
  try {
    for (const { primitives } of json.meshes ?? []) for (const primitive of primitives) {
      const extensions = primitive.extensions as Record<string, unknown> | undefined, packed = extensions?.[name] as Packed | undefined
      if (!packed) continue
      const types = Object.fromEntries(Object.keys(packed.attributes).map(key => [key, kinds[json.accessors[primitive.attributes[key]].componentType as number]]))
      const geometry = await new Promise<BufferGeometry>((resolve, reject) => {
        // The decoder keeps the bytes it is given, so it gets a copy.
        void loader.decodeDracoFile(chunks[packed.bufferView].slice().buffer, resolve, packed.attributes, types, undefined, reject)
      }).catch(() => { throw new Error('This compressed model could not be read. The file may be damaged.') })
      for (const key of Object.keys(packed.attributes)) {
        const attribute = geometry.getAttribute(key), woven = (attribute as InterleavedBufferAttribute).data
        const array = woven?.array ?? attribute.array, stride = (woven?.stride ?? attribute.itemSize) * array.BYTES_PER_ELEMENT
        const accessor = json.accessors[primitive.attributes[key]]
        delete accessor.byteOffset
        Object.assign(accessor, { bufferView: store(array, pad(stride) === stride ? stride : undefined, 34962), count: attribute.count })
      }
      if (geometry.index) {
        if (typeof primitive.indices !== 'number') primitive.indices = json.accessors.push({ type: 'SCALAR' }) - 1
        const accessor = json.accessors[primitive.indices as number]
        // Decoding always gives separate triangles and whole numbers of four bytes.
        for (const key of ['byteOffset', 'min', 'max']) delete accessor[key]
        Object.assign(accessor, { bufferView: store(geometry.index.array, undefined, 34963), componentType: 5125, count: geometry.index.count })
        primitive.mode = 4
      }
      delete extensions![name]
      if (!Object.keys(extensions!).length) delete primitive.extensions
      emptied.add(packed.bufferView)
    }
  } finally { loader.dispose() }
  // Other entries point to these by number, so they stay, with next to nothing in them.
  for (const at of emptied) { chunks[at] = new Uint8Array(4); views[at] = { buffer: 0, byteLength: 4 } }
  let size = 0
  views.forEach((view, i) => { view.byteOffset = size; size += pad(chunks[i].length) })
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const left = (json[key] as string[] | undefined)?.filter(used => used !== name)
    if (left?.length) json[key] = left
    else delete json[key]
  }
  return new Blob([write(json, chunks)], { type: 'model/gltf-binary' })
}
