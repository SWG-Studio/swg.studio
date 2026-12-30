// Reads the weights the graphs need straight out of the official checkpoint and packs them to 8 bits.
// tools/autorig/build.py writes the manifest that says where everything is.

type Matrix = { pack: 'blocks', from: number[], rows: number[], columns: number, bits: number }
export type Weight = { to: number, bytes: number } & (Matrix | { pack: 'float', from: number[], count: number } | { pack: 'scale' } | { pack: 'cos' | 'sin' })
export type GraphName = 'shape' | 'surface' | 'writer' | 'bones' | 'weights'
export type Manifest = { url: string, size: number, checks: Record<GraphName, number>, graphs: Record<GraphName, { bytes: number, weights: Weight[] }> }

const block = 32
/** The checkpoint keeps the upper half of each 32-bit float. */
function floats(bytes: Uint8Array) {
  const words = new Uint32Array(bytes.length / 2)
  for (let i = 0; i < words.length; i++) words[i] = (bytes[i * 2] | bytes[i * 2 + 1] << 8) << 16
  return new Float32Array(words.buffer)
}

/** Every block of 32 numbers shares one scale. */
export function packRows(values: Float32Array, columns: number, data: Uint8Array, scales: Float32Array) {
  const rows = values.length / columns, blocks = Math.ceil(columns / block)
  data.fill(128)
  for (let r = 0; r < rows; r++) for (let b = 0; b < blocks; b++) {
    const start = r * columns + b * block, end = Math.min(start + block, (r + 1) * columns)
    let most = 0
    for (let i = start; i < end; i++) most = Math.max(most, Math.abs(values[i]))
    const scale = scales[r * blocks + b] = most / 127
    if (!scale) continue
    for (let i = start, to = (r * blocks + b) * block; i < end; i++, to++) data[to] = Math.round(values[i] / scale) + 128
  }
}

function ropes(kind: 'cos' | 'sin') {
  const out = new Float32Array(4096 * 64), rate = new Float32Array(1), bits = new Uint32Array(rate.buffer)
  for (let k = 0; k < 64; k++) {
    rate[0] = 1e6 ** (-k / 64)
    // The model was trained with these rounded to the checkpoint's precision, ties to even.
    bits[0] = bits[0] + 0x7fff + (bits[0] >>> 16 & 1) >>> 16 << 16
    for (let p = 0; p < 4096; p++) out[p * 64 + k] = Math[kind](p * rate[0])
  }
  return out
}

type Piece = { at: number, bytes: number, graph: GraphName, use: (bytes: Uint8Array) => void }

/** Follows the checkpoint from `position` and hands each finished graph to `done`. */
export class Packer {
  position: number
  private pieces: Piece[] = []
  private index = 0
  private filled = 0
  private buffer = new Uint8Array(0)
  private left = new Map<GraphName, number>()
  private sums = new Map<GraphName, number>()
  private packed = new Map<GraphName, Uint8Array<ArrayBuffer>>()

  constructor(private manifest: Manifest, private done: (graph: GraphName, data: Uint8Array<ArrayBuffer>) => Promise<void>, skip: GraphName[] = []) {
    for (const [name, { bytes, weights }] of Object.entries(manifest.graphs) as [GraphName, Manifest['graphs'][GraphName]][]) {
      if (skip.includes(name)) continue
      const start = this.pieces.length
      const packed = () => {
        let data = this.packed.get(name)
        if (!data) this.packed.set(name, data = new Uint8Array(bytes))
        return data
      }
      weights.forEach((weight, i) => {
        if (weight.pack === 'float') this.pieces.push({ at: weight.from[0], bytes: weight.count * 2, graph: name, use: raw => packed().set(new Uint8Array(floats(raw).buffer), weight.to) })
        if (weight.pack === 'cos' || weight.pack === 'sin') queueMicrotask(() => packed().set(new Uint8Array(ropes(weight.pack as 'cos').buffer), weight.to))
        if (weight.pack !== 'blocks') return
        const { columns, rows, from, to } = weight, scale = weights[i + 1], blocks = Math.ceil(columns / block)
        let above = 0
        rows.forEach((count, part) => {
          const first = above
          above += count
          this.pieces.push({ at: from[part], bytes: count * columns * 2, graph: name, use: raw => {
            const { buffer } = packed()
            packRows(floats(raw), columns, new Uint8Array(buffer, to + first * blocks * block, count * blocks * block), new Float32Array(buffer, scale.to + first * blocks * 4, count * blocks))
          } })
        })
      })
      this.left.set(name, this.pieces.length - start)
      this.sums.set(name, 0)
    }
    this.pieces.sort((a, b) => a.at - b.at)
    this.position = this.pieces[0]?.at ?? manifest.size
  }
  get finished() { return this.index === this.pieces.length }

  async write(chunk: Uint8Array) {
    const end = this.position + chunk.length
    while (this.index < this.pieces.length) {
      const piece = this.pieces[this.index], from = piece.at + this.filled
      if (from >= end) break
      if (this.buffer.length !== piece.bytes) this.buffer = new Uint8Array(piece.bytes)
      const part = chunk.subarray(from - this.position, Math.min(chunk.length, piece.at + piece.bytes - this.position))
      this.buffer.set(part, this.filled)
      this.filled += part.length
      if (this.filled < piece.bytes) break
      this.filled = 0
      this.index++
      let sum = this.sums.get(piece.graph)!
      for (let i = 0; i < this.buffer.length; i += 2) sum = sum + (this.buffer[i] | this.buffer[i + 1] << 8) >>> 0
      this.sums.set(piece.graph, sum)
      piece.use(this.buffer)
      const left = this.left.get(piece.graph)! - 1
      this.left.set(piece.graph, left)
      if (!left) {
        if (sum !== this.manifest.checks[piece.graph]) throw new Error('The rigging model arrived damaged. Try the download again.')
        await this.done(piece.graph, this.packed.get(piece.graph)!)
        this.packed.delete(piece.graph)
      }
    }
    this.position = end
  }
}
