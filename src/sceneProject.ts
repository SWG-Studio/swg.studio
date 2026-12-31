import type {Group} from 'three/webgpu'

export type Triple=[number,number,number]
export type Transform={position:Triple,rotation:Triple,scale:Triple}
export type ObjectRecord=Transform & {snapshotId?:number,group?:string,id:string,asset:string,name:string}
export type Placement=ObjectRecord & {model:Group}
export type SceneProject={
  format:'swgs-scene-1'
  planet:string
  east:number
  north:number
  mode:number
  camera:{eye:Triple,target:Triple}
  selection:string|null
  snapshotHash?:string
  removed?:number[]
  selectedIds?:string[]
  gridSize?:number
  objects:ObjectRecord[]
}

export const objectLimit=1000
export const projectLimit=1500000
export const planets=['Tatooine','Naboo','Corellia','Dantooine','Dathomir','Endor','Lok','Rori','Talus','Yavin4']
export const axes=['position','rotation','scale'] as const
const bounds={position:[-10000,10000],rotation:[-36000,36000],scale:[.001,1000]}
function triple(value:unknown,key:keyof Transform):Triple{
  const [min,max]=bounds[key]
  if(!Array.isArray(value)||value.length!==3||!value.every(n=>Number.isFinite(n)&&n>=min&&n<=max))
    throw Error('Expected three '+key+' values from '+min+' to '+max+'.')
  return [value[0],value[1],value[2]]
}
export function transform(value:Transform):Transform{
  return {position:triple(value.position,'position'),rotation:triple(value.rotation,'rotation'),scale:triple(value.scale,'scale')}
}
export function record({id,name,asset,group,snapshotId,position,rotation,scale}:ObjectRecord):ObjectRecord{
  return {id,name,asset,group,snapshotId,position,rotation,scale}
}
export function parseScene(text:string):SceneProject{
  if(new Blob([text]).size>projectLimit)throw Error('Scene project exceeds 1.5 MB.')
  let p:SceneProject
  try{p=JSON.parse(text)}catch{throw Error('Invalid .swgs JSON.')}
  if(p?.format!=='swgs-scene-1')throw Error('Choose a Scene Builder .swgs project. Open 3D Studio projects in 3D Studio.')
  if(!planets.includes(p.planet)||![p.east,p.north].every(n=>Number.isInteger(n)&&Math.abs(n)<=8192)
    ||![0,1,2].includes(p.mode)||!Array.isArray(p.objects)||p.objects.length>objectLimit)
    throw Error('Invalid scene settings or object count.')
  const ids=new Set<string>()
  const objects=p.objects.map(o=>{
    if(!o||typeof o.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(o.id)||ids.has(o.id)
      ||typeof o.asset!=='string'||!o.asset.length||o.asset.length>512||typeof o.name!=='string'||o.name.length>256)
      throw Error('Invalid object reference or duplicate ID.')
    if(o.group!==undefined&&(typeof o.group!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(o.group)))throw Error('Invalid group ID.')
    if(o.snapshotId!==undefined&&(!Number.isInteger(o.snapshotId)||!Array.isArray(o.scale)||o.scale.some(n=>n!==1)))
      throw Error('Snapshot objects require their original scale and network ID.')
    if(o.id.startsWith('ws-')&&o.id!=='ws-'+o.snapshotId)throw Error('Invalid snapshot ID.')
    ids.add(o.id)
    return {...record(o),...transform(o)}
  })
  if(p.selection!==null&&!ids.has(p.selection))throw Error('The selected object is missing.')
  const {selectedIds,gridSize,snapshotHash,removed}=p
  if(snapshotHash!==undefined||removed!==undefined||objects.some(o=>o.snapshotId!==undefined)){
    if(typeof snapshotHash!=='string'||!/^[a-f0-9]{64}$/.test(snapshotHash)||!Array.isArray(removed)||
      removed.length>objectLimit||!removed.every(n=>Number.isInteger(n)&&!ids.has('ws-'+n)))
      throw Error('Invalid snapshot edit history.')
  }
  if(selectedIds!==undefined&&(!Array.isArray(selectedIds)||selectedIds.length>objects.length||
    !selectedIds.every(id=>ids.has(id))||new Set(selectedIds).size!==selectedIds.length||
    (selectedIds.at(-1)??null)!==p.selection))throw Error('Invalid selection.')
  if(gridSize!==undefined&&(!Number.isFinite(gridSize)||gridSize<.01||gridSize>128))throw Error('Invalid grid spacing.')
  const camera={eye:triple(p.camera?.eye,'position'),target:triple(p.camera?.target,'position')}
  return {format:p.format,planet:p.planet,east:p.east,north:p.north,mode:p.mode,camera,snapshotHash,removed,selectedIds,gridSize,selection:p.selection,objects}
}

// References are independent of GLB file names and import order.
export async function fileHash(data:ArrayBuffer){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
  return Array.from(bytes,n=>n.toString(16).padStart(2,'0')).join('')
}
export async function glbKey(data:ArrayBuffer){return 'glb:'+await fileHash(data)}
export function snapshotKey(group:Group){
  const pose=group.matrix.elements.map(v=>Math.round(v*1000)).join(',')
  const meshes=group.children.map(m=>'geometry' in m?(m as import('three/webgpu').Mesh).geometry.attributes.position.count:0)
  return 'snapshot:'+pose+':'+meshes.join(',').slice(0,250)
}
