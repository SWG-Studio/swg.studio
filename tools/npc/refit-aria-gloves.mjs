#!/usr/bin/env node
// Rebuild only the eight SGAP glove meshes. Source archives are read-only.
import { openAsBlob, writeFileSync } from 'node:fs'
import { createServer } from 'vite'
import { BufferGeometry, Float32BufferAttribute, SphereGeometry, TubeGeometry, CatmullRomCurve3 } from 'three'
import { fitGloveCuff } from './glove-cuff.mjs'

const [input, output, ...sources] = process.argv.slice(2)
if (!input || !output || !sources.length || ![input, output, ...sources].every(p => /\.tre$/i.test(p))) {
  console.error('Usage: node tools/npc/refit-aria-gloves.mjs SGAP.tre NEW.tre BASE.tre [more base TREs in priority order]')
  process.exit(2)
}

// Load the same TypeScript readers and writer as SWG Tools without a listener.
const vite = await createServer({
  configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true }
})
const { readTre, treFile, buildTre } = await vite.ssrLoadModule('/src/tre.ts')
const { Block } = await vite.ssrLoadModule('/src/swgImport.ts')
const { meshFile } = await vite.ssrLoadModule('/src/swgCharacter.ts')
const { form, chunk, strings } = await vite.ssrLoadModule('/src/swg.ts')
await vite.close()

const mesh = bytes => new Block(bytes).one('SKMG').one('0004')
const names = (m, tag) => m.one(tag).text().split('\0').filter(Boolean)
const material = name => 'shader/sgap_aria_trim_' + name + '.sht'

function cuffs(glove, arms, lod) {
  const pieces = [], joints = []
  function add(geometry, shader, skin) {
    const { position, normal, uv } = geometry.attributes
    const surface = {
      positions: Array.from(position.array), normals: Array.from(normal.array), uvs: Array.from(uv.array),
      joints: [], weights: []
    }
    for (let i = 0; i < position.count; i++) {
      const links = skin(i)
      for (let k = 0; k < 4; k++) {
        const [name, weight] = links[k] ?? [links[0][0], 0]
        let id = joints.findIndex(j => j.name === name)
        if (id < 0) id = joints.push({ name }) - 1
        surface.joints.push(id)
        surface.weights.push(weight)
      }
    }
    pieces.push({ surface, shader, indices: Array.from(geometry.index.array) })
  }

  // Height above the wrist seam and radial offset in metres. Close the rolled
  // edge against the skin, then taper to the exact boundary of the glove.
  const profile = lod < 2
    ? [[.04, -.001], [.04, .006], [.037, .008], [.034, .0065], [.009, .005], [.004, .0055], [0, .003], [0, 0]]
    : [[.037, -.002], [.037, .007], [0, .004], [0, 0]]
  for (const side of [-1, 1]) {
    const { columns, stud } = fitGloveCuff(glove, arms, side)
    const n = columns.length
    const vertices = [], uv = [], indices = []
    for (const [row, [height, padding]] of profile.entries()) {
      for (let i = 0; i <= n; i++) {
        const a = vertices.length
        vertices.push(columns[i % n](height, padding))
        uv.push(i / n, row / (profile.length - 1))
        if (i < n && row < profile.length - 1) indices.push(a, a+n+1, a+1, a+1, a+n+1, a+n+2)
      }
    }
    const band = new BufferGeometry()
    band.setAttribute('position', new Float32BufferAttribute(vertices.flatMap(v => v.point.toArray()), 3))
    band.setAttribute('uv', new Float32BufferAttribute(uv, 2))
    band.setIndex(side < 0 ? indices.reverse() : indices)
    band.computeVertexNormals()
    add(band, material('pilot'), i => vertices[i].skin)
    if (lod >= 2) continue

    const snap = columns[stud](.022, .006)
    const studGeometry = new SphereGeometry(1, 8, 6).scale(.0055, .0055, .004)
    add(studGeometry.translate(...snap.point.toArray()), material('steel'), () => snap.skin)
    if (lod !== 0) continue

    const edge = columns[(stud + 1) % n]
    const line = new CatmullRomCurve3([edge(.027, .006), edge(.012, .0055), edge(.004, .0055)].map(v => v.point))
    const piping = new TubeGeometry(line, 6, .0016, 5, false)
    add(piping, material(side > 0 ? 'planet' : 'ring'), i => edge(.027 - .023 * piping.attributes.uv.getX(i), 0).skin)
  }
  return mesh(meshFile(pieces, joints, names(glove, 'SKTM')[0], new Uint8Array()))
}

// Keep all donor positions, influences, occlusion zones and hardpoints.
// Appending rather than re-skinning keeps the native grip and finger joints.
function append(glove, trim, shader) {
  const info = glove.one('INFO'), extra = trim.one('INFO')
  const bones = names(glove, 'XFNM')
  const remap = names(trim, 'XFNM').map(name => {
    const id = bones.indexOf(name)
    return id >= 0 ? id : bones.push(name) - 1
  })
  const weights = trim.one('TWDT')
  for (let i = 0; i < weights.data.length; i += 8) weights.view.setInt32(i, remap[weights.int(i)], true)

  const surfaces = trim.all('PSDT').map(part => {
    for (const [tag, offset, start] of [['PIDX', info.int(16), 4], ['NIDX', info.int(24), 0]]) {
      const ids = part.one(tag)
      for (let i = start; i < ids.data.length; i += 4) ids.view.setInt32(i, ids.int(i) + offset, true)
    }
    return form('PSDT', part.data)
  })
  for (const offset of [16, 20, 24, 28]) info.view.setInt32(offset, info.int(offset) + extra.int(offset), true)
  info.view.setInt32(12, bones.length, true)
  const replacements = new Map([['XFNM', chunk('XFNM', strings(bones))]])
  for (const tag of ['POSN', 'NORM', 'TWDT', 'TWHD']) {
    replacements.set(tag, chunk(tag, glove.one(tag).data, trim.one(tag).data))
  }
  const original = glove.one('PSDT').one('NAME')
  const name = strings([shader])
  if (name.length !== original.data.length) throw Error('Unexpected glove material slot')
  original.data.set(name)
  const parts = []
  for (let i = 0; i < glove.data.length;) {
    const tag = glove.text(i, i + 4), end = i + 8 + glove.view.getUint32(i + 4)
    parts.push(replacements.get(tag) ?? glove.data.subarray(i, end))
    i = end
  }
  return form('SKMG', form('0004', ...parts, ...surfaces))
}

const archive = await readTre(await openAsBlob(input))
const index = new Map(archive.entries.map(e => [e.path, e]))
const donors = new Map()
for (const path of sources) {
  const tre = await readTre(await openAsBlob(path), {
    filter: p => /^appearance\/mesh\/(gloves_s06_[fm]|hum_[fm]_arms)_l[0-3]\.mgn$/.test(p)
  })
  for (const entry of tre.entries) {
    if (!donors.has(entry.path)) donors.set(entry.path, () => treFile(tre, entry))
  }
}

const updates = {}
for (const sex of ['f', 'm']) for (let lod = 0; lod < 4; lod++) {
  const path = name => 'appearance/mesh/' + name + '_l' + lod + '.mgn'
  const target = path('sgap_aria_gloves_' + sex)
  async function source(name) {
    const read = donors.get(path(name))
    if (!read) throw Error('Missing base mesh ' + path(name))
    return mesh(await read())
  }
  if (!index.has(target)) throw Error('Missing SGAP wardrobe mesh ' + target)
  const previous = mesh(await treFile(archive, index.get(target)))
  const shader = names(previous.all('PSDT')[0], 'NAME')[0]
  if (!shader.startsWith('shader/ag_gloves' + sex)) throw Error('Unexpected SGAP glove material')
  const glove = await source('gloves_s06_' + sex)
  const arms = await source('hum_' + sex + '_arms')
  if (names(glove, 'SKTM')[0] !== names(arms, 'SKTM')[0]) throw Error('Incompatible skeletons')
  updates[target] = append(glove, cuffs(glove, arms, lod), shader)
  for (const part of mesh(updates[target]).all('PSDT')) {
    const ref = names(part, 'NAME')[0]
    if (!index.has(ref)) throw Error('Missing material ' + ref)
  }
}

const { blob } = await buildTre(updates, archive)
const check = await readTre(blob)
if (check.entries.length !== index.size) throw Error('Unexpected change in archive size')
for (const entry of check.entries) {
  const expected = updates[entry.path] ?? await treFile(archive, index.get(entry.path))
  if (!Buffer.from(await treFile(check, entry)).equals(expected)) throw Error('Mismatch in ' + entry.path)
}
writeFileSync(output, new Uint8Array(await blob.arrayBuffer()), { flag: 'wx' })
console.log('Rebuilt eight glove meshes and verified all ' + index.size + ' entries.')
