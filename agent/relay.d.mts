import type { IncomingMessage, ServerResponse } from 'node:http'
export function createRelay(options?: { loopback?: boolean }): (request: IncomingMessage, response: ServerResponse) => boolean
