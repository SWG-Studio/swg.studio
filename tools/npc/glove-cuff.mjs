import { Vector3 } from 'three'

// Accept SKMG/0004 blocks from a matched pair of native glove and arm MGNs.
// Return SWG Tools coordinates (metres). Handedness is converted only here.
function vertices(mesh) {
  const names = mesh.one('XFNM').text().split('\0')
  const positions = mesh.one('POSN'), counts = mesh.one('TWHD'), data = mesh.one('TWDT')
  let offset = 0
  return Array.from({ length: counts.data.length / 4 }, (_, i) => {
    const p = 12 * i
    const point = new Vector3(-positions.float(p), positions.float(p + 4), positions.float(p + 8))
    const skin = []
    for (let j = counts.int(4 * i); j > 0; j--, offset += 8) {
      const bone = names[data.int(offset)]
      if (!bone) throw Error('Missing wrist transform')
      skin.push([bone, data.float(offset + 4)])
    }
    return { point, skin }
  })
}

// Follow actual arm edges. Using the next row avoids guessing the angle of
// the wrist from world Y or picking a vertex on the other side of the arm.
function neighbors(arms, seam) {
  const next = new Set()
  for (const surface of arms.all('PSDT')) {
    const positions = surface.one('PIDX'), prim = surface.one('PRIM')
    for (const tag of ['ITL ', 'OITL']) for (const list of prim.all(tag)) {
      const stride = tag === 'ITL ' ? 12 : 14
      for (let i = 0; i < list.int(); i++) {
        const start = 4 + stride * (i + 1) - 12
        const tri = [0, 4, 8].map(k => positions.int(4 + 4 * list.int(start + k)))
        if (tri.some(id => seam.has(id))) for (const id of tri) if (!seam.has(id)) next.add(id)
      }
    }
  }
  return next
}

function center(row) {
  return row.reduce((sum, v) => sum.add(v.point), new Vector3()).divideScalar(row.length)
}

function blend(a, b, t) {
  const weights = new Map()
  for (const [row, scale] of [[a, 1 - t], [b, t]]) {
    for (const [name, w] of row) weights.set(name, (weights.get(name) ?? 0) + scale * w)
  }
  const links = [...weights].filter(([, w]) => w > 0)
  const sum = links.reduce((s, [, w]) => s + w, 0)
  if (!sum || links.length > 4) throw Error('Unsupported cuff skin weights')
  return links.map(([name, w]) => [name, w / sum])
}

export function fitGloveCuff(glove, arms, side) {
  if (side !== -1 && side !== 1) throw Error('Expected -1 (right) or 1 (left)')
  const hand = vertices(glove).filter(v => v.point.x * side > 0)
  const arm = vertices(arms), seam = new Set()
  // The original male high detail mesh has sub-millimetre seam differences.
  const row = []
  arm.forEach((v, i) => {
    if (v.point.x * side <= 0) return
    const match = hand.find(h => h.point.distanceToSquared(v.point) < 0.0015 ** 2)
    if (match) {
      seam.add(i)
      row.push(match)
    }
  })
  const next = [...neighbors(arms, seam)].map(i => arm[i])
  if (row.length < 3 || next.length < 2) throw Error('No matching wrist seam at this detail level')
  const base = center(row), axis = center(next).sub(base)
  const length = axis.length()
  if (length < 0.04) throw Error('Insufficient forearm length for cuff')
  axis.normalize()
  const front = new Vector3(0, 0, 1).projectOnPlane(axis).normalize()
  const outside = axis.clone().cross(front).multiplyScalar(side)
  const radial = ({ point }) => point.clone().sub(base).projectOnPlane(axis)
  const angle = v => Math.atan2(radial(v).dot(outside), radial(v).dot(front))
  row.sort((a, b) => angle(a) - angle(b))

  // Form a tapered leather band. Its bottom edge shares the glove skinning,
  // including the ulna twist. Its top follows the arm's local weight gradient.
  const columns = row.map(v => {
    const ray = radial(v).normalize()
    const score = n => radial(n).normalize().dot(ray)
    const neighbor = next.reduce((a, b) => score(a) > score(b) ? a : b)
    const growth = Math.max(0, radial(neighbor).length() - radial(v).length())
    return (height, padding) => {
      const t = height / length
      const point = v.point.clone().addScaledVector(axis, height).addScaledVector(ray, padding + t * growth)
      return { point, skin: blend(v.skin, neighbor.skin, t) }
    }
  })
  const stud = row.reduce((best, v, i) =>
    Math.abs(angle(v) - 0.5) < Math.abs(angle(row[best]) - 0.5) ? i : best, 0)
  return { columns, stud }
}
