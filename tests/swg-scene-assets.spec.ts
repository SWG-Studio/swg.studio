import {test,expect} from '@playwright/test'
import {describe,results} from '../src/sceneCatalog'

test('search matches names, category aliases, paths and independent color words',()=>{
  const shirt=describe('object/tangible/wearables/shirt/shared_casual_shirt.iff','Casual Shirt')
  const red=describe('appearance/red_field_shirt.sat')
  const weapon=describe('appearance/wp_rifle_laser.apt')
  const house=describe('object/building/shared_small_house.iff')
  const assets=[shirt,red,weapon,house,describe('texture/shared_shirt.dds')]
  expect(results(assets,'rifle','Weapon').hits).toEqual([weapon])
  expect(results(assets,'weapons').hits).toEqual([weapon])
  expect(results(assets,'small','Building').hits).toEqual([house])
  expect(results(assets,'shirt casual','Clothing').hits).toEqual([shirt])
  expect(results(assets,shirt.id).hits[0]).toEqual(shirt)
  const colors=results(assets,'red shirt').hits
  expect(colors[0]).toEqual(red)
  expect(colors[1].name).toBe('Casual Shirt · red tint')
  expect(colors[1].original).toBe(shirt.id)
  expect(results(assets,'shirt','Resource').hits[0].placeable).toBe(false)
})

test('catalog pagination can reach the final item',()=>{
  const assets=Array.from({length:81},(_,i)=>describe('appearance/house_'+i+'.apt'))
  expect(results(assets,'house','All',80)).toEqual({total:81,hits:[assets[80]]})
})

for(const workspace of ['scene','world','home']){
  test('private agent discovers only tools for '+workspace,async({page,baseURL})=>{
    await page.route('**/assetviewer/scene/**',r=>r.abort())
    await page.goto(baseURL!.replace('3d.localhost',workspace==='home'?'localhost':workspace+'.localhost'))
    await page.getByRole('button',{name:'Connect Agent'}).click()
    await page.waitForFunction(()=>Boolean(document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')?.value))
    // Keep the invite and command URLs inside the page, including on test failures.
    const info=await page.evaluate(async()=>{
      const url=document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')!.value
      const reply=await fetch(url,{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})})
      const data=await reply.json()
      const status=await (await fetch(url+'/get_scene')).json()
      return {tools:data.result.tools.map((t:{name:string})=>t.name),workspace:status.workspace}
    })
    await page.getByRole('button',{name:/Disconnect and retire/}).first().click()
    await expect(page.getByRole('dialog')).toBeHidden()
    expect(info.workspace).toBe(workspace==='scene'?'Game scenes':workspace)
    expect(info.tools).toContain('get_scene')
    for(const name of ['place_asset','select_objects','group_objects','ungroup_objects','snap_to_grid','snap_to_terrain','export_scene'])
      expect(info.tools.includes(name)).toBe(workspace!=='home')
    expect(info.tools.includes('search_world')).toBe(workspace==='world')
    expect(info.tools).not.toContain('import_model')
  })
}
