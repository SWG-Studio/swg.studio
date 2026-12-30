import {test,expect,type Page} from '@playwright/test'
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

async function sandbox(page:Page,baseURL:string){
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
}

test('select a region, place a prop and export a render',async({page,baseURL})=>{
  await sandbox(page,baseURL!)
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
  await page.getByRole('button',{name:'Undo',exact:true}).click()
  await expect(page.getByText(/0 objects/)).toBeVisible()
})

test('edit, duplicate, undo and reopen a Scene Builder project',async({page,baseURL})=>{
  await sandbox(page,baseURL!)
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  const canvas=page.getByLabel('3D scene')
  await canvas.click()
  await canvas.click()
  await expect(page.getByRole('button',{name:'Move',exact:true})).toHaveAttribute('aria-pressed','true')
  await canvas.scrollIntoViewIfNeeded()
  const bounds=(await canvas.boundingBox())!
  const centerX=bounds.x+bounds.width/2,centerY=bounds.y+bounds.height/2
  await page.mouse.move(centerX,centerY-28)
  await page.mouse.down()
  await page.mouse.move(centerX,centerY-58,{steps:8})
  await page.mouse.up()
  await expect(page.getByLabel('position Up')).not.toHaveValue('0',{timeout:3000})
  for(const [key,value] of [['position East','7'],['rotation Y','45'],['scale X','2']]){
    const field=page.getByLabel(key,{exact:true})
    await field.fill(value)
    await field.press('Enter')
    await expect(field).toHaveValue(value)
  }
  await page.getByText('Duplicate',{exact:true}).click()
  await expect(page.getByLabel('position East')).toHaveValue('9')
  const download=page.waitForEvent('download')
  await page.getByText('Save scene .swgs').click()
  const file=await download
  expect(file.suggestedFilename()).toMatch(/\.swgs$/)
  const buffer=await readFile(await file.path())
  const project=JSON.parse(buffer.toString())
  expect(project.objects.map((o:{asset:string})=>o.asset)).toEqual(['kit/0','kit/0'])
  expect(project.objects[0].id).not.toBe(project.objects[1].id)
  expect(project.selection).toBe(project.objects[1].id)
  await page.getByText('Delete',{exact:true}).click()
  await expect(page.getByText(/1 object$/)).toBeVisible()
  await page.getByText('Undo',{exact:true}).click()
  await expect(page.getByText(/2 objects$/)).toBeVisible()
  await page.getByLabel('Placed objects').selectOption(project.objects[0].id)
  await expect(page.getByLabel('position East')).toHaveValue('7')
  page.once('dialog',d=>d.accept())
  await page.getByLabel('Scene project').setInputFiles({name:'test.swgs',mimeType:'application/json',buffer})
  await expect(page.getByLabel('position East')).toHaveValue('9')
  await expect(page.getByLabel('rotation Y')).toHaveValue('45')
  await expect(page.getByLabel('scale X')).toHaveValue('2')
  // A failed restore must preserve both the selected instance and its transform.
  project.objects[0].asset='glb:missing'
  page.once('dialog',d=>d.accept())
  await page.getByLabel('Scene project').setInputFiles({name:'missing.swgs',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project))})
  await expect(page.getByRole('alert')).toContainText('original GLB')
  await expect(page.getByLabel('position East')).toHaveValue('9')
  project.objects[1].id=project.objects[0].id
  await page.getByLabel('Scene project').setInputFiles({name:'invalid.swgs',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project))})
  await expect(page.getByRole('alert')).toContainText('duplicate ID')
  await expect(page.getByText(/2 objects$/)).toBeVisible()
  expect(errors).toEqual([])
})

test('agent controls the same placements and can round trip a scene',async({page,baseURL})=>{
  await sandbox(page,baseURL!)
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
  const {id}=await invoke('place_asset',{id:'kit/2',east:1,north:1})
  expect((await invoke('select_object',{id})).selection).toBe(id)
  await invoke('move_object',{id,position:[5,2,-3]})
  await invoke('rotate_object',{id,rotation:[10,90,0]})
  await invoke('scale_object',{id,scale:[2,2,1]})
  const copy=await invoke('duplicate_object',{id})
  expect(copy.position).toEqual([7,2,-3])
  const saved=await invoke('save_scene')
  expect(saved.filename).toMatch(/\.swgs$/)
  await invoke('delete_object',{id:copy.id})
  expect((await invoke('get_scene')).placements.length).toBe(1)
  await expect(invoke('open_scene',{project:saved.project})).rejects.toThrow(/replace/)
  await expect(invoke('scale_object',{id,scale:[0,1,2]})).rejects.toThrow(/scale/)
  await invoke('open_scene',{project:saved.project,replace:true})
  await expect.poll(async()=>(await invoke('get_scene')).placements).toEqual(JSON.parse(saved.project).objects)
  expect((await invoke('get_scene')).selection).toBe(copy.id)
  await expect(page.getByLabel('position East')).toHaveValue('7')
})

test('reopen a scene in a fresh tab with a renamed local GLB',async({page,context,baseURL})=>{
  const {write}=await import('../src/autorig/glb')
  const vertices=new Float32Array([-1,0,0,1,0,0,0,2,0])
  const buffer=Buffer.from(write({
    asset:{version:'2.0'},nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    scenes:[{nodes:[0]}],scene:0,buffers:[],bufferViews:[{buffer:0,byteLength:vertices.byteLength}],
    accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,0,0],max:[1,2,0]}]
  },[new Uint8Array(vertices.buffer)]))
  const glb={name:'triangle.glb',mimeType:'model/gltf-binary',buffer}
  await sandbox(page,baseURL!)
  await page.getByLabel('Add local GLB files').setInputFiles(glb)
  await expect(page.getByText('Selected · triangle.glb')).toBeVisible()
  await page.getByLabel('3D scene').click()
  const download=page.waitForEvent('download')
  await page.getByText('Save scene .swgs').click()
  const project=await readFile(await (await download).path())
  expect(JSON.parse(project.toString()).objects[0].asset).toMatch(/^glb:[0-9a-f]{64}$/)
  const next=await context.newPage()
  await sandbox(next,baseURL!)
  await next.getByLabel('Add local GLB files').setInputFiles({...glb,name:'renamed.glb'})
  await expect(next.getByText('Selected · renamed.glb')).toBeVisible()
  await next.getByLabel('Scene project').setInputFiles({name:'new.swgs',mimeType:'application/json',buffer:project})
  await expect(next.getByText(/1 object$/)).toBeVisible()
  await expect(next.getByLabel('Placed objects')).toHaveValue(JSON.parse(project.toString()).selection)
})
