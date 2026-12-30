import type { Mesh } from 'three'
import type { Item, Model, Vec } from '../project'
import type { Recipe } from './recipe'

/** Drops render variants made from a mesh's previous geometry. */
export function forget(model: Model, mesh: Mesh) {
  const hull = model.hulls.get(mesh), wire = model.wires.get(mesh), wrap = model.wraps.get(mesh)
  if (hull ?? wire) mesh.geometry = (hull ?? wire)!.solid
  if (wrap) mesh.geometry = wrap.raw
  wrap?.wrapped.dispose()
  model.wraps.delete(mesh)
  hull?.hull.dispose()
  wire?.wire.dispose()
  model.hulls.delete(mesh)
  model.wires.delete(mesh)
}

/** Rebuilds a character in place and refits its rest pose. Does nothing when the recipe is current. */
export function updateCharacter(model: Model, recipe: Recipe) {
  const { character } = model
  if (!character || character.recipe === recipe) return
  character.changed = mesh => forget(model, mesh)
  character.surface = mesh => model.original.get(mesh)
  // A wrapped copy has its own points, and the character edits the ones it made.
  for (const mesh of [...model.wraps.keys()]) forget(model, mesh)
  character.apply(recipe)
  character.bones.forEach((bone, i) => {
    const entry = model.entries.find(e => e.object === bone)!
    entry.initial = { ...entry.initial, position: character.joints[i] }
  })
  for (const binding of model.bindings) binding.original.copy(binding.inverse)
}

/** Moves bones to a refitted rest pose while keeping their posed and keyed offsets. */
export function refit(model: Model, items: Record<string, Item>, before: Map<string, Vec>) {
  const next = { ...items }
  for (const { id, type, initial } of model.entries) {
    const old = type === 'bone' && before.get(id)
    if (!old) continue
    const delta = initial.position.map((v, i) => v - old[i])
    if (delta.every(v => Math.abs(v) < 1e-7)) continue
    const shift = (v: Vec) => v.map((n, i) => n + delta[i]) as Vec, item = items[id]
    next[id] = { ...item, position: shift(item.position) }
    if (item.keys.position) next[id].keys = { ...item.keys, position: Object.fromEntries(Object.entries(item.keys.position).map(([f, v]) => [f, shift(v)])) }
  }
  return next
}
