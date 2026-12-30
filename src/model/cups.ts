import { CircleGeometry, ExtrudeGeometry, Group, Shape, Vector2 } from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { Finishes } from './finishes'
import { part, rounded, surface, turn } from './surfaces'

const tau = Math.PI * 2

export function buildCushion(group: Group, m: Finishes) {
  // The inside and outside rolls are sewn together near the baffle. Folds grow
  // around the seam and dissipate towards the smooth face touching the ear.
  const upholstery = surface(192, 36, (u, v) => {
    const angle = u * tau
    // The path goes from +Y to +Z. Sweep the section clockwise so the
    // exterior face (u tangent × v tangent) points out of the cushion.
    const section = -v * tau
    const c = rounded(Math.cos(section), 0.65)
    const s = rounded(Math.sin(section), 0.65)
    const phase = angle + 0.012 * Math.sin(6 * angle) + 0.013 * c
    const ripple = Math.sin(41 * phase) + 0.75 * Math.sin(63 * phase + 2)
      + 0.57 * Math.sin(24 * phase + 4) + 0.42 * Math.cos(79 * phase)
    const depth = 0.007 * (0.7 + 0.3 * Math.cos(11 * phase)) * ripple
    const radius = 0.584 + (0.234 + depth * (1.05 + c * 0.45)) * s
    return [-0.308 + (0.236 + depth * 0.5) * c,
      (radius + 0.102) * Math.cos(angle), radius * Math.sin(angle)]
  }, true, true)
  part(group, 'Memory foam', upholstery, m.pad)

  const seam = surface(192, 8, (u, v) => {
    const angle = u * tau
    const p = angle + 0.012 * Math.sin(6 * angle)
    const radius = 0.819 - 0.008 * Math.sin(v * tau) + 0.004 *
      (Math.sin(41 * p) + 0.75 * Math.sin(63 * p + 2) + 0.57 * Math.sin(24 * p + 4))
    return [-0.309 + 0.009 * Math.cos(v * tau),
      (radius + 0.102) * Math.cos(angle), radius * Math.sin(angle)]
  }, true, true)
  part(group, 'Piped seam', seam, m.seam)
}

function emblem(group: Group, m: Finishes) {
  // Monochrome version of public/mark.svg, joining the two overlapping strokes.
  const stroke = (points: [number, number][]) =>
    new Shape(points.map(([x, y]) => new Vector2((x - 16) * 0.0135, (16.5 - y) * 0.0135)))
  const badge = new ExtrudeGeometry([
    stroke([[2, 9], [16, 1], [30, 9], [30, 12.6], [16.3, 20.4], [10.7, 17],
      [21.2, 10.9], [16, 8], [8, 12.5]]),
    stroke([[2, 12], [8, 15.5], [8, 21.5], [16, 26], [30, 18], [30, 24], [16, 32], [2, 24]]),
  ], { depth: 0.005, bevelThickness: 0.001, bevelSize: 0.001, bevelSegments: 1 })
  badge.rotateY(Math.PI / 2)
  part(group, 'Insignia', badge, m.ink, 0.522)
}

function controls(group: Group, m: Finishes) {
  // Recessed ports follow the elliptical lower lip of the shell.
  function edge(name: string, size: [number, number, number], material: typeof m.alloy,
    angle: number, distance: number, x = 0.126) {
    const geometry = new RoundedBoxGeometry(...size, 1, 0.016)
    const mesh = part(group, name, geometry, material, x, 1.065 * distance * Math.cos(angle),
      distance * Math.sin(angle))
    mesh.rotation.x = Math.atan2(1.065 * Math.sin(angle), Math.cos(angle))
  }
  edge('Volume bezel', [0.108, 0.045, 0.305], m.graphite, 2.06, 0.835)
  edge('Volume rocker', [0.079, 0.042, 0.266], m.polished, 2.06, 0.854)
  edge('Pairing key', [0.102, 0.045, 0.101], m.graphite, 2.41, 0.839)
  edge('Charging port trim', [0.094, 0.026, 0.178], m.graphite, 2.73, 0.832)
  edge('USB-C socket', [0.064, 0.029, 0.148], m.holes, 2.73, 0.835)
  edge('USB-C tongue', [0.016, 0.025, 0.107], m.alloy, 2.73, 0.84)
  for (let i = 0; i < 6; i++) {
    edge('Microphone vent', [0.078, 0.024, 0.02], m.holes, 3.52 + 0.047 * i, 0.833)
  }
}

export function buildCup(group: Group, m: Finishes, right: boolean) {
  part(group, 'Driver baffle', turn([
    [-0.091, 0], [-0.091, 0.747], [-0.084, 0.79], [-0.07, 0.81], [-0.05, 0.818],
    [-0.018, 0.818], [-0.012, 0.815], [-0.006, 0.79], [-0.006, 0],
  ], 96, 1.065), m.rubber)
  const grille = new CircleGeometry(0.519, 64)
  grille.scale(1, 1.16, 1).rotateY(-Math.PI / 2)
  part(group, 'Woven driver cover', grille, m.speaker, -0.094)
  part(group, 'Isolation gasket', turn([
    [-0.029, 0.79], [-0.025, 0.814], [-0.018, 0.831],
    [0.021, 0.831], [0.028, 0.822], [0.032, 0.795],
  ], 96, 1.065), m.graphite)
  part(group, 'Machined shell', turn([
    [0, 0], [0, 0.8], [0.009, 0.823], [0.017, 0.833], [0.031, 0.839],
    [0.057, 0.84], [0.175, 0.84], [0.237, 0.837], [0.3, 0.826],
    [0.351, 0.811], [0.393, 0.793], [0.423, 0.773], [0.446, 0.751],
    [0.462, 0.733], [0.473, 0.714], [0.479, 0.698],
    [0.481, 0.675], [0.472, 0.665], [0.448, 0.662], [0.448, 0],
  ], 112, 1.065), m.alloy)
  part(group, 'Chamfer', turn([
    [0.465, 0.672], [0.48, 0.677], [0.484, 0.669], [0.48, 0.664], [0.474, 0.662],
  ], 112, 1.065), m.polished)
  part(group, 'Recessed bezel', turn([
    [0.449, 0.666], [0.476, 0.666], [0.481, 0.66], [0.481, 0.58], [0.46, 0.58],
  ], 112, 1.065), m.ink)
  part(group, 'Light guide', turn([
    [0.48, 0.646], [0.485, 0.643], [0.487, 0.64], [0.487, 0.623],
    [0.484, 0.62], [0.48, 0.619],
  ], 112, 1.065), m.light)
  part(group, 'Faceplate', turn([
    [0.469, 0.6], [0.485, 0.603], [0.491, 0.602], [0.495, 0.599],
    [0.5, 0.587], [0.505, 0.55], [0.512, 0.453], [0.519, 0.32],
    [0.523, 0.205], [0.524, 0.01], [0.524, 0],
  ], 112, 1.065), m.dial)
  emblem(group, m)
  if (right) controls(group, m)
}
