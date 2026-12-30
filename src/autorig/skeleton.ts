import type { Skeleton } from './tokens'
import { Near, type Points } from './surface'

const distance = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const childrenOf = (parents: number[]) => parents.map((_, i) => parents.flatMap((p, c) => p === i ? [c] : []))

/** Drops bones by index. Their children move to the nearest bone that stays. */
function without({ joints, parents }: Skeleton, dropped: Set<number>): Skeleton {
  const kept = joints.flatMap((_, i) => dropped.has(i) ? [] : [i]), index = new Map(kept.map((from, to) => [from, to]))
  const up = (i: number): number => i < 0 || index.has(i) ? i : up(parents[i])
  return { joints: kept.map(i => joints[i]), parents: kept.map(i => index.get(up(parents[i])) ?? -1) }
}

/** Removes end bones that repeat their parent or a neighbor. */
export function tidy(skeleton: Skeleton): Skeleton {
  const { joints, parents } = skeleton, children = childrenOf(parents), dropped = new Set<number>()
  joints.forEach((joint, i) => {
    if (children[i].length || parents[i] < 0) return
    if (distance(joint, joints[parents[i]]) < .008 || children[parents[i]].some(j => j < i && !dropped.has(j) && distance(joint, joints[j]) < .03 && !children[j].length)) dropped.add(i)
  })
  return dropped.size ? tidy(without(skeleton, dropped)) : skeleton
}

function toBone(x: number, y: number, z: number, a: number[], b: number[]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], length = dx * dx + dy * dy + dz * dz
  const t = length ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / length)) : 0
  return Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y, a[2] + dz * t - z)
}

/** How badly bones miss the surface they should move. Lower is better, and a forgotten limb scores high. */
export function misfit({ joints, parents }: Skeleton, points: Points, side = 0) {
  if (joints.length < 2) return 9
  const found: number[] = []
  for (let p = 0; p < points.length; p += 6 * 4) {
    const [x, y, z] = points.subarray(p, p + 3)
    if (side && x * side < 0) continue
    let best = 9
    for (let i = 0; i < joints.length; i++) if (parents[i] >= 0) best = Math.min(best, toBone(x, y, z, joints[parents[i]], joints[i]))
    found.push(best)
  }
  if (!found.length) return 0
  found.sort((a, b) => a - b)
  return found.reduce((sum, d) => sum + d, 0) / found.length + found[Math.floor(found.length * .97)] / 2
}

/** Adds the limbs that another skeleton found and this one missed, such as a tail. */
export function graft(base: Skeleton, other: Skeleton, points: Points): Skeleton {
  const bone = (k: Skeleton, x: number, y: number, z: number) => k.joints.reduce((best, joint, i) => k.parents[i] < 0 ? best : Math.min(best, toBone(x, y, z, k.joints[k.parents[i]], joint)), 9)
  // New ground starts where a joint is far from every bone this skeleton has.
  const fresh = other.joints.map(([x, y, z]) => bone(base, x, y, z) > .08), children = childrenOf(other.parents)
  const limb = (i: number): number[] => [i, ...children[i].filter(c => fresh[c]).flatMap(limb)]
  let result = base, score = misfit(base, points)
  other.joints.forEach((_, top) => {
    const parent = other.parents[top]
    if (!fresh[top] || parent < 0 || fresh[parent]) return
    const added = limb(top), index = new Map(added.map((from, to) => [from, result.joints.length + to]))
    const from = other.joints[parent], hold = result.joints.reduce((best, joint, i) => distance(joint, from) < distance(result.joints[best], from) ? i : best, 0)
    const next = { joints: [...result.joints, ...added.map(i => other.joints[i])], parents: [...result.parents, ...added.map(i => index.get(other.parents[i]) ?? hold)] }
    const better = misfit(next, points)
    // Bones that reach nothing new are not worth having.
    if (score - better > .02) { result = next; score = better }
  })
  return result
}

/** True when the left half of a surface mirrors the right half closely. */
export function symmetric(points: Points) {
  const near = new Near(points, 6, .06)
  let sum = 0, count = 0
  for (let p = 0; p < points.length; p += 6 * 16) {
    sum += Math.min(.2, near.find(-points[p], points[p + 1], points[p + 2], 1)[0]?.d ?? .2)
    count++
  }
  return sum / count < .028
}

const middle = .03
/** Makes the two sides of a symmetric model match. The side that fits better replaces the other. */
export function balance(skeleton: Skeleton, points: Points): Skeleton {
  const { joints, parents } = skeleton
  const side: number[] = []
  // A limb belongs to one side from the bone where it leaves the middle.
  joints.forEach(([x], i) => { side.push((parents[i] >= 0 && side[parents[i]]) || (Math.abs(x) < middle ? 0 : Math.sign(x))) })
  const limbs = (s: number) => joints.flatMap((_, i) => side[i] === s ? [i] : [])
  const left = limbs(1), right = limbs(-1)
  if (!left.length && !right.length) return skeleton
  const half = (keep: number) => without(skeleton, new Set(limbs(-keep)))
  const keep = misfit(half(1), points, 1) <= misfit(half(-1), points, -1) ? 1 : -1
  const from = keep === 1 ? left : right, other = keep === 1 ? right : left
  const base = without(skeleton, new Set([...left, ...right])), index = new Map(joints.flatMap((_, i) => side[i] ? [] : [i]).map((i, to) => [i, to]))
  const next: Skeleton = { joints: base.joints.map(([, y, z]) => [0, y, z]), parents: [...base.parents] }
  for (const mirror of [1, -1]) {
    const placed = new Map<number, number>()
    for (const i of from) {
      placed.set(i, next.joints.length)
      // Average with the matching joint when both sides agree.
      const [x, y, z] = joints[i], twin = other.map(o => joints[o]).find(o => distance([-o[0], o[1], o[2]], [x, y, z]) < .025)
      const joint = twin ? [(x - twin[0]) / 2, (y + twin[1]) / 2, (z + twin[2]) / 2] : [x, y, z]
      next.joints.push([joint[0] * mirror, joint[1], joint[2]])
      next.parents.push(placed.get(parents[i]) ?? index.get(parents[i]) ?? -1)
    }
  }
  return next
}

/** Names bones by their place in the body, so motions, tracking and other programs recognize them. */
export function nameBones({ joints, parents }: Skeleton): string[] {
  const children = childrenOf(parents), names: string[] = joints.map(() => '')
  const lateral = (i: number) => Math.abs(joints[i][0]) >= middle
  const down = (i: number): number[] => [i, ...children[i].flatMap(down)]
  const path = (i: number): number[] => i < 0 ? [] : [...path(parents[i]), i]
  const used = new Set<string>()
  const name = (i: number, wanted: string) => {
    if (names[i]) return
    let text = wanted
    for (let n = 2; used.has(text); n++) text = wanted + '_' + n
    used.add(text)
    names[i] = text
  }
  const floor = Math.min(...joints.map(j => j[1])), top = Math.max(...joints.map(j => j[1])), tall = top - floor || 1
  // Limbs start at the first bone that leaves the middle.
  const limbs = joints.flatMap((_, i) => lateral(i) && parents[i] >= 0 && !path(parents[i]).some(lateral) ? [i] : [])
  const low = (i: number) => Math.min(...down(i).map(j => joints[j][1]))
  const long = (i: number) => Math.max(...down(i).map(j => distance(joints[j], joints[i])))
  const legs = limbs.filter(i => low(i) < floor + tall * .12 && long(i) > tall * .2)
  const reach = (limb: number) => down(limb).reduce((a, b) => joints[b][1] < joints[a][1] ? b : a)
  const pair = (list: number[]) => list.length === 2 && joints[list[0]][0] * joints[list[1]][0] < 0
  const arms = limbs.filter(i => !legs.includes(i) && down(i).length > 2 && long(i) > tall * .18)
    .sort((a, b) => long(b) - long(a)).slice(0, 2)
  let forward = 1
  const root = parents.indexOf(-1), person = pair(legs) && pair(arms) && joints[arms[0]][1] > joints[legs[0]][1]

  if (person) {
    // Toes show which way the model faces, and so which side is its left.
    const chains = legs.map(leg => { const foot = reach(leg); return path(foot).filter(i => down(leg).includes(i)) })
    forward = chains.reduce((sum, chain) => sum + joints[chain.at(-1)!][2] - joints[chain[Math.max(0, chain.length - 2)]][2], 0) < -.01 ? -1 : 1
    const sideOf = (i: number) => joints[i][0] * forward > 0 ? 'Left' : 'Right'
    const hips = path(legs[0]).filter(i => path(legs[1]).includes(i)).at(-1) ?? root
    name(hips, 'Hips')
    for (const chain of chains) {
      const side = sideOf(chain[0])
      // The knee splits the leg. Bones before the ankle that sit at the hip are part of the thigh.
      const labels = chain.length >= 4 ? ['UpperLeg', 'LowerLeg', 'Foot', 'Toes'] : ['UpperLeg', 'LowerLeg', 'Foot']
      const start = Math.max(0, chain.length - labels.length)
      chain.forEach((bone, k) => name(bone, side + (k < start ? 'Hip' + (k + 1) : labels[k - start])))
    }
    for (const arm of arms) {
      const side = sideOf(arm), line = [arm]
      while (children[line.at(-1)!].length === 1 && line.length < 5) line.push(children[line.at(-1)!][0])
      const hand = line.at(-1)!, spread = children[hand]
      if (!spread.length && line.length > 4) line.length = 4
      const labels = ['Hand', 'LowerArm', 'UpperArm', 'Shoulder']
      line.toReversed().forEach((bone, k) => name(bone, side + (labels[k] ?? 'Collar')))
      if (spread.length >= 3) {
        // The thumb starts closest to the wrist and stands apart from the row of fingers.
        const tip = (i: number): number => children[i].length ? tip(children[i][0]) : i
        const mean = [0, 1, 2].map(k => spread.reduce((sum, i) => sum + joints[tip(i)][k], 0) / spread.length)
        const apart = (i: number) => distance(joints[tip(i)], mean) - distance(joints[tip(i)], joints[hand])
        const thumb = spread.reduce((a, b) => apart(b) > apart(a) ? b : a)
        const row = spread.filter(i => i !== thumb).sort((a, b) => distance(joints[a], joints[thumb]) - distance(joints[b], joints[thumb]))
        for (const [finger, label] of [[thumb, 'Thumb'], ...row.map((bone, k) => [bone, ['Index', 'Middle', 'Ring', 'Little'][k] ?? 'Finger' + (k + 1)])] as [number, string][]) {
          for (let bone = finger, k = 1; bone !== undefined; bone = children[bone][0], k++) name(bone, side + label + k)
        }
      }
    }
    const chest = path(arms[0]).filter(i => path(arms[1]).includes(i)).at(-1)!
    const spine = path(chest).filter(i => path(hips).length < path(i).length)
    spine.forEach((bone, k) => name(bone, k === spine.length - 1 && spine.length > 1 ? 'Chest' : k ? 'Spine' + (k + 1) : 'Spine'))
    // The neck is the tallest branch in the middle above the arms.
    const height = (i: number) => Math.max(...down(i).map(j => joints[j][1]))
    let neck = children[chest].filter(i => !lateral(i) && !names[i]).sort((a, b) => height(b) - height(a))[0]
    if (neck !== undefined) {
      const line = [neck]
      while ((neck = children[neck].filter(i => !lateral(i)).sort((a, b) => height(b) - height(a))[0]) !== undefined && line.length < 3) line.push(neck)
      if (line.length === 1) name(line[0], 'Head')
      else line.forEach((bone, k) => name(bone, ['Neck', 'Head', 'HeadTop'][k]))
    }
  } else {
    name(root, 'Root')
    const depth = [...legs].sort((a, b) => joints[b][2] - joints[a][2])
    const far = depth.length > 2 ? (joints[depth[0]][2] + joints[depth.at(-1)!][2]) / 2 : -Infinity
    for (const leg of legs) {
      const label = (joints[leg][0] > 0 ? 'Left' : 'Right') + (depth.length > 2 ? joints[leg][2] > far ? 'Front' : 'Back' : '') + 'Leg'
      down(leg).forEach((bone, k) => name(bone, label + (k + 1)))
    }
    // The spine is the line in the middle that ends highest.
    const center = joints.flatMap((_, i) => lateral(i) || children[i].some(c => !lateral(c)) ? [] : [i])
    if (center.length) path(center.reduce((a, b) => joints[b][1] > joints[a][1] ? b : a)).forEach((bone, k) => name(bone, 'Spine' + (k + 1)))
  }
  // What is left gets a name for its line of bones. The longest one that hangs from the back is the tail.
  const side = (i: number) => lateral(i) ? joints[i][0] * forward > 0 ? 'Left' : 'Right' : ''
  const loose = [...joints.keys()].filter(i => !names[i] && names[parents[i]])
  const tail = loose.filter(i => !lateral(i) && /^(Hips|Root|Spine1?)$/.test(names[parents[i]]) && low(i) <= joints[i][1]).sort((a, b) => long(b) - long(a))[0]
  let extra = 0
  for (const i of [...(tail === undefined ? [] : [tail]), ...joints.keys()]) {
    if (names[i]) continue
    const ear = /^Head/.test(names[parents[i]] ?? '') && lateral(i) && joints[i][1] >= joints[parents[i]][1]
    const label = i === tail ? 'Tail' : ear ? side(i) + 'Ear' : side(i) + 'Part' + String.fromCharCode(65 + extra++ % 26)
    for (let bone: number | undefined = i, k = 1; bone !== undefined && !names[bone]; bone = children[bone].find(c => !names[c]), k++) name(bone, label + k)
  }
  return names
}
