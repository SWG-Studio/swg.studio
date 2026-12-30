import { test, expect } from '@playwright/test'
import { build } from 'vite'
import { resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import type { Block } from '../src/swgImport'
import { tintBlocks } from '../src/npc/nativeShader'
import { decodeDds } from '../src/npc/dds'

type Harness = typeof import('../src/npc/staticMesh') & typeof import('../src/npc/preserveStatic') &
  typeof import('../src/npc/detail') & typeof import('../src/npc/nativeShader') & typeof import('../src/project') &
  typeof import('../src/tre') & typeof import('../src/npc/treLibrary') & typeof import('../src/swgImport')
declare global { interface Window { NativeStatic: Harness } }

test('native map tints preserve DXT1 cutouts and DXT3/5 alpha in every mip',()=>{
  for(const type of ['DXT1','DXT3','DXT5']){
    const stride=type==='DXT1'?8:16
    const source=new Uint8Array(128+stride*3), v=new DataView(source.buffer)
    for(const [offset,value] of [[4,124],[12,4],[16,4],[28,3],[76,32],[80,4]])v.setUint32(offset,value,true)
    source.set(new TextEncoder().encode('DDS '))
    source.set(new TextEncoder().encode(type),84)
    for(let start=128;start<source.length;start+=stride) {
      const i=start+stride-8
      source.fill(0xa5,start,i)
      v.setUint16(i,0x07e0,true)
      v.setUint16(i+2,0xf800,true)
      v.setUint32(i+4,0xe4e4e4e4,true)
    }
    const tinted=tintBlocks(source,'#00ff00')
    const original=decodeDds(source), after=decodeDds(tinted)
    for(let i=0;i<after.rgba.length;i+=4) {
      expect(after.rgba[i]).toBe(0)
      expect(after.rgba[i+1]).toBe(original.rgba[i+1])
      expect(after.rgba[i+3]).toBe(original.rgba[i+3])
    }
    for(let i=128;i<source.length;i+=stride) {
      expect(tinted.slice(i,i+stride-8)).toEqual(source.slice(i,i+stride-8))
      expect(tinted.slice(i+stride-8,i+stride)).not.toEqual(source.slice(i+stride-8,i+stride))
    }
    expect(tintBlocks(source,'#ffffff')).toEqual(source)
    if(type==='DXT1'){
      // Darkening an opaque block to black must not introduce transparency.
      v.setUint16(128,0xffff,true)
      const black=decodeDds(tintBlocks(source,'#000000'))
      expect(black.rgba.every((n,i)=>n===(i%4===3?255:0))).toBe(true)
    }
  }
})

test('preserve installed weapon LOD bands, sockets and shaders and a prop’s compound collision through native edits',async({page})=>{
  const dir=process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!dir,'Set NPC_ORIGINAL_TRE_DIR to an original SWG client TRE folder.')
  test.setTimeout(180000)
  const bundle=await build({
    configFile:false, logLevel:'silent',
    plugins:[{name:'native-test',transform:(code,id)=>id.endsWith('/preserveStatic.ts') ? code+
      '\nexport {staticGlb,resolveStatic} from "./staticMesh";export {indexTreFiles} from "./treLibrary";'+
      'export {makeModel,append,starter} from "../project";export {Block} from "../swgImport";'+
      'export {parseDetails} from "./detail";export {buildTre} from "../tre";export {tintBlocks} from "./nativeShader"':null}],
    build:{write:false,lib:{entry:resolve('src/npc/preserveStatic.ts'),name:'NativeStatic',formats:['iife']}},
  })
  const result=Array.isArray(bundle)?bundle[0]:bundle
  if(!('output' in result)) throw Error('Missing native preservation test bundle.')
  // starter() uses crypto.randomUUID, which requires a secure origin.
  const origin='http://127.0.0.1/__native-preservation__'
  await page.route(origin,route=>route.fulfill({contentType:'text/html',body:'<input type="file" multiple>'}))
  await page.goto(origin)
  await page.addScriptTag({content:result.output[0].code})
  const names=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p))
  await page.locator('input').setInputFiles(names.map(p=>resolve(dir!,p)))
  const records=await page.evaluate(async()=>{
    const {indexTreFiles,buildTre,staticGlb,resolveStatic,makeModel,append,starter,preserveStatic,parseDetails,Block,tintBlocks}=window.NativeStatic
    const library=await indexTreFiles(document.querySelector('input')!.files!)
    const bytesEqual=(a:Uint8Array,b:Uint8Array)=>a.length===b.length && a.every((x,i)=>x===b[i])
    const body=(data:Uint8Array,tag:string)=>{
      const root=new Block(data).one(tag)
      return root.one(root.text(8,12))
    }
    const points=(record:Block)=>record.one('APPR').one('0003').one('HPTS').all('HPNT')
    const collision=(record:Block)=>{
      const all:Block[]=[]
      function walk(b:Block) {
        for(const mesh of b.all('CMSH')) all.push(mesh.one('0000').one('IDTL').one('0000'))
        for(const tag of ['DTAL','CMPT']) for(const part of b.all(tag)) walk(part.one('0000').one('CPST').one('0000'))
      }
      walk(record.one('APPR').one('0003'))
      return all
    }
    function translated(a:Block,b:Block) {
      if(a.data.length!==b.data.length) throw Error('Collision vertex count changed.')
      for(let v=0;v<a.data.length;v+=12) {
        for(const [axis,translation] of [-.25,.5,.75].entries()) {
          if(Math.abs(a.float(v+4*axis)+translation-b.float(v+4*axis))>1e-5)
            throw Error('Native hardpoint or collision vertex has a wrong transform.')
        }
      }
    }
    const records=[]
    for(const path of ['appearance/wp_pistol_flechette.apt','appearance/lod/frn_impl_table_giant_s01.lod']) {
      const {glb,...report}=await staticGlb(library,path)
      const asset={id:'source',kind:'GLB' as const,source:URL.createObjectURL(glb)}
      const model=await makeModel(asset)
      URL.revokeObjectURL(asset.source)
      const doc=append(await starter(new Map(),true),asset,model,'Test asset')
      const lod=report.paths.find(p=>p.endsWith('.lod'))!
      const input=await library.read(lod), base=body(input,'DTLA'), levels=parseDetails(input)
      const hp=points(base), coll=collision(base)
      for(const edit of path.endsWith('.apt') ? ['copy','move','paint'] : ['copy','move']) {
        const move=edit==='move', paint=edit==='paint'
        if(move) model.root.position.set(.25,.5,.75)
        else model.root.position.set(0,0,0)
        if(paint) for(const material of Object.values(doc.materials)) material.color='#336699'
        const files=await preserveStatic(model,doc,library,{path,archive:'client.tre',...report},'edited')
        const patch=await indexTreFiles([new File([(await buildTre(files)).blob],'test.tre')])
        const merged={...library,has:(p:string)=>patch.has(p)||library.has(p),read:(p:string)=>patch.has(p)?patch.read(p):library.read(p)}
        const alias='appearance/edited.apt', target=body(await patch.read(alias),'APT ').one('NAME').text(0,-1)
        const stored=await patch.read(target.startsWith('appearance/')?target:'appearance/'+target)
        const copy=body(stored,'DTLA'), after=parseDetails(stored)
        if(!bytesEqual(base.one('INFO').data,copy.one('INFO').data) || after.length!==levels.length)
          throw Error('The authored detail bands changed.')
        if(!move && !bytesEqual(base.one('APPR').data,copy.one('APPR').data)) throw Error('Unexpected APPR edit.')
        const sockets=points(copy), collisionMeshes=collision(copy)
        if(sockets.length!==hp.length || collisionMeshes.length!==coll.length) throw Error('Lost native metadata.')
        for(const [i,original] of hp.entries()){
          const point=sockets[i]
          if(point.text(48)!==original.text(48)) throw Error('Lost a hardpoint.')
          for(let row=0;row<3;row++) for(let k=0;k<3;k++) {
            const pos=16*row+4*k
            if(Math.abs(original.float(pos)-point.float(pos))>1e-5) throw Error('Hardpoint orientation changed.')
          }
          if(move) for(const [k,shift] of [-.25,.5,.75].entries())
            if(Math.abs(original.float(12+k*16)+shift-point.float(12+k*16))>1e-5) throw Error('Hardpoint moved incorrectly.')
        }
        for(const [i,original] of coll.entries()) {
          const mesh=collisionMeshes[i]
          if(!bytesEqual(original.one('INDX').data,mesh.one('INDX').data)) throw Error('Collision topology changed.')
          if(move) translated(original.one('VERT'),mesh.one('VERT'))
        }
        const shaders=new Set<string>()
        for(const [i,level] of levels.entries()) {
          const next=after[i]
          if(level.id!==next.id || !patch.has(next.path)) throw Error('A level no longer resolves in the patch.')
          if(edit==='copy' && !bytesEqual(await library.read(level.path),await patch.read(next.path)))
            throw Error('Unedited native MSH is not byte-identical.')
          const before=await resolveStatic(library,path,false,i), saved=await resolveStatic(merged,alias,false,i)
          const prev=[...before.shaders].filter(([,materials])=>materials.length).map(([s])=>s)
          const used=[...saved.shaders].filter(([,materials])=>materials.length).map(([s])=>s)
          if(!prev.length || prev.length!==used.length || saved.levels!==levels.length || saved.meshes!==before.meshes)
            throw Error('A shader or mesh was dropped.')
          for(const [j,shader] of used.entries()) {
            shaders.add(shader)
            if(paint){
              if(!patch.has(shader) || shader===prev[j]) throw Error('Missing private shader.')
              const maps=(data:Uint8Array)=>[...new Block(data).text().matchAll(/texture[\\/][\w./\\ -]+\.dds/gi)].map(m=>m[0].replaceAll('\\','/'))
              const source=maps(await library.read(prev[j])), target=maps(await patch.read(shader))
              const changes=target.filter((p,i)=>p!==source[i])
              if(changes.length!==1 || !patch.has(changes[0])) throw Error('Only the diffuse texture binding should change.')
              const originalMap=source[target.indexOf(changes[0])]
              const bytes=await library.read(originalMap)
              const tinted=await patch.read(changes[0])
              if(bytesEqual(tinted,bytes) || !bytesEqual(tinted,tintBlocks(bytes,'#336699')))
                throw Error('The new color did not reach this detail level.')
            } else if(prev[j]!==shader || patch.has(shader)) throw Error('An original shader was replaced.')
          }
          const coords=(root:typeof before.root)=>{
            const values:number[]=[]
            root.traverse(node=>{
              const pos=(node as import('three').Mesh).geometry?.attributes.position
              if(pos) for(let j=0;j<pos.count;j++) values.push(pos.getX(j),pos.getY(j),pos.getZ(j))
            })
            return values
          }
          const original=coords(before.root), edited=coords(saved.root)
          if(!original.length || original.length!==edited.length || original.some((v,k)=>
            Math.abs(v+(move?[.25,.5,.75][k%3]:0)-edited[k])>1e-5)) throw Error('Unexpected LOD vertex transform.')
        }
        const check=await staticGlb(merged,alias)
        if(check.warnings.length || report.paths.filter(p=>p.endsWith('.dds')).some(p=>!check.paths.includes(p)))
          throw Error('Lost an original material texture.')
        records.push({edit,levels:after.length,sockets:sockets.map(p=>p.text(48,-1)),shaders:shaders.size,
          triangles:collisionMeshes.reduce((n,mesh)=>n+mesh.one('INDX').data.length/12,0)})
      }
    }
    return records
  })
  expect(records.map(record=>record.edit)).toEqual(['copy','move','paint','copy','move'])
  for(const weapon of records.slice(0,3)){
    expect(weapon.levels).toBe(3)
    expect(weapon.sockets).toEqual(['muzzle','scope'])
    expect(weapon.shaders).toBe(2)
  }
  for(const prop of records.slice(3)){
    expect(prop.levels).toBe(3)
    expect(prop.triangles).toBe(129)
    expect(prop.shaders).toBeGreaterThan(1)
  }
})
