// Looks for the faults that make a model fail in a game engine, in a printer or when it is posed.
import * as T from 'three'
import { MeshoptSimplifier } from 'meshoptimizer/simplifier'
import type { Session } from './session'

export const targets = {
  mobile: { name: 'Mobile game', triangles: 15000, prop: 3000, materials: 2, texture: 1024, bones: 75 },
  web: { name: 'Web page', triangles: 30000, prop: 10000, materials: 2, texture: 2048, bones: 100 },
  vr: { name: 'VR headset', triangles: 40000, prop: 10000, materials: 3, texture: 2048, bones: 100 },
  console: { name: 'Console game', triangles: 80000, prop: 30000, materials: 4, texture: 4096, bones: 200 },
  pc: { name: 'PC game', triangles: 150000, prop: 50000, materials: 6, texture: 4096, bones: 256 },
  print: { name: '3D print', triangles: 1000000, prop: 1000000, materials: 1000, texture: 16384, bones: 100000 },
} as const
export type Target = keyof typeof targets
export type Issue = { level: 'problem' | 'note', text: string, part?: string }
export type Check = { name: string, target: Target, triangles: number, vertices: number, materials: number, bones: number, texture: number, size: [number, number, number], issues: Issue[], simplify: boolean }
/** Above this many triangles in one mesh, the edge check would hold up the page. */
const deep = 600_000

const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

function surface(geometry: T.BufferGeometry) {
  const { position } = geometry.attributes, count = position.count, points = new Float32Array(count * 3)
  // Adding zero turns -0 into 0, so both count as the same place.
  for (let i = 0; i < count; i++) { points[i * 3] = position.getX(i) + 0; points[i * 3 + 1] = position.getY(i) + 0; points[i * 3 + 2] = position.getZ(i) + 0 }
  const index = geometry.index ? Uint32Array.from(geometry.index.array) : Uint32Array.from({ length: count }, (_, i) => i), same = MeshoptSimplifier.generatePositionRemap(points, 3)
  for (let i = 0; i < index.length; i++) index[i] = same[index[i]]
  return { points, index, count }
}

/** Follows every edge once each way. In a closed surface each one has exactly one partner. */
export function topology(points: Float32Array, index: Uint32Array) {
  const count = points.length / 3, edges = new Map<number, number>(), group = Uint32Array.from({ length: count }, (_, i) => i)
  const root = (i: number) => { while (group[i] !== i) i = group[i] = group[group[i]]; return i }
  let flat = 0, volume = 0
  for (let t = 0; t + 2 < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]]
    if (a === b || b === c || c === a) { flat++; continue }
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [a, b, c].flatMap(i => [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]])
    volume += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6
    // One direction counts up and the other counts down, sixteen apart, so both can be read back.
    for (const [p, q] of [[a, b], [b, c], [c, a]]) { const key = Math.min(p, q) * count + Math.max(p, q); edges.set(key, (edges.get(key) ?? 0) + (p < q ? 1 : 65536)) }
    group[root(a)] = root(b)
    group[root(b)] = root(c)
  }
  let open = 0, crowded = 0, turned = 0
  for (const uses of edges.values()) {
    const forth = uses % 65536, back = Math.floor(uses / 65536)
    if (forth + back === 1) open++
    else if (forth + back > 2) crowded++
    else if (forth !== back) turned++
  }
  const used = new Set<number>()
  for (const i of index) used.add(root(i))
  return { open, crowded, turned, flat, pieces: used.size, volume }
}

export async function checkModel(s: Session, id: string, target: Target = 'web'): Promise<Check> {
  await MeshoptSimplifier.ready
  const model = s.stage.models.get(id), asset = s.doc.assets.find(a => a.id === id), budget = targets[target]
  if (!model || !asset || asset.kind === 'Light') throw new Error('Choose a model to check.')
  const issues: Issue[] = [], materials = new Set<T.Material>(), textures = new Map<string, number>(), { items } = s.doc, box = new T.Box3()
  let triangles = 0, vertices = 0, skinned = false
  const add = (level: Issue['level'], text: string, part?: string) => { issues.push({ level, text, part }) }
  model.root.updateMatrixWorld(true)
  for (const [mesh, material] of model.original) {
    const entry = items[model.pick.get(mesh)!]
    if (!entry || entry.deleted) continue
    const geometry = model.wires.get(mesh)?.solid ?? model.hulls.get(mesh)?.solid ?? mesh.geometry, part = entry.name, { points, index, count } = surface(geometry), { skinWeight, uv, normal } = geometry.attributes
    if (entry.hidden) add('note', 'It is hidden and will be left out of exports.', part)
    triangles += Math.floor(index.length / 3)
    vertices += count
    box.expandByObject(mesh)
    const textured = [material].flat().some(m => {
      materials.add(m)
      let any = false
      for (const value of Object.values(m)) if (value?.isTexture && value.image) { any = true; textures.set(value.uuid, Math.max(value.image.width ?? 0, value.image.height ?? 0)) }
      return any
    })
    if (textured && !uv) add('problem', 'It has a texture but no UV coordinates, so the texture can’t show.', part)
    if (!normal) add('note', 'It has no normals. Other apps may shade it flat.', part)
    if (mesh.matrixWorld.determinant() < 0) add('problem', 'It is mirrored by a negative scale. Some apps turn it inside out.', part)
    if (mesh instanceof T.SkinnedMesh) {
      skinned = true
      let loose = 0
      for (let i = 0; i < count && skinWeight; i++) if (skinWeight.getX(i) + skinWeight.getY(i) + skinWeight.getZ(i) + skinWeight.getW(i) < .01) loose++
      if (loose) add('problem', `${plural(loose, 'vertex follows', 'vertices follow')} no bone and will stay behind when it moves.`, part)
    }
    if (index.length / 3 > deep) { add('note', 'It is too dense for the edge check. Simplify it first.', part); continue }
    const { open, crowded, turned, flat, pieces, volume } = topology(points, index), print = target === 'print'
    if (flat) add('note', `${plural(flat, 'triangle has', 'triangles have')} no area.`, part)
    if (crowded) add(print ? 'problem' : 'note', `${plural(crowded, 'edge is', 'edges are')} shared by more than two triangles.`, part)
    if (turned) add('problem', `${plural(turned, 'edge joins', 'edges join')} triangles that face opposite ways. Parts of it may look missing.`, part)
    if (open) { if (print) add('problem', `It has ${plural(open, 'open edge')}, so it is not a closed solid.`, part) }
    else if (!turned && volume < 0) add('problem', 'It is inside out.', part)
    if (pieces > 50) add('note', `It is made of ${pieces.toLocaleString('en-US')} loose pieces.`, part)
  }
  if (!triangles) throw new Error('This model has no surfaces to check.')
  const size = box.getSize(new T.Vector3()).toArray().map(n => Math.round(n * 1000) / 1000) as Check['size'], bones = model.entries.filter(e => e.type === 'bone').length
  const texture = Math.max(0, ...textures.values()), most = skinned ? budget.triangles : budget.prop, longest = Math.max(...size)
  if (triangles > most) add('problem', `${plural(triangles, 'triangle')} is over the usual ${most.toLocaleString('en-US')} for a ${skinned ? 'character' : 'prop'} here.`)
  if (materials.size > budget.materials) add('note', `${plural(materials.size, 'material')}. Each one is drawn separately, and about ${budget.materials} is usual here.`)
  if (texture > budget.texture) add('note', `Its largest texture is ${texture} pixels. ${budget.texture} is usual here.`)
  if (bones > budget.bones) add('note', `${plural(bones, 'bone')} is more than the usual ${budget.bones}.`)
  if (longest > 100) add('note', `It is ${Math.round(longest)} m across. Check that its scale is right.`)
  if (longest < .01) add('note', 'It is smaller than a centimeter. Check that its scale is right.')
  issues.sort((a, b) => Number(b.level === 'problem') - Number(a.level === 'problem'))
  return { name: items[id].name, target, triangles, vertices, materials: materials.size, bones, texture, size, issues, simplify: asset.kind === 'GLB' }
}
export const budgetOf = ({ target, bones }: Check) => ({ ...targets[target], triangles: bones ? targets[target].triangles : targets[target].prop })
