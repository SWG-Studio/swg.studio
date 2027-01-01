import {test,expect} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {chunk,form,ints,floats,strings} from '../src/swg'
import {terrainFile,type Brush} from '../src/terrainEdit'
import {readTre,treFile} from '../src/tre'

function fixture(){
  const family=chunk('SFAM',ints(7),strings(['Cliff','rock']),new Uint8Array([120,90,88]),floats([4,1]),ints(1),strings(['cliff']),floats([1]))
  const rectangle=form('BREC',form('0003',chunk('DATA',floats([-8,-4,8,4]),ints(0,0,1,0),floats([5,4]),strings(['water']))))
  const layers=form('LYRS',form('LAYR',form('0003',rectangle)))
  const generator=form('TGEN',form('0000',form('SGRP',form('0006',family)),layers))
  return form('PTAT',form('0014',chunk('DATA',strings(['terrain/test.trn']),floats([16384,8]),ints(2,0),floats([0,4]),strings([''])),
    generator,chunk('TEST',ints(1234))))
}
const brush:Brush={mode:'raise',amount:8,radius:24,family:7,feather:.5}
test('terrain writing preserves the source, native layer operations and trailing blocks',()=>{
  const original=fixture()
  let terrain=terrainFile(original)
  expect(terrain.tables[1].level).toBe(5)
  terrain=terrainFile(terrain.water(1,10))
  terrain=terrainFile(terrain.water(0,2,true))
  expect(terrain.tables[0]).toMatchObject({shader:'water',enabled:true,level:2})
  expect(terrain.tables[1].level).toBe(10)
  for(const [mode,operation] of [['raise',1],['lower',2],['flatten',0]] as const){
    const next=terrain.stroke({...brush,mode},[[50,-100]])
    const b=Buffer.from(next)
    const index=b.lastIndexOf('AHCN')
    const offset=b.indexOf('DATA',b.indexOf('DATA',index)+4)+8
    expect(b.readInt32LE(offset)).toBe(operation)
    expect(b.readFloatLE(offset+4)).toBe(8)
    terrain=terrainFile(next)
  }
  const painted=terrain.stroke({...brush,mode:'paint'},[[1,2],[3,4]])
  expect(terrainFile(painted).paints).toHaveLength(2)
  expect(painted.slice(-12)).toEqual(original.slice(-12))
  expect(original).toEqual(fixture())
  expect(()=>terrain.stroke({...brush,mode:'paint',family:999},[[0,0]])).toThrow(/family/)
  expect(()=>terrainFile(original.slice(0,-1))).toThrow()
})

test('terrain brush, agent edits, history and terrain-only TRE round trip',async({page,baseURL})=>{
  await page.route('**/assetviewer/scene/**',route=>route.abort())
  await page.route('**/assetviewer/scene/pkg/world_reader.js*',route=>route.fulfill({contentType:'text/javascript',body:`
    export default async function init(){}
    export function heights(bytes,x,z,r,c){const a=new Float32Array((c+1)**2);a[(a.length-1)/2]=9;return a}
  `}))
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  await page.getByLabel('World files').setInputFiles({name:'naboo.trn',mimeType:'application/octet-stream',buffer:Buffer.from(fixture())})
  await expect(page.getByText(/0 edited layers/)).toBeVisible()
  await page.getByRole('button',{name:'Connect Agent'}).click()
  await page.waitForFunction(()=>Boolean(document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')?.value))
  await page.getByRole('button',{name:'Close',exact:true}).click()
  const invoke=(name:string,args:Record<string,unknown>={})=>page.evaluate(async({name,args})=>{
    const link=document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')!.value
    const res=await fetch(link+'/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args)})
    const data=await res.json()
    if(!res.ok)throw Error(data.error)
    return data
  },{name,args})
  const point={east:0,north:0}
  expect((await invoke('sample_height',point)).height).toBe(9)
  await page.getByLabel('Terrain brush surface').click()
  expect((await invoke('get_terrain')).layers).toBe(1)
  await invoke('undo')
  expect((await invoke('get_terrain')).layers).toBe(0)
  await invoke('redo')
  for(const mode of ['lower','flatten','smooth'])
    await invoke('sculpt_terrain',{...point,mode,radius:12,amount:2})
  await invoke('paint_texture',{...point,family:7,radius:10})
  await invoke('set_water_level',{table:1,level:12})
  const saving=page.waitForEvent('download')
  await page.getByText('Save .trn',{exact:true}).click()
  const file=await readFile(await (await saving).path())
  const result=terrainFile(file)
  expect(result.edits).toBeGreaterThan(5)
  expect(result.tables[1].level).toBe(12)
  expect(result.paints[0].family).toBe(7)
  const patch=page.waitForEvent('download')
  await invoke('export_terrain',{format:'tre'})
  const bytes=await readFile(await (await patch).path())
  const tre=await readTre(new Blob([new Uint8Array(bytes)]))
  expect(tre.entries.map(x=>x.path)).toEqual(['terrain/naboo.trn'])
  expect(Buffer.from(await treFile(tre,tre.entries[0]))).toEqual(file)
  page.once('dialog',d=>d.accept())
  await page.getByLabel('World files').setInputFiles({name:'edited.tre',mimeType:'application/octet-stream',buffer:bytes})
  await expect(page.getByRole('button',{name:'Undo',exact:true})).toBeDisabled()
  await expect.poll(async()=> (await invoke('get_scene')).busy).toBe('')
  expect((await invoke('get_scene')).error).toBe('')
  expect((await invoke('get_terrain')).layers).toEqual(result.edits)
})
