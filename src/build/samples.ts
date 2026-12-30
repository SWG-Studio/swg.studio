import type { Build } from './recipe'

/** Small finished models that show what parts can do. Each one is a good start for something else. */
export const samples: { name: string, about: string, build: Build }[] = [
  { name: 'Mug', about: 'A hollow cup with a handle joined to it', build: { parts: [
    { name: 'Mug', at: [0, .5, 0], shape: { kind: 'cylinder', radius: .42, top: .45, height: 1, wall: .05, open: 'top', round: .024 }, material: { name: 'Glaze', color: '#3f7f8c', metalness: 0, roughness: .22 },
      steps: [{ do: 'add', shape: { kind: 'tube', path: [[.42, .26, 0], [.68, .27, 0], [.76, .02, 0], [.66, -.22, 0], [.41, -.25, 0]], radius: .055, smooth: true, sides: 24 } }] },
  ] } },
  { name: 'Vase', about: 'One outline spun around an axis', build: { parts: [
    { name: 'Vase', shape: { kind: 'lathe', profile: [[.24, 0], [.46, .3], [.4, .72], [.17, 1.08], [.25, 1.32]], smooth: true, wall: .035, open: 'top', sides: 96 }, material: { name: 'Porcelain', color: '#e8e4da', metalness: 0, roughness: .3 } },
  ] } },
  { name: 'Bolt and nut', about: 'Real screw threads and a hexagon head', build: { parts: [
    { name: 'Bolt', at: [0, .55, 0], shape: { kind: 'thread', radius: .2, height: 1.1, pitch: .09 }, steps: [{ do: 'add', at: [0, .63, 0], shape: { kind: 'cylinder', radius: .38, height: .24, sides: 6 } }], material: { name: 'Steel', color: '#b8bec8', metalness: .92, roughness: .3 } },
    { name: 'Nut', at: [.95, .13, 0], shape: { kind: 'cylinder', radius: .38, height: .26, sides: 6 }, steps: [{ do: 'cut', shape: { kind: 'thread', radius: .21, height: .4, pitch: .09 } }], material: { name: 'Steel', color: '#b8bec8', metalness: .92, roughness: .3 } },
  ] } },
  { name: 'Gear pair', about: 'Two gears whose teeth fit together', build: { parts: [
    { name: 'Large gear', at: [0, .7, 0], turn: [90, 0, 0], shape: { kind: 'gear', teeth: 24, radius: .6, height: .16, bore: .1 }, steps: [{ do: 'cut', at: [.32, 0, 0], shape: { kind: 'cylinder', radius: .1, height: 1 }, around: { count: 6 } }], material: { name: 'Brass', color: '#d6a550', metalness: .9, roughness: .32 } },
    { name: 'Small gear', at: [.9, .7, 0], turn: [90, 0, 0], shape: { kind: 'gear', teeth: 12, radius: .3, height: .16, bore: .08 }, steps: [], material: { name: 'Steel', color: '#aeb5c0', metalness: .92, roughness: .3 } },
  ] } },
  { name: 'Pipe bracket', about: 'A plate with screw holes and a clamp', build: { parts: [
    { name: 'Bracket', at: [0, .08, 0], shape: { kind: 'box', size: [2, .16, .8], round: .05 }, material: { name: 'Painted steel', color: '#d9653b', metalness: .15, roughness: .42 },
      steps: [{ do: 'add', at: [0, .42, 0], turn: [90, 0, 0], shape: { kind: 'cylinder', radius: .46, height: .6 } }, { do: 'cut', at: [0, .42, 0], turn: [90, 0, 0], shape: { kind: 'cylinder', radius: .33, height: 2 } },
        { do: 'cut', shape: { kind: 'cylinder', radius: .09, height: 1, sides: 48 }, places: [[-.75, 0, 0], [.75, 0, 0]] }, { do: 'cut', shape: { kind: 'cylinder', radius: .16, height: .08 }, places: [[-.75, .06, 0], [.75, .06, 0]] }] },
  ] } },
  { name: 'Desk lamp', about: 'Jointed parts that turn where they should', build: { parts: [
    { name: 'Base', at: [0, .05, 0], shape: { kind: 'cylinder', radius: .42, height: .1, round: .03 }, material: { name: 'Black enamel', color: '#2b2d35', metalness: .3, roughness: .35 } },
    { name: 'Lower arm', parent: 'Base', at: [0, .48, 0], pivot: [0, -.45, 0], turn: [0, 0, 18], shape: { kind: 'capsule', radius: .035, height: .98 }, material: { name: 'Brass', color: '#d2a356', metalness: .9, roughness: .3 } },
    { name: 'Upper arm', parent: 'Lower arm', at: [0, .88, 0], pivot: [0, -.47, 0], turn: [0, 0, -78], shape: { kind: 'capsule', radius: .03, height: 1 }, material: { name: 'Brass', color: '#d2a356', metalness: .9, roughness: .3 } },
    { name: 'Shade', parent: 'Upper arm', at: [0, 1, 0], turn: [0, 0, -120], shape: { kind: 'lathe', profile: [[.06, -.06], [.1, 0], [.2, .16], [.29, .34]], smooth: true, wall: .015, open: 'top' }, material: { name: 'Black enamel', color: '#2b2d35', metalness: .3, roughness: .35 } },
    { name: 'Bulb', parent: 'Shade', at: [0, .17, 0], shape: { kind: 'sphere', radius: .08 }, material: { name: 'Bulb', color: '#ffe3ad', metalness: 0, roughness: .4, glow: 2.5 } },
  ] } },
]
export const blank: Build = { parts: [{ name: 'Part 1', at: [0, .5, 0], shape: { kind: 'box', size: [1, 1, 1], round: .06 } }] }
