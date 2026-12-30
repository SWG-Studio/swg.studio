import { test, expect } from '@playwright/test'
import { readdir, readFile } from 'node:fs/promises'
import { openAsBlob } from 'node:fs'
import { resolve } from 'node:path'
import { ascii, chunk, form, ints, strings } from '../src/swg'
import { Block } from '../src/swgImport'
import { indexTreFiles } from '../src/npc/treLibrary'
import { nativeReskin } from '../src/npc/reskin'
import { nativeLinks, validateNpc } from '../src/npc/validation'
import { fixedDyes, applyDyes, paletteColors, paletteReferences } from '../src/npc/palette'
import { composeTexture, textureBlueprint, textureRenderers } from '../src/npc/textureRenderer'
import { encodeDds } from '../src/dds'
import { decodeDds } from '../src/npc/dds'
import { eyeMask, readEye, tintEye } from '../src/npc/eye'

test('static two-color wearables apply little-endian TFNS before discarding the alpha mask',()=>{
  const shader=new Block(form('SSHT',form('0000',chunk('NAME',strings(['effect/h_color2_specmap_bump.eft'])),
    form('TFNS',chunk('0000',ascii('BEUH'),new Uint8Array([32,57,98,255]),ascii('NIAM'),new Uint8Array([30,25,16,255]))))))
  const pixels=new Uint8Array([255,255,255,0,255,255,255,255,128,128,128,128])
  applyDyes(pixels,fixedDyes(shader)!)
  expect([...pixels]).toEqual([16,25,30,255,98,57,32,255,29,21,16,255])
})

test('neighboring skin colors stay close across compressed face blocks',()=>{
  const data=new Uint8ClampedArray(8*4*4)
  for(let i=0;i<32;i++)data.set([i%8<4?193:194,152,144,255],i*4)
  for(const alpha of [false,true]){
    const {rgba}=decodeDds(encodeDds([{width:8,height:4,data}],alpha))
    expect(Math.abs(rgba[12]-rgba[16])).toBeLessThanOrEqual(3)
    for(let i=0;i<data.length;i++)expect(Math.abs(rgba[i]-data[i])).toBeLessThanOrEqual(2)
  }
})

test('two-color eye shaders tint the iris while the opposite side of the alpha mask stays white',()=>{
  const pixels={width:2,height:1,rgba:new Uint8Array([255,255,255,0,255,255,255,255])}
  const primary=eyeMask(pixels,true,'#204060'), secondary=eyeMask(pixels,false,'#204060')
  expect(readEye(primary)).toEqual(primary)
  expect(readEye({...primary,width:4096})).toBeUndefined()
  expect([...tintEye(primary,'#204060').rgba]).toEqual([32,64,96,255,255,255,255,255])
  expect([...tintEye(secondary,'#ff2200').rgba]).toEqual([255,255,255,255,255,34,0,255])
})

test('renderer links follow their PSDT indices and retain the binary record after replacing the template name',()=>{
  const original='texturerenderer/test.trt', replacement='texturerenderer/other_name.trt'
  const surface=form('PSDT',chunk('NAME',strings(['shader/face.sht'])))
  const file=(index:number,path=original)=>form('SKMG',form('0004',chunk('INFO',ints(0,0,0,0,0,0,0,2)),surface,surface,
    form('TRTS',chunk('INFO',ints(1,1)),chunk('TRT ',strings([path]),ints(1,index),ascii('NIAM')))))
  const mesh=(index:number)=>new Block(file(index)).one('SKMG').one('0004')
  expect([...textureRenderers(mesh(1),2)]).toEqual([[1,original]])
  expect(()=>textureRenderers(mesh(2),2)).toThrow()
  const links=nativeLinks('appearance/mesh/part.mgn',file(1))
  expect(links.references).toContain(original)
  expect(links.rewrite(new Map([[original,replacement]]))).toEqual(file(1,replacement))
})

test('face composition keeps the base opaque, respects the layer rectangle and applies the palette once',async()=>{
  const tint={path:'palette/test.pal',variable:'index_color_skin'}
  const image=await composeTexture({width:2,height:1,textures:['base','brow'],layers:[
    {x:0,y:0,w:1,h:1,texture:'base',shader:'copy',tint},
    {x:.5,y:0,w:.5,h:1,texture:'brow',shader:'blend',tint:{...tint,variable:'brow'}}]},
  async texture=>({width:1,height:1,rgba:new Uint8Array(texture==='base'?[200,180,160,0]:[200,200,200,128])}),
  async t=>({...t,colors:[t.variable==='brow'?'#402010':'#804020'],index:0}))
  expect([...image.rgba]).toEqual([200,180,160,255,150,140,130,255])
  expect(image.skin.variable).toBe('index_color_skin')
})

test('client humanoid renderers resolve their layers and a face DDS updates both blueprint and fallback',async()=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR to the local client.')
  test.setTimeout(180000)
  const names=(await readdir(dir!)).filter(n=>/\.tre$/i.test(n))
  const lib=await indexTreFiles(await Promise.all(names.map(async name=>Object.assign(await openAsBlob(resolve(dir!,name)),{name}) as File)))
  const templates=lib.entries.filter(name=>/^texturerenderer\/\w+_face\w*\.trt$/.test(name))
  expect(templates).toContain('texturerenderer/hum_m_face.trt')
  for(const name of templates) {
    const recipe=textureBlueprint(new Block(await lib.read(name)))
    expect(recipe.layers[0].tint?.variable,name).toBe('index_color_skin')
    expect(recipe.layers.length).toBeGreaterThan(1)
    for(const layer of recipe.layers) {
      expect(lib.has(layer.texture),layer.texture).toBe(true)
      if(layer.tint)expect(lib.has(layer.tint.path),layer.tint.path).toBe(true)
    }
  }
  const stem='face_test',base='texture/hum_m_face.dds',output='texture/face_test_skin.dds'
  const original=await lib.read(base), replacement=original.slice()
  replacement[140]^=1
  const files=await nativeReskin(stem,'Face test','appearance/hum_m.sat',lib,base,replacement)
  expect(validateNpc(stem,files,lib)).toContain('Native texture variant')
  const renderer=Object.keys(files).find(p=>p.endsWith('.trt'))!
  expect(renderer).toMatch(/^texturerenderer\/face_test_skin_/)
  expect(textureBlueprint(new Block(files[renderer])).layers[0].texture).toBe(output)
  const links=Object.entries(files).filter(([p])=>p.endsWith('.mgn')).map(([p,data])=>nativeLinks(p,data).references)
  expect(links.filter(refs=>refs.includes(renderer))).toHaveLength(2)
  expect(Object.entries(files).some(([p,data])=>p.endsWith('.sht') && nativeLinks(p,data).references.includes(output))).toBe(true)
  expect(files[output][140]).toBe(replacement[140])
  expect((await lib.read(base))[140]).toBe(original[140])
})

test('human skin swatches affect the composed face and all native LOD palettes',async({page})=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR to the local client.')
  test.setTimeout(180000)
  const archives=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p)).map(p=>resolve(dir!,p))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles(archives)
  await page.getByLabel('Search SWG files').fill('appearance/hum_m.sat')
  await button('Open in editor').click()
  await button('Edit NPC').click()
  const face=page.locator('.swg-events').filter({hasText:'shader/hum_m_face.sht'}).first()
  await face.locator('summary').first().click()
  await face.getByText(/Native palette · index_color_skin/).click()
  await face.getByRole('button',{name:/Palette color 4 /}).click()
  const eye=page.locator('.swg-events').filter({hasText:'shader/hum_m_eye.sht'}).first()
  await eye.locator('summary').first().click()
  await eye.getByText(/Native palette · index_color_2/).click()
  await eye.getByRole('button',{name:/Palette color 2 /}).click()
  await button('Pack NPC').click()
  await page.getByRole('radio',{name:'New TRE'}).click()
  await expect(page.getByLabel('Appearance',{exact:true})).toHaveValue('paint')
  await page.getByLabel('File name').fill('human_paint')
  const download=page.waitForEvent('download',{timeout:30000})
  await button('Save TRE').click()
  const bytes=await readFile(await (await download).path())
  const lib=await indexTreFiles([new File([new Uint8Array(bytes)],'skin.tre')])
  const output=Object.fromEntries(await Promise.all(lib.entries.map(async path=>[path,await lib.read(path)])))
  expect(validateNpc('human_paint',output)).toContain('Native material variant')
  const shaders=lib.entries.filter(p=>p.endsWith('.sht'))
  expect(shaders.length).toBeGreaterThanOrEqual(6)
  let eyes=0
  for(const name of shaders) {
    const body=new Block(await lib.read(name))
    const factor=paletteReferences(body).find(p=>p.main)!
    const colors=paletteColors(new Block(await lib.read(factor.path)))
    expect(colors[0]).toBe(colors[factor.index])
    const table=body.one('CSHD').one('0001').one('SSHT').one('0000').one('TFNS').one('0000')
    const offset=table.text().indexOf('NIAM')
    expect(table.view.getUint32(offset+4,true)).toBe(parseInt('ff'+colors[0].slice(1),16))
    if(factor.variable==='index_color_2') {
      expect(factor.index).toBe(2)
      eyes++
      continue
    }
    expect(factor?.index).toBe(4)
    expect(factor?.variable).toBe('index_color_skin')
  }
  expect(eyes).toBe(1)
  const meshes=lib.entries.filter(p=>p.endsWith('.mgn'))
  const renderer=lib.entries.find(p=>p.endsWith('.trt'))!
  let nativeFaces=0
  for(const name of meshes)if(nativeLinks(name,await lib.read(name)).references.includes(renderer))nativeFaces++
  expect(nativeFaces).toBe(2)
  const layers=textureBlueprint(new Block(await lib.read(renderer))).layers
  const skin=layers.filter(l=>l.tint?.variable==='index_color_skin')
  expect(skin).toHaveLength(2)
  for(const layer of skin){
    const colors=paletteColors(new Block(await lib.read(layer.tint!.path)))
    expect(colors[0]).toBe(colors[4])
    expect(colors[0]).not.toBe(colors[3])
  }
  expect(lib.entries.some(path=>/\.(dds|skt|ans)$/.test(path))).toBe(false)
})
