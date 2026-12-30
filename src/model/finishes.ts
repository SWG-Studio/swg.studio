import {
  CanvasTexture, LinearFilter, LinearMipmapLinearFilter, MeshStandardMaterial,
  RepeatWrapping, SRGBColorSpace, Vector2, type MeshStandardMaterialParameters,
} from 'three'

// Small repeatable tiles keep the close-up detail on the model during a GLB export.
function tile(name: string, width: number, u: number, v: number,
  sample: (x: number, y: number, noise: number) => number[]) {
  let seed = 97
  const pixels = new Uint8ClampedArray(width * width * 4)
  for (let i = 0; i < width * width; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    pixels.set([...sample(i % width, Math.floor(i / width), seed / 4294967296), 255], i * 4)
  }
  // GLTFExporter uses drawImage to bake normal scale, so keep an image-backed source.
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = width
  canvas.getContext('2d')!.putImageData(new ImageData(pixels, width, width), 0, 0)
  const texture = new CanvasTexture(canvas)
  texture.flipY = false
  texture.name = name
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.repeat.set(u, v)
  texture.magFilter = LinearFilter
  texture.minFilter = LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

function finish(name: string, color: number, metalness: number, roughness: number,
  options?: MeshStandardMaterialParameters) {
  return new MeshStandardMaterial({ name, color, metalness, roughness, ...options })
}

export function finishes() {
  const grain = tile('Pebble grain', 256, 4, 1.25, (x, y, n) => {
    const a = n * Math.PI * 2
    const r = 54 + 18 * Math.sin(x * 2 + y) * Math.sin(3 * y)
    return [128 + Math.cos(a) * r, 128 + Math.sin(a) * r, 245]
  })
  const brushed = tile('Circular brushing', 256, 3, 1, (_x, y, n) =>
    [127 + 6 * n, 126 + 24 * Math.cos(y * 1.127) * Math.sin(7 * y) + 9 * n, 254])
  const weave = tile('Woven mesh', 32, 10, 12, (x, y, n) => {
    const u = (x + 4 * Math.floor(y / 8)) % 8 - 3.5
    const v = y % 8 - 3.5
    const c = Math.hypot(u, v) < 3.1 ? 30 + n * 80 : 197 + n * 57
    return [c, c, c]
  })
  weave.colorSpace = SRGBColorSpace
  return {
    alloy: finish('Satin titanium', 0xcad0d9, 0.76, 0.34),
    dial: finish('Spun aluminum', 0xd5d9df, 0.69, 0.36,
      { normalMap: brushed, normalScale: new Vector2(0.16, 0.16) }),
    polished: finish('Diamond cut', 0xdfe5ef, 0.9, 0.19),
    graphite: finish('Anodized graphite', 0x41434d, 0.72, 0.31),
    rubber: finish('Carbon rubber', 0x191b22, 0.14, 0.63),
    ink: finish('Etched carbon', 0x21222a, 0.36, 0.38),
    holes: finish('Recess', 0x080810, 0, 0.8),
    pad: finish('Charcoal leather', 0x272831, 0.05, 0.53,
      { normalMap: grain, normalScale: new Vector2(0.29, 0.29) }),
    seam: finish('Leather piping', 0x181821, 0.08, 0.45),
    thread: finish('Bonded nylon', 0x666775, 0.06, 0.7),
    speaker: finish('Acoustic knit', 0x34353f, 0.08, 0.81, { map: weave }),
    light: finish('Ion violet', 0x8452ff, 0.2, 0.28,
      { emissive: 0x8540ff, emissiveIntensity: 1.5 }),
  }
}

export type Finishes = ReturnType<typeof finishes>
