import {test,expect} from '@playwright/test'
import {readFile} from 'node:fs/promises'

test('studio host links to three independent workspaces', async({page,baseURL})=>{
  const root=new URL(baseURL!)
  root.hostname='localhost'
  await page.goto(root.href)
  for(const [title,prefix] of [['World Builder','world'],['3D Studio','3d'],['Scene Builder','scene']]){
    await expect(page.getByRole('link',{name:new RegExp(title)})).toHaveAttribute('href',root.href.replace('localhost',prefix+'.localhost'))
  }
  await expect(page.getByRole('link',{name:/Add your tool/})).toHaveAttribute('href','https://github.com/SWG-Studio/swg.studio/tree/live/tools/addons')
  await expect(page.getByRole('link',{name:/HD texture renderer/})).toHaveAttribute('href','https://github.com/SWG-Studio/hd-rerender')
  await page.getByRole('link',{name:/World Builder/}).click()
  await expect(page.getByText(/Core3/)).toBeVisible()
  await page.getByRole('link',{name:'SWG Studio'}).click()
  await page.setViewportSize({width:375,height:800})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(375)
})

test('game scenes use the viewer protocol and unload when leaving',async({page,baseURL})=>{
  await page.route('**/assetviewer/scene/viewer-scene.html*',route=>route.fulfill({
    contentType:'text/html',
    body:`<body data-state="ready"><canvas id="bevy-canvas"></canvas>
      <script>onmessage=e=>document.body.dataset.event=e.data.type+e.data.mode</script>`
  }))
  await page.goto(baseURL!.replace('3d.localhost','scene.localhost'))
  const frame=page.locator('iframe')
  await expect(frame).toHaveAttribute('src',/spot=theed/)
  await page.getByLabel('Render mode').selectOption('2')
  const body=page.frameLocator('iframe').locator('body')
  await expect(body).toHaveAttribute('data-event','viewer-mode2')
  await page.getByText('Reset view').click()
  await expect(body).toHaveAttribute('data-event','viewer-home2')
  await page.getByText(/Mos Eisley/).click()
  await expect(frame).toHaveAttribute('src',/spot=eisley&mode=2/)
  await page.getByText('Editable sandbox',{exact:true}).click()
  await expect(frame).toHaveCount(0)
})

test('select a region, place a prop and export a render',async({page,baseURL})=>{
  await page.route('**/assetviewer/scene/**',route=>route.abort())
  await page.goto(baseURL!.replace('3d.localhost','scene.localhost'))
  await page.getByText('Editable sandbox',{exact:true}).click()
  const module=`
    export default async function init(){}
    export const prepareMount=files=>({files,rows:[],policy:'Fixture'})
    export const planet_map=()=>({width:1,height:1,rgba:new Uint8Array(4),free(){}})
    export class Reader{
      async mount(){return {}}
      async lookup(){return {results:[{data:new Uint8Array()}]}}
      async world({position:[x,,z],offlinePlanet}){
        if(offlinePlanet!=='naboo'||Math.abs(x)>100||Math.abs(z)>100)throw Error('Wrong region')
        return {world:{origin:[-x,z],heights:new Float32Array(257*257),images:[],models:[]}}
      }
      close(){}
    }`
  await page.route('**/assetviewer/scene/**/*.js*',route=>route.fulfill({contentType:'text/javascript',body:module}))
  await expect(page.getByText('Load region')).toBeDisabled()
  await page.getByLabel('Local TREs').setInputFiles({name:'kit.tre',mimeType:'application/octet-stream',buffer:Buffer.from('test')})
  await expect(page.getByText('Fixture')).toBeVisible()
  await page.getByLabel('Planet').selectOption('Naboo')
  await page.getByLabel('Choose map location').click()
  await page.getByText('Load region').click()
  await expect(page.getByRole('button',{name:'Export PNG'})).toBeEnabled({timeout:15000})
  const search=page.getByRole('combobox',{name:'Search assets'})
  await page.getByLabel('Object category').selectOption('Kit')
  await search.fill('crate')
  await expect(page.getByRole('option',{name:/Crate/})).toBeVisible()
  await search.press('Enter')
  await expect(page.getByText('Selected · Crate')).toBeVisible()
  await page.getByLabel('3D scene').click()
  await expect(page.getByText(/1 objects?/)).toBeVisible()
  const widths=[]
  for (const option of ['0','1','2']){
    await page.getByLabel('Render mode').selectOption(option)
    const saving=page.waitForEvent('download')
    await page.getByText('Export PNG').click()
    const file=await saving
    expect(file.suggestedFilename()).toMatch(/^Naboo-.*\.png$/)
    const png=await readFile(await file.path())
    expect(png.length).toBeGreaterThan(10000)
    widths.push(png.readUInt32BE(16))
  }
  expect(widths).toEqual([widths[0],widths[0],2*widths[0]])
  await page.getByText('Undo placement').click()
  await expect(page.getByText(/0 objects/)).toBeVisible()
})
