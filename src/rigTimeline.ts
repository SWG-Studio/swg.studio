import {IllustratedDynamics} from './illustrated/dynamics'
import type {Model,Item} from './project'
import type {Object3D} from 'three'

// Leave static scenes at the artist's edit pose. For keyed animations, keep
// an explicit joint rotation (including a reimported body take) authoritative.
export function rigTimeline(model:Model,items:Record<string,Item>) {
  if (!model.rigMaterials.size && !model.entries.some(e=>/^CanopyFringe_[LR]_/.test(e.object.name)))return
  const profiles=model.rigMaterials
  const keyed=new Set<Object3D>()
  let animated=false
  for (const {id,type,object,morphClip} of model.entries) {
    const keys=items[id].keys
    // A body can reach the cloth through a shape key or scale alone.
    if (morphClip?.end || Object.values(keys).some(track=>track && Object.keys(track).length>1)) animated=true
    const track=keys.rotation
    if(track && type==='bone' && Object.keys(track).length)keyed.add(object)
  }
  if(!animated)return
  if(model.avatar)return {model}
  const springs=new IllustratedDynamics(model.root,keyed)
  return {model,springs,profiles}
}
