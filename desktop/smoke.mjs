// Exercise a hidden WebView, the actual bundled editor and Rust IPC.
// Use a disposable identifier so a test can never edit a user's autosave.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { prepare } from './prepare.mjs'

const { identifier } = JSON.parse(readFileSync('src-tauri/tauri.conf.json'))
if (!process.argv.includes('--built')) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', 'build'], { stdio: 'inherit' })
}
await prepare()
const env = { ...process.env, TAURI_CONFIG: JSON.stringify({ identifier: identifier + '.smoke' }) }
execFileSync('cargo', ['run', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', '--features', 'desktop-smoke'], { stdio: 'inherit', env })
