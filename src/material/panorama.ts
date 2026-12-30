// Lights the scene with a photographed panorama, so materials reflect a real place.
import * as T from 'three/webgpu'

const width = 1024, height = 512

/** Shrinks an HDR or EXR panorama to what lighting needs and writes it as a small HDR file. */
export async function readPanorama(file: Blob, name: string): Promise<{ name: string, data: string }> {
  const buffer = await file.arrayBuffer(), exr = /\.exr$/i.test(name)
  const problem = new Error(`“${name}” could not be read. Use a panorama that is twice as wide as it is high, saved as HDR or EXR.`)
  let source: { width: number, height: number, data: ArrayLike<number> }
  try {
    if (exr) { const { EXRLoader } = await import('three/addons/loaders/EXRLoader.js'); source = new EXRLoader().setDataType(T.FloatType).parse(buffer) as unknown as typeof source }
    else { const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js'); source = new HDRLoader().setDataType(T.FloatType).parse(buffer) as unknown as typeof source }
  } catch { throw problem }
  const { width: w, height: h, data } = source, stride = data.length / (w * h)
  if (Math.abs(w / h - 2) > .05 || !(stride >= 1)) throw problem
  const out = new Uint8Array(width * height * 4), sum = [0, 0, 0]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.floor(x * w / width), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / width)), y0 = Math.floor(y * h / height), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / height))
    sum.fill(0)
    // EXR rows come from the bottom up.
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) for (let c = 0; c < 3; c++) {
      const v = data[((exr ? h - 1 - j : j) * w + i) * stride + (stride >= 3 ? c : 0)]
      if (v > 0) sum[c] += Math.min(v, 60000)
    }
    const [r, g, b] = sum.map(v => v / ((x1 - x0) * (y1 - y0))), top = Math.max(r, g, b)
    if (top < 1e-32) continue
    const exponent = Math.floor(Math.log2(top)) + 1, scale = 256 / 2 ** exponent
    out.set([r * scale, g * scale, b * scale, exponent + 128], (y * width + x) * 4)
  }
  const head = new TextEncoder().encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`), bytes = new Uint8Array(head.length + out.length)
  bytes.set(head)
  bytes.set(out, head.length)
  const { toDataUrl } = await import('./files')
  return { name: name.slice(0, 200), data: await toDataUrl(new Blob([bytes])) }
}

export async function openPanorama(data: string) {
  const { HDRLoader } = await import('three/addons/loaders/HDRLoader.js')
  const { width, height, data: pixels } = new HDRLoader().parse(await (await fetch(data)).arrayBuffer()) as unknown as { width: number, height: number, data: Uint16Array }
  const texture = new T.DataTexture(pixels, width, height, T.RGBAFormat, T.HalfFloatType)
  texture.mapping = T.EquirectangularReflectionMapping
  texture.colorSpace = T.LinearSRGBColorSpace
  texture.minFilter = texture.magFilter = T.LinearFilter
  texture.flipY = true
  texture.needsUpdate = true
  return texture
}
