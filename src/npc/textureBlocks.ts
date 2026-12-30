/** Multiply the two RGB565 endpoints of each compressed block. Keep original
 * mip boundaries, per-pixel alpha and the indices used by specular masks.
 * DXT1 uses endpoint order to choose between cutout and opaque palettes. */
export function multiplyBlocks(source:Uint8Array, color:string) {
  if(!/^#[0-9a-f]{6}$/i.test(color)) throw Error('Choose an RGB color for the texture.')
  const out=new Uint8Array(source), view=new DataView(out.buffer)
  const [r,g,b]=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255)
  const multiply=(n:number)=>(Math.round((n>>>11)*r)<<11) | (Math.round(((n>>5)&63)*g)<<5) | Math.round((n&31)*b)
  const stride=String.fromCharCode(...source.subarray(84,88))==='DXT1'?8:16
  for(let i=128+stride-8;i<out.length;i+=stride){
    const a=view.getUint16(i,true), b=view.getUint16(i+2,true)
    let first=multiply(a), second=multiply(b)
    if(stride===8 && (a>b)!==(first>second)) {
      if(first===second) {
        // A completely flat tint still needs a four-color opaque block.
        const black=first===0
        if(black)first++
        else second--
        view.setUint32(i+4,black?0x55555555:0,true)
      } else {
        const swap=first
        first=second
        second=swap
        const mask=view.getUint32(i+4,true)
        // Swap 0 and 1. In three-color mode preserve 2 and transparent 3.
        view.setUint32(i+4,mask ^ (a>b ? 0x55555555 : ~(mask>>>1)&0x55555555),true)
      }
    }
    view.setUint16(i,first,true)
    view.setUint16(i+2,second,true)
  }
  return out
}
