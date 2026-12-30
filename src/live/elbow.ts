import { Quaternion, type Bone, type Object3D } from 'three'

interface Sleeve {
  forearm: Bone
  rest: Quaternion
  inverseRest: Quaternion
  helpers: { bone: Bone, fraction: number }[]
}

/** Optional sleeve joints on the Canopy rig. Call after posing both forearms.
 * All corrections are local rotations, so a take can store them like any bone. */
export class ElbowDynamics {
  private readonly sleeves = new Map<Bone, Sleeve>()
  private readonly swing = new Quaternion()
  private readonly twist = new Quaternion()
  private readonly partial = new Quaternion()

  constructor(root: Object3D) {
    root.traverse(node => {
      const bone = node as Bone
      if (!bone.isBone || !bone.parent) return
      const side = /^CanopyElbow_([LR])_\d{2}$/.exec(bone.name)?.[1]
      if (!side) return
      const fraction = bone.userData.canopyElbowFraction
      const q = bone.userData.canopyElbowRest
      if (!Number.isFinite(fraction) || fraction <= 0 || fraction >= 1 ||
          !Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) return
      const name = side === 'L' ? 'LeftForeArm' : 'RightForeArm'
      const forearm = bone.parent.children.find(child =>
        (child as Bone).isBone && child.name.replace(/^mixamorig:?/, '') === name) as Bone | undefined
      if (!forearm) return
      let sleeve = this.sleeves.get(forearm)
      if (!sleeve) {
        // Use the authored bind frame even when tracking starts mid-animation.
        const rest = new Quaternion().fromArray(q)
        if (Math.abs(rest.lengthSq() - 1) > 1e-4) return
        rest.normalize()
        sleeve = { forearm, rest, inverseRest: rest.clone().invert(), helpers: [] }
        this.sleeves.set(forearm, sleeve)
      }
      sleeve.helpers.push({ bone, fraction })
    })
  }

  update() {
    for (const { forearm, rest, inverseRest, helpers } of this.sleeves.values()) {
      // The upper arm runs along local +Y. Resolve pronation around that axis
      // separately so twisting the palm does not steer the elbow bend.
      const bend = this.swing.multiplyQuaternions(forearm.quaternion, inverseRest).normalize()
      if (bend.w < 0) bend.set(-bend.x, -bend.y, -bend.z, -bend.w)
      const roll = this.twist.set(0, bend.y, 0, bend.w)
      if (roll.lengthSq() < 1e-12) roll.identity()
      else roll.normalize()
      bend.multiply(this.partial.copy(roll).invert())
      for (const { bone, fraction } of helpers) {
        const turn = this.partial.identity().slerp(roll, fraction)
        bone.quaternion.identity().slerp(bend, fraction).multiply(turn).multiply(rest).normalize()
      }
    }
  }
}
