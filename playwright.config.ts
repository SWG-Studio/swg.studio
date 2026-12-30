import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
import { chromium } from 'playwright'

const channel = process.env.STUDIO_BROWSER || (existsSync(chromium.executablePath()) ? 'chromium'
  : process.platform === 'win32' ? 'msedge' : 'chrome')
export default defineConfig({
  testDir: './tests',
  timeout: 60000,
  workers: 1,
  retries: 0,
  use: { baseURL: 'http://3d.localhost:5189',
    // Tests open the editor directly. tests/start.spec.ts covers the first launch.
    storageState: { cookies: [], origins: [{ origin: 'http://3d.localhost:5189', localStorage: [{ name: 'swgstudio-welcomed', value: '1' }] }] },
    channel, viewport: { width:1440, height:900 }, screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 5189 --strictPort',
    url: 'http://127.0.0.1:5189',
    timeout: 90000,
  },
})
