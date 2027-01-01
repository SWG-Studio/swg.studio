// What agents are asked to do and what they do, as entries for the editor's chat box.
export const update = 'share_update'
export const nudge = 'The people in the editor can’t see your user’s instructions yet. Call share_update with the instruction you are working on.'
const shown = ['id', 'kind', 'name', 'preset', 'motion', 'color', 'direction', 'workspace', 'channel', 'frame', 'look', 'focus', 'setup', 'move', 'target', 'program', 'axis']

/** The few arguments that help a person understand a call. */
export function brief(args) {
  return Object.fromEntries(shown.flatMap(key => ['string', 'number'].includes(typeof args[key]) ? [[key, typeof args[key] === 'string' ? args[key].slice(0, 80) : args[key]]] : []))
}
/** The chat entries in one share_update call. */
export function told(args) {
  return ['instruction', 'message'].flatMap(kind => typeof args[kind] === 'string' && args[kind].trim() ? [{ kind, text: args[kind].trim() }] : [])
}
