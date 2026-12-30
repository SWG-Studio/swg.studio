// Turns material settings into textures and keeps the ones in use.
import * as T from 'three/webgpu'
import { drawPattern, type Sheets } from './patterns'
import { type MapName, type Picture, type Pictures, type Surface } from './surface'
import type { Drawn, Job } from './worker'

export type TextureSet = { color?: T.Texture, normal?: T.Texture, packed?: T.Texture, emissive?: T.Texture }
type Slot = { set?: TextureSet, done: boolean, job?: number, used: number }
const detail = 1024

export async function decode(picture: Picture) {
  const image = new Image()
  image.src = picture.data
  await image.decode().catch(() => { throw new Error(`“${picture.name}” could not be opened as a picture.`) })
  return image
}
function sheet(width: number, height = width) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })! }
}
function texture(source: HTMLCanvasElement | HTMLImageElement | { data: Uint8ClampedArray<ArrayBuffer>, size: number }, color = false) {
  let canvas: HTMLCanvasElement | undefined
  if (source instanceof HTMLCanvasElement) canvas = source
  else {
    const drawn = 'size' in source ? sheet(source.size) : sheet(source.naturalWidth, source.naturalHeight)
    if ('size' in source) drawn.ctx.putImageData(new ImageData(source.data, source.size, source.size), 0, 0)
    else drawn.ctx.drawImage(source, 0, 0)
    canvas = drawn.canvas
  }
  const made = new T.CanvasTexture(canvas)
  made.flipY = false
  made.wrapS = made.wrapT = T.RepeatWrapping
  made.anisotropy = 8
  if (color) made.colorSpace = T.SRGBColorSpace
  return made
}
const fromSheets = ({ size, color, normal, packed }: Sheets): TextureSet => ({
  color: color && texture({ data: color, size }, true), normal: texture({ data: normal, size }), packed: texture({ data: packed, size }),
})

/** One picture for shadow, roughness and metal. Glossy white fills in what a file doesn't give. */
async function combine(images: Partial<Record<MapName, HTMLImageElement>>) {
  const { occlusion, roughness, metalness, packed } = images, all = [packed, occlusion, roughness, metalness].filter(i => !!i)
  if (!all.length) return
  const width = Math.max(...all.map(i => i.naturalWidth)), height = Math.max(...all.map(i => i.naturalHeight)), { canvas, ctx } = sheet(width, height)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, width, height)
  if (packed) ctx.drawImage(packed, 0, 0, width, height)
  const out = ctx.getImageData(0, 0, width, height)
  ;[occlusion, roughness, metalness].forEach((image, channel) => {
    if (!image) return
    const one = sheet(width, height)
    one.ctx.drawImage(image, 0, 0, width, height)
    const { data } = one.ctx.getImageData(0, 0, width, height)
    for (let i = 0; i < data.length; i += 4) out.data[i + channel] = data[i]
  })
  ctx.putImageData(out, 0, 0)
  return texture(canvas)
}

/** What the textures of a material depend on, or nothing if it has none of its own. */
export function recipeOf({ pattern, photo, maps }: Surface, pictures: Pictures) {
  const files = Object.entries(maps ?? {}).filter(([, id]) => id && pictures[id])
  if (!pattern && !(photo && pictures[photo.image]) && !files.length) return
  return JSON.stringify([pattern, photo && pictures[photo.image] ? photo : undefined, files])
}

export class Textures {
  private slots = new Map<string, Slot>()
  private worker?: Worker
  private waiting = new Map<number, (drawn: Drawn) => void>()
  private count = 0
  private clock = 0
  private open = new Set<Promise<unknown>>()

  /** Called when textures that were asked for are there. */
  constructor(private changed: () => void) {}

  /** The textures if they are ready. If not, it starts on them and calls back. */
  get(key: string, surface: Surface, pictures: Pictures) {
    let slot = this.slots.get(key)
    if (!slot) {
      this.slots.set(key, slot = { done: false, used: 0 })
      const work = this.make(slot, surface, pictures).catch(error => console.error('A material texture could not be made', error)).finally(() => { slot!.done = true; this.open.delete(work); this.changed() })
      this.open.add(work)
    }
    slot.used = ++this.clock
    return slot.set
  }
  /** Drops work and textures that no material asks for any more. */
  tidy(keys: Set<string>) {
    const spare = [...this.slots].filter(([key]) => !keys.has(key)).sort(([, a], [, b]) => b.used - a.used)
    spare.forEach(([key, slot], i) => {
      if (slot.done && i < 4) return
      this.slots.delete(key)
      if (!slot.done && slot.job !== undefined) { this.worker?.postMessage({ drop: slot.job } satisfies Job); this.waiting.get(slot.job)?.({ id: slot.job, last: true }) }
    })
  }
  /** Waits until nothing is being drawn. */
  async ready() { while (this.open.size) await Promise.all(this.open) }

  private run(slot: Slot, job: object, transfer: Transferable[], step: (sheets: Sheets) => void) {
    const id = slot.job = ++this.count
    return new Promise<void>((resolve, reject) => {
      if (!this.worker) {
        this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
        this.worker.onmessage = ({ data }: MessageEvent<Drawn>) => this.waiting.get(data.id)?.(data)
        this.worker.onerror = () => { for (const [id, tell] of this.waiting) tell({ id, last: true, error: 'The texture painter stopped.' }) }
      }
      this.waiting.set(id, ({ sheets, last, error }) => {
        if (last) this.waiting.delete(id)
        if (sheets) step(sheets)
        if (error) reject(new Error(error))
        else if (last) resolve()
      })
      this.worker.postMessage({ id, ...job }, transfer)
    })
  }
  private async make(slot: Slot, surface: Surface, pictures: Pictures) {
    const { pattern, photo, maps = {} } = surface
    const entries = await Promise.all(Object.entries(maps).filter(([, id]) => id && pictures[id]).map(async ([name, id]) => [name, await decode(pictures[id])] as const))
    const images: Partial<Record<MapName, HTMLImageElement>> = Object.fromEntries(entries)
    // Files take the place of what a pattern or photo would give.
    const files: TextureSet = { color: images.color && texture(images.color, true), normal: images.normal && texture(images.normal), packed: await combine(images), emissive: images.emissive && texture(images.emissive, true) }
    const take = (drawn: TextureSet) => { slot.set = { ...drawn, ...Object.fromEntries(Object.entries(files).filter(([, v]) => v)) }; this.changed() }
    if (photo && pictures[photo.image]) {
      const image = await decode(pictures[photo.image]), side = Math.min(image.naturalWidth, image.naturalHeight), size = Math.min(detail, 2 ** Math.floor(Math.log2(Math.max(64, side)))), { ctx } = sheet(size)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size)
      const { data } = ctx.getImageData(0, 0, size, size)
      await this.run(slot, { photo, pixels: data, size }, [data.buffer], sheets => take(fromSheets(sheets)))
    } else if (pattern) {
      try { await this.run(slot, { pattern, size: detail, draft: true }, [], sheets => take(fromSheets(sheets))) }
      catch (error) { console.warn(error); take(fromSheets(drawPattern(pattern, detail / 2))) }
    } else take({})
  }
}
