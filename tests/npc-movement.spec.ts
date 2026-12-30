import { test, expect } from '@playwright/test'
import { Box3, BoxGeometry, Matrix4, SphereGeometry, type BufferGeometry } from 'three'
import { Block } from '../src/swgImport'
import { appearanceInfo, buildAppearance, transformAppearance } from '../src/npc/collision'

const body=(bytes:Uint8Array)=>new Block(bytes).one('APPR').one('0003')
const parts=(bytes:Uint8Array)=>body(bytes).one('CMPT').one('0000').one('CPST').one('0000')

function fixture(...meshes:BufferGeometry[]) {
  const positions:number[]=[], indices:number[]=[]
  for (const g of meshes) {
    const first=positions.length/3
    for(const v of g.attributes.position.array)positions.push(v)
    for(const index of g.index!.array)indices.push(first+index)
  }
  const bounds=new Box3().setFromArray(positions)
  return {
    solid:buildAppearance(bounds,[],'solid',{positions,indices}),
    mesh:buildAppearance(bounds,[],'mesh',{positions,indices}),
  }
}

test('a closed beacon keeps the original ray mesh and a fitted outer sphere for native movement',()=>{
  const {solid,mesh}=fixture(new SphereGeometry(.52,40,24),new SphereGeometry(.39,32,24))
  const readSphere=(bytes:Uint8Array)=>parts(bytes).one('EXSP').one('0001').one('SPHR')
  const info=appearanceInfo(solid)
  expect(info.collision).toBe('mesh + sphere')
  expect(info.triangles).toBeGreaterThan(3000)
  expect(appearanceInfo(mesh)).toEqual({...info,collision:'mesh'})
  expect(Buffer.from(parts(solid).one('CMSH').data).equals(Buffer.from(body(mesh).one('CMSH').data))).toBe(true)
  expect(readSphere(solid).float(12)).toBeCloseTo(.52,6)
  const moved=transformAppearance(solid,new Matrix4().makeScale(2,2,2).setPosition(12,1,-3))
  expect(appearanceInfo(moved)).toEqual(info)
  const s=readSphere(moved)
  expect([s.float(0),s.float(4),s.float(8)]).toEqual([12,1,-3])
  expect(s.float(12)).toBeCloseTo(1.04,6)
  const vert=parts(moved).one('CMSH').one('0000').one('IDTL').one('0000').one('VERT')
  expect(vert.float(4)).toBeCloseTo(2.04,6)
})

test('a rigid box gets a simple movement shape, a shell with a missing patch does not become a closed ball',()=>{
  const {solid}=fixture(new BoxGeometry(4,4,4))
  expect(appearanceInfo(solid)).toMatchObject({collision:'mesh + box',triangles:12})
  const proxy=parts(solid).one('EXBX').one('0001').one('BOX ')
  expect([proxy.float(0),proxy.float(12)]).toEqual([2,-2])
  const open=new SphereGeometry(.5,16,16)
  open.setIndex(Array.from(open.index!.array).slice(3))
  expect(appearanceInfo(fixture(open).solid).collision).toBe('mesh + box')
})

test('sparse posts retain the walkable gap instead of filling the full bounding box',()=>{
  const {solid}=fixture(new BoxGeometry(.4,3,.4).translate(-2,1.5,0),new BoxGeometry(.4,3,.4).translate(2,1.5,0))
  const proxies=parts(solid).all('EXBX')
  expect(proxies.length).toBeGreaterThan(1)
  expect(proxies.length).toBeLessThanOrEqual(27)
  expect(appearanceInfo(solid)).toMatchObject({collision:'mesh + '+proxies.length+' boxes',triangles:24})
  for(const proxy of proxies) {
    const bounds=proxy.one('0001').one('BOX ')
    expect(bounds.float(0)<-1.7 || bounds.float(12)>1.7).toBe(true)
  }
})
