import { readPsd, type Layer as PsdLayer } from 'ag-psd'
import { validate, type Project } from '../project'
import { validateRig, type AvatarData, type Layer } from './keyforms'
import { extract } from './generate/layout'
import { packPaint } from './generate/mesh'

export type Placement = {name:string; left:number; top:number; width:number; height:number; x:number; y:number}
type Bitmap={width:number;height:number;data:Uint8ClampedArray}
type Artwork={image:Bitmap;name:string;left:number;top:number}

// Learn the crop origin from the original PSD and atlas together. UV bounds
// include mesh padding, so taking the first UV as the top-left pixel fails on
// tight silhouettes. Require a strong match before storing the registration.
function register(l:Layer,art:Artwork,map:Bitmap):Placement|undefined {
  const {image:{width,height,data},name,left,top}=art
  const opaque:number[]=[]
  const step=Math.max(1,Math.floor(width*height/50000))
  for(let i=0;i<data.length/4;i+=step)if(data[i*4+3]>=20)opaque.push(i)
  if(!opaque.length)return
  const checks=Array.from({length:96},(_,k)=>opaque[Math.floor((k+.5)*opaque.length/96)])
  const px=checks.map(i=>4*(Math.floor(i/width)*map.width+i%width))
  const centered=(axis:number,size:number,n:number)=>{
    let lo=Infinity,hi=-Infinity
    for(let i=axis;i<l.uvs.length;i+=2){lo=Math.min(lo,l.uvs[i]);hi=Math.max(hi,l.uvs[i])}
    return Math.round(((lo+hi)*size-n)/2)
  }
  const mx=centered(0,map.width,width),my=centered(1,map.height,height)
  let best=0,nearest=Infinity,result:Placement|undefined
  for(let y=Math.max(0,my-52);y<=Math.min(map.height-height,my+52);y++){
    for(let x=Math.max(0,mx-52);x<=Math.min(map.width-width,mx+52);x++) {
      let hits=0
      const base=4*(y*map.width+x)
      for(let k=0;k<checks.length;k++) {
        const a=checks[k]*4,b=base+px[k]
        // Browser canvas readback rounds premultiplied colors.
        const tol=1+Math.ceil(128/data[a+3])
        if(data[a+3]===map.data[b+3] && Math.abs(data[a]-map.data[b])<=tol
          && Math.abs(data[a+1]-map.data[b+1])<=tol && Math.abs(data[a+2]-map.data[b+2])<=tol)hits++
        if(k===15 && hits<9)break
      }
      const d=(mx-x)**2+(my-y)**2
      if(hits>best || (hits===best && d<nearest)) {
        best=hits;nearest=d
        result={name,left,top,width,height,x,y}
      }
    }
  }
  return best>=90?result:undefined
}

// Generated slots belong to the cropped, mask-composited paints. A PSD's
// raw rectangles can include an entire transparent document around each one.
async function repaintGenerated(rig:AvatarData,file:File){
  const {width,height,paints}=await extract(file)
  if(width!==rig.width||height!==rig.height)throw Error('The template and PSD must have the same canvas size.')
  // A repeated name such as "Iris" in two eye folders already has two
  // separate generated IDs. Always check the original label as well, since
  // different PSD names can normalize to the same identifier.
  const byId=new Map(paints.map(p=>[p.id,p]))
  const matched=rig.layers.map(({id,placement:slot})=>{
    if(!slot)throw Error('Missing generated atlas placement for '+id+'.')
    const art=byId.get(id)
    if(!art||art.name!==slot.name)throw Error('The PSD is missing '+slot.name+' ('+id+'). Keep the original layer names.')
    if(art.left!==slot.left||art.top!==slot.top||art.width!==slot.width||art.height!==slot.height)
      throw Error('Layer bounds changed for '+slot.name+' ('+id+'). Preserve its original position and size.')
    return art
  })
  // The input also contains registered alternatives skipped by the generator,
  // such as a cut iris replaced by its hidden full-size drawing.
  if(paints.length!==rig.generation!.inputLayers)
    throw Error('The PSD has missing, extra or duplicate painted layers. Keep the original layer stack.')
  const {atlas,slots,pages}=packPaint(matched)
  // No UV or keyform changes are allowed. Validate everything before making
  // the replacement, including the dimensions that normalize the stored UVs.
  const sizeMatches=atlas.length===rig.atlas.length&&pages.every(({width,height},index)=>{
    const url=rig.atlas[index],start=url.indexOf(',')+1
    const bytes=Uint8Array.from(atob(url.slice(start,start+32)),c=>c.charCodeAt(0))
    if(bytes.length<24)return false
    const png=new DataView(bytes.buffer)
    return png.getUint32(16)===width&&png.getUint32(20)===height
  })
  if(!sizeMatches||slots.some(({x,y,texture},i)=>{
    const layer=rig.layers[i]
    return layer.texture!==texture||layer.placement?.x!==x||layer.placement.y!==y
  }))throw Error('The generated atlas no longer matches the saved layer placements.')
  rig.atlas=atlas
}

export async function bindArtwork(project:Project,file:File) {
  validate(project)
  const rig=project.assets.find(a=>a.kind==='Avatar')?.avatar
  if(!rig)throw Error('Select an art mesh project as the template.')
  validateRig(rig)
  if(file.size>128*1024**2)throw Error('Use a PSD under 128 MiB.')
  if(rig.generation){
    await repaintGenerated(rig,file)
    project.name=file.name.replace(/\.psd$/i,'')
    return {project,count:rig.layers.length,learning:false}
  }
  const psd=readPsd(await file.arrayBuffer(),{useImageData:true,skipCompositeImageData:true,skipThumbnail:true,
    skipLinkedFilesData:true,imageResourcesWhitelist:[],totalMemoryLimit:256*1024**2})
  if(psd.width!==rig.width || psd.height!==rig.height)throw Error('The template and PSD must have the same canvas size.')
  const parts=new Map<string,Artwork>()
  const visit=(layer:PsdLayer)=>{
    layer.children?.forEach(visit)
    const name=layer.name, image=layer.imageData
    if(!name || !image)return
    if(parts.has(name))throw Error('Give each painted layer a unique name. Duplicate layer '+name)
    if(!(image.data instanceof Uint8ClampedArray || image.data instanceof Uint8Array))throw Error('Use an 8-bit RGB layered PSD.')
    parts.set(name,{image:{width:image.width,height:image.height,data:new Uint8ClampedArray(image.data.buffer,image.data.byteOffset,image.data.length)},
      name,left:layer.left??0,top:layer.top??0})
  }
  psd.children?.forEach(visit)
  const maps=await Promise.all(rig.atlas.map(async url=>{
    const image=new Image()
    image.src=url
    await image.decode()
    if(image.width>4096 || image.height>4096)throw Error('Atlas exceeds 4096 pixels.')
    const canvas=document.createElement('canvas')
    canvas.width=image.width;canvas.height=image.height
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!
    ctx.drawImage(image,0,0)
    return {ctx,pixels:ctx.getImageData(0,0,image.width,image.height),changed:false}
  }))
  const learning=!rig.layers.some(l=>l.placement)
  let count=0
  for(const layer of rig.layers) {
    const slot=layer.placement
    const name=slot?.name ?? (parts.has(layer.id+'_Full')?layer.id+'_Full':layer.id)
    const art=parts.get(name)
    if(!slot && !learning)continue
    if(!art) {
      if(slot)throw Error('The PSD is missing '+name)
      continue
    }
    const map=maps[layer.texture]
    if(!slot) {
      layer.placement=register(layer,art,map.pixels)
      if(!layer.placement)throw Error('Cannot align '+name+'. Register the original PSD with its template first.')
    } else {
      const {x,y,width,height}=slot
      if(![x,y,width,height].every(Number.isInteger) || width<=0 || height<=0 || x<0 || y<0 ||
         x+width>map.pixels.width || y+height>map.pixels.height ||
         width!==art.image.width || height!==art.image.height || art.left!==slot.left || art.top!==slot.top)
        throw Error('Layer bounds changed for '+name+'. Preserve its original position and size.')
      const {data}=art.image
      const image=map.ctx.createImageData(width,height)
      image.data.set(data)
      map.ctx.putImageData(image,x,y)
      map.changed=true
    }
    count++
  }
  if(!count)throw Error('No matching art mesh layers. Use the PSD that belongs to this template.')
  rig.atlas=maps.map((m,i)=>m.changed?m.ctx.canvas.toDataURL('image/png'):rig.atlas[i])
  project.name=file.name.replace(/\.psd$/i,'')
  return {project,count,learning}
}
