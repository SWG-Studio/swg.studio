import { zlibSync } from 'three/addons/libs/fflate.module.js'
import type { Paint } from './types'

type Slot = { texture: number; x: number; y: number }
type Page = { width: number; height: number; skyline: Uint16Array }
const gutter = 6

// Keep the unrotated layer rectangle for exact PSD repaint registration.
// At each downward step of the skyline, measure the lowest available shelf.
function pack(paints: Paint[], side: number) {
  const pages: Page[] = []
  const slots: Slot[] = []
  const order = paints.map((p, index) => ({ index, w: p.width + 2 * gutter, h: p.height + 2 * gutter }))
    .sort((a,b) => b.h - a.h || b.w - a.w)
  for (const { index, w, h } of order) {
    let x = 0, y = side, texture = 0
    for (; texture < pages.length; texture++) {
      const line = pages[texture].skyline
      for (let i = 0; i <= side - w; i++) {
        if (i && line[i] >= line[i - 1]) continue
        let top = line[i]
        for (let k = i + 1; k < i + w && top < y; k++) top = Math.max(top, line[k])
        if (top < y && top + h <= side) { x = i; y = top }
      }
      if (y < side) break
    }
    if (texture === pages.length) {
      pages.push({ width: 0, height: 0, skyline: new Uint16Array(side) })
      y = 0
    }
    const page = pages[texture]
    page.skyline.fill(y + h, x, x + w)
    page.width = Math.max(page.width, x + w)
    page.height = Math.max(page.height, y + h)
    slots[index] = { x: x + gutter, y: y + gutter, texture }
  }
  return { pages, slots }
}

// Test both diagonals against every painted pixel square plus one texel for
// bilinear filtering. Keep one triangle when it covers the whole support.
function cell(p: Paint, x: number, y: number, w: number, h: number) {
  const xEnd = Math.min(p.width, x + w + 1), yEnd = Math.min(p.height, y + h + 1)
  let possible = 15, filled = false
  for (let j = Math.max(0, y - 1); j < yEnd; j++) {
    for (let i = Math.max(0, x - 1); i < xEnd; i++) {
      if (!p.pixels[(j * p.width + i) * 4 + 3]) continue
      filled = true
      const left = (i - x - 1) * h, top = (j - y - 1) * w
      const right = left + 3 * h, bottom = top + 3 * w
      if (right > top) possible &= ~1
      if (left < bottom) possible &= ~2
      if (right + bottom > w * h) possible &= ~4
      if (left + top < w * h) possible &= ~8
      if (!possible) return 0
    }
  }
  return filled ? possible : -1
}

const expression = /eye|iris|pupil|cornea|sclera|lash|lid|brow|lip|mouth|tongue|teeth|nose|目|瞳|まぶた|まつ毛|眉|口|唇|鼻/i
const face = /face|cheek|chin|jaw|ear|顔|頬|顎|耳/i

function topology(p: Paint, slot: Slot, page: Page, spacing: number) {
  const label = [p.name, p.id, ...p.folders].join(' ')
  let step = Math.max(1, spacing * (expression.test(label) ? 5.5 : face.test(label) ? 12 : 16))
  let cols = Math.ceil(p.width / step), rows = Math.ceil(p.height / step)
  while ((cols + 1) * (rows + 1) > 65535) {
    step *= 1.1
    cols = Math.ceil(p.width / step)
    rows = Math.ceil(p.height / step)
  }
  const xy: number[] = [], uvs: number[] = [], indices: number[] = []
  const grid = new Int32Array((cols + 1) * (rows + 1)).fill(-1)
  const xs = Array.from({length: cols + 1}, (_, i) => Math.round(i * p.width / cols))
  const ys = Array.from({length: rows + 1}, (_, j) => Math.round(j * p.height / rows))
  function vertex(i: number, j: number) {
    const key = j * (cols + 1) + i
    if (grid[key] < 0) {
      grid[key] = xy.length / 2
      xy.push(p.left + xs[i], p.top + ys[j])
      uvs.push((slot.x + xs[i]) / page.width, (slot.y + ys[j]) / page.height)
    }
    return grid[key]
  }
  // Clockwise in PSD coordinates, counterclockwise in the Y-up scene.
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const trim = cell(p, xs[i], ys[j], xs[i + 1] - xs[i], ys[j + 1] - ys[j])
    if (trim < 0) continue
    const a = () => vertex(i, j), b = () => vertex(i + 1, j)
    const c = () => vertex(i, j + 1), d = () => vertex(i + 1, j + 1)
    if (trim & 1) indices.push(a(), c(), d())
    else if (trim & 2) indices.push(a(), d(), b())
    else if (trim & 4) indices.push(a(), c(), b())
    else if (trim & 8) indices.push(b(), c(), d())
    else if ((i + j) % 2) indices.push(a(), c(), d(), a(), d(), b())
    else indices.push(a(), c(), b(), b(), c(), d())
  }
  // Preserve a completely transparent layer as an editable placeholder.
  if (!indices.length) indices.push(vertex(0,0), vertex(0,rows), vertex(cols,0),
    vertex(cols,0), vertex(0,rows), vertex(cols,rows))
  return { ...slot, xy, uvs, indices }
}

// Encode unpremultiplied RGBA directly. Canvas round trips can alter the RGB
// channels of translucent pixels, particularly on fine hair and eyelashes.
const crc = Uint32Array.from({length: 256}, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})
function png(width: number, height: number, rows: Uint8Array) {
  const data = zlibSync(rows, { level: 2 })
  const bytes = new Uint8Array(data.length + 57), view = new DataView(bytes.buffer)
  bytes.set([137,80,78,71,13,10,26,10])
  let at = 8
  function chunk(name: string, block: Uint8Array) {
    view.setUint32(at, block.length)
    for (let k = 0; k < 4; k++) bytes[at + 4 + k] = name.charCodeAt(k)
    bytes.set(block, at + 8)
    let sum = -1
    for (let k = at + 4; k < at + 8 + block.length; k++) sum = crc[(sum ^ bytes[k]) & 255] ^ (sum >>> 8)
    at += block.length + 12
    view.setUint32(at - 4, ~sum)
  }
  const ihdr = new Uint8Array(13), header = new DataView(ihdr.buffer)
  header.setUint32(0, width)
  header.setUint32(4, height)
  ihdr.set([8, 6], 8)
  chunk('IHDR', ihdr)
  chunk('IDAT', data)
  chunk('IEND', new Uint8Array())
  const prefix = 'data:image/png;base64,'
  if (prefix.length + 4 * Math.ceil(bytes.length / 3) >= 32 * 1024 ** 2)
    throw Error('An atlas exceeds the size limit. Use a smaller PSD.')
  const chunks: string[] = []
  const stride = 3 * 8192 // Never insert base64 padding mid-stream.
  for (let i = 0; i < bytes.length; i += stride) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + stride))))
  return prefix + chunks.join('')
}

// A repaint needs exactly the same unpremultiplied RGBA encoding, slot order
// and transparent gutters as generation, without regenerating any geometry.
export function packPaint(paints: Paint[]) {
  if (!paints.length || paints.length > 512) throw Error('Expected a layered PSD with up to 512 painted parts.')
  let area = 0, side = 2048
  for (const p of paints) {
    if (![p.width,p.height,p.left,p.top].every(Number.isInteger) || p.width < 1 || p.height < 1 ||
        p.pixels.length !== p.width * p.height * 4) throw Error('Invalid layer bounds or RGBA data on ' + p.name)
    const size = Math.max(p.width, p.height) + 2 * gutter
    if (size > 4096) throw Error('Layer exceeds the atlas size with transparent padding: ' + p.name)
    if (size > side) side = 4096
    area += p.width * p.height
  }
  let layout = pack(paints, side)
  if (layout.pages.length > 5 && side < 4096) layout = pack(paints, 4096)
  const { pages, slots } = layout
  if (pages.length > 8 || pages.reduce((n, p) => n + p.width * p.height, 0) > 64 * 1024 ** 2)
    throw Error('Too many atlas pixels. Reduce layer sizes or remove unused layers.')
  const atlas = pages.map(({ width, height }, index) => {
    const stride = 1 + width * 4
    const rows = new Uint8Array(stride * height) // PNG filter 0 and clear gutters.
    paints.forEach((p, i) => {
      const { x, y, texture } = slots[i]
      if (texture !== index) return
      for (let j = 0; j < p.height; j++) {
        rows.set(p.pixels.subarray(j * p.width * 4, (j + 1) * p.width * 4), (y + j) * stride + 1 + x * 4)
      }
    })
    return png(width, height, rows)
  })
  return { atlas, slots, pages, area }
}

export function meshPaint(paints: Paint[], width: number, height: number, detail: number) {
  if (![width, height].every(v => Number.isInteger(v) && v > 0 && v <= 16384)
      || !Number.isFinite(detail) || detail <= 0) throw Error('Expected a layered PSD and a positive mesh detail.')
  const { atlas, slots, pages, area } = packPaint(paints)
  // Scale with the original canvas and cap density for highly layered PSDs.
  const density = Math.max(.25, Math.min(2, detail))
  const spacing = Math.max(Math.sqrt(width * height) / 1250, Math.sqrt(area) / 3200) / density
  const parts = paints.map((p, i) => topology(p, slots[i], pages[slots[i].texture], spacing))
  return { atlas, parts }
}
