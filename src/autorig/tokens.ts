// The token language of SkinTokens (VAST-AI-Research, MIT). A skeleton is written as joints on a
// 256-step grid. Four tokens per bone then describe how the skin follows it.

/** Joints sit in the model's own cube, from -1 to 1. A root has parent -1, and parents come first. */
export type Skeleton = { joints: number[][], parents: number[] }

const steps = 256
export const token = { branch: 256, start: 257, end: 258, person: 265, anything: 266, skin: 267, stop: 33035 }
export const skinTokens = 4

const grid = (v: number) => Math.min(steps - 1, Math.max(0, Math.round((v + 1) / 2 * steps)))
const place = (t: number) => (t + .5) / steps * 2 - 1

/** Orders bones so that each limb is written from its root to its tip. */
export function ordered({ joints, parents }: Skeleton): { skeleton: Skeleton, order: number[] } {
  const children = joints.map((_, i) => parents.flatMap((p, c) => p === i ? [c] : []))
  const order: number[] = [], stack = parents.flatMap((p, i) => p < 0 ? [i] : []).reverse()
  while (stack.length) {
    const next = stack.pop()!
    order.push(next)
    stack.push(...children[next].toReversed())
  }
  const position = new Map(order.map((from, to) => [from, to]))
  return { order, skeleton: { joints: order.map(i => joints[i]), parents: order.map(i => position.get(parents[i]) ?? -1) } }
}

/** Expects a skeleton from `ordered`. */
export function writeSkeleton({ joints, parents }: Skeleton, kind = token.anything) {
  const tokens = [token.start, kind]
  joints.forEach((joint, i) => {
    // Every bone hangs from the one before it, or says where its parent is.
    if (i && parents[i] !== i - 1) tokens.push(token.branch, ...joints[Math.max(0, parents[i])].map(grid))
    tokens.push(...joint.map(grid))
  })
  return [...tokens, token.end]
}

export function readSkeleton(tokens: number[]): Skeleton {
  const joints: number[][] = [], parents: number[] = []
  for (let i = 0; i < tokens.length && tokens[i] !== token.end;) {
    if (tokens[i] > token.branch) { i++; continue }
    const branch = tokens[i] === token.branch
    if (branch) i++
    const from = tokens.slice(i, i + 3).map(place)
    if (branch) i += 3
    const joint = tokens.slice(i, i + 3).map(place)
    i += 3
    let parent = joints.length - 1
    if (branch) {
      let nearest = Infinity
      for (let j = joints.length - 1; j >= 0; j--) {
        const d = joints[j].reduce((sum, v, k) => sum + (v - from[k]) ** 2, 0)
        if (d < nearest) { nearest = d; parent = j }
      }
    }
    joints.push(joint)
    parents.push(parent)
  }
  return { joints, parents }
}

/** Says which token ids may come next while a skeleton is being written. */
export class Grammar {
  /** Coordinates still owed before the current joint is complete. */
  private owed = 0
  private any = false
  get complete() { return this.any && !this.owed }
  next(): [from: number, to: number][] {
    return this.complete ? [[0, steps + 1], [token.end, token.end + 1]] : [[0, steps]]
  }
  accept(id: number) {
    if (id === token.branch) this.owed = 6
    else if (this.owed) this.owed--
    else this.owed = 2
    this.any = true
  }
}

/** Turns skin tokens into the codes their decoder reads: five values per token. */
export function skinCodes(tokens: number[]) {
  const codes = new Float32Array(tokens.length * 5)
  tokens.forEach((id, i) => { for (let d = 0; d < 5; d++) codes[i * 5 + d] = ((id - token.skin >> 3 * d) & 7) / 4 - 1 })
  return codes
}
