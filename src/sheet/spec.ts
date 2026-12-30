// The character sheet: drawings of one character from several sides, with notes on what a model has to get right.
import type { Reference, Vec } from '../project'

/** The whole figure from one side. `from` is where the camera stands, for a model that faces +Z. */
export const views = [
  { id: 'front', name: 'Front', from: [0, 0, 1] },
  { id: 'left', name: 'Side, facing left', from: [1, 0, 0] },
  { id: 'back', name: 'Back', from: [0, 0, -1] },
  { id: 'right', name: 'Side, facing right', from: [-1, 0, 0] },
] as const satisfies readonly { id: string, name: string, from: Vec }[]
export const closeups = [{ id: 'face', name: 'Face' }, { id: 'hair', name: 'Hair' }, { id: 'outfit', name: 'Outfit' }] as const
export type View = typeof views[number]['id']
export type Slot = View | typeof closeups[number]['id']
export const slots: readonly { id: Slot, name: string }[] = [...views, ...closeups]
export const nameOf = (slot: Slot) => slots.find(({ id }) => id === slot)!.name
export const isView = (slot: Slot) => views.some(({ id }) => id === slot)

/** x and y go from 0 to 1 across the picture. */
export type Note = { x: number, y: number, text: string }
export type SheetPicture = Reference & { notes: Note[], /** Drawn by an AI or made up, so it only suggests what the character looks like there. */ guess?: boolean }
export type Pictures = Partial<Record<Slot, SheetPicture>>
export type Sheet = { pictures: Pictures, prompt?: string, /** What makes the character recognizable. */ keep: string,
  /** How the model looked from each side when the person chose to compare with it later. */ before?: Partial<Record<View, string>> }
export const emptySheet: Sheet = { pictures: {}, keep: '' }
export const most = { notes: 20, note: 300, keep: 1000, prompt: 1000 }

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
export function validSheet(sheet: unknown, validPicture: (picture: unknown) => boolean): sheet is Sheet {
  if (!plain(sheet) || typeof sheet.keep !== 'string' || sheet.keep.length > most.keep || !plain(sheet.pictures)) return false
  if (sheet.prompt !== undefined && (typeof sheet.prompt !== 'string' || sheet.prompt.length > most.prompt)) return false
  if (sheet.before !== undefined && (!plain(sheet.before) || !Object.entries(sheet.before).every(([side, image]) => isView(side as Slot) && validPicture({ image, name: '', width: 1, height: 1 })))) return false
  const share = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1
  return Object.entries(sheet.pictures).every(([slot, picture]) => slots.some(({ id }) => id === slot) && validPicture(picture) && plain(picture)
    && (picture.guess === undefined || typeof picture.guess === 'boolean') && Array.isArray(picture.notes) && picture.notes.length <= most.notes
    && picture.notes.every(note => plain(note) && share(note.x) && share(note.y) && typeof note.text === 'string' && note.text.length <= most.note))
}

/** The sides that a turnaround usually shows, from left to right. */
export function arrangement(count: number): View[] {
  return count === 2 ? ['front', 'back'] : count === 3 ? ['front', 'left', 'back'] : ['front', 'left', 'back', 'right']
}

/** Words for an image generator that draws the sides which are missing. */
export function viewsPrompt(sheet: Sheet) {
  const { keep } = sheet
  return 'Draw a turnaround of the character in the attached picture: front, side facing left, back, and side facing right, next to each other from left to right with clear space between them. '
    + 'The same character in all four, standing straight with the arms slightly away from the body. Same height and scale, with the feet on one line and everything in frame. '
    + 'Keep the face, proportions, hairstyle, layers of clothing, colors and number of accessories from the picture. Anything worn on one side stays on that side of the character. '
    + (keep.trim() ? `Keep in particular: ${keep.trim().replace(/\s+/g, ' ')} ` : '') + 'Plain light gray background, soft even light, no text.'
}

/** What to paste into an agent's chat. */
export const buildRequest = 'Turn my drawing into a 3D character. My pictures and notes are in the character sheet of the studio. Call get_workflow with character_from_drawing and follow it.'
export function fixRequest(found: { view: View, score?: number, hints: string[] }[]) {
  return ['Bring the character in the studio closer to my drawings. Call get_workflow with character_from_drawing and start at the step about checking. The studio measured these differences:',
    ...found.map(({ view, score, hints }) => `- ${nameOf(view)}: ${score === undefined ? 'the outline could not be measured' : `the outline matches ${score}%`}.${hints.map(hint => ' ' + hint).join('')}`)].join('\n')
}
