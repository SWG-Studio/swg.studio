// The Model Context Protocol, without a transport. The relay serves it over HTTP and the
// Claude Desktop extension serves it over stdio. It speaks the stateless 2026-07-28
// revision and the earlier revisions that open with an initialize handshake.
import { workspaceGuide, prepare, workspaceTools } from './tools.mjs'

export const modern = '2026-07-28'
export const legacy = ['2025-11-25', '2025-06-18', '2025-03-26']
export const serverInfo = { name: 'swg-studio', title: 'SWG Studio', version: '1.0.0' }
const meta = 'io.modelcontextprotocol/'
const capabilities = { tools: {} }

export class ProtocolError extends Error {
  constructor(code, message, status = 200, data) {
    super(message)
    Object.assign(this, { code, status, data })
  }
}

export const protocolOf = message => message.params?._meta?.[meta + 'protocolVersion']
export function clientOf(message) {
  const info = message.params?._meta?.[meta + 'clientInfo'] ?? message.params?.clientInfo
  const name = info?.title || info?.name
  return typeof name === 'string' ? name : undefined
}

/** Turn an editor result into MCP content. */
export function content(result) {
  if (typeof result.png === 'string') {
    const { png, ...rest } = result, content = [{ type: 'image', data: png.replace(/^data:image\/png;base64,/, ''), mimeType: 'image/png' }]
    if (Object.keys(rest).length) content.push({ type: 'text', text: JSON.stringify(rest) })
    return { content, isError: false }
  }
  return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result, isError: false }
}

async function handle(message, call, workspace) {
  const tools=workspaceTools(workspace),instructions=workspaceGuide(workspace)
  const { method, params = {} } = message
  const version = protocolOf(message)
  if (version !== undefined && version !== modern) {
    throw new ProtocolError(-32022, 'Unsupported protocol version', 400, { supported: [modern, ...legacy], requested: version })
  }
  switch (method) {
    case 'initialize':
      return { protocolVersion: legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0], capabilities, serverInfo, instructions }
    case 'server/discover':
      return { supportedVersions: [modern, ...legacy], capabilities, instructions, ttlMs: 3600000, cacheScope: 'public' }
    case 'ping': return {}
    case 'tools/list': return { tools, ttlMs: 3600000, cacheScope: 'public' }
    case 'tools/call': {
      if (!tools.some(t => t.name === params.name)) throw new ProtocolError(-32602, 'Unknown tool: ' + params.name)
      try { return content(await call(params.name, prepare(params.name, params.arguments, workspace))) }
      catch (error) { return { content: [{ type: 'text', text: error.message }], isError: true } }
    }
    default: throw new ProtocolError(-32601, 'Method not found: ' + method, version ? 404 : 200)
  }
}

/** Answer one JSON-RPC message. Notifications have no reply. */
export async function answer(message, call, workspace) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { status: 400, reply: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send one JSON-RPC 2.0 request.' } } }
  }
  if (message.id === undefined) return { status: 202 }
  const { id } = message
  try {
    const result = await handle(message, call, workspace)
    if (protocolOf(message)) {
      result.resultType = 'complete'
      result._meta = { [meta + 'serverInfo']: serverInfo }
    }
    return { status: 200, reply: { jsonrpc: '2.0', id, result } }
  } catch (error) {
    const { code = -32603, status = 200, data } = error
    return { status, reply: { jsonrpc: '2.0', id, error: { code, message: error.message, data } } }
  }
}
