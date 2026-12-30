import {isGarment} from './npc/kinds'
import type {TreLibrary,NpcDemo} from './npc/treLibrary'

export const categories=['All','Weapon','Building','House','Clothing','Creature','Character','Vehicle','Furniture','Prop','Kit','Resource']
export type Asset={id:string,name:string,category:string,search:string,model?:number,placeable:boolean,tint?:string,original?:string}
const normalize=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()
const types=/^appearance\/.+\.(apt|lod|sat|msh|cmp|mgn|lmg)$/
const template=/^object\/.+\.iff$/
const aliases:Record<string,string>={
  wp:'weapon',weapons:'weapon',buildings:'building',houses:'house',clothes:'clothing',garment:'clothing',
  tshirt:'shirt',shirts:'shirt',rifles:'rifle',pistols:'pistol',tat:'tatooine',nab:'naboo',
  armour:'armor'
}
function category(path:string,tokens:string){
  if(!/\b(door|painting|gate|sign|deed|floor|roof)\b/.test(tokens)&&/\b(house|residence|villa|dwelling|homestead)\b/.test(tokens))return 'House'
  if(/\b(building|bldg|structure|starport|cantina|garage|temple|bunker|tower|hangar)\b/.test(tokens))return 'Building'
  if(/\b(wp|weapon|rifle|pistol|carbine|sword|blaster|saber|lightsaber|axe|knife|polearm)\b/.test(tokens))return 'Weapon'
  if(isGarment(path)||/\b(clothing|clothes|wearables|wearable|shirt|pants|jacket|skirt|armor|boots|robe)\b/.test(tokens))return 'Clothing'
  if(/\b(vehicle|speeder|swoop|ship|landspeeder|starfighter)\b/.test(tokens))return 'Vehicle'
  if(/\b(furniture|chair|table|bed|couch|desk|shelf|cabinet)\b/.test(tokens))return 'Furniture'
  if(/\b(creature|animal|fauna|bantha|rancor|dewback)\b/.test(tokens))return 'Creature'
  if(/\b(mobile|npc|player|dressed)\b/.test(tokens)||path.endsWith('.sat'))return 'Character'
  return 'Prop'
}
export function describe(path:string,label?:string):Asset{
  const name=label||path.split('/').pop()!.replace(/\.[^.]+$/,'').replace(/^shared_/,'').replaceAll('_',' ')
  const tokens=normalize(path.replace(/shared_/g,'')+' '+name)
  const placeable=types.test(path)||(template.test(path)&&!/^object\/(draft_schematic|intangible|mission|group|universe)\//.test(path))
  const kind=placeable?category(path,tokens):'Resource'
  return {id:path,name,category:kind,placeable,search:tokens+' '+kind.toLowerCase()+(kind==='House'?' building':'')}
}
export function kit(name:string,model:number):Asset{
  return {id:'kit/'+model,name,model,category:'Kit',placeable:true,search:normalize(name)+' kit'}
}
export function catalog(library:TreLibrary,labels=new Map<string,string>()){
  const names=new Map(library.search('',library.entries.length).map(d=>[d.path,d.name]))
  const entries=library.entries.map(path=>describe(path,labels.get(path)||names.get(path)))
  const priority=(a:Asset)=>!a.placeable?6:labels.has(a.id)?0:
    /^object\/building\//.test(a.id)?1:/\.(mgn|msh)$/.test(a.id)?5:
    template.test(a.id)?4:/\.lod$/.test(a.id)?3:2
  return entries.sort((a,b)=>priority(a)-priority(b)||a.name.localeCompare(b.name))
}
const colors:Record<string,string>={red:'#ef3030',blue:'#337aff',green:'#39ac55',yellow:'#fed54b',
  purple:'#a654dd',pink:'#ff88bb',orange:'#ff8730',black:'#282828',white:'#ffffff'}
export function tinted(a:Asset,color:string):Asset{
  if(!Object.hasOwn(colors,color)||a.category!=='Clothing')throw Error('Unknown clothing tint.')
  return {...a,id:'tint:'+color+':'+a.id,original:a.id,name:a.name+' · '+color+' tint',tint:colors[color]}
}
export function results(assets:Asset[],q:string,filter='All',offset=0){
  const words=normalize(q).split(' ').filter(Boolean).flatMap(word=>Object.hasOwn(aliases,word)?aliases[word].split(' '):[word])
  const color=words.find(w=>Object.hasOwn(colors,w))
  const terms=words.filter(w=>w!==color)
  const exact=q.trim().toLowerCase()
  const buckets:Asset[][]=[[],[],[],[],[]]
  let total=0
  for(const asset of assets){
    if(filter!=='All'&&asset.category!==filter&&!(filter==='Building'&&asset.category==='House'))continue
    const pathMatch=asset.id===exact
    if(!pathMatch&&!terms.every(w=>asset.search.includes(w)))continue
    const variant=color&&!pathMatch&&!asset.search.split(' ').includes(color)
    if(variant&&(asset.category!=='Clothing'||!terms.length))continue
    const rank=pathMatch?0:!asset.placeable?4:variant?3:asset.name.toLowerCase()===exact&&exact!==asset.category.toLowerCase()?0:
      terms.includes(asset.category.toLowerCase())?1:2
    buckets[rank].push(asset)
    total++
  }
  const hits:Asset[]=[]
  for(const [i,list] of buckets.entries()){
    if(offset>=list.length){offset-=list.length;continue}
    for(const entry of list.slice(offset,offset+40-hits.length))hits.push(i===3?tinted(entry,color!):entry)
    offset=0
    if(hits.length===40)break
  }
  return {total,hits}
}

export async function assetBlob(library:TreLibrary,id:string,resolve:(path:string)=>Promise<string>){
  const {npcGlb}=await import('./npc/treLibrary')
  let path=id
  let entry=library.search(id,1)[0]
  if(entry?.path===id)return (await npcGlb(library,entry)).glb
  if(template.test(id)){
    path=await resolve(id)
    entry=library.search(path,1)[0]
    if(entry?.path===path)return (await npcGlb(library,entry)).glb
  }
  if(!types.test(path))throw Error('This template has no standalone model. Choose a linked appearance or mesh.')
  const kind=path.slice(-3) as NpcDemo['kind']
  return (await npcGlb(library,{path,kind,name:path,archive:''})).glb
}
