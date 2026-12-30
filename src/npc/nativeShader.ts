import {multiplyBlocks} from './textureBlocks'
import * as T from 'three'
import { Block } from '../swgImport'
import { mips, swgMaterial } from '../swgCharacter'
import type { Surface } from '../project'
import { materialInfo } from './appearance'
import { checkTexture, nativeLinks } from './validation'
import type { TreLibrary } from './treLibrary'

// Material::load reads ambient, diffuse, emissive and specular in ARGB order.
// Preserve every unrelated channel, alpha, effect, texture stage and palette.
function mainMaterial(bytes:Uint8Array) {
  const root=new Block(bytes)
  const shader=(root.all('CSHD')[0]?.one('0001') ?? root).one('SSHT')
  const version=shader.all('0000')[0] ?? shader.one('0001')
  const table=version.all('MATS')[0]?.one('0000')
  if (!table) return
  const index=table.all('TAG ').findIndex(t=>t.text()==='NIAM')
  if (index===-1) return
  const data=table.all('MATL')[index]
  if (data?.data.length!==68) throw Error('Unrecognized native material layout.')
  return data
}

export function diffuseColor(bytes:Uint8Array) {
  const m=mainMaterial(bytes)
  return m ? new T.Color(m.float(20),m.float(24),m.float(28)) : new T.Color(0xffffff)
}

export function tintBlocks(source:Uint8Array,color:string) {
  checkTexture(source)
  return multiplyBlocks(source,color)
}

export type Paint = {color?:string, replacement?:string, material?:T.MeshStandardMaterial}
export function changes(original:string, settings:Surface|undefined, material:T.MeshStandardMaterial, shader?:string):Paint {
  if (shader !== undefined && shader!==original) {
    if (!/^shader\/[\w./-]+\.sht$/.test(shader) || shader.includes('..')) throw Error('Choose a linked shader or rebuild the materials.')
    return {replacement:shader}
  }
  if (!settings) return {}
  if (settings.mapping==='box' || settings.repeat && settings.repeat!==1 || settings.turn || settings.own===false)
    throw Error('Rebuild to change texture coordinates or remove native paint.')
  const changedMap=settings.pattern || settings.photo || settings.maps?.color
  if (changedMap && !material.map) throw Error('Wait for the color texture to load before exporting.')
  return {color:settings.color,material:changedMap?material:undefined}
}

/** Make a private shader only when the user edits it. Native links remain
 * external so shared game resources are never overwritten by an asset patch. */
export function shaderCopies(library:TreLibrary, stem:string, files:Record<string,Uint8Array>) {
  const cache=new Map<string,string>()
  let total=0
  return async function copy(path:string, paint:Paint) {
    if (paint.replacement) {
      if (!library.has(paint.replacement)) throw Error('Missing linked shader '+paint.replacement)
      return paint.replacement
    }
    if (cache.has(path)) return cache.get(path)!
    if (!library.has(path)) throw Error('Missing shader '+path+'. Link the matching art archives.')
    const original=await library.read(path)
    total+=original.length
    if (original.length>1024*1024 || total>32*1024*1024) throw Error('The shader set exceeds the native copy limit.')
    let color='#ffffff'
    try { color='#'+diffuseColor(original).getHexString() } catch { /* preserve unknown shaders by reference */ }
    const recolor=paint.color && paint.color.toLowerCase()!==color
    if (!recolor && !paint.material) { cache.set(path,path);return path }
    const name=stem+'_paint_'+cache.size, shader='shader/'+name+'.sht'
    let data:Uint8Array=original.slice()
    // a_specmap_aniso multiplies the sampled RGB by vertex lighting and
    // ignores MATL.diffuse. A private MAIN copy is required in that path.
    const mapTint=recolor && /effect[\\/]a_(?:specmap(?:_aniso)?|simple|punchout)\.eft\0/i.test(new Block(original).text())
    if (recolor && !mapTint) {
      const mat=mainMaterial(data)
      if (!mat) throw Error('No MAIN material in '+path+'. Use Rebuild for a new shader.')
      const rgb=new T.Color(paint.color!).toArray()
      for (let i=0;i<3;i++) {
        const diffuse=mat.float(20+4*i), ambient=mat.float(4+4*i)
        mat.view.setFloat32(4+4*i,ambient*rgb[i]/(diffuse || 1),true)
        mat.view.setFloat32(20+4*i,rgb[i],true)
      }
    }
    if (paint.material || mapTint) {
      const main=materialInfo(new Block(data))
      if (!main) throw Error('No MAIN color map on '+path+'. Use Rebuild to replace it.')
      const texture='texture/'+name+'.dds'
      if (paint.material) {
        const mat=paint.material.clone()
        mat.color.set(mapTint ? paint.color! : 0xffffff)
        files[texture]=swgMaterial(mips(mat.map!,mat,main.cutout),main.cutout,texture).dds
        mat.dispose()
      } else {
        const source=await library.read(main.path)
        total+=source.length
        if(total>32*1024*1024)throw Error('The texture set exceeds the native copy limit.')
        files[texture]=tintBlocks(source,paint.color!)
      }
      // A second sampler may use the same DDS for specular or normal data.
      // Leave it bound to the original resource.
      const refs=nativeLinks(path,data,true)
      if (refs.references.filter(r=>r===main.path).length!==1)
        throw Error('The color map shares another texture stage. Use Rebuild to change this material.')
      data=refs.rewrite(new Map([[main.path,texture]]))
    }
    files[shader]=data
    cache.set(path,shader)
    return shader
  }
}
