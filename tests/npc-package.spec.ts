import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as T from 'three'
import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { ascii, chunk, form, ints } from '../src/swg'
import { characterFiles, npcReferenceFiles, type GameCharacter } from '../src/swgCharacter'
import { buildTre, readTre, treCrc, treFile } from '../src/tre'
import { npcPackage, registryPath, validateNpc } from '../src/npc/package'
import { nativeReskin } from '../src/npc/reskin'
import { outfitCdf } from '../src/npc/outfit'
import { indexTreFiles } from '../src/npc/treLibrary'
import { encodeDds } from '../src/dds'

const stem = 'npc_test', title = 'Áva'
const source = 'appearance/protocol_droid.sat'
const cdf = 'clientdata/npc/client_shared_npc_dressed_stormtrooper_m.cdf'
const native = () => npcReferenceFiles(stem, title, source)
const registry = (path: string) => form('CSTB', form('0000', chunk('DATA', ints(1)), chunk('CRCT', ints(treCrc(path))),
  chunk('STRT', ints(0)), chunk('STNG', ascii(path + '\0'))))

test('a native NPC keeps the installed SAT and adds one unique template to a copy of the client table', async () => {
  const existing = 'object/mobile/shared_mobile.iff', crcTable = registry(existing)
  expect(treCrc(source)).toBe(111430021) // from the PRE-CU client TOC
  const out = await npcPackage(stem, title, native(), { crcTable })
  const zip = unzipSync(out.archive)
  expect(Object.keys(zip).sort()).toEqual(['Install-Npc.ps1', 'README.txt', 'VALIDATION.txt', out.treName])
  expect(zip[out.treName]).toEqual(new Uint8Array(await out.tre.arrayBuffer()))
  expect(out.report).toContain(source)
  const tre = await readTre(out.tre)
  expect(tre.entries).toHaveLength(3)
  const table = Buffer.from(await treFile(tre, tre.entries.find(e => e.path === registryPath)!))
  expect(table.readUInt32LE(32)).toBe(2)
  const names = [existing, out.template].sort((a,b)=>treCrc(a)-treCrc(b))
  names.forEach((name, i) => {
    expect(table.readUInt32LE(44 + i * 4)).toBe(treCrc(name))
    const start = 76 + table.readUInt32LE(60 + i * 4)
    expect(table.toString('ascii', start, table.indexOf(0,start))).toBe(name)
  })
  expect(crcTable).toEqual(registry(existing))
  await expect(npcPackage(stem, title, native(), { crcTable: table })).rejects.toThrow(/already registered/)
  await expect(npcPackage(stem, title, native(), { crcTable: ascii('wrong') })).rejects.toThrow()
  await expect(npcPackage(stem, title, native(), { crcTable: registry('object/server/mobile.iff') })).rejects.toThrow(/base shared mobile/)
  expect(() => npcReferenceFiles('../oops', title, source)).toThrow()
  expect(() => npcReferenceFiles(stem, title, 'appearance/../other.sat')).toThrow()
  const filtered = await readTre(out.tre, { skipDigests: true, filter: path => path.endsWith('.stf') })
  expect(filtered.entries).toHaveLength(1)
  expect(filtered.entries[0].md5).toBeUndefined()
  await expect(buildTre({}, filtered)).rejects.toThrow(/filtered/)
})

test('a dressed native NPC references its installed outfit in the template and kit report', async () => {
  const sat = 'appearance/hum_m.sat', files = npcReferenceFiles(stem, title, sat, cdf)
  const out = await npcPackage(stem, title, files)
  const archive = await readTre(out.tre)
  expect(archive.entries).toHaveLength(2)
  const object = Buffer.from(await treFile(archive, archive.entries.find(e => e.path === out.template)!))
  expect(object.includes('clientDataFile\0\x01' + cdf + '\0')).toBe(true)
  expect(Buffer.from(unzipSync(out.archive)['VALIDATION.txt']).toString()).toContain(cdf)
  expect(Buffer.from(native()[out.template]).includes('clientDataFile\0\0XXXX')).toBe(true)
  for (const invalid of ['', 'object/not.cdf', 'clientdata/npc/../x.cdf', cdf + '\0other', cdf + '.exe']) {
    expect(() => npcReferenceFiles(stem, title, sat, invalid)).toThrow(/clientdata/)
  }
  object.write('../', object.indexOf(cdf))
  expect(() => validateNpc(stem, { ...files, [out.template]:object })).toThrow(/clientdata/)
})

test('native outfits bundle only the named CDF and require each original garment in the linked library', async () => {
  const outfit = 'clientdata/npc/studio_' + stem + '.cdf', sat = 'appearance/hum_m.sat'
  const shirt = 'appearance/mesh/shirt_s04_m.lmg', trousers = 'appearance/mesh/pants_s01_m_l0.mgn'
  const reference = npcReferenceFiles(stem, title, sat, outfit)
  const files = { ...reference, [outfit]:outfitCdf([shirt,trousers]) }
  const installed = new Set([shirt,trousers,sat])
  expect(validateNpc(stem, files, installed)).toContain(trousers)
  const bundle = await npcPackage(stem, title, files)
  expect(bundle.report).toContain('Included outfit: ' + outfit)
  expect(bundle.report).toContain(shirt)
  const archive = await readTre(bundle.tre)
  expect(archive.entries).toHaveLength(3)
  expect(await treFile(archive, archive.entries.find(e=>e.path===outfit)!)).toEqual(files[outfit])
  expect(()=>validateNpc(stem, reference)).toThrow(/Missing NPC file/)
  expect(()=>validateNpc(stem, files, new Set([...installed,outfit]))).toThrow(/already exists/)
  for(const path of installed) {
    const missing = new Set(installed)
    missing.delete(path)
    expect(()=>validateNpc(stem,files,missing)).toThrow(path)
  }
  expect(()=>validateNpc(stem,npcReferenceFiles(stem,title,sat,cdf),installed)).toThrow(cdf)
  const wear = (path:string)=>form('WEAR',chunk('MESH',ascii(path+'\0')))
  for (const items of [[],[wear('../shirt.lmg')],[wear(shirt+'\0'+trousers)],[wear(shirt),wear(shirt)],
    [form('WEAR',chunk('WCSI',ints(3)))],Array(33).fill(wear(shirt))]) {
    const invalid = form('CLDF',form('0000',...items))
    expect(()=>validateNpc(stem,{...reference,[outfit]:invalid})).toThrow(/outfit CDF/)
  }
  expect(()=>validateNpc(stem,{...files,'clientdata/npc/extra.cdf':files[outfit]})).toThrow()
})

test('the generated character validates references, texture levels and joint weights', async () => {
  const character: GameCharacter = {
    height: 1,
    joints: [{ name:'root', parent:-1, position:new T.Vector3(), rotation:new T.Quaternion() }],
    motions: ['idle','walk','run'].map((id,i) => ({ id, loop:true, frames:1, speed:i, positions:[new Float32Array(6)],
      rotations:[new Float32Array([0,0,0,1,0,0,0,1])] })),
    surfaces: [{ name:'body', cutout:false, indices:[0,1,2], positions:[0,0,0,1,0,0,0,1,0], normals:[0,0,1,0,0,1,0,0,1],
      joints:Array(12).fill(0), weights:[1,0,0,0,1,0,0,0,1,0,0,0], uvs:[0,0,1,0,0,1], material:new T.MeshStandardMaterial(),
      image:[4,2,1].map(width=>({width,height:width,data:new Uint8ClampedArray(width*width*4).fill(255)})) }],
  }
  const files=characterFiles(character,stem,title)
  const out=await npcPackage(stem,title,files)
  expect(out.report).toContain('Held poses')
  expect(out.report).toContain('No registry included')
  expect(out.report).toContain('effect/a_simple.eft')
  const texture='texture/'+stem+'.dds'
  expect(()=>validateNpc(stem,{...files,[texture]:files[texture].slice(0,-1)})).toThrow(/mip chain/)
  const broken={...files}
  delete broken[texture]
  expect(()=>validateNpc(stem,broken)).toThrow(/Missing NPC file/)
  character.surfaces[0].weights[0]=.25
  expect(()=>validateNpc(stem,characterFiles(character,stem,title))).toThrow(/unnormalized/)
})

test('a DDS variant clones only linked LODs and preserves every unrelated native chunk', async () => {
  const mesh='appearance/mesh/example.lmg', lod='appearance/mesh/example_l0.mgn', other='appearance/mesh/example_l1.mgn'
  const shader='shader/custom.sht', original='texture/image.dds', untouched='shader/other.sht'
  const images=[4,2,1].map(width=>({width,height:width,data:new Uint8ClampedArray(width*width*4).fill(255)}))
  const dds=encodeDds(images,true), replacement=dds.slice()
  replacement.fill(88,128)
  const name=(s:string)=>chunk('NAME',ascii(s+'\0'))
  const material=(path:string)=>form('CSHD', form('0001',form('SSHT',form('0000',
    form('TXMS',form('TXM ',form('0001',chunk('DATA',ascii('NIAM')),name(path)))),name('effect/original.eft'))),
    form('TFAC',chunk('PAL ',ascii('palette/skin.pal')))))
  const mgn=(path:string)=>form('SKMG',form('0004',chunk('INFO',ints(0,0,0,0,0,0,0,1)),
    form('BLTS',chunk('DATA',new Uint8Array([9,7,5,3]))),form('PSDT',name(path))))
  const files={
    [cdf]:form('CLDF',form('0000',form('WEAR',chunk('MESH',ascii(mesh+'\0'))))),
    [source]:form('SMAT',form('0003',chunk('INFO',ints(1)),chunk('MSGN',ascii(mesh+'\0')),chunk('SKTI',ascii('appearance/skeleton/base.skt\0\0')))),
    [mesh]:form('MLOD',form('0000',chunk('INFO',new Uint8Array([2,0])),name(lod),name(other))),
    [lod]:mgn(shader),[other]:mgn(untouched),[shader]:material(original),[untouched]:material('texture/other.dds'),
    [original]:dds,'texture/other.dds':dds,'texture/unlinked.dds':dds,
  }
  const library=await indexTreFiles([new File([(await buildTre(files)).blob],'local.tre')])
  const cloned=await nativeReskin(stem,title,source,library,original,replacement)
  const dressed=await nativeReskin(stem,title,source,library,original,replacement,cdf)
  expect(validateNpc(stem,dressed,library)).toContain(cdf)
  expect(()=>validateNpc(stem,dressed,{has:p=>p!==other})).toThrow(other)
  expect((await npcPackage(stem,title,dressed)).report).toContain(cdf)
  expect(Object.keys(dressed)).toEqual(Object.keys(cloned))
  await expect(nativeReskin(stem,title,source,library,original,replacement,'clientdata/missing.cdf')).rejects.toThrow(/Missing installed/)
  expect(Object.keys(cloned)).toHaveLength(7)
  expect(Object.keys(cloned).some(path=>library.has(path))).toBe(false)
  expect(cloned['texture/npc_test_skin.dds']).toEqual(replacement)
  expect(cloned['shader/npc_test_skin_1.sht']).toEqual(material('texture/npc_test_skin.dds'))
  expect(cloned['appearance/mesh/npc_test_skin_2.mgn']).toEqual(mgn('shader/npc_test_skin_1.sht'))
  expect(await library.read(original)).toEqual(dds)
  expect((await npcPackage(stem,title,cloned)).report).toContain(other)
  const broken={...cloned}
  delete broken['shader/npc_test_skin_1.sht']
  expect(()=>validateNpc(stem,broken)).toThrow(/Missing cloned asset/)
  await expect(nativeReskin(stem,title,source,library,original,encodeDds(images,false))).rejects.toThrow(/Match/)
  await expect(nativeReskin(stem,title,source,library,'texture/unlinked.dds',replacement)).rejects.toThrow(/not linked/)
  await expect(nativeReskin(stem,title,source,{...library,has:()=>true},original,replacement)).rejects.toThrow(/unique/)
})

test('the optional installer previews, refuses conflicts and restores the exact original bytes', async ({}, info) => {
  test.skip(process.platform !== 'win32', 'Windows client installer')
  const folder=info.outputPath('fictional-client'), bundle=info.outputPath('package')
  await mkdir(folder,{recursive:true})
  await mkdir(bundle,{recursive:true})
  const out=await npcPackage(stem,title,native())
  for(const [name,data] of Object.entries(unzipSync(out.archive)))await writeFile(join(bundle,name),data)
  const user=join(folder,'user.cfg'), tre=join(folder,out.treName), original=Buffer.from('# user settings\r\n[Client]\nexample=1')
  await writeFile(join(folder,'client.cfg'),'.include "precu_live.cfg"\n.include "user.cfg"\n')
  await writeFile(join(folder,'precu_live.cfg'),'[SharedFile]\n maxSearchPriority=50\n searchTree_00_50=precu_runtime.tre\n')
  await writeFile(user,original)
  const run=(...options:string[])=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',join(bundle,'Install-Npc.ps1'),'-ClientFolder',folder,...options],{stdio:'pipe'})
  await writeFile(user,'[SharedFile]\nsearchTOC_00_49=installed.toc\n')
  expect(()=>run()).toThrow()
  await writeFile(user,original)
  run('-WhatIf')
  expect(await readFile(user)).toEqual(original)
  await expect(readFile(tre)).rejects.toThrow()
  run()
  const installed=await readFile(user)
  expect(installed.toString()).toContain('searchTree_00_49='+out.treName)
  expect(await readFile(user+'.'+out.treName+'.bak')).toEqual(original)
  expect(await readFile(tre)).toEqual(Buffer.from(await out.tre.arrayBuffer()))
  expect(()=>run()).toThrow()
  await writeFile(tre,'other package')
  expect(()=>run('-Remove')).toThrow()
  expect(await readFile(user)).toEqual(installed)
  await writeFile(tre,Buffer.from(await out.tre.arrayBuffer()))
  await writeFile(user,Buffer.concat([installed,Buffer.from('# another mod')]))
  expect(()=>run('-Remove')).toThrow()
  await writeFile(user,installed)
  run('-Remove')
  expect(await readFile(user)).toEqual(original)
  await expect(readFile(tre)).rejects.toThrow()
})
