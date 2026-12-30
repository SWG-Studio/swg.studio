/** An instruction from the agent's user, a message, or something the agent did. */
export type Entry = {
  id: string, at: number, by: string, agent?: boolean, kind: 'instruction' | 'message' | 'action', text?: string
  tool?: string, args?: Record<string, string | number>, state?: 'doing' | 'done' | 'failed', error?: string
}
export const update: string
export const nudge: string
export function brief(args: Record<string, unknown>): Record<string, string | number>
export function told(args: Record<string, unknown>): { kind: 'instruction' | 'message', text: string }[]
