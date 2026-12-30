import {test,expect} from '@playwright/test'
import {readdir} from 'node:fs/promises'
import {resolve as absolute} from 'node:path'
import {ascii,chunk,form,strings,ints,join,floats} from '../src/swg'
import {actions,readHierarchy,readTable,resolve,traversal} from '../src/npc/machine'
import {inspectFields,updateField} from '../src/npc/structured'
import {buildTre,readTre,treFile} from '../src/tre'
import {readFile} from 'node:fs/promises'

const small=(n:number)=>new Uint8Array([n,0])
const flag=(n:number)=>new Uint8Array([n])
const basic=(key:string,logical:string)=>chunk('ACTN',strings([key,logical]),small(0))
const hierarchy=form('ASHT',form('0002',form('STAT',chunk('INFO',strings(['root','idle'])),
  form('ACTS',chunk('INFO',small(1)),form('MVAC',basic('attack','strike'),basic('moving','swing'))),
  form('LNKS',chunk('INFO',small(1)),chunk('LINK',small(2),strings(['root','down']),flag(1),strings(['kneel']))),
  form('CHLD',chunk('INFO',small(1)),form('STAT',chunk('INFO',strings(['down','pose'])))))))
const proxy=(key:string)=>form('PXAT',form('0000',chunk('INFO',strings(['appearance/animation/'+key+'.ans']))))
const lat=form('LATT',form('0000',chunk('INFO',strings(['appearance/ash/test.ash']),small(1)),
  form('ANIM',chunk('INFO',strings(['idle'])),form('TSCL',form('0000',chunk('INFO',floats([1.5])),
    form('YWAT',form('0000',form('NONE',proxy('still')),form('YPOS',proxy('right')),form('YNEG',proxy('left')))))))))
test('native controller links, inherited action movement variants and selector rates',()=>{
  const states=readHierarchy(hierarchy),child=states.get('root/down')!
  expect(traversal(states.get('root')!,child)).toEqual(['kneel'])
  expect(traversal(child,states.get('root')!)).toEqual([])
  expect(actions(child,true).get('attack')?.logical).toBe('swing')
  expect(actions(child,false).get('attack')?.logical).toBe('strike')
  const t=readTable('example.lat',lat)
  expect(resolve(t,'idle',{turn:1,speed:0,direction:4,variables:{}})).toMatchObject({rate:1.5,path:'appearance/animation/right.ans'})
  expect(()=>readHierarchy(hierarchy.slice(0,-1))).toThrow()
})

test('editing nested native fields fixes lengths without changing unrelated bytes',()=>{
  for(const [data,match,replacement] of [
    [ascii('<task id="42" type="Nothing"/>'),'Nothing','Conversation'],
    [form('FOOT',form('0000',chunk('PRNT',strings(['.HF.'])))),'.HF.','HHFH'],
    [hierarchy,'pose','loop_kneeling'],[lat,'appearance/animation/right.ans','animation/turn.ans'],
    [form('DTII',form('0001',chunk('COLS',ints(2),strings(['label','cost'])),chunk('TYPE',strings(['s','i'])),
      chunk('ROWS',ints(1),strings(['Book']),ints(55)))),'Book','Datapad'],
    [join(ints(0xabcd),flag(1),ints(2,1,1,-1,1),small(65),ints(1,4),ascii('name')),'A','Pilot ⭐'],
  ] as const){
    const old=inspectFields(data)!.fields.find(f=>f.value===match)!
    const next=updateField(data,old,replacement)
    const field=inspectFields(next)!.fields.find(f=>f.value===replacement)!
    expect(field).toBeDefined()
    expect(updateField(next,field,match)).toEqual(data)
  }
})

test('edit a named loop and re-open the verified patch',async({page})=>{
  const path='appearance/ash/test.ash'
  const {blob}=await buildTre({[path]:hierarchy})
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles({name:'test.tre',mimeType:'application/octet-stream',buffer:Buffer.from(await blob.arrayBuffer())})
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await button('All files').click()
  await button(path).click()
  await page.getByText(/State hierarchy ·/).click()
  await button('/root · Loop · idle').click()
  await page.getByLabel('Field value').fill('loop_standing')
  await button('Apply field').click()
  await button('Add to patch').click()
  const download=page.waitForEvent('download')
  await button('Download patch TRE').click()
  const tre=await readTre(new Blob([new Uint8Array(await readFile(await (await download).path()))]))
  const bytes=await treFile(tre,tre.entries[0])
  expect(readHierarchy(bytes).get('root')!.loop).toEqual('loop_standing')
})

test('real pre-CU actor plays state changes and a face action with the body loop',async({page})=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR to a pre-CU client.')
  const errors:string[]=[]
  page.on('pageerror',e=>errors.push(e.message))
  const files=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p)).map(p=>absolute(dir!,p))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles(files)
  await page.getByLabel('Search SWG files').fill('appearance/hum_f.sat')
  await button('Open in editor').click()
  await button('Browse animations').click()
  await button('State machine').click()
  await page.getByLabel('Destination state').selectOption('root/kneeling')
  await button('Play transition').click()
  await expect(page.locator('.state-panel strong')).toContainText('trn_standing_to_kneeling')
  await button('Pause preview').click()
  await page.getByLabel('Destination state').selectOption('root')
  await page.getByLabel('Speed (m/s)').fill('3')
  await page.locator('.state-panel select').filter({has:page.locator('option[value="add_face_blink"]')}).selectOption('add_face_blink')
  await button('Play action').click()
  await expect(page.locator('.state-panel strong')).toContainText('add_face_blink')
  await expect(page.locator('.motion-player')).toContainText('joints')
  await page.locator('.state-panel').getByRole('button',{name:/Assign/}).click()
  await expect(button('Play preview')).toBeVisible()
  expect(errors).toEqual([])
})
