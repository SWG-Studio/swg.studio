import { defineConfig } from '@playwright/test'
import editor from '../playwright.config'

// Test the running production image. Do not launch the normal Vite preview server.
const port = Number(process.env.SWG_CONTAINER_PORT || '8080')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid SWG_CONTAINER_PORT')
export default defineConfig({
  testDir: '../tests',
  testMatch: ['**/npc-*.spec.ts', '**/swg*.spec.ts', '**/container.spec.ts'],
  // GitHub runners draw WebGL on the CPU, and their speed varies by more than two times between runs.
  timeout: 180000,
  expect: { timeout: 20000 },
  reporter: 'list',
  workers: 1,
  metadata: { container: true },
  outputDir: '../proof/coolify-check/results',
  use: { ...editor.use, baseURL: 'http://3d.localhost:' + port,
    storageState: { cookies: [], origins: [{ origin: 'http://3d.localhost:' + port, localStorage: [{ name: 'swgstudio-welcomed', value: '1' }] }] } },
})
