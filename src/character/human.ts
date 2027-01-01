import { settings, type Body } from './recipe'

type Header = {
  version: number, step: number, vertices: number, points: string[]
  parts: Record<Part, [number, number]>
  bones: [string, number][]
  layout: Record<'face'|'skin'|'mouth'|'nail', [number, number, number, number]> & { eye: [number, number] }
  targets: Record<'shape'|'face', [string, number][]>
  arrays: Record<string, [keyof typeof kinds, number, number]>
}
export type Part = 'body'|'teeth'|'lashes'|'suit'|'eyes'
type Delta = { ids: Uint16Array, moves: Int16Array }
const kinds = { f4: Float32Array, u2: Uint16Array, u1: Uint8Array, i2: Int16Array }

/** Splits a packed file into its JSON header and the bytes after it. */
export async function unpack<T>(name: string): Promise<{ header: T, body: ArrayBuffer }> {
  const response = await fetch(new URL('character/' + name, document.baseURI))
  if (!response.ok || !response.body) throw new Error('Character files could not be loaded.')
  const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  const size = new DataView(data).getUint32(0, true)
  return { header: JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size))) as T, body: data.slice(4 + size) }
}

/** The shared base mesh with its shape targets. Lengths are meters once `shape` returns them. */
export class Human {
  readonly vertices: number
  readonly bones: [string, number][]
  readonly points: string[]
  readonly layout: Header['layout']
  /** Per corner: the source vertex and texture coordinates. */
  readonly vertex: Uint16Array
  readonly uv: Float32Array
  readonly bone: Uint8Array
  readonly weight: Uint8Array
  readonly rest: Float32Array
  readonly shapes = new Map<string, Delta>()
  readonly faces = new Map<string, Delta>()
  private index: Uint16Array
  private parts: Header['parts']

  constructor(header: Header, body: ArrayBuffer, readonly mask: ImageBitmap) {
    if (header.version !== 1) throw new Error('Unsupported character files. Reload the editor.')
    const read = <A>(name: string) => {
      const [kind, offset, length] = header.arrays[name]
      return new kinds[kind](body, offset, length) as A
    }
    this.vertices = header.vertices
    this.bones = header.bones
    this.points = header.points
    this.layout = header.layout
    this.parts = header.parts
    this.vertex = read('vertex')
    this.uv = read('uv')
    this.bone = read('bone')
    this.weight = read('weight')
    this.index = read('index')
    const base = read<Float32Array>('base'), count = base.length / 3
    this.rest = new Float32Array(base.length)
    for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) this.rest[i * 3 + c] = base[c * count + i] / 10
    for (const kind of ['shape', 'face'] as const) {
      const ids = read<Uint16Array>(kind + 'Ids'), moves = read<Int16Array>(kind + 'Moves')
      let at = 0
      for (const [name, size] of header.targets[kind]) {
        const list = ids.slice(at, at + size)
        for (let i = 1; i < size; i++) list[i] += list[i - 1]
        ;(kind === 'shape' ? this.shapes : this.faces).set(name, { ids: list, moves: moves.subarray(at * 3, (at + size) * 3) })
        at += size
      }
    }
    this.scale = header.step / 10
  }
  private scale: number

  triangles(part: Part) {
    const [start, count] = this.parts[part]
    return this.index.subarray(start, start + count)
  }
  add(target: Float32Array, { ids, moves }: Delta, amount: number) {
    const n = ids.length, k = amount * this.scale
    for (let i = 0; i < n; i++) {
      const at = ids[i] * 3
      target[at] += moves[i] * k
      target[at + 1] += moves[n + i] * k
      target[at + 2] += moves[2 * n + i] * k
    }
  }
  /** How far a target moves its i-th vertex, in meters. */
  reach({ ids, moves }: Delta, i: number): [number, number, number] {
    const n = ids.length, k = this.scale
    return [moves[i] * k, moves[n + i] * k, moves[2 * n + i] * k]
  }
  /** Vertices followed by the named points, such as joints and fingertips. */
  shape(body: Body, shape: Record<string, number>) {
    const result = this.rest.slice()
    for (const [name, amount] of settings(body, shape)) {
      const delta = this.shapes.get(name)
      if (delta && Math.abs(amount) > 1e-4) this.add(result, delta, amount)
    }
    // The source mesh rests with parted lips. Closing the jaw a little hides the teeth.
    this.add(result, this.faces.get('jawOpen')!, -.1)
    return result
  }
  point(positions: Float32Array, name: string): [number, number, number] {
    const at = (this.vertices + this.points.indexOf(name)) * 3
    return [positions[at], positions[at + 1], positions[at + 2]]
  }
}

let loading: Promise<Human> | undefined
export function loadHuman() {
  loading ??= (async () => {
    // The desktop app opens from a file, where an image element would lock the canvas it is drawn on.
    const mask = fetch(new URL('character/mask.png', document.baseURI)).then(r => r.blob())
      // Servers may send no image type, and some browsers trust it.
      .then(blob => createImageBitmap(blob.slice(0, blob.size, 'image/png')))
    const { header, body } = await unpack<Header>('human.bin')
    return new Human(header, body, await mask)
  })().catch(error => { loading = undefined; throw error })
  return loading
}
