import {useEffect,useRef,useState} from 'react'
import {ChevronRight,FolderSearch} from 'lucide-react'
import {recentWorld,scanWorlds,type GameDirectory,type RecentWorld,type SnapshotScan} from './worldFolder'

export function useWorldSnapshots({busy,report,fail,choose,open}:{
  busy:boolean,report:(text:string)=>void,fail:(text:string)=>void,choose:(planet:string)=>void,
  open:(scan:SnapshotScan,planet:string)=>Promise<void>
}){
  const dialog=useRef<HTMLDialogElement>(null),archives=useRef<HTMLInputElement>(null)
  const folder=useRef<HTMLInputElement>(null)
  const task=useRef<AbortController|null>(null)
  const forgotten=useRef<RecentWorld['folder']|undefined>(undefined)
  const [last,setLast]=useState<RecentWorld>()
  const [results,show]=useState<SnapshotScan>()
  const [status,progress]=useState(''),[error,warn]=useState('')

  async function remember(scan:SnapshotScan,planet:string){
    if(!scan.folder||forgotten.current===scan.folder)return
    const next={folder:scan.folder,planet}
    try{
      await recentWorld(next)
      setLast(next)
    }catch{fail('Could not remember this folder. Check your browser’s site storage settings.')}
  }
  async function forget(){
    try{
      await recentWorld(null)
      forgotten.current=last?.folder
      setLast(undefined)
    }catch{warn('Could not forget the folder. Check your browser’s site storage settings.')}
  }

  async function scan(input:File[]|GameDirectory,resume?:RecentWorld){
    task.current?.abort()
    const controller=task.current=new AbortController()
    const update=resume?report:progress
    if(!resume)dialog.current?.showModal()
    show(undefined);warn('')
    update(resume?'Reopening '+resume.planet+'…':'Checking TREs…')
    try{
      const found=await scanWorlds(input,controller.signal,(done,total,name)=>
        update(`Checking ${Math.min(done+1,total)} of ${total} · ${name}`),resume?.folder)
      show(found)
      if(resume){
        if(found.folder?.name===resume.folder.name&&found.worlds.has(resume.planet)){
          await open(found,resume.planet)
        }else{
          warn(resume.planet+' is unavailable in this folder. Choose a snapshot or another folder.')
          dialog.current?.showModal()
        }
      }
    }catch(e){
      if(controller.signal.aborted)return
      const message=e instanceof Error?e.message:String(e)
      if(resume)fail('Could not reopen '+resume.folder.name+'. '+message)
      else warn(message)
    }finally{
      if(task.current===controller)update('')
    }
  }
  // Restore once for the whole editor, including trips into the 3D region and back.
  useEffect(()=>{
    let live=true
    async function restore(){
      try{
        const saved=await recentWorld()
        if(!saved||!live)return
        setLast(saved)
        choose(saved.planet)
        const handle=saved.folder.handle
        if(handle&&await handle.queryPermission()==='granted'&&live)await scan(handle,saved)
      }catch{if(live)fail('Could not reopen the last game folder. Choose it again.')}
      finally{if(live)report('')}
    }
    void restore()
    return ()=>{live=false;task.current?.abort()}
  },[])

  async function reconnect(){
    const handle=last?.folder.handle
    if(!handle){folder.current?.click();return}
    report('Requesting folder access…')
    try{
      if(await handle.requestPermission()!=='granted'){
        fail('Folder access was declined. Choose a game folder to continue.')
        return
      }
      await scan(handle,last)
    }catch{fail('Folder access is unavailable. Choose the game folder again.')}
    finally{report('')}
  }
  async function pickFolder(){
    const picker=window as Window & {
      showDirectoryPicker?:(options:{id:string,mode:'read'})=>Promise<GameDirectory>
    }
    if(!picker.showDirectoryPicker){folder.current?.click();return}
    try{
      const handle=await picker.showDirectoryPicker({id:'world-snapshots',mode:'read'})
      await scan(handle)
    }catch(e){
      if(!(e instanceof DOMException&&e.name==='AbortError'))folder.current?.click()
    }
  }
  function selected(input:HTMLInputElement){
    const files=Array.from(input.files??[])
    input.value=''
    if(!files.length)return
    const resume=input===folder.current&&!dialog.current?.open&&files[0].webkitRelativePath.split('/')[0]===last?.folder.name
    void scan(files,resume?last:undefined)
  }
  const finder=<>
    <button disabled={busy} onClick={()=>dialog.current?.showModal()}><FolderSearch/>Find snapshots</button>
    <input hidden type="file" multiple ref={el=>{folder.current=el;if(el)el.webkitdirectory=true}} aria-label="World game folder" onChange={e=>selected(e.currentTarget)}/>
    <input hidden type="file" multiple ref={archives} accept=".tre" aria-label="Snapshot archives" onChange={e=>selected(e.currentTarget)}/>
    <dialog ref={dialog} className="world-snapshots" aria-label="World snapshots" onClose={()=>task.current?.abort()}>
      <div className="world-row"><h2>World snapshots</h2>
        <button onClick={()=>dialog.current?.close()}>Close</button>
      </div>
      <p>Scan local TREs for planet snapshots. Terrain and map files are optional.</p>
      <div className="world-row">
        <button className="accent" disabled={!!status} onClick={pickFolder}>Choose game folder</button>
        <button disabled={!!status} onClick={()=>archives.current?.click()}>Select TREs</button>
      </div>
      {last&&<div className="world-row remembered">
        <span>Remembered · {last.folder.name} · {last.planet}</span>
        <button disabled={!!status} onClick={forget}>Forget folder</button>
      </div>}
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
  return {finder,last,reconnect,pickFolder,remember}
}
