import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configuration, artifact } from './package.mjs'

test('unsigned builds cannot offer automatic installation', () => {
  assert.equal(configuration({}, '1.0.0').bundle.createUpdaterArtifacts, false)
  assert.throws(() => configuration({ TAURI_SIGNING_PUBLIC_KEY: 'x' }, '1.0.0'))
  assert.throws(() => configuration({ TAURI_SIGNING_PRIVATE_KEY: 'x' }, '1.0.0'))
  assert.throws(() => configuration({}, '../path'))
})
test('desktop architectures have separate release names', () => {
  const names = ['SWG Studio'].flatMap(name => [
    artifact(name, 'win32', 'x64'), artifact(name, 'linux', 'x64'),
    artifact(name, 'darwin', 'x64'), artifact(name, 'darwin', 'arm64'),
  ].map(([, , file]) => file))
  assert.equal(new Set(names).size, 4)
  assert.ok(names.includes('SWG-Studio-Windows.exe'))
  assert.ok(names.includes('SWG-Studio-Mac-Apple-Silicon.dmg'))
})
