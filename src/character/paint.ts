import type { Human } from './human'
import type { Paint } from './recipe'

const SIZE = 2048
function canvas(width: number, height = width) {
  const element = document.createElement('canvas')
  element.width = width; element.height = height
  return { element, ctx: element.getContext('2d')! }
}
function noise(seed: number) { return () => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return ((seed ^ seed >>> 13) >>> 0) / 4294967296 } }

/** Layers that never change, kept so makeup sliders stay quick. */
let layers: { grain: HTMLCanvasElement, stencil: (channel: number, blur: number) => HTMLCanvasElement } | undefined
function prepare({ mask }: Human) {
  if (layers) return layers
  // Fine mottling keeps large areas from looking like plastic.
  const next = noise(11), grain = canvas(256), pixels = grain.ctx.createImageData(256, 256)
  for (let i = 0; i < pixels.data.length; i += 4) {
    const v = 236 + next() * 19
    pixels.data.set([v, v - 2 - next() * 7, v - 3 - next() * 7, 255], i)
  }
  grain.ctx.putImageData(pixels, 0, 0)
  const known = new Map<string, HTMLCanvasElement>()
  const stencil = (channel: number, blur: number) => {
    const key = channel + '-' + blur
    if (!known.has(key)) {
      const layer = canvas(1024)
      layer.ctx.filter = `blur(${blur}px)`
      layer.ctx.drawImage(mask, 0, 0, 1024, 1024)
      const { data } = layer.ctx.getImageData(0, 0, 1024, 1024), result = new ImageData(1024, 1024)
      for (let i = 0; i < data.length; i += 4) result.data[i + 3] = data[i + channel]
      layer.ctx.putImageData(result, 0, 0)
      known.set(key, layer.element)
    }
    return known.get(key)!
  }
  return layers = { grain: grain.element, stencil }
}

function brushes(ctx: CanvasRenderingContext2D, human: Human) {
  const { stencil } = prepare(human)
  const blot = (x: number, y: number, rx: number, ry: number, color: string, alpha: number) => {
    ctx.save()
    ctx.translate(x, y); ctx.scale(rx, ry)
    const fade = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    fade.addColorStop(0, color + Math.round(alpha * 255).toString(16).padStart(2, '0'))
    fade.addColorStop(1, color + '00')
    ctx.fillStyle = fade
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  /** Tints an image channel. Channel 0 is the lips and 1 the ears. */
  const tint = (channel: number, color: string, alpha: number, blur: number) => {
    const layer = canvas(1024)
    layer.ctx.drawImage(stencil(channel, blur), 0, 0)
    layer.ctx.globalCompositeOperation = 'source-in'
    layer.ctx.fillStyle = color
    layer.ctx.fillRect(0, 0, 1024, 1024)
    ctx.globalAlpha = alpha
    ctx.drawImage(layer.element, 0, 0, SIZE, SIZE)
    ctx.globalAlpha = 1
  }
  const box = ([x, y, w, h]: readonly number[]) => [x * SIZE, (1 - y - h) * SIZE, w * SIZE, h * SIZE] as const
  const flat = (area: readonly number[], color: string) => { ctx.fillStyle = color; const [x, y, w, h] = box(area); ctx.fillRect(x - 8, y - 8, w + 16, h + 16) }
  return { blot, tint, flat }
}

/**
 * Paints makeup and skin variation over white. The material color supplies the skin tone,
 * so the two can be changed separately.
 */
export function paintSkin(human: Human, paint: Paint, target: HTMLCanvasElement) {
  target.width = target.height = SIZE
  const ctx = target.getContext('2d')!, { layout } = human
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, SIZE, SIZE)
  const next = noise(11), { grain } = prepare(human), { blot, tint, flat } = brushes(ctx, human)
  ctx.fillStyle = ctx.createPattern(grain, 'repeat')!
  ctx.fillRect(0, 0, SIZE, SIZE)

  const [eyeU, eyeV] = layout.eye, y = (1 - eyeV) * SIZE, spread = (eyeU - .5) * SIZE, unit = SIZE / 100
  ctx.globalCompositeOperation = 'multiply'
  ctx.fillStyle = '#f3e4de'
  ctx.fillRect(0, 0, SIZE, SIZE)
  const mouth = 568 / 1024 * SIZE
  blot(SIZE / 2, y + (mouth - y) * .62, 3.4 * unit, 3 * unit, '#ff9a86', .28)
  tint(1, '#ff8f7c', .35, 6)
  tint(0, '#e8a8a0', .5 * (1 - paint.lipStrength), 2)
  if (paint.lipStrength) tint(0, lighten(paint.lips), paint.lipStrength, 1.2)
  for (const side of [-1, 1]) {
    const x = SIZE / 2 + spread * side
    blot(x, y + 1.6 * unit, 4.6 * unit, 2.4 * unit, '#d98a7c', .22)
    blot(x + side * 1.6 * unit, y + (mouth - y) * .55, 5.4 * unit, 4.2 * unit, '#ff7f78', .1 + paint.blush * .5)
    if (paint.eyeshadow) blot(x + side * .3 * unit, y - 1.1 * unit, 4.4 * unit, 2.3 * unit, '#7c4a5e', paint.eyeshadow * .85)
    if (paint.liner) {
      ctx.save()
      ctx.translate(x, y)
      ctx.scale(side, 1)
      ctx.filter = 'blur(1.5px)'
      ctx.strokeStyle = `rgba(28,16,16,${.35 + paint.liner * .6})`
      ctx.lineCap = 'round'
      ctx.lineWidth = (.25 + paint.liner * .45) * unit
      ctx.beginPath()
      ctx.moveTo(-2.5 * unit, .25 * unit)
      ctx.quadraticCurveTo(-.2 * unit, -2 * unit, 2.7 * unit, .1 * unit)
      if (paint.liner > .5) ctx.lineTo((2.7 + paint.liner * 1.1) * unit, -.6 * unit)
      ctx.stroke()
      ctx.restore()
    }
  }
  if (paint.freckles) {
    for (let i = 0; i < paint.freckles * 420; i++) {
      const across = (next() + next() + next() - 1.5) / 1.5, down = (next() + next() - 1) * 3.4
      blot(SIZE / 2 + across * 11 * unit, y + (mouth - y) * .5 + down * unit, (.1 + next() * .16) * unit, (.1 + next() * .16) * unit, '#9a5a3c', .4 + next() * .4)
    }
  }
  if (paint.browStrength) {
    for (const side of [-1, 1]) for (let i = 0; i < 260; i++) {
      const t = next(), thick = (1.05 - .75 * t ** 1.6) * (.45 + paint.browWidth * 1.1)
      const bx = -2.6 + t * 6.2, by = -3.5 - Math.sin(Math.min(1, t * 1.25) * Math.PI * .62) * 1.05 + Math.max(0, t - .72) * 2.6 + (next() - .5) * thick
      const angle = -1.25 + t * 1.15 + (next() - .5) * .35, length = .65 + next() * .5
      ctx.strokeStyle = paint.brows + Math.round(paint.browStrength * (.35 + next() * .4) * 255).toString(16).padStart(2, '0')
      ctx.lineWidth = .1 * unit * (.8 + next() * .7)
      ctx.lineCap = 'round'
      ctx.beginPath()
      const px = SIZE / 2 + side * (spread + bx * unit), py = y + by * unit
      ctx.moveTo(px, py)
      ctx.quadraticCurveTo(px + side * Math.cos(angle) * length * .6 * unit, py + Math.sin(angle) * length * .7 * unit, px + side * Math.cos(angle + .4) * length * unit, py + Math.sin(angle + .3) * length * unit)
      ctx.stroke()
    }
  }
  ctx.globalCompositeOperation = 'source-over'
  flat(layout.mouth, '#8a3a3c')
  flat(layout.nail, '#ffe3dc')
}

/** Places in the skin picture that anime features are drawn along, as shares of its width and height from the bottom left. */
export type Marks = { rims: { upper: [number, number][], lower: [number, number][] }[], lips: [number, number][], nose: [number, number] }

/**
 * An anime face is flat color with a few drawn lines: lash lines along the lids, thin brows, a line for the mouth
 * and a hint of a nose. The material color supplies the skin tone.
 */
export function paintFace(human: Human, paint: Paint, target: HTMLCanvasElement, marks: Marks) {
  target.width = target.height = SIZE
  const ctx = target.getContext('2d')!, { layout } = human, { blot, tint, flat } = brushes(ctx, human), next = noise(11)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, SIZE, SIZE)
  const [eyeU, eyeV] = layout.eye, y = (1 - eyeV) * SIZE, spread = (eyeU - .5) * SIZE, unit = SIZE / 100
  const at = ([u, v]: [number, number]): [number, number] => [u * SIZE, (1 - v) * SIZE]
  const line = (points: [number, number][], color: string, width: number, closed = false) => {
    ctx.strokeStyle = color
    ctx.lineWidth = width * unit
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.beginPath()
    points.forEach((point, i) => { const [px, py] = at(point); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py) })
    if (closed) ctx.closePath()
    ctx.stroke()
  }
  ctx.globalCompositeOperation = 'multiply'
  tint(1, '#ff9d8c', .22, 6)
  // Lips are not drawn unless they wear color, and then only softly.
  if (paint.lipStrength > .25) tint(0, lighten(paint.lips), (paint.lipStrength - .25) * .8, 4)
  for (const side of [-1, 1]) {
    const x = SIZE / 2 + spread * side
    // The skin under the eyes is squeezed as they open, so the blush is painted taller than it shows.
    blot(x + side * 1.5 * unit, y + 4.1 * unit, 3.3 * unit, 3 * unit, '#ff7d86', .1 + paint.blush * .6)
    if (paint.eyeshadow) blot(x + side * .3 * unit, y - 1.3 * unit, 4.2 * unit, 2 * unit, '#8a5070', paint.eyeshadow * .8)
  }
  if (paint.freckles) for (let i = 0; i < paint.freckles * 160; i++) {
    const across = (next() + next() + next() - 1.5) / 1.5, down = (next() + next() - 1) * 2.2, size = (.1 + next() * .1) * unit
    blot(SIZE / 2 + across * 9.5 * unit, y + 5.2 * unit + down * unit, size, size, '#b0684a', .55 + next() * .3)
  }
  ctx.globalCompositeOperation = 'source-over'
  // The nose is only a small shadow under its tip.
  const [noseX, noseY] = at(marks.nose)
  ctx.globalCompositeOperation = 'multiply'
  blot(noseX, noseY + .55 * unit, .62 * unit, .3 * unit, '#c9705f', .75)
  ctx.globalCompositeOperation = 'source-over'
  line(marks.lips, '#8c4a48', .2, true)
  marks.rims.forEach(({ upper, lower }) => {
    line(upper, '#241a1c', .34 + paint.liner * .5)
    line(lower.slice(Math.round(lower.length * .3)), '#3a2a2c', .14 + paint.liner * .1)
  })
  if (paint.browStrength) for (const side of [-1, 1]) {
    // A tapered stroke: full at the inner third, a point at the outer end.
    const steps = 28, upper: [number, number][] = [], under: [number, number][] = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, thick = (.2 + paint.browWidth * .5) * (1 - .82 * t ** 1.7) * Math.min(1, .45 + t * 4) * unit
      const bx = -2.3 + t * 5.9, by = -3.75 - Math.sin(Math.min(1, t * 1.25) * Math.PI * .62) * .95 + Math.max(0, t - .72) * 2.2
      const px = SIZE / 2 + side * (spread + bx * unit), py = y + by * unit
      upper.push([px, py - thick]); under.push([px, py + thick])
    }
    ctx.fillStyle = paint.brows + Math.round(paint.browStrength * 255).toString(16).padStart(2, '0')
    ctx.beginPath()
    ;[...upper, ...under.reverse()].forEach(([px, py], i) => { if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py) })
    ctx.fill()
  }
  flat(layout.mouth, '#8a3a3c')
  flat(layout.nail, '#ffe9e4')
}
/** Multiplying darkens, so lift the chosen color toward what should reach the eye. */
function lighten(color: string) {
  return '#' + [1, 3, 5].map(i => Math.min(255, Math.round(parseInt(color.slice(i, i + 2), 16) * 1.18)).toString(16).padStart(2, '0')).join('')
}

export function paintEye(color: string, target: HTMLCanvasElement) {
  const size = target.width = target.height = 512, ctx = target.getContext('2d')!, c = size / 2, next = noise(5)
  const sclera = ctx.createRadialGradient(c, c, size * .15, c, c, c)
  sclera.addColorStop(0, '#f7f2ee'); sclera.addColorStop(.75, '#efe4de'); sclera.addColorStop(1, '#dba79c')
  ctx.fillStyle = sclera
  ctx.fillRect(0, 0, size, size)
  const r = size * .25
  ctx.save()
  ctx.beginPath(); ctx.arc(c, c, r, 0, 7); ctx.clip()
  ctx.fillStyle = color
  ctx.fillRect(0, 0, size, size)
  for (let i = 0; i < 420; i++) {
    const angle = next() * Math.PI * 2, from = r * (.36 + next() * .2), to = r * (.6 + next() * .4)
    ctx.strokeStyle = next() > .5 ? `rgba(255,240,215,${next() * .28})` : `rgba(20,10,5,${next() * .3})`
    ctx.lineWidth = 1 + next() * 1.6
    ctx.beginPath(); ctx.moveTo(c + Math.cos(angle) * from, c + Math.sin(angle) * from); ctx.lineTo(c + Math.cos(angle + .06) * to, c + Math.sin(angle + .06) * to); ctx.stroke()
  }
  const ring = ctx.createRadialGradient(c, c, r * .3, c, c, r)
  ring.addColorStop(0, 'rgba(10,5,5,.55)'); ring.addColorStop(.35, 'rgba(10,5,5,0)'); ring.addColorStop(.75, 'rgba(10,5,5,.05)'); ring.addColorStop(1, 'rgba(10,5,8,.85)')
  ctx.fillStyle = ring
  ctx.fillRect(0, 0, size, size)
  ctx.restore()
  ctx.fillStyle = '#0a0708'
  ctx.beginPath(); ctx.arc(c, c, r * .4, 0, 7); ctx.fill()
  ctx.fillStyle = 'rgba(255,255,255,.92)'
  ctx.beginPath(); ctx.ellipse(c - r * .34, c - r * .4, r * .17, r * .21, .5, 0, 7); ctx.fill()
}

export const shade = (color: string, by: number) => '#' + [1, 3, 5].map(i => Math.min(255, Math.round(parseInt(color.slice(i, i + 2), 16) * by)).toString(16).padStart(2, '0')).join('')

/**
 * The two layers of an anime eye in one picture: the white on the left half and the iris on the right.
 * Only the middle band of the white ever shows between the lids.
 */
export function paintIris(color: string, target: HTMLCanvasElement) {
  target.width = 1024; target.height = 512
  const ctx = target.getContext('2d')!, x = 768, y = 256, r = 246
  ctx.fillStyle = '#fdfaf8'
  ctx.fillRect(0, 0, 512, 512)
  // The upper lid and its lashes shade the top of the white.
  const lid = ctx.createLinearGradient(0, 176, 0, 262)
  lid.addColorStop(0, 'rgba(120,108,150,.75)'); lid.addColorStop(.45, 'rgba(150,140,180,.38)'); lid.addColorStop(1, 'rgba(160,150,190,0)')
  ctx.fillStyle = lid
  ctx.fillRect(0, 0, 512, 512)

  ctx.fillStyle = color
  ctx.fillRect(512, 0, 512, 512)
  ctx.save()
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.clip()
  // Dark under the lid, bright at the bottom where light gathers.
  const fall = ctx.createLinearGradient(0, y - r, 0, y + r)
  fall.addColorStop(0, 'rgba(8,6,24,.82)'); fall.addColorStop(.42, 'rgba(8,6,24,.4)'); fall.addColorStop(.7, 'rgba(8,6,24,0)')
  ctx.fillStyle = fall
  ctx.fillRect(512, 0, 512, 512)
  const glow = ctx.createRadialGradient(x, y + r * .72, 0, x, y + r * .72, r * .95)
  glow.addColorStop(0, 'rgba(255,255,255,.62)'); glow.addColorStop(.5, 'rgba(255,255,255,.22)'); glow.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = glow
  ctx.fillRect(512, 0, 512, 512)
  ctx.fillStyle = shade(color, .16)
  ctx.beginPath(); ctx.ellipse(x, y - r * .04, r * .34, r * .42, 0, 0, 7); ctx.fill()
  ctx.strokeStyle = shade(color, .3)
  ctx.lineWidth = r * .2
  ctx.beginPath(); ctx.arc(x, y, r * .93, 0, 7); ctx.stroke()
  ctx.strokeStyle = shade(color, .55)
  ctx.lineWidth = r * .03
  ctx.beginPath(); ctx.arc(x, y, r * .8, 0, 7); ctx.stroke()
  ctx.fillStyle = '#fff'
  ctx.beginPath(); ctx.ellipse(x - r * .4, y - r * .38, r * .26, r * .19, -.5, 0, 7); ctx.fill()
  ctx.beginPath(); ctx.arc(x + r * .4, y + r * .46, r * .09, 0, 7); ctx.fill()
  ctx.restore()
}

/** Strands with soft gaps at both sides and the tip. Shared by hair and eyelashes. */
export function paintStrands() {
  const { element, ctx } = canvas(128, 512), next = noise(3)
  ctx.clearRect(0, 0, 128, 512)
  for (let i = 0; i < 90; i++) {
    const x = 6 + next() * 116, edge = Math.min(x, 128 - x) / 64, end = 512 * (.62 + edge * .3 + next() * .1), tone = 168 + next() * 87
    ctx.strokeStyle = `rgb(${tone},${tone},${tone})`
    ctx.lineWidth = 1.5 + next() * 4.5
    ctx.beginPath(); ctx.moveTo(x, -4); ctx.bezierCurveTo(x + (next() - .5) * 8, end * .3, x + (next() - .5) * 12, end * .7, 64 + (x - 64) * .8, end); ctx.stroke()
  }
  return element
}

/** Upper lashes fill the top half of the image and lower ones the bottom. Roots are at the bottom of each half. */
export function paintLashes() {
  const { element, ctx } = canvas(512, 256), next = noise(9)
  ctx.strokeStyle = ctx.fillStyle = '#fff'
  for (const [bottom, count, reach, width] of [[128, 64, 112, 7], [256, 34, 70, 3.5]]) {
    if (bottom === 128) ctx.fillRect(0, 108, 512, 20)
    for (let i = 0; i < count; i++) {
      const x = (i + next()) / count * 512, lean = (x / 512 - .35) * 46, top = bottom - reach * (.7 + next() * .3)
      ctx.beginPath(); ctx.moveTo(x - width / 2, bottom); ctx.quadraticCurveTo(x, (bottom + top) / 2, x + lean, top); ctx.quadraticCurveTo(x + width / 2, (bottom + top) / 2, x + width / 2, bottom); ctx.fill()
    }
  }
  return element
}
