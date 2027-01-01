import { ascii, chunk, form, ints, numbers } from '../swg'
import { treCrc } from '../tre'
import type { TreLibrary } from './treLibrary'
import { Block as Iff } from '../swgImport'
import { readZones } from './clothing'
import { readSkeletalPoints } from './skeletalPoints'
import { collisionFields } from './skeletalCollision'
import { textureBlueprint, textureRenderers } from './textureRenderer'
import { paletteColors } from './palette'

type Bytes = Uint8Array
export type NpcFiles = Record<string, Bytes>
export const registryPath = 'misc/object_template_crc_string_table.iff'
const decoder = new TextDecoder('latin1')
const view = (data: Bytes) => new DataView(data.buffer, data.byteOffset, data.byteLength)
const word = (data: Bytes, at = 0) => view(data).getUint32(at, true)
const code = (data: Bytes, at: number) => decoder.decode(data.subarray(at, at + 4))
function requireThat(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

type Block = { tag: string, data: Bytes, children: Block[], form?: boolean }
function blocks(data: Bytes, depth = 0): Block[] {
  const out: Block[] = []
  for (let i = 0; i < data.length;) {
    requireThat(depth < 24 && out.length < 4096 && i + 8 <= data.length, 'Invalid IFF chunk header.')
    const kind = code(data, i), length = view(data).getUint32(i + 4)
    const start = i + 8, end = start + length
    requireThat(end <= data.length && (kind !== 'FORM' || length >= 4), 'Invalid IFF chunk length.')
    const body = data.subarray(start, end)
    out.push(kind === 'FORM' ? { tag: code(body, 0), form: true, data: body, children: blocks(body.subarray(4), depth + 1) }
      : { tag: kind, data: body, children: [] })
    i = end
  }
  return out
}
function child(parent: Block, tag: string) {
  const item = parent.children.find(c => c.tag === tag)
  requireThat(item, 'Missing ' + tag + ' in ' + parent.tag + '.')
  return item
}
function root(data: Bytes, tag: string) {
  const parts = blocks(data)
  requireThat(parts.length === 1 && parts[0].tag === tag, 'Expected one ' + tag + ' IFF form.')
  return parts[0]
}
function strings(data: Bytes) {
  requireThat(data.at(-1) === 0, 'Expected a terminated IFF string.')
  return decoder.decode(data.subarray(0, -1)).split('\0')
}

export function checkNativePaths(appearance: string, cdf?: string) {
  requireThat(/^appearance\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.sat$/.test(appearance) && appearance.length <= 240,
    'Choose a valid installed appearance/*.sat path.')
  if (cdf !== undefined) requireThat(/^clientdata\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.cdf$/.test(cdf) && cdf.length <= 240,
    'Choose a valid installed clientdata/*.cdf path.')
}

/** CrcStringTable uses unsigned CRC order, byte offsets and a nul-delimited string pool.
 * Never replace a complete client registry with a table containing only our NPC. */
export function registerTemplate(source: Bytes, template: string) {
  const table = root(source, 'CSTB'), version = child(table, '0000')
  requireThat(table.children.length === 1 && version.children.map(c=>c.tag).join() === 'DATA,CRCT,STRT,STNG' &&
    child(version, 'DATA').data.length === 4, 'Unsupported client registry layout. Keep the original table and ask the server operator to register this template.')
  const count = word(child(version, 'DATA').data)
  const crc = child(version, 'CRCT').data, offsets = child(version, 'STRT').data, pool = child(version, 'STNG').data
  requireThat(count > 0 && count <= 1_000_000 && crc.length === count * 4 && offsets.length === count * 4,
    'The client template table is incomplete.')
  const extra = treCrc(template), list: number[] = [], starts: number[] = []
  let last = -1, hasMobile = false
  for (let i = 0; i < count; i++) {
    const id = word(crc, i * 4), offset = word(offsets, i * 4), end = pool.indexOf(0, offset)
    requireThat(end > offset && end - offset < 1024 && (!offset || !pool[offset-1]), 'Invalid template name offset.')
    const path = decoder.decode(pool.subarray(offset, end))
    requireThat(/^object\/[a-z0-9_.\/-]+$/.test(path) && !path.includes('..') && id > last && treCrc(path) === id,
      'Invalid path, CRC or order in the active client template table.')
    if (path === 'object/mobile/shared_mobile.iff') hasMobile = true
    requireThat(id !== extra, 'That NPC path or CRC is already registered. Choose a different file name.')
    if (last < extra && id > extra) { list.push(extra); starts.push(pool.length) }
    list.push(id); starts.push(offset)
    last = id
  }
  requireThat(hasMobile, 'This registry lacks the base shared mobile. Link the complete client registry for this game build.')
  if (extra > last) { list.push(extra); starts.push(pool.length) }
  return form('CSTB', form('0000', chunk('DATA', ints(count + 1)), chunk('CRCT', numbers(list)),
    chunk('STRT', numbers(starts)), chunk('STNG', pool, ascii(template + '\0'))))
}

export function checkTexture(data: Bytes) {
  const type = code(data, 84)
  requireThat(data.length >= 128 && code(data, 0) === 'DDS ' && word(data, 4) === 124 &&
    word(data, 76) === 32 && (word(data, 80) & 4) && !(word(data,112) & 0x200200) &&
    ['DXT1', 'DXT3', 'DXT5'].includes(type), 'Expected a 2D DXT1, DXT3 or DXT5 DDS.')
  let h = word(data, 12), w = word(data, 16), expected = 128
  const count = word(data, 28)
  requireThat(w > 0 && h > 0 && w <= 2048 && h <= 2048 && count === 1 + Math.floor(Math.log2(Math.max(w, h))), 'Invalid DDS dimensions or mip count.')
  for (let i = 0; i < count; i++) {
    expected += Math.ceil(w / 4) * Math.ceil(h / 4) * (type === 'DXT1' ? 8 : 16)
    w = Math.max(1, w >> 1); h = Math.max(1, h >> 1)
  }
  requireThat(expected === data.length && data.length <= 2_000_000, 'Incomplete or oversized DDS mip chain.')
  return [word(data,16), word(data,12), type, count].join('/')
}

function checkMesh(body: Block, bones: string[], skeleton: string) {
  const zones=readZones(new Iff(body.data.subarray(4)))
  const info = child(body, 'INFO').data
  const positions = word(info, 16), weights = word(info, 20), normals = word(info, 24)
  requireThat(body.data.length + 20 <= 1_000_000 && positions && normals && word(info, 12) === bones.length &&
    strings(child(body, 'SKTM').data)[0] === skeleton && strings(child(body, 'XFNM').data).join() === bones.join(), 'Invalid MGN skeleton or size.')
  const counts = child(body, 'TWHD').data, pairs = child(body, 'TWDT').data
  requireThat(child(body, 'POSN').data.length === positions * 12 && counts.length === positions * 4 &&
    pairs.length === weights * 8 && child(body, 'NORM').data.length === normals * 12, 'Incorrect MGN vertex or weight counts.')
  const data = view(pairs)
  let at = 0
  for (let i = 0; i < positions; i++) {
    const n = word(counts, i * 4)
    requireThat(n > 0 && n <= 4 && at + n * 8 <= pairs.length, 'A vertex has invalid skin weights.')
    let sum = 0
    for (let k = 0; k < n; k++, at += 8) {
      const w = data.getFloat32(at + 4, true)
      requireThat(data.getUint32(at, true) < bones.length && w > 0 && w <= 1, 'A skin weight references an invalid bone or strength.')
      sum += w
    }
    requireThat(Math.abs(sum - 1) < .001, 'A vertex has unnormalized skin weights.')
  }
  const parts = body.children.filter(c => c.tag === 'PSDT')
  requireThat(at === pairs.length && parts.length === word(info, 28) && parts.length, 'Invalid MGN surface table.')
  let triangles=0
  const shaders:string[]=[]
  for (const part of parts) {
    const shader = strings(child(part,'NAME').data)
    requireThat(shader.length===1 && /^shader\/[a-z0-9_]+\.sht$/.test(shader[0]),'Invalid generated MGN shader.')
    shaders.push(shader[0])
    const p = child(part, 'PIDX').data, n = child(part, 'NIDX').data
    const prim=child(part,'PRIM'), tagged=!!zones?.combinations.length, stride=tagged?14:12
    requireThat(prim.children.filter(c=>c.tag==='OITL'||c.tag==='ITL ').length===1,'Ambiguous MGN triangle list.')
    const vertices = word(p), tri = child(prim, tagged?'OITL':'ITL ').data
    requireThat(vertices && word(tri)>0 && p.length === 4 + vertices * 4 && n.length === vertices * 4 &&
      child(child(part, 'TCSF'), 'TCSD').data.length === vertices * 8 && tri.length === 4 + word(tri) * stride,
    'Incorrect MGN index or UV count.')
    for (let i = 0; i < vertices; i++)
      requireThat(word(p, i * 4 + 4) < positions && word(n, i * 4) < normals, 'MGN position or normal index out of range.')
    for(let i=4;i<tri.length;i+=stride){
      if(tagged){
        const id=view(tri).getInt16(i,true)
        requireThat(id>=-1 && id<zones!.combinations.length,'Invalid clothing zone on MGN triangle.')
      }
      for(let k=i+stride-12;k<i+stride;k+=4)requireThat(word(tri,k)<vertices,'MGN triangle index out of range.')
    }
    triangles+=word(tri)
  }
  return { triangles, shaders, zones }
}

function mobileSummary(creature:Block) {
  const fields=child(creature,'0012').children.filter(c=>c.tag==='XXXX')
  const values:string[]=[]
  for(const key of collisionFields) {
    const field=fields.find(f=>decoder.decode(f.data.subarray(0,f.data.indexOf(0)))===key)
    requireThat(field,'Missing mobile collision field: '+key)
    const bytes=field.data.subarray(key.length+1)
    if(bytes[0]===0 && bytes[1]===32 && bytes.length===2)continue
    requireThat(bytes[0]===1 && bytes[1]===32 && bytes.length===6,'Unsupported mobile collision parameter.')
    const value=view(bytes).getFloat32(2,true)
    requireThat(Number.isFinite(value) && Math.abs(value)<=100000 && (key.startsWith('collisionOffset') || value>=0),'Invalid mobile collision parameter.')
    values.push(key.slice(9)+' '+Number(value.toFixed(4))+' m')
  }
  return values.length?'Mobile collision: '+values.join(', ')+'.':'Mobile collision inherited from the shared template.'
}

function verifyGeneratedShader(shader:Block,need:(path:string)=>Bytes) {
  const body=child(shader,'0000'), effect=strings(child(body,'NAME').data)[0]
  requireThat(effect==='effect/a_simple.eft' || effect==='effect/a_punchout.eft','Unexpected generated SWG effect.')
  const color=child(child(child(body,'TXMS'),'TXM '),'0001')
  const names=strings(child(color,'NAME').data), coordinates=child(child(body,'TCSS'),'0000').data
  requireThat(names.length===1 && /^texture\/[a-z0-9_]+\.dds$/.test(names[0]) && code(child(color,'DATA').data,0)==='NIAM' &&
    code(coordinates,0)==='NIAM' && coordinates[4]===0,'Incomplete SWG MAIN shader mapping.')
  const texture=need(names[0])
  if(effect==='effect/a_punchout.eft'){
    const alpha=child(child(body,'ARVS'),'0000').data
    requireThat(alpha.length===5 && code(alpha,0)==='NIAM' && alpha[4]>0 && code(texture,84)==='DXT5','Invalid cutout texture or alpha threshold.')
  }
}

/** Only the named path chunks in the supported forms may change. Every
 * opaque chunk, including compressed data and color variables, stays intact. */
export function nativeLinks(path: string, data: Bytes, mainTextureOnly=false) {
  const parts = blocks(data)
  requireThat(parts.length === 1 && parts[0].form, 'Invalid root form in ' + path)
  const top = parts[0], links = new Map<Block,string[]>()
  const slices = new Map<Block,{start:number,end:number}>()
  function link(block: Block, allowed: RegExp, count = 1, start=0, end=block.data.length) {
    const text = strings(block.data.subarray(start,end))
    requireThat(text.length === count && count > 0 && count <= 256, 'Invalid link count in ' + path)
    for (const raw of text) {
      const normalized = raw.replaceAll('\\','/').toLowerCase()
      requireThat(raw.length <= 240 && !normalized.includes('..') && allowed.test(normalized), 'Unsupported asset link in ' + path)
    }
    links.set(block,text)
    slices.set(block,{start,end})
  }
  if (path.endsWith('.sat') && top.tag === 'SMAT') {
    const body = child(top,'0003')
    link(child(body,'MSGN'), /^appearance\/mesh\/[\w./ -]+\.(?:lmg|mgn)$/, word(child(body,'INFO').data))
  } else if (path.endsWith('.lmg') && top.tag === 'MLOD') {
    const body = child(top,'0000'), levels = body.children.filter(c => c.tag === 'NAME')
    requireThat(levels.length && levels.length <= 16 && levels.length === view(child(body,'INFO').data).getUint16(0,true), 'Invalid LOD count in ' + path)
    for (const level of levels) link(level, /^appearance\/mesh\/[\w./ -]+\.mgn$/)
  } else if (path.endsWith('.mgn') && top.tag === 'SKMG') {
    const body = child(top,'0004'), surfaces = body.children.filter(c => c.tag === 'PSDT')
    requireThat(surfaces.length && surfaces.length === word(child(body,'INFO').data,28), 'Invalid shader count in ' + path)
    for (const surface of surfaces) link(child(surface,'NAME'), /^shader\/[\w./ -]+\.sht$/)
    for (const renderers of body.children.filter(c=>c.tag==='TRTS')) {
      textureRenderers(new Iff(body.data.subarray(4)),surfaces.length)
      for (const record of renderers.children.filter(c=>c.tag==='TRT '))
        link(record,/^texturerenderer\/[\w./ -]+\.trt$/,1,0,record.data.indexOf(0)+1)
    }
  } else if (path.endsWith('.trt') && top.tag==='BTRT') {
    const recipe=textureBlueprint(new Iff(data))
    const body=child(top,'0001'), table=child(child(body,'TXTS'),'INFO')
    link(table,/^texture\/[\w./ -]+\.dds$/,recipe.textures.length,4)
    for(const record of child(body,'PCMS').children.filter(c=>c.tag==='PCMD')){
      for(const factor of child(record,'TOPS').children.filter(c=>c.tag==='STFP'))
        link(factor,/^palette\/[\w/-]+\.pal$/,1,6,factor.data.indexOf(0,6)+1)
    }
  } else if (path.endsWith('.sht') && ['CSHD','SSHT'].includes(top.tag)) {
    if(top.tag==='CSHD')for(const table of child(top,'0001').children.filter(c=>c.tag==='TFAC')){
      for(const factor of table.children.filter(c=>c.tag==='PAL ')){
        const start=factor.data.indexOf(0)+6
        // Some legacy palettes are opaque path-only payloads. Keep the
        // entire chunk unchanged unless it has a variable and an index.
        if(start<=6 || factor.data.length<start+6 || factor.data.at(-5)!==0)continue
        link(factor,/^palette\/[\w/-]+\.pal$/,1,start,factor.data.length-4)
      }
    }
    const shader = top.tag === 'CSHD' ? child(child(top,'0001'),'SSHT') : top
    const body = shader.children.find(c=>c.tag==='0000' || c.tag==='0001')
    requireThat(body, 'Unsupported shader version in ' + path)
    for (const maps of body.children.filter(c=>c.tag==='TXMS')) {
      for (const map of maps.children.filter(c=>c.tag==='TXM ')) {
        const item = map.children.find(c=>/^000[012]$/.test(c.tag))
        requireThat(item, 'Unsupported texture record in ' + path)
        if (mainTextureOnly && code(child(item,'DATA').data,0)!=='NIAM') continue
        for (const entry of item.children.filter(c=>c.tag==='NAME')) {
          if (entry.data.length > 1) link(entry, /^texture\/[\w./ -]+\.dds$/)
        }
      }
    }
  } else throw Error('Cannot safely clone ' + top.tag + ' in ' + path)
  const normalize = (p: string) => p.replaceAll('\\','/').toLowerCase()
  return {
    references: [...links.values()].flat().map(normalize),
    rewrite(replacements: Map<string,string>) {
      function update(block: Block): Bytes {
        const refs = links.get(block)
        if (refs) {
          const {start,end}=slices.get(block)!
          return chunk(block.tag,block.data.subarray(0,start),
            ascii(refs.map(p=>replacements.get(normalize(p)) ?? p).join('\0')+'\0'),block.data.subarray(end))
        }
        return block.form ? form(block.tag,...block.children.map(update)) : chunk(block.tag,block.data)
      }
      return update(top)
    },
  }
}

type Installed = Pick<TreLibrary,'has'>

function requireInstalled(path: string, library?: Installed) {
  requireThat(!library || library.has(path), 'Missing installed asset: ' + path)
}

/** SWG Tools outfits are deliberately limited to mesh references. Existing client
 * CDFs may also contain game events, dyes and effects and stay external. */
function checkOutfit(data: Bytes, library?: Installed) {
  requireThat(data.length <= 16_384, 'Oversized outfit CDF.')
  const cdf = root(data, 'CLDF'), version = child(cdf, '0000')
  requireThat(cdf.form && cdf.children.length === 1 && version.form && version.children.length >= 1 &&
    version.children.length <= 32, 'Expected 1–32 WEAR forms in the outfit CDF.')
  const meshes = new Set<string>()
  for (const wear of version.children) {
    const mesh = wear.children[0]
    requireThat(wear.form && wear.tag === 'WEAR' && wear.children.length === 1 && mesh.tag === 'MESH' && !mesh.form,
      'Expected one MESH per WEAR in the outfit CDF.')
    const paths = strings(mesh.data), path = paths[0]
    requireThat(paths.length === 1 && path.length <= 240 && !path.includes('..') &&
      /^appearance\/mesh\/(?:[a-z0-9_ -]+\/)*[a-z0-9_. -]+\.(lmg|mgn)$/.test(path),
      'Invalid wearable mesh path in the outfit CDF.')
    requireThat(!meshes.has(path), 'Duplicate wearable mesh in the outfit CDF.')
    requireInstalled(path, library)
    meshes.add(path)
  }
  return [...meshes].map(p=>'Installed wearable required: '+p)
}

function checkReskin(stem: string, files: NpcFiles, appearance: string, bundledOutfit: boolean, library?: Installed, paint=false) {
  const seen = new Set<string>(), required = new Set<string>()
  const prefix = stem + (paint?'_paint':'_skin')
  const walk = (path: string) => {
    if (seen.has(path)) return
    const data = files[path]
    requireThat(data?.length, 'Missing cloned asset: ' + path)
    seen.add(path)
    if (path.endsWith('.dds')) { checkTexture(data); return }
    if (path.endsWith('.pal')) { paletteColors(new Iff(data)); return }
    for (const ref of nativeLinks(path,data).references) {
      if (ref.slice(ref.lastIndexOf('/')+1).startsWith(prefix + '_') || ref === 'texture/' + prefix + '.dds') walk(ref)
      else {
        requireInstalled(ref, library)
        required.add(ref)
      }
    }
  }
  walk(appearance)
  requireThat((paint ? [...seen].some(p=>p.endsWith('.mgn')) : seen.has('texture/' + prefix + '.dds')) &&
    seen.size + 2 + Number(bundledOutfit) === Object.keys(files).length,
    'The native replacement must be linked from the cloned appearance with no extra files.')
  return [paint ? 'Native material variant. Verified ' + seen.size + ' cloned assets and linked materials.'
      : 'Native texture variant. Verified ' + seen.size + ' linked assets and the replacement DDS mip chain.',
    'Keep the source TREs for original rig, animations, unchanged materials and LODs.', ...[...required].map(p=>'Installed reference: '+p)]
}

export function validateNpc(stem: string, files: NpcFiles, library?: Installed) {
  requireThat(/^[a-z0-9_]{1,40}$/.test(stem), 'Use a short lower-case NPC file name.')
  const template = 'object/mobile/shared_' + stem + '.iff'
  const need = (path: string) => {
    requireThat(Object.hasOwn(files, path) && files[path]?.length, 'Missing NPC file: ' + path)
    return files[path]
  }
  const creature = root(need(template), 'SCOT')
  const base = 'object/mobile/shared_mobile.iff'
  requireThat(strings(child(child(creature, 'DERV'), 'XXXX').data)[0] === base, 'Unexpected NPC base template.')
  const object = child(child(child(creature, 'STOT'), 'SHOT'), '0007')
  const fields = object.children.filter(c => c.tag === 'XXXX').map(c => c.data)
  function pathField(key: string) {
    const matches = fields.filter(d => decoder.decode(d.subarray(0, d.indexOf(0))) === key)
    requireThat(matches.length === 1, 'Expected one ' + key + ' field in shared template.')
    const data = matches[0].subarray(key.length + 1)
    if (data[0] === 0 && data.length === 1) return undefined
    const values = strings(data.subarray(1))
    requireThat(data[0] === 1 && values.length === 1, 'Invalid ' + key + ' reference in shared template.')
    return values[0]
  }
  const appearance = pathField('appearanceFilename'), cdf = pathField('clientDataFile')
  requireThat(appearance, 'Missing appearance path in shared template.')
  checkNativePaths(appearance, cdf)
  const stf = need('string/en/studio_' + stem + '.stf')
  requireThat(word(stf) === 0xabcd && stf[4] === 1 && word(stf, 9) === 2, 'Invalid English name table.')
  const paths = Object.keys(files)
  const messages = ['Shared object: ' + template, 'Template CRC: 0x' + treCrc(template).toString(16).padStart(8, '0'), 'Appearance: ' + appearance,
    'Requires the installed ' + base + '.',mobileSummary(creature)]
  const bundledOutfit = cdf === 'clientdata/npc/studio_' + stem + '.cdf'
  if (bundledOutfit) {
    requireThat(!library?.has(cdf), 'That outfit CDF already exists. Choose a unique NPC file name.')
    messages.push('Included outfit: ' + cdf, ...checkOutfit(need(cdf),library))
  } else if (cdf) {
    requireInstalled(cdf,library)
    messages.push('Installed client data required: ' + cdf + '. Keep its wearable meshes, materials and effects installed.')
  }
  if (paths.length === 2 + Number(bundledOutfit)) {
    requireInstalled(appearance,library)
    return [...messages, 'Native reference. Keep the original SAT, LODs, meshes, rig, shaders, textures and animations installed.'].join('\n')
  }
  if (appearance === 'appearance/' + stem + '_skin.sat')
    return [...messages, ...checkReskin(stem, files, appearance, bundledOutfit, library)].join('\n')
  if (appearance === 'appearance/' + stem + '_paint.sat') {
    requireThat(!cdf, 'Native material variants require a base SAT.')
    return [...messages, ...checkReskin(stem,files,appearance,false,library,true)].join('\n')
  }
  requireThat(!cdf, 'Only native appearances can reuse a client data file.')
  requireThat(appearance === 'appearance/' + stem + '.sat', 'Generated appearance does not match the NPC name.')
  const sat = child(root(need(appearance), 'SMAT'), '0003')
  const skeleton = 'appearance/skeleton/' + stem + '.skt'
  const slod=child(root(need(skeleton),'SLOD'),'0000')
  const bind=slod.children.filter(c=>c.tag==='SKTM')
  const count=bind.length
  requireThat(count>=1 && count<=4 && child(slod,'INFO').data.length===2 && view(child(slod,'INFO').data).getInt16(0,true)===count,
    'Incorrect SLOD skeletal detail count.')
  const skt=child(bind[0],'0002')
  const bones = strings(child(skt, 'NAME').data), parents = child(skt, 'PRNT').data
  requireThat(bones.length === word(child(skt, 'INFO').data) && bones.length <= 251 && parents.length === bones.length * 4 &&
    bones.every((_, i) => i ? word(parents, i * 4) < i : word(parents) === 0xffffffff), 'Invalid joint hierarchy.')
  requireThat(strings(child(sat, 'SKTI').data)[0] === skeleton, 'SAT and SKT disagree.')
  for(const level of bind.slice(1)) requireThat(level.data.length===bind[0].data.length && level.data.every((v,i)=>v===bind[0].data[i]),
    'Generated skeleton changes between detail levels.')
  const meshes = strings(child(sat, 'MSGN').data)
  requireThat(meshes.length === word(child(sat, 'INFO').data) && meshes.length && meshes.length<=32 && new Set(meshes).size===meshes.length, 'Incorrect SAT mesh count.')
  const triangles=Array<number>(count).fill(0),hardpoints=new Set<string>(),geometry=new Set<string>()
  const joints=new Set(bones.map(b=>b.toLowerCase()))
  for (const path of meshes) {
    const lmg = child(root(need(path), 'MLOD'), '0000')
    const lods=lmg.children.filter(c=>c.tag==='NAME')
    requireThat(lods.length===count && child(lmg,'INFO').data.length===2 && view(child(lmg,'INFO').data).getInt16(0,true)===count,
      'LMG and SLOD detail counts disagree.')
    let attachments='',materials=''
    for(const [i,lod] of lods.entries()){
      const refs=strings(lod.data)
      requireThat(refs.length===1 && /^appearance\/mesh\/[a-z0-9_]+\.mgn$/.test(refs[0]) && !geometry.has(refs[0]), 'Unexpected or repeated LMG level.')
      geometry.add(refs[0])
      const body=child(root(need(refs[0]),'SKMG'),'0004')
      const details=checkMesh(body,bones,skeleton)
      triangles[i]+=details.triangles
      const points=readSkeletalPoints(new Iff(body.data.subarray(4)))
      if(i===0){
        materials=JSON.stringify([details.shaders,details.zones])
        attachments=JSON.stringify(points)
        for(const point of points){
          const key=point.name.toLowerCase()
          requireThat(!point.dynamic && joints.has(point.parent.toLowerCase()) && !joints.has(key) && !hardpoints.has(key),
            'Duplicate hardpoint or unknown parent joint: '+point.name)
          hardpoints.add(key)
        }
      }else requireThat(JSON.stringify([details.shaders,details.zones])===materials && JSON.stringify(points)===attachments,
        'Generated hardpoints, clothing zones or shader groups change across detail levels.')
    }
  }
  requireThat(triangles.every((value,i)=>value>0 && (i===0 || value<triangles[i-1])), 'Generated detail levels must reduce the triangle count.')
  requireThat(paths.every(p=>!p.endsWith('.mgn') || geometry.has(p)), 'Unreferenced generated skeletal mesh.')
  for (const role of ['idle','walk','run']) need('appearance/animation/' + stem + '_' + role + '.ans')
  const types: Record<string, string> = { lat: 'LATT', ash: 'ASHT', ans: 'KFAT', sht: 'SSHT' }
  const effects = new Set<string>(), held: string[] = []
  for (const path of paths) {
    requireThat(/^(?:appearance|shader|texture|string|object)\/[a-z0-9_/-]+\.[a-z]{3}$/.test(path), 'Unexpected NPC asset path.')
    const ext = path.split('.').at(-1)!, data = files[path]
    if (ext === 'dds') { checkTexture(data); continue }
    if (Object.hasOwn(types, ext)) {
      const file = root(data, types[ext])
      if(ext==='sht')verifyGeneratedShader(file,need)
      if (ext === 'ans') {
        const body = child(file, '0003'), info = child(body, 'INFO').data
        const records = child(body, 'XFRM').children
        requireThat(word(info, 4) && word(info, 8) === bones.length && records.length === bones.length, 'Invalid KFAT joint or frame count.')
        const missing = new Set(joints)
        let lastCrc = -1, lastName = ''
        for (const record of records) {
          const end = record.data.indexOf(0)
          requireThat(record.tag === 'XFIN' && end > 0 && record.data.length === end + 22, 'Invalid KFAT transform record.')
          const name = decoder.decode(record.data.subarray(0, end)), crc = treCrc(name)
          requireThat(missing.delete(name), 'KFAT needs one lowercase record per joint.')
          requireThat(crc > lastCrc || (crc === lastCrc && name > lastName), 'KFAT joints must be in native CRC order.')
          lastCrc = crc
          lastName = name
        }
        if (!word(info, 12) && !word(info, 20)) held.push(path.split('/').at(-1)!)
      }
    }
    if (['sat', 'lat', 'lmg', 'mgn', 'sht'].includes(ext)) {
      for (const [ref] of decoder.decode(data).matchAll(/(?:appearance|shader|texture|effect)\/[a-z0-9_/-]+\.(?:ans|ash|lat|mgn|lmg|skt|sht|dds|eft)\b/g)) {
        if (ref === 'effect/a_simple.eft' || ref === 'effect/a_punchout.eft') effects.add(ref)
        else need(ref)
      }
    }
  }
  return [...messages, bones.length + ' joints, ' + meshes.length + ' mesh groups, ' + paths.length + ' assets.',
    count+' skeletal detail level'+(count===1?'':'s')+'. Triangles: '+triangles.join(' → ')+'.',
    'Skeletal hardpoints: '+hardpoints.size+(hardpoints.size?' ('+[...hardpoints].join(', ')+')':'')+'.',
    'Checked IFF structure, skin weights, indices, mip chains and joint counts.',
    'Installed effects required: ' + [...effects].join(', '),
    ...(held.length ? ['Held poses (no joint movement): ' + held.join(', ') + '. Check motion mapping before release.'] : [])].join('\n')
}
