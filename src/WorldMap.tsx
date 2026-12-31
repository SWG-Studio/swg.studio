import {useEffect,useRef,useState} from 'react'
import type {snapshot} from './sceneExport'
import type {Triple} from './sceneProject'

export type Roots=ReturnType<typeof snapshot>['roots']
export type MapView={east:number,north:number,zoom:number}
export function WorldMap({roots,view,update,selected,select,move,atlas,grid,labels}:{
  roots:Roots,view:MapView,update:(v:MapView)=>void,selected?:number,select:(id?:number)=>void,
  move:(id:number,p:Triple)=>void,atlas?:HTMLCanvasElement,grid:boolean,labels:boolean
}){
  const ref=useRef<HTMLCanvasElement>(null)
  const [cursor,point]=useState([0,0])
  const {east,north,zoom}=view
  const drag=useRef<{x:number,y:number,base:MapView,id?:number}|null>(null)
  const scale=(c:HTMLCanvasElement)=>Math.min(c.clientWidth,c.clientHeight)*zoom/16384
  useEffect(()=>{
    const canvas=ref.current!,ctx=canvas.getContext('2d')!
    function draw(){
      const w=canvas.clientWidth,h=canvas.clientHeight,s=scale(canvas)
      if(!s)return
      const ratio=Math.min(devicePixelRatio,2)
      canvas.width=w*ratio;canvas.height=h*ratio
      ctx.scale(ratio,ratio)
      const x=(e:number)=>w/2+(e-east)*s,y=(n:number)=>h/2+(north-n)*s
      if(atlas){
        ctx.globalAlpha=.68
        ctx.drawImage(atlas,x(-8192),y(8192),16384*s,16384*s)
        ctx.globalAlpha=1
      }
      ctx.font='10px monospace'
      const step=2**Math.ceil(Math.log2(70/s))
      if(grid){
        ctx.lineWidth=1
        for(let i=-8192;i<=8192;i+=step){
          ctx.beginPath()
          ctx.strokeStyle=i===0?'#57969580':'#7393b02e'
          ctx.moveTo(x(i),0);ctx.lineTo(x(i),h)
          ctx.moveTo(0,y(i));ctx.lineTo(w,y(i))
          ctx.stroke()
          ctx.fillStyle='#7e9ab0'
          ctx.fillText(String(i),x(i)+4,15);ctx.fillText(String(i),6,y(i)-4)
        }
      }
      ctx.strokeStyle='#60819c'
      ctx.strokeRect(x(-8192),y(8192),16384*s,16384*s)
      for(const [id,{position:p,asset}] of roots){
        const a=x(p.x),b=y(p.z)
        if(a<0||a>w||b<0||b>h)continue
        ctx.fillStyle=asset.includes('/building/')?'#ffab68':'#4be1ce'
        const r=zoom>12?3:1.25
        ctx.fillRect(a-r,b-r,2*r,2*r)
        if(labels&&zoom>=32)ctx.fillText(asset.split('/').at(-1)!.slice(7,-4),a+6,b-3)
      }
      const active=selected===undefined?undefined:roots.get(selected)
      if(active){
        const {position:p}=active
        ctx.strokeStyle='#fff1bd';ctx.lineWidth=2
        ctx.beginPath();ctx.arc(x(p.x),y(p.z),9,0,Math.PI*2);ctx.stroke()
      }
      ctx.strokeStyle='#f5f8ff99'
      ctx.strokeRect(w/2-64*s,h/2-64*s,s*128,s*128)
      ctx.beginPath()
      ctx.moveTo(w/2-8,h/2);ctx.lineTo(w/2+8,h/2)
      ctx.moveTo(w/2,h/2-8);ctx.lineTo(w/2,h/2+8);ctx.stroke()
    }
    const observer=new ResizeObserver(draw)
    observer.observe(canvas);draw()
    return ()=>observer.disconnect()
  },[roots,view,selected,atlas,grid,labels])
  function location(e:React.PointerEvent<HTMLCanvasElement>){
    const rect=e.currentTarget.getBoundingClientRect(),s=scale(e.currentTarget)
    return [east+(e.clientX-rect.left-rect.width/2)/s,north-(e.clientY-rect.top-rect.height/2)/s]
  }
  return <section className="world-map">
    <canvas aria-label="Planet overview" ref={ref} onWheel={e=>update({...view,zoom:zoom*(e.deltaY>0?.8:1.25)})}
      onPointerDown={e=>{
        const [a,b]=location(e)
        let id:number|undefined,nearest=10/scale(e.currentTarget)
        for(const [key,{position:p}] of roots){
          const d=Math.hypot(a-p.x,b-p.z)
          if(d<nearest){id=key;nearest=d}
        }
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current={x:e.clientX,y:e.clientY,base:view,id}
      }}
      onPointerMove={e=>{
        const [a,b]=location(e)
        point([Math.round(a),Math.round(b)])
        const d=drag.current,s=scale(e.currentTarget)
        if(d&&d.id===undefined)update({...d.base,east:d.base.east-(e.clientX-d.x)/s,north:d.base.north+(e.clientY-d.y)/s})
      }}
      onPointerCancel={()=>drag.current=null}
      onPointerUp={e=>{
        const d=drag.current
        drag.current=null
        if(!d)return
        const [a,b]=location(e)
        const distance=Math.hypot(e.clientX-d.x,e.clientY-d.y)
        if(d.id!==undefined&&distance>5&&d.id===selected){
          const p=roots.get(d.id)!.position,s=scale(e.currentTarget)
          move(d.id,[p.x+(e.clientX-d.x)/s,p.y,p.z-(e.clientY-d.y)/s])
        }else if(distance<=5){
          select(d.id)
          if(d.id===undefined)update({...view,east:a,north:b})
        }
      }}/>
    <div className="world-scale">E {cursor[0]} &nbsp; N {cursor[1]} &nbsp; / &nbsp; {zoom.toFixed(1)}×</div>
    <div className="world-zoom">
      <button aria-label="Zoom in" onClick={()=>update({...view,zoom:zoom*2})}>+</button>
      <button aria-label="Zoom out" onClick={()=>update({...view,zoom:zoom/2})}>−</button>
      <button onClick={()=>update({zoom:.9,east:0,north:0})}>Fit</button>
    </div>
  </section>
}
