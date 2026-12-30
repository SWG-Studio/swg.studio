import type { Block } from '../swgImport'
import type { SwgPalette } from './palette'
import type { decodeDds } from './dds'

type Tint = Pick<SwgPalette,'variable'|'path'>
type Layer = { texture:string, shader:string, tint?:Tint, x:number, y:number, w:number, h:number }
type Pixels = ReturnType<typeof decodeDds>

function check(ok:unknown):asserts ok {
  if (!ok) throw Error('Unsupported texture renderer layout.')
}
function path(raw:string, pattern:RegExp) {
  const name=raw.toLowerCase().replaceAll('\\','/')
  check(name.length<=240 && !name.includes('..') && pattern.test(name))
  return name
}

/** SkeletalMeshGeneratorTemplate binds TRT records by PSDT index, even
 * when an outfit hides an earlier surface or shaders share a name. */
export function textureRenderers(mesh:Block, count:number) {
  const records=new Map<number,string>()
  const block=mesh.all('TRTS')[0]
  if (!block) return records
  const info=block.one('INFO'), templates=block.all('TRT ')
  check(templates.length<=128 && templates.length===info.int())
  let total=0
  for (const template of templates) {
    const end=template.data.indexOf(0), n=template.int(end+1)
    check(end>0 && n>0 && n<=128 && template.data.length===end+5+n*8)
    const name=path(template.text(0,end),/^texturerenderer\/[\w./ -]+\.trt$/)
    for (let i=end+5;i<template.data.length;i+=8) {
      const surface=template.int(i)
      check(surface>=0 && surface<count)
      if (template.text(i+4,i+8)==='NIAM') {
        check(!records.has(surface))
        records.set(surface,name)
      }
    }
    total+=n
  }
  check(info.int(4)===total)
  return records
}

/** BlueprintTextureRendererTemplate 0001, as used by the installed
 * humanoid faces. Default appearance uses selector zero for SST1. */
export function textureBlueprint(file:Block) {
  check(file.data.length<=262144)
  const recipe=file.one('BTRT').one('0001'), dest=recipe.one('DEST')
  const width=dest.int(), height=dest.int(4)
  check(width>=1 && height>=1 && width<=1024 && height<=1024)
  const names=recipe.one('SHTM').all('NAME').map(n=>path(n.text(0,-1),/^shader\/texren_(copy|alphablend)_c1a1\.sht$/))
  check(names.length>0 && names.length<=16)
  const table=recipe.one('TXTS').one('INFO'), textureNames=table.text(4).split('\0')
  check(textureNames.pop()==='' && textureNames.length<=256 && textureNames.length===table.int())
  const textures=textureNames.map(n=>path(n,/^texture\/[\w./ -]+\.dds$/))
  const maps=new Map<number,string>(), tints=new Map<number,Tint>()
  const actions=recipe.one('PCMS').all('PCMD')
  check(actions.length<=names.length*2)
  for (const command of actions) {
    check(!command.all('COND').length && !command.all('FOPS').length)
    const ops=command.one('TOPS')
    check(ops.one('INFO').int()===1)
    const color=ops.all('STFP')[0]
    if (color) {
      const index=color.view.getInt16(0,true), end=color.data.indexOf(0,6), last=color.data.indexOf(0,end+1)
      check(index>=0 && index<names.length && !tints.has(index) && color.text(2,6)==='NIAM' && end>6 && last===color.data.length-2)
      const variable=color.text(end+1,last)
      check(/^[\w./ -]{1,96}$/.test(variable))
      tints.set(index,{path:path(color.text(6,end),/^palette\/[\w/-]+\.pal$/),variable})
    } else {
      const map=ops.all('SSTC')[0] ?? ops.one('SST1')
      const index=map.int(), base=map.int(8)
      check(index>=0 && index<names.length && !maps.has(index) && map.text(4,8)==='NIAM' && base>=0 && base<textures.length)
      if (map.data.length!==12) {
        const end=map.data.indexOf(0,12)
        check(end>12 && end===map.data.length-5 && map.int(end+1)>0 && base+map.int(end+1)<=textures.length)
      }
      maps.set(index,textures[base])
    }
  }
  const vertices=recipe.one('VBS ').all('VTXA'), draws=recipe.one('RCMS').all('SRSC')
  check(vertices.length===names.length && draws.length===names.length && recipe.one('CAM ').one('PCAM').float(0)===1)
  const layers:Layer[]=draws.map((draw,i)=>{
    const index=draw.one('INFO').int(), shader=names[index], texture=maps.get(index)
    check(texture && shader===(i?'shader/texren_alphablend_c1a1.sht':'shader/texren_copy_c1a1.sht'))
    const vertex=vertices[draw.one('RTFC').int()]?.one('0003')
    check(vertex && vertex.one('INFO').int()===0x1101 && vertex.one('INFO').int(4)===4)
    const data=vertex.one('DATA')
    const x=data.float(0), y=data.float(4), right=data.float(40), bottom=data.float(44)
    check(right>x && bottom>y && data.data.length===80)
    for (let i=0;i<4;i++) {
      const u=i===1||i===2?1:0,v=i>1?1:0
      check(data.float(20*i+12)===u && data.float(20*i+16)===v &&
        data.float(20*i)===(u?right:x) && data.float(20*i+4)===(v?bottom:y))
    }
    return {shader,texture,tint:tints.get(index),x,y,w:right-x,h:bottom-y}
  })
  const base=layers[0]
  check(base.x===0 && base.y===0 && base.w===1 && base.h===1 && base.tint)
  return {width,height,layers,textures}
}

function rgb(color:string) { return [1,3,5].map(i=>parseInt(color.slice(i,i+2),16)) }

/** Native texren_copy_c1a1 multiplies RGB by the texture factor and
 * passes alpha through for subsequent alpha-blended quads. MAIN.a on
 * the finished face is a specular channel. Keep it opaque in the GLB.
 * Factor the shared skin color out so skin edits also tint the face. */
export async function composeTexture(recipe:ReturnType<typeof textureBlueprint>,
  pixels:(name:string)=>Promise<Pixels>, palette:(tint:Tint)=>Promise<SwgPalette>) {
  const {width,height,layers}=recipe
  const skin=await palette(layers[0].tint!), base=rgb(skin.colors[skin.index])
  const rgba=new Uint8Array(width*height*4)
  for (const [i,layer] of layers.entries()) {
    const tint=layer.tint && await palette(layer.tint)
    const color=tint?rgb(tint.colors[tint.variable===skin.variable?Math.min(skin.index,tint.colors.length-1):tint.index]):[255,255,255]
    const source=await pixels(layer.texture)
    const ratio=color.map((c,k)=>c/Math.max(1,base[k]))
    for (let y=0;y<height;y++) {
      const v=((y+.5)/height-layer.y)/layer.h
      if (v<0 || v>=1) continue
      const row=Math.floor(v*source.height)*source.width
      for (let x=0;x<width;x++) {
        const u=((x+.5)/width-layer.x)/layer.w
        if (u<0 || u>=1) continue
        const p=(y*width+x)*4, q=(row+Math.floor(u*source.width))*4
        const a=i ? source.rgba[q+3]/255 : 1
        for (let k=0;k<3;k++) rgba[p+k]=Math.min(255,Math.round(rgba[p+k]*(1-a)+source.rgba[q+k]*ratio[k]*a))
        rgba[p+3]=255
      }
    }
  }
  return {rgba,width,height,skin}
}
