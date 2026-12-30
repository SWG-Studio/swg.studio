import { chunk, floats, form, strings } from '../swg'
import { Block } from '../swgImport'
import type { GameCharacter } from '../swgCharacter'
import type { NpcSource } from './sources'
import type { TreLibrary } from './treLibrary'
import type { NpcFiles } from './validation'

export const collisionFields=['collisionHeight','collisionRadius','collisionOffsetX','collisionOffsetZ','collisionLength'] as const
type Field=typeof collisionFields[number]
export type MobileCollision=Partial<Record<Field,number>>

/** SkeletalAppearance2 ray tests use actual skinned triangles. The mobile
 * collision footprint lives in SCOT rather than in a static APPR extent. */
export function fitMobileCollision(surfaces:GameCharacter['surfaces']):MobileCollision {
  let bottom=Infinity,top=-Infinity
  for(const {positions:p} of surfaces)for(let i=1;i<p.length;i+=3){
    bottom=Math.min(bottom,p[i])
    top=Math.max(top,p[i])
  }
  if(!Number.isFinite(top-bottom))throw Error('Invalid bind pose for mobile collision.')
  const height=Math.max(.01,top-bottom)
  const x:number[]=[],z:number[]=[]
  // Sample the trunk instead of fitting the outstretched fingertips or a
  // long tail. Extremely small surfaces fall back to their full bounds.
  function sample(all:boolean) {
    for(const {positions:p} of surfaces)for(let i=0;i<p.length;i+=3){
      const t=(p[i+1]-bottom)/height
      if(all || t>=.25 && t<.8){ x.push(-p[i]); z.push(p[i+2]) }
    }
  }
  sample(false)
  if(x.length<8){ x.length=z.length=0; sample(true) }
  const range=(values:number[])=>{
    values.sort((a,b)=>a-b)
    const trim=Math.floor(values.length*.1),min=values[trim],max=values[values.length-trim-1]
    return {size:max-min,center:(min+max)*.5}
  }
  const width=range(x),length=range(z)
  const radius=Math.max(.01,Math.min(height*.5,Math.max(height*.12,width.size*.5)))
  return {collisionRadius:radius,collisionOffsetX:width.center,collisionOffsetZ:length.center,
    collisionHeight:height,collisionLength:Math.max(radius*2,length.size)}
}

function keyOf(b:Block){return b.text(0,b.data.indexOf(0))}
// Original PRE-CU templates use full species names in object paths. Treat
// these as candidates only. The local SHOT field remains authoritative.
const humanoidTemplates=new Map([
  ['hum','human'],['rod','rodian'],['bth','bothan'],['mon','moncal'],
  ['trn','trandoshan'],['twk','twilek'],['wke','wookiee'],['zab','zabrak'],
])
function templateVersion(block:Block|undefined,tags:string[]){
  if(block)for(const tag of tags){
    const version=block.all(tag)[0]
    if(version)return version
  }
}

/** SCOT fields inherit independently. Resolve only literal values for a
 * template whose effective SHOT appearance is exactly the selected SAT. */
export async function originalMobileCollision(source?:NpcSource, library?:Pick<TreLibrary,'has'|'read'>):Promise<MobileCollision> {
  if(!source || !library || !/^appearance\/[\w-]+\.sat$/.test(source.path)) return {}
  const stem=source.path.slice(11,-4)
  const species=/^[a-z]{3}_[fm]$/.test(stem) && humanoidTemplates.get(stem.slice(0,3))
  const alias=species && species+(stem.endsWith('_m')?'_male':'_female')
  const mobile=(id:string)=>'object/mobile/shared_'+id+'.iff'
  let template=source.template??mobile(alias && library.has(mobile(alias)) ? alias : stem)
  if(!/^object\/mobile\/shared_[\w-]+\.iff$/.test(template))return {}
  const visited=new Set<string>()
  const fields:MobileCollision={}
  let matched=false
  while(library.has(template)){
    if(visited.has(template))throw Error('Cyclic mobile collision template inheritance.')
    if(visited.size>=16)throw Error('Mobile collision template inheritance is too deep.')
    visited.add(template)
    const bytes=await library.read(template)
    if(bytes.length>262144)throw Error('Oversized mobile collision template.')
    const scot=new Block(bytes).all('SCOT')[0]
    if(!scot)break // e.g. STOT at the end of a creature's inheritance chain
    const version=templateVersion(scot,['0013','0012','0011','0010'])
    if(!version)break
    if(!matched){
      const shot=scot.all('STOT')[0]?.all('SHOT')[0]
      const object=templateVersion(shot,['0010','0009','0008','0007','0006','0005'])
      if(!object)return {}
      const appearance=object.all('XXXX').find(b=>keyOf(b)==='appearanceFilename')
      const at='appearanceFilename'.length+1
      if(appearance && appearance.data[at]!==0){
        if(appearance.data[at]!==1 || appearance.data.at(-1)!==0 ||
          appearance.text(at+1,-1).replaceAll('\\','/').toLowerCase()!==source.path)return {}
        matched=true
      }
    }
    for(const field of version.all('XXXX')){
      const key=keyOf(field) as Field
      if(!collisionFields.includes(key) || fields[key]!==undefined)continue
      const offset=key.length+1
      if(field.data[offset]===0)continue
      if(field.data[offset]!==1 || field.data[offset+1]!==32 || field.data.length!==offset+6)
        throw Error('Unsupported native mobile collision value for '+key+'.')
      fields[key]=field.float(offset+2)
    }
    const parent=scot.all('DERV')[0]?.one('XXXX')
    if(!parent || parent.data.length===1 && parent.data[0]===0)break
    template=parent.text(0,-1).replaceAll('\\','/').toLowerCase()
    if(parent.data.at(-1)!==0 || template.length>240 || !/^object\/(?:[\w-]+\/)+shared_[\w-]+\.iff$/.test(template))
      throw Error('Invalid parent mobile collision template path.')
  }
  return matched ? fields : {}
}

/** Keep all other template fields exactly as written by mobileTemplate. */
export function setMobileCollision(files:NpcFiles,stem:string,values:MobileCollision) {
  if(!Object.keys(values).length)return
  const path='object/mobile/shared_'+stem+'.iff'
  const scot=new Block(files[path]).one('SCOT'), body=scot.one('0012')
  const fields=body.all('XXXX').map(field=>{
    const key=keyOf(field) as Field
    const value=collisionFields.includes(key) ? values[key] : undefined
    if(value===undefined)return chunk('XXXX',field.data)
    if(!Number.isFinite(value) || Math.abs(value)>100000)throw Error('Invalid mobile collision size.')
    return chunk('XXXX',strings([key]),new Uint8Array([1,32]),floats([value]))
  })
  files[path]=form('SCOT',form('DERV',scot.one('DERV').data),form('0012',chunk('PCNT',body.one('PCNT').data),...fields),form('STOT',scot.one('STOT').data))
}
export async function preserveMobileCollision(files:NpcFiles,stem:string,source:NpcSource,library:TreLibrary) {
  setMobileCollision(files,stem,await originalMobileCollision(source,library))
}
