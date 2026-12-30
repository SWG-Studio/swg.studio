import type { Plugin } from 'vite'

// The rigging model comes from Hugging Face, once, when someone first uses Auto-rig.
const connections = "connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost data: blob: http://127.0.0.1:47831 http://127.0.0.1:47832 https://huggingface.co https://*.hf.co"

// A meta policy travels with both the static build and the embedded desktop editor.
// Keep tracking offline during development while allowing Vite hot reload.
export const studioPolicy: Plugin = {
  name: 'studio-content-security-policy',
  transformIndexHtml(_html, context) {
    return [{
      tag: 'meta',
      injectTo: 'head-prepend',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: context.server ? connections + ' ws://127.0.0.1:* ws://localhost:*' : [
          "default-src 'none'",
          "frame-src 'self'",
          "base-uri 'none'",
          "form-action 'none'",
          "script-src 'self' 'wasm-unsafe-eval'",
          "style-src 'self' 'unsafe-inline'",
          "font-src 'self' data:",
          "img-src 'self' data: blob:",
          "media-src 'self' blob:",
          "worker-src 'self' blob:",
          connections,
        ].join('; '),
      },
    }]
  },
}
