import * as T from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { Block } from '../swgImport'
import { trePath } from '../tre'
import { materialInfo } from './appearance'
import { parseDetails } from './detail'
import { diffuseColor } from './nativeShader'
import { appearanceInfo } from './collision'
import { decodeDds } from './dds'
import type { NpcImport, TreLibrary } from './treLibrary'
export { staticFiles } from './staticWrite'

const supported = /^appearance\/[\w./ -]+\.(apt|lod|cmp|msh)$/
const mirror = new T.Matrix4().makeScale(-1, 1, 1)
function reference(data: Block, start = 0, shader = false) {
  const end = data.data.indexOf(0, start)
  if (end <= start || end - start > 240) throw Error('Invalid static appearance name.')
  const path = data.text(start, end).replaceAll('\\','/').toLowerCase()
  if (!/^[\w-][\w./ -]*$/.test(path) || path.includes('..') || (shader && !/^shader\/.+\.sht$/.test(path)))
    throw Error('Invalid static appearance reference.')
  return shader || path.startsWith('appearance/') ? path : 'appearance/' + path
}

// The client stores an affine transform as three rows of four floats.
function matrix(block: Block, i: number) {
  const m = new T.Matrix4()
  for (let j=0; j<12; j++) m.elements[(j%4)*4+(j>>2)] = block.float(i+j*4)
  return m.premultiply(mirror).multiply(mirror)
}

// VTXA stores positions, normals, optional packed ARGB, then up to eight UV
// channels. Tangent sets are four floats and must count towards the stride.
function geometry(primitive: Block, legacy: boolean, wide: boolean, inspect: boolean) {
  const info = primitive.one('INFO')
  if (info.int() !== 9 || (!legacy && info.data[4] !== 1)) throw Error('Expected a static indexed triangle list.')
  const vtx = primitive.one('VTXA'), body = vtx.all('0003')[0] ?? vtx.one('0002')
  const fmt = body.one('INFO'), data = body.one('DATA'), flags = fmt.int(), count = fmt.int(4)
  if ((flags & 0xf7) !== 5 || count < 1 || count > 65535) throw Error('Unsupported SWG vertex format or count.')
  const colored = !!(flags & 8), sets = (flags >> 8) & 15
  if (sets > 8) throw Error('Invalid SWG texture coordinate count.')
  const uvStart = colored ? 28 : 24
  let stride = uvStart
  const channels: number[] = []
  for (let i=0; i<sets; i++) {
    const size = ((flags >>> (12+2*i)) & 3) + 1
    if (size === 2) channels.push(stride)
    stride += size*4
  }
  if (stride*count !== data.data.length) throw Error('Invalid SWG vertex stride.')
  const index = primitive.one('INDX'), offset = legacy ? 0 : 4, bytes = wide || legacy ? 4 : 2
  const length = legacy ? index.data.length / 4 : index.int()
  if (length < 3 || length % 3 || length*bytes+offset !== index.data.length) throw Error('Invalid SWG triangle count.')
  if (inspect) return count
  const g = new T.BufferGeometry(), pos = new Float32Array(3*count), norm = new Float32Array(3*count)
  const colors = colored ? new Float32Array(3*count) : undefined, tint = new T.Color()
  const coords = channels.map(()=>new Float32Array(2*count))
  for (let i=0; i<count; i++) {
    const at = i*stride
    for (let k=0; k<3; k++) {
      const scale = k ? 1 : -1
      pos[i*3+k] = scale*data.float(at+4*k)
      norm[i*3+k] = scale*data.float(at+12+4*k)
    }
    if (colors) tint.setHex(data.int(at+24) & 0xffffff).toArray(colors, i*3)
    channels.forEach((offset,k)=>{
      coords[k][i*2] = data.float(at+offset)
      coords[k][i*2+1] = data.float(at+offset+4)
    })
  }
  g.setAttribute('position',new T.BufferAttribute(pos,3))
  g.setAttribute('normal',new T.BufferAttribute(norm,3))
  if (colors) g.setAttribute('color',new T.BufferAttribute(colors,3))
  coords.forEach((uv,k)=>g.setAttribute(k ? 'uv'+k : 'uv',new T.BufferAttribute(uv,2)))
  const indices = new Uint16Array(length)
  for (let i=0; i<length; i++) {
    const at = offset+i*bytes, n = bytes===2 ? index.view.getUint16(at,true) : index.int(at)
    if (n<0 || n>=count) throw Error('SWG triangle references a missing vertex.')
    indices[i+2-2*(i%3)] = n
  }
  g.setIndex(new T.BufferAttribute(indices,1))
  return g
}

export async function resolveStatic(library: TreLibrary, path: string, inspect: boolean, detail=0) {
  path = path.replaceAll('\\','/').toLowerCase()
  if (!supported.test(path) || path.includes('..')) throw Error('Choose a static MSH, LOD, APT or CMP appearance.')
  const paths = new Set<string>(), warnings = new Set<string>(), active = new Set<string>()
  const shaders = new Map<string,T.MeshStandardMaterial[]>()
  const nativeInfo = new Set<string>()
  let levelCount=1
  let bytes = 0, meshes = 0, vertices = 0, visits = 0
  async function read(name: string) {
    const data = await library.read(name)
    bytes += data.length
    if (bytes > 96*1024*1024) throw Error('Static appearance exceeds 96 MB of decoded data.')
    paths.add(name)
    return new Block(data)
  }
  async function visit(name: string, parent: T.Group, show: boolean) {
    if (!supported.test(name) || !library.has(name)) {
      if (show) throw Error('Missing or unsupported static part ' + name)
      warnings.add('Missing or unsupported static part ' + name)
      return
    }
    if (active.has(name) || active.size >= 16 || ++visits > 2048) throw Error('Cyclic or excessive static appearance dependencies.')
    active.add(name)
    try {
      const file = await read(name)
      if (name.endsWith('.apt')) {
        await visit(reference(file.one('APT ').one('0000').one('NAME')),parent,show)
        return
      }
      const tag = name.endsWith('.lod') ? 'DTLA' : name.endsWith('.cmp') ? 'CMPA' : 'MESH'
      const top = file.one(tag), version = top.text(8,12)
      if (!(tag==='DTLA' ? /^000[1-8]$/ : /^000[3-5]$/).test(version)) throw Error('Unsupported '+tag+' version '+version)
      const body = top.one(version)
      if (!inspect && body.all('APPR').length) {
        try {
          const bytes=body.one('APPR').data
          const info=appearanceInfo(new Uint8Array(bytes.buffer,bytes.byteOffset-12,bytes.length+12))
          nativeInfo.add([name,'Collision '+info.collision+(info.triangles?' ('+info.triangles+' triangles)':''),info.hardpoints.length?'Hardpoints '+info.hardpoints.join(', '):'',info.floor].filter(Boolean).join(' · ').slice(0,2000))
          if (info.floor && library.has(info.floor)) paths.add(info.floor)
        } catch { warnings.add('Unsupported native appearance metadata in '+name) }
      }
      if (show && !inspect) {
        const hpts = body.all('APPR')[0]?.all('0003')[0]?.all('HPTS')[0]?.all('HPNT') ?? []
        for (const hp of hpts) {
          const end = hp.data.indexOf(0,48)
          if (end <= 48 || end > 144) continue
          const point = new T.Object3D()
          point.name = hp.text(48,end)
          point.userData.swgHardpoint = point.name
          matrix(hp,0).decompose(point.position,point.quaternion,point.scale)
          parent.add(point)
        }
      }
      if (tag==='DTLA') {
        const levels = parseDetails(file.data)
        levelCount=Math.max(levelCount,levels.length)
        if (!inspect) for (const [index,level] of levels.entries())
          nativeInfo.add('LOD '+index+' · '+Number(level.near.toFixed(2))+'–'+Number(level.far.toFixed(2))+' m · '+level.path)
        const wanted=Math.min(detail, levels.length-1)
        const selected = show && [...levels.slice(wanted),...levels.slice(0,wanted).reverse()].find(level=>supported.test(level.path) && library.has(level.path))
        if (show && detail>0 && selected!==levels[wanted]) throw Error('Missing or unsupported detail mesh '+levels[wanted].path+'.')
        if (show && !selected) throw Error('Missing or unsupported static mesh for '+name+' ('+levels[0].path+').')
        if (selected) await visit(selected.path,parent,true)
        if (!inspect) for (const level of levels) if (level!==selected) await visit(level.path,parent,false)
        return
      }
      if (tag==='CMPA') {
        const parts = body.all('PART')
        if (!parts.length) throw Error('Empty static component '+name)
        for (const part of parts) {
          const ref = reference(part), pos = part.data.indexOf(0)+1
          if (pos+48 !== part.data.length) throw Error('Unsupported static component transform.')
          const child = inspect || !show ? parent : new T.Group()
          if (child !== parent) {
            matrix(part,pos).decompose(child.position,child.quaternion,child.scale)
            parent.add(child)
          }
          await visit(ref,child,show)
        }
        return
      }
      const sps = body.one('SPS '), legacy = !!sps.all('0000').length
      const list = sps.one(legacy ? '0000' : '0001'), count = list.one('CNT ').int()
      if (count < 1 || count > 128) throw Error('Invalid number of static shaders.')
      for (let i=1; i<=count; i++) {
        const group = list.one(String(i).padStart(4,'0')), shader = reference(group.one('NAME'),0,true)
        const materials = shaders.get(shader) ?? []
        shaders.set(shader, materials)
        if (!show) continue
        const wide = group.all('0000'), parts = [...wide,...group.all('0001')]
        if (!parts.length || parts.length !== group.one('INFO').int()) throw Error('Invalid primitive list in '+name)
        for (const part of parts) {
          const g = geometry(part,legacy,wide.includes(part),inspect)
          vertices += typeof g === 'number' ? g : g.attributes.position.count
          if (++meshes>1024 || vertices > 750000) throw Error('This object is too large for the static editor.')
          if (typeof g === 'number') continue
          const material = new T.MeshStandardMaterial({ vertexColors: !!g.attributes.color, roughness:.7 })
          material.name = shader.split('/').pop()!.slice(0,-4)
          materials.push(material)
          const mesh = new T.Mesh(g,material)
          mesh.name = name.split('/').pop()!.slice(0,-4)+'_'+meshes
          mesh.userData.swgShader = shader
          parent.add(mesh)
        }
      }
    } finally { active.delete(name) }
  }
  const root = new T.Group()
  root.userData.swgNpcPath = path
  await visit(path,root,true)
  if (!meshes) throw Error('No supported static mesh found. Include matching mesh TREs for '+path)
  if (!Number.isInteger(detail) || detail<0 || detail>=levelCount) throw Error('Choose an available detail level.')
  return { root, meshes, paths, warnings, shaders, read, levels:levelCount, nativeInfo:[...nativeInfo] }
}

/** Read only the chosen detail level and check its primitive headers. No
 * vertex or index arrays, texture decoding, or GLB creation during browsing. */
export async function inspectStatic(library: TreLibrary, path: string): Promise<{meshes:number}> {
  const { meshes } = await resolveStatic(library,path,true)
  return { meshes }
}

export async function staticGlb(library: TreLibrary, path: string, detail=0): Promise<NpcImport & { glb: Blob }> {
  const { root, meshes, paths, warnings, shaders, read, levels, nativeInfo } = await resolveStatic(library,path,false,detail)
  const textures = new Map<string,T.DataTexture>()
  let pixels = 0
  for (const [shader,targets] of shaders) {
    try {
      const file = await read(shader)
      if (file.data.length > 1024*1024) throw Error('Oversized shader.')
      for (const [raw] of file.text().matchAll(/texture[\\/][\w./\\ -]{1,220}\.dds/gi)) {
        const ref = trePath(raw)
        if (library.has(ref)) paths.add(ref)
        else warnings.add('Missing texture '+ref)
      }
      if (!targets.length) continue
      try {
        const diffuse=diffuseColor(file.data)
        for (const target of targets) target.color.copy(diffuse)
      } catch { /* Unknown material wrappers can still have a usable MAIN map. */ }
      const spec = materialInfo(file)
      if (!spec) throw Error('No supported MAIN color map.')
      const key = spec.path + (spec.cutout ? ':cutout' : ':opaque')
      let map = textures.get(key)
      if (!map) {
        const {rgba,width,height} = decodeDds((await read(spec.path)).data,Math.min(4194304,16777216-pixels))
        pixels += width*height
        if (!spec.cutout) for (let i=3; i<rgba.length; i+=4) rgba[i]=255
        map = new T.DataTexture(rgba,width,height)
        map.name = spec.path
        map.wrapS = map.wrapT = T.RepeatWrapping
        map.colorSpace = T.SRGBColorSpace
        map.minFilter = T.LinearMipmapLinearFilter
        map.magFilter = T.LinearFilter
        map.generateMipmaps = true
        map.needsUpdate = true
        textures.set(key,map)
      }
      for (const m of targets) {
        m.map = map
        if (spec.cutout) { m.alphaTest=.5; m.side=T.DoubleSide }
      }
    } catch (error) {
      warnings.add(shader+' — '+(error instanceof Error ? error.message : String(error)))
    }
  }
  root.traverse(object=>{
    if (object instanceof T.Mesh) object.userData.swgOriginalColor='#'+object.material.color.getHexString()
  })
  const binary = await new GLTFExporter().parseAsync(root,{binary:true})
  return { glb:new Blob([binary as ArrayBuffer],{type:'model/gltf-binary'}), meshes, bones:0, textures:textures.size,
    detail, levels, nativeInfo, paths:[...paths],warnings:[...warnings] }
}
