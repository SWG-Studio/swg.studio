// Writes the scene in the file that another app reads best.
import * as T from 'three'
import { zipSync } from 'three/addons/libs/fflate.module.js'
import type { Session } from './session'

export const formats = { glb: 'GLB', obj: 'OBJ', stl: 'STL', ply: 'PLY', usdz: 'USDZ' } as const
export type Format = keyof typeof formats
export const apps: { name: string, format: Format, about: string }[] = [
  { name: 'Blender', format: 'glb', about: 'Materials, bones and animation. File → Import → glTF 2.0.' },
  { name: 'Unity', format: 'glb', about: 'Materials, bones and animation. Add Unity’s glTFast package first.' },
  { name: 'Unreal Engine', format: 'glb', about: 'Materials, bones and animation. Drag it into the Content Browser.' },
  { name: 'Maya', format: 'obj', about: 'The current pose with its materials, in a ZIP. File → Import.' },
  { name: 'ZBrush', format: 'obj', about: 'The current pose for sculpting, in a ZIP. Import it as a tool.' },
  { name: '3D printer', format: 'stl', about: 'The current pose as a solid in millimeters, standing on the bed.' },
  { name: 'iPhone and iPad AR', format: 'usdz', about: 'The current pose. Opens in AR Quick Look.' },
  { name: 'Scan and research tools', format: 'ply', about: 'The current pose as a plain mesh.' },
]

/** Copies of the visible meshes, frozen in their pose with no bones or facial shapes left. */
function freeze(world: T.Object3D) {
  const list: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial | T.MeshStandardMaterial[]>[] = [], point = new T.Vector3()
  world.updateMatrixWorld(true)
  world.traverseVisible(object => {
    if (!(object instanceof T.Mesh)) return
    const { geometry } = object, { position, normal, uv, uv1 } = geometry.attributes, moves = object instanceof T.SkinnedMesh || object.morphTargetInfluences?.some((v: number) => v)
    const still = new T.BufferGeometry(), points = new Float32Array(position.count * 3)
    for (let i = 0; i < position.count; i++) { object.getVertexPosition(i, point).applyMatrix4(object.matrixWorld); point.toArray(points, i * 3) }
    still.setAttribute('position', new T.BufferAttribute(points, 3))
    if (uv) still.setAttribute('uv', uv.clone())
    if (uv1) still.setAttribute('uv1', uv1.clone())
    const index = Array.from<number>(geometry.index?.array ?? points.subarray(0, position.count).keys())
    // A mirrored mesh would come out inside out.
    if (object.matrixWorld.determinant() < 0) for (let i = 0; i + 2 < index.length; i += 3) [index[i], index[i + 1]] = [index[i + 1], index[i]]
    still.setIndex(index)
    for (const g of geometry.groups) still.addGroup(g.start, g.count, g.materialIndex)
    if (normal && !moves) { still.setAttribute('normal', normal.clone()); (still.attributes.normal as T.BufferAttribute).applyNormalMatrix(new T.Matrix3().getNormalMatrix(object.matrixWorld)) } else still.computeVertexNormals()
    const mesh = new T.Mesh(still, object.material as T.MeshStandardMaterial)
    mesh.name = object.name
    list.push(mesh)
  })
  if (!list.length) throw new Error('There is no visible model to export.')
  return list
}

/** One texture as a PNG, or one of its channels in gray. */
async function png(texture: T.Texture, channel?: number) {
  const image = texture.image as ImageBitmap, canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(image, 0, 0)
  if (channel !== undefined) {
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height), { data } = pixels
    for (let i = 0; i < data.length; i += 4) { const v = data[i + channel]; data[i] = data[i + 1] = data[i + 2] = v; data[i + 3] = 255 }
    ctx.putImageData(pixels, 0, 0)
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  return blob && new Uint8Array(await blob.arrayBuffer())
}

/** OBJ with its material file and textures. */
async function obj(list: ReturnType<typeof freeze>, name: string) {
  const text = [`mtllib ${name}.mtl`], looks: string[] = [], files: Record<string, Uint8Array> = {}, known = new Map<T.Material, string>(), n = (v: number) => String(Math.round(v * 1e6) / 1e6)
  let first = 1, firstUv = 1
  for (const mesh of list) {
    const { position, normal, uv: layout, uv1 } = mesh.geometry.attributes, index = mesh.geometry.index!, all = [mesh.material].flat()
    // OBJ has one layout and no repeat, so both go into the coordinates.
    const lead = all.map(m => m.map ?? m.normalMap ?? m.roughnessMap).find(t => !!t), uv = lead?.channel === 1 && uv1 ? uv1 : layout, at = new T.Vector2()
    lead?.updateMatrix()
    text.push(`o ${mesh.name.replace(/\s+/g, '_') || 'Mesh'}`)
    for (let i = 0; i < position.count; i++) text.push(`v ${n(position.getX(i))} ${n(position.getY(i))} ${n(position.getZ(i))}`)
    // GLB pictures start at the top, OBJ pictures at the bottom.
    if (uv) for (let i = 0; i < uv.count; i++) { at.fromBufferAttribute(uv as T.BufferAttribute, i); if (lead) at.applyMatrix3(lead.matrix); text.push(`vt ${n(at.x)} ${n(1 - at.y)}`) }
    for (let i = 0; i < normal.count; i++) text.push(`vn ${n(normal.getX(i))} ${n(normal.getY(i))} ${n(normal.getZ(i))}`)
    const corner = (i: number) => { const k = index.getX(i); return `${first + k}/${uv ? firstUv + k : ''}/${first + k}` }
    for (const { start, count, materialIndex = 0 } of mesh.geometry.groups.length ? mesh.geometry.groups : [{ start: 0, count: index.count }]) {
      // A box has six groups even when one material covers it.
      const material = all[materialIndex] ?? all[0]
      if (!known.has(material)) {
        const base = (material.name || 'Material').replace(/[^\w-]+/g, '_')
        let id = base
        for (let k = 2; [...known.values()].includes(id); k++) id = `${base}_${k}`
        known.set(material, id)
        const { r, g, b } = (material.color ?? new T.Color(1, 1, 1)).clone().convertLinearToSRGB()
        looks.push(`newmtl ${id}`, `Kd ${n(r)} ${n(g)} ${n(b)}`, `Pr ${n(material.roughness ?? 1)}`, `Pm ${n(material.metalness ?? 0)}`, `d ${n(material.opacity)}`)
        const keep = async (key: string, end: string, texture?: T.Texture | null, channel?: number) => {
          const picture = texture?.image ? await png(texture, channel) : undefined
          if (picture) { files[`${id}${end}.png`] = picture; looks.push(`${key} ${id}${end}.png`) }
        }
        await keep('map_Kd', '', material.map)
        await keep('norm', '_normal', material.normalMap)
        await keep('map_Pr', '_roughness', material.roughnessMap, 1)
        await keep('map_Pm', '_metallic', material.metalnessMap, 2)
        await keep('map_Ke', '_glow', material.emissiveMap)
        looks.push('')
      }
      text.push(`usemtl ${known.get(material)}`)
      for (let i = start; i + 2 < Math.min(start + count, index.count); i += 3) text.push(`f ${corner(i)} ${corner(i + 1)} ${corner(i + 2)}`)
    }
    first += position.count
    if (uv) firstUv += uv.count
  }
  const encode = new TextEncoder()
  files[`${name}.obj`] = encode.encode(text.join('\n') + '\n')
  files[`${name}.mtl`] = encode.encode(looks.join('\n'))
  return new Blob([zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}

/** `height` is the printed height in millimeters, for STL. */
export async function exportScene(s: Session, format: Format, height?: number): Promise<{ name: string, file: Blob }> {
  const { stage, filename } = s, name = `${filename}.${format === 'obj' ? 'zip' : format}`
  if (format === 'glb') return { name, file: await stage.exportGLB() }
  if (s.doc.assets.some(a => a.kind === 'Avatar')) throw new Error('A layered drawing has no 3D surface to export. Save the project instead.')
  return stage.whole(async () => {
    const list = freeze(stage.world), group = new T.Group()
    group.add(...list)
    try {
      if (format === 'obj') return { name, file: await obj(list, filename.replace(/\s+/g, '_')) }
      if (format === 'stl') {
        // Printers measure in millimeters with Z up.
        const box = new T.Box3().setFromObject(group), scale = height ? height / (box.max.y - box.min.y) : 1000, center = box.getCenter(new T.Vector3())
        const turn = new T.Matrix4().makeRotationX(Math.PI / 2).multiply(new T.Matrix4().makeScale(scale, scale, scale)).multiply(new T.Matrix4().makeTranslation(-center.x, -box.min.y, -center.z))
        for (const mesh of list) mesh.geometry.applyMatrix4(turn)
        const { STLExporter } = await import('three/addons/exporters/STLExporter.js')
        return { name, file: new Blob([new STLExporter().parse(group, { binary: true }) as DataView<ArrayBuffer>], { type: 'model/stl' }) }
      }
      if (format === 'ply') {
        const { PLYExporter } = await import('three/addons/exporters/PLYExporter.js')
        const data = new PLYExporter().parse(group, () => {}, { binary: true })
        return { name, file: new Blob([data as unknown as ArrayBuffer], { type: 'application/octet-stream' }) }
      }
      const { USDZExporter } = await import('three/addons/exporters/USDZExporter.js')
      return { name, file: new Blob([await new USDZExporter().parseAsync(group) as Uint8Array<ArrayBuffer>], { type: 'model/vnd.usdz+zip' }) }
    } finally { for (const mesh of list) mesh.geometry.dispose() }
  })
}
