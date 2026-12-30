import { MeshBasicMaterial, MeshStandardMaterial, type Object3D, type Texture } from 'three'
import type { RigMaterial } from '../rigMaterials'
import type { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import type { Asset, Model } from '../project'
import {originals} from '../material/looks'

type View={byteOffset?:number; byteLength:number}
type Image={bufferView:number;mimeType:string}
type File={
  buffers:{byteLength:number}[];bufferViews:View[];images:Image[]
  materials:{pbrMetallicRoughness?:{baseColorTexture?:{index:number}}}[]
  textures:{source:number}[]
}

function read(data:ArrayBuffer){
  const length=new DataView(data).getUint32(12,true)
  const doc:File=JSON.parse(new TextDecoder().decode(new Uint8Array(data,20,length)))
  return {doc,view:(v:View)=>new Uint8Array(data,28+length+(v.byteOffset??0),v.byteLength)}
}

// Three's exporter rasterizes textures through a canvas, which re-encodes
// JPEG brushwork. Keep its edited nodes, materials and animation, but restore
// the unchanged embedded images by texture identity, never by array order.
export function preservePaint(exporter:GLTFExporter,assets:Asset[],models:Map<string,Model>){
  const maps=new Map<Texture,{source:string;index:number}>()
  const assignments=new Map<Object3D,RigMaterial>()
  for(const a of assets){
    const model=models.get(a.id)
    for(const [object,profile] of model?.rigMaterials??[])assignments.set(object,profile)
    if(!model?.sourceMaterials||!a.source)continue
    for(const [mesh,original] of model.original){
      if(mesh.userData.swgstudioPaint!==true)continue
      for(const mat of [original].flat()){
        if(!(mat instanceof MeshBasicMaterial||mat instanceof MeshStandardMaterial))continue
        // A custom or procedural texture must survive export as edited.
        const [original]=originals(mat)
        if(original instanceof MeshStandardMaterial && original.map!==mat.map)continue
        const index=model.sourceMaterials.get(mat)
        if(index!==undefined && mat.map)maps.set(mat.map,{source:a.source,index})
      }
    }
  }
  if(assignments.size)exporter.register(()=>({
    writeNode(object,node){
      const profile=assignments.get(object)
      if(profile)node.extras={...node.extras as object,swgstudioRigMaterial:profile}
    },
  }))
  const copies=new Map<string,Map<number,number>>()
  if(maps.size)exporter.register(()=>({
    writeTexture(map,def){
      const src=maps.get(map)
      if(!src||typeof def.source!=='number')return
      if(!copies.has(src.source))copies.set(src.source,new Map())
      copies.get(src.source)!.set(def.source,src.index)
    },
  }))
  return async (data:ArrayBuffer)=>{
    const type='model/gltf-binary'
    if(!copies.size)return new Blob([data],{type})
    const output=read(data)
    const doc=output.doc
    const chunks=doc.bufferViews.map(output.view)
    for(const [source,list] of copies){
      const input=read(await (await fetch(source)).arrayBuffer())
      for(const [destination,material] of list){
        const texture=input.doc.materials[material]?.pbrMetallicRoughness?.baseColorTexture
        if(!texture)continue
        const image=input.doc.images[input.doc.textures[texture.index].source]
        const target=doc.images[destination]
        if(!image||!target||!Number.isInteger(image.bufferView)||!Number.isInteger(target.bufferView))continue
        chunks[target.bufferView]=input.view(input.doc.bufferViews[image.bufferView])
        target.mimeType=image.mimeType
      }
    }
    const parts:BlobPart[]=[]
    let length=0
    for(const [i,bytes] of chunks.entries()){
      const padding=(4-bytes.length%4)%4
      Object.assign(doc.bufferViews[i],{byteOffset:length,byteLength:bytes.length})
      parts.push(bytes,new Uint8Array(padding))
      length+=bytes.length+padding
    }
    doc.buffers[0].byteLength=length
    const json=new TextEncoder().encode(JSON.stringify(doc))
    const size=Math.ceil(json.length/4)*4
    const header=new Uint32Array([0x46546c67,2,28+size+length,size,0x4e4f534a])
    return new Blob([header,json,new Uint8Array(size-json.length).fill(32),
      new Uint32Array([length,0x004e4942]),...parts],{type})
  }
}
