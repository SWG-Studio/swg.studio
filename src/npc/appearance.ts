import * as T from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { Block, buildSwgSkin } from '../swgImport'
import { trePath } from '../tre'
import { decodeDds } from './dds'
import { fixedDyes, applyDyes, eyeFactor, paletteColors, paletteReferences, type SwgPalette } from './palette'
import { eyeMask, readEye, tintEye } from './eye'
import { readSkeletalPoints } from './skeletalPoints'
import { readOutfit } from './outfit'
import { composeTexture, textureBlueprint } from './textureRenderer'
import type { NpcImport, TreLibrary, NpcDemo } from './treLibrary'

function strings(block: Block, limit = 64): string[] {
  if (block.data.length > 16_384) throw Error('Oversized SWG string table.')
  const names = block.text().split('\0')
  if (names.pop() !== '' || names.length > limit || names.some(s => s.length > 240)) throw Error('Invalid SWG string table.')
  return names
}
function reference(raw: string, type: RegExp) {
  if (/(^|[\\/])\.\.([\\/]|$)/.test(raw) || raw.length > 240 || !type.test(raw.replaceAll('\\', '/')))
    throw Error('Invalid appearance reference. ' + raw.slice(0, 80))
  return trePath(raw)
}

const skt = /^appearance\/skeleton\/[\w./ -]+\.skt$/i
const mgn = /^appearance\/mesh\/[\w./ -]+\.mgn$/i
const mesh = /^appearance\/mesh\/[\w./ -]+\.(lmg|mgn)$/i
const shader = /^shader\/[\w./-]+\.sht$/i

/** TXM uses reversed tag bytes. MAIN is the color map, SPEC and NRML are
 * different inputs, even when the shader lists one of them first. */
export function materialInfo(file: Block) {
  const wrapped = file.all('CSHD')[0]
  const base = (wrapped ? wrapped.one('0001') : file).one('SSHT')
  const body = base.all('0000')[0] ?? base.one('0001')
  // ARVS lists a reference value, including on opaque shaders with a
  // specular channel in MAIN.a. The effect determines whether to clip.
  const cutout = /alpha|cutout|punchout/i.test(body.all('NAME')[0]?.text() ?? '')
  const maps = body.all('TXMS')[0]?.all('TXM ') ?? []
  for (const m of maps) {
    const item = m.all('0001')[0] ?? m.all('0002')[0] ?? m.all('0000')[0]
    if (item?.one('DATA').text(0, 4) !== 'NIAM' || !item.all('NAME').length) continue
    const name = strings(item.one('NAME'), 1)[0]
    if (name) return { path: reference(name, /^texture\/[\w./ -]+\.dds$/i), cutout }
  }
}

/** Resolve an appearance against the user's combined local TRE directory.
 * Render the selected detail level with its own skeleton. Other LODs, their
 * shaders and referenced textures stay in the original-file manifest. */
async function geometry(library: TreLibrary, path: string, cdf?: string, template?: string, checkOnly=false, extra: string[] = [], detail=0) {
  path = reference(path, /^appearance\/[\w./ -]+\.(sat|lmg|mgn)$/i)
  const paths = new Set<string>(), warnings = new Set<string>()
  let bytes = 0
  const include = (file: string) => {
    if (!library.has(file)) return false
    if (paths.size >= 1024 && !paths.has(file)) throw Error('This appearance references over 1,024 files.')
    paths.add(file)
    return true
  }
  const read = async (file: string) => {
    const data = await library.read(file)
    bytes += data.length
    if (bytes > 96 * 1024 * 1024) throw Error('This appearance exceeds the 96 MB decoded input limit.')
    include(file)
    return new Block(data)
  }

  const attachments = new Map<string, string>()
  let generators = [path]
  if (path.endsWith('.sat')) {
    const sat = (await read(path)).one('SMAT').one('0003')
    const info = sat.one('INFO')
    generators = strings(sat.one('MSGN'), 32).map(s => reference(s, mesh))
    const records = strings(sat.one('SKTI'), 16)
    if (generators.length !== info.int() || records.length !== 2 * info.int(4) || !generators.length)
      throw Error('No usable mesh generators or skeletons in ' + path)
    for (let i = 0; i < records.length; i += 2) attachments.set(reference(records[i], skt), records[i + 1])
  }

  if (template) include(template)
  if (cdf) {
    const worn = await readOutfit(library,cdf)
    include(cdf)
    generators.push(...worn)
    if (!worn.length) warnings.add('This template has no supported wearable meshes. Showing its base appearance.')
    else warnings.add('The preview uses the installed outfit geometry. Client dye overrides and attachments may differ.')
  }
  generators = [...new Set([...generators,...extra])]
  if (generators.length>72) throw Error('This model has too many mesh groups.')
  const meshes: Block[] = [], shaders = new Set<string>()
  const nativeInfo=new Set<string>(), hardpoints=new Set<string>()
  let count=1
  for (const generator of generators) {
    let levels = [reference(generator, mesh)]
    if (generator.endsWith('.lmg')) {
      const list = (await read(generator)).one('MLOD').one('0000')
      levels = list.all('NAME').map(n => reference(strings(n, 1)[0], mgn))
      if (levels.length > 16 || levels.length !== list.one('INFO').view.getUint16(0, true))
        throw Error('Invalid LOD list in ' + generator)
    }
    count=Math.max(count,levels.length)
    const absent=detail>=levels.length
    if (generator.endsWith('.lmg')) nativeInfo.add(generator+' · '+levels.length+' levels')
    // SkeletalAppearance2 omits generators that have no mesh at this level.
    if (absent) warnings.add(generator+' is absent at LOD '+detail+'.')
    if (!absent && detail && !library.has(levels[detail])) throw Error('Missing detail level '+levels[detail]+'. Add the matching art archives.')
    levels=[...levels.slice(detail),...levels.slice(0,detail)]
    let selected = absent
    for (const level of levels) {
      if (selected && checkOnly) break
      if (!library.has(level)) {
        warnings.add('Missing detail level ' + level)
        continue
      }
      const mg = (await read(level)).one('SKMG').one('0004')
      if (!checkOnly && mg.all('HPTS').length) {
        try { for (const point of readSkeletalPoints(mg)) hardpoints.add(point.name+' → '+point.parent) }
        catch { warnings.add('Unrecognized hardpoints in '+level) }
      }
      for (const part of mg.all('PSDT')) shaders.add(reference(strings(part.one('NAME'), 1)[0], shader))
      const skeletons = strings(mg.one('SKTM'), 8).map(s => reference(s, skt))
      if (skeletons.length !== mg.one('INFO').int(8)) throw Error('Invalid skeleton list in ' + level)
      if (selected) {
        skeletons.forEach(include)
        continue
      }
      for (const skeleton of skeletons) if (!attachments.has(skeleton)) {
        // SkeletalAppearance2 builds the rig from SAT SKTI descriptors.
        // Some Twi'lek and Sullustan heads name a different source face
        // in the MGN. Adding both creates duplicate animation joints.
        if (path.endsWith('.sat') && skeleton.endsWith('_face.skt') && [...attachments.values()].some(j=>j.toLowerCase()==='head')) {
          include(skeleton)
          continue
        }
        // A standalone head mesh can reference both a body and a face rig.
        // SAT files otherwise supply the actual joint name in SKTI.
        const face = attachments.size && skeleton.endsWith('_face.skt')
        attachments.set(skeleton, face ? 'head' : '')
      }
      meshes.push(mg)
      selected = true
    }
    if (!selected) throw Error('No available mesh for ' + generator + '. Include the matching art TREs.')
  }
  if (!meshes.length) throw Error('No mesh generators at LOD '+detail+'.')
  if (attachments.size === 0 || attachments.size > 8 || shaders.size > 128)
    throw Error('Expected 1–8 skeletons and up to 128 shaders in ' + path)

  const missing=[...attachments.keys()].filter(name=>!library.has(name))
  if (missing.length) throw Error('Missing skeleton '+missing.join(', ')+'.')
  if (detail<0 || detail>=count || !Number.isInteger(detail)) throw Error('Choose an available detail level.')
  if (path.endsWith('.sat')) {
    const main=[...attachments.keys()][0]
    const lod=(await read(main)).all('SLOD')[0]
    const available=lod ? lod.one('0000').all('SKTM').length : 1
    count=Math.min(count,available)
    if (detail>=count) throw Error('This actor has no skeleton at LOD '+detail+'.')
  }
  if (hardpoints.size) nativeInfo.add('Hardpoints · '+[...hardpoints].join(', ').slice(0,1800))
  return {count,nativeInfo:[...nativeInfo],generators, meshes, attachments, shaders, paths, warnings, include, read}
}

/** Resolve all required geometry and bones before enabling Open. The actual
 * import also gathers secondary LODs, materials and textures for the report. */
export async function inspectGeometry(library:TreLibrary, item:NpcDemo, extra:string[] = []) {
  const { count, generators, meshes, attachments, shaders } = await geometry(library,item.sat ?? item.path,item.cdf,item.sat ? item.path : undefined,true,extra,item.detail)
  return { levels:count, generators, skeletonPaths:[...attachments.keys()], meshes:meshes.length, skeletons:attachments.size, missingShaders:[...shaders].filter(p=>!library.has(p)).length }
}

export async function loadAppearance(library:TreLibrary,path:string,cdf?:string,template?:string,extra:string[] = [],detail=0): Promise<NpcImport & {glb:Blob}> {
  const {count,nativeInfo,meshes, attachments, shaders, paths, warnings, include, read} = await geometry(library,path,cdf,template,false,extra,detail)
  const skeletons: { sk: Block, attach: string }[] = []
  for (const [name, attach] of attachments) {
    const file = await read(name)
    const lod = file.all('SLOD')[0]
    const rigs=lod ? lod.one('0000').all('SKTM') : [file.one('SKTM')]
    const chosen=rigs[detail]
    if (!chosen && detail && attach) { warnings.add(name+' is absent at LOD '+detail+'.'); continue }
    if (!chosen && !rigs[0]) throw Error('No bind skeleton in ' + name)
    nativeInfo.push(name+' · '+rigs.length+' skeleton levels')
    skeletons.push({ sk: (chosen ?? rigs[0]).one('0002'), attach })
  }
  const { root, bones, surfaces } = buildSwgSkin(skeletons, meshes, () => true, warnings, !!cdf || !!extra.length)
  root.userData.swgNpcPath = path
  try { root.userData.swgSkeletalPoints=meshes.flatMap(m=>readSkeletalPoints(m)) }
  catch { warnings.add('Some hardpoints need the original mesh files. Use Original SAT to keep them.') }
  const textures = new Map<string, T.DataTexture>()
  const palettes = new Map<string, string[]>()
  let pixels = 0
  async function pixelsFor(path:string) {
    const image=decodeDds((await read(path)).data, Math.min(4_194_304, 16_777_216 - pixels))
    pixels+=image.width*image.height
    return image
  }
  function makeTexture({rgba,width,height}:ReturnType<typeof decodeDds>,name:string) {
    const texture=new T.DataTexture(rgba,width,height)
    texture.name=name
    texture.colorSpace=T.SRGBColorSpace
    texture.wrapS=texture.wrapT=T.RepeatWrapping
    texture.magFilter=T.LinearFilter
    texture.minFilter=T.LinearMipmapLinearFilter
    texture.generateMipmaps=true
    texture.needsUpdate=true
    return texture
  }
  for (const name of shaders) {
    if (!include(name)) {
      warnings.add('Missing shader ' + name)
      continue
    }
    const file = await read(name)
    if (file.data.length > 1024 * 1024) throw Error('Oversized shader ' + name)
    for (const match of file.text().matchAll(/texture[\\/][\w./\\ -]{1,220}\.dds/gi)) {
      const texture = trePath(match[0])
      if (!include(texture)) warnings.add('Missing texture ' + texture)
    }
    const targets = surfaces.filter(s => trePath(s.userData.swgShader) === name)
    let iris:{main:boolean,color:string}|undefined
    try {
      const factors = paletteReferences(file)
      for (const factor of factors) {
        if (!include(factor.path)) warnings.add('Missing palette ' + factor.path + '. Include the core TRE for native tints.')
      }
      const eye=eyeFactor(file,factors)
      const main = eye ?? factors.find(f => f.main)
      if (targets.length && main && library.has(main.path)) {
        const { variable, path, index } = main
        const colors = palettes.get(path) ?? paletteColors(await read(path))
        palettes.set(path, colors)
        if (index < 0 || index >= colors.length) throw Error('Default color outside ' + path)
        const palette: SwgPalette = { variable, path, index, colors }
        if (eye) iris={main:eye.main,color:colors[index]}
        for (const surface of targets) {
          surface.material.color.set(colors[index])
          surface.material.userData.swgPalette = palette
        }
      }
    } catch (error) {
      warnings.add(name + ' — ' + (error instanceof Error ? error.message : String(error)))
    }
    if (!targets.length) continue
    try {
      const spec = materialInfo(file)
      if (!spec) throw Error('No supported MAIN color map.')
      if (iris) {
        const image=await pixelsFor(spec.path)
        if (image.width<=128 && image.height<=128) {
          const mask=eyeMask(image,iris.main,iris.color)
          const texture=makeTexture(tintEye(mask,iris.color),spec.path)
          for (const {material} of targets) {
            material.userData.swgEye=mask
            material.map=texture
            material.color.set(0xffffff)
          }
          continue
        }
      }
      const dyes = !spec.cutout && fixedDyes(file)
      const cacheKey = spec.path + (dyes ? ':'+dyes.main+':'+dyes.hue : spec.cutout ? ':cutout' : ':opaque')
      let texture = textures.get(cacheKey)
      if (!texture) {
        const image=await pixelsFor(spec.path)
        // The browser premultiplies RGB when it encodes the embedded PNG.
        // Feeding it a specular mask as opacity would erase the paint.
        if (dyes) applyDyes(image.rgba,dyes)
        else if (!spec.cutout) for (let i = 3; i < image.rgba.length; i += 4) image.rgba[i] = 255
        texture = makeTexture(image,spec.path)
        textures.set(cacheKey, texture)
      }
      for (const surface of targets) {
        surface.material.map = texture
        if (spec.cutout) {
          surface.material.alphaTest = .5
          surface.material.side = T.DoubleSide
        }
      }
    } catch (error) {
      warnings.add(name + ' — ' + (error instanceof Error ? error.message : String(error)))
    }
  }
  // Apply the SKMG renderer after all shader defaults have been read. A face
  // can share its skin customization with a later body or head shader.
  const renderers=new Set(surfaces.map(s=>s.userData.swgTextureRenderer as string|undefined))
  for (const name of renderers) {
    if (!name) continue
    try {
      const recipe=textureBlueprint(await read(name))
      if ((pixels+=recipe.width*recipe.height)>16_777_216) throw Error('Too many texture pixels.')
      for (const {shader} of recipe.layers) if (!include(shader)) warnings.add('Missing shader '+shader)
      for (const texture of recipe.textures) include(texture)
      const image=await composeTexture(recipe,pixelsFor,async ({path,variable})=>{
        const shared=surfaces.map(s=>s.material.userData.swgPalette as SwgPalette|undefined)
          .find(p=>p?.path===path && p.variable===variable)
        if (shared) return shared
        const colors=palettes.get(path) ?? paletteColors(await read(path))
        palettes.set(path,colors)
        return {path,variable,colors,index:0}
      })
      const texture=makeTexture(image,recipe.layers[0].texture)
      nativeInfo.push(name+' · '+recipe.layers.length+' texture layers · '+image.skin.variable)
      for (const surface of surfaces) if (surface.userData.swgTextureRenderer===name) {
        surface.material.map=texture
        surface.material.color.set(image.skin.colors[image.skin.index])
        surface.material.userData.swgPalette=image.skin
      }
    } catch(error) {
      warnings.add(name+' — '+(error instanceof Error?error.message:String(error))+' Using the shader fallback.')
    }
  }
  for (const surface of surfaces) surface.userData.swgOriginalColor=readEye(surface.material.userData.swgEye)?.color ?? '#'+surface.material.color.getHexString()
  // Surface color maps come before lookup tables and masks in the DDS picker.
  const visible=new Set(surfaces.map(s=>s.material.map).filter(t=>t!==null))
  const colorMaps = new Set([...visible].map(t => t.name))
  const ordered = [...paths].sort((a,b) => Number(colorMaps.has(b)) - Number(colorMaps.has(a)))
  const binary = await new GLTFExporter().parseAsync(root, { binary: true })
  return {
    glb: new Blob([binary as ArrayBuffer], { type: 'model/gltf-binary' }),
    detail, levels:count, nativeInfo, warnings: [...warnings], paths: ordered, meshes: meshes.length, bones: bones.length, textures: visible.size,
  }
}
