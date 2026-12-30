// IFF structure lengths are big-endian. SWG payloads are little-endian.
// Keep offsets into the original buffer so unrecognized siblings survive edits.
export interface IffNode {
  tag:string
  start:number
  end:number
  parents:number[]
  bytes:Uint8Array
  children:IffNode[]
}
export function requireData(ok:unknown, message='Invalid native file structure.'):asserts ok {
  if (!ok) throw Error(message)
}
const decoder = new TextDecoder()
export function parseIff(data:Uint8Array,allowSeries=false) {
  const view=new DataView(data.buffer,data.byteOffset,data.length)
  let budget=150000
  function parse(at:number,end:number,parents:number[]):IffNode[] {
    const result:IffNode[]=[]
    while(at<end) {
      requireData(--budget>=0 && parents.length<=48 && at+8<=end)
      const stop=at+8+view.getUint32(at+4)
      const form=view.getUint32(at)===0x464f524d
      const start=at+(form?12:8)
      requireData(start<=stop && stop<=end)
      const offset=form?at+8:at
      const tag=decoder.decode(data.subarray(offset,offset+4))
      result.push({tag,start,end:stop,parents,bytes:data.subarray(start,stop),
        children:form?parse(start,stop,[...parents,at+4]):[]})
      at=stop
    }
    return result
  }
  const roots=parse(0,data.length,[])
  // Terrain layers are sequences of adjacent forms. Some two-dimensional
  // sounds also append an empty version chunk outside their primary form.
  if(allowSeries && roots.length>1 && roots[0].start===12)
    return {tag:'Sequence',start:0,end:data.length,parents:[],bytes:data,children:roots}
  requireData(roots.length===1 && roots[0].start===12)
  return roots[0]
}
export function one(node:IffNode,tag:string) {
  const all=node.children.filter(n=>n.tag===tag)
  requireData(all.length===1,'Expected one '+tag+' in '+node.tag+'.')
  return all[0]
}
export class Cursor {
  offset=0
  view:DataView
  constructor(readonly bytes:Uint8Array){this.view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)}
  left(){return this.bytes.length-this.offset}
  take(n:number){
    requireData(Number.isInteger(n)&&n>=0&&n<=this.left())
    this.offset+=n
    return this.offset-n
  }
  u8(){return this.view.getUint8(this.take(1))}
  u16(){return this.view.getUint16(this.take(2),true)}
  i32(){return this.view.getInt32(this.take(4),true)}
  float(){
    const v=this.view.getFloat32(this.take(4),true)
    requireData(Number.isFinite(v))
    return v
  }
  string(){
    const start=this.offset, end=this.bytes.indexOf(0,start)
    requireData(end>=start && end-start<=65535,'Invalid terminated string.')
    this.offset=end+1
    return decoder.decode(this.bytes.subarray(start,end))
  }
  done(){requireData(this.left()===0,'Unexpected trailing fields.')}
}
export function info(node:IffNode){return new Cursor(one(node,'INFO').bytes)}
