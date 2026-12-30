// Loaded by the editor window before the app. Send binary data over Tauri IPC
// so the WebView never needs cross-origin access to local HTTP services.
;(() => {
  if (window !== window.top) return
  const encode = new TextEncoder()
  const decode = new TextDecoder()
  async function request(meta, body) {
    if (body !== undefined && !(body instanceof ArrayBuffer)) throw new Error('Invalid request.')
    const info = encode.encode(JSON.stringify(meta) + '\n')
    const bytes = new Uint8Array(info.length + (body?.byteLength ?? 0))
    bytes.set(info)
    if (body) bytes.set(new Uint8Array(body), info.length)
    const reply = new Uint8Array(await window.__TAURI_INTERNALS__.invoke('service_request', bytes.buffer))
    const end = reply.indexOf(10)
    if (end < 0) throw new Error('Invalid service reply.')
    const answer = JSON.parse(decode.decode(reply.subarray(0, end)))
    if (answer.error) throw new Error(answer.error)
    return { ...answer, body: reply.buffer.slice(end + 1) }
  }
  window.agentHost = Object.freeze({
    async start() {
      try {
        const { base } = await request({ service: 'start' })
        return { base }
      } catch (error) {
        return { error: typeof error === 'string' ? error : error?.message || 'The agent connection could not start.' }
      }
    },
    async post(action, { headers, body, signal }) {
      signal?.throwIfAborted()
      const data = body instanceof Blob ? await body.arrayBuffer() : encode.encode(body).buffer
      const result = await request({ service: 'editor', action, headers }, data)
      signal?.throwIfAborted()
      return new Response(result.body, { status: result.status, headers: { 'Content-Type': result.type } })
    },
  })
})()
