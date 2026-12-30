import { apply, diff } from '../../agent/patch.mjs'
import type { Asset, Project } from '../project'
import type { Pictures } from '../material/surface'

/** The shared part of a project. Assets are keyed by id, so two people can add one at the same time. */
export type Tree = Pick<Project, 'name' | 'fps' | 'duration' | 'environment' | 'materials' | 'items'> & { images: Pictures, assets: Record<string, Asset>, order: string[] }

export function toTree({ name, fps, duration, environment, materials, items, images, assets }: Project): Tree {
  return { name, fps, duration, environment, materials, items, images: images ?? {}, assets: Object.fromEntries(assets.map(a => [a.id, a])), order: assets.map(a => a.id) }
}
/** Assets the order doesn't mention yet go last, in the same order for everyone. */
export function sorted(assets: Tree['assets'], order: string[]) {
  const known = new Set(order.filter(id => Object.hasOwn(assets, id)))
  return [...known, ...Object.keys(assets).filter(id => !known.has(id)).sort()]
}
export function fromTree({ assets, order, ...rest }: Tree, base: Project): Project {
  return { ...base, ...rest, assets: sorted(assets, order).map(id => assets[id]) }
}

/** Carry the difference between two versions of the scene over to other versions of it. */
export function carry(before: Project, after: Project) {
  const from = toTree(before), patch = before === after ? undefined : diff(from, toTree(after))
  return (doc: Project) => patch ? fromTree(apply(toTree(doc), patch), doc) : doc
}
