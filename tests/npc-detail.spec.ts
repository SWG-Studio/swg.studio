import { test, expect } from '@playwright/test'
import { openAsBlob } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'
import { chunk, floats, form, ints, strings } from '../src/swg'
import { Block } from '../src/swgImport'
import { buildTre, readTre, treFile } from '../src/tre'
import { generatedDetails, parseDetails } from '../src/npc/detail'
import { indexTreFiles } from '../src/npc/treLibrary'
import { inspectStatic } from '../src/npc/staticMesh'

const box = form('EXBX',form('0001',form('EXSP',form('0001',chunk('SPHR',floats([1,.5,0,1.2])))),
  chunk('BOX ',floats([2,1,0,0,0,0]))))
const socket = chunk('HPNT',floats([1,0,0,1,0,1,0,.5,0,0,1,0]),strings(['mount']))
const appr = form('APPR',form('0003',box,box,form('HPTS',socket),form('FLOR',chunk('DATA',new Uint8Array([0])))))
const tag = (i:number)=>String(i+1).padStart(4,'0')

function fixture(n: number, groupCount=2, expanded=false) {
  const groups = Array.from({length:groupCount},(_,g)=>{
    const records: Uint8Array[] = [], indices: number[] = []
    for (let i=0; i<=n; i++) for (let j=0; j<=n; j++) {
      const v=i*(n+1)+j
      // Packed diffuse color, UV and a separate four-float tangent channel.
      records.push(floats([g+j/n,i/n,0,0,0,1]),ints(0xff00ff00 | g),floats([j/n,i/n,1,0,0,-1]))
      if (i<n && j<n) indices.push(v,v+1,v+n+1,v+1,v+n+2,v+n+1)
    }
    const data = expanded ? indices.flatMap(i=>records.slice(i*3,i*3+3)) : records
    const vtx = form('VTXA',form('0003',chunk('INFO',ints(0xd20d,data.length/3)),chunk('DATA',...data)))
    const index = new Uint8Array(new Uint16Array(expanded ? indices.map((_,i)=>i) : indices).buffer)
    return form(tag(g),chunk('NAME',strings(['shader/panel'+g+'.sht'])),chunk('INFO',ints(1)),
      form('0001',chunk('INFO',ints(9),new Uint8Array([1,0])),vtx,chunk('INDX',ints(indices.length),index)))
  })
  return form('MESH',form('0005',appr,form('SPS ',form('0001',chunk('CNT ',ints(groups.length)),...groups))))
}

test('generated DTLA follows the native block order and retains geometry, paint seams, sockets and collision across levels',async()=>{
  const mesh=fixture(24)
  const {path,files,triangles}=await generatedDetails('panel',mesh,4,7)
  expect(path).toBe('appearance/lod/panel.lod')
  expect(files['appearance/mesh/panel_l0.msh']).toBe(mesh)
  expect(triangles).toHaveLength(4)
  expect(triangles[0]).toBe(2304)
  const dtla=new Block(files[path]).one('DTLA').one('0007')
  expect(dtla.one('PIVT').data).toEqual(new Uint8Array([0]))
  const tags:string[]=[]
  for(let i=0;i<dtla.data.length;i+=8+dtla.view.getUint32(i+4)) {
    const k=dtla.text(i,i+4)==='FORM'?i+8:i
    tags.push(dtla.text(k,k+4))
  }
  expect(tags).toEqual(['APPR','PIVT','INFO','DATA','RADR','TEST','WRIT'])
  for(const tag of ['RADR','TEST','WRIT']) expect(dtla.one(tag).one('INFO').int()).toBe(0)
  expect(dtla.one('DATA').all('CHLD').map(child=>child.text(4,-1))).toEqual([3,2,1,0].map(i=>'mesh/panel_l'+i+'.msh'))
  expect(form('APPR',dtla.one('APPR').data)).toEqual(appr)
  const details=parseDetails(files[path])
  expect(details.map(v=>[v.id,v.near,v.far])).toEqual([[3,0,7],[2,7,14],[1,14,28],[0,28,1000]])
  const library=await indexTreFiles([new File([(await buildTre(files)).blob],'test.tre')])
  expect((await inspectStatic(library,path)).meshes).toBe(2)
  for(const [i,detail] of details.entries()) {
    const body=new Block(await library.read(detail.path)).one('MESH').one('0005')
    expect(form('APPR',body.one('APPR').data)).toEqual(appr)
    const sps=body.one('SPS ').one('0001')
    let count=0
    for(const g of [0,1]) {
      const group=sps.one(tag(g)), prim=group.one('0001'), index=prim.one('INDX')
      const vtx=prim.one('VTXA').one('0003'), data=vtx.one('DATA'), info=vtx.one('INFO')
      const verts=info.int(4), seam=new Set<number>()
      expect(group.one('NAME').text(0,-1)).toBe('shader/panel'+g+'.sht')
      expect(info.int()).toBe(0xd20d)
      expect(data.data.length).toBe(52*verts)
      const used=new Set<number>()
      for(let v=0;v<index.int();v++) used.add(index.view.getUint16(4+v*2,true))
      expect(used.size).toBe(verts)
      expect(Math.max(...used)).toBe(verts-1)
      for(let v=0;v<verts;v++) {
        const start=v*52, x=data.float(start), y=data.float(start+4)
        if(x===1) seam.add(y)
        if(data.int(start+24)!==(0xff00ff00|g) || Math.abs(data.float(start+28)-(x-g))>1e-6 ||
          data.float(start+32)!==y || data.float(start+20)!==1 || data.float(start+48)!==-1)
          throw Error('Lost a UV, tangent, normal or color during compaction.')
      }
      expect(seam.size).toBe(25)
      count+=index.int()/3
    }
    expect(count).toBe(triangles[i])
    if(i>0) expect(count).toBeLessThan(triangles[i-1])
  }
})

test('small static details stay intact without duplicate levels, default distance scales with the extent',async()=>{
  const mesh=fixture(1,1), tiny=await generatedDetails('plate',mesh,6)
  expect(tiny.triangles).toEqual([2])
  expect(Object.keys(tiny.files)).toEqual(['appearance/mesh/plate.msh'])
  expect(tiny.files[tiny.path]).toBe(mesh)
  const dense=fixture(12,1,true)
  const model=await generatedDetails('asset',dense,2)
  expect(parseDetails(model.files[model.path])[0].far).toBe(12)
  await expect(generatedDetails('bad',mesh,0)).rejects.toThrow(/level/)
  await expect(generatedDetails('bad',mesh,3,-1)).rejects.toThrow(/distance/)
  await expect(generatedDetails('../bad',mesh,2)).rejects.toThrow(/name/)
})

test('read legacy and modern distance lists by child id and reject invalid references',()=>{
  const data=(version:string,id:number,path:string)=>form('DTLA',form(version,
    chunk('INFO',ints(9),floats([0,4]),ints(2),floats([0,16])),
    form('DATA',chunk('CHLD',ints(2),strings(['mesh/far.msh'])),chunk('CHLD',ints(id),strings([path])))))
  const mesh='appearance/mesh/near.msh'
  expect(parseDetails(data('0004',9,mesh))).toEqual([
    {id:9,path:mesh,near:0,far:4},{id:2,path:'appearance/mesh/far.msh',near:4,far:16},
  ])
  expect(parseDetails(data('0008',9,'mesh\\near.msh'))[0].path).toBe(mesh)
  expect(()=>parseDetails(data('0007',2,mesh))).toThrow(/identifier/)
  expect(()=>parseDetails(data('0007',9,'../escaped.msh'))).toThrow(/path/)
})

test('original client weapon uses three independently resolved detail levels',async()=>{
  const dir=process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!dir,'Set NPC_ORIGINAL_TRE_DIR to an original SWG client TRE folder.')
  const path='appearance/lod/wp_pistol_flechette.lod'
  for(const name of (await readdir(dir!)).filter(p=>/\.tre$/i.test(p))) {
    const blob=await openAsBlob(resolve(dir!,name))
    const tre=await readTre(blob,{skipDigests:true,filter:p=>p===path}).catch(()=>undefined)
    const entry=tre?.entries.find(e=>e.path===path)
    if (!tre || !entry?.length) continue
    const levels=parseDetails(await treFile(tre,entry))
    expect(levels.map(v=>[v.id,v.near,v.far])).toEqual([[2,0,3],[1,3,10],[0,10,1000]])
    expect(levels.map(v=>v.path)).toEqual([0,1,2].map(n=>'appearance/mesh/wp_pistol_flechette_l'+n+'.msh'))
    return
  }
  throw Error('The original client is missing '+path)
})

type DetailBrowser = typeof import('../src/npc/staticMesh') & typeof import('../src/tre') &
  typeof import('../src/npc/treLibrary') & typeof import('../src/project') &
  typeof import('../src/swgImport') & typeof import('../src/npc/detail')
declare global { interface Window { DetailBrowser: DetailBrowser } }

test('rebuild a client weapon, open every new detail level from the TRE, and retain collision, sockets and paint',async({page})=>{
  const dir=process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!dir,'Set NPC_ORIGINAL_TRE_DIR to an original SWG client TRE folder.')
  test.setTimeout(180000)
  const result=await build({
    configFile:false,logLevel:'silent',
    plugins:[{name:'detail-test',transform:(code,id)=>id.endsWith('/staticMesh.ts') ? code+
      '\nexport {indexTreFiles} from "./treLibrary";export {makeModel} from "../project";export {Block} from "../swgImport";'+
      'export {parseDetails} from "./detail";export {buildTre} from "../tre"':null}],
    build:{write:false,lib:{entry:resolve('src/npc/staticMesh.ts'),name:'DetailBrowser',formats:['iife']}},
  })
  const bundle=Array.isArray(result)?result[0]:result
  if(!('output' in bundle)) throw Error('Missing static detail test bundle.')
  await page.setContent('<input type="file" multiple>')
  await page.addScriptTag({content:bundle.output[0].code})
  const paths=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p))
  await page.locator('input').setInputFiles(paths.map(p=>resolve(dir!,p)))
  const report=await page.evaluate(async()=>{
    const {staticGlb,staticFiles,indexTreFiles,buildTre,makeModel,Block,parseDetails}=window.DetailBrowser
    const library=await indexTreFiles(document.querySelector('input')!.files!)
    const path='appearance/wp_pistol_flechette.apt'
    const {glb}=await staticGlb(library,path)
    const source=URL.createObjectURL(glb)
    const model=await makeModel({id:'gun',kind:'GLB',source})
    URL.revokeObjectURL(source)
    const files=await staticFiles(model,{items:{}} as import('../src/project').Project,'wp_test',
      {levels:4,collision:'mesh',attachments:'weapon'})
    const patch=await indexTreFiles([new File([(await buildTre(files)).blob],'wp_test.tre')])
    const lod='appearance/lod/wp_test.lod', data=await patch.read(lod), levels=parseDetails(data)
    const appr=new Block(data).one('DTLA').one('0007').one('APPR')
    const record=appr.one('0003')
    const points=record.one('HPTS').all('HPNT').map(hp=>hp.text(48,-1))
    const collision=record.one('CMSH').one('0000').one('IDTL').one('0000').one('INDX').data.length/12
    const triangles:number[]=[]
    for(const [i,entry] of levels.entries()) {
      const component=new Block(await patch.read(entry.path)).one('MESH').one('0005').one('APPR')
      if(component.data.length!==appr.data.length || !appr.data.every((b,j)=>component.data[j]===b)) throw Error('APPR changed.')
      const saved=await staticGlb(patch,lod,i)
      if(saved.levels!==levels.length || saved.detail!==i || !saved.textures || saved.warnings.length)
        throw Error('Unexpected detail, texture or warning: '+saved.warnings.join(', '))
      const raw=await saved.glb.arrayBuffer(), len=new DataView(raw).getUint32(12,true)
      const scene=JSON.parse(new TextDecoder().decode(new Uint8Array(raw,20,len)))
      let count=0
      for (const mesh of scene.meshes) for (const p of mesh.primitives) count+=scene.accessors[p.indices].count/3
      triangles.push(count)
    }
    return {points,collision,triangles}
  })
  expect(report.points).toEqual(expect.arrayContaining(['muzzle','scope','stock']))
  expect(report.collision).toBeGreaterThan(0)
  expect(report.triangles.length).toBeGreaterThan(1)
  expect(report.triangles.length).toBeLessThanOrEqual(4)
  for(let i=1;i<report.triangles.length;i++) expect(report.triangles[i]).toBeLessThan(report.triangles[i-1])
})
