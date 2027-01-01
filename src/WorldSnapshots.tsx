import {useEffect,useRef,useState,type RefObject} from 'react'
import {ChevronRight,FolderSearch} from 'lucide-react'
import {planets} from './sceneProject'
import {indexTreDirectories,type TreLocation} from './treIndex'

const paths=planets.map(planet=>{
  const name=planet.toLowerCase()
  return {planet,ws:'snapshot/'+name+'.ws',trn:'terrain/'+name+'.trn',map:'texture/ui_map_'+name+'.dds'}
})
const wanted=new Set(paths.flatMap(({ws,trn,map})=>[ws,trn,map]))
type WorldIndex=Map<string,{snapshot:TreLocation,terrain?:TreLocation,map?:TreLocation}>
export type SnapshotScan={volumes:File[],worlds:WorldIndex,warnings:string[]}

export function WorldSnapshots({folder,busy,active,open}:{
  folder:RefObject<HTMLInputElement|null>,busy:boolean,active?:SnapshotScan,
  open:(scan:SnapshotScan,planet:string)=>void
}){
  const dialog=useRef<HTMLDialogElement>(null),archives=useRef<HTMLInputElement>(null)
  const task=useRef<AbortController|null>(null)
  const [results,show]=useState(active)
  const [status,report]=useState(''),[error,fail]=useState('')
  useEffect(()=>{
    folder.current!.setAttribute('webkitdirectory','')
    return ()=>task.current?.abort()
  },[folder])
  async function scan(input:HTMLInputElement){
    const files=Array.from(input.files??[])
    input.value=''
    if(!files.length)return
    dialog.current!.showModal()
    const controller=task.current=new AbortController()
    show(undefined);fail('')
    try{
      // Ignore backups, subfolders and unrelated client configs.
      const local=files.filter(f=>/\.tre$/i.test(f.name)&&(!f.webkitRelativePath||f.webkitRelativePath.split('/').length===2))
      if(!local.length)throw Error('Choose the folder that directly contains your .tre files.')
      const {index,volumes,warnings}=await indexTreDirectories(local,{
        paths:wanted,signal:controller.signal,
        progress:(done,total,name)=>report(`Scanning ${Math.min(done+1,total)} of ${total} · ${name}`)
      })
      const worlds:WorldIndex=new Map()
      for(const {planet,ws,trn,map} of paths){
        const snapshot=index.get(ws)
        if(snapshot)worlds.set(planet,{snapshot,terrain:index.get(trn),map:index.get(map)})
      }
      show({volumes,worlds,warnings})
    }catch(e){
      if(!controller.signal.aborted)fail(e instanceof Error?e.message:String(e))
    }finally{
      if(task.current===controller)report('')
    }
  }
  return <>
    <button disabled={busy} onClick={()=>dialog.current?.showModal()}><FolderSearch/>Find snapshots</button>
    <input hidden type="file" multiple ref={folder} aria-label="World game folder" onChange={e=>void scan(e.currentTarget)}/>
    <input hidden type="file" multiple ref={archives} accept=".tre" aria-label="Snapshot archives" onChange={e=>void scan(e.currentTarget)}/>
    <dialog ref={dialog} className="world-snapshots" aria-label="World snapshots" onClose={()=>task.current?.abort()}>
      <div className="world-row"><h2>World snapshots</h2>
        <button onClick={()=>dialog.current?.close()}>Close</button>
      </div>
      <p>Scan local TREs for planet snapshots. Terrain and map files are optional.</p>
      <div className="world-row">
        <button className="accent" disabled={!!status} onClick={()=>folder.current?.click()}>Choose game folder</button>
        <button disabled={!!status} onClick={()=>archives.current?.click()}>Select TREs</button>
      </div>
      {status&&<p role="status">{status}</p>}
      {error&&<p role="alert">{error}</p>}
      {results&&<>
        <p role="status">{results.worlds.size
          ?`${results.worlds.size} planet${results.worlds.size===1?'':'s'} · ${results.volumes.length} TRE${results.volumes.length===1?'':'s'} scanned · Choose a planet to open it.`
          :'No snapshots found. Include core or patch TREs containing snapshot/<planet>.ws.'}</p>
        {!!results.worlds.size&&<div className="snapshot-list">
          <div><span>Planet</span><span>Snapshot (.ws)</span><span>Terrain (.trn)</span><span>Map (.dds)</span></div>
          {Array.from(results.worlds,([planet,{snapshot,terrain,map}])=>
            <button key={planet} aria-label={'Open '+planet} disabled={busy}
              aria-description={`Snapshot ${snapshot.archive}. Terrain ${terrain?.archive??'unavailable'}. Map ${map?.archive??'unavailable'}.`}
              onClick={()=>{dialog.current?.close();open(results,planet)}}>
              <strong>{planet}</strong>
              <span>{snapshot.archive}</span><span>{terrain?.archive??'—'}</span><span>{map?.archive??'—'}</span>
              <ChevronRight/>
            </button>)}
        </div>}
        {!!results.warnings.length&&<details>
          <summary>Skipped archives ({results.warnings.length})</summary>
          {results.warnings.map(w=><p key={w}>{w}</p>)}
        </details>}
      </>}
    </dialog>
  </>
}
