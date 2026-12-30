import { test, expect } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import {unzipSync} from 'three/addons/libs/fflate.module.js'
import {chunk,form,strings,ints,floats,animationTransforms} from '../src/swg'
import {buildTre} from '../src/tre'
import {assignAnimation, placedTracks, replacesAnimation, type NativeClip} from '../src/npc/animation'
import type {Item,Project} from '../src/project'

test('travel respects scene placement and assignment preserves other controls and ranges',()=>{
  const base: Item={name:'Rig',position:[0,0,0],rotation:[0,0,0],scale:[1,1,1],keys:{}}
  const doc = {fps:30,duration:90,environment:{},items:{
    rig:{...base,position:[3,0,1],rotation:[0,90,0],scale:[2,2,2]},
    'rig.1':{...base,keys:{scale:{80:[2,2,2]}}},
    other:{...base,keys:{rotation:{90:[20,0,0]}}},
  }} as unknown as Project
  const clip:NativeClip={fps:30,end:30,matched:1,total:1,path:'example.ans',missing:[],
    tracks:new Map([['rig.1',{rotation:{30:[45,0,0]}}]]),
    events:[{name:'footstep',frame:3}],travel:{position:{30:[0,0,2]}}}
  expect(placedTracks(clip,'rig',doc.items.rig,false).has('rig')).toBe(false)
  expect(replacesAnimation(doc,'rig',clip,true)).toBe(false)
  const result=assignAnimation(doc,'rig',clip,true)
  expect(result.items.rig.keys.position![30][0]).toBeCloseTo(7)
  expect(result.items.rig.keys.position![30][2]).toBeCloseTo(1)
  expect(result.duration).toBe(90)
  expect(result.items['rig.1'].keys.scale).toBe(doc.items['rig.1'].keys.scale)
  expect(result.items.other).toBe(doc.items.other)
  expect(doc.items.rig.keys).toEqual({})
  expect(result.items.rig.swgEvents).toEqual(clip.events)
  expect(replacesAnimation(result,'rig',clip,true)).toBe(true)
  expect(()=>assignAnimation(doc,'other',clip,true)).toThrow(/rig changed/)
})

test('link a synthetic ANS, preview without editing, assign, undo and navigate from All files',async({page})=>{
  const files = unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const mesh='appearance/mesh/hinge.mgn', skt='appearance/skeleton/hinge.skt'
  const table='appearance/lat/hinge.lat', path='appearance/animation/hinge_open.ans'
  const sat=form('SMAT',form('0003',chunk('INFO',ints(1,1),new Uint8Array([1])),
    chunk('MSGN',strings([mesh])),chunk('SKTI',strings([skt,''])),
    chunk('LATX',new Uint8Array([1,0]),strings([skt,table]))))
  const clip=form('KFAT',form('0003',
    chunk('INFO',floats([30]),ints(30,1,1,0,0,1)),
    animationTransforms([{name:'tip'}],()=>new Uint8Array([1,...ints(0,0,0,0,0)])),
    form('AROT',chunk('QCHN',ints(2,0),floats([1,0,0,0]),ints(30),floats([.8,.6,0,0]))),
    chunk('STRN',floats([0])),
    form('MSGS',chunk('INFO',new Uint8Array([1,0])),
      chunk('MESG',new Uint8Array([1,0]),strings(['fire1']),new Uint8Array([3,0])))))
  const {blob}=await buildTre({
    'appearance/hinge.sat':sat,[skt]:files['hinge.skt'],[mesh]:files['hinge.mgn'],
    [table]:form('LATT',form('0000',chunk('INFO',strings([path])))),
    [path]:clip,'animation/invalid.ans':new Uint8Array(10),
  })
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles({name:'demo.tre',mimeType:'application/octet-stream',buffer:Buffer.from(await blob.arrayBuffer())})
  await button('Open in editor').click()
  await button('Browse animations').click()
  await button('Model table · 1').click()
  await page.evaluate(()=>window.addEventListener('swg:animation-message',e=>{
    const {source,name,frame}=(e as CustomEvent).detail
    document.body.dataset.testCue=[source,name,frame].join('-')
  }))
  await button('hinge open').click()
  await expect(page.locator('body')).toHaveAttribute('data-test-cue','preview-fire1-3')
  await button('Pause preview').click()
  const timeline=page.locator('.tl-readout')
  await expect(timeline).toContainText('240')
  await button('Assign to timeline').click()
  await expect(timeline).toContainText('/30')
  await page.keyboard.press('Control+z')
  await expect(timeline).toContainText('240')
  await button('Browse TRE archives').click()
  await button('All files').click()
  await page.getByLabel('Game file type').selectOption('sat')
  await button('appearance/hinge.sat').click()
  await page.getByText('Linked game files · 3').click()
  await button('Inspect '+table).click()
  await page.getByText('Linked game files · 1').click()
  await button('Inspect '+path).click()
  await button('Previous file').click()
  await expect(page.locator('.patch-file h3')).toHaveText(table)
  await page.getByLabel('Game file type').selectOption('ans')
  await button('animation/invalid.ans').click()
  await button('Preview original in Animations').click()
  await expect(page.locator('.motion-player [role=alert]')).toBeVisible()
  await button('All · 2').click()
  await page.getByLabel('Search animations').fill('open hinge')
  await button('hinge open').click()
  await expect(button('Pause preview')).toBeVisible()
})

test('browse, preview and assign native body and facial clips on a TRE rig',async({page})=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR to a local SWG client.')
  test.setTimeout(150000)
  const archives=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p)).map(p=>resolve(dir!,p))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto('/')
  await page.getByLabel('SWG archives').setInputFiles(archives)
  await page.getByLabel('Search SWG files').fill('appearance/hum_f.sat')
  await button('Open in editor').click()
  await button('Edit NPC').click()
  await button('Animations').click()
  const ui=page.getByLabel('Animation library',{exact:true})
  const table=ui.getByRole('button',{name:/Model table/})
  await expect(table).toBeEnabled()
  await table.click()
  const search=ui.getByLabel('Search animations')
  const clips=ui.getByRole('group',{name:'Animation clips'}).getByRole('button')
  await search.fill('all_b run')
  await clips.first().click()
  await expect(button('Pause preview')).toBeVisible()
  await button('Pause preview').click()
  await ui.getByLabel('Preview frame').press('End')
  await expect(ui.getByLabel('Preview frame')).not.toHaveValue('0')
  await button('Stop preview').click()
  await button('Play preview').click()
  await ui.getByRole('button',{name:/Assign/}).click()
  await expect(button('Play preview')).toBeVisible()
  await search.fill('face blink')
  await clips.first().click()
  await expect(button('Pause preview')).toBeVisible()
  await expect(ui.getByText(/joints ·/)).toBeVisible()
  await button('Rigging').click()
  expect(errors).toEqual([])
})
