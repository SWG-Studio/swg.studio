import { test, expect } from '@playwright/test'
import { openAsBlob } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import * as T from 'three'
import { indexTreFiles } from '../src/npc/treLibrary'
import { chunk, floats, form, ints, strings } from '../src/swg'
import { Block, buildSwgSkin } from '../src/swgImport'
import { readZones } from '../src/npc/clothing'
import { fitClothing } from '../src/npc/fitClothing'
import { treCrc } from '../src/tre'
import { characterFiles, npcReferenceFiles, type GameCharacter } from '../src/swgCharacter'
import { prepareSkeletalDetails } from '../src/npc/skeletalDetails'
import { bakeSkeletalPoints, readSkeletalPoints, writeSkeletalPoints } from '../src/npc/skeletalPoints'
import { fitMobileCollision, originalMobileCollision, preserveMobileCollision } from '../src/npc/skeletalCollision'
import { validateNpc } from '../src/npc/validation'

const stem='test_guard', sat='appearance/'+stem+'.sat', mesh='appearance/mesh/'+stem, skeleton='appearance/skeleton/'+stem+'.skt'
function actor():GameCharacter {
  const geometry=new T.PlaneGeometry(1,2,40,40), joints=['root','LeftHand','RightHand'].map((name,i)=>({
    name,parent:i?0:-1,position:new T.Vector3((i===1?-.5:i===2?.5:0),i?.5:0,0),rotation:new T.Quaternion(),
  }))
  const {position,normal,uv}=geometry.attributes
  const indices=Array.from(geometry.index!.array)
  const channels=Array.from({length:position.count},(_,i)=>position.getX(i))
  const surfaces=[false,true].map((cutout,k)=>({
    name:k?'cloth':'body',cutout,indices,positions:Array.from(position.array),normals:Array.from(normal.array),uvs:Array.from(uv.array),
    joints:channels.flatMap(x=>[0,x<0?1:2,0,0]),weights:channels.flatMap(x=>[1-Math.abs(x),Math.abs(x),0,0]),material:new T.MeshStandardMaterial(),
    image:[4,2,1].map(width=>({width,height:width,data:new Uint8ClampedArray(width*width*4).fill(255)})),
  }))
  return {height:2,levels:4,joints,surfaces,hardpoints:bakeSkeletalPoints([],joints.map(j=>j.name),1,new Map()),
    collision:fitMobileCollision(surfaces),motions:['idle','walk','run'].map((id,i)=>({id,loop:true,frames:1,speed:i,
      positions:joints.map(()=>new Float32Array(6)),rotations:joints.map(()=>new Float32Array([0,0,0,1,0,0,0,1]))}))}
}

test('rebuilt clothing masks retain combinations and open seams across all four LODs',async()=>{
  await prepareSkeletalDetails(4)
  const rig=actor(), skin=rig.surfaces[0]
  rig.surfaces=[skin]
  const table={names:['left','right'],combinations:[[0],[1],[0,1]],covers:[1,0],full:[0,1],layer:0}
  skin.mask={table,triangles:[]}
  for(let i=0;i<skin.indices.length;i+=3){
    const x=skin.indices.slice(i,i+3).reduce((sum,k)=>sum+skin.positions[k*3],0)
    skin.mask.triangles.push(x<0?0:1)
  }
  const files=characterFiles(rig,stem,'Guard')
  expect(validateNpc(stem,files)).toContain('4 skeletal detail levels')
  const sk=new Block(files[skeleton]).one('SLOD').one('0000').all('SKTM')[0].one('0002')
  for(let i=0;i<4;i++){
    const body=new Block(files[mesh+'_l'+i+'.mgn']).one('SKMG').one('0004')
    expect(readZones(body)).toEqual(table)
    const {surfaces:[surface]}=buildSwgSkin([{sk,attach:''}],[body],()=>false)
    const {table:copy,triangles}=surface.userData.swgClothing
    expect(copy).toEqual(table)
    const g=surface.geometry
    expect(triangles.length).toBe(g.index!.count/3)
    expect(new Set(triangles)).toEqual(new Set([0,1]))
    expect(triangles.every((id:number,t:number)=>[0,1,2].every(k=>{
      const x=g.attributes.position.getX(g.index!.getX(t*3+k))
      return id===0?x<=0:x>=0
    }))).toBe(true)
  }
  const candidate=actor().surfaces[0]
  await fitClothing([candidate],{read:async p=>files[p]},sat)
  expect(candidate.mask?.triangles).toEqual(skin.mask.triangles)
  const bad=new Block(files[mesh+'_l3.mgn']).one('SKMG').one('0004').one('PSDT').one('PRIM').one('OITL')
  bad.view.setInt16(4,3,true)
  expect(()=>validateNpc(stem,files)).toThrow(/clothing zone/)
})

test('separate wearable layers survive export without hiding equal layers',async()=>{
  await prepareSkeletalDetails(4)
  const rig=actor()
  rig.surfaces.forEach((s,i)=>{
    s.mask={table:{names:['arm','chest'],combinations:[[0,1]],full:i?[]:[0,1],covers:i?[0,1]:[],layer:i},triangles:Array(s.indices.length/3).fill(i?-1:0)}
  })
  const files=characterFiles(rig,stem,'Guard')
  validateNpc(stem,files)
  const sk=new Block(files[skeleton]).one('SLOD').one('0000').all('SKTM')[0].one('0002')
  for(let i=0;i<4;i++){
    const layers=['','_2'].map(s=>new Block(files[mesh+s+'_l'+i+'.mgn']).one('SKMG').one('0004'))
    const load=(outfit:boolean)=>buildSwgSkin([{sk,attach:''}],layers,()=>false,new Set(),outfit).surfaces
    expect(load(false)).toHaveLength(2)
    const visible=load(true)
    expect(visible).toHaveLength(1)
    expect(visible[0].userData.swgClothing.table.layer).toBe(1)
  }
})

test('each reduced MGN keeps the same skin, native sockets, material slots and bind skeleton',async()=>{
  await prepareSkeletalDetails(4)
  const files=characterFiles(actor(),stem,'Guard'), report=validateNpc(stem,files)
  expect(report).toContain('4 skeletal detail levels')
  expect(report).toContain('Skeletal hardpoints: 2')
  expect(report).toContain('Mobile collision: Height 2 m')
  expect(report).toContain('effect/a_punchout.eft')
  const binds=new Block(files[skeleton]).one('SLOD').one('0000')
  expect(binds.all('SKTM')).toHaveLength(4)
  const names=new Block(files[mesh+'.lmg']).one('MLOD').one('0000').all('NAME')
  const triangles:number[]=[]
  expect(names).toHaveLength(4)
  for(const [i,name] of names.entries()){
    expect(name.text(0,-1)).toBe(mesh+'_l'+i+'.mgn')
    const mgn=new Block(files[name.text(0,-1)]).one('SKMG').one('0004')
    expect(readSkeletalPoints(mgn).map(p=>p.name)).toEqual(['hold_l','hold_r'])
    expect(mgn.all('PSDT')).toHaveLength(2)
    triangles.push(mgn.all('PSDT').reduce((n,p)=>n+p.one('PRIM').one('ITL ').int(),0))
  }
  expect(triangles[0]).toEqual(6400)
  for(let i=1;i<4;i++)expect(triangles[i]).toBeLessThan(triangles[i-1])
  const damaged={...files}
  delete damaged[mesh+'_l2.mgn']
  expect(()=>validateNpc(stem,damaged)).toThrow(/Missing NPC file/)
  const wrong={...files,[mesh+'_l3.mgn']:files[mesh+'_l0.mgn']}
  expect(()=>validateNpc(stem,wrong)).toThrow(/must reduce/)
  const incomplete={...files,[mesh+'.lmg']:form('MLOD',form('0000',chunk('INFO',new Uint8Array([1,0])),chunk('NAME',names[0].data)))}
  expect(()=>validateNpc(stem,incomplete)).toThrow(/detail counts disagree/)
  await expect(prepareSkeletalDetails(5)).rejects.toThrow()
})

test('native fade draws face skin before mouth and eyes without changing unrelated shader or DDS assignments',async()=>{
  await prepareSkeletalDetails(2)
  const model=actor(),base=model.surfaces[0]
  model.levels=2
  for(const [stem,skin] of [['probe_hum_m','hum_m_face'],['probe_hum_f','hum_f_face'],['x','Head'],['guard','Body']]){
    const names=['arm','jacket','hands','hat',skin,'hum_m_eye','hum_m_mouth']
    model.surfaces=names.map(name=>({...base,name,indices:base.indices.slice(0,1200)}))
    const files=characterFiles(model,stem,'Guard')
    expect(validateNpc(stem,files)).toContain('2 skeletal detail levels')
    const original=names.map((_,i)=>'shader/'+stem+'_'+(i+1)+'_hair_skin.sht')
    for(const level of [0,1]){
      const mesh=new Block(files['appearance/mesh/'+stem+'_l'+level+'.mgn']).one('SKMG').one('0004')
      const paths=mesh.all('PSDT').map(part=>part.one('NAME').text(0,-1))
      expect(paths.slice(0,4)).toEqual(original.slice(0,4))
      expect(new Set(paths)).toEqual(new Set(original))
      expect(treCrc(paths[4])).toBeLessThan(Math.min(treCrc(paths[5]),treCrc(paths[6])))
      for(const [i,path] of paths.entries()){
        const shader=new Block(files[path]).one('SSHT').one('0000')
        expect(shader.one('TXMS').one('TXM ').one('0001').one('NAME').text(0,-1)).toBe('texture/'+stem+'_'+(i+1)+'.dds')
      }
    }
  }
})

test('native KFAT lookup finds lowercase joints in CRC order and retains the original channel indices',()=>{
  const model=actor()
  model.levels=1
  model.hardpoints=[]
  const names=['Root','Head','Hand']
  model.joints.forEach((joint,i)=>{joint.name=names[i]})
  model.motions[0].positions.forEach((p,i)=>{p[3]=i+1})
  const files=characterFiles(model,stem,'Guard')
  validateNpc(stem,files)
  const path='appearance/animation/'+stem+'_idle.ans'
  const clip=new Block(files[path]).one('KFAT').one('0003')
  const transforms=clip.one('XFRM').all('XFIN')
  const channels=clip.one('ATRN').all('CHNL')
  // Independent native CrcString keys for hand, root and head, in unsigned
  // order, are 131557208, 556625838 and 3174230124 respectively.
  expect(transforms.map(t=>t.text(0,t.data.indexOf(0)))).toEqual(['hand','root','head'])
  for(const [k,original] of [2,0,1].entries()){
    const record=transforms[k],at=record.data.indexOf(0)+1
    const channel=record.int(at+9)
    expect(record.int(at+5)).toBe(8)
    expect(channel).toBe(original)
    expect(channels[channel].float(16)).toBeCloseTo(model.joints[original].position.x-(original+1))
  }
  // 'hand' and 'root' are the same size. Swap their names without disturbing
  // the file layout to reproduce the legacy lookup failure.
  transforms[0].data.set(new TextEncoder().encode('root'))
  transforms[1].data.set(new TextEncoder().encode('hand'))
  expect(()=>validateNpc(stem,files)).toThrow(/native CRC order/)
})

test('standing clips stay stationary and native LOCT frame numbers never wrap',()=>{
  const model=actor()
  model.levels=1
  model.motions[0].speed=3
  const files=characterFiles(model,stem,'Guard')
  const clip=(role:string)=>new Block(files['appearance/animation/'+stem+'_'+role+'.ans']).one('KFAT').one('0003')
  expect(clip('idle').all('LOCT')).toHaveLength(0)
  const walk=clip('walk').one('LOCT')
  expect(walk.view.getInt16(20,true)).toBe(1)
  expect(walk.float(30)).toBeCloseTo(1/30)
  model.motions[1].frames=32768
  expect(()=>characterFiles(model,stem,'Guard')).toThrow(/walk locomotion clip/)
})

test('morph-dependent DYN attachments bake their selected pose and do not shadow existing bones',()=>{
  const one=new Uint8Array([1,0])
  const hpts=form('HPTS',chunk('DYN ',one,strings(['earring_l','head']),floats([1,0,0,0,.1,.3,.2])))
  const deltas=chunk('HPTS',one,new Uint8Array(2),floats([.2,0,.1,0,1,0,0]))
  const body=new Block(form('0004',hpts,form('BLTS',form('BLT ',chunk('INFO',ints(0,0),strings(['wide'])),deltas)))).one('0004')
  const source=readSkeletalPoints(body)
  expect(source[0].dynamic).toBe(true)
  const baked=bakeSkeletalPoints(source,['Head','rWrist','hold_r'],2,new Map([['wide',.5]]))
  expect(baked).toHaveLength(1)
  const bind=readSkeletalPoints(new Block(writeSkeletalPoints(baked)))[0]
  expect(bind.dynamic).toBe(false)
  expect(bind.parent).toBe('Head')
  expect(bind.position[0]).toBeCloseTo(.4)
  expect(bind.position[2]).toBeCloseTo(.5)
  expect(bind.rotation[0]).toBeCloseTo(Math.SQRT1_2)
  expect(bind.rotation[1]).toBeCloseTo(Math.SQRT1_2)
  expect(()=>bakeSkeletalPoints(source,['foot'],1,new Map())).toThrow(/needs joint/)
  expect(()=>readSkeletalPoints(new Block(form('HPTS',chunk('STAT',one))))).toThrow()
  expect(()=>writeSkeletalPoints([{...bind,position:[Infinity,0,0]}])).toThrow()
})

test('mobile inheritance needs a matching SAT, preserves child values and rejects invalid chains',async()=>{
  const path='appearance/hum_m.sat', template='object/mobile/shared_human_male.iff'
  const source={path,archive:'client',meshes:1,bones:1,textures:0,paths:[],warnings:[]}
  const parent='object/mobile/skeleton/shared_humanoid.iff'
  const value=(key:string,n:number)=>chunk('XXXX',strings([key]),new Uint8Array([1,32]),floats([n]))
  const mobile=(base:string,appearance:string,...fields:Uint8Array[])=>form('SCOT',
    form('DERV',chunk('XXXX',strings([base]))),form('0012',...fields),
    form('STOT',form('SHOT',form('0007',chunk('XXXX',strings(['appearanceFilename']),
      appearance?new Uint8Array([1]):new Uint8Array([0]),appearance?strings([appearance]):new Uint8Array())))))
  const files:Record<string,Uint8Array>={
    [template]:mobile(parent,'',value('collisionOffsetZ',0)),
    [parent]:mobile('',path,value('collisionRadius',.5),value('collisionOffsetZ',2)),
  }
  const lib={has:(p:string)=>Object.hasOwn(files,p),read:async(p:string)=>files[p]}
  expect(await originalMobileCollision(source,lib)).toEqual({collisionRadius:.5,collisionOffsetZ:0})
  expect(await originalMobileCollision({...source,path:'appearance/rod_m.sat',template},lib)).toEqual({})
  files[template]=mobile(parent,'appearance/rod_m.sat')
  expect(await originalMobileCollision(source,lib)).toEqual({})
  files[template]=mobile(parent,path)
  files[parent]=mobile(template,'')
  await expect(originalMobileCollision(source,lib)).rejects.toThrow(/Cyclic/)
  files[parent]=mobile('object/mobile/../shared_unknown.iff','')
  await expect(originalMobileCollision(source,lib)).rejects.toThrow(/Invalid parent/)
  const link=(i:number)=>'object/mobile/shared_base_'+i+'.iff'
  files[parent]=mobile(link(0),'')
  for(let i=0;i<16;i++)files[link(i)]=mobile(link(i+1),'')
  await expect(originalMobileCollision(source,lib)).rejects.toThrow(/too deep/)
})

test('native mobiles retain explicit and inherited collision dimensions in new shared templates',async()=>{
  const dir=process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!dir,'Set NPC_ORIGINAL_TRE_DIR for original client data.')
  test.setTimeout(150000)
  const archives=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p))
  const lib=await indexTreFiles(await Promise.all(archives.map(async name=>Object.assign(await openAsBlob(resolve(dir!,name)),{name}) as File)))
  const path='appearance/bantha.sat'
  const files=npcReferenceFiles(stem,'Guard',path)
  await preserveMobileCollision(files,stem,{path,archive:'client',meshes:1,bones:1,textures:0,paths:[],warnings:[]},lib)
  const summary=validateNpc(stem,files,lib)
  expect(summary).toContain('Radius 1.7 m')
  expect(summary).toContain('Length 4.3 m')
  for(const key of ['hum','rod','bth','mon','trn','twk','wke','zab'])for(const gender of ['m','f']){
    const path='appearance/'+key+'_'+gender+'.sat'
    const source={path,archive:'client',meshes:1,bones:1,textures:0,paths:[],warnings:[]}
    expect(await originalMobileCollision(source,lib)).toEqual({collisionHeight:Math.fround(1.8),collisionRadius:.5,
      collisionOffsetX:0,collisionOffsetZ:0,collisionLength:1.5})
  }
  const head=new Block(await lib.read('appearance/mesh/rod_m_head_l0.mgn')).one('SKMG').one('0004')
  expect(readSkeletalPoints(head).map(p=>p.name)).toEqual(['earring_l','earring_r'])
})

test('an imported Rodian rebuilds with skinned detail levels and both native ear attachments',async({page})=>{
  const dir=process.env.NPC_TRE_DIR
  test.skip(!dir,'Set NPC_TRE_DIR for local game data.')
  test.setTimeout(150000)
  await page.goto('/')
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const archives=(await readdir(dir!)).filter(p=>/\.tre$/i.test(p)).map(p=>resolve(dir!,p))
  await page.getByLabel('SWG archives').setInputFiles(archives)
  await page.getByLabel('Search SWG files').fill('appearance/rod_m.sat')
  await button('Open in editor').click()
  await button('Edit NPC').click()
  await button('Pack NPC').click()
  await page.getByRole('radio',{name:'New TRE'}).click()
  await page.getByLabel('Appearance',{exact:true}).selectOption('edit')
  await page.getByText(/Game details ·/).click()
  await page.getByLabel('Detail levels').selectOption('4')
  await page.getByLabel('File name').fill(stem)
  const pending=page.waitForEvent('download',{timeout:30000})
  await button('Save TRE').click()
  const archive=new File([new Uint8Array(await readFile(await (await pending).path()))],'test.tre')
  const lib=await indexTreFiles([archive])
  expect(lib.has(sat)).toBe(true)
  const files=Object.fromEntries(await Promise.all(lib.entries.map(async p=>[p,await lib.read(p)])))
  const summary=validateNpc(stem,files)
  expect(summary).toMatch(/[234] skeletal detail levels/)
  expect(summary).toContain('Radius 0.5 m')
  expect(summary).toContain('Length 1.5 m')
  expect(summary).toContain('earring_l')
  expect(summary).toContain('earring_r')
})
