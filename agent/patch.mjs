// Scene edits as patches. The live session service and every editor share this file, so
// they all reach the same result from the same patches in the same order.
//
// A patch mirrors the scene. Each node is one of
//   [value]          set this value
//   []               remove it
//   { key: node }    change inside it
// A change inside something that no longer exists does nothing, so an edit to an object
// that somebody else just deleted can't bring back half of it.

const plain = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const unsafe = new Set(['__proto__', 'constructor', 'prototype'])
// Facial shapes are long lists of weights. Two people can move different ones.
const weights = value => Array.isArray(value) && value.length > 4 && value.every(n => typeof n === 'number')

function same(a, b) {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]))
  return plain(a) && plain(b) && !diff(a, b)
}

/** The patch that turns one value into another, or undefined if they are equal. */
export function diff(before, after) {
  if (before === after) return
  const list = weights(before) && weights(after) && before.length === after.length
  if (!list && !(plain(before) && plain(after))) return same(before, after) ? undefined : [after]
  let patch
  for (const key of Object.keys(after)) {
    if (after[key] === undefined || unsafe.has(key)) continue
    const node = Object.hasOwn(before, key) && before[key] !== undefined ? diff(before[key], after[key]) : [after[key]]
    if (node) (patch ??= {})[key] = node
  }
  for (const key of Object.keys(before)) if (before[key] !== undefined && after[key] === undefined) (patch ??= {})[key] = []
  return patch
}

/** Apply a patch without changing the original. Untouched parts are shared with it. */
export function apply(target, patch, depth = 0) {
  if (Array.isArray(patch)) return patch[0]
  if (!plain(patch) || typeof target !== 'object' || target === null || depth > 24) return target
  const list = Array.isArray(target)
  let next = target
  for (const key of Object.keys(patch)) {
    if (unsafe.has(key)) continue
    const node = patch[key], old = Object.hasOwn(target, key) ? target[key] : undefined
    if (list && (old === undefined || !Array.isArray(node) || typeof node[0] !== 'number')) continue
    if (old === undefined && !Array.isArray(node)) continue
    const value = apply(old, node, depth + 1)
    if (value === old) continue
    if (next === target) next = list ? [...target] : { ...target }
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next
}
