import { test, expect } from '@playwright/test'
import { openAsBlob } from 'node:fs'
import { resolve } from 'node:path'
import { Box3, Matrix4, Vector3 } from 'three'
import { chunk, floats, form, strings } from '../src/swg'
import { Block } from '../src/swgImport'
import { readTre, treFile } from '../src/tre'
import { appearanceInfo, buildAppearance, transformAppearance } from '../src/npc/collision'

const bounds=new Box3(new Vector3(-2,0,-1), new Vector3(2,3,1))
const geometry={positions:[-2,0,-1, 2,0,-1, 0,3,1], indices:[0,1,2]}
const hardpoint=(name:string)=>chunk('HPNT', floats([1,0,0,2, 0,1,0,1, 0,0,1,0]), strings([name]))
const body=(bytes:Uint8Array)=>new Block(bytes).one('APPR').one('0003')
const idtl=(bytes:Uint8Array)=>body(bytes).one('CMSH').one('0000').one('IDTL').one('0000')

test('native APPR shape options keep visual bounds, collision, HPNT and floor slots separate',()=>{
  for (const mode of ['mesh','sphere','box','none'] as const) {
    const data=buildAppearance(bounds,[hardpoint('muzzle')],mode,geometry)
    expect(appearanceInfo(data)).toMatchObject({extent:'box',collision:mode,triangles:mode==='mesh'?1:0,hardpoints:['muzzle']})
    const blocks=body(data)
    expect(blocks.all('EXBX')).toHaveLength(mode==='box'?2:1)
    expect(blocks.one('FLOR').one('DATA').data).toEqual(new Uint8Array([0]))
    const box=blocks.all('EXBX')[0].one('0001')
    expect(box.one('BOX ').float(0)).toBe(2)
    expect(box.one('BOX ').float(12)).toBe(-2)
    expect(box.one('EXSP').one('0001').one('SPHR').float(12)).toBeCloseTo(Math.sqrt(29)/2)
    expect(transformAppearance(data,new Matrix4())).toEqual(data)
  }
})

test('native CMSH has no count prefixes and uses 32-bit indices, transformed vertices and proper winding',()=>{
  const source=buildAppearance(bounds,[hardpoint('muzzle')],'mesh',geometry)
  const original=source.slice()
  const data=transformAppearance(source,new Matrix4().makeScale(-2,2,2).setPosition(10,4,3))
  const triangles=idtl(data), vertices=triangles.one('VERT'), indices=triangles.one('INDX')
  expect(vertices.data.length).toBe(3*12)
  expect([vertices.float(0),vertices.float(4),vertices.float(8)]).toEqual([14,4,1])
  expect(indices.data.length).toBe(3*4)
  expect([indices.int(),indices.int(4),indices.int(8)]).toEqual([2,1,0])
  const socket=body(data).one('HPTS').one('HPNT')
  expect([socket.float(12), socket.float(28), socket.float(44)]).toEqual([6,6,3])
  expect([socket.float(0),socket.float(20),socket.float(40)]).toEqual([1,1,1])
  expect(source).toEqual(original)
  const edited=transformAppearance(source,new Matrix4().makeTranslation(3,4,5),[hardpoint('hold')])
  expect(body(edited).one('HPTS').one('HPNT').float(12)).toBe(2)
  expect(appearanceInfo(edited).hardpoints).toEqual(['hold'])
  const positions=Array<number>(65537*3).fill(0)
  positions[3]=1; positions[65536*3+1]=1
  const large=buildAppearance(bounds,[],'mesh',{positions,indices:[0,1,65536]})
  expect(idtl(large).one('INDX').int(8)).toBe(65536)
})

test('bad native indices, duplicate sockets, collapsed triangles and lossy transforms are rejected',()=>{
  const mesh=buildAppearance(bounds,[],'mesh',geometry)
  idtl(mesh).one('INDX').view.setUint32(4,3,true)
  expect(()=>appearanceInfo(mesh)).toThrow(/Invalid/)
  expect(()=>buildAppearance(bounds,[],'mesh',{...geometry,indices:[0,1,1]})).toThrow(/triangle/)
  expect(()=>buildAppearance(bounds,[],'mesh',{...geometry,indices:[0,1,3]})).toThrow(/index/)
  expect(()=>buildAppearance(bounds,[hardpoint('Muzzle'),hardpoint('muzzle')],'box')).toThrow(/Duplicate/)
  expect(()=>transformAppearance(buildAppearance(bounds,[],'sphere'),new Matrix4().makeScale(1,2,1))).toThrow(/sphere/)
  expect(()=>transformAppearance(buildAppearance(bounds,[],'box'),new Matrix4().makeRotationZ(.5))).toThrow(/box/)
  const external=form('APPR',form('0003',form('NULL'),form('NULL'),
    form('FLOR',chunk('DATA',new Uint8Array([1]),strings(['building.flr'])))))
  expect(appearanceInfo(external).floor).toBe('building.flr')
  expect(()=>transformAppearance(external,new Matrix4().makeTranslation(2,0,0))).toThrow(/floor/)
  const custom=form('APPR',form('0003',form('NULL'),form('XXXX'),chunk('TEST',new Uint8Array([3]))))
  expect(transformAppearance(custom,new Matrix4())).toEqual(custom)
  expect(()=>transformAppearance(custom,new Matrix4().makeTranslation(2,0,0))).toThrow(/Unsupported/)
})

test('original Pre-CU simple, mesh, component and detail extents survive no-op and translated exports',async()=>{
  const directory=process.env.NPC_ORIGINAL_TRE_DIR
  test.skip(!directory,'Set NPC_ORIGINAL_TRE_DIR to the original Pre-CU client archives.')
  const cases=new Map([
    ['appearance/lod/rock_dath_desertboulder_a2.lod','detail'],
    ['appearance/component/mun_nboo_garage_s01_u01.cmp','mesh'],
    ['appearance/lod/mtns_rock_moss_a8.lod','sphere'],
    ['appearance/lod/ever_palmtree_thk.lod','cylinder'],
    ['appearance/lod/frn_tech_console_sectional_a.lod','box'],
    ['appearance/lod/thm_nboo_imprv_pristine_wall_lg_s01.lod','compound'],
    ['appearance/lod/frn_all_plant_potted_lg_s2.lod','none']
  ])
  const archive=await readTre(await openAsBlob(resolve(directory!,'data_other_00.tre')), {
    skipDigests:true, filter:path=>cases.has(path),
  })
  expect(archive.entries).toHaveLength(cases.size)
  for (const entry of archive.entries) {
    const block=new Block(await treFile(archive,entry))
    const native=block.one(block.text(8,12)).one(block.text(20,24)).one('APPR')
    const source=form('APPR',native.data)
    const info=appearanceInfo(source)
    expect(info.collision,entry.path).toBe(cases.get(entry.path))
    if (info.collision==='mesh') expect(info.triangles).toBeGreaterThan(0)
    expect(transformAppearance(source,new Matrix4())).toEqual(source)
    if (!info.floor) {
      const moved=transformAppearance(source,new Matrix4().makeTranslation(1,2,3))
      expect(appearanceInfo(moved)).toEqual(info)
      expect(moved).not.toEqual(source)
    }
  }
})
