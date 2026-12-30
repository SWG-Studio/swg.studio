import * as T from 'three/webgpu'
import {join,chunk,form,ints,floats,strings} from './swg'
import {buildTre} from './tre'
import {staticFiles} from './npc/staticWrite'
import type {SceneArchive,Region} from './sceneArchive'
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
function snapshot(data:Uint8Array){
  const ws=block(data,0,'WSNP'),version=block(ws.data,0,'0001')
  const nodes=block(version.data,0,'NODS'),table=block(version.data,nodes.end,'OTNL',false)
  const names=decoder.decode(table.data.subarray(4)).split('\0')
  if(ws.end!==data.length||version.end!==ws.data.length||table.end!==version.data.length||
    names.pop()!==''||names.length!==new DataView(table.data.buffer,table.data.byteOffset,4).getUint32(0,true))
    throw Error('Unsupported snapshot structure.')
  const used=new Set<number>()
  function scan(list:Uint8Array,depth=0){
    if(depth>64)throw Error('Invalid snapshot nesting.')
    for(let i=0;i<list.length;){
      const node=block(list,i,'NODE'),body=block(node.data,0,'0000'),fields=block(body.data,0,'DATA',false)
      if(fields.data.length!==52)throw Error('Expected a 32-bit SWG snapshot.')
      used.add(new DataView(fields.data.buffer,fields.data.byteOffset,4).getInt32(0,true))
      scan(body.data.subarray(fields.end),depth+1)
      i=node.end
    }
  }
  scan(nodes.data)
  const added:Uint8Array[]=[],extra:string[]=[]
  let id=1000000000
  return {
    add(path:string,q:T.Quaternion,p:T.Vector3){
      if(!Number.isFinite(p.lengthSq()))throw Error('Invalid world coordinates.')
      let index=names.indexOf(path)
      if(index<0){index=names.push(path)-1;extra.push(path)}
      while(used.has(id))id++
      const fields=chunk('DATA',ints(id++,0,index,0),floats([q.w,q.x,-q.y,-q.z,p.x,p.y,p.z,128]),ints(0))
      added.push(form('NODE',form('0000',fields)))
    },
    finish(){
      return form('WSNP',form('0001',form('NODS',nodes.data,...added),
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
  const scene=snapshot(await archive.read(path))
  let base:Uint8Array|undefined,total=0
  const prefix='swgs_'+crypto.randomUUID().slice(0,8)+'_'
  for(const o of objects){
    const [e,y,n]=o.position,q=orientation(o.rotation)
    const p=new T.Vector3(region.east+e,region.height+y,region.north+n)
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
  const bytes=scene.finish()
  files[path]=bytes
  const tre=format==='tre'
  const blob=tre?(await buildTre(files)).blob:new Blob([bytes as Uint8Array<ArrayBuffer>])
  return {blob,filename:tre?'studio_'+planet.toLowerCase()+'.tre':name,path,placements:objects.length,staticProps:cache.size}
}
