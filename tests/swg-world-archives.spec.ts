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

test('SWG Tools reuses a saved World Builder folder and planet from before the rename',async({page,baseURL})=>{
  const world=baseURL!.replace('3d.localhost','world.localhost')
  // Seed the old database on the workspace origin before the app opens storage.
  await page.route('**/seed.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}))
  await page.goto(world+'/seed.html')
  await page.evaluate(()=>new Promise<void>((resolve,reject)=>{
    const request=indexedDB.open('SWG Studio-World',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('folders')
      .put({folder:{name:'client',directories:new Map()},planet:'Rori'},'last')
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{request.result.close();resolve()}
  }))
  await page.goto(world)
  await expect(page.getByRole('button',{name:'Reselect client'})).toBeVisible()
  await expect(page.getByLabel('World planet')).toHaveValue('Rori')
  expect(await page.evaluate(async()=> (await indexedDB.databases()).map(db=>db.name))).not.toContain('SWG Tools-World')
})

test('reselect a folder in browsers without persistent handles and reuse the saved index',async({page,baseURL},info)=>{
  const folder=info.outputPath('client')
  await mkdir(folder,{recursive:true})
  await archive(join(folder,'base.tre'),{'snapshot/naboo.ws':world('tower')})
  await page.addInitScript(()=>Object.defineProperty(window,'showDirectoryPicker',{value:undefined}))
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  await page.getByLabel('World game folder').setInputFiles(folder)
  await page.getByRole('button',{name:'Open Naboo'}).click()
  await expect(page.getByRole('button',{name:'Save .ws'})).toBeEnabled()
  await page.reload()
  await expect(page.getByLabel('World planet')).toHaveValue('Naboo')
  expect(await page.evaluate(async()=> (await indexedDB.databases()).map(db=>db.name))).toContain('SWG Tools-World')
  await page.evaluate(()=>{
    const slice=File.prototype.slice
    File.prototype.slice=function(start,end,type){
      if(!start)throw Error('Unexpected directory read')
      return slice.call(this,start,end,type)
    }
  })
  const picking=page.waitForEvent('filechooser')
  await page.getByRole('button',{name:'Reselect client'}).click()
  await (await picking).setFiles(folder)
  await expect(page.locator('.tree button')).toHaveText([/tower/])
})

test('remember the game folder and last planet, detect new patches and forget the folder',async({page,baseURL})=>{
  // Use a real, serializable directory handle in the isolated browser origin.
  await page.addInitScript(()=>{
    Object.defineProperty(window,'showDirectoryPicker',{value:async()=>{
      const root=await navigator.storage.getDirectory()
      return root.getDirectoryHandle('client')
    }})
    const slice=File.prototype.slice
    File.prototype.slice=function(start,end,type){
      if(!start&&this.name.endsWith('.tre'))document.documentElement.dataset.treHeader=this.name
      return slice.call(this,start,end,type)
    }
  })
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  async function install(name:string,entries:Record<string,Uint8Array>){
    const {blob}=await buildTre(entries)
    await page.evaluate(async({name,bytes})=>{
      const root=await navigator.storage.getDirectory()
      const folder=await root.getDirectoryHandle('client',{create:true})
      const file=await folder.getFileHandle(name,{create:true})
      const stream=await file.createWritable()
      await stream.write(new Uint8Array(bytes))
      await stream.close()
    },{name,bytes:Array.from(new Uint8Array(await blob.arrayBuffer()))})
  }
  await install('data_other_00.tre',{'snapshot/naboo.ws':world('tower'),'snapshot/rori.ws':world('outpost')})
  await page.getByRole('button',{name:'Scan game folder'}).click()
  await page.getByRole('button',{name:'Open Naboo'}).click()
  const planet=page.getByLabel('World planet'),objects=page.locator('.tree button')
  await expect(objects).toHaveText([/tower/])
  await expect(page.locator('html')).toHaveAttribute('data-tre-header','data_other_00.tre')
  await planet.selectOption('Rori')
  await expect(objects).toHaveText([/outpost/])
  await expect(planet).toBeEnabled()
  await page.reload()
  await expect(objects).toHaveText([/outpost/])
  await expect(planet).toHaveValue('Rori')
  expect(await page.locator('html').getAttribute('data-tre-header')).toBeNull()
  await install('patch_14_00.tre',{'snapshot/rori.ws':world('settlement')})
  await page.reload()
  await expect(objects).toHaveText([/settlement/])
  await install('patch_14_00.tre',{'snapshot/rori.ws':world('another_outpost')})
  await page.reload()
  await expect(objects).toHaveText([/another outpost/])
  await page.evaluate(async()=>{
    const client=await (await navigator.storage.getDirectory()).getDirectoryHandle('client')
    await client.removeEntry('patch_14_00.tre')
  })
  await page.reload()
  await expect(objects).toHaveText([/outpost/])
  expect(await page.locator('html').getAttribute('data-tre-header')).toBeNull()
  await install('data_other_00.tre',{'snapshot/naboo.ws':world('tower')})
  await page.reload()
  await expect(page.getByRole('dialog',{name:'World snapshots'})).toContainText('Rori is unavailable')
  await page.getByRole('button',{name:'Open Naboo'}).click()
  await expect(page.getByRole('button',{name:'Save .ws'})).toBeEnabled()

  // Only an explicit click should trigger a new read permission request.
  await page.addInitScript(()=>{
    Object.defineProperties(FileSystemDirectoryHandle.prototype,{
      queryPermission:{value:async()=>'prompt'},
      requestPermission:{value:async()=>{
        document.documentElement.dataset.asked='yes'
        return navigator.userActivation.isActive?'granted':'denied'
      }}
    })
  })
  await page.reload()
  const reconnect=page.getByRole('button',{name:'Reconnect to Naboo'})
  await expect(reconnect).toBeVisible()
  expect(await page.locator('html').getAttribute('data-asked')).toBeNull()
  await reconnect.click()
  await expect(objects).toHaveText([/tower/])
  await expect(page.locator('html')).toHaveAttribute('data-asked','yes')
  await page.getByRole('button',{name:'Find snapshots'}).click()
  const forget=page.getByRole('button',{name:'Forget folder'})
  await forget.click()
  await expect(forget).toBeHidden()
  await page.reload()
  await expect(page.getByRole('button',{name:'Start empty'})).toBeEnabled()
  await expect(objects).toHaveCount(0)
})
