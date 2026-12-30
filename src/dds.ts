/** Encodes RGBA pixels as a DXT1 or DXT5 texture with every mip level, the format SWG clients read. */
export type Pixels={data:Uint8ClampedArray,width:number,height:number}

const pack=(r:number,g:number,b:number)=>Math.round(r*31/255)<<11|Math.round(g*63/255)<<5|Math.round(b*31/255)
const unpack=(c:number)=>[(c>>11&31)*255/31,(c>>5&63)*255/63,(c&31)*255/31]
const clamp=(x:number)=>x<0?0:x>255?255:x

function colorBlock(px:Float64Array,out:DataView,at:number){
  // The best line through the 16 colors gives the two endpoints. One refit then settles them.
  const mean=[0,0,0]
  for(let i=0;i<48;i++)mean[i%3]+=px[i]/16
  let xx=0,xy=0,xz=0,yy=0,yz=0,zz=0
  for(let i=0;i<48;i+=3){
    const r=px[i]-mean[0],g=px[i+1]-mean[1],b=px[i+2]-mean[2]
    xx+=r*r;xy+=r*g;xz+=r*b;yy+=g*g;yz+=g*b;zz+=b*b
  }
  let ax=.5,ay=.7,az=.4
  for(let i=0;i<5;i++){
    const x=xx*ax+xy*ay+xz*az,y=xy*ax+yy*ay+yz*az,z=xz*ax+yz*ay+zz*az,size=Math.hypot(x,y,z)
    if(size<1e-6)break
    ax=x/size;ay=y/size;az=z/size
  }
  let low=1/0,high=-1/0
  for(let i=0;i<48;i+=3){
    const d=(px[i]-mean[0])*ax+(px[i+1]-mean[1])*ay+(px[i+2]-mean[2])*az
    if(d<low)low=d
    if(d>high)high=d
  }
  const inset=(high-low)/32
  const end=(d:number)=>pack(clamp(mean[0]+ax*d),clamp(mean[1]+ay*d),clamp(mean[2]+az*d))
  let c0=end(high-inset),c1=end(low+inset),bits=0,error=1/0
  const assign=(first:number,second:number)=>{
    const a=unpack(first),b=unpack(second)
    const palette=[a,b,a.map((v,k)=>(2*v+b[k])/3),a.map((v,k)=>(v+2*b[k])/3)]
    let indices=0,total=0
    for(let i=0;i<16;i++){
      let best=0,distance=1/0
      for(let k=0;k<4;k++){
        const p=palette[k],r=px[3*i]-p[0],g=px[3*i+1]-p[1],b=px[3*i+2]-p[2],d=r*r+g*g+b*b
        if(d<distance){distance=d;best=k}
      }
      indices|=best<<2*i
      total+=distance
    }
    if(total<error){error=total;c0=first;c1=second;bits=indices}
    return indices
  }
  const first=assign(c0,c1),weight=[1,0,2/3,1/3]
  let aa=0,ab=0,bb=0
  const left=[0,0,0],right=[0,0,0]
  for(let i=0;i<16;i++){
    const a=weight[first>>>2*i&3],b=1-a
    aa+=a*a;ab+=a*b;bb+=b*b
    for(let k=0;k<3;k++){left[k]+=a*px[3*i+k];right[k]+=b*px[3*i+k]}
  }
  const det=aa*bb-ab*ab
  if(Math.abs(det)>1e-6){
    const solve=(p:number[],q:number[],m:number,n:number)=>[0,1,2].map(k=>clamp((p[k]*m-q[k]*n)/det)) as [number,number,number]
    assign(pack(...solve(left,right,bb,ab)),pack(...solve(right,left,aa,ab)))
  }
  // On smooth skin, two almost identical endpoint colors can round to
  // opposite sides of an RGB565 step in adjacent blocks. Also try a pair
  // whose 2:1 interpolated color approximates the mean at triple precision.
  // assign only keeps the candidate if it reduces the block's total error.
  if(error>0 && xx+yy+zz<16*48){
    const near=pack(mean[0],mean[1],mean[2])
    const other=(Math.round(mean[0]*93/255)-2*(near>>>11))<<11 |
      (Math.round(mean[1]*189/255)-2*((near>>>5)&63))<<5 |
      (Math.round(mean[2]*93/255)-2*(near&31))
    assign(near,other)
  }
  // c0 > c1 selects the four color mode. Swapping the ends flips the low index bit.
  if(c0<c1){[c0,c1]=[c1,c0];bits=(bits^0x55555555)>>>0}
  else if(c0===c1)bits=0
  out.setUint16(at,c0,true)
  out.setUint16(at+2,c1,true)
  out.setUint32(at+4,bits>>>0,true)
}
function alphaBlock(alpha:number[],out:DataView,at:number){
  const high=Math.max(...alpha),low=Math.min(...alpha)
  out.setUint8(at,high)
  out.setUint8(at+1,low)
  if(high===low)return
  let bits=0n
  alpha.forEach((a,i)=>{
    const step=Math.round((high-a)/(high-low)*7)
    bits|=BigInt(step===0?0:step===7?1:step+1)<<BigInt(3*i)
  })
  for(let i=0;i<6;i++)out.setUint8(at+2+i,Number(bits>>BigInt(8*i)&255n))
}

export function encodeDds(levels:Pixels[],alpha:boolean){
  const unit=alpha?16:8,sizes=levels.map(({width,height})=>Math.max(1,Math.ceil(width/4))*Math.max(1,Math.ceil(height/4))*unit)
  const file=new Uint8Array(128+sizes.reduce((a,b)=>a+b,0)),out=new DataView(file.buffer)
  const word=(at:number,value:number)=>out.setUint32(at,value,true)
  file.set(new TextEncoder().encode('DDS '))
  // Caps, size, pixel format, mip count and linear size.
  ;[124,0xa1007,levels[0].height,levels[0].width,sizes[0],0,levels.length].forEach((v,i)=>word(4+i*4,v))
  word(76,32);word(80,4)
  file.set(new TextEncoder().encode(alpha?'DXT5':'DXT1'),84)
  word(108,levels.length>1?0x401008:0x1000)
  let at=128
  const colors=new Float64Array(48),alphas=Array<number>(16).fill(255)
  for(const {data,width,height} of levels)for(let y=0;y<height;y+=4)for(let x=0;x<width;x+=4){
    for(let i=0;i<16;i++){
      const p=(Math.min(height-1,y+(i>>2))*width+Math.min(width-1,x+i%4))*4
      colors[3*i]=data[p];colors[3*i+1]=data[p+1];colors[3*i+2]=data[p+2];alphas[i]=data[p+3]
    }
    if(alpha)alphaBlock(alphas,out,at)
    colorBlock(colors,out,at+(alpha?8:0))
    at+=unit
  }
  return file
}
