import {edited,expand,relative,snapped} from './sceneEdit'
import {exportScene} from './sceneExport'
import {useWorkspace} from './workspaceBridge'
import {AssetPicker} from './AssetPicker'
import {assetBlob,catalog,kit,results,tinted,categories,type Asset} from './sceneCatalog'
import {indexTreFiles,type TreLibrary} from './npc/treLibrary'
import {useMemo,useEffect,useRef,useState} from 'react'
import * as T from 'three/webgpu'
import {SceneInspector,type Tool} from './SceneInspector'
import {glbKey,objectLimit,parseScene,planets,projectLimit,record,snapshotKey,transform,type Placement,type SceneProject,type Transform,type Triple} from './sceneProject'
import {TransformControls} from 'three/addons/controls/TransformControls.js'
import {OrbitControls} from 'three/addons/controls/OrbitControls.js'
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {renderer} from './links'

import {connect,type SceneArchive,type Region} from './sceneArchive'


const modes=['Standard','Standard + PBR','HD + PBR']
const propNames=['Dome','Antenna','Crate']
const degrees=180/Math.PI
function snapshot(source:T.Group){
  const model=source.clone()
  model.userData.asset=snapshotKey(source)
  model.name='Snapshot mesh'
  model.matrix.setPosition(0,0,0)
  return model
}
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
  group.userData.asset='kit/'+id
  group.name=propNames[id]
  return group
}

export type WorldRegion={agentLocked?:boolean,planet:string,east:number,north:number,data?:Uint8Array,terrain?:Uint8Array,files:File[],
  audit?:(action:string,ids:string[],commandId?:string)=>void,
  back:(data?:Uint8Array)=>void}
export default function SceneBuilder({world}:{world?:WorldRegion}){
  const [planet,choose]=useState(world?.planet??'Tatooine'),[point,locate]=useState([world?.east??3470,world?.north??-4884])
  const [archives,mount]=useState<SceneArchive>()
  const [region,display]=useState<Region>()
  const [busy,report]=useState(''),[atlas,setAtlas]=useState<HTMLCanvasElement>()
  const job=useRef<AbortController|null>(null)
  const [mode,quality]=useState(0),[objects,place]=useState<Placement[]>([])
  const [models,load]=useState<T.Group[]>([]),[item,select]=useState(0)
  const [picked,pick]=useState<Placement>()
  const [library,setLibrary]=useState<TreLibrary>()
  const [index,setIndex]=useState<Asset[]>([])
  const [catalogStatus,indexStatus]=useState('')
  const [native,setNative]=useState<T.Group>()
  const assets=useMemo(()=>[
    ...[...propNames,...models.map(m=>m.name)].map(kit),
    ...(picked?[kit('Selected snapshot mesh',-1)]:[]),...index
  ],[index,models,picked])
  const selected=item===-2?native?.name:assets.find(a=>a.model===item)?.name
  const props=useRef<T.Group[]>([])
  const [error,fail]=useState('')
  const canvas=useRef<HTMLCanvasElement>(null),map=useRef<HTMLCanvasElement>(null)
  const view=useRef<{controls:OrbitControls,gizmo:TransformControls,helpers:T.Group,scene:T.Scene,camera:T.PerspectiveCamera,render:T.WebGPURenderer}|null>(null)
  const [selectedIds,focus]=useState<string[]>([])
  const selection=selectedIds.at(-1)??null
  const [gridSize,setGrid]=useState(1)
  const [tool,changeTool]=useState<Tool>('place')
  const [history,setHistory]=useState<{objects:Placement[],selectedIds:string[]}[]>([])
  const present=new Set(objects.map(o=>o.id))
  const removed=region?.originals.filter(o=>!present.has(o.id)).map(o=>o.snapshotId!)??[]
  const changed=removed.length>0||objects.some((o,i)=>o!==region?.originals[i])
  const fixedScale=objects.some(o=>o.snapshotId!==undefined&&selectedIds.includes(o.id))
  const active=objects.find(o=>o.id===selection)
  const projectFile=useRef<HTMLInputElement>(null)
  const [ready,setReady]=useState(false)
  const [x,z]=point
  function reset(next:Placement[]=[],ids:string[]=[]){
    setHistory([]);place(next);focus(expand(next,ids));changeTool(ids.length?'translate':'place')
  }
  function track(next:Placement[],action:string,commandId?:string){
    if(!world?.audit)return
    const after=new Map(next.map(o=>[o.id,o]))
    const changes=objects.filter(o=>after.get(o.id)!==o).map(o=>o.id)
    for(const o of next)if(!present.has(o.id))changes.push(o.id)
    if(changes.length)world.audit(action,changes,commandId)
  }
  function commit(next:Placement[],ids:string[],action:string,commandId?:string){
    if(next.some(o=>o.snapshotId!==undefined&&o.scale.some(n=>n!==1)))throw Error('Native snapshot objects have fixed scale.')
    if(next.length>objectLimit)throw Error('A scene supports up to '+objectLimit+' placements.')
    track(next,action,commandId)
    setHistory(list=>[...list.slice(-49),{objects,selectedIds}])
    place(next);focus(ids);fail('')
  }
  function add(model:T.Group,point:T.Vector3,commandId?:string){
    const obj:Placement={id:crypto.randomUUID(),model,name:model.name,asset:model.userData.asset,
      position:[-point.x,point.y,point.z],rotation:[0,0,0],scale:[1,1,1]}
    commit([...objects,obj],[obj.id],'place_asset',commandId)
    return record(obj)
  }
  function copyAt(source:Placement,p:T.Vector3){
    const copy:Placement={...source,id:crypto.randomUUID(),group:undefined,position:[-p.x,p.y,p.z]}
    commit([...objects,copy],[copy.id],'duplicate_object')
  }
  function find(id:unknown=selection){
    const target=objects.find(o=>o.id===id)
    if(!target)throw Error('Select a placed object or supply a valid placement ID.')
    return target
  }
  function selectMany(ids:string[]){
    const next=expand(objects,ids)
    focus(next)
    if(next.length&&tool==='place')changeTool('translate')
    return {selection:next.at(-1)??null,selectedIds:next}
  }
  function selectObject(id:string|null,toggle=false){
    if(!id)return selectMany([])
    if(!toggle)return selectMany([id])
    const members=expand(objects,[id])
    return selectMany(selectedIds.includes(id)?selectedIds.filter(i=>!members.includes(i)):[...selectedIds,id])
  }
  function members(o:Placement){
    return selectedIds.includes(o.id)?selectedIds:expand(objects,[o.id])
  }
  function groupSelection(join:boolean,commandId?:string){
    if(join?selectedIds.length<2:!objects.some(o=>o.group&&selectedIds.includes(o.id)))
      throw Error(join?'Select at least two objects.':'Select a group first.')
    const group=join?crypto.randomUUID():undefined
    commit(objects.map(o=>selectedIds.includes(o.id)?{...o,group}:o),selectedIds,join?'group_objects':'ungroup_objects',commandId)
    return {selectedIds,group:group??null}
  }
  function snap(terrain:boolean,spacing=gridSize,commandId?:string){
    if(!region||!active)throw Error('Select objects first.')
    if(!Number.isFinite(spacing)||spacing<.01||spacing>128)throw Error('Grid spacing must be 0.01–128 meters.')
    const next=objects.map(o=>{
      if(!selectedIds.includes(o.id))return o
      const position=snapped(o.position,terrain?0:spacing,terrain?region.ground:undefined)
      return {...o,...transform({...o,position})}
    })
    if(!terrain)setGrid(spacing)
    commit(next,selectedIds,terrain?'snap_to_terrain':'snap_to_grid',commandId)
    return {placements:next.filter(o=>selectedIds.includes(o.id)).map(record)}
  }
  function edit(o:Placement,value:Transform,action='transform',commandId?:string){
    const ids=members(o)
    const next=edited(objects,ids,o,transform(value))
    commit(next,ids,action,commandId)
    return record(next.find(row=>row.id===o.id)!)
  }
  function duplicate(o:Placement,commandId?:string){
    const groups=new Map<string,string>()
    const copies=members(o).map(id=>{
      const source=find(id),[x,y,z]=source.position
      if(source.group&&!groups.has(source.group))groups.set(source.group,crypto.randomUUID())
      return {...source,...transform({...source,position:[x+2,y,z]}),id:crypto.randomUUID(),
        group:source.group?groups.get(source.group):undefined}
    })
    commit([...objects,...copies],copies.map(c=>c.id),'duplicate_object',commandId)
    changeTool('translate')
    return record(copies.at(-1)!)
  }
  function remove(o:Placement,commandId?:string){
    const ids=members(o)
    commit(objects.filter(row=>!ids.includes(row.id)),selectedIds.filter(id=>!ids.includes(id)),'delete_object',commandId)
    return {deleted:o.id,deletedIds:ids}
  }
  function undo(commandId?:string){
    const previous=history.at(-1)
    if(!previous)throw Error('Nothing to undo.')
    track(previous.objects,'undo',commandId)
    place(previous.objects);focus(previous.selectedIds);setHistory(history.slice(0,-1))
    return {remaining:previous.objects.length,selection:previous.selectedIds.at(-1)??null}
  }
  function attempt(action:()=>unknown){
    try{action()}catch(e){fail(String(e))}
  }
  function picture(){
    const {scene,render,camera,helpers}=view.current!
    helpers.visible=false
    try{render.render(scene,camera);return canvas.current!.toDataURL()}
    finally{helpers.visible=true;render.render(scene,camera)}
  }
  useEffect(()=>()=>{job.current?.abort();archives?.reader.close()},[archives])
  useEffect(()=>{
    if(!archives)return
    const abort=new AbortController()
    setIndex([]);setLibrary(undefined);setNative(undefined);select(0)
    indexStatus('Indexing local assets…')
    void indexTreFiles(archives.volumes,undefined,abort.signal).then(async lib=>{
      if(abort.signal.aborted)return
      const names=await archives.itemNames(lib.entries).catch(()=>new Map<string,string>())
      if(abort.signal.aborted)return
      const list=catalog(lib,names)
      setLibrary({...lib,read:path=>archives.read(path)})
      setIndex(list)
      indexStatus(list.length.toLocaleString()+' indexed files'+(lib.warnings.length?' · Some entries could not be indexed.':''))
    }).catch(e=>{if(!abort.signal.aborted)indexStatus('Asset index unavailable. '+String(e))})
    return ()=>abort.abort()
  },[archives])
  useEffect(()=>{
    pick(undefined)
    select(value=>value===-1?0:value)
    return ()=>region?.dispose()
  },[region])
  const override=world&&planet===world.planet?{data:world.data,terrain:world.terrain}:undefined
  useEffect(()=>{if(world?.files.length)void open(world.files)},[])
  async function open(files:File[]){
    if(!files.length)return
    report('Indexing local archives…')
    fail('')
    try{
      const next=await connect(files)
      display(undefined)
      reset()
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
  async function loadRegion(target=planet,east=x,north=z){
    if(!archives)return
    const request=job.current=new AbortController()
    report('Loading '+planet+'…')
    fail('')
    try{
      const next=await archives.load(target.toLowerCase(),east,north,request.signal,report,target===planet?override:undefined)
      if(request.signal.aborted){next.dispose();return}
      choose(target);locate([east,north]);display(next)
      reset(next.originals)
    }catch(e){fail(String(e))}
    finally{report('')}
  }
  useEffect(()=>{
    const el=canvas.current!, scene=new T.Scene(),camera=new T.PerspectiveCamera(38,1,.1,800)
    camera.position.set(24,36,45)
    const render=new T.WebGPURenderer({canvas:el,antialias:true,forceWebGL:true})
    const gizmo=new TransformControls(camera,el)
    gizmo.size=.7
    const helpers=new T.Group()
    helpers.add(gizmo.getHelper())
    scene.add(helpers)
    const controls=new OrbitControls(camera,el)
    gizmo.addEventListener('dragging-changed',e=>{controls.enabled=!e.value})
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
      view.current={camera,scene,render,controls,gizmo,helpers}
      gizmo.addEventListener('change',draw)
      controls.addEventListener('change',draw)
      observer.observe(el)
      setReady(true)
    }).catch(()=>fail('Unable to start 3D rendering. Check WebGL support.'))
    return ()=>{closed=true;observer.disconnect();controls.dispose();gizmo.removeEventListener('change',draw);gizmo.dispose();render.dispose();view.current=null}
  },[])
  useEffect(()=>{
    if(!ready)return
    const {camera,scene,render,gizmo,helpers}=view.current!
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
      const copy=cloneRig(o.model)
      const instance=new T.Group()
      instance.add(copy)
      instance.position.set(-o.position[0],o.position[1],o.position[2])
      instance.rotation.set(o.rotation[0]/degrees,o.rotation[1]/degrees,o.rotation[2]/degrees)
      instance.scale.fromArray(o.scale)
      instance.traverse(shade)
      scene.add(instance)
      return instance
    })
    const target=instances[objects.findIndex(o=>o.id===selection)]
    const highlighted=objects.flatMap((o,i)=>selectedIds.includes(o.id)?[{o,node:instances[i]}]:[])
    const boxes=highlighted.map(({node})=>new T.BoxHelper(node,node===target?0x49ecd5:0xffad56))
    for(const box of boxes)helpers.add(box)
    if(target&&tool!=='place'&&!busy){
      gizmo.setMode(fixedScale&&tool==='scale'?'translate':tool)
      gizmo.attach(target)
    }
    const refresh=()=>{
      if(target&&active){
        const {position:p,rotation:r,scale:s}=target
        for(const {o,node} of highlighted){
          if(node===target)continue
          const t=relative(active,{position:[-p.x,p.y,p.z],rotation:[r.x*degrees,r.y*degrees,r.z*degrees],scale:s.toArray()},o)
          node.position.set(-t.position[0],t.position[1],t.position[2])
          node.rotation.set(...t.rotation.map(v=>v/degrees) as Triple)
          node.scale.fromArray(t.scale)
        }
      }
      for(const box of boxes)box.update()
      render.render(scene,camera)
    }
    const finish=()=>{
      if(!target||!active)return
      const {position:p,rotation:r,scale:s}=target
      try{
        const action=gizmo.getMode()
        edit(active,{position:action==='translate'?[-p.x,p.y,p.z]:active.position,
          rotation:action==='rotate'?[r.x*degrees,r.y*degrees,r.z*degrees]:active.rotation,
          scale:action==='scale'?s.toArray():active.scale})
      }catch(e){
        target.position.set(-active.position[0],active.position[1],active.position[2])
        target.rotation.set(...active.rotation.map(n=>n/degrees) as Triple)
        target.scale.fromArray(active.scale)
        refresh();fail(String(e))
      }
    }
    gizmo.addEventListener('objectChange',refresh)
    gizmo.addEventListener('mouseUp',finish)
    render.render(scene,camera)
    const el=canvas.current!
    let down:number[]|undefined
    el.onpointerdown=e=>{down=gizmo.dragging||busy?undefined:[e.clientX,e.clientY]}
    el.onpointerup=e=>{
      if(!down||e.button!==0||Math.hypot(e.clientX-down[0],e.clientY-down[1])>4)return
      const rect=el.getBoundingClientRect(),ray=new T.Raycaster()
      ray.setFromCamera(new T.Vector2((e.clientX-rect.left)/rect.width*2-1,1-(e.clientY-rect.top)/rect.height*2),camera)
      let hit=ray.intersectObject(group,true)[0]
      const placed=ray.intersectObjects(instances,true)[0]
      if(placed&&(!hit||placed.distance<=hit.distance)){
        let root=placed.object
        while(root.parent&&root.parent!==scene)root=root.parent
        const o=objects[instances.indexOf(root as T.Group)]
        if(e.shiftKey&&o.snapshotId!==undefined){
          pick(o);select(-1);changeTool('place')
          return
        }
        if(!e.altKey||tool!=='place'){
          selectObject(o.id,e.ctrlKey||e.metaKey)
          return
        }
        hit=placed
      }
      if(tool!=='place'){focus([]);return}
      if(hit){
        let model:T.Group|undefined
        if(item===-2)model=native
        else if(item>=0)model=item<3?(props.current[item]??=prop(item)):models[item-3]
        if(item===-1&&picked)attempt(()=>copyAt(picked,hit.point))
        if(model)attempt(()=>add(model,hit.point))
      }
    }
    return ()=>{
      el.onpointerdown=el.onpointerup=null
      gizmo.removeEventListener('objectChange',refresh)
      gizmo.removeEventListener('mouseUp',finish)
      gizmo.detach()
      for(const box of boxes){helpers.remove(box);box.dispose()}
      scene.remove(group,...instances)
      for(const [mesh,original] of originals){
        if(!Array.isArray(mesh.material))mesh.material.dispose()
        mesh.material=original
      }
    }
  },[ready,region,mode,objects,item,models,picked,native,selectedIds,tool,busy])
  async function selectAsset(asset:Asset,restore=false){
    if(!restore)changeTool('place')
    if(asset.model!==undefined){select(asset.model);return}
    if(!archives||!library||!asset.placeable)throw Error('Choose a model from the linked TREs.')
    if(!restore)report('Loading '+asset.name+'…')
    fail('')
    try{
      const blob=await assetBlob(library,asset.original??asset.id,path=>archives.appearance(path))
      const {scene}=await new GLTFLoader().parseAsync(await blob.arrayBuffer(),'')
      const bounds=new T.Box3().setFromObject(scene)
      if(bounds.isEmpty())throw Error('No visible mesh in this asset.')
      const center=bounds.getCenter(new T.Vector3())
      scene.position.sub(center.setY(bounds.min.y))
      const root=new T.Group()
      root.add(scene)
      root.name=asset.name
      if(asset.tint)scene.traverse(m=>{
        if(m instanceof T.Mesh)for(const mat of [m.material].flat())mat.color?.set(asset.tint)
      })
      root.userData.asset=asset.id
      if(!restore){setNative(root);select(-2)}
      return root
    }finally{if(!restore)report('')}
  }
  async function addFiles(files:File[]){
    fail('')
    try{
      const loader=new GLTFLoader(new T.LoadingManager().setURLModifier(url=>{
        if(!url.startsWith('blob:')&&!url.startsWith('data:'))throw Error()
        return url
      }))
      const batch:T.Group[]=[]
      for(const file of files){
        const data=await file.arrayBuffer()
        const {scene}=await loader.parseAsync(data,'')
        const bounds=new T.Box3().setFromObject(scene)
        if(bounds.isEmpty())throw Error()
        const scale=3/bounds.getSize(new T.Vector3()).length()
        const center=bounds.getCenter(new T.Vector3())
        scene.position.sub(center.setY(bounds.min.y))
        const root=new T.Group()
        root.add(scene)
        root.scale.setScalar(scale)
        root.name=file.name.slice(0,256)
        root.userData.asset=await glbKey(data)
        batch.push(root)
      }
      load(old=>[...old,...batch])
      select(3+models.length);changeTool('place')
    }catch{fail('Choose self-contained GLB models with embedded textures.')}
  }
  function resolveAsset(id:string){
    const variant=/^tint:([a-z]+):(.+)$/.exec(id)
    const original=assets.find(a=>a.id===(variant?.[2]??id))
    return original&&variant?tinted(original,variant[1]):original
  }
  async function downloadScene(format:string){
    if(!region||!archives||(!objects.length&&!removed.length))throw Error('Place an object first.')
    report('Building scene export…')
    try{
      const {blob,filename,...info}=await exportScene(archives,region,planet,objects,format)
      const a=document.createElement('a')
      a.href=URL.createObjectURL(blob)
      a.download=filename
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),30000)
      fail('')
      return {filename,bytes:blob.size,...info}
    }finally{report('')}
  }
  function saveScene(download=true){
    if(!region||!view.current)throw Error('Load a region first.')
    const {camera,controls}=view.current
    const scene:SceneProject={format:'swgs-scene-1',planet,east:region.east,north:region.north,mode,
      ...(removed.length||objects.some(o=>o.snapshotId!==undefined)?{snapshotHash:region.snapshotHash,removed}:{}),
      camera:{eye:camera.position.toArray(),target:controls.target.toArray()},selection,selectedIds,gridSize,objects:objects.map(record)}
    const project=JSON.stringify(scene)
    parseScene(project)
    const filename=planet+'-'+region.east+'-'+region.north+'.swgs'
    if(download){
      const link=document.createElement('a')
      link.href=URL.createObjectURL(new Blob([project],{type:'application/json'}))
      link.download=filename
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    }
    return {filename,project}
  }
  async function restore(project:SceneProject){
    if(!archives||!view.current)throw Error('Choose matching TRE archives before opening a project.')
    const {planet:target,east,north}=project
    if(world&&target!==planet)throw Error('Select the project planet in World Builder first.')
    const request=job.current=new AbortController()
    report('Restoring scene…');fail('')
    let next:Region|undefined
    try{
      const cache=new Map<string,T.Group>()
      for(const {asset,name,snapshotId} of project.objects){
        if(snapshotId!==undefined)continue
        if(cache.has(asset)||asset.startsWith('snapshot:'))continue
        let model:T.Group|undefined
        if(asset.startsWith('glb:')){
          model=models.find(m=>m.userData.asset===asset)
          if(!model)throw Error('Add the original GLB for '+name+' and reopen the project.')
        }else if(/^kit\/[012]$/.test(asset)){
          const id=Number(asset.slice(-1))
          model=props.current[id]??=prop(id)
        }else{
          const entry=resolveAsset(asset)
          if(!entry?.placeable||entry.model!==undefined)throw Error('Missing '+name+'. Check the TRE set and wait for indexing to finish.')
          model=await selectAsset(entry,true)
        }
        request.signal.throwIfAborted()
        if(!model)throw Error('Could not restore '+name)
        cache.set(asset,model)
      }
      next=await archives.load(target.toLowerCase(),east,north,request.signal,report,target===planet?override:undefined)
      request.signal.throwIfAborted()
      if(next.east!==east||next.north!==north)throw Error('This archive set returned a different region.')
      if(project.snapshotHash&&project.snapshotHash!==next.snapshotHash)throw Error('Snapshot has changed. Link the original TREs for this project.')
      const originals=new Map(next.originals.map(o=>[o.snapshotId!,o]))
      const deleted=new Set(project.removed)
      for(const id of deleted)if(!originals.has(id))throw Error('Missing snapshot object '+id)
      const snapshots=new Map<string,T.Group>()
      if(project.objects.some(o=>o.asset.startsWith('snapshot:'))){
        // Older projects referenced one mesh by its original region-space matrix.
        for(const o of next.originals){
          const matrix=new T.Matrix4().makeRotationFromEuler(new T.Euler(...o.rotation.map(n=>n/degrees) as Triple))
          matrix.setPosition(-o.position[0],o.position[1],o.position[2])
          for(const part of o.model.children){
            const mesh=part.clone() as T.Group
            mesh.matrix.premultiply(matrix)
            snapshots.set(snapshotKey(mesh),mesh)
          }
        }
      }
      const restored=project.objects.map(o=>{
        if(o.snapshotId!==undefined){
          const base=originals.get(o.snapshotId)
          if(!base||base.asset!==o.asset)throw Error('Missing snapshot object '+o.snapshotId)
          return {...o,model:base.model}
        }
        const source=snapshots.get(o.asset)
        const model=cache.get(o.asset)??(source&&snapshot(source))
        if(!model)throw Error('Missing snapshot mesh. Reconnect the original TREs.')
        return {...o,model}
      })
      const saved=new Set(restored.map(o=>o.id))
      for(const o of next.originals)if(!saved.has(o.id)&&!deleted.has(o.snapshotId!))restored.push(o)
      if(restored.length>objectLimit)throw Error('Too many objects in this region.')
      const {camera,controls}=view.current
      camera.position.fromArray(project.camera.eye)
      controls.target.fromArray(project.camera.target)
      controls.update()
      choose(target);locate([east,north]);quality(project.mode)
      display(next);reset(restored,project.selectedIds??(project.selection?[project.selection]:[]));setGrid(project.gridSize??1)
      next=undefined
    }catch(e){next?.dispose();fail(String(e));throw e}
    finally{report('')}
  }
  async function openFile(file:File){
    try{
      if(file.size>projectLimit)throw Error('Scene project exceeds 1.5 MB.')
      const project=parseScene(await file.text())
      if(changed&&!window.confirm('Replace the current scene with this project?'))return
      await restore(project)
    }catch(e){fail(String(e))}
  }
  useWorkspace(async({tool,args,id:commandId})=>{
    if(world?.agentLocked)throw Error('Agent access to this private layer is disabled.')
    if(tool==='get_scene')return {
      workspace:world?'World Builder · 3D region':'Editable sandbox',planet,planets,target:point,busy,error,profile:archives?.policy,catalogStatus,
      region:region&&{east:region.east,north:region.north,snapshotObjects:region.count,removedSnapshotIds:removed},
      categories,selectedAsset:selected,selection,selectedIds,gridSize,mode,placements:objects.map(record),
      actions:['search_assets','load_region','place_asset','select_objects','group_objects','ungroup_objects','snap_to_grid','snap_to_terrain','export_scene','select_object','move_object','rotate_object','scale_object','duplicate_object','delete_object','save_scene','open_scene','render_mode','get_preview','undo']
    }
    if(tool==='search_assets'){
      const kind=categories.find(c=>c.toLowerCase()===String(args.category||'All').toLowerCase())
      if(!kind)throw Error('Choose '+categories.join(', '))
      const {hits,total}=results(assets,String(args.query||''),kind,Number(args.offset||0))
      return {total,hits:hits.map(({id,name,category,placeable})=>({id,name,category,placeable})),catalogStatus}
    }
    if(busy)throw Error('Wait for '+busy)
    if(tool==='open_scene'){
      if(!archives||!ready)throw Error('Connect matching archives first.')
      if(changed&&args.replace!==true)throw Error('Save the current scene and set replace to true to replace it.')
      const project=parseScene(String(args.project))
      void restore(project).catch(e=>fail(String(e)))
      return {loading:true,next:'Poll get_scene for completion and check error.'}
    }
    if(tool==='load_region'){
      if(!archives)throw Error('The user must choose local TREs first.')
      if(changed)throw Error('Changing regions would discard placements. Ask the user to change regions.')
      const target=planets.find(p=>p.toLowerCase()===String(args.planet).toLowerCase().replace(/\s+iv$/,'4'))
      if(!target||world&&target!==planet)throw Error('Select the matching planet first.')
      void loadRegion(target,Number(args.east),Number(args.north))
      return {loading:true,next:'Poll get_scene until loading completes.'}
    }
    if(tool==='render_mode'){quality(Number(args.mode));return {mode:args.mode}}
    if(!region||!view.current)throw Error('Load a region first.')
    if(tool==='get_preview')return {png:picture()}
    if(tool==='save_scene')return saveScene(args.download===true)
    if(tool==='undo')return undo(commandId)
    if(tool==='select_object'){
      const id=args.id===undefined?null:find(args.id).id
      return selectObject(id)
    }
    if(tool==='select_objects')return selectMany(args.ids as string[])
    if(tool==='group_objects'||tool==='ungroup_objects')return groupSelection(tool==='group_objects',commandId)
    if(tool==='snap_to_grid'||tool==='snap_to_terrain')return snap(tool==='snap_to_terrain',args.spacing as number|undefined,commandId)
    if(tool==='export_scene')return downloadScene(String(args.format))
    if(tool==='duplicate_object')return duplicate(find(args.id),commandId)
    if(tool==='delete_object')return remove(find(args.id),commandId)
    if(tool==='move_object'||tool==='rotate_object'||tool==='scale_object'){
      const o=find(args.id)
      const key=tool==='move_object'?'position':tool==='rotate_object'?'rotation':'scale'
      return edit(o,{...o,[key]:args[key]},tool,commandId)
    }
    if(tool==='place_asset'){
      const asset=resolveAsset(String(args.id))
      if(!asset?.placeable||asset.model===-1)throw Error('Choose a placeable asset from search_assets.')
      const ray=new T.Raycaster(new T.Vector3(-Number(args.east),10000,Number(args.north)),new T.Vector3(0,-1,0))
      const hit=ray.intersectObject(region.ground)[0]
      if(!hit)throw Error('Point outside the loaded terrain.')
      const id=asset.model
      const model=id===undefined?await selectAsset(asset):id<3?(props.current[id]??=prop(id)):models[id-3]
      if(!model)throw Error('Model unavailable.')
      model.name=asset.name
      return add(model,hit.point,commandId)
    }
    throw Error('Tool unavailable in the sandbox.')
  })
  return <main className="builder">
    {world?<div className="world-return">
      <button onClick={()=>{if(!changed||window.confirm('Leave the region without applying edits?'))world.back()}}>← Planet map</button>
      <strong>World Builder / 3D region</strong>
      <button disabled={!region||!!busy||!archives} onClick={async()=>{
        try{
          const result=await exportScene(archives!,region!,planet,objects,'snapshot')
          world.back(new Uint8Array(await result.blob.arrayBuffer()))
        }catch(e){fail(String(e))}
      }}>Apply to world</button>
    </div>:<h2>Editable sandbox</h2>}
    <p>Choose your game archives, pick a planet, then click its map and load the region. Click a snapshot object or a new placement to select it. In Place mode, click terrain or Alt-click a surface to add an object. Drag the handles or edit the values below. Shift-click a snapshot object to copy it, then click to place a copy. Drag to orbit, right-drag to pan and scroll to zoom.</p>
    <div className="workbench">
      <aside>
        <label>Local TREs and optional profile<input type="file" multiple disabled={!!busy} accept=".tre,.toc,.cfg,.json" onChange={e=>void open(Array.from(e.target.files||[]))}/></label>
        <small>{archives?.policy||'Files stay on this device. Select a complete pre-CU set or include a matching mount profile.'}</small>
        <label>Planet<select disabled={!!busy||!!world} value={planet} onChange={e=>{
          choose(e.target.value);locate(e.target.value==='Naboo'?[-4861,4151]:e.target.value==='Tatooine'?[3470,-4884]:[0,0])
          display(undefined);reset()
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
        <button disabled={!archives||(!world&&!atlas)||!!busy} onClick={()=>void loadRegion()}>Load region</button>
        <AssetPicker assets={assets} selected={selected||'Dome'} disabled={!!busy}
          choose={a=>void selectAsset(a).catch(e=>fail(String(e)))}/>
        {catalogStatus&&<small>{catalogStatus}</small>}
        <label>Add local GLB files<input type="file" multiple accept=".glb" onChange={e=>void addFiles(Array.from(e.target.files||[]))}/></label>

      </aside>
      <div className="preview">
        <div className="project-actions">
          <button disabled={!region||!!busy} onClick={()=>attempt(()=>saveScene())}>Save scene .swgs</button>
          <button disabled={!ready||!archives||!!busy} onClick={()=>projectFile.current?.click()}>Open scene .swgs</button>
          <input ref={projectFile} hidden type="file" accept=".swgs" aria-label="Scene project" onChange={e=>{
            const file=e.target.files?.[0]
            e.target.value=''
            if(file)void openFile(file)
          }}/>
        </div>
        {busy&&<p role="status">{busy}</p>}
        {region&&<small title={region.detail}>{planet} · {region.east}, {region.north} · {region.count} snapshot objects · {region.source}</small>}
        {!region&&!busy&&<small>Choose your local TREs to load a region.</small>}
        <canvas ref={canvas} aria-label="3D scene"/>
        {region&&<SceneInspector objects={objects} active={active} select={selectObject}
          ids={selectedIds} all={()=>selectMany(objects.map(o=>o.id))} group={join=>attempt(()=>groupSelection(join))}
          spacing={gridSize} snap={(terrain,size)=>attempt(()=>snap(terrain,size))}
          download={format=>void downloadScene(format).catch(e=>fail(String(e)))}
          canExport={!!objects.length||!!removed.length} fixedScale={fixedScale}
          tool={fixedScale&&tool==='scale'?'translate':tool} changeTool={changeTool} disabled={!!busy}
          update={value=>attempt(()=>edit(find(),value))} duplicate={()=>attempt(()=>duplicate(find()))}
          remove={()=>attempt(()=>remove(find()))} canUndo={!!history.length} undo={()=>undo()}/>}
        <div><select aria-label="Render mode" value={mode} onChange={e=>quality(+e.target.value)}>{modes.map((name,i)=><option key={i} value={i}>{name}</option>)}</select>
        <button disabled={!ready||!region||!!busy} onClick={()=>{
          const a=document.createElement('a')
          a.href=picture()
          a.download=planet+'-'+region?.east+'-'+region?.north+'.png'
          a.click()
        }}>Export PNG</button></div>
        {error&&<p role="alert">{error}</p>}
      </div>
    </div>
    <p>HD exports at double resolution. For HD textures, prepare your assets with <a href={renderer}>HD re-render</a>. Save before changing regions. To reopen a project, link the original TREs and add any referenced GLBs first.</p>
  </main>
}
