import {readPainting} from '../../layers/bitmap'
import {detectLayer} from '../../rigMaterials'
import type {Paint} from './types'

export function label(l:Paint){
  return l.name.normalize('NFKC').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_ .-]+/g,' ').trim().toLowerCase()
}
export const midX=(l:Paint)=>l.left+l.width/2
export const midY=(l:Paint)=>l.top+l.height/2
const area=(l:Paint)=>l.width*l.height
const largest=(layers:Paint[])=>layers.slice().sort((a,b)=>area(b)-area(a))[0] as Paint|undefined
export const isEarring=(l:Paint)=>/ear[ _-]?(ring|charm|chain)|pierc|ピアス|耳飾/i.test([label(l),...l.folders].join(' '))
export const isEar=(l:Paint)=>/\b(ear|ears|pinna)\b|猫耳|獣耳|みみ|耳/.test(label(l)) &&
  !/ornament|飾/.test(label(l)) && !isEarring(l) && detectLayer(l.name,l.folders)!=='jewelry'
export const isBody=(l:Paint)=>/torso|body|sleeve|outfit|bodice|dress|skirt|shirt|collar|chest|arm\b|belt|tassel|necklace|pendant|衣|服|体|胴|胸|肩|腕|首飾/.test(label(l))
const sideOf=(l:Paint,center:number)=>midX(l)<center?'R':'L'

export async function extract(file:File){
  const {width,height,layers}=await readPainting(file)
  if(layers.length<2)throw Error('Use a layered drawing with separate painted parts. A flattened image has no independent pieces to rig.')
  const ids=new Set<string>()
  const paints:Paint[]=layers.map((l,i)=>{
    const folders=l.folders.map(f=>f.name||'Group')
    const clean=l.name.normalize('NFKC').replace(/[^A-Za-z0-9.-]+/g,'_').slice(0,109)
    const base=/^[A-Za-z]/.test(clean)?clean:'Layer'+(i+1)
    let id=base,suffix=1
    while(ids.has(id))id=base+'_'+(++suffix)
    ids.add(id)
    const {width:w,height:h,pixels}=l
    return {id,folders,name:l.name,pixels,width:w,height:h,hidden:l.hidden,opacity:l.opacity,
      left:Math.round(width/2+l.x*height/1.8-w/2),top:Math.round(height-l.y*height/1.8-h/2)}
  })
  return {width,height,paints}
}

// Infer landmarks in document coordinates. Keep the facial center independent
// of the canvas center so an asymmetric costume cannot move a head pivot.
export function landmarks(paints:Paint[],width:number,height:number,warnings:string[]){
  const visible=paints.filter(l=>!l.hidden&&l.opacity>0)
  if(!visible.length)throw Error('Enable the resting artwork in the PSD before generating a rig. All painted layers are hidden.')
  const face=largest(visible.filter(l=>/^(?:(?:skin|main|base) )?(face|head|顔|輪郭|頭)(?: (base|skin|outline|main|shape|color))?$/.test(label(l))))
  const eyes=visible.filter(l=>/\b(eye|iris|sclera|pupil|eyes)\b|目|瞳/.test([label(l),...l.folders].join(' ').toLowerCase()) &&
    !/brow|shade|skin|glint|lash|upper|lower|highlight|eyelid|眉/.test(label(l)))
  const whites=eyes.filter(l=>/white|sclera|白/.test(label(l)))
  const pair=whites.length>=2?whites:eyes
  const lo=pair.length?Math.min(...pair.map(midX)):0, hi=pair.length?Math.max(...pair.map(midX)):0
  const cx=face?midX(face):hi-lo>width*.05?(lo+hi)/2:width/2
  const span=face?.width??(hi-lo>width*.05?Math.min(width,(hi-lo)*1.8):Math.min(width*.63,height*.58))
  const eyeY=pair.length?pair.reduce((s,l)=>s+midY(l),0)/pair.length:face?face.top+face.height*.56:height*.36
  const chin=face?face.top+face.height:eyeY+span*.55
  const pivot:[number,number]=[cx,eyeY+.76*(chin-eyeY)]
  const anchors:Partial<Record<'L'|'R',Paint>>={}
  for(const side of ['R','L'] as const){
    const ears=paints.filter(l=>isEar(l)&&sideOf(l,cx)===side)
    anchors[side]=largest(ears.filter(l=>!l.hidden))??largest(ears)
  }
  if(!face)warnings.push('No named face base. The turn pivot is estimated from eye spacing or canvas size.')
  if(!(lo<cx && hi>cx))warnings.push('Separate eye whites or irises were not detected on both sides. Check gaze and blinks.')
  if(!paints.some(l=>/mouth|lip|口|唇/i.test([label(l),...l.folders].join(' '))))warnings.push('No named mouth paint found. Separate and label lip or mouth layers to enable speech.')
  const neck=largest(visible.filter(l=>/^(?:neck|首)(?: base| skin)?$/.test(label(l))))
  return {cx,span:Math.max(4,span),eyeY,chin,pivot,face,neck,anchors,height,width}
}
export type Layout=ReturnType<typeof landmarks>

export function roleOf(l:Paint,r:Layout){
  const s=label(l)
  if(l===r.face)return 'face'
  if(isEar(l))return 'ear'
  if(/background|backdrop|\bbg\b|背景/.test(s))return 'static'
  const material=detectLayer(l.name,l.folders)
  if(material==='tail')return 'body'
  if(material==='jewelry'){
    const accessory=[s,...l.folders].join(' ').toLowerCase()
    if(isEarring(l))return 'ornament'
    if(/neck[ _-]?lace|pendant|choker|locket|首飾|ネックレス|ペンダント/.test(accessory))return 'pendant'
    return midY(l)<r.chin?'ornament':'body'
  }
  if(/tassel/.test(s))return 'pendant'
  const path=l.folders.join(' ').toLowerCase()
  if(material==='fabric'||material==='silk'||material==='leather'){
    if(/ribbon|bow\b|veil|リボン/.test(s+' '+path) && (midY(l)<r.chin||/hair|髪/.test(s+' '+path)))return 'ornament'
    return 'body'
  }
  if(isBody(l)||(/fringe/.test(s)&&midY(l)>r.chin))return 'body'
  if(/\bneck\b|throat|首/.test(s))return 'neck'
  if(/nose|nasal|bridge|鼻/.test(s))return 'nose'
  if(/circlet|forehead|tiara|額/.test(s))return 'circlet'
  if(/brow lock/.test(s))return 'bang'
  if(/lock|curl|loop|temple wave|spiral|strand|braid|(?:pony|pig|twin) ?tail|おくれ毛|横髪/.test(s))return 'lock'
  if(/feather|earring|ear ring|pierc|charm|羽根|ピアス/.test(s))return 'ornament'
  if(/bang|swept|forelock|fringe|front hair|hair front|前髪/.test(s))return 'bang'
  if(/hair|crown|crest|髪/.test(s))return 'hair'
  if(/jaw|chin|cheek|temple|orbit|crani|face|shade|skin|brow|顎|眉|頬/.test(s))return 'face'
  if(material==='hair'){
    if(/bang|forelock|fringe|前髪/.test(path))return 'bang'
    if(/ponytail|pony tail|braid|lock|curl|pigtail|strand/.test(path))return 'lock'
    return 'hair'
  }
  if(/hair|髪/.test(path))return 'hair'
  if(/head|face|頭|顔/.test(path))return 'face'
  if(/body|clothes|体|服/.test(path))return 'body'
  return midY(l)<r.chin?'face':'body'
}
