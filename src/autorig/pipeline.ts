import { Grammar, ordered, readSkeleton, skinCodes, skinTokens, token, writeSkeleton, type Skeleton } from './tokens'
import { farthest, fitCube, scatter, type Cube, type Points, type Surface } from './surface'
import { balance, graft, misfit, nameBones, symmetric, tidy } from './skeleton'
import { spread, type Skin } from './skin'

/** Runs the five parts of SkinTokens. engine.ts does this with ONNX Runtime. */
export type Engine = {
  /** Enough samples for a fast graphics card, or fewer for a processor. */
  samples: number
  /** How many skeletons to draw before combining them. */
  tries: number
  shape(points: Points, queries: Points): Promise<Float32Array>
  surface(points: Points, queries: Points): Promise<Float32Array>
  /** Starts a new text. `next` adds tokens and scores what could follow. */
  write(prefix: Float32Array): Promise<{ next(tokens: number[]): Promise<Float32Array>, close(): void }>
  weights(codes: Float32Array, surface: Float32Array, points: Points): Promise<Float32Array>
}
export type RigStage = 'shape' | 'skeleton' | 'skin'
export type RigOptions = {
  /** Bones the model already has, in its own space. Only the skin is made again. */
  bones?: Skeleton
  /** Make the left and right side match when the model does. */
  mirror?: boolean
  seed?: number
}
export type Rig = { joints: number[][], parents: number[], names: string[], skin: Skin }
type Report = (stage: RigStage, done: number, detail?: string) => void

const longest = 760, most = 220

function best(scores: Float32Array, ranges: [number, number][]) {
  let top = ranges[0][0]
  for (const [from, to] of ranges) for (let i = from; i < to; i++) if (scores[i] > scores[top]) top = i
  return top
}

async function draw(engine: Engine, prefix: Float32Array, kind: number, report: (count: number) => void, signal?: AbortSignal) {
  const text = await engine.write(prefix)
  try {
    const grammar = new Grammar(), tokens: number[] = [], seen = new Set<string>()
    let scores = await text.next([token.start, kind]), start = 0, repeats = 0
    for (;;) {
      signal?.throwIfAborted()
      const id = best(scores, grammar.next())
      if (id === token.end) return readSkeleton(tokens)
      tokens.push(id)
      grammar.accept(id)
      report(tokens.length)
      if (grammar.complete) {
        // A bone drawn again and again means the writer is stuck in a loop. Keep what came before it.
        const bone = tokens.slice(start), from = bone[0] === token.branch ? bone.slice(1, 4) : tokens.slice(Math.max(0, start - 3), start)
        const key = [...from, ...bone.slice(-3)].join()
        repeats = seen.has(key) ? repeats + 1 : 0
        seen.add(key)
        start = tokens.length
        if (repeats === 3) return readSkeleton(tokens.slice(0, tokens.lastIndexOf(token.branch, start - 1 - 7 * 2)))
        // So do limbs without end. Let scoring judge the finished part.
        if (tokens.length >= longest) return readSkeleton(tokens)
      }
      scores = await text.next([id])
    }
  } finally { text.close() }
}

const turned = (points: Points) => {
  const out = new Float32Array(points.length)
  for (let i = 0; i < points.length; i += 3) { out[i] = points[i]; out[i + 1] = -points[i + 2]; out[i + 2] = points[i + 1] }
  return out
}

export async function rig(engine: Engine, surface: Surface, options: RigOptions, report: Report, signal?: AbortSignal): Promise<Rig> {
  const { bones, mirror = true, seed = 1 } = options, { tries } = engine
  if (bones && bones.joints.length > most) throw new Error(`This rig has ${bones.joints.length} bones. Skin can be made for up to ${most}.`)
  report('shape', 0)
  let cube: Cube = fitCube(surface), points = scatter(surface, cube, engine.samples, seed)
  let skeleton: Skeleton, order: number[] | undefined
  const shapeOf = (p: Points) => engine.shape(p, farthest(p, 512))
  if (bones) {
    cube = fitCube(surface, bones.joints)
    points = scatter(surface, cube, engine.samples, seed)
    const sorted = ordered({ parents: bones.parents, joints: bones.joints.map(j => j.map((v, k) => (v - cube.center[k]) / cube.scale)) })
    skeleton = sorted.skeleton
    order = sorted.order
  } else {
    // The model reads people and other shapes differently, and it learned from models that lie along the
    // other axis. Each reading can miss a limb that another finds, so draw several skeletons and combine them.
    const readings = [[token.person, true], [token.anything, true], [token.person, false], [token.anything, false]] as const
    const drawn: { skeleton: Skeleton, score: number }[] = []
    for (let i = 0; i < tries; i++) {
      const [kind, flat] = readings[(i + (seed - 1) * tries) % readings.length], fresh = scatter(surface, cube, engine.samples, seed * 100 + i)
      const prefix = await shapeOf(flat ? turned(fresh) : fresh)
      signal?.throwIfAborted()
      let skeleton = await draw(engine, prefix, kind, count => report('skeleton', (i + Math.min(.95, count / 320)) / tries, `Try ${i + 1} of ${tries}`), signal)
      if (flat) skeleton = { ...skeleton, joints: skeleton.joints.map(([x, y, z]) => [x, z, -y]) }
      skeleton = tidy(skeleton)
      if (skeleton.joints.length > 1 && skeleton.joints.length <= most) drawn.push({ skeleton, score: misfit(skeleton, points) })
    }
    if (!drawn.length) throw new Error('No skeleton fits this model. Check that it is one complete figure or object.')
    drawn.sort((a, b) => a.score - b.score)
    // The best one may still lack a limb that another try found.
    skeleton = drawn.slice(1).reduce((whole, { skeleton }) => graft(whole, skeleton, points), drawn[0].skeleton)
    if (skeleton.joints.length > most) skeleton = drawn[0].skeleton
    if (mirror && symmetric(points)) skeleton = balance(skeleton, points)
    skeleton = ordered(skeleton).skeleton
  }
  signal?.throwIfAborted()

  report('skin', 0)
  const count = skeleton.joints.length, prefix = await shapeOf(points), text = await engine.write(prefix)
  const codes: number[] = []
  try {
    let scores = await text.next(writeSkeleton(skeleton))
    while (codes.length < count * skinTokens) {
      signal?.throwIfAborted()
      const id = best(scores, [[token.skin, token.stop]])
      codes.push(id)
      report('skin', codes.length / (count * skinTokens) * .5)
      if (codes.length < count * skinTokens) scores = await text.next([id])
    }
  } finally { text.close() }
  const latent = await engine.surface(points, farthest(points, 384)), samples = points.length / 6, values = new Float32Array(count * samples)
  for (let b = 0; b < count; b++) {
    signal?.throwIfAborted()
    values.set(await engine.weights(skinCodes(codes.slice(b * skinTokens, (b + 1) * skinTokens)), latent, points), b * samples)
    report('skin', .5 + (b + 1) / count * .45)
  }
  const skin = spread(values, points, count, surface, cube)
  report('skin', 1)
  // Bones that came with the model keep their own order.
  if (order) skin.bones = skin.bones.map(b => order[b])
  const joints = skeleton.joints.map(j => j.map((v, k) => v * cube.scale + cube.center[k]))
  return { joints, parents: skeleton.parents, names: bones ? [] : nameBones(skeleton), skin }
}
