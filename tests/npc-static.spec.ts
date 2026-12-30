import { test, expect, type Page } from '@playwright/test'
import { build } from 'vite'
import { resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import { chunk, floats, form, ints, strings } from '../src/swg'
import { buildTre } from '../src/tre'
import { swgMaterial } from '../src/swgCharacter'
import { inspectStatic, staticGlb } from '../src/npc/staticMesh'
import { indexTreFiles } from '../src/npc/treLibrary'

const start='appearance/tool.apt', lod='appearance/lod/tool.lod', high='appearance/mesh/tool_l0.msh'
const low='appearance/mesh/tool_l1.msh', shader='shader/paint.sht', paint='texture/paint.dds'
const part='appearance/component/example.cmp'
function example(bad=false) {
  // Native +X positions and CCW normals, packed ARGB, UV0 and a four-float tangent.
  const vertex=(x:number,y:number)=>floats([x,y,0,0,0,1])
  const data=(x:number,y:number)=>[vertex(x,y),ints(-1),floats([x,y,1,0,0,1])]
  const vertices=form('VTXA',form('0003',chunk('INFO',ints(0xd20d,3)),chunk('DATA',...data(0,0),...data(1,0),...data(0,1))))
  const mesh=(wide:boolean)=>form('MESH',form(wide?'0004':'0005',form('SPS ',form('0001',
    chunk('CNT ',ints(1)),form('0001',chunk('NAME',strings([shader])),chunk('INFO',ints(1)),
      form(wide?'0000':'0001',chunk('INFO',ints(9),new Uint8Array([1,0])),vertices,
        chunk('INDX',ints(3),wide?ints(0,1,2):new Uint8Array([0,0,1,0,bad?3:2,0]))))))))
  const {sht,dds}=swgMaterial([4,2,1].map(n=>({width:n,height:n,data:new Uint8ClampedArray(n*n*4).fill(255)})),false,paint)
  const pose=floats([1,0,0,2, 0,1,0,0, 0,0,1,0])
  return {
    [start]:form('APT ',form('0000',chunk('NAME',strings([lod])))),
    [lod]:form('DTLA',form('0007',form('APPR',form('0003',form('NULL'),form('NULL'),
      form('HPTS',chunk('HPNT',pose,strings(['muzzle']))),form('FLOR',chunk('DATA',new Uint8Array([0]))))),
      chunk('INFO',ints(0),floats([10,100]),ints(1),floats([0,10])),form('DATA',
        chunk('CHLD',ints(0),strings(['mesh/tool_l1.msh'])),chunk('CHLD',ints(1),strings(['mesh/tool_l0.msh']))))),
    [part]:form('CMPA',form('0005',chunk('PART',strings(['tool.apt']),pose))),
    [low]:mesh(true),[high]:mesh(false),[shader]:sht,[paint]:dds,
  }
}
test('static preflight follows mandatory components without loading lower LODs, paint or vertex arrays',async()=>{
  const contents:Record<string,Uint8Array>=example(true)
  const library=await indexTreFiles([new File([(await buildTre(contents)).blob],'test.tre')])
  const reads:string[]=[]
  const local={...library,has:(p:string)=>p in contents,read:async(p:string)=>{ reads.push(p); return contents[p] }}
  expect(await inspectStatic(local,part)).toEqual({meshes:1})
  expect(reads).toEqual([part,start,lod,high])
  delete contents[low]
  expect(await inspectStatic(local,start)).toEqual({meshes:1})
  delete contents[high]
  await expect(inspectStatic(local,start)).rejects.toThrow(/static mesh/)
  contents[high]=example()[high]
  const piece=(ref:string)=>chunk('PART',strings([ref]),floats([1,0,0,0,0,1,0,0,0,0,1,0]))
  for (const missing of ['mesh/absent.msh','sprite/missing.spr']) {
    contents[part]=form('CMPA',form('0005',piece(start),piece(missing)))
    await expect(inspectStatic(local,part)).rejects.toThrow(missing)
  }
  contents[high]=form('MESH',form('0007'))
  await expect(inspectStatic(local,start)).rejects.toThrow(/Unsupported MESH/)
})

test('rejects invalid indices on the nearest LOD and cycles in appearance redirects',async()=>{
  const contents=example(true)
  const library=await indexTreFiles([new File([(await buildTre(contents)).blob],'test.tre')])
  await expect(staticGlb(library,start)).rejects.toThrow(/missing vertex/)
  const cycle=form('APT ',form('0000',chunk('NAME',strings([start]))))
  const recursive=await indexTreFiles([new File([(await buildTre({[start]:cycle})).blob],'loop.tre')])
  await expect(staticGlb(recursive,start)).rejects.toThrow(/Cyclic/)
})

type Harness=typeof import('../src/npc/staticMesh') & typeof import('../src/npc/treLibrary') &
  typeof import('../src/project') & typeof import('../src/swgImport')
declare global { interface Window { StaticTest:Harness } }

async function setup(page:Page) {
  const result=await build({
    configFile:false,logLevel:'silent',
    plugins:[{name:'static-test',transform:(code,id)=>id.endsWith('/staticMesh.ts')?
      code+'\nexport {indexTreFiles} from "./treLibrary";export {makeModel} from "../project";export {Block} from "../swgImport"':null}],
    build:{write:false,lib:{entry:resolve('src/npc/staticMesh.ts'),name:'StaticTest',formats:['iife']}},
  })
  const bundle=Array.isArray(result)?result[0]:result
  if(!('output' in bundle)) throw Error('Missing static appearance test bundle.')
  await page.setContent('<input type="file" multiple>')
  await page.addScriptTag({content:bundle.output[0].code})
}

test('a component resolves its best LOD, paint and hardpoints, then exports a textured native mesh',async({page})=>{
  await setup(page)
  const blob=(await buildTre(example())).blob
  await page.locator('input').setInputFiles({name:'objects.tre',mimeType:'application/octet-stream',buffer:Buffer.from(await blob.arrayBuffer())})
  const result=await page.evaluate(async({part,low})=>{
    const {staticGlb,staticFiles,indexTreFiles,makeModel,Block}=window.StaticTest
    const library=await indexTreFiles(document.querySelector('input')!.files!)
    const {glb,paths,meshes,textures,warnings,nativeInfo,levels}=await staticGlb(library,part)
    const distant=await staticGlb(library,part,1)
    const old=await staticGlb(library,low)
    const source=URL.createObjectURL(glb)
    const model=await makeModel({id:'a',kind:'GLB',source})
    URL.revokeObjectURL(source)
    const files=await staticFiles(model,{items:{}} as import('../src/project').Project,'custom_tool')
    const name='appearance/mesh/custom_tool.msh'
    const mesh=new Block(files[name]).one('MESH').one('0005')
    const muzzle=mesh.one('APPR').one('0003').one('HPTS').one('HPNT')
    const prim=mesh.one('SPS ').one('0001').one('0001').one('0001')
    const data=prim.one('VTXA').one('0003').one('DATA')
    const local={...library,has:(p:string)=>p in files,read:async(p:string)=>files[p]}
    const check=await staticGlb(local,name)
    return {paths,meshes,textures,warnings,levels,nativeInfo,distant:distant.detail,legacy:old.meshes,hp:muzzle.text(48),x:muzzle.float(12),first:data.float(0),
      normal:data.float(20),v:data.float(32),again:check.textures,errors:check.warnings,metadata:check.nativeInfo}
  },{part,low})
  expect(result.paths).toEqual(expect.arrayContaining([part,start,lod,high,low,shader,paint]))
  expect(result.nativeInfo).toEqual(expect.arrayContaining([
    lod+' · Collision none · Hardpoints muzzle','LOD 0 · 0–10 m · '+high,'LOD 1 · 10–100 m · '+low,
  ]))
  expect(result).toMatchObject({levels:2,distant:1,meshes:1,textures:1,warnings:[],legacy:1,hp:'muzzle\0',x:4,first:2,normal:1,v:1,again:1,errors:[]})
  expect(result.metadata).toContain('appearance/mesh/custom_tool.msh · Collision mesh + box (1 triangles) · Hardpoints muzzle')
})

test('local PRE-CU weapons, furniture and older 32-bit meshes open with embedded paint',async({page})=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR to test the original client TREs.')
  test.setTimeout(180000)
  await setup(page)
  const paths=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p)&&!p.startsWith('swgsource_'))
  await page.locator('input').setInputFiles(paths.map(p=>resolve(dir!,p)))
  const models=await page.evaluate(async()=>{
    const {staticGlb,indexTreFiles,inspectStatic,staticFiles,makeModel}=window.StaticTest
    const library=await indexTreFiles(document.querySelector('input')!.files!)
    const models=[]
    for(const path of ['appearance/wp_pistol_flechette.apt','appearance/mesh/frn_tato_vase_s02_l0.msh','appearance/mesh/frst_fern_olive_tall_l0.msh']) {
      const preflight=await inspectStatic(library,path)
      const {meshes,textures,warnings,paths,glb}=await staticGlb(library,path)
      const source=URL.createObjectURL(glb)
      const item=await makeModel({id:'object',kind:'GLB',source})
      URL.revokeObjectURL(source)
      const files=await staticFiles(item,{items:{}} as import('../src/project').Project,'test_static')
      const copy=await staticGlb({...library,has:p=>p in files,read:async p=>files[p]},'appearance/mesh/test_static.msh')
      models.push({path,meshes,textures,warnings,bytes:glb.size,levels:paths.filter(p=>p.endsWith('.msh')),
        expected:preflight.meshes,roundTrip:copy.meshes,paint:copy.textures})
    }
    return models
  })
  expect(models[0].levels).toContain('appearance/mesh/wp_pistol_flechette_l0.msh')
  expect(models[0].levels).toHaveLength(3)
  for(const model of models){
    expect(model.meshes).toBeGreaterThan(0)
    expect(model.meshes).toBe(model.expected)
    expect(model.roundTrip).toBe(model.meshes)
    expect(model.paint).toBeGreaterThan(0)
    expect(model.textures,model.warnings.join('\n')).toBeGreaterThan(0)
    expect(model.bytes).toBeGreaterThan(1024)
  }
})
