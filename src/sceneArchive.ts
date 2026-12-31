import {snapshot} from './sceneExport'
import {fileHash,objectLimit,type Placement} from './sceneProject'
import * as T from 'three/webgpu'

// Use the same versioned Reader, worker and world decoder as the packaged scenes.
// Archive File handles stay in this tab and its worker.
const moduleAt=(path:string)=>import(/* @vite-ignore */ '/assetviewer/scene/'+path+'.js?v=fadff390b74f')
type Tile={width:number,height:number,rgba:Uint8Array}
type Owned<T>=T & {free():void}
type Row={name:string,pose:Float32Array}
type Part={vertices:Float32Array,indices:Uint32Array|Uint16Array,shader:string,texture?:number}
type World={
  images:Tile[],ground:number,baked?:boolean,heights:Float32Array,origin:number[],
  models:{poses:Float32Array,parts:Part[],sex?:number,owner?:number}[]
}
type Reader={
  close():void
  mount(files:File[],recipe:File|null):Promise<{error?:string}>
  lookup(name:string,options:{limit:number}):Promise<{error?:string,results:{data:Uint8Array}[]}>
  world(scene:unknown,signal:AbortSignal,report:(text:string)=>void):Promise<{error?:string,world?:World}>
}
type Decoder={
  planet_map(data:Uint8Array):Owned<Tile>
  heights(data:Uint8Array,x:number,z:number,radius:number,cells:number):Float32Array
  terrain_surface(data:Uint8Array,x:number,z:number,radius:number,cells:number,ramps:Uint8Array,heights:Float32Array):Uint8Array
  terrain_materials(data:Uint8Array):string[]
  terrain_periods(data:Uint8Array):Float32Array
  children(data:Uint8Array,lod:number):Owned<Row>[]
  mesh(data:Uint8Array):Owned<Part>[]
  object_links(data:Uint8Array):string[]
  sand(data:Uint8Array):string
  diffuse(data:Uint8Array):string
  texture(data:Uint8Array):Owned<Tile>
}
const limit=16*1024*1024
export async function terrainSampler(){
  const decoder=await moduleAt('pkg/world_reader')
  await decoder.default()
  return decoder.heights as import('./terrainEdit').Heights
}
export async function connect(files:File[]){
  const [{Reader},decoder,{prepareMount},{compose}]=await Promise.all(
    ['reader','pkg/world_reader','mounts','world'].map(moduleAt))
  await decoder.default()
  const reader:Reader=new Reader()
  try{
    const recipe=files.find(f=>/\.(cfg|json)$/i.test(f.name))
    const archives=files.filter(f=>/\.(tre|toc)$/i.test(f.name))
    const {files:volumes,rows,policy}=await prepareMount(archives,recipe,{game:true})
    // Preserve the archive patch order without requiring Tatooine for a single-planet kit.
    const profile=recipe??(rows.length?new File([JSON.stringify({
      mounts:rows.map((r:{priority:number,id:number})=>[r.priority,volumes[r.id].name])
    })],'mounts.json'):null)
    const result=await reader.mount(volumes,profile)
    if(result.error)throw Error(result.error)
    return new SceneArchive(reader,decoder,compose,policy,volumes)
  }catch(e){reader.close();throw e}
}

function copyTile(tile:Owned<Tile>){
  try{return {width:tile.width,height:tile.height,rgba:tile.rgba}}
  finally{tile.free()}
}
function unpack<T,U>(items:Owned<T>[],fn:(item:T)=>U){
  try{return items.map(fn)}finally{for(const item of items)item.free()}
}
function texture(tile:Tile){
  const map=new T.DataTexture(tile.rgba,tile.width,tile.height)
  map.colorSpace=T.SRGBColorSpace
  map.wrapS=map.wrapT=T.RepeatWrapping
  map.generateMipmaps=true
  map.minFilter=T.LinearMipmapLinearFilter
  map.needsUpdate=true
  return map
}
function geometry({vertices,indices}:Part){
  const geo=new T.BufferGeometry(), data=new T.InterleavedBuffer(vertices,8)
  geo.setAttribute('position',new T.InterleavedBufferAttribute(data,3,0))
  geo.setAttribute('normal',new T.InterleavedBufferAttribute(data,3,3))
  geo.setAttribute('uv',new T.InterleavedBufferAttribute(data,2,6))
  geo.setIndex(new T.BufferAttribute(indices,1))
  return geo
}
export const radius=64
export class SceneArchive{
  constructor(readonly reader:Reader,private wasm:Decoder,
    private compose:(a:ArrayLike<number>,b:ArrayLike<number>)=>number[],readonly policy:string,readonly volumes:File[]){}
  async itemNames(paths:readonly string[]){
    const names=new Map<string,string>()
    const {labels}=await moduleAt('appearance')
    for(const file of ['wearables_name','weapon_name','building_name','frn_n','obj_n','mob_name']){
      const table='string/en/'+file+'.stf'
      if(!paths.includes(table))continue
      try{
        const strings:Map<string,string>=labels(await this.read(table))
        for(const path of paths){
          if(!path.startsWith('object/')||!path.endsWith('.iff'))continue
          const key=path.slice(path.lastIndexOf('/')+1,-4).replace(/^shared_/,'')
          const value=strings.get(key)
          if(value&&!names.has(path))names.set(path,value)
        }
      }catch{/* A missing translation still leaves the file name searchable. */}
    }
    return names
  }
  async appearance(path:string){
    let base=path,portal='-',visual='-'
    for(let i=0;base&&i<12;i++){
      const [parent,p,v]=this.wasm.object_links(await this.read(base))
      if(portal==='-')portal=p
      if(visual==='-')visual=v
      if(portal!=='-'&&(portal||visual!=='-'))break
      base=parent
    }
    let name=portal&&portal!=='-'?portal:visual
    if(!name||name==='-')throw Error('No appearance on this object template.')
    if(!name.startsWith('appearance/'))name='appearance/'+name
    if(name.endsWith('.pob')){
      const parts=unpack(this.wasm.children(await this.read(name),0),c=>c.name)
      if(!parts[0])throw Error('Building has no exterior mesh.')
      name=parts[0].startsWith('appearance/')?parts[0]:'appearance/'+parts[0]
    }
    return name
  }
  async read(path:string){
    const reply=await this.reader.lookup(path,{limit})
    if(reply.error||!reply.results?.[0])throw Error(path+' · '+(reply.error||'Missing archive entry'))
    return reply.results[0].data
  }
  async map(planet:string){
    return copyTile(this.wasm.planet_map(await this.read('texture/ui_map_'+planet+'.dds')))
  }
  async load(planet:string,east:number,north:number,signal:AbortSignal,report:(s:string)=>void,override?:{data?:Uint8Array,terrain?:Uint8Array}){
    const terrain='terrain/'+planet+'.trn'
    const x=-east,z=north
    const scene={position:[east,0,north],terrain,offlinePlanet:planet,
      template:'object/creature/player/shared_human_male.iff',viewer:{radius:420}}
    const {world,error}=override?.terrain?{world:undefined,error:undefined}:await this.reader.world(scene,signal,report)
    signal.throwIfAborted()
    const district=world&&Math.abs(x-world.origin[0])<=192&&Math.abs(z-world.origin[1])<=192?world:undefined
    report('Reading local terrain and snapshot…')
    const wasm=this.wasm,trn=district?undefined:override?.terrain??await this.read(terrain)
    const snapshotData=override?.data??await this.read('snapshot/'+planet+'.ws')
    const snapshotHash=await fileHash(Uint8Array.from(snapshotData).buffer)
    const origin=district?.origin??[x,z].map(n=>Math.max(-8128,Math.min(8128,n)))
    const cx=district?x:origin[0],cz=district?z:origin[1]
    const heights=district?.heights??wasm.heights(trn!,cx,cz,radius,128)
    const row=({name,pose}:Row)=>({name,pose})
    // Render from the native roots so every component retains its owning network ID.
    const entries=Array.from(snapshot(snapshotData).roots).filter(([,r])=>
      Math.max(Math.abs(-r.position.x-cx),Math.abs(r.position.z-cz))<=radius&&
      /^object\/(?:[\w. -]+\/)+[\w. -]+\.iff$/i.test(r.asset)&&!r.asset.includes('..'))
    if(entries.length>objectLimit)throw Error('Over 1,000 snapshot objects here. Choose a less dense region.')
    const images:Tile[]=district?[...district.images]:[], models:World['models']=[]
    const maps=new Map<string,number>(), meshes=new Map<string,Part[]>()
    let bytes=0,skipped=0,visits=0
    const material=async(shader:string)=>{
      if(maps.has(shader))return maps.get(shader)!
      let id=0
      try{
        const file=shader.endsWith('.dds')?shader:wasm.diffuse(await this.read(shader))
        const tile=copyTile(wasm.texture(await this.read(file)))
        bytes+=tile.rgba.byteLength
        if(bytes<192*1024*1024)id=images.push(tile)
      }catch{/* Some shaders have no diffuse texture. */}
      maps.set(shader,id)
      return id
    }
    let ground=district?(district.ground??0):await material(wasm.sand(trn!))
    let baked=false
    if(override?.terrain&&trn){
      try{
        const surface=wasm.terrain_surface(trn,cx,cz,radius,128,new Uint8Array(),heights)
        const shaders=wasm.terrain_materials(trn),periods=wasm.terrain_periods(trn)
        const tiles=new Map<number,Tile>()
        for(let i=3;i<surface.length;i+=4){
          const id=surface[i]
          if(!id||tiles.has(id)||!shaders[id-1])continue
          signal.throwIfAborted()
          const slot=await material(shaders[id-1])
          tiles.set(id,images[(slot||ground)-1])
        }
        if(tiles.size&&ground){
          ground=images.push(bakeSurface(cx,cz,surface,periods,tiles,images[ground-1]))
          baked=true
        }
      }catch{signal.throwIfAborted()} // Limited decoders and partial TRE sets retain the base ground.
    }
    const collect=async(owner:number,name:string,pose:Float32Array,depth=0):Promise<void>=>{
      signal.throwIfAborted()
      if(depth>10||++visits>4096||bytes>=192*1024*1024)throw Error('Region detail limit')
      if(!name.startsWith('appearance/'))name='appearance/'+name
      if(!name.endsWith('.msh')){
        for(const child of unpack(wasm.children(await this.read(name),0),row))
          await collect(owner,child.name,new Float32Array(this.compose(pose,child.pose)),depth+1)
        return
      }
      let parts=meshes.get(name)
      if(!parts){
        parts=unpack(wasm.mesh(await this.read(name)),({vertices,indices,shader})=>({vertices,indices,shader}))
        for(const part of parts){
          bytes+=part.vertices.byteLength+part.indices.byteLength
          part.texture=await material(part.shader)
        }
        meshes.set(name,parts)
      }
      models.push({poses:pose,parts,owner})
    }
    for(const [i,[owner,entry]] of entries.entries()){
      signal.throwIfAborted()
      if(i%10===0)report('Reading snapshot objects '+i+' / '+entries.length)
      try{
        let key=entry.asset,portal='-',visual='-'
        for(let depth=0;key&&depth<12;depth++){
          const [base,p,v]=wasm.object_links(await this.read(key))
          if(portal==='-')portal=p
          if(visual==='-')visual=v
          if(portal!=='-'&&(portal||visual!=='-'))break
          key=base
        }
        await collect(owner,portal&&portal!=='-'?portal:visual,new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0]))
      }catch{skipped++}
    }
    signal.throwIfAborted()
    const region=buildRegion({images,models,heights,origin,ground,baked},cx,cz,
      (district?'Game scene':'Static snapshot')+' · '+skipped+' skipped',error)
    const originals:Placement[]=[]
    for(const [snapshotId,{asset,position,q}] of entries){
      const model=region.components.get(snapshotId)??new T.Group()
      const r=new T.Euler().setFromQuaternion(q),deg=180/Math.PI
      originals.push({id:'ws-'+snapshotId,snapshotId,model,asset,
        name:(model.children.length?'':'[No mesh] ')+asset.split('/').pop()!.replace(/^shared_/,'').replace(/\.iff$/i,'').replaceAll('_',' ').slice(0,240),
        position:[position.x+cx,position.y-region.height,position.z-cz],
        rotation:[r.x*deg,r.y*deg,r.z*deg],scale:[1,1,1]})
    }
    return {...region,snapshotData,snapshotHash,originals,count:originals.length}
  }
}

// Bake the decoder's one-based surface IDs at their native tile periods.
// Plane UVs run south to north, opposite the height grid's row direction.
function bakeSurface(cx:number,cz:number,surface:Uint8Array,periods:Float32Array,tiles:Map<number,Tile>,fallback:Tile):Tile{
  const width=1024,rgba=new Uint8Array(width*width*4)
  const pixel=(v:number,size:number)=>Math.floor((v-Math.floor(v))*size)
  for(let j=0;j<width;j++)for(let i=0;i<width;i++){
    const u=(i+.5)/width,v=1-(j+.5)/width
    const pole=(Math.round(v*128)*129+Math.round(u*128))*4
    const id=surface[pole+3],tile=tiles.get(id)??fallback,period=periods[id-1]||4
    const x=pixel(-(cx+(u*2-1)*radius)/period,tile.width)
    const y=pixel((cz+(v*2-1)*radius)/period,tile.height)
    const from=(y*tile.width+x)*4,to=(j*width+i)*4
    for(let k=0;k<3;k++)rgba[to+k]=tile.rgba[from+k]
    rgba[to+3]=255
  }
  return {width,height:width,rgba}
}

function buildRegion(world:World,x:number,z:number,source:string,detail?:string){
  const group=new T.Group(), cells=Math.sqrt(world.heights.length)-1
  const step=cells===256?2:1
  const grid=new T.PlaneGeometry(radius*2,radius*2,128,128).rotateX(-Math.PI/2)
  const pos=grid.attributes.position
  const at=(a:number,b:number)=>{
    const u=(a+x-world.origin[0])/step+cells/2
    const v=(b+z-world.origin[1])/step+cells/2
    const i=Math.min(Math.floor(u),cells-1),j=Math.min(Math.floor(v),cells-1)
    const line=(row:number)=>{
      const n=row*(cells+1)+i
      return T.MathUtils.lerp(world.heights[n],world.heights[n+1],u-i)
    }
    return T.MathUtils.lerp(line(j),line(j+1),v-j)
  }
  const y=at(0,0)
  for(let i=0;i<pos.count;i++)pos.setY(i,at(pos.getX(i),pos.getZ(i))-y)
  grid.computeVertexNormals()
  const maps=new Map<number,T.DataTexture>()
  function surface(id=0){
    if(!maps.has(id)&&world.images[id-1])maps.set(id,texture(world.images[id-1]))
    return maps.get(id)??null
  }
  const groundMap=surface(world.ground)?.clone()??null
  if(!world.baked)groundMap?.repeat.set(20,20)
  const ground=new T.Mesh(grid,new T.MeshStandardMaterial({map:groundMap,color:groundMap?'white':'#b69e7b'}))
  group.add(ground)
  const shapes=new Map<Part,T.BufferGeometry>()
  const components=new Map<number,T.Group>()
  for(const {parts,poses,owner} of world.models){
    if(owner===undefined||!parts.length)continue
    const component=components.get(owner)??new T.Group()
    components.set(owner,component)
    for(let i=0;i<poses.length;i+=12){
      const instance=new T.Group()
      instance.matrix.fromArray([...poses.slice(i,i+12),0,0,0,1]).transpose()
      instance.matrixAutoUpdate=false
      for(const part of parts){
        if(!shapes.has(part))shapes.set(part,geometry(part))
        instance.add(new T.Mesh(shapes.get(part),new T.MeshStandardMaterial({
          map:surface(part.texture),side:T.DoubleSide,alphaTest:.4
        })))
      }
      component.add(instance)
    }
  }
  return {group,ground,height:y,source,detail,components,east:-x,north:z,dispose(){
    for(const map of maps.values())map.dispose()
    groundMap?.dispose()
    grid.dispose()
    for(const geo of shapes.values())geo.dispose()
    for(const component of [group,...components.values()])component.traverse(m=>{if(m instanceof T.Mesh)m.material.dispose()})
  }}
}
export type Region=Awaited<ReturnType<SceneArchive['load']>>
