import { MeshoptSimplifier } from 'meshoptimizer/simplifier'
import { chunk, floats, form, ints, join, strings } from '../swg'
import { Block } from '../swgImport'

type Level = { id: number, near: number, far: number, path: string }

/** Match the client's id-based pairing and far-distance sort. File order and
 * child ids are not detail numbers. The editor presents the nearest first. */
export function parseDetails(data: Uint8Array): Level[] {
  const dtla = new Block(data).one('DTLA'), version = dtla.text(8,12)
  if (!/^000[1-8]$/.test(version)) throw Error('Unsupported DTLA version '+version)
  const body = dtla.one(version), info = body.one('INFO'), children = body.one('DATA').all('CHLD')
  if (!children.length || children.length > 32 || info.data.length !== 12*children.length)
    throw Error('Invalid static detail list.')
  const names = new Map<number,string>()
  for (const child of children) {
    const id = child.int()
    if (child.data.length > 245 || child.data.indexOf(0,4) !== child.data.length-1)
      throw Error('Invalid static LOD child name.')
    const path = child.text(4,-1).replaceAll('\\','/').toLowerCase()
    if (!/^[\w-][\w./ -]+$/.test(path) || path.includes('..')) throw Error('Invalid static LOD child path.')
    names.set(id,path.startsWith('appearance/') ? path : 'appearance/'+path)
  }
  const levels: Level[] = []
  for (let i=0; i<info.data.length; i+=12) {
    const id=info.int(i), path=names.get(id)
    if (!path) throw Error('Invalid static LOD identifier.')
    names.delete(id)
    levels.push({id,path,near:info.float(i+4),far:info.float(i+8)})
  }
  levels.sort((a,b)=>a.far-b.far || a.near-b.near)
  if (Number(version)<=4) levels.forEach((level,i)=>{level.near=i ? levels[i-1].far : 0})
  return levels
}

// Preserve vertex attributes verbatim when compacting the subset returned by
// meshoptimizer. Coincident points with different UVs or normals stay distinct.
function readGroup(group: Block) {
  const primitive = group.one('0001'), info = primitive.one('INFO')
  if (group.one('INFO').int()!==1 || info.int()!==9 || info.data[4]!==1)
    throw Error('Generate detail levels from an indexed SWG Tools static mesh.')
  const vtx = primitive.one('VTXA').one('0003'), fmt = vtx.one('INFO'), raw = vtx.one('DATA')
  const flags = fmt.int(), count = fmt.int(4), sets = (flags>>>8)&15, color = !!(flags&8)
  if ((flags & 0xf7)!==5 || count<1 || count>65535 || sets>8) throw Error('Unexpected static LOD vertex layout.')
  let stride = color ? 28 : 24, uv = 0
  for (let i=0; i<sets; i++) {
    const width = ((flags >>> (12+2*i))&3)+1
    if (width===2 && !uv) uv = stride
    stride += width*4
  }
  const index = primitive.one('INDX'), n = index.int()
  if (raw.data.length !== stride*count || n<3 || n>1500000 || n%3 || index.data.length!==4+n*2)
    throw Error('Invalid static LOD buffer size.')
  const positions = new Float32Array(count*3)
  const weights = [.5,.5,.5,...(uv ? [1,1] : []),...(color ? [.25,.25,.25,.25] : [])]
  const attrs = new Float32Array(count*weights.length)
  for (let v=0; v<count; v++) {
    const start = v*stride, at = v*weights.length
    for (let k=0; k<3; k++) {
      positions[v*3+k]=raw.float(start+4*k)
      attrs[at+k]=raw.float(start+12+4*k)
    }
    if (uv) {
      attrs[at+3]=raw.float(start+uv)
      attrs[at+4]=raw.float(start+uv+4)
    }
    if (color) for (let k=0; k<4; k++) attrs[at+weights.length-4+k]=raw.data[start+24+k]/255
  }
  const indices = new Uint32Array(n)
  for (let i=0; i<n; i++) {
    indices[i]=index.view.getUint16(4+2*i,true)
    if (indices[i]>=count) throw Error('Invalid static LOD vertex index.')
  }
  // Unindexed GLB exports use a fresh vertex for every triangle corner.
  // Reconnect exact records for simplification only, never edit the source.
  if (n===count && n>24) {
    const seen = new Map<string,number>()
    for (let i=0; i<n; i++) {
      const index=indices[i], offset=index*stride
      const key=String.fromCharCode(...raw.data.subarray(offset,offset+stride))
      const first=seen.get(key)
      if (first===undefined) seen.set(key,index)
      else indices[i]=first
    }
  }
  const name = group.one('NAME').data
  return {group,name,indices,positions,attrs,weights,flags,raw:raw.data,stride,info:info.data}
}

function reduce(source: ReturnType<typeof readGroup>, level: number, multiple: boolean) {
  const {indices,positions,attrs,weights,flags,raw,stride,info,name} = source
  const keep = {body:source.group.data, triangles:indices.length/3}
  // Keep small details (e.g. a sight or antenna) and lock the perimeter where
  // adjacent materials could otherwise open cracks by simplifying differently.
  const target = Math.max(8,Math.ceil(keep.triangles/2**level))*3
  if (target>=indices.length) return keep
  const [next] = MeshoptSimplifier.simplifyWithAttributes(indices,positions,3,attrs,weights.length,weights,null,
    target,Math.min(.1*level,.5),multiple ? ['LockBorder','PreserveFolds'] : ['PreserveFolds'])
  if (!next.length || next.length>=indices.length) return keep
  const [map, count] = MeshoptSimplifier.compactMesh(next)
  const vertices = new Uint8Array(count*stride)
  for (let i=0; i<map.length; i++) {
    if (map[i]!==0xffffffff) vertices.set(raw.subarray(i*stride,(i+1)*stride),map[i]*stride)
  }
  const output = new Uint8Array(next.length*2), view = new DataView(output.buffer)
  for (let i=0; i<next.length; i++) view.setUint16(i*2,next[i],true)
  const vtx = form('VTXA',form('0003',chunk('INFO',ints(flags,count)),chunk('DATA',vertices)))
  const primitive = form('0001',chunk('INFO',info),vtx,chunk('INDX',ints(next.length),output))
  return {body:join(chunk('NAME',name),chunk('INFO',ints(1)),primitive),triangles:next.length/3}
}

function detailFile(appr: Uint8Array, paths: string[], distance: number) {
  // Maya's exporter stores the farthest child first. Keep both halves of
  // every transition equal. The client applies its own crossfade overlap.
  const rows = paths.map((path,i)=>{
    const near = i ? distance*2**(i-1) : 0
    const far = i===paths.length-1 ? Math.max(1000,near*2) : distance*2**i
    return {path:path.slice('appearance/'.length),near,far}
  }).reverse()
  const ranges = rows.map(({near,far},id)=>[ints(id),floats([near,far])]).flat()
  const names = rows.map(({path},id)=>chunk('CHLD',ints(id),strings([path])))
  // The native reader requires each of these forms even when the shape
  // is absent. TEST=0 selects the APPR box as the visibility test volume.
  const shapes = ['RADR','TEST','WRIT'].map(tag=>form(tag,chunk('INFO',ints(0))))
  return form('DTLA',form('0007',appr,chunk('PIVT',new Uint8Array([0])),chunk('INFO',...ranges),form('DATA',...names),...shapes))
}

/** Build from the full-detail MESH/0005 emitted by SWG Tools. Source-preserving
 * edits have their own path and must not regenerate authored distance bands. */
export async function generatedDetails(stem: string, mesh: Uint8Array, levels: number, distance?: number) {
  if (!/^[a-z0-9_]{1,40}$/.test(stem)) throw Error('Choose a valid static asset name.')
  if (!Number.isInteger(levels) || levels<1 || levels>6) throw Error('Choose 1 to 6 static detail levels.')
  if (distance!==undefined && (!Number.isFinite(distance) || distance<=0 || distance>10000))
    throw Error('Choose a positive first LOD distance of at most 10,000 metres.')
  const body = new Block(mesh).one('MESH').one('0005'), appearance = body.one('APPR')
  const appr = form('APPR',appearance.data), sps = body.one('SPS ').one('0001'), count = sps.one('CNT ').int()
  if (count<1 || count>128) throw Error('Expected 1–128 static material groups.')
  const tag = (i:number)=>String(i+1).padStart(4,'0')
  const groups = Array.from({length:count},(_,i)=>readGroup(sps.one(tag(i))))
  const triangles = [groups.reduce((sum,g)=>sum+g.indices.length/3,0)]
  if (triangles[0]>500000) throw Error('Reduce the static mesh to at most 500,000 triangles.')
  const meshes = [mesh]
  if (levels>1) await MeshoptSimplifier.ready
  for (let level=1; level<levels; level++) {
    const reduced = groups.map(group=>reduce(group,level,count>1))
    const total = reduced.reduce((sum,g)=>sum+g.triangles,0)
    if (total>=triangles.at(-1)!) continue
    const output = reduced.map(({body},i)=>form(tag(i),body))
    const primitives = form('SPS ',form('0001',chunk('CNT ',ints(count)),...output))
    meshes.push(form('MESH',form('0005',appr,primitives)))
    triangles.push(total)
  }
  const files: Record<string,Uint8Array> = {}
  if (meshes.length===1) {
    const path='appearance/mesh/'+stem+'.msh'
    files[path]=mesh
    return {files,path,triangles}
  }
  const paths=meshes.map((bytes,i)=>{
    const name='appearance/mesh/'+stem+'_l'+i+'.msh'
    files[name]=bytes
    return name
  })
  const extent=appearance.one('0003').all('EXBX')[0]
  if (!extent) throw Error('Static detail levels require an APPR bounding box.')
  const radius=extent.one('0001').one('EXSP').one('0001').one('SPHR').float(12)
  const path='appearance/lod/'+stem+'.lod'
  files[path]=detailFile(appr,paths,distance ?? Math.max(3,Math.min(100,Math.round(radius*10))))
  return {files,path,triangles}
}
