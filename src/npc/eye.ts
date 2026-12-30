import type { decodeDds } from './dds'

type Pixels=ReturnType<typeof decodeDds>
type EyeMask={ width:number,height:number,rgba:string,main:boolean,color:string }

// h_color2_specmap and h_color2_envmask_specmap blend MAIN and HUEB
// with MAIN.a. Human and Zabrak eyes tint the low-alpha region. Twi'lek
// eyes use the opposite mask. Keep the original tiny DDS texels in the
// material extras so changing the iris never recolors the sclera.
export function eyeMask(image:Pixels,main:boolean,color:string):EyeMask {
  let source=''
  for (const byte of image.rgba) source+=String.fromCharCode(byte)
  return {width:image.width,height:image.height,rgba:btoa(source),main,color}
}

export function readEye(value:unknown):EyeMask|undefined {
  if (!value || typeof value!=='object') return
  const {width,height,rgba,main,color}=value as EyeMask
  if (!Number.isInteger(width) || width<=0 || width>128 || !Number.isInteger(height) || height<=0 || height>128 ||
      typeof color!=='string' || !/^#[0-9a-f]{6}$/i.test(color) || typeof main!=='boolean' ||
      typeof rgba!=='string' || rgba.length!==4*Math.ceil(width*height*4/3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(rgba)) return
  return value as EyeMask
}

export function tintEye(mask:EyeMask,color:string):Pixels {
  const {width,height,main}=mask
  const rgba=Uint8Array.from(atob(mask.rgba),x=>x.charCodeAt(0))
  const hue=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255)
  for(let p=0;p<rgba.length;p+=4) {
    const fraction=main ? 1-rgba[p+3]/255 : rgba[p+3]/255
    for(let k=0;k<3;k++) rgba[p+k]=Math.round(rgba[p+k]*(1-fraction+fraction*hue[k]))
    rgba[p+3]=255
  }
  return {width,height,rgba}
}
