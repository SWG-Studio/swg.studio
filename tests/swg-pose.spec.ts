import {test,expect} from '@playwright/test'
import * as T from 'three'
import {swgFiles} from '../src/swg'
import {transform,type Item} from '../src/project'

test('preserve a held joint pose relative to a rotated bind without creating motion at rest',()=>{
  const bone=new T.Bone()
  bone.name='wrist'
  bone.rotation.x=Math.PI/3
  bone.position.y=.5
  const geometry=new T.BoxGeometry()
  const n=geometry.attributes.position.count
  geometry.setAttribute('skinIndex',new T.Uint16BufferAttribute(new Uint16Array(n*4),4))
  geometry.setAttribute('skinWeight',new T.Float32BufferAttribute(Float32Array.from({length:n*4},(_,i)=>i%4?0:1),4))
  const mesh=new T.SkinnedMesh(geometry,new T.MeshStandardMaterial())
  mesh.add(bone)
  mesh.updateMatrixWorld()
  mesh.bind(new T.Skeleton([bone]))
  const item:Item={...transform(bone),name:bone.name,keys:{}}
  const pack=()=>swgFiles(mesh,'held','',{items:new Map([[bone,item]]),fps:30,loop:true})
  expect(Object.keys(pack()).some(key=>key.startsWith('animation/'))).toBe(false)
  const model:Item={name:'model',...transform(mesh),keys:{
    position:{0:[0,0,0],15:[1,0,0],30:[1,0,2]},rotation:{0:[0,0,0],30:[0,90,0]}
  }}
  const items=new Map<T.Object3D,Item>([[mesh,model],[bone,item]])
  expect(swgFiles(mesh,'travel','',{items,fps:30})['animation/travel.ans']).toBeUndefined()
  const walk=Buffer.from(swgFiles(mesh,'travel','',{items,fps:30,rootMotion:true})['animation/travel.ans'])
  const travel=walk.indexOf('LOCT')+8,turn=walk.indexOf('LOCR')+8
  expect(walk.readFloatLE(travel)).toBeCloseTo(3)
  expect(walk.readFloatLE(travel+8+15*14)).toBeCloseTo(-1)
  expect(walk.readFloatLE(travel+16+30*14)).toBeCloseTo(2)
  expect(walk.readFloatLE(turn+12+30*18)).toBeCloseTo(-Math.SQRT1_2)
  item.rotation=[90,0,0]
  item.position=[.1,.5,0]
  const clip=Buffer.from(pack()['animation/held.ans'])
  expect(clip.includes('AROT')).toBe(false)
  expect(clip.includes('ATRN')).toBe(false)
  expect(clip.readInt32LE(36)).toBe(1)
  const info=clip.indexOf('wrist\0')+6
  const q=clip.indexOf('SROT')+8+16*clip.readInt32LE(info+1)
  expect(clip.readFloatLE(q)).toBeCloseTo(Math.cos(Math.PI/12),6)
  expect(clip.readFloatLE(q+4)).toBeCloseTo(Math.sin(Math.PI/12),6)
  expect(clip.readFloatLE(clip.indexOf('STRN')+8+4*clip.readInt32LE(info+9))).toBeCloseTo(-.1,6)
  item.scale=[2,1,1]
  expect(pack).toThrow(/unit scale/)
})
