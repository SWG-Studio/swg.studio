import { useEffect, useState } from 'react'
import { Vector3 } from 'three'
import {
  Axis3d, Box, ChevronDown, Circle, Contrast, Focus, Grid2x2, Hand, Maximize, Minimize,
  MousePointer2, Move, Orbit, PanelLeft, PanelRight, Rotate3D, Scaling, Scan, Sun, Triangle,
} from 'lucide-react'
import { Menu, Option, Icon } from './controls'
import { home } from './stage'
import type { Vec } from './project'
import type { Session } from './session'

const views: [string, Vec][] = [['Front',[0,0,1]],['Back',[0,0,-1]],['Right',[1,0,0]],['Left',[-1,0,0]],['Top',[0,1,0]],['Bottom',[0,-1,0]]]
const tools = [
  ['select',MousePointer2,'Select · Q'],['translate',Move,'Move · W'],['rotate',Rotate3D,'Rotate · E'],
  ['scale',Scaling,'Scale · R'], ['pan',Hand,'Pan · H'],
] as const
const modes = [['wire',Box,'Wireframe'],['clay',Circle,'Clay'],['final',Contrast,'Final']] as const

function Compass({s}:{s:Session}) {
  const [,redraw] = useState(0)
  const orbit = s.stage.orbit
  useEffect(()=>{
    const update = () => redraw(v=>v+1)
    orbit.addEventListener('change',update)
    return ()=>orbit.removeEventListener('change',update)
  },[orbit])
  const axes = [[1,0,0],[0,1,0],[0,0,1],[-1,0,0],[0,-1,0],[0,0,-1]] as Vec[]
  const inv = s.stage.camera.quaternion.clone().invert()
  const points = axes.map((axis,i)=>({point:new Vector3(...axis).applyQuaternion(inv),i}))
  return <svg className="compass" viewBox="-46 -46 92 92">
    {points.sort((a,b)=>a.point.z-b.point.z).map(({point:{x,y},i})=>{
      const color = ['#ff6c7e','#74dda0','#68a5ff'][i%3]
      const label = ['Right','Top','Front','Left','Bottom','Back'][i]
      return <g key={i} onClick={()=>s.stage.align(axes[i])}>
        <title>{label} view</title>
        <path d={'M0 0L'+(x*31)+' '+(-y*31)} stroke={color} opacity={i<3?1:.45} strokeWidth="1.7"/>
        <circle cx={x*31} cy={-y*31} r={i<3?9:5} fill={color} opacity={i<3?1:.65}/>
        {i<3 && <text x={x*31} y={-y*31+.5} textAnchor="middle" dominantBaseline="central">{'XYZ'[i]}</text>}
      </g>
    })}
  </svg>
}

export function Viewport({s,fullscreen,toggleScreen,showPanel}:{s:Session;fullscreen:boolean;toggleScreen:()=>void;showPanel:(p:'left'|'right')=>void}) {
  const stage = s.stage
  const [grid,setGrid] = useState(stage.showGrid)
  const [local,setLocal] = useState(false)
  if (stage.portrait) return <div className="viewport-top">
    <div className="glass"><button className="preview-exit" onClick={stage.portrait.onExit}>
      {stage.portrait.live && <span className="online"/>}{stage.portrait.live?'Camera live':'Head turn'} · Exit
    </button></div>
    <div className="mobile glass"><Icon title="Show inspector" icon={PanelRight} action={()=>showPanel('right')}/></div>
  </div>
  return <>
    <div className="viewport-top">
      <div className="glass">
        <span className="mobile"><Icon title="Show scene" icon={PanelLeft} action={()=>showPanel('left')}/></span>
        <Menu title="View orientation" label={<><Box size={15}/><span>Perspective</span><ChevronDown size={13}/></>}>
          <Option icon={Orbit} action={()=>stage.setView(home)}>Studio view</Option>
          <hr/>{views.map(([name,dir])=><Option key={name} action={()=>stage.align(dir)}>{name}</Option>)}
          <hr/><Option icon={Focus} action={()=>stage.focus()}>Frame selection</Option>
        </Menu>
      </div>
      <div className="glass view-actions">
        {modes.map(([key,icon,title])=><Icon key={key} icon={icon} title={title} active={s.pass===key} action={()=>s.mode(key)}/>)}
        <i/>
        <Icon icon={Grid2x2} title="Toggle grid" active={grid} action={()=>{stage.showGrid=!grid;setGrid(!grid);stage.request()}}/>
        <Icon icon={fullscreen?Minimize:Maximize} title="Toggle isolated viewport · Tab" action={toggleScreen}/>
        <span className="mobile"><Icon title="Show inspector" icon={PanelRight} action={()=>showPanel('right')}/></span>
      </div>
    </div>
    <Compass s={s}/>
    <div className="glass tools">
      {tools.map(([key,icon,title])=><Icon key={key} title={title} size={18} icon={icon} active={s.tool===key} action={()=>s.use(key)}/>)}
      <i/>
      <Icon title="Frame selection · F" icon={Scan} action={()=>stage.focus()} size={18}/>
      <Icon title={local?'Switch to world space':'Switch to local space'} icon={Axis3d} active={local} action={()=>{
        stage.gizmo.setSpace(local?'world':'local');setLocal(!local)
      }} size={18}/>
    </div>
    <div className="viewport-foot">
      <span>{s.item && (s.item.light ? <Sun size={13}/> : s.entry?.parent ? <Triangle size={13}/> : <Box size={13}/>)}{s.item?.name || 'Scene'}</span>
      <span>{s.pass==='final'?'Material preview':s.pass==='clay'?'Clay preview':'Wireframe'}</span>
    </div>
  </>
}
