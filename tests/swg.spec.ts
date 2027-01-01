import {test,expect} from '@playwright/test'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {unzipSync,zipSync} from 'three/addons/libs/fflate.module.js'
import {chunk,floats,form,ints,join,strings} from '../src/swg'

test('assign an external shader alongside a generated surface and reopen both',async({page})=>{
  await page.goto('/')
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const input=page.getByLabel('Open a project or model')
  await input.setInputFiles('tests/fixtures/two_surfaces.zip')
  const edit=async(name:string,path:string)=>{
    await page.locator('summary').filter({hasText:'shader/'+name+'.sht'}).click()
    const field=page.getByLabel('Shader for '+name)
    await field.fill('shader/../bad.sht')
    await expect(button('Apply')).toBeDisabled()
    await field.fill(path)
    await button('Apply').click()
  }
  await edit('paint','shader/custom/alloy.sht')
  await edit('trim','')
  await button('Undo').click()
  await expect(page.getByText('trim · shader/trim.sht')).toBeVisible()
  await button('Redo').click()
  await button('Export').click()
  await button('SWG rig · MGN + SKT').click()
  const saving=page.waitForEvent('download')
  await button('Export SWG package').click()
  const buffer=await readFile(await (await saving).path())
  const files=unzipSync(buffer)
  const meta=JSON.parse(Buffer.from(files['manifest.json']).toString())
  expect(meta.materials).toEqual(['shader/custom/alloy.sht','shader/work_unit_vertex.sht'])
  expect(meta.requires).toEqual(['shader/custom/alloy.sht','effect/a_vertcoloronly.eft'])
  expect(files[meta.materials[0]]).toBeUndefined()
  expect(Buffer.from(files[meta.materials[1]]).toString('ascii',8,12)).toBe('SSHT')
  await button('File').click()
  await button('New scene').click()
  await button('TRE library').click()
  await input.setInputFiles({name:'mixed.zip',mimeType:'application/zip',buffer})
  await expect(page.locator('summary').filter({hasText:'shader/custom/alloy.sht'})).toBeVisible()
  await expect(page.locator('summary').filter({hasText:'Vertex colors'})).toHaveCount(1)
})

test('preserve Blender shader groups or override them explicitly',async({page})=>{
  await page.goto('/')
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.getByLabel('Open a project or model').setInputFiles('tests/fixtures/two_surfaces.zip')
  await button('Edit model motion').waitFor()
  for(const mode of ['preserve','override','bake']){
    await button('Export').click()
    await button('SWG rig · MGN + SKT').click()
    if(mode==='override')await page.locator('[name=shader]').fill('replacement')
    if(mode==='bake')await page.locator('[name=preserveShaders]').uncheck()
    const saving=page.waitForEvent('download')
    await button('Export SWG package').click()
    const files=unzipSync(await readFile(await (await saving).path()))
    const meta=JSON.parse(Buffer.from(files['manifest.json']).toString())
    const mesh=Buffer.from(files[meta.mesh])
    expect(meta.triangles).toBe(12)
    expect(mesh.readInt32LE(mesh.indexOf('INFO')+8+28)).toBe(mode==='preserve'?2:1)
    if(mode==='preserve'){
      expect(meta.requires).toEqual(['shader/paint.sht','shader/trim.sht'])
      const points=mesh.indexOf('POSN')+8
      for(const [shader,count] of [['paint',24],['trim',12]] as const){
        const name=mesh.indexOf('shader/'+shader+'.sht')
        expect(name).toBeGreaterThan(0)
        const pid=mesh.indexOf('PIDX',name)+8,itl=mesh.indexOf('ITL ',name)+8
        expect(mesh.readInt32LE(pid)).toBe(count)
        expect(mesh.readInt32LE(itl)).toBe(count/3)
        for(let i=0;i<count;i+=3){
          const ys=[0,1,2].map(j=>{
            const local=mesh.readInt32LE(itl+4+4*(i+j))
            expect(local).toBeGreaterThanOrEqual(0)
            expect(local).toBeLessThan(count)
            const global=mesh.readInt32LE(pid+4+local*4)
            return mesh.readFloatLE(points+global*12+4)
          })
          expect(new Set(ys).size).toBe(shader==='paint'?2:1)
        }
      }
    }else{
      expect(meta.requires).toEqual([mode==='override'?'shader/replacement.sht':'effect/a_vertcoloronly.eft'])
      expect(mesh.includes('VDCL')).toBe(mode==='bake')
    }
  }
})

test('import Blender MGN and SKT without a manifest and remap split corners and joint weights',async({page})=>{
  await page.goto('/')
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  await page.getByLabel('Open a project or model').setInputFiles('tests/fixtures/hinge.zip')
  await button('Edit model motion').waitFor({timeout:10000})
  await button('Export').click()
  await button('SWG rig · MGN + SKT').click()
  const saving=page.waitForEvent('download')
  await button('Export SWG package').click()
  const files=unzipSync(await readFile(await (await saving).path()))
  const meta=JSON.parse(Buffer.from(files['manifest.json']).toString())
  expect(meta.joints).toEqual(['root','tip'])
  expect(meta.vertices).toBe(36)
  expect(meta.triangles).toBe(12)
  expect(meta.animation).toBeUndefined()
  const mesh=Buffer.from(files[meta.mesh])
  const pos=mesh.indexOf('POSN')+8,norm=mesh.indexOf('NORM')+8,sizes=mesh.indexOf('TWHD')+8
  let w=mesh.indexOf('TWDT')+8
  const corners=new Map<string,Set<string>>()
  for(let i=0;i<36;i++){
    const p=mesh.subarray(pos+12*i,pos+12*i+12).toString('hex')
    if(!corners.has(p))corners.set(p,new Set())
    corners.get(p)!.add(mesh.subarray(norm+12*i,norm+12*i+12).toString('hex'))
    const upper=mesh.readFloatLE(pos+12*i+4)>1
    const pairs=[]
    for(let j=0;j<mesh.readInt32LE(sizes+i*4);j++,w+=8)pairs.push([mesh.readInt32LE(w),mesh.readFloatLE(w+4)])
    expect(pairs).toEqual(upper?[[1,.75],[0,.25]]:[[0,1]])
  }
  expect(corners.size).toBe(8)
  for(const directions of corners.values())expect(directions.size).toBe(3)
})

// Consume every chunk, checking parent boundaries and preserving order.
function decode(bytes:Buffer):unknown[]{
  const children:unknown[]=[]
  for(let i=0;i<bytes.length;){
    const kind=bytes.toString('ascii',i,i+4)
    const end=i+8+bytes.readUInt32BE(i+4)
    expect(end).toBeLessThanOrEqual(bytes.length)
    children.push(kind==='FORM'
      ?[bytes.toString('ascii',i+8,i+12),...decode(bytes.subarray(i+12,end))]
      :[kind,bytes.toString('latin1',i+8,end)])
    i=end
  }
  return children
}

// Add per-corner colors and a two-second lift and turn to the Blender hinge.
// The surface references an external shader by default.
async function animatedHinge(){
  const files=unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const mesh=Buffer.from(files['hinge.mgn'])
  const count=mesh.readUInt32LE(mesh.indexOf('PIDX')+8)
  const argb=Buffer.alloc(count*4)
  for(let i=0;i<count;i++)argb.writeUInt32BE(i%2 ? 0xfff67524 : 0xff2280bc,i*4)
  const colors=chunk('VDCL',argb),at=mesh.indexOf('TXCI')
  // Increase all three containing FORM sizes (SKMG, 0004 and PSDT).
  for(const offset of [4,16,mesh.indexOf('PSDT')-4])mesh.writeUInt32BE(mesh.readUInt32BE(offset)+colors.length,offset)
  const frames=[0,15,30,45,60]
  const turn=frames.map((f,i)=>{
    const angle=[0,-35,0,35,0][i]*Math.PI/360
    return join(ints(f),floats([Math.cos(angle),0,Math.sin(angle),0]))
  })
  const lift=frames.map((f,i)=>join(ints(f),floats([i%2 ? .04 : 0])))
  const clip=form('KFAT',form('0003',
    chunk('INFO',floats([30]),ints(60,2,1,1,1,1)),
    form('XFRM',chunk('XFIN',strings(['root']),new Uint8Array([0]),ints(0,16,0,0,0)),
                chunk('XFIN',strings(['tip']),new Uint8Array([1]),ints(0,0,0,0,0))),
    form('AROT',chunk('QCHN',ints(turn.length),...turn)),
    chunk('SROT',floats([1,0,0,0])),
    form('ATRN',chunk('CHNL',ints(lift.length),...lift)),
    chunk('STRN',floats([0]))))
  const buffer=Buffer.from(zipSync({...files,'hinge.ans':clip,
    'hinge.mgn':join(mesh.subarray(0,at),colors,mesh.subarray(at))}))
  return {name:'animated.zip',mimeType:'application/zip',buffer}
}

for(const existing of [false,true])for(const loop of [true,false])
test('export SWG rig with '+(existing?'existing':'generated')+' shader and '+(loop?'loop':'standalone clip'),async({page})=>{
  await page.goto('/')
  const click=(name:string)=>page.getByRole('button',{name,exact:true}).click()
  await page.getByLabel('Open a project or model').setInputFiles(await animatedHinge())
  await page.getByRole('button',{name:'Edit model motion',exact:true}).waitFor()
  await click('Export')
  await click('SWG rig · MGN + SKT')
  const playback=page.getByRole('checkbox',{name:/Loop keyed motion/})
  await expect(playback).toBeChecked()
  if(!loop)await playback.uncheck()
  const objects=page.getByRole('checkbox',{name:/Pre-CU tangible/})
  await expect(objects).toBeChecked()
  if(existing)await objects.uncheck()
  if(existing)await page.locator('[name=shader]').fill('workshop_metal')
  else await page.locator('[name=preserveShaders]').uncheck()
  const saving=page.waitForEvent('download')
  await click('Export SWG package')
  const original=await readFile(await (await saving).path())
  const files=unzipSync(original)
  if(!existing&&loop){
    const fresh=await page.context().browser()!.newPage({baseURL:page.url()})
    try{
      await fresh.goto('/')
      const button=(name:string)=>fresh.getByRole('button',{name,exact:true})
      const chooser=fresh.waitForEvent('filechooser')
      await fresh.getByRole('button',{name:/Open a file/}).click()
      await (await chooser).setFiles({name:'Reopened.zip',mimeType:'application/zip',buffer:original})
      await button('Edit model motion').waitFor()
      await button('Export').click()
      await button('SWG rig · MGN + SKT').click()
      const saved=fresh.waitForEvent('download')
      await button('Export SWG package').click()
      const second=unzipSync(await readFile(await (await saved).path()))
      const info=JSON.parse(Buffer.from(files['manifest.json']).toString())
      const broken=Buffer.from(files[info.skeleton])
      broken.writeInt32LE(0,broken.indexOf('PRNT')+8)
      await button('File').click()
      const retry=fresh.waitForEvent('filechooser')
      await button('Import SWG package…').click()
      await (await retry).setFiles({name:'cycle.zip',mimeType:'application/zip',
        buffer:Buffer.from(zipSync({...files,[info.skeleton]:broken}))})
      await expect(fresh.getByText('Invalid or unsupported SWG Tools rig package.',{exact:true})).toBeVisible()
      await expect(button('Edit model motion')).toBeVisible()
      for(const key of [info.mesh,info.skeleton,'manifest.json'])
        expect(Buffer.from(second[key]).equals(Buffer.from(files[key])),key).toBe(true)
      const firstClip=Buffer.from(files[info.animation]),secondClip=Buffer.from(second[info.animation])
      expect(secondClip.length).toBe(firstClip.length)
      for(let i=0;i<=60;i++){
        for(const [tag,stride,width] of [['QCHN',20,4],['CHNL',8,1]] as const){
          const start=firstClip.lastIndexOf(tag)+16+i*stride
          for(let j=0;j<width;j++)expect(secondClip.readFloatLE(start+j*4)).toBeCloseTo(firstClip.readFloatLE(start+j*4),5)
        }
      }
    }finally{await fresh.close()}
  }
  const meta=JSON.parse(new TextDecoder().decode(files['manifest.json']))
  expect(meta.joints).toEqual(['root','tip'])
  expect(meta.triangles).toBe(12)
  if(existing){
    expect(meta.objects).toBeUndefined()
    expect(Object.keys(files).some(path=>path.startsWith('integration/'))).toBe(false)
  }else{
    // Golden hashes from TemplateCompiler -compile with the Pre-CU sku.0 TDFs.
    expect(meta.objects.shared).toBe('object/tangible/swg_studio/shared_work_unit.iff')
    for(const [side,hash,field,target] of [
      ['shared','479d8cf9f2e3488a61b04250b08964e317ef79aa3f746b416d187fe0f4c84b93','appearanceFilename',meta.appearance],
      ['server','638ca86b0c52d82f1ba2c05bd2a5f5ff490451395f3838c0a3ba2ed26dbcba63','sharedTemplate',meta.objects.shared]
    ]){
      const relative='sku.0/sys.'+side+'/compiled/game/'+meta.objects[side]
      const source=Buffer.from(files['integration/dsrc/'+relative.replace(/\.iff$/,'.tpf')]).toString()
      expect(source).toContain('@base '+meta.objects[side+'Base'])
      expect(source).toContain(field+' = "'+target+'"')
      const binary=files['integration/data/'+relative]
      expect(createHash('sha256').update(binary).digest('hex')).toBe(hash)
    }
  }
  expect(meta.animation).toBe('animation/work_unit.ans')
  const table='animation/work_unit.lat',hierarchy='animation/work_unit.ash'
  const one='\x01\0'
  expect(decode(Buffer.from(files[meta.appearance]))).toEqual([['SMAT',['0003',
    ['INFO',one+'\0\0'+one+'\0\0'+(loop?'\x01':'\0')],
    ['MSGN',meta.generator+'\0'],['SKTI',meta.skeleton+'\0\0'],
    ...(loop?[['LATX',one+meta.skeleton+'\0'+table+'\0']]:[])
  ]]])
  if(loop){
    expect(meta.controller).toEqual({table,hierarchy})
    expect(decode(Buffer.from(files[hierarchy]))).toEqual([['ASHT',['0002',['STAT',['INFO','root\0default\0']]]]])
    expect(decode(Buffer.from(files[table]))).toEqual([['LATT',['0000',
      ['INFO',hierarchy+'\0'+one],['ANIM',['INFO','default\0'],['PXAT',['0000',['INFO',meta.animation+'\0']]]]
    ]]])
  }else{
    expect(meta.controller).toBeUndefined()
    expect(files[table]).toBeUndefined()
    expect(files[hierarchy]).toBeUndefined()
  }
  const clip=Buffer.from(files[meta.animation])
  expect(clip.toString('ascii',8,16)).toBe('KFATFORM')
  expect(clip.readUInt32BE(4)).toBe(clip.length-8)
  expect(clip.toString('ascii',20,28)).toBe('0003INFO')
  expect(clip.readFloatLE(32)).toBe(30)
  expect(Array.from({length:6},(_,i)=>clip.readInt32LE(36+i*4))).toEqual([60,2,2,1,1,1])
  const root=clip.indexOf('root\0')+5,tip=clip.indexOf('tip\0')+4
  expect(clip.readUInt32LE(root+5)).toBe(16)
  expect(clip.readUInt8(tip)).toBe(1)
  expect(clip.readInt32LE(tip+1)).toBe(1)
  const rotation=clip.lastIndexOf('QCHN')+8,lift=clip.indexOf('CHNL')+8
  expect(clip.readInt32LE(rotation)).toBe(61)
  expect(clip.readInt32LE(lift)).toBe(61)
  for(let frame=0;frame<=60;frame++){
    const q=rotation+4+20*frame,t=lift+4+8*frame
    expect(clip.readInt32LE(q)).toBe(frame)
    expect(clip.readInt32LE(t)).toBe(frame)
    const turn=1-Math.abs((frame+15)%60-30)/15
    const half=-turn*35*Math.PI/360
    expect(clip.readFloatLE(q+4)).toBeCloseTo(Math.cos(half),4)
    expect(clip.readFloatLE(q+12)).toBeCloseTo(Math.sin(half),4)
    expect(clip.readFloatLE(t+4)).toBeCloseTo(.04*Math.abs(turn),5)
  }
  expect(meta.requires).toEqual([existing?'shader/workshop_metal.sht':'effect/a_vertcoloronly.eft'])
  expect(meta.material).toBe(existing?'shader/workshop_metal.sht':'shader/work_unit_vertex.sht')
  if(existing)expect(files[meta.material]).toBeUndefined()
  else{
    const shader=Buffer.from(files[meta.material])
    expect(shader.toString('ascii',8,12)).toBe('SSHT')
    expect(shader.readUInt32BE(4)).toBe(shader.length-8)
    expect(shader.includes(meta.requires[0]+'\0')).toBe(true)
    expect(shader.includes('NIAMMATL')).toBe(true)
    expect(shader.readUInt32BE(shader.indexOf('MATL')+4)).toBe(68)
  }
  expect(meta.vertexColors).toBe(true)
  const mesh=Buffer.from(files[meta.mesh])
  expect(mesh.includes(meta.material+'\0')).toBe(true)
  const offset=mesh.indexOf('VDCL')
  expect(offset).toBeGreaterThan(0)
  expect(mesh.readUInt32BE(offset+4)).toBe(meta.vertices*4)
  const colors=new Set<number>()
  for(let i=0;i<meta.vertices;i++)colors.add(mesh.readUInt32BE(offset+8+i*4))
  expect(colors).toEqual(new Set([0xfff67524,0xff2280bc]))
  for(const [path,tag] of [[meta.mesh,'SKMG'],[meta.skeleton,'SLOD'],[meta.appearance,'SMAT'],[meta.generator,'MLOD']]){
    const bytes=Buffer.from(files[path])
    expect(bytes.toString('ascii',0,4)).toBe('FORM')
    expect(bytes.readUInt32BE(4)).toBe(bytes.length-8)
    expect(bytes.toString('ascii',8,12)).toBe(tag)
  }
  expect(Buffer.from(files[meta.appearance]).includes(meta.generator+'\0')).toBe(true)
  expect(Buffer.from(files[meta.appearance]).includes(meta.skeleton+'\0\0')).toBe(true)
  expect(Buffer.from(files[meta.generator]).includes(meta.mesh+'\0')).toBe(true)
})
