import { readPsd, type Layer, type PixelData, type Psd } from 'ag-psd'

export type Cutout = {
  canvas: HTMLCanvasElement
  name: string
  folders: Layer[]
  hidden: boolean
  opacity: number
  x: number
  y: number
  w: number
  h: number
}

function byte(data: PixelData['data'], index: number, alpha = false) {
  if (data instanceof Uint16Array) return data[index] >>> 8
  if (data instanceof Float32Array) return 255 * Math.max(0, data[index]) ** (alpha ? 1 : 1 / 2.2)
  return data[index]
}

type PaintPixels = Omit<Cutout,'canvas'> & {
  pixels:Uint8ClampedArray<ArrayBuffer>; width:number; height:number
}

function cutout(psd: Psd, layer: Layer, folders: Layer[]): PaintPixels | undefined {
  if (!layer.imageData) return
  const { width, height, data } = layer.imageData
  const left = layer.left ?? 0, top = layer.top ?? 0
  // Many painting apps store each feature on a canvas-sized transparent sheet.
  // Crop to painted pixels so shape pivots follow the actual artwork.
  let x0 = width, y0 = height, x1 = 0, y1 = 0
  for (let y = Math.max(0, -top); y < Math.min(height, psd.height - top); y++) {
    for (let x = Math.max(0, -left); x < Math.min(width, psd.width - left); x++) {
      if (data[(y * width + x) * 4 + 3] <= 0) continue
      x0 = Math.min(x0, x); y0 = Math.min(y0, y)
      x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1)
    }
  }
  if (x1 <= x0 || y1 <= y0) return
  if (x1 - x0 > 16384 || y1 - y0 > 16384) throw new Error('Resize PSD layers to 16,384 pixels per side or less.')
  const stack = [...folders, layer]
  const masks = stack.flatMap(l => l.mask?.imageData && !l.mask.disabled ? [l.mask] : [])
  // Keep straight alpha in memory until packing. A canvas round trip can
  // round the same translucent RGB differently across canvas backends.
  const pixels = new Uint8ClampedArray((x1-x0)*(y1-y0)*4)
  for (let y = y0, dest = 0; y < y1; y++) {
    for (let x = x0; x < x1; x++, dest += 4) {
      const src = (y * width + x) * 4
      let alpha = byte(data, src + 3, true)
      for (const mask of masks) {
        const mx = left + x - (mask.left ?? 0), my = top + y - (mask.top ?? 0)
        const image = mask.imageData!
        const amount = mx < 0 || my < 0 || mx >= image.width || my >= image.height
          ? mask.defaultColor ?? 255 : byte(image.data, (my * image.width + mx) * 4, true)
        alpha *= 1 - (1 - amount / 255) * (mask.userMaskDensity ?? 1)
      }
      pixels[dest + 3] = alpha
      if (pixels[dest + 3]) for (let k = 0; k < 3; k++) pixels[dest + k] = byte(data, src + k)
    }
  }
  const scale = 1.8 / psd.height
  return {
    pixels, width:x1-x0, height:y1-y0, folders, name: layer.name || 'Layer',
    hidden: stack.some(l => l.hidden),
    opacity: stack.reduce((a, l) => a * (l.opacity ?? 1) * (l.fillOpacity ?? 1), 1),
    x: (left + (x0 + x1) / 2 - psd.width / 2) * scale,
    y: (psd.height - top - (y0 + y1) / 2) * scale,
    w: (x1-x0) * scale,
    h: (y1-y0) * scale,
  }
}

export async function readPainting(file: File) {
  if (file.size > 128 * 1024 ** 2) throw new Error('Reduce the PSD file size to 128 MiB or less.')
  const psd = readPsd(await file.arrayBuffer(), {
    useImageData: true, skipCompositeImageData: true, skipThumbnail: true,
    skipLinkedFilesData: true, imageResourcesWhitelist: [], totalMemoryLimit: 256 * 1024 ** 2,
  })
  const layers: PaintPixels[] = []
  function visit(layer: Layer, folders: Layer[]) {
    if (layers.length >= 512 || folders.length > 48) throw new Error('Simplify the PSD layer stack before importing.')
    if (layer.children) {
      for (const child of layer.children) visit(child, [...folders, layer])
    } else {
      const part = cutout(psd, layer, folders)
      if (part) layers.push(part)
      delete layer.imageData
    }
  }
  // The PSD records and ag-psd's children start with the background.
  for (const layer of psd.children ?? []) visit(layer, [])
  if (!layers.length) throw new Error('No painted layers found. Save a layered PSD with rasterized artwork.')
  return {width:psd.width,height:psd.height,layers}
}

export async function readLayers(file: File):Promise<Cutout[]> {
  return (await readPainting(file)).layers.map(({pixels,width,height,...part})=>{
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Unable to decode PSD layer pixels.')
    context.putImageData(new ImageData(pixels,width,height),0,0)
    return {...part,canvas}
  })
}
