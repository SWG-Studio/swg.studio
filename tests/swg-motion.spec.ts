import {test,expect} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {unzipSync,zipSync} from 'three/addons/libs/fflate.module.js'

function integer(n:number){const b=Buffer.alloc(4);b.writeInt32LE(n);return b}
function floats(...values:number[]){
  const b=Buffer.alloc(4*values.length)
  values.forEach((n,i)=>b.writeFloatLE(n,i*4))
  return b
}
function chunk(tag:string,...payload:Buffer[]){
  const size=Buffer.alloc(4)
  size.writeUInt32BE(payload.reduce((n,b)=>n+b.length,0))
  return Buffer.concat([Buffer.from(tag),size,...payload])
}
const form=(tag:string,...blocks:Buffer[])=>chunk('FORM',Buffer.from(tag),...blocks)

function short(n:number){const b=Buffer.alloc(2);b.writeInt16LE(n);return b}

// Independent CKAT bytes. The tip uses different ranges on X, Y and Z.
// Static root rotation uses a negative signed magnitude in the low ten bits.
function compressed(format:number){
  const tip=Buffer.from([1,0,0,16,0,0,0,0,0,0])
  const root=Buffer.alloc(10)
  return form('CKAT',form('0001',
    chunk('INFO',floats(30),...[30,2,1,1,1,1].map(short)),
    form('XFRM',chunk('XFIN',Buffer.from('tip\0'),tip),chunk('XFIN',Buffer.from('root\0'),root)),
    form('AROT',chunk('QCHN',short(2),Buffer.from([format,253,249]),
      short(0),integer(0),short(30),integer(((1024+341)<<21)|(341<<10)|511))),
    chunk('SROT',Buffer.from([254,254,254]),integer(512+127)),
    form('ATRN',chunk('CHNL',short(2),short(0),floats(0),short(30),floats(.6))),
    chunk('STRN',floats(0)),
    form('MSGS',chunk('INFO',short(1)),chunk('MESG',short(2),Buffer.from('footstep\0'),short(4),short(21))),
    chunk('LOCT',floats(3),short(3),short(0),floats(0,0,0),short(10),floats(0,0,1),short(30),floats(0,0,3)),
    chunk('QCHN',short(2),Buffer.from([254,254,254]),short(0),integer(0),short(30),integer(341<<10))))
}

function checkTravel(out:Buffer,packed:boolean){
  const t=out.indexOf('LOCT')+8,r=out.indexOf('LOCR')+8
  expect(t).toBeGreaterThan(8)
  expect(r).toBeGreaterThan(t)
  expect(out.readFloatLE(t)).toBeCloseTo(packed?3:2,5)
  expect(out.readInt16LE(t+4)).toBe(31)
  expect(out.readInt16LE(r)).toBe(31)
  for(let f=0;f<=30;f++){
    const angle=Math.asin(packed?1/3:.5)*f/30
    expect(out.readInt16LE(t+6+14*f)).toBe(f)
    expect(out.readFloatLE(t+8+14*f+(packed?8:0))).toBeCloseTo((packed?3:-2)*f/30,5)
    expect(out.readInt16LE(r+2+18*f)).toBe(f)
    expect(out.readFloatLE(r+4+18*f)).toBeCloseTo(Math.cos(angle),5)
    expect(out.readFloatLE(r+12+18*f)).toBeCloseTo(Math.sin(angle),5)
  }
}

test('decode CKAT static and animated joints with independent component ranges',async({page})=>{
  const files=unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const input=(format:number)=>({name:'packed.zip',mimeType:'application/zip',
    buffer:Buffer.from(zipSync({...files,'test.ans':compressed(format)}))})
  await page.goto('/')
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const picker=page.getByLabel('Open a project or model')
  await picker.setInputFiles(input(255))
  await expect(page.getByText('Invalid or unsupported SWG Tools rig package.',{exact:true})).toBeVisible()
  await button('TRE library').click()
  await picker.setInputFiles(input(254))
  await button('Edit locomotion').waitFor()
  await button('4 · footstep').click()
  await button('Remove footstep at 21').click()
  await expect(button('21 · footstep')).toHaveCount(0)
  await button('Undo').click()
  await expect(button('21 · footstep')).toBeVisible()
  await page.getByLabel('SWG message',{exact:true}).fill('footstep')
  await expect(button('Add at 4')).toBeDisabled()
  await page.getByLabel('SWG message',{exact:true}).fill('tool_on')
  await button('Add at 4').click()
  await expect(button('4 · tool_on')).toBeVisible()
  const savingProject=page.waitForEvent('download')
  await button('File').click()
  await button('Save project…').click()
  const project=await readFile(await (await savingProject).path())
  expect((await savingProject).suggestedFilename()).toMatch(/\.swgs$/i)
  await button('File').click()
  await button('New scene').click()
  await button('TRE library').click()
  await picker.setInputFiles({name:'events.swgstudio',mimeType:'application/json',buffer:project})
  await expect(page.locator('.tree-name').getByText('packed',{exact:true})).toBeVisible()
  await button('Rigging').click()
  await button('tip').click()
  await expect(button('4 · tool_on')).toBeVisible()
  await button('Export').click()
  await button('SWG rig · MGN + SKT').click()
  const saving=page.waitForEvent('download')
  await button('Export SWG package').click()
  const result=unzipSync(await readFile(await (await saving).path()))
  const meta=JSON.parse(Buffer.from(result['manifest.json']).toString())
  const out=Buffer.from(result[meta.animation])
  checkTravel(out,true)
  expect(out.includes(form('MSGS',chunk('INFO',short(2)),
    chunk('MESG',short(2),Buffer.from('footstep\0'),short(4),short(21)),
    chunk('MESG',short(1),Buffer.from('tool_on\0'),short(4))))).toBe(true)
  const start=out.indexOf('QCHN')+16,tip=out.lastIndexOf('QCHN')+16
  expect(out.readInt32LE(36)).toBe(30)
  expect(out.readInt32LE(44)).toBe(2)
  for(let f=0;f<=30;f++){
    expect(out.readFloatLE(start+f*20+12)).toBeCloseTo(-127/511,5)
    expect(out.readFloatLE(out.indexOf('CHNL')+16+8*f)).toBeCloseTo(f*.02,5)
  }
  const a=[Math.sqrt(1-1/9-.04),0,1/3,-.2]
  const b=[Math.sqrt(1-1/9-25/81-.04),-1/3,5/9,.2]
  const sum=a.map((v,i)=>v+b[i])
  for(const [frame,values] of [[0,a],[15,sum.map(v=>v/Math.hypot(...sum))],[30,b]] as const)
    values.forEach((value,i)=>expect(out.readFloatLE(tip+frame*20+i*4)).toBeCloseTo(value,5))
})

// Independent KFAT fixture. Only the second joint is present. Its post-rotation
// takes a local X turn into Y. X and Z share a nonzero static translation.
function clip(mid:number){
  return form('KFAT',form('0003',
    chunk('INFO',floats(30),...[30,1,1,0,1,1].map(integer)),
    form('XFRM',chunk('XFIN',Buffer.from('TIP\0'),Buffer.from([1]),...[0,16,0,0,0].map(integer))),
    form('AROT',chunk('QCHN',integer(2),integer(0),floats(1,0,0,0),
      integer(20),floats(Math.cos(Math.PI/6),.5,0,0))),
    form('ATRN',chunk('CHNL',integer(3),integer(0),floats(0),integer(mid),floats(.4),integer(30),floats(0))),
    chunk('STRN',floats(.2)),
    chunk('LOCT',floats(2),short(2),short(0),floats(0,0,0),short(30),floats(-2,0,0)),
    chunk('LOCR',short(2),short(0),floats(1,0,0,0),short(30),floats(Math.sqrt(.75),0,.5,0))))
}

test('reconstruct a partial sparse clip with local joint axes and nonzero static slot zero',async({page})=>{
  const files=unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const skeleton=Buffer.from(files['hinge.skt'])
  floats(Math.SQRT1_2,0,0,Math.SQRT1_2).copy(skeleton,skeleton.indexOf('RPST')+8+16)
  const input=(frame:number)=>({name:'sparse.zip',mimeType:'application/zip',
    buffer:Buffer.from(zipSync({...files,'hinge.skt':skeleton,'sparse.ans':clip(frame)}))})
  await page.goto('/')
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const picker=page.getByLabel('Open a project or model')
  await picker.setInputFiles(input(0))
  await expect(page.getByText('Invalid or unsupported SWG Tools rig package.',{exact:true})).toBeVisible()
  await button('TRE library').click()
  await picker.setInputFiles(input(10))
  await button('Edit locomotion').waitFor()
  await button('Export').click()
  await button('SWG rig · MGN + SKT').click()
  const saving=page.waitForEvent('download')
  await button('Export SWG package').click()
  const result=unzipSync(await readFile(await (await saving).path()))
  const meta=JSON.parse(Buffer.from(result['manifest.json']).toString())
  const out=Buffer.from(result[meta.animation])
  checkTravel(out,false)
  const tip=out.indexOf('tip\0')+4
  expect(out.readInt32LE(tip+5)).toBe(16)
  for(const axis of [0,2]){
    const slot=out.readInt32LE(tip+9+axis*4)
    expect(out.readFloatLE(out.indexOf('STRN')+8+4*slot)).toBeCloseTo(.2,5)
  }
  expect(out.readInt32LE(36)).toBe(30)
  expect(out.readInt32LE(44)).toBe(1)
  for(let f=0;f<=30;f++){
    const q=out.indexOf('QCHN')+16+20*f
    const angle=Math.min(1,f/20)*Math.PI/6
    expect(out.readFloatLE(q)).toBeCloseTo(Math.cos(angle),5)
    expect(out.readFloatLE(q+8)).toBeCloseTo(Math.sin(angle),5)
    expect(out.readFloatLE(out.indexOf('CHNL')+16+8*f)).toBeCloseTo(f<=10?f*.04:(30-f)*.02,5)
  }
})
