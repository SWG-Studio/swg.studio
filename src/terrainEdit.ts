import {chunk,floats,form,ints,join,strings} from './swg'

type Block={tag:string,start:number,body:number,end:number}
export type Point=[number,number]
export type Brush={mode:'raise'|'lower'|'smooth'|'flatten'|'paint',radius:number,amount:number,feather:number,family:number}
type Table={label:string,offset:number,level:number,shader:string,enabled:boolean,polygon:Point[]}
type Family={id:number,name:string,color:number[]}
export type Heights=(bytes:Uint8Array,x:number,z:number,radius:number,cells:number)=>Float32Array
export const terrainLimit=16*1024*1024
const text=new TextDecoder('latin1')
const header=(name:string)=>form('IHDR',form('0001',chunk('DATA',ints(1),strings([name]))))
function check(ok:boolean){
  if(!ok)throw Error('Unsupported or damaged SWG procedural terrain.')
}

// Only grow the ancestor sizes of the changed block. Unrelated groups and baked maps stay byte-identical.
export function terrainFile(bytes:Uint8Array){
  check(bytes.length<=terrainLimit)
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  const int=(p:number)=>view.getInt32(p,true)
  const float=(p:number)=>view.getFloat32(p,true)
  const string=(p:number,end:number)=>{
    const stop=bytes.indexOf(0,p)
    check(stop>=p&&stop<end)
    return text.decode(bytes.subarray(p,stop))
  }
  const blocks=(parent:Pick<Block,'body'|'end'>)=>{
    const result:Block[]=[]
    for(let start=parent.body;start<parent.end;){
      check(start+8<=parent.end&&result.length<65536)
      const end=start+8+view.getUint32(start+4)
      const id=text.decode(bytes.subarray(start,start+4))
      const body=start+(id==='FORM'?12:8)
      check(body<=end&&end<=parent.end)
      result.push({tag:id==='FORM'?text.decode(bytes.subarray(start+8,body)):id,start,body,end})
      start=end
    }
    return result
  }
  function child(parent:Block,tag:string){
    const found=blocks(parent).find(b=>b.tag===tag)
    if(!found)throw Error('Missing terrain block '+tag)
    return found
  }
  const root=blocks({body:0,end:bytes.length})[0]
  check(root?.tag==='PTAT'&&root.end===bytes.length)
  const version=blocks(root)[0]
  check(['0014','0015'].includes(version?.tag))
  const data=child(version,'DATA'),gen=child(version,'TGEN'),body=child(gen,'0000'),layers=child(body,'LYRS')
  const widthAt=data.body+string(data.body,data.end).length+1
  check(widthAt+24<data.end)
  const half=float(widthAt)/2
  check(half>=64&&half<=32768)
  const families:Family[]=blocks(child(child(body,'SGRP'),'0006')).filter(b=>b.tag==='SFAM').map(b=>{
    const name=string(b.body+4,b.end),p=b.body+5+name.length
    const rgb=p+string(p,b.end).length+1
    check(rgb+3<=b.end)
    return {id:int(b.body),name,color:Array.from(bytes.subarray(rgb,rgb+3))}
  })
  const globalShader=widthAt+24
  const tables:Table[]=[{label:'Global water',enabled:!!int(widthAt+12),offset:widthAt+16,level:float(widthAt+16),
    shader:string(globalShader,data.end),polygon:[]}]
  const paints:{east:number,north:number,radius:number,family:number}[]=[]
  let edits=0
  function walk(list:Block[],depth=0){
    check(depth<64)
    for(const b of list){
      if(b.tag!=='LAYR')continue
      const parts=blocks(blocks(b)[0])
      walk(parts,depth+1)
      const find=(tag:string)=>parts.find(p=>p.tag===tag)
      const hdr=find('IHDR')
      if(hdr){
        const h=blocks(blocks(hdr)[0])[0]
        if(h?.tag==='DATA'&&string(h.body+4,h.end).startsWith('SWGS ')){
          edits++
          const circle=find('BCIR'),paint=find('ASCN')
          if(circle&&paint){
            const p=child(blocks(circle)[0],'DATA').body
            paints.push({east:float(p),north:float(p+4),radius:float(p+8),family:int(child(blocks(paint)[0],'DATA').body)})
          }
        }
      }
      for(const shape of parts){
        const rect=shape.tag==='BREC'
        if(!rect&&shape.tag!=='BPOL')continue
        const v=blocks(shape)[0]
        if(!(rect?['0003','0004']:['0005','0006','0007']).includes(v.tag))continue
        const d=child(v,'DATA'),p=d.body,count=rect?0:int(p)
        const flag=p+(rect?24:12+count*8),offset=flag+(rect?8:4)
        check(count>=0&&offset+8<d.end)
        if(!int(flag))continue
        const polygon:Point[]=rect?[[float(p),float(p+4)],[float(p+8),float(p+4)],[float(p+8),float(p+12)],[float(p),float(p+12)]]:
          Array.from({length:count},(_,i)=>[float(p+4+i*8),float(p+8+i*8)])
        const shader=string(offset+(!rect&&v.tag!=='0005'?12:8),d.end)
        tables.push({label:'Local '+tables.length+' · '+shader,shader,offset,level:float(offset),polygon,enabled:true})
      }
    }
  }
  walk(blocks(layers))
  function insert(source:Uint8Array,at:number,extra:Uint8Array,parents:Block[]){
    if(source.length+extra.length>terrainLimit)throw Error('Terrain exceeds 16 MB.')
    const out=join(source.subarray(0,at),extra,source.subarray(at))
    const result=new DataView(out.buffer)
    for(const b of parents)result.setUint32(b.start+4,b.end-b.start-8+extra.length)
    return out
  }
  function water(index:number,level:number,enabled?:boolean,shader?:string){
    const table=tables[index]
    if(!table||!Number.isFinite(level)||Math.abs(level)>32768)throw Error('Choose a valid water table and level.')
    const out=Uint8Array.from(bytes)
    out.set(floats([level]),table.offset)
    if(index===0){
      out.set(ints((enabled??table.enabled)?1:0),table.offset-4)
      if(!table.shader&&enabled){
        const name=shader||tables.find(t=>t.shader)?.shader
        if(!name||!/^[a-z0-9_-]{1,100}$/i.test(name))throw Error('Enter an installed water shader name.')
        return insert(out,globalShader,new TextEncoder().encode(name),[root,version,data])
      }
    }
    return out
  }
  function stroke(brush:Brush,points:Point[],sample?:Heights){
    const {mode,radius,amount,feather,family}=brush
    if(!['raise','lower','smooth','flatten','paint'].includes(mode)||!Number.isFinite(radius)||radius<2||radius>512||
      !Number.isFinite(feather)||feather<0||feather>1||!Number.isFinite(amount)||Math.abs(amount)>32768||
      (['raise','lower'].includes(mode)&&amount<=0)||!points.length||points.length>64)
      throw Error('Invalid brush settings or stroke length.')
    if(mode==='paint'&&!families.some(f=>f.id===family))throw Error('Select a terrain shader family.')
    const added:Uint8Array[]=[]
    function stamp(e:number,n:number,r:number,value:number,edge:number){
      const circle=form('BCIR',form('0002',header('Brush'),chunk('DATA',floats([e,n,r]),ints(3),floats([edge]))))
      const effect=mode==='paint'?form('ASCN',form('0001',header('Surface'),chunk('DATA',ints(family,0),floats([1])))):
        form('AHCN',form('0000',header('Height'),chunk('DATA',ints(mode==='flatten'?0:mode==='lower'?2:1),floats([value]))))
      added.push(form('LAYR',form('0003',header('SWGS '+mode),chunk('ADTA',ints(0,0,0),strings([''])),circle,effect)))
    }
    for(const [e,n] of points){
      if(!Number.isFinite(e+n)||Math.max(Math.abs(e),Math.abs(n))>half)throw Error('Brush is outside this planet.')
      if(mode!=='smooth'){stamp(e,n,radius,amount,feather);continue}
      if(!sample||Math.max(Math.abs(e),Math.abs(n))+radius>half)throw Error('Smoothing needs a loaded height sampler and a brush inside the planet.')
      // Fit a low-pass correction to the existing surface, tapering toward the rim.
      const h=sample(bytes,-e,n,radius,6),step=radius/3
      for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++){
        const k=(j+3)*7+3-i
        const mean=(h[k-1]+h[k+1]+h[k-7]+h[k+7])*0.25
        const delta=(mean-h[k])*(1-(i*i+j*j)/9)
        if(Math.abs(delta)>.0001)stamp(e+i*step,n+j*step,step*1.25,delta,1)
      }
    }
    if(!added.length)throw Error('This area is already smooth at the selected radius.')
    return insert(bytes,layers.end,join(...added),[root,version,gen,body,layers])
  }
  return {half,families,tables,paints,edits,stroke,water}
}
export type Terrain=ReturnType<typeof terrainFile>
