import type { Human } from './human'
import type { Hair } from './recipe'
import { smooth, type Vec } from './garments'
import { add, aim, between, cross, dot, mix, random, sub, unit, type HairPiece, type Stylist } from './hair'

type Lock = {
  /** Half the width at the widest place, in meters. */
  width: number
  /** Thickness as a share of the width. */
  thick?: number
  /** Where along the lock it is widest, and how much of that width it starts with. */
  widest?: number, start?: number
  /** A round end instead of a point. */
  round?: boolean
  rings?: number, tone?: number
}

/**
 * Anime hair: a smooth shell over the scalp that carries a few dozen wide locks with pointed tips.
 * Every lock is a closed shape, so the ink outline draws each one.
 */
export class Locks {
  constructor(private human: Human, private stylist: Stylist) {}

  make(style: Hair, body: Float32Array, bodyNormals: Float32Array): HairPiece | undefined {
    if (style.style === 'none') return
    const { human, stylist } = this, point = (name: string) => human.point(body, name), pi = Math.PI
    const crown = point('head_top'), eye = point('eye_l'), headJoint = point('head'), neck = point('neck_01'), chest = point('spine_03')
    const size = (crown[1] - eye[1]) / .12
    const center: Vec = [0, mix(eye[1], crown[1], .22), headJoint[2] + .012]
    const collide = stylist.collider(body, center, neck)
    const bones = Object.fromEntries(human.bones.map(([name], i) => [name, i]))
    const position: number[] = [], normal: number[] = [], color: number[] = [], bone: number[] = [], weight: number[] = [], index: number[] = []
    const shoulder = mix(neck[1], chest[1], .35)
    const vertex = (p: Vec, n: Vec, tone: number) => {
      position.push(...p); normal.push(...n); color.push(tone, tone, tone)
      const head = smooth(shoulder - .06, headJoint[1] - .01, p[1])
      bone.push(bones.head, bones.spine_03, 0, 0); weight.push(head, 1 - head, 0, 0)
      return position.length / 3 - 1
    }
    const kind = style.style, next = random(23)
    const lift = (.005 + style.volume * .012) * size, step = .012 * size, parting = style.part * .42
    const wider = mix(.8, 1.3, style.thickness), more = mix(.75, 1.3, style.density)

    // The shell hides the skin between locks, and is the hair itself where a style lies close to the head.
    const close = kind === 'ponytail' || kind === 'twintails' || kind === 'bun' || kind === 'slick'
    const shell = (kind === 'buzz' ? .0025 + style.length * .005 : close ? .004 + style.volume * .004 : .003 + style.volume * .005) * size
    for (const { a, b, t } of stylist.cap) {
      const read = (from: Float32Array) => [0, 1, 2].map(k => mix(from[a * 3 + k], from[b * 3 + k], t)) as Vec
      const n = unit(read(bodyNormals))
      // It thins out to nothing along the hairline.
      vertex(add(read(body), n, a === b ? shell : .0012 * size), n, .92)
    }
    index.push(...stylist.capIndex)

    /** A lock along a path: a flattened tube, rounded on the outside, closed at both ends. */
    const lock = (path: Vec[], { width, thick = .3, widest = .4, start = .4, round = false, rings = 14, tone = 1 }: Lock) => {
      const lengths = [0]
      for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(...sub(path[i], path[i - 1])))
      const total = lengths.at(-1)!
      if (total < .01) return
      // Rings sit at even distances along the path.
      const spine = Array.from({ length: rings }, (_, i) => {
        const goal = i / (rings - 1) * total
        let k = 1
        while (k < path.length - 1 && lengths[k] < goal) k++
        return add(path[k - 1], sub(path[k], path[k - 1]), (goal - lengths[k - 1]) / (lengths[k] - lengths[k - 1] || 1))
      })
      const around = round ? 12 : 8, first = position.length / 3
      let out: Vec = [0, 0, 1]
      spine.forEach((at, i) => {
        const s = i / (rings - 1), tangent = unit(sub(spine[Math.min(rings - 1, i + 1)], spine[Math.max(0, i - 1)]))
        // The broad side faces away from the head, and below the head away from the body.
        const away = sub(at, [0, Math.min(at[1], center[1]), center[2]]), reach = Math.hypot(...away) || 1, radial = unit(away)
        const level = add(away, tangent, -dot(away, tangent))
        // A lock that points straight out has no such side. It keeps the one it had.
        out = unit(Math.hypot(...level) > reach * .25 ? level : add(out, tangent, -dot(out, tangent)))
        const across = cross(tangent, out), u = Math.max(0, (s - widest) / (1 - widest))
        const share = s < widest ? mix(start, 1, smooth(0, widest, s)) : round ? Math.sqrt(Math.max(0, 1 - u * u)) : 1 - u ** 1.6
        // Thin where it leaves the scalp, so the top of the head stays round.
        const w = Math.max(width * share, .0005), t = w * thick * (round ? 1 : mix(.45, 1, smooth(0, .5, s)))
        // On the head a wide lock bends around the skull instead of cutting through it.
        const wrap = smooth(center[1] - .12 * size, center[1] - .03 * size, at[1]) / (2 * reach)
        for (let k = 0; k < around; k++) {
          const angle = k / around * pi * 2, c = Math.cos(angle), side = Math.sin(angle)
          const p = add(add(at, across, c * w), out, side * t * (side > 0 ? 1.4 : .6) - (c * w) ** 2 * wrap)
          // Round tufts are shaded as one ball around the head, so a cloud of them reads as one mass.
          const n = round ? unit(sub(p, center)) : unit(add(add([across[0] * c * thick, across[1] * c * thick, across[2] * c * thick], out, side), radial, .5))
          vertex(p, n, tone * (side < -.3 ? .88 : 1) * mix(.92, 1, smooth(0, .35, s)))
        }
        if (i) for (let k = 0; k < around; k++) {
          const a = first + (i - 1) * around + k, b = first + (i - 1) * around + (k + 1) % around
          index.push(a, a + around, b, b, a + around, b + around)
        }
      })
      const last = first + (rings - 1) * around
      const root = vertex(spine[0], unit(sub(spine[0], spine[1])), tone * .9), tip = vertex(spine[rings - 1], unit(sub(spine[rings - 1], spine[rings - 2])), tone)
      for (let k = 0; k < around; k++) index.push(root, first + k, first + (k + 1) % around, tip, last + (k + 1) % around, last + k)
    }
    /** Follows the skull between two directions. Height grows away from the root. */
    const over = (from: Vec, to: Vec, height: number, rise = .35) => {
      const count = Math.max(4, Math.round(Math.acos(Math.max(-1, Math.min(1, dot(from, to)))) * .1 / .008))
      return Array.from({ length: count + 1 }, (_, i) => {
        const t = i / count, way = between(from, to, t)
        // Roots start under the shell, so no cut end shows.
        return add(center, way, collide.radius(way) - .003 + (height + .006) * smooth(0, rise, t))
      })
    }
    /** Lets a path fall to a height, sliding over the neck and shoulders. Gives the number of the point where the fall began. */
    const hang = (path: Vec[], end: number, gap: number, behind: boolean, tuck = 0) => {
      const from = path.length - 1
      let p = path[from]
      while (p[1] > end && path.length < 200) {
        // Below the ears it leans in slightly. A bob also turns in at its ends.
        const lean = smooth(0, .08, center[1] - p[1]) * (1 - smooth(.08, .2, center[1] - p[1])) * .12
        const turn = tuck * (1 - smooth(0, .07 * size, p[1] - end)) * .12
        p = collide.push([p[0] - p[0] * (lean * .3 + turn), p[1] - step, p[2] - (p[2] - center[2]) * (lean * .2 + turn)], gap, behind)
        path.push(p)
      }
      // Ease the bends where the hair leaves the head and where it meets the shoulders.
      for (let pass = 0; pass < 6; pass++) for (let k = path.length - 2; k > Math.max(1, from - 4); k--)
        path[k] = [0, 1, 2].map(c => path[k][c] * .5 + (path[k - 1][c] + path[k + 1][c]) * .25) as Vec
      return from
    }
    /** Waves and curls for the part of a path that hangs free. */
    const sway = (path: Vec[], from: number, seed: number) => {
      const wave = style.wave * .014 * size, coil = style.curl * .016 * size
      let walked = 0
      return !wave && !coil ? path : path.map((p, i) => {
        if (i <= from) return p
        walked += Math.hypot(...sub(p, path[i - 1]))
        const radial = unit([p[0], 0, p[2] - center[2]]), across: Vec = [radial[2], 0, -radial[0]], ease = smooth(0, .07 * size, walked)
        const slow = walked / (.17 * size) * pi * 2 + seed * 40, fast = walked / (.085 * size) * pi * 2 + seed * 70
        return add(add(p, across, (Math.sin(slow) * wave + Math.sin(fast) * coil) * ease), radial, Math.cos(fast) * coil * ease)
      })
    }

    const brow = mix(1.12, 1.58, style.fringe)
    const bangs = () => {
      if (style.fringe < .05) return
      const count = Math.round(6 * more)
      for (let i = 0; i < count; i++) {
        const seed = next(), t = (i + .5) / count * 2 - 1
        // Longer toward the temples, with tips at uneven heights.
        const end = brow + t * t * .26 + (i % 2 ? -.07 : .03) + (seed - .5) * .06
        // Every second lock lies on top of its neighbors, which is where the ink lines between them come from.
        const path = over(unit([parting + t * .3, 1, .5]), aim(t * .32 * pi - style.part * .12, end), lift + (.003 + i % 2 * .006) * size, .7)
        lock(path, { width: .15 / count * size * wider, thick: .2, widest: .55, start: .5, rings: 9, tone: 1 + (seed - .5) * .05 })
      }
    }
    /** A lock in front of each ear. */
    const sides = (bottom: number) => {
      for (const side of [-1, 1]) {
        const seed = next(), path = over(unit([side * .5 + parting * .5, 1, .28]), aim(side * .385 * pi, 1.5), lift + .004 * size, .6)
        const from = hang(path, bottom + (seed - .5) * .02, .005, false)
        lock(sway(path, from, seed), { width: .025 * size * wider, widest: .4, rings: 16, tone: .98 })
      }
    }
    /** Hair that falls from the parting over the sides and the back, in an outer layer and a darker one under it. */
    const back = (floor: number, tuck: number) => {
      const count = Math.round(6 * more), start = .31 * pi
      for (const layer of [1, 0]) for (const side of [-1, 1]) for (let i = 0; i < count; i++) {
        // The under layer sits between the locks above it, with one lock down the middle of the back.
        if (layer && side > 0 && i === count - 1) continue
        const seed = next(), t = (i + (layer ? 1 : .5)) / count
        const root = unit([parting * (1 - smooth(.5, 1, t)) + side * .02, 1, mix(.6, -.85, t)])
        const path = over(root, aim(side * mix(start, pi, t), 1.6), layer ? lift * .4 + .002 : lift * .8 + (.003 + i % 2 * .003) * size, .7)
        const from = hang(path, floor + (seed - .5) * .05 + layer * (.03 + tuck * .03), layer ? .004 : .012, t > .22, tuck)
        lock(sway(path, from, seed), { width: (pi - start) * .1 * size / count * (layer ? 1.05 : .9) * wider, widest: layer ? .5 : .45,
          rings: Math.round(16 + style.curl * 14), tone: layer ? .84 : 1 + (seed - .5) * .06 })
      }
    }
    /** Locks combed from the front hairline over the head to the back. */
    const slick = () => {
      // An odd number, so one lock runs down the middle.
      const count = Math.round(6 * more) * 2 + 1
      for (let i = 0; i < count; i++) {
        const seed = next(), t = (i + .5) / count * 2 - 1, off = Math.abs(t), side = t < 0 ? -1 : 1
        const path = over(aim(t * .62 * pi, mix(1, 1.42, off ** 1.5)), aim(side * mix(pi, .7 * pi, off), mix(1.9, 1.7, off) + style.length * .25), lift * mix(1.1, .6, off) + (.002 + i % 2 * .002) * size, .2)
        lock(path, { width: .02 * size * wider, thick: .2, widest: .3, start: .6, rings: 14, tone: 1 + (seed - .5) * .05 })
      }
    }
    /** A cloud of short round tufts. */
    const afro = () => {
      const count = Math.round(64 * more), reach = (.015 + style.length * .07) * size
      for (let i = 0; i < count; i++) {
        // Even directions over the top of a ball.
        const seed = next(), polar = Math.acos(1 - (i + .5) / count * 1.45), azimuth = i * 2.39996, away = Math.abs((azimuth / pi + 1) % 2 - 1)
        if (polar > mix(1.2, mix(1.6, 2.1, smooth(.45, .75, away)), smooth(.2, .36, away))) continue
        const way = aim(azimuth, polar), base = add(center, way, collide.radius(way) - .004), middle = add(base, way, reach * .5)
        lock([base, middle, add(middle, unit(add(way, [Math.sin(seed * 60) * .25, .15, Math.cos(seed * 47) * .25])), reach * .5)],
          { width: (.026 + style.curl * .008) * size * wider, thick: 1, widest: .6, start: .75, round: true, rings: 9, tone: .95 + seed * .1 })
      }
    }
    /** A tail gathered at a point on the head: one thick lock with thinner ones around it. It leaves toward `heading` and bends down by `fall` at every step. */
    const tail = (way: Vec, count: number, heading: Vec, fall: number) => {
      const tie = add(center, way, collide.radius(way) + .008 * size), side = unit(cross(way, [0, 1, 0])), up = cross(side, way)
      const reach = (.2 + style.length * .5) * size
      for (let i = 0; i < count; i++) {
        const seed = next(), angle = i / Math.max(1, count - 1) * pi * 2 + seed, spread = i ? .3 : 0
        let direction = unit(add(add(heading, side, Math.cos(angle) * spread), up, Math.sin(angle) * spread)), p = tie
        const path = [add(tie, way, -.02 * size), p]
        for (let walked = 0; walked < reach * (i ? .85 + seed * .2 : 1); walked += step) {
          direction = unit(add(direction, [0, -1, 0], fall))
          p = collide.push(add(p, direction, step), .012, true)
          path.push(p)
        }
        lock(sway(path, 3, seed), { width: (i ? .022 : .028) * size * wider, thick: .55, widest: .3, start: .5, rings: Math.round(18 + style.curl * 14), tone: i ? .93 + seed * .08 : 1 })
      }
    }
    /** A knot of hair: a ball with a groove winding around it. */
    const bun = (way: Vec) => {
      const radius = (.04 + style.volume * .012) * size, middle = add(center, way, collide.radius(way) + radius * .55)
      const rows = 12, turns = 18, first = position.length / 3
      for (let j = 0; j <= rows; j++) for (let i = 0; i < turns; i++) {
        const polar = j / rows * pi, azimuth = i / turns * pi * 2, n = aim(azimuth, polar), r = radius * (1 + .06 * Math.sin(azimuth * 2 + polar * 5))
        vertex(add(middle, [n[0] * r, n[1] * r * .85, n[2] * r]), n, .97)
        if (!j) continue
        const a = first + (j - 1) * turns + i, b = first + (j - 1) * turns + (i + 1) % turns
        index.push(a, a + turns, b, b, a + turns, b + turns)
      }
    }

    if (kind === 'slick') slick()
    else if (kind === 'afro') afro()
    else if (kind !== 'buzz') {
      bangs()
      if (kind === 'short') {
        // A fringe, and a cap of locks that ends in points around the ears and the nape.
        const floor = eye[1] + (.012 - style.length * .06) * size
        sides(floor - .012 * size)
        back(floor, .4)
      } else if (kind === 'bob') {
        const floor = mix(eye[1] - .045, neck[1] - .02, style.length)
        sides(floor + .01)
        back(floor, 1)
      } else if (kind === 'long') {
        sides(mix(eye[1] - .1, chest[1] - .05, style.length))
        back(mix(neck[1] - .04, chest[1] - .28, style.length), 0)
      } else {
        if (style.fringe >= .05) sides(eye[1] - (.07 + style.fringe * .06) * size)
        if (kind === 'ponytail') tail(unit([0, .5, -.87]), 5, [0, 1.1, -.87], .2)
        else if (kind === 'twintails') for (const side of [-1, 1]) tail(unit([side * .78, .42, -.46]), 3, [side * .5, .45, -.3], .3)
        else bun(unit([0, .8, -.6]))
      }
    }
    return { position: Float32Array.from(position), normal: Float32Array.from(normal), index: Uint32Array.from(index), uv: new Float32Array(position.length / 3 * 2),
      color: Float32Array.from(color), bone: Uint16Array.from(bone), weight: Float32Array.from(weight) }
  }
}
