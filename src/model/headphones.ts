import { Box3, Group } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { buildCup, buildCushion } from './cups'
import { finishes, type Finishes } from './finishes'
import { part, rounded, surface, turn } from './surfaces'

const tau = Math.PI * 2

function headband(g: Group, m: Finishes) {
  // Sweep a flattened oval along a taller ellipse, widening at the crown.
  function arch(angle: number, offset: number, thickness: number, depth: number,
    exponent: number, textile = false) {
    return surface(104, 24, (u, v) => {
      const t = (2 * u - 1) * angle
      const taper = textile ? Math.min(1, Math.sin(u * Math.PI) * 6) ** 0.45 : 1
      const grain = textile && offset < 0 ? 0.004 * Math.sin(131 * t + Math.cos(v * tau)) : 0
      const z = (depth + 0.095 * Math.cos(t)) * rounded(Math.cos(v * tau), exponent)
      const r = offset + (thickness + grain) * rounded(Math.sin(v * tau), exponent) * taper
      return [(1.327 + r) * Math.sin(t), (1.828 + r) * Math.cos(t), z * (0.86 + 0.14 * taper)]
    }, false, true)
  }
  part(g, 'Titanium spine', arch(1.447, 0.009, 0.052, 0.276, 0.32), m.alloy)
  part(g, 'Inner liner', arch(1.426, -0.051, 0.038, 0.266, 0.37), m.seam)
  part(g, 'Crown cushion', arch(1.36, -0.085, 0.151, 0.261, 0.69, true), m.pad)
  part(g, 'Leather inlay', arch(1.398, 0.046, 0.052, 0.233, 0.5, true), m.pad)
  for (const s of [-1, 1]) {
    // Running stitches dip below the leather, following its widening cross section.
    const thread = surface(360, 6, (u, v) => {
      const t = (u * 2 - 1) * 1.244
      const r = 0.089 + 0.005 * Math.cos(v * tau) - 0.011 * Math.cos(u * tau * 90)
      const z = s * 0.841 * (0.233 + 0.095 * Math.cos(t)) - 0.005 * Math.sin(v * tau)
      return [(1.327 + r) * Math.sin(t), (1.828 + r) * Math.cos(t), z]
    }, false, true)
    part(g, 'Saddle stitch', thread, m.thread)
    const x = 1.314 * s
    part(g, 'Extension socket', new RoundedBoxGeometry(0.172, 0.237, 0.609, 3, 0.048),
      m.alloy, x, 0.27).rotation.z = s * 0.102
    part(g, 'Socket trim', new RoundedBoxGeometry(0.151, 0.05, 0.565, 2, 0.025),
      m.graphite, x + 0.012 * s, 0.161).rotation.z = s * 0.102
    for (const z of [-0.205, 0.205]) {
      const bearing = s > 0 ? 0 : Math.PI
      const rim = turn([[-0.01, 0], [-0.01, 0.038], [0.002, 0.036],
        [0.005, 0.031], [0.005, 0]], 24)
      part(g, 'Socket fastener', rim, m.graphite, x + s * 0.085, 0.279, z)
        .rotation.set(0, bearing, s * 0.102, 'ZYX')
      part(g, 'Hex socket', turn([[0, 0.016], [0.001, 0.014], [0.001, 0]], 6),
        m.holes, x + s * 0.09, 0.2795, z).rotation.set(0, bearing, s * 0.102, 'ZYX')
    }
    part(g, 'Extension rail', turn([
      [-0.103, 0], [-0.103, 0.078], [-0.093, 0.084], [0.156, 0.084], [0.157, 0],
    ], 36), m.polished, x, 0.012, -0.015).rotation.z = Math.PI / 2
    for (let i = 0; i < 3; i++) {
      part(g, 'Length index', new RoundedBoxGeometry(0.005, 0.008, i === 0 ? 0.055 : 0.03, 1, 0.002),
        m.graphite, x + 0.083 * s, 0.081 - i * 0.043, -0.015)
    }
  }
}

function yoke(g: Group, m: Finishes) {
  const bridge = surface(64, 20, (u, v) => {
    const a = Math.PI * (u - 0.5)
    const radius = (0.047 + 0.014 * Math.cos(a) ** 8) * rounded(Math.sin(v * tau), 0.46)
    const width = (0.094 + 0.029 * Math.cos(a) ** 4) * rounded(Math.cos(v * tau), 0.46)
    return [0.185 - width, (0.963 + radius) * Math.cos(a), (0.908 + radius) * Math.sin(a)]
  }, false, true)
  part(g, 'Suspension fork', bridge, m.alloy)
  part(g, 'Swivel', turn([
    [-0.084, 0], [-0.079, 0.107], [-0.059, 0.134], [-0.041, 0.142], [0.021, 0.142],
    [0.036, 0.13], [0.039, 0.124], [0.041, 0],
  ], 40), m.graphite, 0.19, 1.023).rotation.z = Math.PI / 2 - 0.23
  for (const s of [-1, 1]) {
    part(g, 'Hinge bearing', turn([
      [-0.112, 0], [-0.112, 0.095], [-0.1, 0.118], [-0.06, 0.127],
      [0.008, 0.129], [0.014, 0.122], [0.014, 0],
    ], 40), m.graphite, 0.185, 0, 0.906 * s).rotation.y = -s * Math.PI / 2
    part(g, 'Hinge cap', turn([
      [-0.039, 0], [-0.039, 0.118], [-0.024, 0.129], [0.013, 0.129],
      [0.025, 0.124], [0.029, 0.118], [0.029, 0.081], [0.021, 0.076], [0.021, 0],
    ], 40), m.alloy, 0.185, 0, 0.956 * s).rotation.y = -s * Math.PI / 2
    part(g, 'Hinge pin', turn([
      [-0.011, 0.072], [0.011, 0.072], [0.015, 0.065], [0.015, 0],
    ], 36), m.polished, 0.185, 0, 0.981 * s).rotation.y = -s * Math.PI / 2
    part(g, 'Hex socket', turn([[0, 0.026], [0.001, 0.025], [0.001, 0]], 6),
      m.ink, 0.185, 0, 0.996 * s).rotation.y = -s * Math.PI / 2
  }
}

/** Each top-level part has its own editable pivot; cups swivel around the hinge axis. */
export function createHeadphones() {
  const model = new Group()
  model.name = 'Headphones'
  const materials = finishes()
  const band = new Group()
  band.name = 'Headband'
  band.position.y = 2.13
  headband(band, materials)
  model.add(band)
  for (const side of [1, -1]) {
    const right = side === 1
    function mount(name: string) {
      const g = new Group()
      g.name = (right ? 'Right ' : 'Left ') + name
      g.position.set(1.361 * side, 1, 0)
      g.rotation.set(0, right ? -0.14 : Math.PI + 0.14, 0.23, 'YXZ')
      model.add(g)
      return g
    }
    buildCup(mount('earcup'), materials, right)
    buildCushion(mount('cushion'), materials)
    yoke(mount('yoke'), materials)
  }
  const floor = new Box3().setFromObject(model, true).min.y
  model.children.forEach(child => { child.position.y -= floor })
  return model
}
