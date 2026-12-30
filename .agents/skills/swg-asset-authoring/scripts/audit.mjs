#!/usr/bin/env node
// Read-only, from the SWG Studio project root with dependencies installed.
import { openAsBlob, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
const [patch, ...inputs] = process.argv.slice(2)
if (!patch || patch === '--help') {
  console.log('node audit.mjs PATCH.tre [base.cfg | archive.tre ...]')
  process.exit(patch ? 0 : 2)
}
const { readTre, treFile, trePath, treCrc } = await import(pathToFileURL(resolve('src/tre.ts')).href)
const base = new Set(), local = new Map(), failures = [], unresolved = [], refs = new Set()
const archives = new Set()
for (const input of inputs) {
  if (!/\.cfg$/i.test(input)) archives.add(resolve(input))
  else for (const line of readFileSync(input, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*searchTree_\d+_\d+\s*=\s*"?([^"#;]+?\.tre)"?\s*(?:[#;].*)?$/i)
    if (m) archives.add(resolve(dirname(input), m[1].replaceAll('\\','/')))
  }
}
archives.delete(resolve(patch))
for (const file of archives) {
  const tre = await readTre(await openAsBlob(file), {skipDigests:true})
  for (const e of tre.entries) if (e.length) base.add(trePath(e.path))
}
const blob = await openAsBlob(patch)
const tre = await readTre(blob)
const digest = createHash('sha256')
for await (const chunk of blob.stream()) digest.update(chunk)
if (!tre.entries.length) failures.push('empty archive')
for (const e of tre.entries) {
  const p = trePath(e.path)
  if (local.has(p) || treCrc(p) !== e.crc || !e.length) failures.push('duplicate, invalid or empty entry '+p)
  const bytes = Buffer.from(await treFile(tre,e))
  if (bytes.length !== e.length) failures.push('wrong size '+p)
  local.set(p,bytes)
}
const kinds = {mgn:'SKMG', lmg:'MLOD', sat:'SMAT', cdf:'CLDF'}
const pattern = /(?:appearance|shader|effect|texture|texturerenderer|palette|clientdata)[\\/][a-z0-9_.\\/ -]+?\.(?:mgn|lmg|sat|skt|lat|ans|apt|lod|msh|cmp|pob|sht|eft|dds|trt|pal|cdf)\x00/gi
const counts = {}
for (const [p,b] of local) {
  const ext = p.split('.').at(-1)
  counts[ext]=(counts[ext]??0)+1
  if (ext==='dds' && (b.length<128 || b.toString('ascii',0,4)!=='DDS ' || !b.readUInt32LE(12) || !b.readUInt32LE(16))) failures.push('bad DDS header '+p)
  if (kinds[ext] && (b.length<12 || b.toString('ascii',0,4)!=='FORM' || b.toString('ascii',8,12)!==kinds[ext] || b.readUInt32BE(4)+8!==b.length)) failures.push('check FORM type or length '+p)
  if (!/^(appearance|shader|clientdata|texturerenderer|object)\//.test(p)) continue
  for (const m of b.toString('latin1').matchAll(pattern)) {
    const target=trePath(m[0].slice(0,-1))
    refs.add(target)
    if (!local.has(target) && !base.has(target)) unresolved.push({from:p,target})
  }
}
const report={sha256:digest.digest('hex'),entries:local.size,counts,baseArchives:archives.size,
  references:refs.size,overrides:[...local.keys()].filter(k=>base.has(k)),
  failures,unresolved}
console.log(JSON.stringify(report,null,2))
if (failures.length || unresolved.length) process.exitCode=1
