import { test, expect } from '@playwright/test'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as T from 'three'
import { ascii, chunk, form, ints, strings } from '../src/swg'
import { Block } from '../src/swgImport'
import { swgMaterial } from '../src/swgCharacter'
import { indexTreFiles } from '../src/npc/treLibrary'
import { nativePaint } from '../src/npc/skeletalPaint'
import { validateNpc } from '../src/npc/validation'
import { paletteReferences } from '../src/npc/palette'
import { diffuseColor } from '../src/npc/nativeShader'
import { materialInfo } from '../src/npc/appearance'
import { decodeDds } from '../src/npc/dds'
import { write } from '../src/autorig/glb'
import { buildTre } from '../src/tre'
import type { Model, Project } from '../src/project'

const stem='painted_actor'
test('native paint clones the changed color map, shader and affected geometry while preserving the LOD table and opaque chunks',async()=>{
  const path='appearance/base.sat',group='appearance/mesh/body.lmg'
  const high='appearance/mesh/body_l0.mgn',low='appearance/mesh/body_l1.mgn',distant='appearance/mesh/body_l2.mgn'
  const shirt='shader/shirt.sht', shared='shader/shared.sht', map='texture/color.dds'
  const name=(path:string)=>chunk('NAME',strings([path]))
  const mgn=(shader:string)=>form('SKMG',form('0004',chunk('INFO',ints(0,0,0,0,0,0,0,1)),
    form('HPTS',chunk('STAT',ints(1,2,3))),form('BLTS',chunk('DATA',ints(42))),form('PSDT',name(shader))))
  const {dds,sht}=swgMaterial([4,2,1].map(width=>({width,height:width,data:new Uint8ClampedArray(width*width*4).fill(255)})),false,map)
  const files={
    [path]:form('SMAT',form('0003',chunk('INFO',ints(1)),chunk('MSGN',strings([group])),chunk('SKTI',ascii('appearance/skeleton/base.skt\0\0')))),
    [group]:form('MLOD',form('0000',chunk('INFO',new Uint8Array([3,0])),name(high),name(low),name(distant))),
    [high]:mgn(shirt),[low]:mgn(shirt),[distant]:mgn(shared),[shirt]:sht,[shared]:sht,[map]:dds,
  }
  const lib=await indexTreFiles([new File([(await buildTre(files)).blob],'my_client.tre')])
  const mesh=new T.SkinnedMesh(),mat=new T.MeshStandardMaterial()
  mesh.userData.swgShader=shirt
  const model={entries:[{object:mesh,id:'actor',slots:['mat']}],original:new Map([[mesh,mat]]),sourceMaterials:new Map([[mat,0]])} as unknown as Model
  const source={path,archive:'my_client.tre',paths:Object.keys(files),meshes:1,bones:1,textures:1,warnings:[]}
  const glb=write({nodes:[],meshes:[],scenes:[],accessors:[],bufferViews:[],buffers:[],materials:[{pbrMetallicRoughness:{metallicFactor:0}}]},[])
  const doc={assets:[{id:'actor',source:'data:model/gltf-binary;base64,'+Buffer.from(glb).toString('base64'),npcSource:source}],
    items:{actor:{}},materials:{mat:{name:'Color',color:'#2299cc',metalness:0,roughness:1}}} as unknown as Project
  const paint=()=>nativePaint(stem,'Actor',source,lib,model,doc)
  const result=await paint()
  expect(validateNpc(stem,result,lib)).toContain('Native material variant')
  const shader=Object.keys(result).find(key=>key.endsWith('.sht'))!
  // This fixture uses a_simple, which ignores MATL diffuse. Check the
  // actual texels the client samples and make sure the original stays white.
  expect(diffuseColor(result[shader]).getHexString()).toBe('ffffff')
  const tinted=materialInfo(new Block(result[shader]))!.path
  expect(tinted).not.toBe(map)
  const pixel=decodeDds(result[tinted]).rgba
  for(const [channel,expected] of [0x22,0x99,0xcc,255].entries())
    expect(Math.abs(pixel[channel]-expected)).toBeLessThanOrEqual(5)
  expect([...decodeDds(await lib.read(map)).rgba.slice(0,4)]).toEqual([255,255,255,255])
  const lod=Object.keys(result).find(key=>key.endsWith('.lmg'))!
  const levels=new Block(result[lod]).one('MLOD').one('0000').all('NAME').map(item=>item.text(0,-1))
  expect(levels[2]).toBe(distant)
  for(const file of levels.slice(0,2))expect(result[file]).toEqual(mgn(shader))
  expect(Object.keys(result).some(p=>lib.has(p))).toBe(false)
  expect(Object.keys(result)).toHaveLength(8)
  const broken={...result}
  delete broken[tinted]
  expect(()=>validateNpc(stem,broken,lib)).toThrow(tinted)
  doc.materials.mat.color='#ffffff'
  await expect(paint()).rejects.toThrow(/No changed/)
  doc.items.actor.swgShader=shared
  const swap=await paint()
  expect(Object.keys(swap).some(key=>key.endsWith('.sht'))).toBe(false)
  expect(Object.values(swap).filter(v=>new Block(v).text(8,12)==='SKMG')).toEqual([mgn(shared),mgn(shared)])
  doc.items.actor.swgShader='shader/missing.sht'
  await expect(paint()).rejects.toThrow(/Missing linked shader/)
  doc.materials.mat.metalness=.9
  await expect(paint()).rejects.toThrow(/Native materials support/)
  await expect(nativePaint(stem,'Actor',{...source,cdf:'clientdata/npc/other.cdf'},lib,model,doc)).rejects.toThrow(/base SAT/)
})

test('Rodian swatch edits preserve a native customization shader and base skeleton across detail levels',async({page})=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR to the local client.')
  test.setTimeout(160000)
  const archives=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p)).map(p=>resolve(dir!,p))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles(archives)
  await page.getByLabel('Search SWG files').fill('appearance/rod_m.sat')
  await button('Open in editor').click()
  await button('Edit NPC').click()
  await page.locator('.swg-events').filter({hasText:'Native palette'}).first().locator('summary').first().click()
  await page.getByText(/Native palette ·/).first().click()
  await page.getByRole('button',{name:/Palette color 12 /}).first().click()
  await button('Pack NPC').click()
  await page.getByRole('radio',{name:'New TRE'}).click()
  await page.getByLabel('Appearance',{exact:true}).selectOption('paint')
  await page.getByLabel('File name').fill(stem)
  const download=page.waitForEvent('download',{timeout:12000})
  await button('Save TRE').click()
  const bytes=await readFile(await (await download).path())
  const lib=await indexTreFiles([new File([new Uint8Array(bytes)],'painted.tre')])
  const files=Object.fromEntries(await Promise.all(lib.entries.map(async p=>[p,await lib.read(p)])))
  expect(validateNpc(stem,files)).toContain('Native material variant')
  expect(lib.entries.some(path=>/\.(skt|dds|ans)$/.test(path))).toBe(false)
  const shaders=lib.entries.filter(path=>path.endsWith('.sht'))
  expect(shaders.length).toBeGreaterThan(0)
  for(const path of shaders)expect(paletteReferences(new Block(files[path])).find(p=>p.main)?.index).toBe(12)
  expect(lib.entries.filter(p=>p.endsWith('.mgn')).length).toBeGreaterThan(1)
})
