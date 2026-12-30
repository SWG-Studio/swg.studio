import type { Item, Project, Vec } from '../project'
import { validateRig, type AvatarData, type Layer } from './keyforms.ts'
import { AvatarPhysics } from './physics.ts'

const MiB = 1024 ** 2
const snapshotSuffix = '.mesh.json.gz'
type Header = Pick<AvatarData, 'width' | 'height' | 'ppu' | 'pivot' | 'rollDegrees' | 'parameters'>
type Mesh = Layer & { partId?: string; forms: { xy: number[], opacity?: number }[] }

function parse(text: string, label: string) {
  try { return JSON.parse(text) }
  catch { throw Error(`Invalid JSON in ${label}.`) }
}

export function base64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer)
  if ('toBase64' in bytes && typeof bytes.toBase64 === 'function') return bytes.toBase64() as string
  const parts: string[] = []
  // Split on a multiple of three so only the last chunk needs padding.
  const stride = 24 * 1024
  for (let i = 0; i < bytes.length; i += stride) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + stride))))
  }
  return parts.join('')
}

// Match the package beside the selected snapshot first. An artwork directory
// may also contain source copies, unrelated PNGs, and several settings files.
function packageFiles(files: File[]) {
  const path = (file: File) => (file.webkitRelativePath || file.name).replaceAll('\\', '/')
  const snapshots = files.filter(f => f.name.toLowerCase().endsWith(snapshotSuffix))
  if (snapshots.length !== 1) throw Error('Select exactly one Name.mesh.json.gz snapshot and its companion files.')
  const snapshot = snapshots[0]
  const name = snapshot.name.slice(0, -snapshotSuffix.length)
  const prefix = path(snapshot).slice(0, -snapshot.name.length)
  function find(relative: string) {
    // File references only choose from the user's File objects. Never fetch URLs or open paths.
    if (typeof relative !== 'string' || /(^[/\\]|:|(?:^|[/\\])\.\.(?:[/\\]|$))/.test(relative)) {
      throw Error('Use relative package filenames in the avatar manifest.')
    }
    const wanted = relative.replaceAll('\\', '/').replace(/^\.\//, '').toLowerCase()
    const basename = wanted.split('/').at(-1)
    const matches = files.filter(f => f.name.toLowerCase() === basename)
    for (const candidate of [prefix + name + '/' + wanted, prefix + wanted, prefix + basename]) {
      const exact = matches.filter(f => path(f).toLowerCase() === candidate.toLowerCase())
      if (exact.length === 1) return exact[0]
    }
    if (matches.length > 1) throw Error(`Several files match ${basename}. Select one model folder.`)
    return matches[0]
  }
  return { snapshot, name, find }
}

async function sidecar(file: File) {
  if (file.size > 2 * MiB) throw Error(`${file.name} exceeds the 2 MiB settings limit.`)
  return parse(await file.text(), file.name)
}

async function readAtlases(files: File[]) {
  if (files.reduce((n, file) => n + file.size, 0) > 48 * MiB) throw Error('Atlas PNG files exceed 48 MiB combined.')
  let pixels = 0
  const urls: string[] = []
  for (const file of files) {
    if (file.size > 23 * MiB) throw Error(`${file.name} exceeds the 23 MiB PNG limit.`)
    const header = new DataView(await file.slice(0, 33).arrayBuffer())
    if (header.byteLength < 33 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
        header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) throw Error(`Invalid PNG header in ${file.name}.`)
    const w = header.getUint32(16), h = header.getUint32(20)
    pixels += w * h
    if (!w || !h || w > 4096 || h > 4096 || pixels > 32 * MiB) {
      throw Error('Limit atlas textures to 4096 pixels per side and 32 megapixels combined.')
    }
    if (typeof createImageBitmap === 'function') {
      try { (await createImageBitmap(file)).close() }
      catch { throw Error(`Could not decode ${file.name} as PNG.`) }
    }
    urls.push('data:image/png;base64,' + base64(await file.arrayBuffer()))
  }
  return urls
}

// Retain the root JSON around the meshes array, decoding and releasing one
// mesh per iteration. Scan structural delimiters only outside quoted strings.
async function scan(file: File, emit: (mesh: Mesh) => Promise<void>): Promise<Header> {
  if (file.size > 96 * MiB) throw Error('Compressed avatar snapshot exceeds 96 MiB.')
  // Bound each inflate step even if a browser supplies very large File chunks.
  let offset = 0
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      if (offset === file.size) return controller.close()
      const bytes = await file.slice(offset, offset + 64 * 1024).arrayBuffer()
      if (!bytes.byteLength) throw Error('The mesh snapshot is incomplete.')
      offset += bytes.byteLength
      controller.enqueue(new Uint8Array(bytes))
    },
  })
  const reader = input.pipeThrough(new DecompressionStream('gzip')).getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0, depth = 0, count = 0
  let header = '', tail = '', pending = ''
  let inList = false, ended = false, quoted = false, escaped = false, comma = false
  const malformed = () => Error('Invalid snapshot. Expected a meshes array of layer objects.')
  try {
    for (;;) {
      const { value, done } = await reader.read().catch(() => { throw Error('Cannot decompress the mesh snapshot. Check the gzip file.') })
      if (done) break
      bytes += value.length
      if (bytes > 256 * MiB) throw Error('Expanded avatar snapshot exceeds 256 MiB.')
      let text = decoder.decode(value, { stream: true })
      if (!inList) {
        header += text
        const start = /"meshes"\s*:\s*\[/.exec(header)
        if ((start?.index ?? header.length) > 2 * MiB) throw malformed()
        if (!start) continue
        const index = start.index + start[0].length
        text = header.slice(index)
        header = header.slice(0, index)
        inList = true
      }
      let begin = 0
      for (let i = 0; i < text.length; i++) {
        const c = text[i]
        if (ended) {
          tail += text.slice(i)
          if (tail.length > 2 * MiB) throw malformed()
          break
        }
        if (depth === 0) {
          if (/\s/.test(c)) continue
          if (c === ']' && comma) { ended = true; continue }
          if (c === ',' && comma) { comma = false; continue }
          if (c !== '{' || comma) throw malformed()
          begin = i
          depth = 1
        } else if (quoted) {
          if (escaped) escaped = false
          else if (c === '\\') escaped = true
          else if (c === '"') quoted = false
        } else if (c === '"') quoted = true
        else if (c === '{' || c === '[') {
          if (++depth > 32) throw malformed()
        } else if (c === '}' || c === ']') {
          if (--depth !== 0) continue
          if (++count > 512) throw Error('The snapshot exceeds 512 art meshes.')
          if (pending.length + i + 1 - begin > 16 * MiB) throw Error('An individual mesh exceeds the 16 MiB JSON limit.')
          await emit(parse(pending + text.slice(begin, i + 1), `mesh ${count}`))
          pending = ''
          comma = true
        }
      }
      if (depth) {
        pending += text.slice(begin)
        if (pending.length > 16 * MiB) throw Error('An individual mesh exceeds the 16 MiB JSON limit.')
      }
    }
    if (!ended) throw malformed()
    const meta = parse(header + ']' + tail + decoder.decode(), file.name)
    if (!Array.isArray(meta?.meshes) || meta.meshes.length) throw malformed()
    const { width, height, ppu, pivot, rollDegrees, parameters } = meta
    return { width, height, ppu, pivot, rollDegrees, parameters }
  } finally { await reader.cancel().catch(() => {}) }
}

async function pack(snapshot: File) {
  const layers: Layer[] = []
  const encoder = new CompressionStream('gzip')
  const writer = encoder.writable.getWriter()
  const result = new Response(encoder.readable).arrayBuffer()
  let floats = 0, metadata = 0
  let meta: Header
  try {
    meta = await scan(snapshot, async mesh => {
      if (!mesh || typeof mesh.id !== 'string' || !Array.isArray(mesh.uvs) || !Array.isArray(mesh.forms)
        || !Array.isArray(mesh.bindings) || !Array.isArray(mesh.indices) || !Number.isInteger(mesh.texture)
        || mesh.texture < 0 || mesh.texture > 7) throw Error('Missing or invalid mesh data in snapshot.')
      const { id, partId, texture, uvs, indices, order, bindings, maskIds, roll, forms } = mesh
      const layer = { id, partId, texture, uvs, indices, order, bindings, maskIds, roll }
      metadata += JSON.stringify(layer).length
      if (metadata > 16 * MiB) throw Error('Combined mesh metadata exceeds 16 MiB.')
      const count = layer.bindings.reduce((n, axis) => n * (axis?.keys?.length ?? 0), 1)
      const stride = layer.uvs.length + 1
      if (!forms.length || count !== forms.length) throw Error(`Keyform count does not match bindings on ${layer.id}.`)
      floats += count * stride
      if (floats > 24 * MiB) throw Error('Decoded avatar forms exceed 96 MiB.')
      const values = new DataView(new ArrayBuffer(count * stride * 4))
      let offset = 0
      for (const form of forms) {
        const opacity = form?.opacity === undefined ? 1 : form.opacity
        if (!Array.isArray(form?.xy) || form.xy.length !== stride - 1 || !Number.isFinite(opacity) ||
            opacity < 0 || opacity > 1) throw Error(`Invalid keyform on ${layer.id}.`)
        values.setFloat32(offset, opacity, true)
        offset += 4
        for (const v of form.xy) {
          if (!Number.isFinite(v) || !Number.isFinite(Math.fround(v))) throw Error(`Invalid coordinate on ${layer.id}.`)
          values.setFloat32(offset, v, true)
          offset += 4
        }
      }
      layers.push(layer)
      await writer.write(new Uint8Array(values.buffer))
    })
  } finally { await writer.close() }
  return { ...meta, layers, packed: base64(await result) }
}

export async function buildAvatar(files: File[]): Promise<Project> {
  const { name, snapshot, find } = packageFiles(files)
  const manifest = find(name + '.model3.json')
  const refs = manifest ? (await sidecar(manifest))?.FileReferences : undefined
  if (manifest && (!Array.isArray(refs?.Textures) || !refs.Textures.length || refs.Textures.length > 8)) {
    throw Error('The model manifest must list one to eight atlas PNG files.')
  }
  const settings = find(refs?.Physics ?? name + '.physics3.json')
  if (!settings) throw Error(`Include ${name}.physics3.json with the mesh snapshot.`)
  const physics = await sidecar(settings)
  if (!physics?.PhysicsSettings) throw Error('Missing PhysicsSettings in the physics3 file.')
  new AvatarPhysics(physics)
  const data = await pack(snapshot)
  const count = 1 + Math.max(...data.layers.map(layer => layer.texture))
  const paths: string[] = refs?.Textures ?? Array.from({ length: count }, (_, i) =>
    `${name}.2048/texture_${String(i).padStart(2, '0')}.png`)
  const textures = paths.map(path => {
    const file = find(path)
    if (!file || !file.name.toLowerCase().endsWith('.png')) throw Error(`Include the atlas PNG ${path}.`)
    return file
  })
  const avatar: AvatarData = { ...data, physics, atlas: await readAtlases(textures) }
  return avatarProject(name,avatar)
}

export function avatarProject(name:string,avatar:AvatarData):Project {
  try { validateRig(avatar) }
  catch { throw Error('Invalid mesh topology, masks, parameter bindings or avatar dimensions.') }

  const id = crypto.randomUUID()
  const item = (name: string, position: Vec = [0, 0, 0]): Item =>
    ({ name, position, rotation: [0, 0, 0], scale: [1, 1, 1], keys: {} })
  const items: Record<string, Item> = {
    [id]: { ...item(name), parameters: Object.fromEntries(avatar.parameters.map(p => [p.id, p.default])) },
    [id + '.1']: item('Head', [avatar.generation?(avatar.pivot[0]-avatar.width/2)/avatar.ppu:0, (avatar.height - avatar.pivot[1]) / avatar.ppu, 0]),
  }
  avatar.layers.forEach((layer, i) => { items[id + '.' + (i + 2)] = item(layer.id) })
  const h = avatar.height / avatar.ppu
  return {
    format: 'swgstudio-1', name, assets: [{ id, kind: 'Avatar', avatar }], items, materials: {},
    fps: 30, duration: 180,
    environment: { preset: 'Studio Softbox', intensity: 1, rotation: 0, exposure: 1 },
    view: { target: [0, h / 2, 0], eye: [0, h / 2, h * .53 / Math.tan(14 * Math.PI / 180)], fov: 28 },
  }
}
