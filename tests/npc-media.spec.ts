import {test,expect} from '@playwright/test'
import {inspectFields,updateField} from '../src/npc/structured'
import {crossedMessages} from '../src/swgEvents'

const encoder=new TextEncoder()
function binary(size:number,tags:Record<number,string>,words:Record<number,number>){
  const data=new Uint8Array(size),view=new DataView(data.buffer)
  for(const [offset,value] of Object.entries(tags))data.set(encoder.encode(value),Number(offset))
  for(const [offset,value] of Object.entries(words))view.setUint32(Number(offset),value,true)
  return data
}
function change(data:Uint8Array,label:string,value:string){
  const field=inspectFields(data)?.fields.find(f=>f.label.includes(label))
  if(!field)throw Error('Missing '+label)
  return updateField(data,field,value)
}

test('message clock delivers skipped frames and wraps only the destination loop',()=>{
  const events=[{frame:0,name:'draw'},{frame:4,name:'fire1'},{frame:7,name:'fire2'},{frame:11,name:'footstep'}]
  const hits=crossedMessages(events,-1,26,15,10)
  expect(hits.map(h=>h.at)).toEqual([0,4,7,11,16,21,26])
  expect(crossedMessages(events,4,7,15,10).map(h=>h.event.name)).toEqual(['fire2'])
  expect(crossedMessages(events,11,28,15)).toEqual([])
  expect(crossedMessages(events,16,16,15,10)).toEqual([])
})

test('audio and movie timing updates preserve encoded data',()=>{
  const wave=binary(48,{0:'RIFF',8:'WAVEfmt ',36:'data'},{4:40,16:16,20:0x20001,24:44100,28:176400,32:0x100004,40:4,44:0x12345678})
  const edited=change(wave,'Playback rate','22050')
  expect(new DataView(edited.buffer).getUint32(28,true)).toBe(88200)
  expect(change(edited,'Playback rate','44100')).toEqual(wave)
  expect(()=>change(wave,'Playback rate','0')).toThrow()
  const bik=binary(56,{0:'BIKi'},{4:48,8:1,20:640,24:480,28:30,32:1})
  expect(change(bik,'numerator','24').slice(32)).toEqual(bik.slice(32))
  expect(()=>change(bik,'denominator','0')).toThrow()
})

test('DirectInput effect records preserve padding and bound gain',()=>{
  const force=binary(264,{0:'RIFF',8:'FORC',28:'LIST',36:'efctPulse'},{32:228,104:56,112:5000,120:10000})
  expect(change(force,'Gain','5000')[120]).toBe(0x88)
  expect(()=>change(force,'Gain','10001')).toThrow()
  expect(()=>inspectFields(force.slice(0,140))).toThrow()
})

test('terrain and DDS fields preserve origins, mip boundaries and alpha',()=>{
  const tga=binary(22,{},{})
  tga[2]=2;tga[12]=1;tga[14]=1;tga[16]=32;tga.set([22,33,44,55],18)
  expect([...change(tga,'Multiply','#ff0000').slice(18)]).toEqual([0,0,44,55])
  const dds=binary(132,{0:'DDS '},{4:124,12:1,16:1,28:1,76:32,80:65,88:32,92:0xff0000,96:0xff00,100:255,128:0xaabbccdd})
  expect([...change(dds,'Multiply','#00ff00').slice(128)]).toEqual([0,204,0,170])
  expect(inspectFields(dds.slice(0,130))).toBeUndefined()
})

test('source fields preserve surrounding syntax, comments and line endings',()=>{
  const src=encoder.encode('[Renderer]\r\n  quality = fine  ; local\r\n#include "shaders/test.inc"\r\n')
  const next=change(src,'quality','medium')
  expect(new TextDecoder().decode(next)).toEqual(new TextDecoder().decode(src).replace('fine','medium'))
  expect(()=>change(next,'include','../escape')).toThrow()
  expect(()=>change(next,'quality','low\nother=1')).toThrow()
})
