import { cp, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin, type PreviewServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { studioPolicy } from './desktop/policy.ts'
import type { Server } from 'node:http'
import { createLive } from './agent/live.mjs'

// The development and preview servers answer agent and live links too, so there is nothing else to start.
function listen({ middlewares, httpServer }: Pick<ViteDevServer | PreviewServer, 'middlewares' | 'httpServer'>) {
  const live = createLive()
  // In development the editor's own modules come from the same folder as the agent's address.
  const source = /^\/agent\/[\w-]+\.mjs(\?|$)/
  middlewares.use((request, response, next) => { if (source.test(request.url ?? '') || !live(request, response)) next() })
  ;(httpServer as Server | null)?.on('upgrade', live.upgrade)
}
const agentRelay: Plugin = {
  name: 'studio-agent-relay',
  configureServer: listen,
  configurePreviewServer: listen,
}

const sceneProxy: Record<string, import('vite').ProxyOptions> = {
  '/assetviewer/scene/': {
    target: 'https://' + (process.env.SCENE_HOST || 'cuemu.galaxiesreborn.com'),
    changeOrigin: true,
    configure(proxy) {
      proxy.on('proxyReq', request => {
        for (const header of ['cookie','authorization','referer']) request.removeHeader(header)
      })
      proxy.on('proxyRes', response => { delete response.headers['set-cookie'] })
    }
  }
}
export default defineConfig({
  base: './',
  preview: { proxy: sceneProxy },
  server: {
    proxy: sceneProxy,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/*.sqlite*', '**/.git/**', '**/private/**', '**/proof/**'] },
    watch: { ignored: ['**/private/**','**/proof/**','**/release/**'] },
  },
  plugins: [react(), studioPolicy, agentRelay, {
    name: 'swg-client-resources',
    async writeBundle({ dir }) {
      if (!dir) return
      await mkdir(dir, { recursive: true })
      for (const entry of ['mark.svg', 'build', 'autorig', 'swgweb']) {
        const source = join('public', entry)
        if (!existsSync(source)) continue
        await cp(source, join(dir, entry), {
          recursive: true,
          filter: path => !/(?:npc-studio\.(?:js|json)|\.(?:tre|toc))$/i.test(path),
        })
      }
    },
  }],
  resolve: { alias: [{ find: /^three$/, replacement: 'three/webgpu' }] },
  build: {
    target: 'es2022',
    copyPublicDir: false,
    rolldownOptions: {
      output: {
        codeSplitting: { groups: [{ name: 'three', test: /node_modules[\\/]three[\\/]build/ }] },
      },
    },
  },
})
