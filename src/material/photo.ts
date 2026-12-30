// Works out a whole material from one picture of a surface.
import { normals, pack, type Sheets } from './patterns'
import type { Photo } from './surface'

/** Averages over a square window, wrapping around the edges. */
function blur(source: Float32Array<ArrayBuffer>, size: number, radius: number) {
  let from = source, to = new Float32Array(source.length)
  for (let pass = 0; pass < 4; pass++) {
    const across = pass % 2 === 0, a = across ? 1 : size, b = across ? size : 1
    for (let line = 0; line < size; line++) {
      let sum = 0
      for (let k = -radius; k <= radius; k++) sum += from[line * b + ((k % size + size) % size) * a]
      for (let i = 0; i < size; i++) {
        to[line * b + i * a] = sum / (radius * 2 + 1)
        sum += from[line * b + (i + radius + 1) % size * a] - from[line * b + (i - radius + size) % size * a]
      }
    }
    ;[from, to] = [to, pass ? from : new Float32Array(source.length)]
  }
  return from
}

export function readPhoto(pixels: Uint8ClampedArray, size: number, { seamless = true, even = .6, gloss = .4 }: Omit<Photo, 'image'>): Sheets {
  const count = size * size, color = new Uint8ClampedArray(count * 4)
  if (!seamless) color.set(pixels)
  else {
    // The picture's middle covers the edges, where it would not join up, and fades out toward the center.
    const half = size >> 1, band = .22
    const weight = (i: number) => { const d = Math.min(i + .5, size - i - .5) / size / band, t = Math.min(1, d); return t * t * (3 - 2 * t) }
    const edge = Float32Array.from({ length: size }, (_, i) => weight(i))
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, w = edge[x] * edge[y]
      // Shifted by half, a seam that runs along an edge lands in the middle, so each direction takes its own copy.
      const sx = (x + half) % size, sy = (y + half) % size, a = (y * size + sx) * 4, b = (sy * size + x) * 4, c = (sy * size + sx) * 4
      const wa = (1 - edge[x]) * edge[y], wb = edge[x] * (1 - edge[y]), wc = (1 - edge[x]) * (1 - edge[y])
      for (let k = 0; k < 3; k++) color[i + k] = pixels[i + k] * w + pixels[a + k] * wa + pixels[b + k] * wb + pixels[c + k] * wc
    }
  }
  const light = new Float32Array(count)
  for (let i = 0; i < count; i++) { light[i] = (color[i * 4] * .299 + color[i * 4 + 1] * .587 + color[i * 4 + 2] * .114) / 255; color[i * 4 + 3] = 255 }
  const broad = blur(light, size, Math.max(1, size >> 4)), mean = light.reduce((a, b) => a + b, 0) / count
  // Take out shading that the light left on the surface.
  if (even) for (let i = 0; i < count; i++) {
    const gain = 1 + (Math.min(4, (mean + .02) / (broad[i] + .02)) - 1) * even
    for (let k = 0; k < 3; k++) color[i * 4 + k] *= gain
  }
  // Bright detail counts as raised, and dark detail as sunk in.
  const middle = blur(light, size, Math.max(1, size >> 7)), height = new Float32Array(count), rough = new Float32Array(count)
  let spread = 0
  for (let i = 0; i < count; i++) { height[i] = (light[i] - broad[i]) * .55 + (middle[i] - broad[i]) * .45; spread += height[i] * height[i] }
  spread = Math.sqrt(spread / count) * 5 + .02
  for (let i = 0; i < count; i++) {
    height[i] = Math.min(1, Math.max(0, .5 + height[i] / spread))
    rough[i] = 1 - gloss * height[i] * .7
  }
  const bump = Math.min(.02, spread * .02)
  return { size, color, normal: normals(height, size, bump), packed: pack({ size, height, rough, bump }) }
}

const kinds: [string, RegExp][] = [
  ['packed', /(^|[^a-z])(orm|arm|occlusionroughnessmetal\w*)([^a-z]|$)/],
  ['normal', /(^|[^a-z])(normal|normals|nor|nrm|norm)([^a-z]|$)|normal(map|gl|dx|opengl|directx)|nor_?(gl|dx)/],
  ['height', /(^|[^a-z])(height|displacement|disp|displace|bump|depth)([^a-z]|$)/],
  ['gloss', /gloss|smoothness/],
  ['metalrough', /metal(lic|ness)?_?-?rough/],
  ['roughness', /rough|(^|[^a-z])rgh([^a-z]|$)/],
  ['metalness', /metal|(^|[^a-z])mtl([^a-z]|$)/],
  ['occlusion', /occlusion|ambient|(^|[^a-z])(ao|occ)([^a-z]|$)/],
  ['emissive', /emissi|emit|glow/],
  ['color', /colou?r|albedo|diff(use)?|(^|[^a-z])(col|bc|base|d)([^a-z]|$)/],
]
/** What a texture file holds, going by the names that texture sites and painting apps use. */
export function kindOf(file: string) {
  // The material's own name may contain "metal" or "base", so the last matching word decides.
  const name = file.replace(/^.*[\\/]/, '').replace(/\.\w+$/, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
  const parts = name.split(/[_\-. ]+/)
  for (let from = parts.length - 1; from >= 0; from--) {
    const tail = parts.slice(from).join('_'), found = kinds.find(([, test]) => test.test(tail))
    if (found) {
      const wider = parts.slice(Math.max(0, from - 2)).join('_')
      if (/occlusion_?roughness_?metal|(ambient|occlusion)_?-?rough/.test(wider)) return 'packed'
      if (found[0] === 'roughness' && /metal(lic|ness)?_rough/.test(wider)) return 'metalrough'
      return found[0] as 'packed' | 'normal' | 'height' | 'gloss' | 'metalrough' | 'roughness' | 'metalness' | 'occlusion' | 'emissive' | 'color'
    }
  }
}
/** DirectX normal maps point the other way. */
export const flipped = (file: string) => /normal_?-?(dx|directx)|(^|[^a-z])dx([^a-z]|$)|nor_?dx/i.test(file)
