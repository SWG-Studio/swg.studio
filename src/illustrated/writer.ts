import type { BoneSpec, Look, PaintMap, Skin, Surface } from './types'
import {detectSurface,preset} from '../rigMaterials'

type Values = Uint16Array | Uint32Array | Float32Array
type Fields = Record<string, unknown>
type TextureInfo = {index:number; texCoord?:number; extensions?: {KHR_texture_transform?:{texCoord?:number}}}
type Source = {
  materials?: {pbrMetallicRoughness?:{baseColorTexture?:TextureInfo}; alphaMode?:string; alphaCutoff?:number}[]
  textures?: {source:number;sampler?:number}[]
  images?: {bufferView:number;mimeType:string}[]
  samplers?: Fields[]
  bufferViews?: {byteOffset?:number;byteLength:number}[]
}

const pad = (n:number) => Math.ceil(n/4)*4
const unlit = 'KHR_materials_unlit'
const transform = 'KHR_texture_transform'

function parse(glb:ArrayBuffer){
  const length=new DataView(glb).getUint32(12,true)
  const source:Source=JSON.parse(new TextDecoder().decode(new Uint8Array(glb,20,length)))
  return {source,start:28+length}
}

// One skin may span several GLBs. Copy just their paint resources into a
// shared table. Local material, texture and sampler indices start at zero
// in every file, even for two pieces with the same material name.
export function wardrobePaint(inputs:{source:ArrayBuffer;surfaces:Surface[]}[]){
  if(inputs.length===1)return inputs[0].source
  const materials:NonNullable<Source['materials']>=[],textures:NonNullable<Source['textures']>=[]
  const images:NonNullable<Source['images']>=[],samplers:Fields[]=[],bufferViews:Fields[]=[]
  const data:Uint8Array[]=[]
  let size=0
  for(const {source:bytes,surfaces} of inputs){
    const {source,start}=parse(bytes)
    for(const part of surfaces)if(part.material!==undefined)part.material+=materials.length
    for(const m of source.materials??[]){
      const map=m.pbrMetallicRoughness?.baseColorTexture
      if(map)map.index+=textures.length
      materials.push(m)
    }
    for(const t of source.textures??[]){
      textures.push({source:t.source+images.length,sampler:t.sampler===undefined?undefined:t.sampler+samplers.length})
    }
    samplers.push(...source.samplers??[])
    for(const image of source.images??[]){
      const v=source.bufferViews?.[image.bufferView]
      if(!v)throw Error('Use embedded wardrobe images.')
      images.push({mimeType:image.mimeType,bufferView:bufferViews.length})
      bufferViews.push({buffer:0,byteOffset:size,byteLength:v.byteLength})
      data.push(new Uint8Array(bytes,start+(v.byteOffset??0),v.byteLength))
      size+=pad(v.byteLength)
    }
  }
  const json=new TextEncoder().encode(JSON.stringify({asset:{version:'2.0'},materials,textures,images,samplers,
    bufferViews,buffers:[{byteLength:size}]}))
  const n=pad(json.length),out=new Uint8Array(28+n+size)
  new Uint32Array(out.buffer,0,5).set([0x46546c67,2,out.length,n,0x4e4f534a])
  out.fill(32,20+json.length,20+n)
  out.set(json,20)
  new Uint32Array(out.buffer,20+n,2).set([size,0x004e4942])
  let offset=28+n
  for(const image of data){out.set(image,offset);offset+=pad(image.length)}
  return out.buffer
}

// Sample original UVs for the procedural repairs. These rasters are strictly
// for analysis in the worker. Export still copies the untouched encoded images.
export async function paintMaps(glb:ArrayBuffer,parts:Surface[]){
  const result=new Map<number,PaintMap>()
  if(typeof createImageBitmap!=='function'||typeof OffscreenCanvas==='undefined')return result
  const {source,start}=parse(glb)
  const maps=new Map<number,number[]>()
  for(const part of parts){
    const id=part.material
    if(id===undefined||part.ink||!part.uv)continue
    const map=source.materials?.[id]?.pbrMetallicRoughness?.baseColorTexture
    if(!map||map.texCoord||map.extensions?.KHR_texture_transform)continue
    const index=source.textures?.[map.index]?.source
    if(index===undefined)continue
    if(!maps.has(index))maps.set(index,[])
    maps.get(index)!.push(id)
  }
  if(!maps.size)return result
  // Bound working storage even when a GLB contains many large atlases.
  const max=Math.min(4096,Math.floor(Math.sqrt(2*4096**2/maps.size)))
  const canvas=new OffscreenCanvas(1,1)
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  if(!ctx)return result
  for(const [index,ids] of maps){
    const image=source.images?.[index]
    const view=image&&source.bufferViews?.[image.bufferView]
    if(!image||!view||!['image/png','image/jpeg'].includes(image.mimeType))continue
    const bytes=new Uint8Array(glb,start+(view.byteOffset??0),view.byteLength)
    const bitmap=await createImageBitmap(new Blob([bytes],{type:image.mimeType})).catch(()=>undefined)
    if(!bitmap)continue
    try{
      const scale=Math.min(1,max/Math.max(bitmap.width,bitmap.height))
      const width=canvas.width=Math.max(1,Math.round(bitmap.width*scale))
      const height=canvas.height=Math.max(1,Math.round(bitmap.height*scale))
      ctx.drawImage(bitmap,0,0,width,height)
      const raster={data:ctx.getImageData(0,0,width,height).data,width,height}
      for(const id of ids)result.set(id,raster)
    }finally{bitmap.close()}
  }
  canvas.width=canvas.height=1
  return result
}

// Emit only the geometry and paint used by the selected character. JPEG/PNG
// bytes never pass through a canvas or encoder. Preview and final use one path.
export class Writer {
  private bytes:Uint8Array[]=[]
  private size=0
  private views:Fields[]=[]
  private accessors:Fields[]=[]
  private nodes:Fields[]=[]
  private roots:number[]=[]
  private meshes:Fields[]=[]
  private materials:Fields[]=[]
  private images:Fields[]=[]
  private samplers:Fields[]=[]
  private textures:Fields[]=[]
  private copies=new Map<number,number>()
  private extensions=new Set<string>()
  private skins:Fields[]=[]
  private source:Source
  private start:number
  private triangles=0

  constructor(private glb:ArrayBuffer,private look:Look,private secondary?:boolean) {
    const {source,start}=parse(glb)
    this.source=source
    this.start=start
  }

  private push(bytes:Uint8Array,target?:number){
    this.bytes.push(bytes)
    const id=this.views.push({buffer:0,byteOffset:this.size,byteLength:bytes.length,target})-1
    this.size+=pad(bytes.length)
    return id
  }

  private texture(map:TextureInfo) {
    if(map.texCoord || map.extensions?.KHR_texture_transform?.texCoord)
      throw Error('Bake the painted texture into the first UV set before rigging.')
    let index=this.copies.get(map.index)
    if(index===undefined){
      const texture=this.source.textures?.[map.index]
      const image=texture&&this.source.images?.[texture.source]
      const view=image&&this.source.bufferViews?.[image.bufferView]
      if(!image||!view||!texture) throw Error('Use a GLB with embedded PNG or JPEG textures.')
      const bytes=new Uint8Array(this.glb,this.start+(view.byteOffset??0),view.byteLength)
      const source=this.images.push({bufferView:this.push(bytes),mimeType:image.mimeType})-1
      const preset=texture.sampler!==undefined && this.source.samplers?.[texture.sampler]
      const sampler=preset?this.samplers.push(preset)-1:undefined
      index=this.textures.push({source,sampler})-1
      this.copies.set(map.index,index)
    }
    if(map.extensions?.KHR_texture_transform)this.extensions.add(transform)
    return {index,extensions:map.extensions}
  }

  material(surface:Surface) {
    const src=surface.material!==undefined?this.source.materials?.[surface.material]:undefined
    const map=src?.pbrMetallicRoughness?.baseColorTexture
    if(map&&!surface.uv)throw Error('The painted mesh needs UV coordinates.')
    const texture=map?this.texture(map):undefined
    const light=surface.ink?0:this.look.lighting
    const tint=surface.color.slice(0,3)
    const material:Fields={
      name:surface.materialName, doubleSided:!!surface.doubleSided,
      alphaMode:src?.alphaMode, alphaCutoff:src?.alphaCutoff,
      pbrMetallicRoughness:{metallicFactor:0,roughnessFactor:1,baseColorTexture:texture,
        baseColorFactor:[...tint.map(v=>v*(light||1)),surface.color[3]??1]},
    }
    if(light){
      material.emissiveFactor=tint.map(v=>v*(1-light))
      material.emissiveTexture=texture
    }else{
      this.extensions.add(unlit)
      material.extensions={[unlit]:{}}
    }
    return this.materials.push(material)-1
  }

  private data(values:Values,width:number,target?:number,bounds=false){
    const min=Array(width).fill(Infinity),max=Array(width).fill(-Infinity)
    if(bounds)for(let i=0;i<values.length;i++){
      const k=i%width
      min[k]=Math.min(min[k],values[i])
      max[k]=Math.max(max[k],values[i])
    }
    return this.accessors.push({
      bufferView:this.push(new Uint8Array(values.buffer,values.byteOffset,values.byteLength),target),
      componentType:values instanceof Float32Array?5126:values instanceof Uint16Array?5123:5125,
      type:width===1?'SCALAR':width===16?'MAT4':'VEC'+width,count:values.length/width,
      min:bounds?min:undefined,max:bounds?max:undefined,
    })-1
  }

  skeleton(bones:BoneSpec[]) {
    const ids=new Map(bones.map((b,i)=>[b.name,i]))
    const children=bones.map(()=>[] as number[])
    const inverse=new Float32Array(16*bones.length)
    const joints=bones.map((b,i)=>{
      const parent=b.parent===null?undefined:ids.get(b.parent)
      if(b.parent!==null&&parent===undefined)throw Error('Missing parent of '+b.name)
      const offset=parent===undefined?[0,0,0]:bones[parent].position
      if(parent===undefined)this.roots.push(i)
      else children[parent].push(i)
      const [x,y,z]=b.position
      inverse.set([1,0,0,0, 0,1,0,0, 0,0,1,0, -x,-y,-z,1],16*i)
      // These generated springs share skin with the body and the outlines.
      // A second, free-cloth displacement here would split the sewn edges.
      const extras=b.elbowFraction!==undefined
        ?{canopyElbowFraction:b.elbowFraction,canopyElbowRest:[0,0,0,1]}
        :b.secondary?{swgstudioSpring:b.secondary,swgstudioRigMaterial:b.secondary==='ear'?undefined:
          {...preset(b.secondary),collision:0}}:undefined
      this.nodes.push({name:b.name,translation:b.position.map((v,j)=>v-offset[j]),extras})
      return i
    })
    children.forEach((list,i)=>{if(list.length)this.nodes[i].children=list})
    if(this.roots.length!==1)throw Error('The body fit needs one root joint.')
    this.skins.push({name:'Illustrated humanoid',joints,skeleton:this.roots[0],inverseBindMatrices:this.data(inverse,16)})
  }

  mesh(part:Surface,material:number,skin?:Skin,morphs:Record<string,Float32Array>={}) {
    const attributes:Fields={
      POSITION:this.data(part.positions,3,34962,true),NORMAL:this.data(part.normals,3,34962),
    }
    if(part.uv)attributes.TEXCOORD_0=this.data(part.uv,2,34962)
    if(part.colors)attributes.COLOR_0=this.data(part.colors,part.colors.length*3/part.positions.length,34962)
    if(skin){
      attributes.JOINTS_0=this.data(skin.joints,4,34962)
      attributes.WEIGHTS_0=this.data(skin.weights,4,34962)
    }
    const names=Object.keys(morphs)
    const primitive:Fields={attributes,indices:this.data(part.indices,1,34963),material}
    this.triangles+=part.indices.length/3
    if(names.length)primitive.targets=names.map(name=>({POSITION:this.data(morphs[name],3,34962,true)}))
    const mesh=this.meshes.push({name:part.name,primitives:[primitive],
      extras:names.length?{targetNames:names}:undefined,weights:names.length?names.map(()=>0):undefined})-1
    const profile=!part.ink && skin ? part.rigMaterial??detectSurface(part.name,[{name:part.materialName}]).profile:undefined
    const swgstudioRigMaterial=profile && this.secondary===false ? {...profile,motion:0}:profile
    this.roots.push(this.nodes.push({name:part.name,mesh,skin:skin?0:undefined,
      extras:{swgstudioPaint:true,swgstudioInk:part.ink,swgstudioFace:names.length>0,swgstudioRigMaterial}})-1)
  }

  finish(){
    const doc:Fields={asset:{version:'2.0',generator:'SWG Studio'},scene:0,scenes:[{nodes:this.roots}],
      nodes:this.nodes,meshes:this.meshes,materials:this.materials,bufferViews:this.views,accessors:this.accessors,
      buffers:[{byteLength:this.size}]}
    for(const [key,arr] of Object.entries({skins:this.skins,textures:this.textures,images:this.images,
      samplers:this.samplers,extensionsUsed:[...this.extensions]}))if(arr.length)doc[key]=arr
    const json=new TextEncoder().encode(JSON.stringify(doc))
    const n=pad(json.length),start=28+n
    const out=new Uint8Array(start+this.size)
    new Uint32Array(out.buffer,0,5).set([0x46546c67,2,out.length,n,0x4e4f534a])
    out.fill(32,20+json.length,20+n)
    out.set(json,20)
    new Uint32Array(out.buffer,20+n,2).set([this.size,0x004e4942])
    let cursor=start
    for(const bytes of this.bytes){out.set(bytes,cursor);cursor+=pad(bytes.length)}
    return {glb:out.buffer,triangles:this.triangles}
  }
}
