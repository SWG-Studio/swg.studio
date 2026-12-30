import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { prepare } from './prepare.mjs'

test('staging filters build products and replaces obsolete platform resources', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-prepare-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const resource = path => join(root, 'src-tauri/resources', path)
  async function write(path, mode = 0o644) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'fixture', { mode })
  }
  await write(resource('camera/obsolete'))
  await write(resource('kinect/obsolete'))
  await write(resource('services/stale'))
  await prepare({ root, services: folder => write(join(folder, 'runtime')) })
  assert.deepEqual(await readdir(resource('')), ['services'])
  assert.deepEqual(await readdir(resource('services')), ['runtime'])
})
