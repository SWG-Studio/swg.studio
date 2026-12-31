import * as T from 'three/webgpu'
import {join,chunk,form,ints,floats,strings} from './swg'
import {buildTre} from './tre'
import {staticFiles} from './npc/staticWrite'
import type {Region,SceneArchive} from './sceneArchive'
import type {Placement} from './sceneProject'
import {orientation} from './sceneEdit'

const decoder=new TextDecoder('latin1')
function block(data:Uint8Array,at:number,tag:string,isForm=true){
  const size=new DataView(data.buffer,data.byteOffset+at,8).getUint32(4)
  const end=at+8+size,start=at+(isForm?12:8)
  if(end>data.length||start>end||(isForm&&decoder.decode(data.subarray(start-4,start))!==tag)||
    decoder.decode(data.subarray(at,at+4))!==(isForm?'FORM':tag))throw Error('Unsupported SWG block. Expected '+tag+'.')
  return {data:data.subarray(start,end),end}
}

// Preserve original nested cells, template indices, portal CRCs and network IDs.
export type SnapshotRoot={bytes:Uint8Array,asset:string,position:T.Vector3,q:T.Quaternion}
export function snapshot(data:Uint8Array){
  const ws=block(data,0,'WSNP'),version=block(ws.data,0,'0001')
  const nodes=block(version.data,0,'NODS'),table=block(version.data,nodes.end,'OTNL',false)
  const names=decoder.decode(table.data.subarray(4)).split('\0')
  if(ws.end!==data.length||version.end!==ws.data.length||table.end!==version.data.length||
    names.pop()!==''||names.length!==new DataView(table.data.buffer,table.data.byteOffset,4).getUint32(0,true))
    throw Error('Unsupported snapshot structure.')
  const used=new Set<number>()
  const roots=new Map<number,SnapshotRoot>()
  function scan(list:Uint8Array,depth=0){
    if(depth>64)throw Error('Invalid snapshot nesting.')
    for(let i=0;i<list.length;){
      const node=block(list,i,'NODE'),body=block(node.data,0,'0000'),fields=block(body.data,0,'DATA',false)
      if(fields.data.length!==52)throw Error('Expected a 32-bit SWG snapshot.')
      const view=new DataView(fields.data.buffer,fields.data.byteOffset,52)
      const key=view.getInt32(0,true),asset=names[view.getInt32(8,true)]
      if(used.has(key)||!asset||body.end!==node.data.length)
        throw Error('Invalid snapshot node or duplicate network ID.')
      used.add(key)
      if(!depth){
        const f=(offset:number)=>view.getFloat32(offset,true)
        const position=new T.Vector3(f(32),f(36),f(40))
        const q=new T.Quaternion(f(20),-f(24),-f(28),f(16)).normalize()
        roots.set(key,{bytes:list.subarray(i,node.end),asset,position,q})
      }
      scan(body.data.subarray(fields.end),depth+1)
      i=node.end
    }
  }
  scan(nodes.data)
  const added:Uint8Array[]=[],extra:string[]=[]
  let id=1000000000
  const allocate=()=>{
    while(used.has(id))id++
    return id++
  }
  // Each nested NODE starts with two forms and a 52-byte DATA chunk.
  function rekey(bytes:Uint8Array,parent=0){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
    const key=allocate()
    view.setInt32(32,key,true)
    view.setInt32(36,parent,true)
    for(let i=84;i<bytes.length;){
      const child=block(bytes,i,'NODE')
      rekey(bytes.subarray(i,child.end),key)
      i=child.end
    }
  }
  return {
    roots,
    hierarchy(key:number){
      const root=roots.get(key)
      if(!root)throw Error('Select an object first.')
      const children:{depth:number,id:number,parent:number,cell:number,asset:string}[]=[]
      function visit(bytes:Uint8Array,depth:number){
        for(let i=84;i<bytes.length;){
          const child=block(bytes,i,'NODE')
          const view=new DataView(bytes.buffer,bytes.byteOffset+i+32,16)
          children.push({depth,id:view.getInt32(0,true),parent:view.getInt32(4,true),
            cell:view.getInt32(12,true),asset:names[view.getInt32(8,true)]})
          visit(bytes.subarray(i,child.end),depth+1)
          i=child.end
        }
      }
      visit(root.bytes,0)
      return children
    },
    setRadius(key:number,radius:number){
      const root=roots.get(key)
      if(!root||!Number.isFinite(radius)||radius<0||radius>32768)throw Error('Choose a radius from 0 to 32768 meters.')
      root.bytes=Uint8Array.from(root.bytes)
      root.bytes.set(floats([radius]),76)
    },
    edit(key:number,copy:boolean,q:T.Quaternion,p:T.Vector3){
      const root=roots.get(key)
      if(!root||!Number.isFinite(p.lengthSq()))throw Error('Missing or invalid snapshot object.')
      const bytes=Uint8Array.from(root.bytes)
      bytes.set(floats([q.w,q.x,-q.y,-q.z,p.x,p.y,p.z]),48)
      if(copy){
        rekey(bytes)
        added.push(bytes)
      }else root.bytes=bytes
      return new DataView(bytes.buffer).getInt32(32,true)
    },
    add(path:string,q:T.Quaternion,p:T.Vector3,key=allocate()){
      if(used.has(key))throw Error('Duplicate object ID.')
      used.add(key)
      if(!Number.isFinite(p.lengthSq()))throw Error('Invalid world coordinates.')
      let index=names.indexOf(path)
      if(index<0){index=names.push(path)-1;extra.push(path)}
      const fields=chunk('DATA',ints(key,0,index,0),floats([q.w,q.x,-q.y,-q.z,p.x,p.y,p.z,128]),ints(0))
      added.push(form('NODE',form('0000',fields)))
      return key
    },
    finish(){
      const size=Array.from(roots.values()).reduce((n,r)=>n+r.bytes.length,0)
      const original=new Uint8Array(size)
      let offset=0
      for(const root of roots.values()){
        original.set(root.bytes,offset)
        offset+=root.bytes.length
      }
      return form('WSNP',form('0001',form('NODS',original,...added),
        chunk('OTNL',ints(names.length),table.data.subarray(4),extra.length?strings(extra):new Uint8Array())))
    }
  }
}

// Use the mounted client's own static-item defaults and replace its literal appearance.
function template(base:Uint8Array,path:string){
  let replaced=0
  function rewrite(data:Uint8Array,depth=0):Uint8Array{
    if(depth>12)throw Error('Invalid static template.')
    const parts:Uint8Array[]=[]
    for(let i=0;i<data.length;){
      const tag=decoder.decode(data.subarray(i,i+4))
      if(tag==='FORM'){
        const name=decoder.decode(data.subarray(i+8,i+12)),body=block(data,i,name)
        parts.push(form(name,rewrite(body.data,depth+1)))
        i=body.end
      }else{
        const item=block(data,i,tag,false)
        if(tag==='XXXX'&&decoder.decode(item.data.subarray(0,20))==='appearanceFilename\0\x01'){
          replaced++
          parts.push(chunk(tag,item.data.subarray(0,20),strings([path])))
        }else parts.push(data.subarray(i,item.end))
        i=item.end
      }
    }
    return join(...parts)
  }
  const result=rewrite(base)
  if(replaced!==1)throw Error('Incompatible static item template.')
  return result
}

export async function exportScene(archive:SceneArchive,region:Region,planet:string,objects:Placement[],format:string){
  const name=planet.toLowerCase()+'.ws',path='snapshot/'+name
  const files:Record<string,Uint8Array>={},cache=new Map<string,string>()
  const scene=snapshot(region.snapshotData)
  const originals=new Map(region.originals.map(o=>[o.id,o]))
  const remaining=new Set(objects.map(o=>o.id))
  const deleted=region.originals.filter(o=>!remaining.has(o.id))
  let modified=0,copies=0
  let base:Uint8Array|undefined,total=0
  const prefix='swgs_'+crypto.randomUUID().slice(0,8)+'_'
  for(const o of objects){
    const [e,y,n]=o.position,q=orientation(o.rotation)
    const p=new T.Vector3(region.east+e,region.height+y,region.north+n)
    if(o.snapshotId!==undefined){
      const original=originals.get('ws-'+o.snapshotId)
      if(!original||original.asset!==o.asset)throw Error('Snapshot reference mismatch.')
      const copy=o.id!==original.id
      if(copy||o.position.some((v,i)=>v!==original.position[i])||o.rotation.some((v,i)=>v!==original.rotation[i])){
        scene.edit(o.snapshotId,copy,q,p)
        if(copy)copies++
        else modified++
      }
      continue
    }
    let asset=o.asset
    if(/^object\/(?:[\w-]+\/)+shared_[\w.-]+\.iff$/.test(asset)&&o.scale.every(v=>v===1)){
      const pivot=o.model.children[0].position.clone().applyQuaternion(q)
      p.add(new T.Vector3(-pivot.x,pivot.y,pivot.z))
    }else{
      if(format!=='tre')throw Error(o.name+' needs a TRE patch. A standalone .ws requires unscaled shared object templates.')
      const key=JSON.stringify([asset,o.scale])
      if(!cache.has(key)){
        base??=await archive.read('object/static/item/shared_item_carbine_elite.iff')
        const stem=prefix+cache.size,reference='object/static/structure/shared_'+stem+'.iff'
        const root=new T.Group()
        root.scale.fromArray(o.scale)
        root.add(o.model.clone())
        const generated=await staticFiles({root,entries:[],original:new Map()},{items:{}},stem,{attachments:'none'})
        total+=Object.values(generated).reduce((sum,v)=>sum+v.length,0)
        if(total>128*1024*1024)throw Error('Generated props exceed 128 MB. Reduce the scene or texture sizes.')
        Object.assign(files,generated)
        files[reference]=template(base,'appearance/mesh/'+stem+'.msh')
        cache.set(key,reference)
      }
      asset=cache.get(key)!
    }
    scene.add(asset,q,p)
  }
  for(const o of deleted)scene.roots.delete(o.snapshotId!)
  const bytes=scene.finish()
  files[path]=bytes
  const tre=format==='tre'
  const blob=tre?(await buildTre(files)).blob:new Blob([bytes as Uint8Array<ArrayBuffer>])
  return {blob,filename:tre?'studio_'+planet.toLowerCase()+'.tre':name,path,placements:objects.length,staticProps:cache.size,modified,copies,deleted:deleted.length}
}
