import {test,expect,type Page} from '@playwright/test'
import {readFile} from 'node:fs/promises'

test('SWG Tools links to the live repository and three independent workspaces', async({page,baseURL})=>{
  const root=new URL(baseURL!)
  root.hostname='localhost'
  await page.goto(root.href)
  await expect(page).toHaveTitle('SWG Tools · Star Wars Galaxies')
  const banner=page.getByRole('img',{name:'SWG Tools'})
  await expect(banner).toBeVisible()
  await expect.poll(()=>banner.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0)
  const repo='https://github.com/SWG-Tools/swg.tools'
  for(const [name,path] of [['GitHub',''],['Agent guide','/blob/live/docs/agent.md'],['public-domain license','/blob/live/LICENSE'],['Contribute on GitHub','/pulls']]){
    await expect(page.getByRole('link',{name,exact:true})).toHaveAttribute('href',repo+path)
  }
  for(const [title,prefix] of [['World Builder','world'],['3D Studio','3d'],['Scene Builder','scene']]){
    await expect(page.getByRole('link',{name:new RegExp(title)})).toHaveAttribute('href',root.href.replace('localhost',prefix+'.localhost'))
  }
  await expect(page.getByRole('link',{name:/Add your tool/})).toHaveAttribute('href',repo+'/tree/live/tools/addons')
  await expect(page.getByRole('link',{name:/HD texture renderer/})).toHaveAttribute('href','https://github.com/SWG-Tools/hd-rerender')
  await page.getByRole('link',{name:/World Builder/}).click()
  await expect(page).toHaveTitle('World Builder · SWG Studio')
  await expect(page.getByLabel('Planet overview')).toBeVisible()
  await page.getByRole('button',{name:/Switch apps/}).click()
  const opened=page.waitForEvent('popup')
  await page.getByRole('link',{name:'SWG Tools'}).click()
  const launcher=await opened
  await expect(launcher).toHaveURL(root.href)
  await launcher.close()
  await page.goto(root.href)
  await page.setViewportSize({width:375,height:800})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(375)
})

test('SWG Tools launches the swg.studio workspaces and keeps legacy links',async({page,baseURL})=>{
  const preview=new URL(baseURL!)
  preview.hostname='127.0.0.1'
  // Serve the local build on the production hostnames without contacting the live site.
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url())
    if(!/^(?:(?:www|world|3d|scene|admin)\.)?swg\.(tools|studio)$/.test(url.hostname) ||
        url.pathname.startsWith('/assetviewer/'))return route.abort()
    await route.fulfill({response:await page.request.get(preview.origin+url.pathname+url.search)})
  })
  const home='https://swg.tools/'
  await page.goto('https://www.swg.tools/')
  await expect(page).toHaveURL(home)
  await page.goto('https://swg.studio/?source=bookmark#tools')
  await expect(page).toHaveURL(home+'?source=bookmark#tools')
  await expect(page).toHaveTitle('SWG Tools · Star Wars Galaxies')
  await expect(page.getByRole('heading',{name:'SWG Tools'}).locator('img')).toHaveJSProperty('naturalWidth',1983)
  const favicon=await page.locator('link[rel="icon"]').getAttribute('href')
  for(const [id,title] of [['world','World Builder'],['scene','Scene Builder'],['3d','3D Studio']]){
    const url='https://'+id+'.swg.studio/'
    const card=page.getByRole('link',{name:new RegExp(title)})
    await expect(card).toHaveAttribute('href',url)
    await card.click()
    await expect(page).toHaveURL(url)
    await expect(page).toHaveTitle(title+' · SWG Studio')
    await expect(page.locator('link[rel="icon"]')).not.toHaveAttribute('href',favicon!)
    const switcher=(id==='3d'?page.getByRole('dialog',{name:'SWG Tools'}):page).getByRole('button',{name:/Switch apps/})
    await switcher.click()
    const panel=page.getByRole('group',{name:'Switch apps'})
    await expect(panel.locator('[aria-current=page]')).toHaveText(title)
    await expect(panel.getByRole('link',{name:'SWG Tools'})).toHaveAttribute('href',home)
    for(const other of ['world','scene','3d'].filter(next=>next!==id)){
      await expect(panel.locator('a[href="https://'+other+'.swg.studio/"]')).toHaveAttribute('target','_blank')
    }
    await page.keyboard.press('ArrowDown')
    await expect(panel.getByRole('link').first()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(switcher).toBeFocused()
    if(id!=='3d')await page.goto(home)
  }
  await page.goto('https://world.swg.tools/?planet=naboo')
  await expect(page).toHaveURL('https://world.swg.studio/?planet=naboo')
  await page.getByRole('button',{name:'Live server'}).click()
  await expect(page.getByRole('link',{name:/Server admin/})).toHaveAttribute('href','https://admin.swg.studio/')
  await page.goto('https://admin.swg.tools/')
  await expect(page).toHaveURL('https://admin.swg.studio/')
  await expect(page).toHaveTitle('Server administration · SWG Tools')
  await expect(page.getByRole('link',{name:'SWG Tools'})).toHaveAttribute('href',home)
  await page.goto(home+'?rig=1#example')
  await expect(page).toHaveURL('https://3d.swg.studio/?rig=1#example')
})

test('launcher artwork respects reduced motion',async({page,baseURL})=>{
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.goto(baseURL!.replace('3d.localhost','localhost'))
  const elements=['.flyby','.mesh-cube','.diorama','.satellites']
  for(const selector of elements)await expect(page.locator(selector)).not.toHaveCSS('animation-name','none')
  await page.emulateMedia({reducedMotion:'reduce'})
  for(const selector of elements)await expect(page.locator(selector)).toHaveCSS('animation-name','none')
})

test('mobile 3D header keeps the project and switcher accessible',async({page,baseURL})=>{
  await page.goto(baseURL!)
  await page.getByRole('button',{name:'Close library'}).click()
  const header=page.getByRole('banner')
  const switcher=header.getByRole('button',{name:/Switch apps/})
  for(const width of [320,375,820,1440]){
    await page.setViewportSize({width,height:800})
    await switcher.click()
    const panel=header.getByRole('group',{name:'Switch apps'})
    await expect(panel).toBeInViewport({ratio:1})
    await header.locator('.project-name').click({trial:true})
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    const right=await header.locator('nav').evaluate(n=>n.getBoundingClientRect().right)
    expect(await header.locator('.project-name').evaluate(n=>n.getBoundingClientRect().x)).toBeGreaterThanOrEqual(right)
  }
})

test('game scenes use the viewer protocol and unload when leaving',async({page,baseURL})=>{
  await page.route('**/assetviewer/scene/viewer-scene.html*',route=>route.fulfill({
    contentType:'text/html',
    body:`<body data-state="ready"><canvas id="bevy-canvas"></canvas>
      <script>onmessage=e=>document.body.dataset.event=e.data.type+e.data.mode</script>`
  }))
  await page.goto(baseURL!.replace('3d.localhost','scene.localhost'))
  await expect(page).toHaveTitle('Scene Builder · SWG Studio')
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

async function sandbox(page:Page,baseURL:string,native=false){
  await page.route('**/assetviewer/scene/**',route=>route.abort())
  await page.goto(baseURL!.replace('3d.localhost','scene.localhost'))
  await page.getByText('Editable sandbox',{exact:true}).click()
  const {form,ints,chunk,strings,floats}=await import('../src/swg')
  const node=(id:number,parent:number,x:number,...children:Uint8Array[])=>form('NODE',form('0000',
    chunk('DATA',ints(id,parent,0,parent?1:0),floats([1,0,0,0,x,0,0,64]),ints(1234)),...children))
  const tree=node(21,0,0,node(22,21,2))
  const snapshot=form('WSNP',form('0001',native?form('NODS',tree,node(23,0,5),node(24,0,500)):form('NODS'),
    native?chunk('OTNL',ints(1),strings(['object/building/shared_house.iff'])):chunk('OTNL',ints(0))))
  const template=form('STAT',form('SHOT',form('0007',chunk('XXXX',strings(['appearanceFilename']),new Uint8Array([1]),strings(['original'])))))
  const module=`
    export default async function init(){}
    export const prepareMount=files=>({files,rows:[],policy:'Fixture'})
    export const planet_map=()=>({width:1,height:1,rgba:new Uint8Array(4),free(){}})
    export const object_links=()=>['-','','appearance/test.msh']
    export const mesh=()=>[{vertices:new Float32Array([-2,0,0,0,0,1,0,0, 2,0,0,0,0,1,1,0, 0,3,0,0,0,1,0,1]),
      indices:new Uint16Array([0,1,2]),shader:'',free(){}}]
    export class Reader{
      async mount(){return {}}
      async lookup(name){return {results:[{data:new Uint8Array(name.endsWith('.ws')?[${snapshot}]:[${template}])}]}}
      async world({position:[x,,z],offlinePlanet}){
        if(offlinePlanet!=='naboo'||Math.abs(x)>100||Math.abs(z)>100)throw Error('Wrong region')
        return {world:{origin:[-x,z],ground:0,heights:new Float32Array(257*257),images:[],models:[]}}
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
  const invoke=sceneAgent(page)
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
  await invoke('select_objects',{ids:[id,copy.id]})
  const {group}=await invoke('group_objects')
  expect(group).toBeTruthy()
  expect((await invoke('select_object',{id})).selectedIds).toEqual([copy.id,id])
  await invoke('rotate_object',{rotation:[10,180,0]})
  const turned=(await invoke('get_scene')).placements[1].position
  expect(turned[0]).toBeCloseTo(5)
  await invoke('undo')
  await invoke('scale_object',{scale:[4,4,2]})
  expect((await invoke('get_scene')).placements[1].position[0]).toBeCloseTo(9)
  await invoke('undo')
  await invoke('move_object',{position:[6.3,3,-3.2]})
  await invoke('snap_to_grid',{spacing:2})
  await invoke('snap_to_terrain')
  const multi=await invoke('save_scene')
  const data=JSON.parse(multi.project)
  expect(data.objects.map((o:any)=>o.position)).toEqual([[6,0,-4],[8,0,-4]])
  expect(data.gridSize).toBe(2)
  await invoke('duplicate_object')
  const rows=(await invoke('get_scene')).placements
  expect(rows[2].group).toEqual(rows[3].group)
  expect(rows[2].group).not.toBe(group)
  await invoke('delete_object')
  expect((await invoke('get_scene')).placements).toHaveLength(2)
  await invoke('open_scene',{project:multi.project,replace:true})
  await expect.poll(async()=>(await invoke('get_scene')).selectedIds).toEqual([copy.id,id])
  await expect(invoke('export_scene',{format:'snapshot'})).rejects.toThrow(/TRE patch/)
  const downloading=page.waitForEvent('download')
  const patch=await invoke('export_scene',{format:'tre'})
  expect(patch.staticProps).toBe(1)
  const {readTre,treFile}=await import('../src/tre')
  const tre=await readTre(new Blob([new Uint8Array(await readFile(await (await downloading).path()))]))
  const entry=tre.entries.find(e=>e.path==='snapshot/naboo.ws')!
  const ws=Buffer.from(await treFile(tre,entry))
  expect(ws.toString('ascii',8,12)).toBe('WSNP')
  expect(ws.readUInt32BE(28)).toBe(4+84*2)
  expect(ws.readInt32LE(68)).not.toBe(ws.readInt32LE(152))
  expect(ws.readFloatLE(100)).toBe(data.east+6)
  expect(ws.readFloatLE(108)).toBe(data.north-4)
  expect(ws.includes(tre.entries.find(e=>e.path.endsWith('.iff'))!.path)).toBe(true)
  await invoke('ungroup_objects')
  expect((await invoke('select_object',{id})).selectedIds).toEqual([id])
  await page.getByRole('button',{name:'Select all',exact:true}).click()
  await page.getByRole('button',{name:'Group',exact:true}).click()
  await page.getByRole('button',{name:'Clear selection'}).click()
  await page.getByLabel('Placed objects').selectOption(copy.id)
  await expect(page.locator('.scene-inspector summary')).toContainText('2 selected')
  await page.getByRole('button',{name:'Ungroup',exact:true}).click()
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

function sceneAgent(page:Page){
  return (name:string,args:Record<string,unknown>={})=>page.evaluate(async({name,args})=>{
    const link=document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')!.value
    const res=await fetch(link+'/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args)})
    const data=await res.json()
    if(!res.ok)throw Error(data.error)
    return data
  },{name,args})
}

test('snapshot edits round trip and preserve native hierarchy in both exports',async({page,baseURL})=>{
  await sandbox(page,baseURL!,true)
  await page.getByRole('button',{name:'Connect Agent'}).click()
  await page.waitForFunction(()=>Boolean(document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')?.value))
  await page.getByRole('button',{name:'Close',exact:true}).click()
  const invoke=sceneAgent(page)
  const initial=await invoke('get_scene')
  expect(initial.placements.map((o:any)=>o.snapshotId)).toEqual([21,23])
  await page.getByLabel('Placed objects').selectOption('ws-21')
  await expect(page.getByRole('button',{name:'Scale',exact:true})).toBeDisabled()
  await invoke('move_object',{position:[1,2,3]})
  await invoke('rotate_object',{rotation:[0,90,0]})
  const copy=await invoke('duplicate_object')
  expect(copy.snapshotId).toBe(21)
  await invoke('select_object',{id:'ws-23'})
  await invoke('delete_object')
  await invoke('undo')
  await page.getByRole('button',{name:'Delete',exact:true}).click()
  const saved=await invoke('save_scene')
  expect(JSON.parse(saved.project).removed).toEqual([23])
  await invoke('open_scene',{project:saved.project,replace:true})
  await expect.poll(async()=> (await invoke('get_scene')).busy).toBe('')
  expect((await invoke('get_scene')).placements).toEqual(JSON.parse(saved.project).objects)
  async function download(format:string){
    const pending=page.waitForEvent('download')
    expect(await invoke('export_scene',{format})).toMatchObject({modified:1,copies:1,deleted:1})
    return readFile(await (await pending).path())
  }
  const ws=await download('snapshot')
  const {readTre,treFile}=await import('../src/tre')
  const tre=await readTre(new Blob([new Uint8Array(await download('tre'))]))
  expect(Buffer.from(await treFile(tre,tre.entries[0]))).toEqual(ws)
  const pos=36+32
  expect(ws.readInt32LE(pos)).toBe(21)
  expect(ws.readFloatLE(pos+24)).toBeCloseTo(-Math.SQRT1_2)
  expect(ws.readFloatLE(pos+32)).toBe(initial.region.east+1)
  expect(ws.readUInt32LE(pos+48)).toBe(1234)
  expect(ws.readInt32LE(pos+84)).toBe(22)
  expect(ws.readInt32LE(pos+168)).toBe(24)
  const duplicate=pos+252
  expect(ws.readFloatLE(duplicate+32)).toBe(initial.region.east+3)
  expect(ws.readInt32LE(duplicate)).not.toBe(21)
  expect(ws.readInt32LE(duplicate+84)).not.toBe(22)
  expect(ws.readInt32LE(duplicate+88)).toBe(ws.readInt32LE(duplicate))
  await invoke('select_objects',{ids:['ws-21',copy.id]})
  await invoke('delete_object')
  expect((await invoke('get_scene')).placements).toEqual([])
  expect(await invoke('export_scene',{format:'snapshot'})).toMatchObject({deleted:2,placements:0})
})

test('World Builder edits, exports and reopens a whole planet through the agent and UI',async({page,baseURL})=>{
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  await page.getByRole('button',{name:'Start empty'}).click()
  await page.getByRole('button',{name:'Connect Agent'}).click()
  await page.waitForFunction(()=>Boolean(document.querySelector<HTMLInputElement>('[aria-label="Agent link"]')?.value))
  await page.getByRole('button',{name:'Close',exact:true}).click()
  const invoke=sceneAgent(page)
  const path='object/static/structure/shared_tower.iff'
  const {id}=await invoke('place_template',{path,position:[108,2,-83]})
  expect((await invoke('search_world',{query:'tower'})).hits[0].id).toEqual(id)
  await invoke('set_radius',{radius:74})
  await invoke('rotate_object',{rotation:[0,30,0]})
  await invoke('duplicate_object')
  await invoke('undo')
  await invoke('redo')
  expect((await invoke('get_scene')).objects).toBe(2)
  await page.getByRole('button',{name:'Delete',exact:true}).click()
  await expect(page.locator('.tree button')).toHaveCount(1)
  const saving=page.waitForEvent('download')
  await page.getByText('Save .ws',{exact:true}).click()
  const ws=await readFile(await (await saving).path())
  page.once('dialog',d=>d.accept())
  await page.getByLabel('World files').setInputFiles({name:'tatooine.ws',mimeType:'application/octet-stream',buffer:ws})
  await expect(page.locator('.world-status')).toContainText('tatooine.ws')
  await page.locator('.tree button').first().click()
  expect((await invoke('get_scene')).selected).toMatchObject({id,radius:74,position:[108,2,-83]})
  expect((await invoke('inspect_hierarchy')).children).toEqual([])
  const tre=page.waitForEvent('download')
  await invoke('export_scene',{format:'tre'})
  const {readTre,treFile}=await import('../src/tre')
  const patch=await readTre(new Blob([new Uint8Array(await readFile(await (await tre).path()))]))
  expect(Buffer.from(await treFile(patch,patch.entries[0]))).toEqual(ws)
  await page.getByRole('button',{name:'3D region'}).click()
  await expect.poll(async()=> (await invoke('get_scene')).workspace).toContain('3D region')
  await page.getByText('← Planet map').click()
  await expect.poll(async()=> (await invoke('get_scene')).objects).toBe(1)
})
