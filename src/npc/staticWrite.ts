import * as T from 'three'
import { chunk, floats, form, ints, strings } from '../swg'
import { mips, swgMaterial } from '../swgCharacter'
import { buildAppearance, type CollisionMode } from './collision'
import { suggestedMarkers } from './markerPreview'
import { generatedDetails } from './detail'
import type { Model, Project } from '../project'

const reflect = new T.Matrix4().makeScale(-1,1,1)

export type Marker = { name:string, x:number, y:number, z:number, rx:number, ry:number, rz:number }
export type StaticOptions = {
  levels?:number, distance?:number, collision?:CollisionMode, attachments?:'weapon'|'prop'|'existing'|'none',
  markers?:Marker[], shader?:'auto'|'opaque'|'cutout'
}

/** Markers are authored in native SWG meters, in final appearance space. */
export function markerChunk(point: Marker) {
  const {name,x,y,z,rx,ry,rz}=point
  if (!/^[a-zA-Z][\w.-]{0,62}$/.test(name) || ![x,y,z,rx,ry,rz].every(Number.isFinite))
    throw Error('Give each hardpoint a name starting with a letter, coordinates and angles.')
  const rad=Math.PI/180
  const matrix=new T.Matrix4().makeRotationFromEuler(new T.Euler(rx*rad,ry*rad,rz*rad,'XYZ')).setPosition(x,y,z).transpose()
  return chunk('HPNT',floats(matrix.elements.slice(0,12)),strings([name]))
}

/** Export the current visible, full-detail rigid object with its own paint.
 * The source tree remains untouched. Animated rigs use characterFiles instead. */
export async function staticFiles(model: Pick<Model,"entries"|"original"|"root">, doc: Pick<Project,"items">, stem: string, options:StaticOptions={}): Promise<Record<string,Uint8Array>> {
  if (!/^[a-z0-9_]{1,40}$/.test(stem)) throw Error('Choose a short lower-case file name for the static object.')
  const files: Record<string,Uint8Array> = {}
  const mode = options.collision ?? 'solid'
  const collision = {positions:[] as number[],indices:[] as number[]}
  const groups: Uint8Array[] = [], points = new Map<string,Uint8Array>()
  const paints = new Map<T.Material,string>(), bounds = new T.Box3()
  const hidden = new Set(model.entries.filter(e=>doc.items[e.id]?.hidden || doc.items[e.id]?.deleted).map(e=>e.object))
  let paintBytes = 0
  function shaderFor(material: T.MeshStandardMaterial) {
    const known = paints.get(material)
    if (known) return known
    const name = stem + (paints.size ? '_'+(paints.size+1) : '')
    const shader = 'shader/'+name+'.sht', texture = 'texture/'+name+'.dds'
    const map = material.map ?? undefined, cutout = options.shader==='cutout' || (options.shader!=='opaque' && !!map && (material.alphaTest>0 || material.transparent))
    const {sht,dds} = swgMaterial(mips(map,material,cutout),cutout,texture)
    paintBytes += dds.length
    if (paintBytes > 32*1024*1024) throw Error('Reduce texture sizes before exporting this object.')
    files[shader] = sht
    files[texture] = dds
    paints.set(material,shader)
    return shader
  }
  model.root.updateWorldMatrix(true,true)
  let total = 0
  function visit(node:T.Object3D) {
    if (!node.visible || hidden.has(node)) return
    const hp = node.userData.swgHardpoint ?? (/^hp_[\w.-]+$/i.test(node.name) ? node.name.slice(3) : undefined)
    if (typeof hp==='string' && /^[\w.-]{1,96}$/.test(hp) && !points.has(hp)) {
      const matrix = node.matrixWorld.clone().premultiply(reflect).multiply(reflect)
      const translation = new T.Vector3().setFromMatrixPosition(matrix)
      matrix.extractRotation(matrix).setPosition(translation).transpose()
      points.set(hp,chunk('HPNT',floats(matrix.elements.slice(0,12)),strings([hp])))
    }
    if (node instanceof T.SkinnedMesh || node instanceof T.InstancedMesh)
      throw Error('Choose a rigid mesh. Use character export for skinned models.')
    if (node instanceof T.Mesh) {
      const g:T.BufferGeometry = node.geometry
      const materials = model.original.get(node) ?? node.material
      const normal = new T.Matrix3().getNormalMatrix(node.matrixWorld)
      const flip = node.matrixWorld.determinant() > 0
      const length = g.index?.count ?? g.attributes.position.count
      const ranges = Array.isArray(materials) ? g.groups : [{start:0,count:length,materialIndex:0}]
      for (const group of ranges) {
        const material = (Array.isArray(materials) ? materials[group.materialIndex??0] : materials) as T.MeshStandardMaterial
        if (!material || !material.visible) continue
        const start = Math.max(group.start,g.drawRange.start)
        const end = Math.min(length,group.start+group.count,g.drawRange.start+g.drawRange.count)
        if (start>=end) continue
        if (groups.length>=128 || (end-start)%3 || (total+=end-start)>1500000)
          throw Error('Use at most 128 material groups and 500,000 triangles per MSH.')
        const uv = g.attributes[material.map?.channel ? 'uv'+material.map.channel : 'uv']
        if (material.map && !uv) throw Error('A texture requires UV coordinates on '+node.name)
        if (material.map?.matrixAutoUpdate) material.map.updateMatrix()
        let normals = g.attributes.normal
        if (!normals) {
          const copy = g.clone()
          copy.computeVertexNormals()
          normals = copy.attributes.normal
        }
        const hasColor = material.vertexColors && !!g.attributes.color
        const pos = new T.Vector3(), dir = new T.Vector3(), tex = new T.Vector2(), color = new T.Color()
        const stride = hasColor ? 36 : 32
        const vertices = new Uint8Array(Math.min(end-start,65535)*stride), data = new DataView(vertices.buffer)
        const local = new Map<number,number>(), index = new Uint8Array((end-start)*2), ix = new DataView(index.buffer)
        for (let i=start; i<end; i++) {
          const v = g.index?.getX(i) ?? i
          if (!Number.isInteger(v) || v<0 || v>=g.attributes.position.count) throw Error('Invalid source vertex index.')
          let id = local.get(v)
          if (id===undefined) {
            id = local.size
            if (id>=65535) throw Error('Reduce each static material group to 65,535 vertices or fewer.')
            local.set(v,id)
            node.getVertexPosition(v,pos).applyMatrix4(node.matrixWorld)
            dir.fromBufferAttribute(normals,v).applyNormalMatrix(normal)
            pos.x *= -1
            dir.x *= -1
            bounds.expandByPoint(pos)
            if (uv) tex.set(uv.getX(v),uv.getY(v))
            if (material.map) {
              tex.applyMatrix3(material.map.matrix)
              if (material.map.flipY) tex.y=1-tex.y
            }
            const at = id*stride
            for (let k=0; k<3; k++) {
              data.setFloat32(at+k*4,pos.getComponent(k),true)
              data.setFloat32(at+12+k*4,dir.getComponent(k),true)
            }
            if (hasColor) data.setUint32(at+24,0xff000000 | color.fromBufferAttribute(g.attributes.color,v).getHex(),true)
            data.setFloat32(at+stride-8,tex.x,true)
            data.setFloat32(at+stride-4,tex.y,true)
            if (!Number.isFinite(pos.lengthSq()+dir.lengthSq()+tex.lengthSq())) throw Error('Non-finite vertex data.')
          }
          const k = i-start
          ix.setUint16((flip ? k+2-2*(k%3) : k)*2,id,true)
        }
        if (mode==='mesh' || mode==='solid') {
          const offset=collision.positions.length/3
          for (let i=0;i<local.size;i++) for(let k=0;k<3;k++) collision.positions.push(data.getFloat32(i*stride+4*k,true))
          for (let i=0;i<end-start;i++) collision.indices.push(offset+ix.getUint16(i*2,true))
        }
        const vtx = form('VTXA',form('0003',chunk('INFO',ints(hasColor?0x110d:0x1105,local.size)),
          chunk('DATA',vertices.subarray(0,local.size*stride))))
        const primitive = form('0001',chunk('INFO',ints(9),new Uint8Array([1,0])),vtx,chunk('INDX',ints(end-start),index))
        groups.push(form(String(groups.length+1).padStart(4,'0'),chunk('NAME',strings([shaderFor(material)])),chunk('INFO',ints(1)),primitive))
      }
    }
    for (const child of node.children) visit(child)
  }
  visit(model.root)
  if (!groups.length) throw Error('Choose an object with visible triangles.')
  if (options.attachments==='none') points.clear()
  for (const point of suggestedMarkers(bounds,options.attachments))
    if (![...points.keys()].some(s=>s.toLowerCase()===point.name)) points.set(point.name,markerChunk(point))
  const names=new Set<string>()
  for (const point of options.markers ?? []) {
    const name=point.name.toLowerCase()
    if (names.has(name)) throw Error('Duplicate hardpoint '+name)
    names.add(name)
    for (const key of points.keys()) if (key.toLowerCase()===name) points.delete(key)
    points.set(name,markerChunk(point))
  }
  const appearance=buildAppearance(bounds,[...points.values()],mode,collision)
  const sps = form('SPS ',form('0001',chunk('CNT ',ints(groups.length)),...groups))
  const mesh=form('MESH',form('0005',appearance,sps))
  const generated=await generatedDetails(stem,mesh,options.levels ?? 1,options.distance)
  Object.assign(files,generated.files)
  return files
}
