import {mediaFields,updateMedia} from './mediaFields'
import {Cursor,one,parseIff,requireData,type IffNode} from './iff'
import {readHierarchy,readTable} from './machine'

export type Kind='line'|'string'|'localized'|'color'|'float'|'int'|'byte'|'short'|'flag'|'source'|'attribute'|'legacy'
export type Field={label:string,kind:Kind,value:string,offset:number,length:number,sizes:number[]}
export type Schema={title:string,fields:Field[],chunks:{name:string,node:IffNode}[]}

function localized(data:Uint8Array):Schema {
  const c=new Cursor(data)
  requireData(c.i32()===0xabcd && c.u8()<=1,'Unsupported STF version.')
  c.i32()
  const count=c.i32(),records=new Map<number,Field>()
  requireData(count>=0&&count<=100000)
  const utf=new TextDecoder('utf-16le',{fatal:true,ignoreBOM:true})
  for(let i=0;i<count;i++){
    const id=c.i32()
    c.i32() // Retain the source-language CRC used by translation tools.
    const offset=c.offset,length=c.i32()*2,start=c.take(length)
    requireData(!records.has(id))
    records.set(id,{label:'#'+id,kind:'localized',value:utf.decode(data.subarray(start,start+length)),offset,length:length+4,sizes:[]})
  }
  for(let i=0;i<count;i++){
    const id=c.i32(),length=c.i32(),start=c.take(length)
    const field=records.get(id)
    requireData(field)
    field.label=new TextDecoder().decode(data.subarray(start,start+length))+' · '+id
  }
  c.done()
  return {title:'String table',fields:[...records.values()],chunks:[]}
}

// SWG UI includes can contain multiple top-level elements. Read their
// quoted attributes without executing markup or fetching any resources.
function markup(data:Uint8Array):Schema|undefined {
  if(data.length>8388608)return
  let text:string,legacy=false
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)}
  catch{text=new TextDecoder('windows-1252').decode(data);legacy=true}
  if(!text.trimStart().startsWith('<'))return
  const fields:Field[]=[],encoder=new TextEncoder()
  const tags=/<!--[\s\S]*?-->|<([A-Za-z_][\w.:-]*)(?:[^"'<>]|"[^"]*"|'[^']*')*>/g
  let before=0,bytes=0
  for(const match of text.matchAll(tags)){
    if(!match[1])continue
    for(const prop of match[0].matchAll(/([\w.:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)){
      const value=prop[3]??prop[4]
      if(legacy && /[^\x20-\x7e]/.test(value))continue
      const index=match.index+prop.index+prop[0].length-1-value.length
      bytes+=legacy?index-before:encoder.encode(text.slice(before,index)).length
      before=index
      fields.push({label:match[1]+' · '+prop[1],kind:legacy?'legacy':'attribute',value,offset:bytes,length:encoder.encode(value).length,sizes:[]})
      requireData(fields.length<=200000)
    }
  }
  if(fields.length)return {title:'Markup attributes',fields,chunks:[]}
}

export function inspectFields(data:Uint8Array):Schema|undefined {
  const magic=new TextDecoder().decode(data.subarray(0,4))
  if(data[0]===205 && data[1]===171)return localized(data)
  const fields:Field[]=[],chunks:Schema['chunks']=[]
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength)
  if(magic==='RIFF' && new TextDecoder().decode(data.subarray(8,16))==='PAL data'){
    const count=view.getUint16(22,true)
    requireData(24+count*4<=data.length)
    for(let i=0;i<count;i++){
      const offset=24+i*4
      fields.push({label:'Color '+i,kind:'color',value:'#'+(view.getUint32(offset)>>>8).toString(16).padStart(6,'0'),offset,length:3,sizes:[]})
    }
    return {title:'Palette',fields,chunks}
  }
  if(magic!=='FORM'){
    if(magic.trimStart().startsWith('<')||!magic.trim()){
      const xml=markup(data)
      if(xml)return xml
    }
    return mediaFields(data)
  }
  const root=parseIff(data,true)
  function reader(n:IffNode,label:string){
    const c=new Cursor(n.bytes)
    function field(name:string,kind:Kind='string'){
      const pos=c.offset
      const value=kind==='string'?c.string():kind==='float'?c.float():kind==='int'?c.i32():kind==='short'?c.u16():c.u8()
      requireData(fields.length<(root.tag==='DTII'?500000:150000),'This file exceeds the field editing limit.')
      fields.push({label:label+' · '+name,kind,value:String(value),offset:n.start+pos,length:c.offset-pos,sizes:[...n.parents,n.start-4]})
      return String(value)
    }
    return {c,field}
  }
  function table(){
    const version=one(root,'0001'),cols=new Cursor(one(version,'COLS').bytes),types=new Cursor(one(version,'TYPE').bytes)
    const count=cols.i32()
    requireData(count>0 && count<=2048)
    const columns=Array.from({length:count},()=>({name:cols.string(),kind:types.string()[0]?.toLowerCase()}))
    cols.done();types.done()
    const {c,field}=reader(one(version,'ROWS'),'Row')
    const rows=c.i32()
    requireData(rows>=0 && rows*count<=500000)
    for(let i=1;i<=rows;i++)for(const column of columns){
      const t=column.kind
      requireData(!!t && 'ifshpebvz'.includes(t),'Unsupported data table column '+t)
      field(i+' · '+column.name+' ('+t+')',t==='s'||t==='p'?'string':t==='f'?'float':'int')
    }
    c.done()
  }
  function visit(n:IffNode,path:string,container:string,context:string){
    const label=path+'/'+n.tag
    if(n.children.length){
      const title=n.children.find(x=>x.tag==='INFO')
      if(title && ['STAT','ANIM'].includes(n.tag))context=(n.tag==='STAT'?context+'/':'')+new Cursor(title.bytes).string()
      for(const child of n.children)visit(child,label,n.tag==='0000'||n.tag==='0001'||n.tag==='0002'||n.tag==='0003'?container:n.tag,context)
      return
    }
    if(!n.bytes.length)return
    chunks.push({name:label+' @'+n.start,node:n})
    const {c,field}=reader(n,context||label)
    const tag=n.tag
    if(root.tag==='DTII')return
    if(root.tag==='ASHT'){
      if(tag==='INFO'&&container==='STAT'){c.string();field('Loop')}
      if(tag==='ACTN'){
        const action=c.string()
        field(action+' · Action');field(action+' · Hide held item','flag');field(action+' · Additive','flag')
      }
      if(tag==='LINK'){
        const dest:string[]=[]
        for(let i=c.u16();i>0;i--)dest.push(c.string())
        const target=dest.join('/')
        field(target+' · Play transition','flag')
        field(target+' · Transition')
      }
    }else if(root.tag==='LATT'){
      if(tag==='INFO'){
        if(container==='LATT')field('Hierarchy')
        if(container==='PXAT')field('Clip')
        if(container==='SSAT')field('Selector')
        if(container==='TSCL')field('Time scale','float')
        if(container==='PBAT')field('Primary component','flag')
        if(container==='AGAT'){field('Minimum delay','float');field('Maximum delay','float')}
      }
      if(tag==='ACTN')for(let i=c.u16();i>0;i--){const name=field('Generated action');field(name+' · Weight','float')}
      if(tag==='VAL ')for(let i=c.u16();i>0;i--){const name=field('Selector value');field(name+' · Choice','short')}
      if(tag==='DFLT')field('Default choice','short')
      if(tag==='PPTR'||tag==='PUNF')for(const name of tag==='PPTR'?['Movement priority','Transform mask','Inside priority','Outside priority']:['Movement priority','Joint priority'])field(name)
    }else if(root.tag==='APRM' && tag==='INFO'){
      while(c.left())field(c.string()+' · Priority','short')
    }else if(root.tag==='XFMS' && tag==='INGR'){
      for(let i=c.u16();i>0;i--)field('Mask joint '+i)
    }else if(root.tag==='SMAT' && tag==='LATX'){
      for(let i=c.u16();i>0;i--){field('Controller skeleton');field('Logical animation table')}
    }else if(root.tag==='SMAT' && tag==='SKTI'){
      while(c.left()){field('Skeleton');field('Attachment joint')}
    }else if(root.tag==='SLOD' || root.tag==='SKTM'){
      if(tag==='NAME')while(c.left())field('Joint name '+c.offset)
      if(tag==='BPTR')while(c.left())field('Joint '+Math.floor(c.offset/12)+' · '+'XYZ'[c.offset/4%3],'float')
    }else if(container==='DTLA' && tag==='INFO' && c.left()%12===0){
      while(c.left()){const level=c.i32();field('LOD '+level+' near','float');field('LOD '+level+' far','float')}
    }else if(container==='DATA' && tag==='CHLD' && root.tag==='DTLA'){
      const level=c.i32();field('LOD '+level+' appearance')
    }else if(tag==='PART' && root.tag==='CMPA'){
      field('Component')
      if(c.left()===48)for(let i=0;i<12;i++)field('Transform '+Math.floor(i/4)+','+i%4,'float')
    }else if(tag==='NODE' && root.tag==='INLY'){
      field('Object template');field('Cell')
      if(c.left()===48)for(let i=0;i<12;i++)field('Transform '+Math.floor(i/4)+','+i%4,'float')
    }else if(tag==='SPHR' && c.left()===16){
      for(const name of ['Center X','Center Y','Center Z','Radius'])field(name,'float')
    }else if(tag==='BOX ' && c.left()===24){
      for(const side of ['Minimum','Maximum'])for(const axis of 'XYZ')field(side+' '+axis,'float')
    }else if(root.tag==='STAT' && tag==='0000'){
      if(container==='INFO' && c.left()===4)field('Map width','float')
      if(container==='AMBI' && c.left()===16)for(const axis of 'ARGB')field('Ambient '+axis,'float')
      if(container==='CLEA' && c.left()===12)for(const axis of 'RGB')field('Clear '+axis,'float')
      if(container==='SKYB' && c.left()>1){c.u8();field('Skybox')}
      if(container==='ENVI')field('Environment')
    }else if(['Sequence','PTAT'].includes(root.tag) && container==='IHDR' && tag==='DATA' && c.left()>4){
      c.take(4);field('Layer name')
    }else if(['Sequence','PTAT'].includes(root.tag) && container==='BREC' && tag==='DATA' && c.left()===24){
      for(const axis of ['X0','Z0','X1','Z1'])field('Boundary '+axis,'float')
      c.take(4);field('Feather distance','float')
    }else if(root.tag==='PSHP' && tag==='PSRC' && n.bytes.at(-1)===0){
      const source=new TextDecoder('utf-8',{fatal:true}).decode(n.bytes.subarray(0,-1))
      fields.push({label:'Shader source · compiled PEXE stays unchanged',kind:'source',value:source,offset:n.start,length:n.bytes.length,sizes:[...n.parents,n.start-4]})
    }else if(['Sequence','PTAT'].includes(root.tag) && ['SFAM','FFAM','RFAM'].includes(tag) && c.left()>4){
      const id=c.i32()
      field('Family '+id+' name')
      if(tag==='SFAM')field('Surface shader')
    }else if(tag==='MATL' && c.left()===68 && ['SSHT','CSHD'].includes(root.tag)){
      for(const property of ['Ambient','Diffuse','Emissive','Specular'])for(const channel of 'ARGB')field(property+' '+channel,'float')
      field('Specular power','float')
    }else if(root.tag==='FOOT' && tag==='INFO' && c.left()===24){
      c.take(8)
      field('Pivot X','int');field('Pivot Z','int')
      field('Hard reservation tolerance','float');field('Structure reservation tolerance','float')
    }else if(root.tag==='FOOT' && tag==='DATA' && c.left()===16){
      for(const axis of ['X0','Z0','X1','Z1'])field('Test rectangle '+axis,'int')
    }else if(root.tag==='FOOT' && tag==='PRNT'){
      let row=0
      while(c.left())field('Footprint row '+(++row))
    }else if((root.tag==='CKAT'||root.tag==='KFAT') && tag==='INFO' && container===root.tag){
      field('Frames per second','float')
    }else if((root.tag==='CKAT'||root.tag==='KFAT') && tag==='LOCT'){
      field('Recorded speed','float')
    }else if(root.tag==='FLOR' && tag==='VERT' && c.left()>=4 && c.view.getInt32(0,true)*12===c.left()-4){
      const count=c.i32()
      for(let i=0;i<count;i++)for(const axis of 'XYZ')field('Vertex '+i+' '+axis,'float')
    }else if(root.tag==='LSAT' && ['LGTH','WDTH','OPEN','CLOS'].includes(tag) && c.left()===4){
      field(({LGTH:'Blade length',WDTH:'Blade width',OPEN:'Open',CLOS:'Close'} as Record<string,string>)[tag],'float')
    }else if(['QUAD','SPRT'].includes(root.tag) && c.left()>=33 && tag==='0000'){
      for(const name of ['Center X','Center Y','Center Z','Radius','Alpha','Red','Green','Blue'])field(name,'float')
      field('Shader')
    }else if(root.tag==='CLDF' && tag==='CNCF' && c.left()===16){
      for(const key of ['Clear flora X','Clear flora Y','Clear flora Z','Clear flora radius'])field(key,'float')
    }else if(root.tag==='CLDF' && tag==='CSSI' && c.left()>=5){
      const name=c.string()
      if(c.left()===4)field('Customization '+name,'int')
    }else if(root.tag==='EFCT' && tag==='DATA' && /\/PASS\/(0000|0002|0005)$/.test(path) && c.left()>=12){
      c.take(path.endsWith('0000')?2:path.endsWith('0002')?4:3)
      field('Dither','flag');field('Depth test','flag');field('Write depth','flag')
      c.take(1);field('Alpha blending','flag')
      c.take(3);field('Alpha test','flag')
    }else if(root.tag==='CLDF' && tag==='LOBJ' && c.left()>=73){
      field('Light type','int')
      field('Light appearance')
      if(c.left()===68){
        for(const key of ['Start red','Start green','Start blue','End red','End green','End blue','Start range','End range','Start time','End time','Constant attenuation','Linear attenuation','Quadratic attenuation'])field(key,'float')
        field('Light flags','int')
        for(const axis of 'XYZ')field('Light position '+axis,'float')
      }
    }else if(root.tag==='CLEF' && tag==='CAMS' && c.left()===16){
      for(const key of ['Shake magnitude (m)','Frequency (Hz)','Duration (s)','Falloff radius'])field(key,'float')
    }else if(root.tag==='EFCT' && tag==='SCAP' && c.left()%4===0){
      while(c.left())field('Shader capability '+(1+c.offset/4),'int')
    }else if(root.tag==='PBSC' && tag==='STRN'){
      while(c.left()>=5){
        const key=String.fromCharCode(...c.bytes.slice(c.offset,c.offset+4).reverse())
        c.take(4)
        field('Playback variable '+key)
      }
    }else if(root.tag==='PBSC' && ['FLOT','INT '].includes(tag) && c.left()%8===0){
      while(c.left()){const key=String.fromCharCode(...c.bytes.slice(c.offset,c.offset+4).reverse());c.take(4);field(key,tag==='FLOT'?'float':'int')}
    }else if(container==='TFNS' && c.left()%8===0){
      while(c.left()){
        const name=String.fromCharCode(...c.bytes.slice(c.offset,c.offset+4).reverse()).trim()
        c.take(4)
        for(const channel of 'BGRA')field(name+' · '+channel,'byte')
      }
    }else if(container==='TFAC' && tag==='PAL '){
      const variable=c.string()
      c.take(5);field(variable+' · Palette');field(variable+' · Default index','int')
    }else if(tag==='XXXX' && /^S[A-Z]OT$/.test(root.tag)){
      const key=c.string()
      if(c.left()>1 && c.u8()===1 && ['appearanceFilename','clientDataFile','portalLayoutFilename','slotDescriptorFilename','arrangementDescriptorFilename'].includes(key))field(key)
    }else if((root.tag==='CKAT'||root.tag==='KFAT') && tag==='MESG'){
      const count=c.u16(),name=field('Message name')
      for(let i=0;i<count;i++)field(name+' · Frame '+(i+1),'short')
    }else if(tag==='NAME'||tag==='MSGN'||tag==='SKTM'||tag==='MESH'||tag==='CHLD'||tag==='DATA'||tag==='INFO'){
      // Only treat a whole terminated path sequence as editable strings.
      // Other binary records are exposed as explicitly typed fields below.
      if(n.bytes.length<=16384 && n.bytes.at(-1)===0 && n.bytes.every(x=>x===0||(x>=32&&x<=126))){
        const text=new TextDecoder().decode(n.bytes)
        if(/^[\w .+\\/-]+\.\w{2,12}\0/.test(text))while(c.left())field('Reference')
      }
    }
    // Embedded native paths in effect, terrain, sound and portal records
    // are null terminated but may sit after binary fields in the same chunk.
    if(!c.offset && n.bytes.length<=1048576 && ['Sequence','FOOT','BTRT','CLEF','SD2D','SD3D','PRTO','PEFT','PTAT','LEFX','SWSH','EFCT','LSAT','PLNT','MKAT','PBSC','WSNP','CLDF','APT ','SSHT','CSHD'].includes(root.tag)){
      const text=new TextDecoder('latin1').decode(n.bytes)
      const re=/(?:music|shader|texture|appearance|effect|object|sound|sample|vertex_program|pixel_program|palette|abstract|clientdata|terrain|datatables)[\\/][a-zA-Z0-9_+. \\/-]{1,240}\.[\w]{1,8}\0/gi
      for(const match of text.matchAll(re)){
        c.offset=match.index
        field('Resource')
      }
    }
  }
  if(root.tag==='DTII' && root.children[0]?.tag==='0001')table()
  visit(root,'','','')
  if(!fields.length&&['SLOD','SKTM'].includes(root.tag)&&chunks.some(c=>c.name.includes('/SKTM/'))&&
    chunks.every(({node})=>node.tag==='INFO'&&(node.bytes.length===2||node.bytes.every(b=>b===0)))){
    return {title:'Empty skeleton · no joints to edit',fields,chunks:[]}
  }
  return {title:root.tag==='DTII'?'Data table':root.tag==='LATT'?'Animation table':root.tag==='ASHT'?'State hierarchy':root.tag+' fields',fields,chunks}
}

export function scalar(node:IffNode,offset:number,kind:Kind):Field {
  const c=new Cursor(node.bytes)
  c.take(offset)
  requireData(['int','byte','float','short'].includes(kind))
  const value=kind==='int'?c.i32():kind==='float'?c.float():kind==='short'?c.u16():c.u8()
  return {label:kind+' at '+offset,kind,value:String(value),offset:node.start+offset,length:c.offset-offset,sizes:[]}
}

export function updateField(data:Uint8Array,field:Field,value:string) {
  const {kind,offset,length,sizes}=field
  if(value===field.value)return data
  const media=updateMedia(data,field,value)
  if(media)return media
  if(field.label.includes('Footprint row'))requireData(value.length===field.value.length && /^[HhFf.]+$/.test(value),'Keep the row width and use only F, H or dots.')
  if(field.label.endsWith('Frames per second'))requireData(+value>0 && +value<=240,'Frame rate must be greater than 0 and at most 240.')
  if(field.label.endsWith('Recorded speed'))requireData(+value>=0,'Speed cannot be negative.')
  if(field.label.endsWith(' · Clip'))requireData(/^[\w./ -]+\.ans$/i.test(value),'Use a relative ANS path.')
  if(field.label.endsWith('Time scale'))requireData(+value>0 && +value<=100,'Choose a positive time scale up to 100.')
  requireData(!value.includes('\0'),'Embedded nulls are not supported.')
  let encoded:Uint8Array
  if(kind==='line'){
    if(field.label==='Shader include')requireData(/^[\w./ -]+$/.test(value)&&!value.startsWith('/')&&!value.split('/').includes('..'),'Use a relative shader path.')
    requireData(!/[\r\n]/.test(value),'Keep this parameter on a single line.')
    encoded=new TextEncoder().encode(value)
  }else if(kind==='localized'){
    encoded=new Uint8Array(4+value.length*2)
    const v=new DataView(encoded.buffer)
    v.setUint32(0,value.length,true)
    for(let i=0;i<value.length;i++)v.setUint16(4+2*i,value.charCodeAt(i),true)
  }else if(kind==='attribute'||kind==='legacy'){
    if(kind==='legacy')requireData(/^[\x20-\x7e]*$/.test(value),'Use ASCII for this legacy file.')
    requireData(!/["'<>\r\n]/.test(value)&&!/&(?!(?:\w+|#\d+|#x[\da-f]+);)/i.test(value),'Use XML entities for special characters.')
    encoded=new TextEncoder().encode(value)
  }else if(kind==='source'){
    encoded=new TextEncoder().encode(value+'\0')
  }else if(kind==='string'){
    requireData(/^[\x20-\x7e]*$/.test(value)&&value.length<=1023,'Use a printable game string of at most 1,023 characters.')
    requireData(!/(?:^|[\\/])\.\.(?:[\\/]|$)|^[\\/]|:/.test(value)||!/\.[a-z0-9]+$/i.test(value),'Use a relative game path.')
    encoded=new TextEncoder().encode(value+'\0')
  }else if(kind==='color'){
    requireData(/^#[0-9a-f]{6}$/i.test(value))
    encoded=new Uint8Array([1,3,5].map(i=>parseInt(value.slice(i,i+2),16)))
  }else{
    const n=Number(value)
    requireData(!!value.trim()&&Number.isFinite(Math.fround(n)),'Enter a finite number.')
    encoded=new Uint8Array(length)
    const v=new DataView(encoded.buffer)
    if(kind==='float')v.setFloat32(0,n,true)
    else{
      requireData(Number.isInteger(n) && n>=(kind==='int'?-2147483648:0) &&
        n<=(kind==='int'?2147483647:kind==='short'?65535:kind==='flag'?1:255),'Number outside this field’s range.')
      if(kind==='int')v.setInt32(0,n,true)
      else if(kind==='short')v.setUint16(0,n,true)
      else v.setUint8(0,n)
    }
  }
  const delta=encoded.length-length
  const next=new Uint8Array(data.length+delta)
  next.set(data.subarray(0,offset));next.set(encoded,offset);next.set(data.subarray(offset+length),offset+encoded.length)
  const v=new DataView(next.buffer)
  for(const size of sizes)v.setUint32(size,v.getUint32(size)+delta)
  const root=new TextDecoder().decode(next.subarray(8,12))
  if(root==='ASHT')readHierarchy(next)
  if(root==='LATT')readTable('',next)
  requireData(inspectFields(next),'File structure changed unexpectedly.')
  return next
}
