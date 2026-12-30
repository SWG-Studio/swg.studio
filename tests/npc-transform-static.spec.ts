import { test, expect } from '@playwright/test'
import { Matrix4, Vector3 } from 'three'
import { chunk, floats, form, ints, strings } from '../src/swg'
import { Block } from '../src/swgImport'
import { transformNativeGeometry } from '../src/npc/transformStatic'

const appr=form('APPR',form('0003',form('NULL'),form('NULL'),form('HPTS'),form('FLOR',chunk('DATA',new Uint8Array([0])))))
const transform=new Matrix4().makeRotationY(Math.PI/2).scale(new Vector3(2,1,3)).setPosition(4,5,6)
function object(version:'0000'|'0001'|'legacy', badSort=false) {
  const legacy=version==='legacy', wide=version!=='0001'
  const vertex=(x:number,y:number)=>[floats([x,y,0, 1,1,0]),ints(-23562),floats([.25,.5, 1,-1,0,-1])]
  const data=chunk('DATA',...vertex(1,0),...vertex(2,1),...vertex(3,1))
  const vertices=form('VTXA',form(wide?'0002':'0003',chunk('INFO',ints(0xd20d,3)),data))
  const indices=wide ? ints(0,1,2) : new Uint8Array([0,0,1,0,2,0])
  const sidx=chunk('SIDX',ints(badSort?3:2),floats([1,0,0]),ints(3),indices,floats([0,1,0]),ints(3),indices)
  const primitive=form(legacy?'0001':version,chunk('INFO',legacy?ints(9):new Uint8Array([9,0,0,0,1,1])),vertices,
    chunk('INDX',legacy?new Uint8Array():ints(3),indices),...(legacy?[]:[sidx]))
  const group=form('0001',chunk('NAME',strings(['shader/paint.sht'])),chunk('INFO',ints(1)),primitive)
  return form('MESH',form('0005',appr,form('SPS ',form(legacy?'0000':'0001',chunk('CNT ',ints(1)),group))))
}
function close(v:Block, start:number, x:number,y:number,z:number) {
  expect(v.float(start)).toBeCloseTo(x)
  expect(v.float(start+4)).toBeCloseTo(y)
  expect(v.float(start+8)).toBeCloseTo(z)
}

for (const version of ['0000','0001','legacy'] as const) test('native transform preserves attributes, buffers and shader paths for '+version,()=>{
  const bytes=object(version), copy=bytes.slice()
  expect(transformNativeGeometry(bytes,new Matrix4())).toEqual(bytes)
  const moved=transformNativeGeometry(bytes,transform)
  expect(bytes).toEqual(copy)
  expect(moved.length).toBe(bytes.length)
  const read=(data:Uint8Array)=>new Block(data).one('MESH').one('0005')
  const group=(data:Uint8Array)=>read(data).one('SPS ').one(version==='legacy'?'0000':'0001').one('0001')
  expect(group(moved).one('NAME').text()).toBe('shader/paint.sht\0')
  expect(read(moved).one('APPR').data).toEqual(read(bytes).one('APPR').data)
  const part=(data:Uint8Array)=>group(data).one(version==='legacy'?'0001':version)
  const next=part(moved), before=part(bytes)
  expect(next.one('INDX').data).toEqual(before.one('INDX').data)
  const raw=next.one('VTXA').one(version==='0001'?'0003':'0002').one('DATA')
  close(raw,0,4,5,4)
  close(raw,12,0,2/Math.sqrt(5),-1/Math.sqrt(5))
  expect(raw.int(24)).toBe(-23562)
  expect([raw.float(28),raw.float(32),raw.float(48)]).toEqual([.25,.5,-1])
  close(raw,36,0,-1/Math.sqrt(5),-2/Math.sqrt(5))
  close(raw,52,4,6,2)
  if (version!=='legacy') {
    const sorted=next.one('SIDX')
    close(sorted,4,0,0,-1)
    close(sorted,version==='0001'?26:32,0,1,0)
    expect(sorted.data.subarray(16)).toEqual(before.one('SIDX').data.subarray(16))
  }
})

test('radar, test and write geometry moves without changing the component transform, references or APPR',()=>{
  const idtl=form('IDTL',form('0000',chunk('VERT',floats([1,0,0, 0,0,0, 0,0,1])),chunk('INDX',ints(0,1,2))))
  const part=chunk('PART',strings(['mesh/tool.msh']),floats([1,0,0,0,0,1,0,0,0,0,1,0]))
  const child=form('DATA',chunk('CHLD',ints(0),strings(['mesh/tool.msh'])))
  for (const tag of ['DTLA','CMPA']) {
    const version=tag==='DTLA'?'0007':'0005'
    const names=tag==='DTLA'?['RADR','TEST','WRIT']:['RADR']
    const file=form(tag,form(version,appr,tag==='DTLA'?child:part,...names.map(name=>form(name,chunk('INFO',ints(1)),idtl))))
    const read=(bytes:Uint8Array)=>new Block(bytes).one(tag).one(version)
    const moved=read(transformNativeGeometry(file,transform))
    for (const name of names) close(moved.one(name).one('IDTL').one('0000').one('VERT'),0,4,5,4)
    for (const name of ['APPR',tag==='DTLA'?'DATA':'PART']) expect(moved.one(name).data).toEqual(read(file).one(name).data)
  }
})

test('retain original undefined DOT3 frames but reject a partially damaged tangent',()=>{
  const bytes=object('0001')
  const raw=(data:Uint8Array)=>new Block(data).one('MESH').one('0005').one('SPS ').one('0001')
    .one('0001').one('0001').one('VTXA').one('0003').one('DATA')
  const original=raw(bytes)
  original.view.setUint32(36,0xffc00000,true)
  expect(()=>transformNativeGeometry(bytes,transform)).toThrow()
  original.view.setUint32(40,0xffc00000,true)
  original.view.setUint32(44,0xffc00000,true)
  expect(raw(transformNativeGeometry(bytes,transform)).data.subarray(36,52)).toEqual(original.data.subarray(36,52))
})

test('refuse malformed geometry and mirroring in the preservation path',()=>{
  expect(()=>transformNativeGeometry(object('0001',true),transform)).toThrow(/SIDX/)
  expect(()=>transformNativeGeometry(object('0001'),new Matrix4().makeScale(-1,1,1))).toThrow(/transform/)
  expect(()=>transformNativeGeometry(form('MESH',form('0005',appr)),transform)).toThrow(/SPS/)
  expect(()=>transformNativeGeometry(form('DTLA',form('0007',form('TEST',chunk('INFO',ints(1))))),transform)).toThrow(/TEST/)
})
