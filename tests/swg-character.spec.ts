import {test,expect,type Page} from '@playwright/test'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {deflateSync,inflateSync} from 'node:zlib'
import {unzipSync} from 'three/addons/libs/fflate.module.js'

const md5=(b:Buffer)=>createHash('md5').update(b).digest()

/** Independent TRE 5000 reader. It checks the order, sizes and checksums a client relies on. */
function readTre(b:Buffer){
  expect(b.toString('ascii',0,8)).toBe('EERT5000')
  const word=(at:number)=>b.readUInt32LE(at),count=word(8),at=word(12),tocSize=word(20),nameSize=word(28)
  const open=(mode:number,start:number,size:number)=>mode===2?inflateSync(b.subarray(start,start+size)):b.subarray(start,start+size)
  const toc=open(word(16),at,tocSize),names=open(word(24),at+tocSize,nameSize),sums=b.subarray(at+tocSize+nameSize)
  expect(names.length).toBe(word(32))
  expect(sums.length).toBe(count*16)
  const files:Record<string,Buffer>={}
  let last=-1
  for(let i=0;i<count;i++){
    const [crc,length,offset,mode,packed,name]=[0,4,8,12,16,20].map(k=>toc.readUInt32LE(i*24+k))
    expect(crc).toBeGreaterThanOrEqual(last)
    last=crc
    const size=mode?packed:length,data=open(mode,offset,size)
    expect(data.length).toBe(length)
    expect(md5(b.subarray(offset,offset+size)).equals(sums.subarray(i*16,i*16+16))).toBe(true)
    files[names.toString('ascii',name,names.indexOf(0,name))]=Buffer.from(data)
  }
  expect(Object.keys(files)).toHaveLength(count)
  return files
}
/** A small archive in the older layout: plain table, no checksums. CRC values only need to be ordered here. */
function plainTre(entries:[string,number,Buffer,boolean][]){
  let offset=36,name=0
  const parts:Buffer[]=[],toc:Buffer[]=[],names:Buffer[]=[]
  for(const [path,crc,data,packed] of entries){
    const stored=packed?deflateSync(data):data,row=Buffer.alloc(24)
    ;[crc,data.length,offset,packed?2:0,packed?stored.length:0,name].forEach((n,i)=>row.writeUInt32LE(n,i*4))
    parts.push(stored);toc.push(row);names.push(Buffer.from(path+'\0'))
    offset+=stored.length;name+=path.length+1
  }
  const head=Buffer.alloc(36),table=Buffer.concat(toc),list=Buffer.concat(names)
  head.write('EERT5000')
  ;[entries.length,offset,0,table.length,0,list.length,list.length].forEach((n,i)=>head.writeUInt32LE(n,8+i*4))
  return Buffer.concat([head,...parts,table,list])
}
const form=(b:Buffer)=>b.toString('ascii',0,4)+' '+b.toString('ascii',8,16)

async function openFixture(page:Page){
  // The Blender fixture supplies both native files, no game installation required.
  const files=unzipSync(await readFile('tests/fixtures/hinge.zip'))
  const buffer=plainTre([
    ['appearance/mesh/hinge.mgn',1,Buffer.from(files['hinge.mgn']),true],
    ['appearance/skeleton/hinge.skt',2,Buffer.from(files['hinge.skt']),false]
  ])
  await page.goto('/')
  const library=page.getByRole('dialog',{name:'SWG Studio'})
  await library.getByLabel('SWG archives').setInputFiles({name:'hinge.tre',mimeType:'application/octet-stream',buffer})
  await library.getByRole('button',{name:'Mesh parts'}).click()
  await library.getByLabel('Search SWG files').fill('hinge')
  await library.getByRole('button',{name:/appearance\/mesh\/hinge\.mgn/}).click()
  await library.getByRole('button',{name:'Open in editor'}).click()
  const report=page.getByRole('dialog',{name:'Source files'})
  await expect(report.getByText('2 bones',{exact:true})).toBeVisible()
  await expect(report.getByText('12 triangles',{exact:true})).toBeVisible()
  await expect(report).toContainText('Missing shader shader/paint.sht')
  await report.getByRole('button',{name:'Edit NPC'}).click()
}
async function save(page:Page,kind:string,prepare?:()=>Promise<void>){
  await page.getByRole('button',{name:'Pack NPC',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('radio',{name:kind}).click()
  await prepare?.()
  await dialog.getByLabel('Name in the game').fill('Work Unit')
  await dialog.getByLabel('File name').fill('work_unit')
  const saving=page.waitForEvent('download')
  await dialog.locator('button.primary').click()
  const file=await saving,data=await readFile(await file.path())
  const done=await dialog.innerText()
  await dialog.getByRole('button',{name:'Done',exact:true}).click()
  return {name:file.suggestedFilename(),data,done}
}

test('a character becomes a TRE, or joins one without touching its other files',async({page})=>{
  await openFixture(page)
  const made=await save(page,'New TRE')
  expect(made.name).toBe('work_unit.tre')
  expect(made.done).toContain('object/mobile/shared_work_unit.iff')
  const files=readTre(made.data)
  for(const [path,kind] of Object.entries({
    'appearance/work_unit.sat':'FORM SMATFORM','appearance/skeleton/work_unit.skt':'FORM SLODFORM','appearance/mesh/work_unit_l0.mgn':'FORM SKMGFORM',
    'appearance/lat/work_unit.lat':'FORM LATTFORM','appearance/ash/work_unit.ash':'FORM ASHTFORM','appearance/animation/work_unit_idle.ans':'FORM KFATFORM',
    'appearance/animation/work_unit_walk.ans':'FORM KFATFORM','appearance/animation/work_unit_run.ans':'FORM KFATFORM','object/mobile/shared_work_unit.iff':'FORM SCOTFORM',
  })){
    expect(files[path],path).toBeTruthy()
    expect(form(files[path])).toBe(kind)
  }
  // Clients refuse larger skinned meshes and textures.
  for(const [path,data] of Object.entries(files))expect(data.length,path).toBeLessThan(path.endsWith('.dds')?2<<20:1<<20)
  // Every file a file names is either in the archive or part of the installed game.
  for(const [path,data] of Object.entries(files))if(/\.(sat|lmg|mgn|lat|sht)$/.test(path))
    for(const [name] of data.toString('latin1').matchAll(/(appearance|shader|texture)\/[a-z0-9_/]+\.[a-z]{3}/g))expect(files[name],path+' → '+name).toBeTruthy()

  const large=Buffer.from('old terrain '.repeat(400)),stale=Buffer.from('an earlier work unit')
  const base=plainTre([['terrain/a.trn',5,large,true],['appearance/work_unit.sat',9,stale,false],['misc/b.iff',4e9,Buffer.from('b'),false]])
  const joined=await save(page,'Add to a TRE',()=>page.getByLabel('TRE archive').setInputFiles({name:'mine.tre',mimeType:'application/octet-stream',buffer:base}))
  const merged=readTre(joined.data)
  expect(merged['terrain/a.trn'].equals(large)).toBe(true)
  expect(merged['misc/b.iff'].toString()).toBe('b')
  for(const [path,data] of Object.entries(files))expect(merged[path].equals(data),path).toBe(true)
  expect(Object.keys(merged)).toHaveLength(Object.keys(files).length+2)
})

test('a damaged or unrelated file is refused before anything is saved',async({page})=>{
  await openFixture(page)
  await page.getByRole('button',{name:'Pack NPC',exact:true}).click()
  const dialog=page.getByRole('dialog')
  await dialog.getByRole('radio',{name:'Add to a TRE'}).click()
  await expect(dialog.locator('button.primary')).toBeDisabled()
  await dialog.getByLabel('TRE archive').setInputFiles({name:'photo.tre',mimeType:'application/octet-stream',buffer:Buffer.from('not an archive at all, only some text')})
  await expect(dialog.getByRole('alert')).toContainText('.tre file')
  await expect(dialog.locator('button.primary')).toBeDisabled()
})

test('the GLB carries every motion by role and needs no TRE',async({page})=>{
  await openFixture(page)
  const {name,data}=await save(page,'GLB, no TRE')
  expect(name).toBe('work_unit.glb')
  const json=JSON.parse(data.toString('utf8',20,20+data.readUInt32LE(12)))
  const about=json.scenes[json.scene??0].extras.swg_character
  expect(about).toMatchObject({schema:1,name:'Work Unit'})
  expect(Object.keys(about.motions)).toEqual(expect.arrayContaining(['idle','walk','run']))
  expect(about.motions.walk.loop).toBe(true)
  expect(about.motions.run.speed).toBeGreaterThan(about.motions.walk.speed)
  expect(json.animations.map((a:{name:string})=>a.name).sort()).toEqual(Object.keys(about.motions).sort())
  expect(json.skins).toHaveLength(1)
})
