import {test,expect} from '@playwright/test'
import {mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chunk,floats,form,ints,strings} from '../src/swg'
import {buildTre} from '../src/tre'

function world(name:string){
  const node=chunk('DATA',ints(1,0,0,0),floats([1,0,0,0,0,0,0,128]),ints(0))
  return form('WSNP',form('0001',form('NODS',form('NODE',form('0000',node))),
    chunk('OTNL',ints(1),strings(['object/static/shared_'+name+'.iff']))))
}
async function archive(path:string,entries:Record<string,Uint8Array>){
  const {blob}=await buildTre(entries)
  await writeFile(path,new Uint8Array(await blob.arrayBuffer()))
  return path
}

test('find snapshot and companion TREs in one game folder, then edit and switch planets offline',async({page,baseURL},info)=>{
  const folder=info.outputPath('client')
  await mkdir(join(folder,'backup'),{recursive:true})
  await archive(join(folder,'backup','other.tre'),{'snapshot/lok.ws':world('backup')})
  await writeFile(join(folder,'broken.tre'),'invalid')
  await writeFile(join(folder,'settings.json'),'{}')
  await archive(join(folder,'data_other_00.tre'),{'snapshot/naboo.ws':world('base'),'snapshot/rori.ws':world('outpost')})
  await archive(join(folder,'patch_14_00.TRE'),{'snapshot/naboo.ws':world('tower')})
  const header=chunk('DATA',strings(['terrain/naboo.trn']),floats([16384,8]),ints(2,0),floats([0,4]),strings(['']))
  const generator=form('TGEN',form('0000',form('SGRP',form('0006')),form('LYRS')))
  await archive(join(folder,'ground.tre'),{'terrain/naboo.trn':form('PTAT',form('0014',header,generator))})
  await archive(join(folder,'maps.tre'),{'texture/ui_map_naboo.dds':ints(1)})

  await page.route('**/assetviewer/scene/**',r=>r.abort())
  await page.route('**/assetviewer/scene/pkg/world_reader.js*',r=>r.fulfill({contentType:'text/javascript',body:
    'export default async function init(){}; export function heights(){return new Float32Array(9)}'}))
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  await page.getByLabel('World game folder').setInputFiles(folder)
  const dialog=page.getByRole('dialog',{name:'World snapshots'})
  const naboo=dialog.getByRole('button',{name:'Open Naboo'})
  for(const file of ['patch_14_00.TRE','ground.tre','maps.tre'])await expect(naboo).toContainText(file)
  await expect(dialog.getByRole('button',{name:'Open Lok'})).toHaveCount(0)
  await naboo.click()
  const planet=page.getByLabel('World planet'),objects=page.locator('.tree button')
  await expect(planet).toHaveValue('Naboo')
  await expect(page.getByRole('button',{name:'Terrain',exact:true})).toBeEnabled()
  await objects.filter({hasText:'tower'}).click()
  await page.getByRole('button',{name:'Duplicate'}).click()
  await expect(objects).toHaveCount(2)
  page.once('dialog',d=>d.dismiss())
  await planet.selectOption('Rori')
  await expect(planet).toHaveValue('Naboo')
  await expect(objects).toHaveCount(2)
  page.once('dialog',d=>d.accept())
  await planet.selectOption('Rori')
  await expect(objects).toHaveText([/outpost/])
  await expect(page.getByRole('button',{name:'Terrain',exact:true})).toBeDisabled()
})

test('an empty patch entry hides the original snapshot even when selected first',async({page,baseURL},info)=>{
  const patch=await archive(info.outputPath('patch_14_00.tre'),{'snapshot/naboo.ws':new Uint8Array()})
  const base=await archive(info.outputPath('data_other_00.tre'),{'snapshot/naboo.ws':world('tower')})
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  await page.getByLabel('Snapshot archives').setInputFiles([patch,base])
  const dialog=page.getByRole('dialog',{name:'World snapshots'})
  await expect(dialog).toContainText('No snapshots found')
  await expect(dialog.getByRole('button',{name:'Open Naboo'})).toHaveCount(0)
  await dialog.getByRole('button',{name:'Close'}).click()
  await expect(page.getByRole('button',{name:'Start empty'})).toBeVisible()
})
