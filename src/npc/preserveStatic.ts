import * as T from 'three'
import type { Model, Project } from '../project'
import { chunk, form, join, strings } from '../swg'
import { Block } from '../swgImport'
import { trePath } from '../tre'
import { transformNativeGeometry } from './transformStatic'
import { transformAppearance } from './collision'
import { resolveStatic } from './staticMesh'
import { changes, shaderCopies, type Paint } from './nativeShader'
import type { NpcSource } from './sources'
import type { TreLibrary } from './treLibrary'
import { markerChunk, type Marker } from './staticWrite'

const mirror = new T.Matrix4().makeScale(-1,1,1)
const identity = new T.Matrix4()
const same=(a:T.Matrix4,b:T.Matrix4)=>a.elements.every((v,i)=>Math.abs(v-b.elements[i])<1e-5)
const needsRebuild=(reason:string)=>Error(reason+' Choose Rebuild to generate a new appearance from the visible model.')

// Changes are indexed by absolute offset in the input byte array. Re-emit
// only ancestors of edited records. Do not deserialize unrelated chunks.
function replace(file:Block, changes:Map<number,Uint8Array>, depth=0):Uint8Array {
  if (depth>16) throw Error('Excessive native nesting.')
  const result:Uint8Array[]=[]
  for (let i=0;i<file.data.length;) {
    const size=file.view.getUint32(i+4), end=i+8+size, offset=file.data.byteOffset+i
    if (end>file.data.length || result.length>=4096) throw Error('Invalid IFF record.')
    const replacement=changes.get(offset)
    if (replacement) result.push(replacement)
    else if (file.text(i,i+4)==='FORM' && [...changes.keys()].some(k=>k>offset && k<offset+size+8)) {
      const body=new Block(file.data.subarray(i+12,end))
      result.push(form(file.text(i+8,i+12),replace(body,changes,depth+1)))
    } else result.push(file.data.subarray(i,end))
    i=end
  }
  return join(...result)
}

function surfaces(root:T.Object3D) {
  const result:T.Mesh[]=[]
  root.updateWorldMatrix(true,true)
  root.traverse(node=>{if (node instanceof T.Mesh) result.push(node)})
  return result
}
function sameShape(a:T.BufferGeometry,b:T.BufferGeometry) {
  for (const name of ['position','normal','uv','index']) {
    const x=name==='index'?a.index:a.getAttribute(name),y=name==='index'?b.index:b.getAttribute(name)
    if (!x && !y) continue
    if (!x || !y || x.array.length!==y.array.length) return false
    for(let i=0;i<x.array.length;i++) if (Math.abs(x.array[i]-y.array[i])>1e-5) return false
  }
  return true
}

function edits(model:Model, project:Project, source:T.Object3D) {
  const current=surfaces(model.root).filter(m=>model.original.has(m)), before=surfaces(source)
  const paints=new Map<string,Paint>()
  let delta:T.Matrix4|undefined
  if (!current.length || current.length!==before.length) throw needsRebuild('The model has a different number of parts.')
  for (const [i,node] of current.entries()) {
    const original=before[i], path=original.userData.swgShader as string
    const entry=model.entries.find(e=>e.object===node), item=entry && project.items[entry.id]
    const mat=model.original.get(node)
    if (!node.visible || item?.hidden || item?.deleted || !mat || Array.isArray(mat) ||
        node.userData.swgShader!==path || !sameShape(node.geometry,original.geometry))
      throw needsRebuild('A surface is hidden, removed or has different geometry.')
    const matrix=node.matrixWorld.clone().multiply(original.matrixWorld.clone().invert())
    if (delta && !same(matrix,delta)) throw needsRebuild('The parts moved independently.')
    delta=matrix
    const next=changes(path,entry?.slots.length ? project.materials[entry.slots[0]] : undefined,mat as T.MeshStandardMaterial,item?.swgShader)
    if (next.color===node.userData.swgOriginalColor) delete next.color
    const previous=paints.get(path)
    if (previous && (previous.color!==next.color || previous.material!==next.material || previous.replacement!==next.replacement))
      throw needsRebuild('Two surfaces using the same native shader have different edits.')
    paints.set(path,next)
  }
  if (!delta || delta.determinant()<=1e-10) throw needsRebuild('Mirrored or degenerate transforms cannot keep native winding.')
  const transform=same(delta,identity) ? identity : mirror.clone().multiply(delta).multiply(mirror)
  return {transform,paints}
}

function updatePoints(appr:Uint8Array,markers:Marker[]) {
  const hpts=new Block(appr).one('APPR').one('0003').one('HPTS')
  const points=new Map(hpts.all('HPNT').map(h=>[h.text(48,-1).toLowerCase(),chunk('HPNT',h.data)]))
  if (new Set(markers.map(m=>m.name.toLowerCase())).size!==markers.length) throw Error('Duplicate hardpoint name.')
  for (const m of markers) points.set(m.name.toLowerCase(),markerChunk(m))
  return transformAppearance(appr,identity,[...points.values()])
}

export async function preserveStatic(model:Model, project:Project, library:TreLibrary, source:NpcSource, stem:string,
  override=false, markers:Marker[]=[]):Promise<Record<string,Uint8Array>> {
  if (!/^[a-z0-9_]{1,40}$/.test(stem)) throw Error('Choose a valid file name.')
  const original=await resolveStatic(library,source.path,false,source.detail)
  const {transform,paints}=edits(model,project,original.root)
  const files:Record<string,Uint8Array>={}
  const shader=shaderCopies(library,stem,files)
  const active=new Set<string>(), copied=new Map<string,string>()
  const unique=[...paints.values()]
  const uniform=unique.length && unique.every(p=>p.color===unique[0].color && p.material===unique[0].material && !p.replacement)
    ? unique[0] : undefined
  let bytes=0
  async function visit(path:string, tx:T.Matrix4, top:boolean, depth=0):Promise<string> {
    const key=path+'|'+tx.elements.join(',')
    if (active.has(path) || depth>16 || copied.size>1024) throw Error('Invalid or oversized appearance dependency graph.')
    if (copied.has(key)) return copied.get(key)!
    if (!/^appearance\/[\w./ -]+\.(msh|lod|apt|cmp)$/.test(path) || path.includes('..') || !library.has(path))
      throw Error('Cannot preserve the original asset. Missing or unsupported '+path+'.')
    active.add(path)
    const extension=path.slice(-3)
    const folder=extension==='msh'?'mesh/':extension==='lod'?'lod/':extension==='cmp'?'component/':''
    const target=override && depth===0 ? path : 'appearance/'+folder+stem+(depth===0?'':'_part'+copied.size)+'.'+extension
    copied.set(key,target)
    const input=await library.read(path)
    bytes+=input.length
    if (bytes>96*1024*1024) throw Error('This model exceeds the native copy limit.')
    const raw=extension==='apt' || tx===identity ? input : transformNativeGeometry(input,tx)
    const file=new Block(raw), head=file.one(file.text(8,12)), body=head.one(head.text(8,12))
    const swaps=new Map<number,Uint8Array>()
    const appr=body.all('APPR')[0]
    if (appr) {
      const original=form('APPR',appr.data)
      let updated=transformAppearance(original,tx)
      if (top && markers.length) updated=updatePoints(updated,markers)
      swaps.set(appr.data.byteOffset-12,updated)
    } else if (extension!=='apt' && (!tx.equals(identity) || (top && markers.length)))
      throw needsRebuild('This older appearance has no APPR block.')
    if (extension==='msh') {
      const sps=body.one('SPS '), list=sps.all('0000')[0] ?? sps.one('0001')
      const count=list.one('CNT ').int()
      if (count<1 || count>128) throw Error('Invalid shader group count.')
      for (let i=1;i<=count;i++) {
        const field=list.one(String(i).padStart(4,'0')).one('NAME')
        const ref=trePath(field.text(0,-1))
        // Alternate distance shaders often use a different name. Apply a
        // uniform color change to those, retaining their own native effects.
        const fallback=uniform || {}
        const next=await shader(ref,paints.get(ref) ?? fallback)
        if (ref!==next) swaps.set(field.data.byteOffset-8,chunk('NAME',strings([next])))
      }
    } else {
      const tag=extension==='apt'?'NAME':extension==='lod'?'CHLD':'PART'
      const fields=(extension==='lod'?body.one('DATA'):body).all(tag)
      if (!fields.length) throw Error('No native child references in '+path)
      for (const field of fields) {
        const offset=tag==='CHLD'?4:0, end=field.data.indexOf(0,offset)
        if (end<=offset) throw Error('Invalid child reference in '+path)
        const name=trePath(field.text(offset,end))
        const full=name.startsWith('appearance/')
        let local=tx
        if (tag==='PART' && tx!==identity) {
          const basis=new T.Matrix4()
          for(let i=0;i<12;i++) basis.elements[(i%4)*4+(i>>2)]=field.float(end+1+4*i)
          if (Math.abs(basis.determinant())<1e-8) throw Error('Invalid component transform.')
          local=basis.clone().invert().multiply(tx).multiply(basis)
        }
        const ref=await visit(full?name:'appearance/'+name,local,top && extension==='apt',depth+1)
        swaps.set(field.data.byteOffset-8,chunk(tag,field.data.subarray(0,offset),
          strings([full?ref:ref.slice('appearance/'.length)]),field.data.subarray(end+1)))
      }
    }
    files[target]=replace(file,swaps)
    active.delete(path)
    return target
  }
  const first=await visit(source.path,transform,true)
  if (!override && !first.endsWith('.apt'))
    files['appearance/'+stem+'.apt']=form('APT ',form('0000',chunk('NAME',strings([first]))))
  return files
}
