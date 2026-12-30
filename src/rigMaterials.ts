import type {Object3D} from 'three'
import type {Entry, Item, Model} from './project'
import type {Layer} from './avatar/keyforms'

export const materialNames = {
  hair:'Hair', fur:'Fur', fabric:'Fabric', silk:'Silk', leather:'Leather',
  jewelry:'Jewelry', tail:'Tail', metal:'Metal', rigid:'Rigid',
} as const
export type RigKind = keyof typeof materialNames
// Motion is the swing amount. Pin is the fixed fraction measured from the root.
export type RigMaterial = {kind:RigKind; motion:number; stiffness:number; damping:number; pin:number; collision?:number}
// Keep older .swgstudio and GLB profiles valid. A deliberate zero opts out.
export const collisionGap=(profile:RigMaterial)=>profile.collision??.5

// Generated GLB shapes belong to animation playback, not facial controls.
export function expressionCount(entry:Entry){
  const count=entry.initial.morphs?.length??0
  const reserved=entry.object.userData.swgstudioPhysicsTargets
  return Number.isInteger(reserved) && reserved>0 && reserved<=count ? count-reserved : count
}
export type Assignment = {profile?:RigMaterial; source:string}
const profiles: Record<RigKind,[number,number,number,number]> = {
  hair:[.75,.38,.46,.14], fur:[.3,.68,.76,.45], fabric:[.58,.47,.66,.24],
  silk:[.84,.25,.39,.13], leather:[.22,.82,.84,.4], jewelry:[.62,.58,.48,.06],
  tail:[.78,.35,.51,.08], metal:[0,1,1,1], rigid:[0,1,1,1],
}

export function preset(kind:RigKind):RigMaterial {
  const [motion,stiffness,damping,pin]=profiles[kind]
  return {kind,motion,stiffness,damping,pin}
}

// Applying these is optional on existing PBR slots. A painted atlas may be
// shared by many unrelated parts and should keep its original response.
export const finishes:Partial<Record<RigKind,{roughness:number;metalness:number}>>={
  hair:{roughness:.42,metalness:0}, fur:{roughness:.92,metalness:0},
  fabric:{roughness:.85,metalness:0}, silk:{roughness:.32,metalness:0},
  leather:{roughness:.56,metalness:0}, jewelry:{roughness:.18,metalness:.8},
  metal:{roughness:.29,metalness:1},
}

export function isRigKind(value:unknown):value is RigKind {
  return typeof value==='string' && Object.hasOwn(profiles,value)
}
export function validRigMaterial(value:unknown):value is RigMaterial {
  if(!value || typeof value!=='object' || Array.isArray(value))return false
  const p=value as RigMaterial
  return isRigKind(p.kind) && Object.keys(p).length===(Object.hasOwn(p,'collision')?6:5) &&
    [p.motion,p.stiffness,p.damping,p.pin,p.collision===undefined ? .5 : p.collision].every(n=>Number.isFinite(n)&&n>=0&&n<=1) &&
    (!isRigid(p.kind) || (!p.motion && p.stiffness===1 && p.damping===1 && p.pin===1))
}
export function isRigid(kind:RigKind) {
  return kind==='rigid'||kind==='metal'
}

function words(label:string) {
  return label.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g,'$1 $2').replace(/[^\p{L}]+/gu,' ').trim().toLowerCase()
}

// Match whole words after splitting common PSD and rig naming conventions.
// Specific finishes take precedence over generic garment names, e.g. SilkCape.
const rules:[RigKind,RegExp][]=[
  ['jewelry',/\b(?:jewelry|jewellery|jewels?|ear ?rings?|pendants?|neck ?laces?|chokers?|lockets?|charms?|piercings?|beads?|bracelets?|anklets?|chains?)\b|ピアス|ペンダント|耳飾|ネックレス|首飾/],
  ['tail',/(?<!\bpony )(?<!\bpig )(?<!\btwin )\btails?\b|しっぽ|尻尾/],
  ['metal',/\b(?:metal|steel|titanium|brass|iron|armou?r|pauldrons?|helmet|plate|buckles?|clasps?)\b|金属|鎧/],
  ['leather',/\b(?:leather|suede|hide)\b|革/],
  ['silk',/\b(?:silk|silky|chiffon|satin|organza|gossamer)\b|絹/],
  ['fur',/\b(?:fur|furry|fluff|fluffy|pelt|mane|tufts?)\b|毛皮/],
  ['fabric',/\b(?:fabric|cloth|clothes|clothing|textiles?|garment|cotton|wool|denim|linen|velvet|knit|lace|tulle|canvas|tassels?|ribbons?|bows?|frills?|ruffles?|flounces?|pleats?|drapes?|dress|outfit|curtain|scar(?:f|ves)|sash|hood|hoodie|cape|cloak|mantle|veil|skirts?|robes?|sleeves?|coats?|jacket|shirts?|blouse|tunic|pants|trousers|hem|kimono)\b|衣|布|服|袖|スカート|リボン|マント|フリル/],
  ['hair',/\b(?:hair|hairline|bangs?|fringe|forelocks?|locks?|braids?|curls?|(?:pony|pig|twin) ?tails?|tresses|strands?|ahoge|braided|plaits?|wigs?)\b|髪|おくれ毛/],
  ['metal',/\b(?:gold|silver)\b/],
]

export function detectKind(label:string):RigKind|undefined {
  const text=words(label)
  if (/\b(?:background|backdrop|eye|eyes|eyelids?|eyebrows?|eyelashes|iris|pupil|mouth|teeth|skin|face|jaw|tongue|outline|ink)\b|背景|瞳|眉|まつ毛/.test(text)) return
  return rules.find(([,pattern])=>pattern.test(text))?.[0]
}

export function detectLayer(name:string,folders:string[],role?:string):RigKind|undefined {
  if (role && ['static','ear','eye','brow','mouth','nose','neck','circlet'].includes(role))return
  const trim=/\bfringe\b/.test(words(name))
  if (role==='body' && trim)return 'fabric'
  const direct=detectKind(name)
  if (!direct && (role==='face'||/\b(?:skin|eyes?|eyebrows?|eyelids?|sclera|iris|pupil|mouth|face|background|body|hand)\b/.test(words(name))))return
  for (let i=folders.length-1;i>=0;i--) {
    const kind=detectKind(folders[i])
    if(!kind)continue
    if(!direct || (kind==='jewelry' && direct==='metal') ||
      (trim && ['fabric','silk','leather'].includes(kind)))return kind
    break
  }
  if (direct)return direct
  if (role==='bang'||role==='hair'||role==='lock')return 'hair'
  if (role==='pendant')return 'jewelry'
}

export function layerAssignment(layer:Layer,role?:string):Assignment {
  if(layer.rigMaterial)return {profile:layer.rigMaterial,source:'Generated layer'}
  const kind=detectLayer(layer.placement?.name||layer.id,[],role)
  if(kind)return {profile:preset(kind),source:'Layer name or role'}
  const ids=layer.bindings.map(b=>b.id)
  if(ids.some(id=>/^ParamHair/.test(id)))return {profile:preset('hair'),source:'Hair control'}
  if(ids.some(id=>/^Param(Cloth|Skirt|Fabric|Sleeve|Cape)/.test(id)))return {profile:preset('fabric'),source:'Clothing control'}
  return {source:'Unassigned'}
}

export function detectSurface(name:string,materials:{name:string;finish?:unknown}[]):Assignment {
  const kind=detectKind(name)
  const hints=new Set<RigKind>()
  for (const {name,finish} of materials) {
    const hint=isRigKind(finish)?finish:finish==='jewel'?'jewelry':detectKind(name)
    if(hint)hints.add(hint)
  }
  if(hints.size>1)return {source:'Mixed materials'}
  const hint=[...hints][0]
  if(hint && (!kind || kind==='fabric' || hint===kind))
    return {profile:preset(hint),source:'Material name'}
  return kind?{profile:preset(kind),source:'Mesh name'}:{source:'Unassigned'}
}

function glbAssignment(entry:Entry,model:Model):Assignment {
  const data=entry.object.userData
  if(validRigMaterial(data.swgstudioRigMaterial))return {profile:data.swgstudioRigMaterial,source:'Embedded GLB profile'}
  if(isRigKind(data.swgstudioSpring))return {profile:preset(data.swgstudioSpring),source:'Spring joint'}
  if(entry.type==='bone'){
    const kind=detectKind(entry.initial.name)
    return kind?{profile:preset(kind),source:'Joint name'}:{source:'Unassigned'}
  }
  const materials=model.original.get(entry.object as import('three').Mesh)
  return detectSurface(entry.initial.name,materials?[materials].flat().map(m=>({name:m.name,finish:m.userData.swgstudioFinish})):[])
}

export function identifyMaterials(model:Model,protectedJoint:(object:Object3D)=>boolean) {
  if (model.root.children[0]?.userData.swgRig || !model.entries.some(e=>e.type==='bone'||e.initial.morphs?.length))return
  const authoredSprings = new Set(model.springs?.bones)
  const data=model.avatar?.data
  for(const [index,entry] of model.entries.entries()) {
    if(data) {
      // AvatarRig builds the root and head, then one entry per paint layer.
      const layer=data.layers[index-2]
      if(layer)entry.rigDefault=layerAssignment(layer,data.generation?.roles[layer.id])
      continue
    }
    const tags=entry.object.userData
    if(tags.swgstudioPhysicsBaked===true)continue
    if(entry.type==='bone') {
      if(authoredSprings.has(entry.object) || protectedJoint(entry.object) || tags.swgstudioSpring==='ear')continue
    } else if (entry.type!=='part' || !model.original.has(entry.object as import('three').Mesh) ||
      tags.swgstudioInk===true || tags.psdLayer || /^(ink|outlines?)\b/i.test(words(entry.initial.name)))continue
    entry.rigDefault=glbAssignment(entry,model)
  }
}

export function rigTarget(_model:Model,entry:Entry) {
  return !!entry.rigDefault
}
export function rigAssignment(_model:Model,entry:Entry,item:Item):Assignment {
  return item.rigMaterial?{profile:item.rigMaterial,source:'Manual'}:entry.rigDefault??{source:'Unassigned'}
}

// Keep a stable map until an edit actually changes the assigned profiles.
// A new map lets a running preview reset just its material simulation.
export function syncRigMaterials(model:Model,items:Record<string,Item>) {
  const old=model.rigMaterials
  const next=new Map<Object3D,RigMaterial>()
  for(const entry of model.entries) {
    const item=items[entry.id]
    if(!entry.rigDefault || item.deleted)continue
    const profile=item.rigMaterial??entry.rigDefault.profile
    if(profile)next.set(entry.object,profile)
  }
  if(old.size===next.size && (!model.avatar || model.avatar.rigMaterials.size===old.size) &&
      [...next].every(([object,p])=>old.get(object)===p))return
  model.rigMaterials=next
  if(model.avatar){
    model.avatar.rigMaterials.clear()
    for(const [object,profile] of next)model.avatar.rigMaterials.set(object,profile)
  }
}
