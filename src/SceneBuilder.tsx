import {useEffect,useRef,useState} from 'react'
import * as T from 'three/webgpu'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {renderer} from './links'

const planets = [
  ['Tatooine','#b4613d','#ffdf95'],['Naboo','#315d54','#baca76'],
  ['Corellia','#536738','#d6ae6c'],['Dantooine','#5e5063','#ddaa96'],
  ['Dathomir','#633333','#d97a46'],['Endor','#164541','#7fac52'],
  ['Lok','#754b3a','#d79b55'],['Rori','#465143','#b5a47c'],
  ['Talus','#46543c','#c2bd85'],['Yavin IV','#13483f','#98ba71']
]
const modes=['Standard','Standard + PBR','HD + PBR']
function height(x:number,z:number,p:number){
  const a=x*.018+p*53, b=z*.022+p*11
  return .5+.22*Math.sin(a+Math.sin(b*2))+.17*Math.cos(b+a*.6)+.08*Math.sin(a*4+b*3)+.03*Math.cos(b*9-a*5)
}
type Placement={x:number,z:number,model:T.Group}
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
  const [planet,choose]=useState(0), [point,locate]=useState([126,122])
  const [mode,quality]=useState(0),[objects,place]=useState<Placement[]>([])
  const [models,load]=useState<T.Group[]>([]),[item,select]=useState(0)
  const props=useRef<T.Group[]>([])
  const [error,fail]=useState('')
  const canvas=useRef<HTMLCanvasElement>(null),map=useRef<HTMLCanvasElement>(null)
  const view=useRef<{scene:T.Scene,camera:T.PerspectiveCamera,render:T.WebGPURenderer}|null>(null)
  const [ready,setReady]=useState(false)
  const [x,z]=point
  useEffect(()=>{
    const ctx=map.current!.getContext('2d')!
    const low=new T.Color(planets[planet][1]), high=new T.Color(planets[planet][2])
    for(let j=0;j<256;j++)for(let i=0;i<256;i++){
      const h=height(i,j,planet)
      ctx.fillStyle=low.clone().lerp(high,h).getStyle()
      ctx.fillRect(i,j,1,1)
    }
    ctx.strokeStyle='#091428'
    ctx.lineWidth=3
    ctx.strokeRect(x-10,z-10,20,20)
    ctx.strokeStyle='#4affe2'
    ctx.lineWidth=1.5
    ctx.strokeRect(x-10,z-10,20,20)
  },[planet,x,z])
  useEffect(()=>{
    const el=canvas.current!, scene=new T.Scene(),camera=new T.PerspectiveCamera(38,1,.1,200)
    camera.position.set(21,20,26)
    const render=new T.WebGPURenderer({canvas:el,antialias:true,forceWebGL:true})
    const controls=new OrbitControls(camera,el)
    controls.maxPolarAngle=Math.PI*.49
    controls.enablePan=false
    controls.minDistance=5
    controls.maxDistance=70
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
    const detail=mode===2?160:60
    render.setPixelRatio(mode===2?2:1)
    const terrain=new T.PlaneGeometry(20,20,detail,detail).rotateX(-Math.PI/2)
    const pos=terrain.attributes.position, colors=[]
    const low=new T.Color(planets[planet][1]),high=new T.Color(planets[planet][2])
    const elevation=(a:number,b:number)=>height(x+a,z+b,planet)
    for(let i=0;i<pos.count;i++){
      const h=elevation(pos.getX(i),pos.getZ(i))
      pos.setY(i,h*6-2)
      colors.push(...low.clone().lerp(high,h).toArray())
    }
    terrain.setAttribute('color',new T.Float32BufferAttribute(colors,3))
    terrain.computeVertexNormals()
    const Material=mode?T.MeshStandardMaterial:T.MeshLambertMaterial
    const ground=new T.Mesh(terrain,new Material({vertexColors:true}))
    const base=new T.Mesh(new T.BoxGeometry(20,2,20),new Material({color:low}))
    base.position.y=-3
    const walls:number[]=[]
    for(const [a,b] of [[1,0],[0,1],[-1,0],[0,-1]]){
      for(let i=0;i<detail;i++){
        const edge=(j:number)=>{
          const d=20*j/detail-10, u=10*a-d*b,v=10*b+d*a
          return [[u,-2,v],[u,elevation(u,v)*6-2,v]]
        }
        const [l,t]=edge(i),[r,s]=edge(i+1)
        walls.push(...l,...t,...r,...t,...s,...r)
      }
    }
    const sides=new T.BufferGeometry()
    sides.setAttribute('position',new T.Float32BufferAttribute(walls,3))
    sides.computeVertexNormals()
    const border=new T.Mesh(sides,new Material({color:low,side:T.DoubleSide}))
    scene.add(ground,base,border)
    const instances=objects.map(o=>{
      const copy=o.model.clone()
      copy.position.add(new T.Vector3(o.x,elevation(o.x,o.z)*6-2,o.z))
      copy.traverse(m=>{
        if(!mode && m instanceof T.Mesh){
          const convert=(mat:T.MeshStandardMaterial)=>new T.MeshLambertMaterial({color:mat.color,map:mat.map})
          m.material=Array.isArray(m.material)?m.material.map(convert):convert(m.material)
        }
      })
      scene.add(copy)
      return copy
    })
    render.render(scene,camera)
    const el=canvas.current!
    let down=[0,0]
    el.onpointerdown=e=>{down=[e.clientX,e.clientY]}
    el.onpointerup=e=>{
      if(Math.hypot(e.clientX-down[0],e.clientY-down[1])>4)return
      const rect=el.getBoundingClientRect(),ray=new T.Raycaster()
      ray.setFromCamera(new T.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2),camera)
      const hit=ray.intersectObject(ground)[0]
      if(hit){
        const model=item<3?(props.current[item]??=prop(item)):models[item-3]
        place(old=>[...old,{x:hit.point.x,z:hit.point.z,model}])
      }
    }
    return ()=>{
      scene.remove(ground,border,base,...instances)
      for(const m of [ground,border,base]){m.geometry.dispose();m.material.dispose()}
      if(!mode)for(const o of instances)o.traverse(m=>{
        if(m instanceof T.Mesh)for(const mat of [m.material].flat())mat.dispose()
      })
    }
  },[ready,x,z,planet,mode,objects,item,models])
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
    <p>Preview with procedural terrain. Select a region, then click the ground to place objects. Drag to orbit and scroll to zoom.</p>
    <div className="workbench">
      <aside>
        <label>Planet<select value={planet} onChange={e=>{choose(+e.target.value);place([])}}>{planets.map(([name],i)=><option key={name} value={i}>{name}</option>)}</select></label>
        <canvas width="256" height="256" aria-label="Choose map location" tabIndex={0} ref={map}
          onKeyDown={e=>{
            if(!e.key.startsWith('Arrow'))return
            e.preventDefault()
            locate([x+Number(e.key==='ArrowRight')-Number(e.key==='ArrowLeft'),z+Number(e.key==='ArrowDown')-Number(e.key==='ArrowUp')].map(n=>Math.max(0,Math.min(255,n))))
          }}
          onClick={e=>locate([e.nativeEvent.offsetX,e.nativeEvent.offsetY].map(n=>Math.floor(n*256/e.currentTarget.clientWidth)))}/>
        <small>Region {x}, {z} · {objects.length} {objects.length===1?'object':'objects'}</small>
        <label>Object<select value={item} onChange={e=>select(+e.target.value)}>{['Dome','Antenna','Crate',...models.map(m=>m.name)].map((name,i)=><option key={i} value={i}>{name}</option>)}</select></label>
        <label>Add local GLB files<input type="file" multiple accept=".glb" onChange={e=>void addFiles(Array.from(e.target.files||[]))}/></label>
        <button disabled={!objects.length} onClick={()=>place(objects.slice(0,-1))}>Undo placement</button>
      </aside>
      <div className="preview">
        <canvas ref={canvas} aria-label="3D scene"/>
        <div><select aria-label="Render mode" value={mode} onChange={e=>quality(+e.target.value)}>{modes.map((name,i)=><option key={i} value={i}>{name}</option>)}</select>
        <button disabled={!ready} onClick={()=>{
          const {scene,render,camera}=view.current!
          render.render(scene,camera)
          const a=document.createElement('a')
          a.href=canvas.current!.toDataURL()
          a.download=planets[planet][0]+'-'+x+'-'+z+'.png'
          a.click()
        }}>Export PNG</button></div>
        {error&&<p role="alert">{error}</p>}
      </div>
    </div>
    <p>HD uses double resolution and a denser terrain mesh. For HD textures, prepare your assets with <a href={renderer}>HD re-render</a>. Changing planets clears placements.</p>
  </main>
}
