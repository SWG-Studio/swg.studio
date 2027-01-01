import {useEffect,useMemo,useRef,useState} from 'react'
import {ArrowUp,ArrowDown,Waves,Brush,Mountain,Minus} from 'lucide-react'
import type {Brush as Settings,Heights,Point,Terrain} from './terrainEdit'
import type {MapView} from './WorldMap'

const tools=[['raise','Raise',ArrowUp],['lower','Lower',ArrowDown],['flatten','Flatten',Minus],['smooth','Smooth',Mountain],['paint','Paint',Brush]] as const
const cells=128
export function TerrainPanel({bytes,terrain,sample,view,update,change,exit,download}:{
  bytes:Uint8Array,terrain:Terrain,sample?:Heights,view:MapView,update:(v:MapView)=>void,
  change:(fn:()=>Uint8Array)=>void,exit:()=>void,download:(format:string)=>void
}){
  const [mode,tool]=useState<Settings['mode']>('raise')
  const [radius,size]=useState(18),[distance,strength]=useState(4),[target,level]=useState(0)
  const [feather,blend]=useState(.5),[family,paint]=useState(terrain.families[0]?.id??0)
  const [span,zoom]=useState(Math.min(256,terrain.half*2)),[table,choose]=useState(0),[shader,name]=useState('')
  const [cursor,point]=useState<Point>(),[drag,trace]=useState<Point[]>([])
  const canvas=useRef<HTMLCanvasElement>(null)
  const water=terrain.tables[table]??terrain.tables[0]
  const limit=terrain.half-span/2
  const bound=(n:number)=>Math.max(-limit,Math.min(n,limit))
  const e=bound(view.east),n=bound(view.north)
  const brush={mode,radius,amount:mode==='flatten'?target:distance,feather,family}
  const sampled=useMemo(()=>{
    if(!sample)return {error:'Loading native terrain sampler…'}
    try{
      const h=sample(bytes,-e,n,span/2,cells)
      const low=Math.min(...h),high=Math.max(...h)
      const tile=document.createElement('canvas')
      tile.width=tile.height=cells+1
      const ctx=tile.getContext('2d')!,image=ctx.createImageData(cells+1,cells+1)
      for(let j=0;j<=cells;j++)for(let i=0;i<=cells;i++){
        const k=j*(cells+1)+i,out=(cells*cells+2*cells-k)*4
        const a=(h[k]-low)/Math.max(1,high-low)
        const light=Math.max(-45,Math.min(50,((i?h[k-1]:h[k])-(j?h[k-cells-1]:h[k]))*420/span))
        image.data.set([55+a*138+light,95+a*90+light,88+a*54+light,255],out)
      }
      ctx.putImageData(image,0,0)
      return {tile,h,low,high}
    }catch(err){return {error:String(err)}}
  },[bytes,sample,e,n,span])
  const x=(east:number)=>.5+(east-e)/span,y=(north:number)=>.5-(north-n)/span
  const index=([east,north]:Point)=>Math.round((1-x(east))*cells)+Math.round((1-y(north))*cells)*(cells+1)
  useEffect(()=>{
    const c=canvas.current!,ctx=c.getContext('2d')!,w=c.width
    ctx.clearRect(0,0,w,w)
    if(!sampled.tile)return
    ctx.drawImage(sampled.tile,0,0,w,w)
    for(const stamp of terrain.paints){
      const f=terrain.families.find(v=>v.id===stamp.family)
      if(!f)continue
      ctx.fillStyle='rgba('+f.color.join(',')+',.7)'
      ctx.beginPath();ctx.arc(w*x(stamp.east),w*y(stamp.north),w*stamp.radius/span,0,Math.PI*2);ctx.fill()
    }
    const mask=document.createElement('canvas')
    mask.width=mask.height=cells+1
    const m=mask.getContext('2d')!
    for(const t of terrain.tables){
      if(!t.enabled||t.level<sampled.low)continue
      const path=new Path2D()
      for(const [a,b] of t.polygon)path.lineTo(x(a)*cells,y(b)*cells)
      path.closePath()
      m.fillStyle='#168cea99'
      for(let i=0;i<=cells;i++)for(let j=0;j<=cells;j++){
        if(sampled.h[(cells-j)*(cells+1)+cells-i]<=t.level&&(!t.polygon.length||m.isPointInPath(path,i,j)))m.fillRect(i,j,1,1)
      }
    }
    ctx.drawImage(mask,0,0,w,w)
    ctx.strokeStyle='#ffffff24'
    for(let i=1;i<8;i++){ctx.beginPath();ctx.moveTo(w*i/8,0);ctx.lineTo(w*i/8,w);ctx.moveTo(0,w*i/8);ctx.lineTo(w,w*i/8);ctx.stroke()}
  },[sampled,terrain])
  function at(event:React.PointerEvent<HTMLCanvasElement>):Point{
    const r=event.currentTarget.getBoundingClientRect()
    const f=(a:number)=>Math.max(-.5,Math.min(.5,a-.5))*span
    return [e+f((event.clientX-r.left)/r.width),n-f((event.clientY-r.top)/r.height)]
  }
  function apply(points:Point[]){change(()=>terrain.stroke(brush,points,sample))}
  const elevation=cursor&&sampled.h?.[index(cursor)]
  return <div className="world-layout terrain-layout">
    <aside>
      <h2>Terrain brushes</h2>
      <div className="terrain-tools">{tools.map(([id,label,Icon])=><button key={id} aria-pressed={mode===id} onClick={()=>tool(id)}><Icon/>{label}</button>)}</div>
      <label>Radius · {radius} m<input aria-label="Brush radius" type="range" min="2" max="128" value={radius} onChange={ev=>size(+ev.target.value)}/></label>
      {mode!=='smooth'&&<label>Feather · {Math.round(feather*100)}%<input type="range" min="0" max="1" step=".05" value={feather} onChange={ev=>blend(+ev.target.value)}/></label>}
      {mode==='flatten'?<label>Target elevation (m)<input type="number" value={target} onChange={ev=>level(+ev.target.value)}/></label>:
        mode==='lower'||mode==='raise'?<label>Height change (m)<input type="number" value={distance} step=".5" min=".01" onChange={ev=>strength(+ev.target.value)}/></label>:null}
      <button onClick={()=>apply([[e,n]])}>Apply at center</button>
      <p>Click or drag on the relief map. Shift-click to sample a flatten height. Each stroke is one undo step.</p>
      <h2>Surface families</h2>
      <section className="tree">{terrain.families.map(f=><button key={f.id} aria-pressed={mode==='paint'&&family===f.id} onClick={()=>{paint(f.id);tool('paint')}}>
        <i style={{background:'rgb('+f.color.join(',')+')'}}/>{f.name}</button>)}</section>
    </aside>
    <section className="world-center">
      <div className="world-bar"><button onClick={exit}>← Planet map</button><span className="spacer"/>
        <select aria-label="Terrain span" value={span} onChange={ev=>zoom(+ev.target.value)}>{[64,128,256,512,1024].filter(v=>v<=terrain.half*2).map(v=><option key={v} value={v}>{v} m</option>)}</select>
      </div>
      <section className="terrain-stage"><div>
        <canvas ref={canvas} width={768} height={768} aria-label="Terrain brush surface"
          onPointerDown={ev=>{
            if(ev.button!==0||!sampled.h)return
            const p=at(ev)
            if(ev.shiftKey){level(+sampled.h[index(p)].toFixed(2));tool('flatten');return}
            ev.currentTarget.setPointerCapture(ev.pointerId)
            trace([p])
          }}
          onPointerMove={ev=>{
            const p=at(ev);point(p)
            if(!drag.length)return
            const [a,b]=drag.at(-1)!,dx=p[0]-a,dy=p[1]-b,d=Math.hypot(dx,dy)
            const count=Math.min(Math.floor(d/(radius*.65)),(mode==='smooth'?8:64)-drag.length)
            if(count>0)trace([...drag,...Array.from({length:count},(_,i):Point=>[a+dx*(i+1)/count,b+dy*(i+1)/count])])
          }}
          onPointerUp={()=>{if(drag.length)apply(drag);trace([])}} onPointerCancel={()=>trace([])} onPointerLeave={()=>point(undefined)}/>
        {sampled.error&&<p>{sampled.error}</p>}
        {[...drag,...(cursor?[cursor]:[])].map(([a,b],i)=><i key={i} style={{left:x(a)*100+'%',top:y(b)*100+'%',width:radius*200/span+'%'}}/>)}
      </div></section>
      <div className="world-bar"><small>E {(cursor?.[0]??e).toFixed(1)} · N {(cursor?.[1]??n).toFixed(1)} · Elevation {elevation?.toFixed(2)??'–'} m</small>
        <span className="spacer"/><small>{sampled.low?.toFixed(1)} to {sampled.high?.toFixed(1)} m</small></div>
    </section>
    <aside>
      <h2>Focus</h2>
      <div className="world-row">{(['east','north'] as const).map(k=><label key={k}>{k==='east'?'East':'North'}
        <input type="number" key={view[k]} defaultValue={Math.round(k==='east'?e:n)} onKeyDown={ev=>{if(ev.key==='Enter')ev.currentTarget.blur()}}
          onBlur={ev=>update({...view,[k]:bound(+ev.target.value)})}/></label>)}</div>
      <h2><Waves size={16}/> Water tables</h2>
      <select aria-label="Water table" value={table} onChange={ev=>choose(+ev.target.value)}>{terrain.tables.map((t,i)=><option key={i} value={i}>{t.label}</option>)}</select>
      <form key={table+'-'+water.level+'-'+water.enabled} onSubmit={ev=>{
        ev.preventDefault()
        const f=new FormData(ev.currentTarget)
        change(()=>terrain.water(table,Number(f.get('level')),f.has('enabled'),shader))
      }}>
        {!table&&<label><input type="checkbox" name="enabled" defaultChecked={water.enabled}/> Global water enabled</label>}
        <label>Water level (m)<input name="level" type="number" required step="any" defaultValue={water.level}/></label>
        {!table&&!water.shader?<label>Water shader<input placeholder={terrain.tables[1]?.shader||'Shader name'} value={shader} onChange={ev=>name(ev.target.value)}/></label>:<code>{water.shader}</code>}
        {!!table&&<button type="button" onClick={()=>{
          const p=water.polygon
          update({...view,east:p.reduce((s,v)=>s+v[0],0)/p.length,north:p.reduce((s,v)=>s+v[1],0)/p.length})
        }}>Locate water</button>}
        <button>Apply water level</button>
      </form>
      <h2>Terrain output</h2>
      <button className="accent" onClick={()=>download('trn')}>Save .trn</button>
      <button onClick={()=>download('terrain-tre')}>Terrain TRE patch</button>
      <small>{terrain.edits} edited layers. Relief uses native heights. Paint uses family colors and water shows estimated coverage.</small>
    </aside>
  </div>
}
