// Reads texture files, whole texture sets and saved materials.
import { unzipSync, zipSync, strFromU8, strToU8 } from 'three/addons/libs/fflate.module.js'
import { flipped, kindOf } from './photo'
import { normals } from './patterns'
import { faultOf, picturesOf, validPicture, type Maps, type Picture, type Pictures, type Surface } from './surface'

const largest = 2048
/** The type a picture really has, going by its first bytes. */
function typeOf(bytes: Uint8Array) {
  const [a, b, c, d] = bytes
  if (a === 0x89 && b === 0x50) return 'image/png'
  if (a === 0xff && b === 0xd8) return 'image/jpeg'
  if (a === 0x52 && b === 0x49 && c === 0x46 && d === 0x46) return 'image/webp'
  if (a === 0x23 && b === 0x3f) return 'image/vnd.radiance'
}
export async function toDataUrl(blob: Blob) {
  const type = typeOf(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))
  if (!type) throw new Error('Use a PNG, JPEG or WebP picture.')
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(new Blob([blob], { type }))
  })
}

type Fix = 'invert' | 'flip' | 'bumps' | 'packed'
/** Keeps a texture as it is if it fits, and otherwise makes it smaller. */
export async function readPicture(file: Blob, name: string, fix?: Fix): Promise<Picture> {
  const image = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }).catch(() => { throw new Error(`“${name}” could not be opened. Use PNG, JPEG or WebP textures.`) })
  try {
    const scale = Math.min(1, largest / Math.max(image.width, image.height))
    if (scale === 1 && !fix && file.size < 12e6) return { name: name.slice(0, 200), data: await toDataUrl(file) }
    let width = Math.max(1, Math.round(image.width * scale)), height = Math.max(1, Math.round(image.height * scale))
    if (fix === 'bumps') width = height = Math.min(1024, Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, width, height)
    if (fix) {
      const pixels = ctx.getImageData(0, 0, width, height), { data } = pixels
      if (fix === 'bumps') pixels.data.set(normals(Float32Array.from({ length: width * height }, (_, i) => data[i * 4] / 255), width, .025))
      else for (let i = 0; i < data.length; i += 4) {
        if (fix === 'invert') data[i] = data[i + 1] = data[i + 2] = 255 - data[i]
        if (fix === 'flip') data[i + 1] = 255 - data[i + 1]
        // glTF leaves red free, which would read as crevice shadow.
        if (fix === 'packed') data[i] = 255
      }
      ctx.putImageData(pixels, 0, 0)
    }
    // Chromium writes WebP without loss at full quality. Other browsers fall back to PNG.
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 1))
    if (!blob) throw new Error(`“${name}” is too large for this browser.`)
    return { name: name.slice(0, 200), data: await toDataUrl(blob) }
  } finally { image.close() }
}

export type Found = { maps: Maps, pictures: Pictures, name?: string, skipped: string[] }
/** Sorts texture files into a material by their names. A ZIP counts as the files in it. */
export async function readTextures(input: File[]): Promise<Found> {
  const files: { name: string, blob: Blob }[] = []
  for (const file of input) {
    if (!/\.zip$/i.test(file.name)) { files.push({ name: file.name, blob: file }); continue }
    let total = 0
    const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: ({ name, originalSize }: { name: string, originalSize: number }) => {
      if (!/\.(png|jpe?g|webp)$/i.test(name) || /(^|\/)(__MACOSX|\.)/.test(name)) return false
      if ((total += originalSize) > 400e6) throw new Error('This ZIP is too large. Pick the texture files themselves.')
      return true
    } })
    for (const [name, bytes] of Object.entries(entries)) files.push({ name: name.replace(/^.*\//, ''), blob: new Blob([bytes as Uint8Array<ArrayBuffer>]) })
  }
  const found: Found = { maps: {}, pictures: {}, skipped: [] }
  const add = async (key: keyof Maps, file: typeof files[number], fix?: Fix) => {
    if (found.maps[key]) { found.skipped.push(file.name); return }
    const id = crypto.randomUUID()
    found.maps[key] = id
    found.pictures[id] = await readPicture(file.blob, file.name, fix)
  }
  const sorted = files.map(file => ({ file, kind: kindOf(file.name) }))
  // OpenGL normals win over DirectX ones when a set has both.
  sorted.sort((a, b) => Number(flipped(a.file.name)) - Number(flipped(b.file.name)))
  const heights: typeof files = []
  for (const { file, kind } of sorted) {
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) found.skipped.push(file.name)
    else if (kind === 'height') heights.push(file)
    else if (kind === 'gloss') await add('roughness', file, 'invert')
    else if (kind === 'metalrough') await add('packed', file, 'packed')
    else if (kind === 'normal') await add('normal', file, flipped(file.name) ? 'flip' : undefined)
    else if (kind) await add(kind, file)
    else if (files.length === 1) await add('color', file)
    else found.skipped.push(file.name)
  }
  if (heights[0] && !found.maps.normal) await add('normal', heights.shift()!, 'bumps')
  found.skipped.push(...heights.map(f => f.name))
  if (!Object.keys(found.maps).length) throw new Error('No textures were recognized. Name them by what they hold, such as wood_color.png, wood_normal.png and wood_roughness.png.')
  const first = files.find(f => kindOf(f.name))?.name.replace(/\.\w+$/, '').split(/[_\-. ]+/)
  if (first) {
    const end = first.findIndex((_, i) => i > 0 && kindOf(first.slice(i, i + 1).join('_')))
    found.name = first.slice(0, end > 0 ? end : 1).join(' ').slice(0, 80) || undefined
  }
  return found
}

export type Saved = { surface: Surface, pictures: Pictures }
export const extension = '.swgstudiomat'
/** A material as one file that another editor can open. */
export function writeMaterial({ surface, pictures }: Saved) {
  const used = new Set(picturesOf(surface)), own = Object.fromEntries(Object.entries(pictures).filter(([id]) => used.has(id)))
  return new Blob([zipSync({ 'material.json': strToU8(JSON.stringify({ format: 'swgstudio-material-1', surface, pictures: own })) }, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}
export async function readMaterial(file: Blob): Promise<Saved> {
  const wrong = new Error('Choose an SWG Tools material file.')
  try {
    const { 'material.json': text } = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: ({ name, originalSize }: { name: string, originalSize: number }) => name === 'material.json' && originalSize < 200e6 })
    const { format, surface, pictures } = JSON.parse(strFromU8(text))
    const fraction = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1
    if (format !== 'swgstudio-material-1' || typeof surface.name !== 'string' || !/^#[\da-f]{6}$/i.test(surface.color) || !fraction(surface.metalness) || !fraction(surface.roughness)
      || faultOf(surface) || !Object.values(pictures).every(validPicture)) throw wrong
    return { surface, pictures }
  } catch { throw wrong }
}
