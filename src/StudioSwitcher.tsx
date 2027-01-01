import {useEffect,useId,useRef,useState} from 'react'
import {ArrowUpRight,Box,Check,ChevronDown,Globe2,Layers} from 'lucide-react'
import {apps,workspaceUrl,toolsUrl,type AppId} from './links'
import studio from '../branding/workspace-avatar.png'
import tools from '../branding/swg-tools-icon-64.png'
import './studioSwitcher.css'

const icons={world:Globe2,'3d':Box,scene:Layers}

export function StudioSwitcher({current}:{current:AppId}){
  const [open,setOpen]=useState(false)
  const id=useId()
  const root=useRef<HTMLDivElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const title=apps.find(app=>app.id===current)!.title
  useEffect(()=>{
    if(!open)return
    function outside(event:PointerEvent){
      if(!root.current?.contains(event.target as Node))setOpen(false)
    }
    document.addEventListener('pointerdown',outside)
    return ()=>document.removeEventListener('pointerdown',outside)
  },[open])

  return <div className="studio-switch" ref={root}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false)}}
    onKeyDown={e=>{
      if(!open)return
      e.stopPropagation()
      if(e.key==='Escape'){
        e.preventDefault()
        setOpen(false)
        trigger.current?.focus()
      }
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault()
        const links=Array.from(e.currentTarget.querySelectorAll('a'))
        const index=links.findIndex(link=>link===document.activeElement)
        links[e.key==='ArrowDown'?(index+1)%links.length:index<=0?links.length-1:index-1].focus()
      }
    }}>
    <button type="button" className="studio-trigger" ref={trigger} aria-label={'Switch apps · SWG Studio · '+title}
      title="Switch apps" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>
      <img src={studio} alt=""/>
      <span>SWG <b>Studio</b><small>{title}</small></span>
      <ChevronDown size={15}/>
    </button>
    {open&&<div className="studio-panel" id={id} role="group" aria-label="Switch apps">
      <div className="studio-heading">SWG Studio</div>
      {apps.map(app=>{
        const Icon=icons[app.id]
        const label=<><Icon size={18}/>{app.title}</>
        return app.id===current
          ? <span key={app.id} aria-current="page">{label}<Check size={16}/></span>
          : <a key={app.id} href={workspaceUrl(app.id)} target="_blank" rel="noopener noreferrer"
              onClick={()=>setOpen(false)}>{label}<ArrowUpRight size={15}/></a>
      })}
      <a className="studio-home" href={toolsUrl} target="_blank" rel="noopener noreferrer" onClick={()=>setOpen(false)}>
        <img src={tools} alt=""/>SWG Tools<ArrowUpRight size={15}/>
      </a>
    </div>}
  </div>
}
