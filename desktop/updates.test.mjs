import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { configuration, artifact } from './package.mjs'

test('unsigned builds cannot offer automatic installation', () => {
  assert.equal(configuration({}, '1.0.0').bundle.createUpdaterArtifacts, false)
  assert.throws(() => configuration({ TAURI_SIGNING_PUBLIC_KEY: 'x' }, '1.0.0'))
  assert.throws(() => configuration({ TAURI_SIGNING_PRIVATE_KEY: 'x' }, '1.0.0'))
  assert.throws(() => configuration({}, '../path'))
})
test('desktop architectures have separate release names', () => {
  const product = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).productName
  const tauri = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
  assert.equal(tauri.productName, product)
  const names = [
    artifact(product, 'win32', 'x64'), artifact(product, 'linux', 'x64'),
    artifact(product, 'darwin', 'x64'), artifact(product, 'darwin', 'arm64'),
  ].map(([, , file]) => file)
  assert.deepEqual(names, [
    'SWG-Tools-Windows.exe', 'SWG-Tools-Linux.AppImage',
    'SWG-Tools-Mac-Intel.dmg', 'SWG-Tools-Mac-Apple-Silicon.dmg',
  ])
})
