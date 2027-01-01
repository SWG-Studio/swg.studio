// The stdio side of the Claude Desktop extension. It answers the handshake itself, so the
// extension loads even while the editor is closed, and forwards tool calls to the link.
import { createInterface } from 'node:readline'
import { answer } from './mcp.mjs'

const link = process.env.SWG_TOOLS_LINK ?? process.env.SWG_STUDIO_LINK
const client = 'Claude Desktop'

async function call(name, args) {
  let response
  try {
    response = await fetch(link, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, clientInfo: { name: client } } }),
    })
  } catch { throw new Error('SWG Tools is not open. Ask the user to open it, then try again.') }
  const { result, error } = await response.json()
  if (error || typeof error === 'string') throw new Error(error.message ?? error)
  if (result.isError) throw new Error(result.content[0].text)
  return result.structuredContent ?? { png: result.content[0].data }
}

createInterface({ input: process.stdin }).on('line', async line => {
  if (!line.trim()) return
  let message
  try { message = JSON.parse(line) } catch { return }
  const { reply } = await answer(message, call)
  if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
})
