import type { Block } from '../swgImport'
import { chunk, ints, strings } from '../swg'

/** Each MGN has a local namespace. A combination hides a triangle only when
 * every named region in it is covered by a higher layer. -1 is always visible. */
export type ZoneTable = {
  names:string[], combinations:number[][], full:number[], covers:number[], layer:number
}
export type ClothingMask = { table:ZoneTable, triangles:number[] }

function check(ok:unknown):asserts ok {
  if (!ok) throw Error('Invalid SWG clothing occlusion data.')
}

export function validateZones(t:ZoneTable) {
  const ids=(a:number[])=>Array.isArray(a) && a.length<=256 &&
    a.every(i=>Number.isInteger(i) && i>=0 && i<t.names.length)
  check(t && Array.isArray(t.names) && t.names.length<=256 &&
    t.names.every(name=>typeof name==='string' && /^[ -~]{1,127}$/.test(name)) &&
    Array.isArray(t.combinations) && t.combinations.length<=1024 && t.combinations.every(ids) &&
    ids(t.full) && ids(t.covers) && Number.isInteger(t.layer) && t.layer>=-32768 && t.layer<=32767)
}

export function readZones(mesh:Block):ZoneTable|undefined {
  const info=mesh.one('INFO').view
  if (info.byteLength<44) return
  const [n,c,z,layer]=[36,38,40,42].map(offset=>info.getInt16(offset,true))
  const optional=(tag:string)=>{
    const all=mesh.all(tag)
    check(all.length<=1)
    return all[0]
  }
  const namesBlock=optional('OZN '), fullBlock=optional('FOZC'), combos=optional('OZC '), coversBlock=optional('ZTO ')
  if (!n && !c && !z && !layer && !namesBlock && !fullBlock && !combos && !coversBlock) return
  check(n>=0 && n<=256 && c>=0 && c<=1024 && z>=0 && z<=256)
  check((namesBlock?.data.length??0)<=128*n)
  const names=namesBlock?.text().split('\0')??[]
  if (names.length) check(names.pop()==='')
  check(names.length===n)
  const ids=(block:Block,count:number,start=0)=>{
    check(count>=0 && count<=256 && block && start+count*2<=block.data.length)
    return Array.from({length:count},(_,i)=>block.view.getInt16(start+i*2,true))
  }
  const full=fullBlock?ids(fullBlock,fullBlock.view.getUint16(0,true),2):[]
  check(!fullBlock || fullBlock.data.length===2+2*full.length)
  const covers=z?ids(coversBlock,z):[]
  check((coversBlock?.data.length??0)===z*2)
  const combinations:number[][]=[]
  let at=0
  for(let i=0;i<c;i++){
    check(combos && at+2<=combos.data.length)
    const list=ids(combos,combos.view.getInt16(at,true),at+2)
    combinations.push(list)
    at+=2+2*list.length
  }
  check(at===(combos?.data.length??0))
  const table={names,combinations,full,covers,layer}
  validateZones(table)
  return table
}

function shorts(values:number[]){
  const out=new Uint8Array(values.length*2), view=new DataView(out.buffer)
  values.forEach((v,i)=>view.setInt16(i*2,v,true))
  return out
}

export function writeZones(table?:ZoneTable){
  if(!table)return {header:new Uint8Array(8),chunks:[]}
  validateZones(table)
  const {names,combinations,full,covers,layer}=table
  const chunks:Uint8Array[]=[]
  if(names.length)chunks.push(chunk('OZN ',strings(names)))
  if(full.length)chunks.push(chunk('FOZC',shorts([full.length,...full])))
  if(combinations.length)chunks.push(chunk('OZC ',shorts(combinations.flatMap(a=>[a.length,...a]))))
  if(covers.length)chunks.push(chunk('ZTO ',shorts(covers)))
  return {header:shorts([names.length,combinations.length,covers.length,layer]),chunks}
}

export function triangleList(corners:number[],mask?:ClothingMask){
  const count=corners.length/3, tagged=!!mask?.table.combinations.length, stride=tagged?14:12
  check(Number.isInteger(count) && (!mask || mask.triangles.length===count))
  const bytes=new Uint8Array(count*stride), view=new DataView(bytes.buffer)
  for(let i=0;i<count;i++){
    let at=i*stride
    if(mask){
      const id=mask.triangles[i]
      check(Number.isInteger(id) && id>=-1 && id<mask.table.combinations.length)
      if(tagged){view.setInt16(at,id,true);at+=2}
    }
    for(let k=0;k<3;k++)view.setUint32(at+k*4,corners[i*3+2-k],true)
  }
  return chunk(tagged?'OITL':'ITL ',ints(count),bytes)
}
