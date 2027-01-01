// Compares the view with a reference picture, says what differs and finds the camera that fits it.
import * as T from 'three'
import type { Reference, View } from './project'
import type { Session } from './session'

const names = ['top left', 'top', 'top right', 'left', 'middle', 'right', 'bottom left', 'bottom', 'bottom right']
export type Frame = { width: number, height: number, data: Uint8ClampedArray }
export type Mask = Frame & { on: Uint8Array, box: { x: number, y: number, w: number, h: number }, area: number }
/** Scores go from 0 to 100. Silhouette is missing when the picture's subject can't be told from its background. */
export type Comparison = { score: number, silhouette?: number, structure: number, color: number, weakest: string[], hints: string[] }

export function sheet(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true })! }
}
export async function decode(source: string) {
  const image = new Image()
  image.src = source
  await image.decode().catch(() => { throw new Error('This picture could not be opened. Use a PNG, JPEG or WebP file.') })
  return image
}
let decoded: { source: string, image: Promise<HTMLImageElement> } | undefined
const pictureOf = ({ image }: Reference) => (decoded?.source === image ? decoded : decoded = { source: image, image: decode(image) }).image

/** Reads a picture and keeps a copy that is small enough for the project file. */
export async function readReference(file: Blob, name: string): Promise<Reference> {
  const url = URL.createObjectURL(file)
  try {
    const image = await decode(url), scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight))
    if (image.naturalWidth < 16 || image.naturalHeight < 16) throw new Error('This picture is too small to compare with.')
    const { canvas, ctx } = sheet(image.naturalWidth * scale, image.naturalHeight * scale), { width, height } = canvas
    ctx.drawImage(image, 0, 0, width, height)
    const { data } = ctx.getImageData(0, 0, width, height)
    let clear = false
    for (let i = 3; i < data.length && !clear; i += 4) clear = data[i] < 250
    return { image: canvas.toDataURL(clear ? 'image/png' : 'image/jpeg', .92), width, height, name: name.slice(0, 80) }
  } finally { URL.revokeObjectURL(url) }
}

/** The part of the viewport that the reference covers. */
export function fit(width: number, height: number, { width: w, height: h }: Pick<Reference, 'width' | 'height'>) {
  const scale = Math.min(width / w, height / h)
  return { x: (width - w * scale) / 2, y: (height - h * scale) / 2, width: w * scale, height: h * scale }
}

export function pixels(source: CanvasImageSource, width: number, height: number, crop?: ReturnType<typeof fit>): Frame {
  const { ctx } = sheet(width, height)
  ctx.imageSmoothingQuality = 'high'
  if (crop) ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height)
  else ctx.drawImage(source, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}

function measure(frame: Frame, on: Uint8Array): Mask {
  // ImageData keeps its fields on the prototype, so spreading one would lose them.
  const { width, height, data } = frame
  let x0 = width, y0 = height, x1 = -1, y1 = -1, area = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (on[y * width + x]) {
    area++
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  return { width, height, data, on, area: area / (width * height), box: { x: x0 / width, y: y0 / height, w: Math.max(0, x1 - x0 + 1) / width, h: Math.max(0, y1 - y0 + 1) / height } }
}

/** Least squares for a color that changes smoothly across the picture. */
function backdrop({ width, height, data }: Frame, from: (i: number) => boolean) {
  const terms = (i: number) => { const x = i % width / width * 2 - 1, y = Math.floor(i / width) / height * 2 - 1; return [1, x, y, x * x, y * y, x * y] }
  const m = terms(0).map(() => new Float64Array(9)), step = Math.max(1, Math.floor(width * height / 20000))
  for (let i = 0; i < width * height; i += step) if (from(i)) {
    const t = terms(i)
    t.forEach((a, r) => { t.forEach((b, c) => { m[r][c] += a * b }); for (let c = 0; c < 3; c++) m[r][6 + c] += a * data[i * 4 + c] })
  }
  m.forEach((row, r) => { row[r] += 1e-3 })
  for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) if (k !== r) { const f = m[k][r] / m[r][r]; for (let c = r; c < 9; c++) m[k][c] -= f * m[r][c] }
  return (i: number) => {
    const t = terms(i), d = [0, 1, 2].map(c => data[i * 4 + c] - t.reduce((sum, v, r) => sum + v * m[r][6 + c] / m[r][r], 0))
    // Shadows change the brightness of a background more than its color.
    const light = (d[0] + d[1] + d[2]) / 3
    return Math.hypot(light, 1.6 * Math.hypot(d[0] - light, d[1] - light, d[2] - light))
  }
}
/** Calls back with each connected group of pixels. */
function groups(width: number, on: Uint8Array, each: (list: number[]) => void) {
  const seen = new Uint8Array(on.length)
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || seen[start]) continue
    const list = [start]
    seen[start] = 1
    for (let k = 0; k < list.length; k++) {
      const i = list[k], x = i % width
      for (const n of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) if (n >= 0 && n < on.length && on[n] && !seen[n]) { seen[n] = 1; list.push(n) }
    }
    each(list)
  }
}

/** Finds the subject. A cut-out picture says so itself. Otherwise the background is a color that changes smoothly in from the edges. */
export function subject(frame: Frame): Mask | undefined {
  const { width, height, data } = frame, count = width * height
  let on = new Uint8Array(count), clear = 0
  for (let i = 0; i < count; i++) if (data[i * 4 + 3] < 128) clear++
  if (clear > count * .02) for (let i = 0; i < count; i++) on[i] = Number(data[i * 4 + 3] >= 128)
  else {
    const edge = (i: number) => i % width < 2 || i % width >= width - 2 || i < width * 2 || i >= count - width * 2
    let away = backdrop(frame, edge)
    let near = 0, all = 0
    for (let i = 0; i < count; i++) if (edge(i)) { all++; if (away(i) < 30) near++ }
    if (near < all * .6) return
    for (const limit of [30, 24, 24]) {
      const far = away, close = Uint8Array.from({ length: count }, (_, i) => Number(far(i) < limit)), back = new Uint8Array(count)
      // Background shows through holes too, but a few pixels of the same color do not count.
      groups(width, close, list => { if (list.length > count * .004 && (list.some(edge) || list.filter(i => far(i) < 11).length > list.length * .6)) for (const i of list) back[i] = 1 })
      on = back.map(v => 1 - v)
      away = backdrop(frame, i => !!back[i])
    }
    groups(width, on, list => { if (list.length < count * .002) for (const i of list) on[i] = 0 })
  }
  const mask = measure(frame, on)
  return mask.area > .01 && mask.area < .96 ? mask : undefined
}

export function overlap(a: Mask, b: Mask) {
  let both = 0, any = 0
  for (let i = 0; i < a.on.length; i++) { both += a.on[i] & b.on[i]; any += a.on[i] | b.on[i] }
  return any ? both / any : 0
}

const linear = (v: number) => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
/** Lightness, green to red and blue to yellow, spaced the way people see them. */
function oklab(data: ArrayLike<number>, i: number) {
  const [r, g, b] = [linear(data[i]), linear(data[i + 1]), linear(data[i + 2])]
  const l = Math.cbrt(.4122 * r + .5363 * g + .0515 * b), m = Math.cbrt(.2119 * r + .6807 * g + .1074 * b), s = Math.cbrt(.0883 * r + .2817 * g + .63 * b)
  return [.2105 * l + .7936 * m - .0041 * s, 1.978 * l - 2.4286 * m + .4506 * s, .026 * l + .7828 * m - .8087 * s]
}
const luma = ({ data }: Frame) => Float32Array.from({ length: data.length / 4 }, (_, i) => (.299 * data[i * 4] + .587 * data[i * 4 + 1] + .114 * data[i * 4 + 2]) / 255)

/** How alike the shapes and shading are in small windows, as SSIM measures it. */
function structure(a: Frame, b: Frame, within?: Uint8Array) {
  const [p, q] = [luma(a), luma(b)], { width, height } = a, size = 8
  let sum = 0, count = 0
  for (let y = 0; y + size <= height; y += 4) for (let x = 0; x + size <= width; x += 4) {
    let inside = 0, mp = 0, mq = 0, pp = 0, qq = 0, pq = 0
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
      const k = (y + j) * width + x + i
      inside += within ? within[k] : 1
      mp += p[k]; mq += q[k]; pp += p[k] ** 2; qq += q[k] ** 2; pq += p[k] * q[k]
    }
    if (inside < 8) continue
    const n = size * size
    mp /= n; mq /= n
    const vp = pp / n - mp * mp, vq = qq / n - mq * mq, cov = pq / n - mp * mq
    sum += (2 * mp * mq + 1e-4) * (2 * cov + 9e-4) / ((mp * mp + mq * mq + 1e-4) * (vp + vq + 9e-4))
    count++
  }
  return count ? Math.max(0, sum / count) : 0
}

export const percent = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 100)
function judge(reference: Frame, render: Frame, wanted: Mask | undefined, shown: Mask): Comparison {
  const { width, height } = reference, count = width * height, within = wanted && wanted.on.map((v, i) => v | shown.on[i])
  const cells = names.map(() => [0, 0]), tone = [[0, 0, 0, 0], [0, 0, 0, 0]]
  let off = 0, seen = 0
  // Where both outlines cover each other, colors belong to the same things.
  const shared = wanted && wanted.on.reduce((n, v, i) => n + (v & shown.on[i]), 0) > count * wanted.area * .3 ? wanted.on.map((v, i) => v & shown.on[i]) : undefined
  for (let i = 0; i < count; i++) {
    if (within && !within[i]) continue
    const a = oklab(reference.data, i * 4), b = oklab(render.data, i * 4), miss = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    const cell = cells[Math.min(2, Math.floor((i % width) / width * 3)) + 3 * Math.min(2, Math.floor(i / width / height * 3))]
    off += miss; seen++; cell[0] += miss; cell[1]++
    for (const [sum, lab, on] of [[tone[0], a, shared?.[i] ?? wanted?.on[i] ?? 1], [tone[1], b, shared?.[i] ?? (wanted ? shown.on[i] : 1)]] as const) if (on) { lab.forEach((v, c) => { sum[c] += v }); sum[3]++ }
  }
  const silhouette = wanted && overlap(wanted, shown), alike = structure(reference, render, within), color = 1 - Math.min(1, off / Math.max(1, seen) / .3)
  const hints: string[] = [], say = (test: number, limit: number, more: string, less: string) => { if (Math.abs(test) > limit) hints.push(test > 0 ? more : less) }
  if (!shown.area) hints.push('Nothing of the model is in view.')
  else if (wanted) {
    const [w, s] = [wanted.box, shown.box], share = (v: number) => Math.round(Math.abs(v) * 100) + '%'
    const wide = s.w / w.w - 1, tall = s.h / w.h - 1, slim = s.w * width / (s.h * height) / (w.w * width / (w.h * height)) - 1
    if (Math.abs(slim) > .06) hints.push(`The model is ${share(slim)} too ${slim > 0 ? 'wide' : 'narrow'} for its height.`)
    if (Math.sign(wide) === Math.sign(tall)) say(Math.min(Math.abs(wide), Math.abs(tall)) * Math.sign(wide), .05, 'It appears larger than in the reference. Move the camera back.', 'It appears smaller than in the reference. Move the camera closer.')
    say(s.x + s.w / 2 - w.x - w.w / 2, .03, 'It sits too far right.', 'It sits too far left.')
    say(s.y + s.h / 2 - w.y - w.h / 2, .03, 'It sits too low.', 'It sits too high.')
  }
  if (tone[0][3] && tone[1][3]) {
    const by = [0, 1, 2].map(c => tone[1][c] / tone[1][3] - tone[0][c] / tone[0][3])
    say(by[0], .05, 'It is too bright.', 'It is too dark.')
    say(by[1], .025, 'Its color is too red.', 'Its color is too green.')
    say(by[2], .025, 'Its color is too yellow.', 'Its color is too blue.')
  }
  const weakest = cells.map(([sum, n], i) => ({ name: names[i], miss: n > count * .002 ? sum / n : 0 })).filter(c => c.miss > .08).sort((a, b) => b.miss - a.miss).slice(0, 3).map(c => c.name)
  const score = silhouette === undefined ? alike * .5 + color * .5 : silhouette * .4 + alike * .3 + color * .3
  return { score: percent(score), ...silhouette !== undefined && { silhouette: percent(silhouette) }, structure: percent(alike), color: percent(color), weakest, hints }
}

function compose(reference: Frame, render: Frame, result: Comparison) {
  const { width, height } = reference, pad = 10, top = 30, foot = 24 * Math.max(1, Math.ceil(result.hints.length / 2)) + 34
  const { canvas, ctx } = sheet(width * 3 + pad * 4, height + top + foot)
  ctx.fillStyle = '#17181d'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const difference = new ImageData(width, height)
  for (let i = 0; i < width * height * 4; i += 4) {
    const a = oklab(reference.data, i), b = oklab(render.data, i), v = Math.min(1, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / .35)
    difference.data.set([Math.min(255, v * 420), Math.max(0, v - .45) * 420, 45 * (1 - v) + 18, 255], i)
  }
  ctx.font = '600 14px Inter Variable, Inter, system-ui, sans-serif'
  const panels = [['Reference', reference], ['SWG Tools', render], ['Difference', difference]] as const
  panels.forEach(([name, { data }], i) => {
    const x = pad + i * (width + pad)
    ctx.fillStyle = '#c9cbd8'
    ctx.fillText(name, x, 20)
    // Clear pixels would show the sheet through.
    const { canvas: part, ctx: paint } = sheet(width, height)
    paint.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0)
    ctx.drawImage(part, x, top)
  })
  ctx.fillStyle = '#fff'
  const { score, silhouette, structure, color } = result
  ctx.fillText(`Match ${score}   Silhouette ${silhouette ?? 'n/a'}   Structure ${structure}   Color ${color}`, pad, height + top + 24)
  ctx.fillStyle = '#f2c591'
  ctx.font = '13px Inter Variable, Inter, system-ui, sans-serif'
  result.hints.forEach((text, i) => ctx.fillText(text, pad + (i % 2) * canvas.width / 2, height + top + 48 + 22 * (i >> 1)))
  return canvas
}

/** Runs with the canvas at a small size. The viewport comes back when it is done. */
export async function small<R>(s: Session, longest: number, reference: Reference, act: (shoot: (only?: 'mask') => Frame, size: [number, number]) => R | Promise<R>) {
  const { stage } = s, { clientWidth: w, clientHeight: h } = stage.canvas, aspect = w && h ? w / h : 1.5
  if (stage.exporting) throw new Error('A movie is rendering. Try again after it is done.')
  const scale = longest / Math.max(reference.width, reference.height), size = [reference.width, reference.height].map(v => Math.max(8, Math.round(v * scale))) as [number, number]
  // The reference covers part of the view, as it does in the viewport.
  const part = fit(aspect * 1000, 1000, reference), full = size[0] / part.width * 1000, width = Math.round(full * aspect), height = Math.round(full)
  const crop = { x: part.x / aspect / 1000 * width, y: part.y / 1000 * height, width: part.width / aspect / 1000 * width, height: part.height / 1000 * height }
  return stage.sized(width, height, () => act(only => {
    stage.only = only
    try { stage.draw() } finally { stage.only = undefined }
    return pixels(stage.canvas, ...size, crop)
  }, size))
}
export const solid = (frame: Frame) => measure(frame, Uint8Array.from({ length: frame.data.length / 4 }, (_, i) => Number(frame.data[i * 4] > 90)))

export async function compare(s: Session): Promise<{ result: Comparison, sheet: HTMLCanvasElement }> {
  const { reference } = s.doc
  if (!reference) throw new Error('Add a reference picture first.')
  const image = await pictureOf(reference)
  return small(s, 420, reference, (shoot, size) => {
    const wanted = pixels(image, ...size), render = shoot(), shown = solid(shoot('mask')), target = subject(wanted)
    // Judge a cut-out against the same background as the render.
    if (target) for (let i = 0; i < target.on.length; i++) if (wanted.data[i * 4 + 3] < 128) wanted.data.set(shown.on[i] ? [28, 30, 37, 255] : render.data.subarray(i * 4, i * 4 + 4), i * 4)
    const result = judge(wanted, render, target, shown)
    return { result, sheet: compose(wanted, render, result) }
  })
}

/** Turns the camera around the model until its outline and shading fit the reference. */
export async function matchView(s: Session, progress: (done: number) => void = () => {}): Promise<{ before: number, after: number }> {
  const { reference } = s.doc
  if (!reference) throw new Error('Add a reference picture first.')
  const image = await pictureOf(reference), { stage } = s, from = stage.view
  const box = new T.Box3()
  for (const { id, kind } of s.doc.assets) if (kind !== 'Light' && stage.models.get(id)!.root.visible) box.expandByObject(stage.models.get(id)!.root)
  if (box.isEmpty()) throw new Error('Add a model first.')
  const middle = box.getCenter(new T.Vector3()), reach = box.getSize(new T.Vector3()).length() / 2
  let best: { view: View, score: number } | undefined, before = 0
  await small(s, 112, reference, async (shoot, size) => {
    const wanted = pixels(image, ...size), target = subject(wanted)
    if (!target) throw new Error('The subject can’t be told apart from the background of this picture. Use one with a plain or transparent background, or line up the view by hand.')
    const tan = Math.tan(T.MathUtils.degToRad(from.fov / 2)), eye = new T.Vector3(), right = new T.Vector3(), up = new T.Vector3()
    // The outline decides. Shading only tells the front from the back, so the wide search does without it.
    const score = (shading: boolean) => {
      const shown = solid(shoot('mask'))
      return { shown, score: shown.area ? overlap(target, shown) * (shading ? .85 : 1) + (shading ? structure(wanted, shoot(), target.on) * .15 : 0) : 0 }
    }
    stage.look(from)
    before = score(true).score
    best = { view: from, score: before }
    const { height: high } = fit(stage.canvas.width, stage.canvas.height, reference), share = high / stage.canvas.height
    const attempt = (around: number, above: number, distance: number, center: T.Vector3, shading = false, rounds = 2) => {
      let found = { score: 0, distance, center }
      for (let round = 0; round < rounds; round++) {
        const direction = new T.Vector3().setFromSphericalCoords(1, above, around)
        eye.copy(center).addScaledVector(direction, distance)
        const view: View = { eye: eye.toArray(), target: center.toArray(), fov: from.fov }
        stage.look(view)
        const { shown, score: value } = score(shading && round === rounds - 1)
        if (shading ? round === rounds - 1 : value > found.score) found = { score: value, distance, center }
        if (shading && round === rounds - 1 && value > best!.score) best = { view, score: value }
        if (!shown.area || round === rounds - 1) break
        // The size and place of the outline say how far to move.
        const zoom = Math.sqrt(shown.box.w * shown.box.h / (target.box.w * target.box.h)), tall = 2 * tan * distance * zoom * share, wide = tall * size[0] / size[1]
        right.setFromMatrixColumn(stage.camera.matrixWorld, 0)
        up.setFromMatrixColumn(stage.camera.matrixWorld, 1)
        const dx = shown.box.x + shown.box.w / 2 - .5 - (target.box.x + target.box.w / 2 - .5), dy = shown.box.y + shown.box.h / 2 - .5 - (target.box.y + target.box.h / 2 - .5)
        center = center.clone().addScaledVector(right, dx * wide).addScaledVector(up, -dy * tall)
        distance = Math.max(reach * .4, distance * zoom)
      }
      return found
    }
    const far = reach / Math.sin(T.MathUtils.degToRad(from.fov / 2)), sweep: [number, number][] = []
    for (const above of [1.5, 1.2, .85]) for (let i = 0; i < 12; i++) sweep.push([i / 12 * 2 * Math.PI, above])
    const tried: { around: number, above: number, score: number, distance: number, center: T.Vector3 }[] = []
    const pause = () => new Promise(resolve => setTimeout(resolve))
    for (const [i, [around, above]] of sweep.entries()) {
      tried.push({ around, above, ...attempt(around, above, far, middle) })
      progress(i / sweep.length * .7)
      if (i % 3 === 0) await pause()
    }
    // Refine the three best directions, because a symmetrical model fits from several sides.
    const picks = tried.sort((a, b) => b.score - a.score).slice(0, 4)
    for (const pick of picks) Object.assign(pick, attempt(pick.around, pick.above, pick.distance, pick.center, true))
    picks.sort((a, b) => b.score - a.score).splice(2)
    const started = performance.now()
    for (const [i, pick] of picks.entries()) {
      for (let step = .26; step > .006 && performance.now() - started < 15000; step /= 2) {
        for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const around = pick.around + da * step, above = Math.min(1.75, Math.max(.05, pick.above + db * step)), next = attempt(around, above, pick.distance, pick.center, true)
          if (next.score > pick.score) Object.assign(pick, next, { around, above })
        }
        await pause()
      }
      progress(.7 + (i + 1) / picks.length * .3)
    }
  }).finally(() => stage.setView(best?.view ?? from))
  return { before: percent(before), after: percent(best!.score) }
}
