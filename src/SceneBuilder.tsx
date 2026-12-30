import {useEffect,useRef,useState} from 'react'
import * as T from 'three/webgpu'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {renderer} from './links'

import {connect,type SceneArchive,type Region} from './sceneArchive'

const planets=['Tatooine','Naboo','Corellia','Dantooine','Dathomir','Endor','Lok','Rori','Talus','Yavin4']
const modes=['Standard','Standard + PBR','HD + PBR']
type Placement={point:T.Vector3,model:T.Group}
function prop(id:number){
  const group=new T.Group()
  function add(geometry:T.BufferGeometry,y:number,color:string){
    const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({color,roughness:.65,metalness:.15}))
    mesh.position.y=y
    group.add(mesh)
  }
  if(id===0){
    add(new T.CylinderGeometry(1.5,1.7,1.2,32),.45,'#e2ad70')
    add(new T.SphereGeometry(1.4,32,16,0,Math.PI*2,0,Math.PI/2),1,'#ffdfaa')
    add(new T.BoxGeometry(.65,1,.4),.4,'#422d2a')
    group.children[2].position.z=1.56
  }else if(id===1){
    add(new T.CylinderGeometry(.2,.6,4),1.8,'#97aab5')
    add(new T.CylinderGeometry(.65,.55,.55),3.6,'#dd7340')
    add(new T.CylinderGeometry(.05,.08,2),4.7,'#ecdbc4')
  }else{
    add(new T.BoxGeometry(1.4,1.2,1.4),.52,'#bf6e3e')
    add(new T.BoxGeometry(1.46,.22,1.46),.8,'#495263')
  }
  return group
}

export default function SceneBuilder(){
  const [planet,choose]=useState('Tatooine'),[point,locate]=useState([3470,-4884])
  const [archives,mount]=useState<SceneArchive>()
  const [region,display]=useState<Region>()
  const [busy,report]=useState(''),[atlas,setAtlas]=useState<HTMLCanvasElement>()
  const job=useRef<AbortController|null>(null)
  const [mode,quality]=useState(0),[objects,place]=useState<Placement[]>([])
  const [models,load]=useState<T.Group[]>([]),[item,select]=useState(0)
  const [picked,pick]=useState<T.Group>()
  const props=useRef<T.Group[]>([])
  const [error,fail]=useState('')
  const canvas=useRef<HTMLCanvasElement>(null),map=useRef<HTMLCanvasElement>(null)
  const view=useRef<{scene:T.Scene,camera:T.PerspectiveCamera,render:T.WebGPURenderer}|null>(null)
  const [ready,setReady]=useState(false)
  const [x,z]=point
  useEffect(()=>()=>{job.current?.abort();archives?.reader.close()},[archives])
  useEffect(()=>{
    pick(undefined)
    select(value=>value===-1?0:value)
    return ()=>region?.dispose()
  },[region])
  async function open(files:File[]){
    if(!files.length)return
    report('Indexing local archives…')
    fail('')
    try{
      const next=await connect(files)
      display(undefined)
      place([])
      mount(next)
    }catch(e){fail(String(e))}
    finally{report('')}
  }
  useEffect(()=>{
    if(!archives)return
    let current=true
    setAtlas(undefined)
    fail('')
    archives.map(planet.toLowerCase()).then(({width,height,rgba})=>{
      if(!current)return
      const tile=document.createElement('canvas')
      tile.width=width;tile.height=height
      tile.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba),width,height),0,0)
      setAtlas(tile)
    }).catch(e=>{if(current)fail(String(e))})
    return ()=>{current=false}
  },[archives,planet])
  useEffect(()=>{
    const ctx=map.current!.getContext('2d')!
    ctx.clearRect(0,0,1024,1024)
    if(!atlas)return
    ctx.drawImage(atlas,0,0,1024,1024)
    const a=512+x/16,b=512-z/16
    ctx.beginPath()
    ctx.arc(a,b,22,0,Math.PI*2)
    ctx.strokeStyle='#091428'
    ctx.lineWidth=14;ctx.stroke()
    ctx.strokeStyle='#4affe2'
    ctx.lineWidth=7;ctx.stroke()
  },[atlas,x,z])
  async function loadRegion(){
    if(!archives)return
    const request=job.current=new AbortController()
    report('Loading '+planet+'…')
    fail('')
    try{
      const next=await archives.load(planet.toLowerCase(),x,z,request.signal,report)
      if(request.signal.aborted){next.dispose();return}
      display(next)
      place([])
    }catch(e){fail(String(e))}
    finally{report('')}
  }
  useEffect(()=>{
    const el=canvas.current!, scene=new T.Scene(),camera=new T.PerspectiveCamera(38,1,.1,800)
    camera.position.set(24,36,45)
    const render=new T.WebGPURenderer({canvas:el,antialias:true,forceWebGL:true})
    const controls=new OrbitControls(camera,el)
    controls.maxPolarAngle=Math.PI*.49
    controls.enablePan=true
    controls.minDistance=5
    controls.maxDistance=260
    const sun=new T.DirectionalLight(0xffe5bd,2.6)
    sun.position.set(7,9,2)
    scene.add(new T.HemisphereLight(0xfff5eb,0xa49abd,1.5),sun)
    scene.background=new T.Color('#0b1728')
    let closed=false
    const draw=()=>render.render(scene,camera)
    function resize(){
      camera.aspect=el.clientWidth/el.clientHeight
      camera.updateProjectionMatrix()
      render.setSize(el.clientWidth,el.clientHeight,false)
      draw()
    }
    const observer=new ResizeObserver(resize)
    render.init().then(()=>{
      if(closed)return
      view.current={camera,scene,render}
      controls.addEventListener('change',draw)
      observer.observe(el)
      setReady(true)
    }).catch(()=>fail('Unable to start 3D rendering. Check WebGL support.'))
    return ()=>{closed=true;observer.disconnect();controls.dispose();render.dispose()}
  },[])
  useEffect(()=>{
    if(!ready)return
    const {camera,scene,render}=view.current!
    render.setPixelRatio(mode===2?2:1)
    if(!region){render.render(scene,camera);return}
    const {group}=region
    scene.add(group)
    const originals=new Map<T.Mesh,T.Material>()
    function shade(m:T.Object3D){
      if(!mode&&m instanceof T.Mesh&&!Array.isArray(m.material)){
        originals.set(m,m.material)
        m.material=new T.MeshLambertMaterial({color:m.material.color,map:m.material.map,
          alphaTest:m.material.alphaTest,side:m.material.side})
      }
    }
    group.traverse(shade)
    const instances=objects.map(o=>{
      const copy=o.model.clone()
      copy.position.add(o.point)
      copy.traverse(shade)
      scene.add(copy)
      return copy
    })
    render.render(scene,camera)
    const el=canvas.current!
    let down=[0,0]
    el.onpointerdown=e=>{down=[e.clientX,e.clientY]}
    el.onpointerup=e=>{
      if(e.button!==0||Math.hypot(e.clientX-down[0],e.clientY-down[1])>4)return
      const rect=el.getBoundingClientRect(),ray=new T.Raycaster()
      ray.setFromCamera(new T.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2),camera)
      const hit=ray.intersectObject(group,true)[0]
      if(hit){
        if(e.shiftKey){
          const source=hit.object.parent
          if(source instanceof T.Group&&source!==group){
            pick(source)
            select(-1)
          }
          return
        }
        let model=item===-1?picked!:item<3?(props.current[item]??=prop(item)):models[item-3]
        if(item===-1){
          if(!picked)return
          model=picked.clone()
          model.matrix.setPosition(0,0,0)
          model.children.forEach((child,i)=>{
            if(child instanceof T.Mesh)child.material=originals.get(picked.children[i] as T.Mesh)??child.material
          })
        }
        place(old=>[...old,{point:hit.point,model}])
      }
    }
    return ()=>{
      el.onpointerdown=el.onpointerup=null
      scene.remove(group,...instances)
      for(const [mesh,original] of originals){
        if(!Array.isArray(mesh.material))mesh.material.dispose()
        mesh.material=original
      }
    }
  },[ready,region,mode,objects,item,models,picked])
  async function addFiles(files:File[]){
    fail('')
    try{
      const loader=new GLTFLoader(new T.LoadingManager().setURLModifier(url=>{
        if(!url.startsWith('blob:')&&!url.startsWith('data:'))throw Error()
        return url
      }))
      const batch:T.Group[]=[]
      for(const file of files){
        const {scene}=await loader.parseAsync(await file.arrayBuffer(),'')
        const bounds=new T.Box3().setFromObject(scene)
        if(bounds.isEmpty())throw Error()
        const scale=3/bounds.getSize(new T.Vector3()).length()
        const center=bounds.getCenter(new T.Vector3())
        scene.position.sub(center.setY(bounds.min.y))
        const root=new T.Group()
        root.add(scene)
        root.scale.setScalar(scale)
        root.name=file.name
        batch.push(root)
      }
      load(old=>[...old,...batch])
      select(3+models.length)
    }catch{fail('Choose self-contained GLB models with embedded textures.')}
  }
  return <main className="builder">
    <h2>Editable sandbox</h2>
    <p>Choose your game archives, pick a planet, then click its map and load the region. Click terrain or a building to place an object. Shift-click a snapshot mesh to copy it, then click to place a copy. Drag to orbit, right-drag to pan and scroll to zoom.</p>
    <div className="workbench">
      <aside>
        <label>Local TREs and optional profile<input type="file" multiple disabled={!!busy} accept=".tre,.toc,.cfg,.json" onChange={e=>void open(Array.from(e.target.files||[]))}/></label>
        <small>{archives?.policy||'Files stay on this device. Select a complete pre-CU set or include a matching mount profile.'}</small>
        <label>Planet<select disabled={!!busy} value={planet} onChange={e=>{
          choose(e.target.value);locate(e.target.value==='Naboo'?[-4861,4151]:e.target.value==='Tatooine'?[3470,-4884]:[0,0])
          display(undefined);place([])
        }}>{planets.map(name=><option key={name} value={name}>{name==='Yavin4'?'Yavin IV':name}</option>)}</select></label>
        <canvas hidden={!atlas} width="1024" height="1024" aria-label="Choose map location" tabIndex={0} ref={map}
          onKeyDown={e=>{
            if(busy||!e.key.startsWith('Arrow'))return
            e.preventDefault()
            locate([x+Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft'),z+Number(e.key==='ArrowUp')-Number(e.key==='ArrowDown')].map(n=>Math.max(-8192,Math.min(8192,n))))
          }}
          onClick={e=>{
            if(busy)return
            const r=e.currentTarget.getBoundingClientRect()
            locate([Math.round((e.clientX-r.left)/r.width*16384-8192),Math.round(8192-(e.clientY-r.top)/r.height*16384)])
          }}/>
        <small>Target {x}, {z} · {objects.length} {objects.length===1?'object':'objects'}</small>
        <button disabled={!atlas||!!busy} onClick={()=>void loadRegion()}>Load region</button>
        <label>Object<select value={item} onChange={e=>select(+e.target.value)}>{picked&&<option value={-1}>Selected snapshot mesh</option>}{['Dome','Antenna','Crate',...models.map(m=>m.name)].map((name,i)=><option key={i} value={i}>{name}</option>)}</select></label>
        <label>Add local GLB files<input type="file" multiple accept=".glb" onChange={e=>void addFiles(Array.from(e.target.files||[]))}/></label>
        <button disabled={!objects.length} onClick={()=>place(objects.slice(0,-1))}>Undo placement</button>
      </aside>
      <div className="preview">
        {busy&&<p role="status">{busy}</p>}
        {region&&<small title={region.detail}>{planet} · {region.east}, {region.north} · {region.count} snapshot objects · {region.source}</small>}
        {!region&&!busy&&<small>Choose local archives to start the CUEmu scene loader.</small>}
        <canvas ref={canvas} aria-label="3D scene"/>
        <div><select aria-label="Render mode" value={mode} onChange={e=>quality(+e.target.value)}>{modes.map((name,i)=><option key={i} value={i}>{name}</option>)}</select>
        <button disabled={!ready||!region||!!busy} onClick={()=>{
          const {scene,render,camera}=view.current!
          render.render(scene,camera)
          const a=document.createElement('a')
          a.href=canvas.current!.toDataURL()
          a.download=planet+'-'+region?.east+'-'+region?.north+'.png'
          a.click()
        }}>Export PNG</button></div>
        {error&&<p role="alert">{error}</p>}
      </div>
    </div>
    <p>HD exports at double resolution. For HD textures, prepare your assets with <a href={renderer}>HD re-render</a>. Loading another region or leaving the sandbox clears placements.</p>
  </main>
}
