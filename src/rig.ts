import { Bone, Euler, MathUtils, Matrix4, Quaternion, SkinnedMesh, Vector3, type Object3D } from 'three'
import { transform, zero, type Entry, type Item, type Model, type Project, type Transform, type Vec } from './project'

type Binding = { inverse: Matrix4; original: Matrix4; id: string }

// Several material partitions of the same skin can share the same inverse matrices.
export function collectBindings(root: Model['root'], entries: Entry[]): Binding[] {
  const bones = new Map(entries.filter(e => e.type === 'bone').map(e => [e.object, e.id]))
  const bindings = new Map<Matrix4, Binding>()
  if (bones.size) root.traverse(node => {
    if (!(node instanceof SkinnedMesh)) return
    node.skeleton.bones.forEach((bone, index) => {
      const id = bones.get(bone)
      const inverse = node.skeleton.boneInverses[index]
      if (id && inverse && !bindings.has(inverse)) bindings.set(inverse, { inverse, original:inverse.clone(), id })
    })
  })
  return [...bindings.values()]
}

export function applyBindings(model: Model, doc: Project) {
  for (const { inverse, original, id } of model.bindings) {
    const [x,y,z] = doc.items[id].jointOffset ?? zero
    inverse.makeTranslation(-x,-y,-z).multiply(original)
  }
}

// A file saved in the middle of a take holds that pose in its bones. The skin's bind pose is the modeled rest,
// which motions and resets start from. Bones that left it are put back, and the pose they were saved in is returned.
export function restoreBindPose(root: Object3D) {
  root.updateMatrixWorld(true)
  const bind = new Map<Object3D, Matrix4>(), unsure = new Set<Object3D>()
  const same = (a: Matrix4, b: Matrix4) => a.elements.every((v,i) => Math.abs(v - b.elements[i]) <= 1e-4 * Math.max(1, Math.abs(v)))
  root.traverse(node => {
    if (node instanceof SkinnedMesh) node.skeleton.bones.forEach((bone, i) => {
      const inverse = node.skeleton.boneInverses[i]
      if (!inverse) return
      const matrix = node.bindMatrix.clone().invert().multiply(inverse.clone().invert())
      const known = bind.get(bone)
      // Skins bound in different poses do not say which one is the rest.
      if (known && !same(known, matrix)) unsure.add(bone)
      else bind.set(bone, matrix)
    })
  })
  const shape = (o: Object3D): Matrix4 => bind.get(o) ?? (o === root || !o.parent ? new Matrix4() : shape(o.parent).clone().multiply(o.matrix))
  const posed = new Map<Object3D, Transform>()
  for (const [bone, matrix] of bind) {
    if (!bone.parent || bone === root || unsure.has(bone)) continue
    const p = new Vector3(), q = new Quaternion(), s = new Vector3()
    shape(bone.parent).clone().invert().multiply(matrix).decompose(p, q, s)
    if (![...p.toArray(), ...q.toArray(), ...s.toArray()].every(Number.isFinite)) continue
    const near = q.angleTo(bone.quaternion) < 1e-3 && s.distanceTo(bone.scale) < 1e-3 * s.length() &&
      p.distanceTo(bone.position) <= 1e-3 * Math.max(p.length(), bone.position.length())
    if (near) continue
    posed.set(bone, transform(bone))
    bone.position.copy(p)
    bone.quaternion.copy(q)
    bone.scale.copy(s)
  }
  if (posed.size) root.updateMatrixWorld(true)
  return posed
}

function parentSpace(entry: Entry, localOffset: Vector3) {
  const r = entry.initial.rotation.map(MathUtils.degToRad) as Vec
  return localOffset.multiply(new Vector3(...entry.initial.scale))
    .applyEuler(new Euler(...r,entry.object.rotation.order))
}

export function rest(entry: Entry, doc: Project) {
  const parent = entry.parent && doc.items[entry.parent]
  const position = parentSpace(entry,new Vector3(...(doc.items[entry.id].jointOffset ?? zero)))
    .add(new Vector3(...entry.initial.position))
  if (parent && parent.jointOffset && entry.object.parent instanceof Bone) position.sub(new Vector3(...parent.jointOffset))
  return {position:position.toArray(),rotation:entry.initial.rotation,scale:entry.initial.scale}
}

function translated(item: Item, delta: Vector3):Item {
  const shift = (v:Vec) => new Vector3(...v).add(delta).toArray()
  const next = {...item,position:shift(item.position)}
  if (item.keys.position) {
    const position = Object.fromEntries(Object.entries(item.keys.position).map(([f,v])=>[f,shift(v)]))
    next.keys = {...item.keys,position}
  }
  return next
}

// Moving the joint by a translation T in bone space appends T to its rest matrix.
// Prepending T^-1 to the inverse bind and the child transforms cancels this at rest.
// Rotations now pivot around the adjusted joint. Each change is one undoable command.
export function correctJoint(doc:Project, model:Model, bone:Entry, offset:Vec):Project {
  if (bone.type !== 'bone' || !model.bindings.some(b=>b.id===bone.id)) throw new Error('Choose a bound bone.')
  const item = doc.items[bone.id]
  const delta = new Vector3(...offset).sub(new Vector3(...(item.jointOffset ?? zero)))
  const items = { ...doc.items }
  items[bone.id] = { ...translated(item,parentSpace(bone,delta.clone())), jointOffset:offset }
  const inverse = delta.negate()
  for (const child of model.entries) {
    if (child.object.parent === bone.object) items[child.id] = translated(items[child.id],inverse)
  }
  return {...doc,items}
}
