import * as T from 'three'
import type { Model, Project } from '../project'
import { read } from '../autorig/glb'
import { npcReferenceFiles } from '../swgCharacter'
import { Block } from '../swgImport'
import { changes, shaderCopies, type Paint } from './nativeShader'
import { nativeLinks, validateNpc, type NpcFiles } from './validation'
import { eyeFactor, paletteColors, paletteReferences, type SwgPalette } from './palette'
import { readEye } from './eye'
import { textureBlueprint } from './textureRenderer'
import type { TreLibrary } from './treLibrary'
import type { NpcSource } from './sources'

type Baseline={pbrMetallicRoughness?:{baseColorFactor?:number[],metallicFactor?:number,roughnessFactor?:number}}
const unsupported=(message:string)=>Error(message+' Choose Edited model to rebuild the appearance.')
const paletteKey=({path,variable}:Pick<SwgPalette,'path'|'variable'>)=>path+'|'+variable

// GLB colors can include a default palette tint. Compare to the imported
// preview itself so these defaults never get multiplied into native paint.
async function surfaceEdits(model:Model,doc:Project) {
  const source=doc.assets.find(a=>a.id===model.entries[0].id)?.source
  if(!source || !/^data:(?:model\/gltf-binary|application\/octet-stream);base64,/.test(source))throw unsupported('Missing original TRE preview.')
  const {json}=read(await (await fetch(source)).arrayBuffer())
  const original=json.materials as Baseline[]|undefined
  const edits=new Map<string,Paint>()
  const colors=new Map<string,string>()
  for(const {object,id,slots} of model.entries){
    if(!(object instanceof T.SkinnedMesh)) continue
    const path=object.userData.swgShader,item=doc.items[id]
    const mat=model.original.get(object)
    if(!item || item.hidden || item.deleted || !object.visible || !(mat instanceof T.MeshStandardMaterial) ||
      typeof path!=='string' || slots.length!==1)throw unsupported('The original surface or material is unavailable.')
    const index=model.sourceMaterials?.get(mat)
    const base=index===undefined?undefined:original?.[index]
    if(!base)throw unsupported('The imported material could not be matched.')
    const pbr=base.pbrMetallicRoughness,settings=doc.materials[slots[0]]
    if(!settings || Math.abs(settings.metalness-(pbr?.metallicFactor??1))>.00001 ||
      Math.abs(settings.roughness-(pbr?.roughnessFactor??1))>.00001 ||
      Object.keys(settings.maps??{}).some(key=>key!=='color') ||
      Object.keys(settings).some(key=>!['name','color','metalness','roughness','maps','pattern','photo','own','mapping','repeat','turn'].includes(key)))
      throw unsupported('Native materials support color, color texture and shader swaps only.')
    const paint=changes(path,settings,mat,item.swgShader)
    const before=readEye(mat.userData.swgEye)?.color ?? '#'+new T.Color().fromArray(pbr?.baseColorFactor??[1,1,1]).getHexString()
    if(settings.color.toLowerCase()===before)delete paint.color
    const tint=mat.userData.swgPalette as SwgPalette|undefined
    if(paint.color && tint) {
      const key=paletteKey(tint)
      if(colors.has(key) && colors.get(key)!==paint.color)throw unsupported('Conflicting colors for '+tint.variable+'.')
      colors.set(key,paint.color)
    }
    if(object.userData.swgTextureRenderer) {
      // The renderer overrides MAIN. Preserve it and drive the same skin
      // variable through the linked body, head and distant LOD shaders.
      if(paint.material || paint.replacement || (paint.color && !tint))
        throw unsupported('The client renders this surface from layers. Use Replace DDS for a single layer.')
      continue
    }
    if(paint.replacement && (settings.color.toLowerCase()!==before || settings.maps?.color || settings.pattern || settings.photo))
      throw unsupported('Choose either a replacement shader or a paint edit on '+path+'.')
    const previous=edits.get(path)
    if(previous && (previous.color!==paint.color || previous.replacement!==paint.replacement || previous.material!==paint.material))
      throw unsupported('One shared shader has conflicting edits: '+path+'.')
    edits.set(path,paint)
  }
  return {edits,colors}
}

/** Copy just the modified paths up to the SAT. Animation, skeleton, hardpoint,
 * morph, occlusion, detail and unedited shader data stay intact. */
export async function nativePaint(stem:string,title:string,source:NpcSource,library:TreLibrary,model:Model,doc:Project):Promise<NpcFiles>{
  if(source.cdf || source.extra || !source.path.endsWith('.sat') || !library.has(source.path))
    throw Error('Open a base SAT from the linked archives for native material edits.')
  const prefix=stem+'_paint',sat='appearance/'+prefix+'.sat'
  const files=npcReferenceFiles(stem,title,sat)
  const {edits,colors}=await surfaceEdits(model,doc), copy=shaderCopies(library,stem,files)
  const clones=new Map<string,string>(), seen=new Set<string>()
  let bytes=0
  async function readAsset(path:string){
    const data=await library.read(path)
    bytes+=data.length
    if(bytes>96*1024*1024)throw Error('This appearance exceeds the 96 MB native paint limit.')
    return data
  }
  // CustomizableShader initializes its value array to zero until it receives
  // CustomizationData. A linked texture renderer also starts at selector 0.
  // Give these private palette copies the chosen color at both selectors.
  // Leave other selector entries and shared installed palettes untouched.
  const swatches=new Map<string,string>()
  async function swatch(path:string,index:number) {
    const key=path+'|'+index
    const existing=swatches.get(key)
    if(existing)return existing
    const output=(await readAsset(path)).slice()
    const colors=paletteColors(new Block(output))
    if(index<0 || !Number.isInteger(index))throw unsupported('Choose a native palette swatch for '+path+'.')
    const offset=24+4*Math.min(index,colors.length-1)
    output.copyWithin(24,offset,offset+4)
    const label=path.includes('pc_eye_')?'pc_eye_':'tint_'
    const target='palette/'+prefix+'_'+label+swatches.size+'.pal'
    files[target]=output
    swatches.set(key,target)
    return target
  }
  async function paintRenderer(path:string) {
    if(!colors.size)return
    const data=await readAsset(path), recipe=textureBlueprint(new Block(data))
    const skin=recipe.layers[0].tint!
    const chosen=colors.get(paletteKey(skin))
    if(!chosen)return
    const index=paletteColors(new Block(await readAsset(skin.path))).indexOf(chosen.toLowerCase())
    const aliases=new Map<string,string>()
    for(const {tint} of recipe.layers)if(tint && tint.variable===skin.variable)
      aliases.set(tint.path,await swatch(tint.path,index))
    const target='texturerenderer/'+prefix+'_layer_'+clones.size+'.trt'
    files[target]=nativeLinks(path,data).rewrite(aliases)
    clones.set(path,target)
  }
  async function paintShader(path:string){
    let change=edits.get(path)
    let original:Block|undefined
    if(colors.size && !change?.replacement) {
      original=new Block(await readAsset(path))
      const factors=paletteReferences(original)
      const factor=eyeFactor(original,factors) ?? factors.find(f=>f.main)
      const color=factor && colors.get(paletteKey(factor))
      if(color)change={...change,color}
    }
    if(!change || !(change.color || change.material || change.replacement))return
    if(change.color){
      const data=original ?? new Block(await readAsset(path))
      const factors=paletteReferences(data), eye=eyeFactor(data,factors)
      const index=eye?factors.indexOf(eye):factors.findIndex(f=>f.main)
      if(index!==-1){
        // A TFAC color is a palette selection, distinct from the MATL tint.
        // Preserve the variable and the palette so in-game customization works.
        const factor=factors[index]
        if(!library.has(factor.path))throw Error('Missing native palette '+factor.path+'.')
        const colors=paletteColors(new Block(await readAsset(factor.path)))
        const chosen=colors.indexOf(change.color.toLowerCase())
        if(chosen<0)throw unsupported('Choose a native palette swatch for '+path+'.')
        const variant=change.material?await copy(path,{material:change.material}):path
        const target=variant!==path?variant:'shader/'+prefix+'_tint_'+clones.size+'.sht'
        const output=variant!==path?files[variant]:data.data.slice()
        const body=new Block(output).one('CSHD').one('0001')
        const pal=body.one('TFAC').all('PAL ')[index]
        pal.view.setInt32(pal.data.length-4,chosen,true)
        const table=body.one('SSHT').all('0000')[0]?.all('TFNS')[0]?.one('0000')
        const tag=pal.text(pal.data.indexOf(0)+2,pal.data.indexOf(0)+6)
        if(table)for(let pos=0;pos+8<=table.data.length;pos+=8)if(table.text(pos,pos+4)===tag)
          table.view.setUint32(pos+4,0xff000000|parseInt(colors[chosen].slice(1),16),true)
        files[target]=nativeLinks(path,output).rewrite(new Map([[factor.path,await swatch(factor.path,chosen)]]))
        clones.set(path,target)
        return
      }
    }
    const variant=await copy(path,change)
    if(variant!==path)clones.set(path,variant)
  }
  async function visit(path:string):Promise<void>{
    if(seen.has(path))return
    if(seen.size>=1024)throw Error('Too many native material dependencies.')
    if(!library.has(path))throw Error('Reconnect the matching archives. Missing '+path+'.')
    seen.add(path)
    if(path.endsWith('.trt'))return paintRenderer(path)
    if(path.endsWith('.sht'))return paintShader(path)
    const node=nativeLinks(path,await readAsset(path))
    for(const ref of node.references)await visit(ref)
    if(!node.references.some(ref=>clones.has(ref)))return
    const target=path===source.path?sat:'appearance/mesh/'+prefix+'_'+clones.size+path.slice(-4)
    const data=node.rewrite(clones)
    if(path.endsWith('.mgn') && data.length>1_000_000)throw Error('A cloned mesh exceeds the native size limit. Try a shorter file name.')
    files[target]=data
    clones.set(path,target)
  }
  await visit(source.path)
  for(const [path,edit] of edits)if((edit.color || edit.material || edit.replacement) && !clones.has(path))
    throw unsupported('The original material is missing or cannot accept the edit: '+path+'.')
  if(!clones.has(source.path))throw Error('No changed native materials. Choose Original SAT or edit a color, color map or shader first.')
  for(const path of Object.keys(files))if(library.has(path))throw Error('A linked asset already uses '+path+'. Choose a unique file name.')
  validateNpc(stem,files,library)
  return files
}
