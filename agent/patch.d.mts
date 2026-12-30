export type Patch = { [key: string]: Patch } | unknown[]
export function diff(before: unknown, after: unknown): Patch | undefined
export function apply<T>(target: T, patch: Patch): T
