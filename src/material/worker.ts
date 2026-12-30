import { drawPattern, type Sheets } from './patterns'
import { readPhoto } from './photo'
import type { Pattern, Photo } from './surface'

export type Job = { id: number, pattern: Pattern, size: number, draft: boolean } | { id: number, photo: Photo, pixels: Uint8ClampedArray, size: number } | { drop: number }
export type Drawn = { id: number, sheets?: Sheets, last: boolean, error?: string }

const dropped = new Set<number>()
const post = (message: Drawn) => self.postMessage(message, { transfer: message.sheets ? [message.sheets.normal, message.sheets.packed, ...message.sheets.color ? [message.sheets.color] : []].map(a => a.buffer) : [] })
let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<Job>) => {
  if ('drop' in data) { dropped.add(data.drop); return }
  const { id } = data
  queue = queue.then(async () => {
    try {
      // Let messages in that drop work nobody waits for any more.
      await new Promise(resolve => setTimeout(resolve))
      if (dropped.delete(id)) return
      if ('photo' in data) return post({ id, sheets: readPhoto(data.pixels, data.size, data.photo), last: true })
      if (data.draft) {
        post({ id, sheets: drawPattern(data.pattern, data.size / 4), last: false })
        await new Promise(resolve => setTimeout(resolve))
        if (dropped.delete(id)) return
      }
      post({ id, sheets: drawPattern(data.pattern, data.size), last: true })
    } catch (error) { post({ id, error: String(error), last: true }) }
  })
}
