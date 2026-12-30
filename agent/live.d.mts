import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
export function createLive(): ((request: IncomingMessage, response: ServerResponse) => boolean) & {
  upgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean
}
