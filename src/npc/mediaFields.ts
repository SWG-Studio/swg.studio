import type {Field,Schema} from './structured'
import {requireData} from './iff'
import {multiplyBlocks} from './textureBlocks'

const tag=(data:Uint8Array,p:number)=>String.fromCharCode(...data.subarray(p,p+4))
export function mediaFields(data:Uint8Array):Schema|undefined {
  const v=new DataView(data.buffer,data.byteOffset,data.length)
  const u=(at:number)=>v.getUint32(at,true),w=(at:number)=>v.getUint16(at,true)
  const fields:Field[]=[]
  const field=(label:string,kind:Field['kind'],value:string,offset:number,length:number)=>
    fields.push({label,kind,value,offset,length,sizes:[]})
  const result=(title:string)=>({title,fields,chunks:[]})
  const magic=tag(data,0)
  if(magic==='DDS ' && data.length>=128 && u(4)===124 && u(76)===32){
    const fmt=tag(data,84), dx=/^DXT[135]$/.test(fmt)
    const raw=!dx && (u(80)&64) && [24,32].includes(u(88)) && u(96)===0xff00 && [255,0xff0000].includes(u(92)) && u(100)===(0xff00ff^u(92))
    const gray=(u(80)&0x20000)&&u(88)===8&&u(92)===255
    if(!dx&&!raw&&!gray)return
    let depth=u(112)&0x200000?u(24):1
    if(!depth||depth>4096)return
    let width=u(16),height=u(12),length=128
    if(!width||!height||u(28)>32)return
    for(let i=0;i<(u(28)||1);i++){
      length+=depth*(dx?Math.ceil(width/4)*Math.ceil(height/4)*(fmt==='DXT1'?8:16):width*height*u(88)/8)
      depth=Math.max(1,depth>>>1)
      width=Math.max(1,width>>>1);height=Math.max(1,height>>>1)
    }
    if(u(112)&0x200){
      if((u(112)&0xfc00)!==0xfc00)return
      length=128+(length-128)*6
    }
    if(length!==data.length)return
    if(gray)field('Luminance multiplier','float','1',128,length-128)
    else field('Multiply RGB · all mip levels','color','#ffffff',128,length-128)
    return result('DDS '+(dx?fmt:gray?'L8':'RGB')+' · '+u(16)+' × '+u(12))
  }
  if(data.length>=18 && !data[1] && ((data[2]===2 && [24,32].includes(data[16]))||(data[2]===3 && data[16]===8)) && w(12)&&w(14)){
    const offset=18+data[0],length=w(12)*w(14)*data[16]/8
    if(offset+length!==data.length && (offset+length>data.length-26||tag(data,data.length-18)!=='TRUE'))return
    if(data[2]===3)field('Height multiplier','float','1',offset,length)
    else field('Multiply RGB · preserve alpha','color','#ffffff',offset,length)
    field('Origin X','short',String(w(8)),8,2)
    field('Origin Y','short',String(w(10)),10,2)
    return result('Targa · '+w(12)+' × '+w(14))
  }
  if(magic==='RIFF'&&tag(data,8)==='FORC'){
    // DirectInput FFE files serialize a fixed 64-byte effect name, then DIEFFECT.
    // Do not dereference or rewrite the embedded 32-bit pointer placeholders.
    for(let i=28;i+12<=data.length;){
      const size=u(i+4)
      requireData(i+8+size<=data.length)
      if(tag(data,i)==='LIST'&&tag(data,i+8)==='efct'&&size>=124&&u(i+76)===56){
        const name=new TextDecoder().decode(data.subarray(i+12,i+76)).split('\0')[0]
        for(const [j,key] of ['Duration (µs)','Sample period (µs)','Gain'].entries()){
          const p=i+84+4*j
          field(name+' · '+key,'int',String(v.getInt32(p,true)),p,4)
        }
      }
      i+=8+size+(size&1)
    }
    if(fields.length)return result('Force feedback')
  }
  if(magic==='RIFF'&&tag(data,8)==='WAVE'){
    for(let i=12;i+8<=data.length;){
      const size=u(i+4)
      requireData(i+8+size<=data.length,'Truncated WAVE chunk')
      if(tag(data,i)==='fmt ' && size>=16 && [1,3].includes(w(i+8)) && w(i+20)>0){
        field('Playback rate (Hz)','int',String(u(i+12)),i+12,4)
        return result('WAVE · '+w(i+10)+' ch · '+w(i+22)+' bit')
      }
      i+=8+size+(size&1)
    }
  }
  if(/^BIK[bfghi]$/.test(magic)&&data.length>=44&&u(4)+8===data.length&&u(32)>0&&u(28)>0){
    field('Frame rate numerator','int',String(u(28)),28,4)
    field('Frame rate denominator','int',String(u(32)),32,4)
    return result('Bink · '+u(8)+' frames · '+u(20)+' × '+u(24))
  }
  if(data.length>4194304||data.includes(0))return
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)}catch{return}
  let section='',offset=0
  const enc=new TextEncoder()
  for(const [line] of text.matchAll(/[^\n]*\n|[^\n]+$/g)){
    const content=line.trimEnd()
    const group=content.match(/^\s*\[([^\]]+)\]$/)
    if(group)section=group[1]+' · '
    const directive=content.match(/^(\s*#include\s*["<])([^">]+)[">]/)
    if(directive)field('Shader include','line',directive[2],offset+enc.encode(directive[1]).length,enc.encode(directive[2]).length)
    const token=content.match(/^(\s*#define\s+(\w+)\s+|\s*([\w.:-]+)\s*=\s*)(.*?)(\s+(?:\/\/|;|#).*)?$/)
    if(token){
      const [,prefix,define,key,value]=token
      field(section+(define?'Define '+define:key),'line',value,offset+enc.encode(prefix).length,enc.encode(value).length)
    }
    offset+=enc.encode(line).length
    requireData(fields.length<65536)
  }
  if(fields.length)return result('Parameters')
  if(/^\s*(?:\/\/|\/\*|#include|#if|#pragma)/.test(text)){
    let at=0
    for(const [line] of text.matchAll(/[^\n]*\n|[^\n]+$/g)){
      const value=line.trimEnd()
      if(value.trim()&&!value.trimStart().startsWith('//'))field('Statement '+(fields.length+1),'line',value,at,enc.encode(value).length)
      at+=enc.encode(line).length
      requireData(fields.length<=65536)
    }
    if(fields.length)return result('Program statements')
  }
}

// Preserve audio payloads, block layout, alpha and unknown extension bytes.
export function updateMedia(data:Uint8Array,f:Field,value:string){
  if((f.label==='Height multiplier'||f.label==='Luminance multiplier')&&f.kind==='float'&&!f.sizes.length){
    const k=Number(value)
    requireData(!!value.trim()&&k>=0&&k<=255,'Choose a multiplier from 0 to 255.')
    const out=new Uint8Array(data)
    for(let i=f.offset;i<f.offset+f.length;i++)out[i]=Math.min(255,Math.round(data[i]*k))
    return out
  }
  if(f.kind==='color'&&f.length>3){
    requireData(/^#[0-9a-f]{6}$/i.test(value))
    const dds=tag(data,0)==='DDS '
    if(dds&&tag(data,84).startsWith('DXT'))return multiplyBlocks(data,value)
    const out=new Uint8Array(data)
    const rgb=[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)/255)
    if(!dds||data[92]!==255)rgb.reverse()
    for(let i=f.offset;i<f.offset+f.length;i+=(dds?data[88]:data[16])/8)
      for(let k=0;k<3;k++)out[i+k]=Math.round(data[i+k]*rgb[k])
    return out
  }
  if(f.kind!=='int'||f.sizes.length)return
  const out=new Uint8Array(data),v=new DataView(out.buffer)
  const n=Number(value)
  if(tag(data,8)==='FORC'){
    requireData(!!value.trim()&&Number.isInteger(n)&&n>=(f.label.endsWith('Duration (µs)')?-1:0)&&n<=(f.label.endsWith('Gain')?10000:2147483647),'Outside the DirectInput effect range.')
    v.setInt32(f.offset,n,true)
    return out
  }
  requireData(Number.isInteger(n)&&n>0&&n<=2147483647,'Enter a positive integer.')
  v.setUint32(f.offset,n,true)
  if(tag(data,0)==='RIFF'){
    const bytes=n*v.getUint16(f.offset+8,true)
    requireData(n>=1000&&n<=384000&&bytes<=0xffffffff,'Invalid sample rate.')
    v.setUint32(f.offset+4,bytes,true)
  }else{
    const rate=v.getUint32(28,true)/v.getUint32(32,true)
    requireData(rate>=1&&rate<=240,'Keep the video between 1 and 240 fps.')
  }
  return out
}
