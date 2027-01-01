import {unzlibSync,zlibSync} from 'three/addons/libs/fflate.module.js'

// Star Wars Galaxies TREE archives. Numbers are little endian. The payloads come
// first, then the table, the names, and one MD5 of each stored payload.
export type TreEntry={path:string,crc:number,length:number,offset:number,compressor:number,stored:number,md5?:Uint8Array}
export type Tre={blob:Blob,version:string,entries:TreEntry[],filtered?:boolean}

const magic='EERT',headerSize=36,entrySize=24,limit=2**31-1
const table=Uint32Array.from({length:256},(_,i)=>{
  let c=i<<24
  for(let k=0;k<8;k++)c=c&0x80000000?c<<1^0x04c11db7:c<<1
  return c>>>0
})
/** The spelling the game compares: lower case, single forward slashes. */
export const trePath=(path:string)=>path.replace(/[/\\]+/g,'/').replace(/^[./]+/,'').replace(/\/\.+/g,'/').toLowerCase()
export function treCrc(path:string){
  let c=0xffffffff
  for(const byte of new TextEncoder().encode(trePath(path)))c=(table[(c>>>24^byte)&255]^c<<8)>>>0
  return (c^0xffffffff)>>>0
}

const shifts=[7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21]
const sines=Uint32Array.from({length:64},(_,i)=>Math.floor(Math.abs(Math.sin(i+1))*2**32))
export function md5(data:Uint8Array){
  const size=(data.length+72>>6)*64,padded=new Uint8Array(size),view=new DataView(padded.buffer)
  padded.set(data)
  padded[data.length]=128
  view.setUint32(size-8,data.length*8>>>0,true)
  view.setUint32(size-4,Math.floor(data.length/2**29),true)
  const state=Uint32Array.of(0x67452301,0xefcdab89,0x98badcfe,0x10325476)
  for(let block=0;block<size;block+=64){
    let [a,b,c,d]=state
    for(let i=0;i<64;i++){
      const round=i>>4
      const mix=round===0?b&c|~b&d:round===1?d&b|~d&c:round===2?b^c^d:c^(b|~d)
      const word=round===0?i:round===1?(5*i+1)%16:round===2?(3*i+5)%16:7*i%16
      const sum=a+mix+sines[i]+view.getUint32(block+word*4,true)|0
      const turn=shifts[round*4+i%4]
      a=d;d=c;c=b
      b=b+(sum<<turn|sum>>>32-turn)|0
    }
    state[0]+=a;state[1]+=b;state[2]+=c;state[3]+=d
  }
  const out=new Uint8Array(16)
  state.forEach((word,i)=>new DataView(out.buffer).setUint32(i*4,word,true))
  return out
}

const bytes=async(blob:Blob,start:number,length:number)=>new Uint8Array(await blob.slice(start,start+length).arrayBuffer())
function inflate(data:Uint8Array,compressor:number,length:number){
  if(compressor!==0&&compressor!==2)throw Error('This TRE uses a compression type the editor cannot read.')
  const out=compressor?unzlibSync(data,{out:new Uint8Array(length)}):data
  if(out.length!==length)throw Error('This TRE is damaged.')
  return out
}

/** Reads the file list only, so archives of any size open at once. */
export async function readTre(blob:Blob,options:{skipDigests?:boolean,filter?:(path:string)=>boolean}={}):Promise<Tre>{
  if(blob.size<headerSize)throw Error('Choose a Star Wars Galaxies .tre file.')
  const header=await bytes(blob,0,headerSize),view=new DataView(header.buffer)
  if(String.fromCharCode(...header.slice(0,4))!==magic)throw Error('Choose a Star Wars Galaxies .tre file.')
  const version=String.fromCharCode(...header.slice(4,8))
  if(version!=='4000'&&version!=='5000')
    throw Error('This TRE is version '+version.split('').reverse().join('')+' or encrypted. The editor can add to versions 0004 and 0005. Create a new TRE instead.')
  const [count,start,packing,packed,namePacking,namePacked,nameSize]=Array.from({length:7},(_,i)=>view.getUint32(8+i*4,true))
  const tableSize=packing?packed:count*entrySize,namesSize=namePacking?namePacked:nameSize
  if(count>1e6||nameSize>2**28||start+tableSize+namesSize>blob.size)throw Error('This TRE is damaged.')
  const toc=inflate(await bytes(blob,start,tableSize),packing,count*entrySize)
  const names=inflate(await bytes(blob,start+tableSize,namesSize),namePacking,nameSize)
  const sums=start+tableSize+namesSize
  const digests=!options.skipDigests&&blob.size>=sums+count*16?await bytes(blob,sums,count*16):undefined
  const data=new DataView(toc.buffer,toc.byteOffset),decode=new TextDecoder('latin1')
  const entries:TreEntry[]=[]
  for(let i=0;i<count;i++){
    const [crc,length,offset,compressor,squeezed,name]=Array.from({length:6},(_,k)=>data.getUint32(i*entrySize+k*4,true))
    const end=names.indexOf(0,name),stored=compressor?squeezed:length
    if(end<0||offset+stored>blob.size)throw Error('This TRE is damaged.')
    const path=decode.decode(names.subarray(name,end))
    if(!options.filter||options.filter(path))entries.push({path,crc,length,offset,compressor,stored,md5:digests?.slice(i*16,i*16+16)})
  }
  return {blob,version,entries,filtered:!!options.filter}
}
export async function treFile({blob}:Tre,entry:TreEntry){
  return inflate(await bytes(blob,entry.offset,entry.stored),entry.compressor,entry.length)
}

/**
 * Builds a TRE. With `base`, the result holds every file of that archive plus the
 * new ones, and a new file replaces one with the same path. The base is only read.
 */
export async function buildTre(files:Record<string,Uint8Array>,base?:Tre){
  if(base?.filtered)throw Error('Open the whole TRE before adding files. A filtered index omits existing entries.')
  const added=Object.entries(files).map(([path,data])=>{
    const small=data.length>1024?zlibSync(data,{level:9}):data
    const compressor=small.length<data.length?2:0,payload=compressor?small:data
    return {path:trePath(path),crc:treCrc(path),length:data.length,compressor,stored:payload.length,payload,md5:md5(payload)}
  })
  const replaced=new Set(added.map(f=>f.path))
  if(replaced.size!==added.length)throw Error('Two files share one TRE path.')
  const kept=(base?.entries??[]).filter(entry=>!replaced.has(trePath(entry.path)))
  // Keep the old payload region as is. Its offsets stay valid and nothing is recompressed.
  const start=base&&kept.length?kept.reduce((end,entry)=>Math.max(end,entry.offset+entry.stored),headerSize):headerSize
  const parts:BlobPart[]=base&&start>headerSize?[base.blob.slice(headerSize,start)]:[]
  let offset=start
  const fresh=added.map(({payload,...entry})=>{
    parts.push(payload as Uint8Array<ArrayBuffer>)
    offset+=payload.length
    return {...entry,offset:offset-payload.length}
  })
  const bytewise=(a:string,b:string)=>a<b?-1:a>b?1:0
  const entries:TreEntry[]=[...kept,...fresh].sort((a,b)=>a.crc-b.crc||bytewise(trePath(a.path),trePath(b.path)))
  for(const entry of kept)entry.md5??=md5(await bytes(base!.blob,entry.offset,entry.stored))
  const names=entries.map(entry=>Uint8Array.from(entry.path+'\0',c=>c.charCodeAt(0)))
  const nameBlock=new Uint8Array(names.reduce((n,name)=>n+name.length,0)),toc=new Uint8Array(entries.length*entrySize),view=new DataView(toc.buffer)
  const digests=new Uint8Array(entries.length*16)
  let name=0
  entries.forEach((entry,i)=>{
    ;[entry.crc,entry.length,entry.offset,entry.compressor,entry.stored,name].forEach((value,k)=>view.setUint32(i*entrySize+k*4,value,true))
    digests.set(entry.md5!,i*16)
    nameBlock.set(names[i],name)
    name+=names[i].length
  })
  const packed=zlibSync(toc,{level:9}),packedNames=zlibSync(nameBlock,{level:9})
  const header=new Uint8Array(headerSize)
  header.set(new TextEncoder().encode(magic+(base?.version??'5000')))
  ;[entries.length,offset,2,packed.length,2,packedNames.length,nameBlock.length].forEach((value,i)=>new DataView(header.buffer).setUint32(8+i*4,value,true))
  if(offset+packed.length+packedNames.length+digests.length>limit)
    throw Error('A TRE cannot be larger than 2 GB. Create a new TRE instead. The game loads both.')
  const blob=new Blob([header,...parts,packed,packedNames,digests] as BlobPart[],{type:'application/octet-stream'})
  return {blob,added:fresh.length,total:entries.length,replaced:(base?.entries.length??0)-kept.length}
}
