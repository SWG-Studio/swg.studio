import {planets} from './sceneProject'
import {databaseName} from './browserDatabase'
import {indexTreDirectories,type TreDirectories,type TreLocation} from './treIndex'

export type GameDirectory=FileSystemDirectoryHandle & {
  queryPermission():Promise<PermissionState>
  requestPermission():Promise<PermissionState>
}
type Folder={name:string,handle?:GameDirectory,directories:TreDirectories}
export type RecentWorld={folder:Folder,planet:string}
type WorldIndex=Map<string,{snapshot:TreLocation,terrain?:TreLocation,map?:TreLocation}>
export type SnapshotScan={volumes:File[],worlds:WorldIndex,warnings:string[],folder?:Folder}

// Persist one read-only handle and the filtered offsets. File objects stay in this tab.
export async function recentWorld(value?:RecentWorld|null){
  const name=await databaseName('World')
  return new Promise<RecentWorld|undefined>((resolve,reject)=>{
    const request=indexedDB.open(name,1)
    request.onupgradeneeded=()=>request.result.createObjectStore('folders')
    request.onerror=()=>reject(request.error)
    request.onsuccess=()=>{
      const db=request.result
      try{
        const tx=db.transaction('folders',value===undefined?'readonly':'readwrite')
        const store=tx.objectStore('folders')
        const op=value===undefined?store.get('last'):value?store.put(value,'last'):store.delete('last')
        tx.oncomplete=()=>resolve(value===undefined?op.result:undefined)
        tx.onabort=()=>reject(tx.error)
      }catch(e){reject(e)}
      finally{db.close()}
    }
  })
}

const paths=planets.map(planet=>{
  const name=planet.toLowerCase()
  return {planet,ws:'snapshot/'+name+'.ws',trn:'terrain/'+name+'.trn',map:'texture/ui_map_'+name+'.dds'}
})
const wanted=new Set(paths.flatMap(({ws,trn,map})=>[ws,trn,map]))

async function folderFiles(handle:GameDirectory,signal:AbortSignal){
  const files:File[]=[]
  for await(const item of handle.values()){
    signal.throwIfAborted()
    if(item.kind!=='file'||!/\.tre$/i.test(item.name))continue
    if(files.length>=512)throw Error('Choose up to 512 TRE archives at once.')
    files.push(await item.getFile())
  }
  // Directory iteration order may change between visits. Keep equal-priority patches stable.
  return files.sort((a,b)=>a.name.localeCompare(b.name))
}

export async function scanWorlds(input:File[]|GameDirectory,signal:AbortSignal,
  progress:(done:number,total:number,name:string)=>void,previous?:Folder):Promise<SnapshotScan>{
  const handle=Array.isArray(input)?undefined:input
  const files=Array.isArray(input)?input:await folderFiles(input,signal)
  const name=handle?.name||files[0]?.webkitRelativePath?.split('/')[0]
  // Ignore backups, subfolders and unrelated client configs.
  const local=files.filter(f=>/\.tre$/i.test(f.name)&&(!f.webkitRelativePath||f.webkitRelativePath.split('/').length===2))
  if(!local.length)throw Error('Choose the folder that directly contains your .tre files.')
  const {index,volumes,warnings,directories}=await indexTreDirectories(local,{
    paths:wanted,signal,progress,cached:previous?.name===name?previous?.directories:undefined
  })
  const worlds:WorldIndex=new Map()
  for(const {planet,ws,trn,map} of paths){
    const snapshot=index.get(ws)
    if(snapshot)worlds.set(planet,{snapshot,terrain:index.get(trn),map:index.get(map)})
  }
  return {volumes,worlds,warnings,folder:name?{handle,name,directories}:undefined}
}
