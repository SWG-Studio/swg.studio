import * as ort from 'onnxruntime-web/webgpu'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import type { Engine } from './pipeline'
import type { GraphName } from './packing'

const layers = 28, width = 896, vocabulary = 33036
type Load = (name: GraphName) => Promise<{ graph: Uint8Array, data: Uint8Array }>
export type Device = 'webgpu' | 'wasm'

/** A graphics card is used when the browser offers one that can hold the model. */
export async function pickDevice(): Promise<Device> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null)
  return adapter && !adapter.info?.isFallbackAdapter && adapter.limits.maxStorageBufferBindingSize >= 2 ** 28 ? 'webgpu' : 'wasm'
}

export async function createEngine(load: Load, device: Device): Promise<Engine> {
  ort.env.wasm.wasmPaths = { wasm }
  ort.env.logLevel = 'error'
  if (!self.crossOriginIsolated) ort.env.wasm.numThreads = 1
  const sessions = new Map<GraphName, Promise<ort.InferenceSession>>()
  const session = (name: GraphName, preferred?: ort.InferenceSession.SessionOptions['preferredOutputLocation']) => {
    let ready = sessions.get(name)
    if (!ready) sessions.set(name, ready = load(name).then(({ graph, data }) => {
      if (name === 'writer') readTable(data)
      return ort.InferenceSession.create(graph, { executionProviders: [device], externalData: [{ path: name + '.bin', data }], preferredOutputLocation: preferred })
    }))
    return ready
  }
  const floats = (data: Float32Array, dims: number[]) => new ort.Tensor('float32', data, dims)
  const run = async (name: GraphName, feeds: Record<string, ort.Tensor>) => {
    const out = Object.values(await (await session(name)).run(feeds))[0]
    return await out.getData() as Float32Array
  }
  const cached = Array.from({ length: layers }, (_, i) => [`${i}.key`, `${i}.value`]).flat()

  // The writer reads tokens with the same table that scores them, so there is no second copy to download.
  // That table is the last weight in its file, followed by one scale for every 32 numbers.
  let table: { rows: Uint8Array, scales: Float32Array } | undefined
  const readTable = (data: Uint8Array) => {
    const scales = vocabulary * width / 32 * 4, at = data.byteLength - scales - vocabulary * width
    table = { rows: data.slice(at, at + vocabulary * width), scales: new Float32Array(data.slice(-scales).buffer) }
  }
  const words = (tokens: number[]) => {
    const { rows, scales } = table!, out = new Float32Array(tokens.length * width)
    tokens.forEach((id, t) => { for (let i = 0; i < width; i++) out[t * width + i] = (rows[id * width + i] - 128) * scales[id * width / 32 + (i >> 5)] })
    return out
  }

  return {
    samples: 8192,
    // Each try takes a few seconds on a graphics card and minutes without one.
    tries: device === 'webgpu' ? 4 : 2,
    shape: (points, queries) => run('shape', { points: floats(points, [1, points.length / 6, 6]), queries: floats(queries, [1, 512, 6]) }),
    surface: (points, queries) => run('surface', { points: floats(points, [1, points.length / 6, 6]), queries: floats(queries, [1, 384, 6]) }),
    async weights(codes, surface, points) {
      const features = await run('bones', { codes: floats(codes, [1, 4, 5]), surface: floats(surface, [1, 384, 512]) })
      return run('weights', { points: floats(points, [1, points.length / 6, 6]), features: floats(features, [1, 388, 768]) })
    },
    async write(prefix) {
      const place = device === 'webgpu' ? 'gpu-buffer' : 'cpu'
      const writer = await session('writer', Object.fromEntries([['logits', 'cpu'], ...cached.map(k => ['present.' + k, place])]))
      let past: Record<string, ort.Tensor> = Object.fromEntries(cached.map(k => ['past.' + k, floats(new Float32Array(0), [1, 8, 0, 128])]))
      let length = 0, opening: Float32Array | undefined = prefix
      const free = () => { for (const tensor of Object.values(past)) tensor.dispose() }
      return {
        async next(tokens) {
          let embeds = words(tokens)
          if (opening) {
            const joined = new Float32Array(opening.length + embeds.length)
            joined.set(opening)
            joined.set(embeds, opening.length)
            embeds = joined
            opening = undefined
          }
          const added = embeds.length / width
          length += added
          const out = await writer.run({ embeds: floats(embeds, [1, added, width]), last: new ort.Tensor('int32', [length - 1], [1]), total: new ort.Tensor('int32', [length], []), ...past })
          free()
          past = Object.fromEntries(cached.map(k => ['past.' + k, out['present.' + k]]))
          return out.logits.data as Float32Array
        },
        close: free,
      }
    },
  }
}
