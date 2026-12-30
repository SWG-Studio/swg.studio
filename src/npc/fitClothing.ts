import { Box3, Triangle, Vector3 } from 'three'
import { Block } from '../swgImport'
import type { GameCharacter } from '../swgCharacter'
import type { TreLibrary } from './treLibrary'
import { readZones, validateZones, type ZoneTable } from './clothing'

type Face={ triangle:Triangle, center:Vector3, zone:number }
type Tree={ box:Box3, faces?:Face[], children?:[Tree,Tree] }

function partition(faces:Face[]):Tree {
  const box=new Box3()
  for(const {triangle:t} of faces)box.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c)
  if(faces.length<=12)return {box,faces}
  const size=box.getSize(new Vector3())
  const axis=size.x>size.y && size.x>size.z?'x':size.y>size.z?'y':'z'
  faces.sort((a,b)=>a.center[axis]-b.center[axis])
  const mid=faces.length>>1
  return {box,children:[partition(faces.slice(0,mid)),partition(faces.slice(mid))]}
}

// Transfer in bind space once. Reduced meshes inherit their region from
// the source triangle partition, even when the outfit changes at runtime.
export async function fitClothing(surfaces:GameCharacter['surfaces'],library:Pick<TreLibrary,'read'>,sat:string){
  let bytes=0
  const read=async (path:string)=>{
    if(!/^appearance\/(?:[\w-]+\/)*[\w-]+\.(sat|lmg|mgn)$/.test(path))throw Error('Invalid clothing reference.')
    const data=await library.read(path)
    if((bytes+=data.length)>48*1024*1024)throw Error('Oversized clothing reference.')
    return new Block(data)
  }
  const generators=(await read(sat)).one('SMAT').one('0003').one('MSGN').text().split('\0').filter(Boolean)
  if(generators.length>64)throw Error('Too many body generators.')
  const faces:Face[]=[]
  const table:ZoneTable={names:[],combinations:[],covers:[],full:[],layer:0}
  const ids=new Map<string,number>()
  for(let path of generators){
    if(path.endsWith('.lmg'))path=(await read(path)).one('MLOD').one('0000').all('NAME')[0].text(0,-1)
    const body=(await read(path)).one('SKMG').one('0004')
    const zones=readZones(body)
    if(!zones || zones.layer!==0 || !zones.combinations.length)continue
    const local=zones.names.map(n=>{
      const name=n.toLowerCase()
      if(!table.names.includes(name))table.names.push(name)
      return table.names.indexOf(name)
    })
    const remap=zones.combinations.map(group=>{
      const list=group.map(i=>local[i]).sort((a,b)=>a-b),key=list.join(',')
      if(!ids.has(key))ids.set(key,table.combinations.push(list)-1)
      return ids.get(key)!
    })
    for(const id of zones.covers)if(!table.covers.includes(local[id]))table.covers.push(local[id])
    const points=body.one('POSN')
    for(const part of body.all('PSDT')){
      const data=part.one('PRIM').all('OITL')[0]
      if(!data)continue
      const index=part.one('PIDX')
      const vertex=(offset:number)=>{
        const v=data.int(offset)
        if(v<0||v>=index.int())throw Error('Invalid clothing reference vertex.')
        const p=index.int(4+v*4)*12
        return new Vector3(-points.float(p),points.float(p+4),points.float(p+8))
      }
      if(data.int()*14+4!==data.data.length || faces.length+data.int()>100000)throw Error('Invalid clothing reference triangles.')
      for(let i=4;i<data.data.length;i+=14){
        const id=data.view.getInt16(i,true)
        if(id< -1||id>=remap.length)throw Error('Invalid clothing reference region.')
        const triangle=new Triangle(vertex(i+2),vertex(i+6),vertex(i+10))
        if(triangle.getArea()>0)faces.push({triangle,center:triangle.getMidpoint(new Vector3()),zone:id<0?-1:remap[id]})
      }
    }
  }
  if(!faces.length)throw Error('Choose a linked body with native clothing zones.')
  validateZones(table)
  const tree=partition(faces),point=new Vector3(),temp=new Vector3()
  const bounds=new Box3()
  for(const s of surfaces)for(let i=0;i<s.positions.length;i+=3)bounds.expandByPoint(temp.fromArray(s.positions,i))
  const height=bounds.max.y-bounds.min.y
  if(!(height>0))throw Error('Cannot fit clothing to a flat body.')
  const scale=(tree.box.max.y-tree.box.min.y)/height
  const offset=tree.box.getCenter(new Vector3()).addScaledVector(bounds.getCenter(new Vector3()),-scale)
  let distance=Infinity,zone=-1
  function visit(node:Tree){
    if(node.box.distanceToPoint(point)>distance)return
    if(node.children){
      const [a,b]=node.children
      if(a.box.distanceToPoint(point)<b.box.distanceToPoint(point)){visit(a);visit(b)}
      else{visit(b);visit(a)}
    }
    for(const face of node.faces??[]){
      const d=face.triangle.closestPointToPoint(point,temp).distanceTo(point)
      if(d<distance){distance=d;zone=face.zone}
    }
  }
  for(const s of surfaces){
    const triangles:number[]=[]
    for(let i=0;i<s.indices.length;i+=3){
      point.set(0,0,0)
      for(let j=0;j<3;j++)point.add(temp.fromArray(s.positions,s.indices[i+j]*3))
      point.multiplyScalar(scale/3).add(offset)
      distance=Infinity
      zone=-1
      visit(tree)
      triangles.push(zone)
    }
    s.mask={table,triangles}
  }
}
