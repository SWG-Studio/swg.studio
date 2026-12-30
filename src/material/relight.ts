import * as T from 'three'
import { read, write } from '../autorig/glb'
import type { Entry, Model } from '../project'
import type { Session } from '../session'

// Some models are painted with their light and shade already in the picture, and are stored as unlit.
// They ignore every light, so they have no material to edit until they are turned into lit ones.

/** Outlines are drawn shells around the model. Light would spoil them. */
const outline = (name: string) => /\b(ink|out-?line)\b/i.test(name)

export function isUnlit(model: Model, entry: Entry) {
  let found = false
  entry.object.traverse(object => {
    if (object instanceof T.Mesh && model.original.has(object)) found ||= [model.original.get(object)!].flat().some(m => m instanceof T.MeshBasicMaterial && !outline(m.name))
  })
  return found
}

/** Turns the unlit materials of a GLB into matte ones that react to light. Pictures, bones and motion stay. */
export function relightGLB(data: ArrayBuffer) {
  const { json, body } = read(data), unlit = 'KHR_materials_unlit'
  type Stored = { name?: string, extensions?: Record<string, unknown>, pbrMetallicRoughness?: Record<string, unknown> }
  const materials = (json.materials ?? []) as Stored[]
  let changed = 0
  for (const material of materials) {
    if (!material.extensions?.[unlit] || outline(material.name ?? '')) continue
    delete material.extensions[unlit]
    material.pbrMetallicRoughness = { ...material.pbrMetallicRoughness, metallicFactor: 0, roughnessFactor: .7 }
    changed++
  }
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const list = json[key] as string[] | undefined
    if (list && !materials.some(m => m.extensions?.[unlit])) json[key] = list.filter(name => name !== unlit)
    if (!(json[key] as string[] | undefined)?.length) delete json[key]
  }
  return { file: write(json, [body]), changed }
}

export async function relight(s: Session, id: string) {
  const asset = s.doc.assets.find(a => a.id === id)
  if (asset?.kind !== 'GLB' || !asset.source) throw new Error('Only opened GLB models can be made to react to light.')
  const { file, changed } = relightGLB(await (await fetch(asset.source)).arrayBuffer())
  if (!changed) throw new Error('This model already reacts to light.')
  return { id: await s.rebuild(id, new Blob([file])), materials: changed }
}
