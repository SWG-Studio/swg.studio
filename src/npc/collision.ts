import { Box3, Matrix4, Sphere, Vector3 } from 'three'
import { chunk, floats, form, numbers } from '../swg'

export type CollisionMode = 'solid' | 'mesh' | 'box' | 'sphere' | 'none'
export type CollisionGeometry = { positions:number[], indices:number[] }

// PRE-CU AppearanceTemplate::load_0003 uses positional extents. The visual
// bounds and collision shape can both be EXBX (or both NULL).
function sphere({center,radius}: Sphere) {
  return form('EXSP', form('0001', chunk('SPHR', floats([...center.toArray(),radius]))))
}

function box(bounds: Box3) {
  return form('EXBX', form('0001', sphere(bounds.getBoundingSphere(new Sphere())), chunk('BOX ', floats([...bounds.max.toArray(),...bounds.min.toArray()]))))
}

// Fit only the outer shell. A cutout material may surround a smaller opaque
// core. The signed solid angles must cover a full sphere, so an open bowl
// or a ring of vertices near the outer radius does not become a solid ball.
function roundShell(bounds:Box3, coords:Float32Array, triangles:number[]) {
  const size=bounds.getSize(new Vector3()), radius=Math.max(size.x,size.y,size.z)/2
  if (!radius || Math.min(size.x,size.y,size.z)<radius*1.98) return
  const center=bounds.getCenter(new Vector3()), a=new Vector3(), b=new Vector3(), c=new Vector3(), cross=new Vector3()
  let angle=0, count=0
  for(let i=0;i<triangles.length;i+=3) {
    a.fromArray(coords,3*triangles[i]).sub(center)
    b.fromArray(coords,3*triangles[i+1]).sub(center)
    c.fromArray(coords,3*triangles[i+2]).sub(center)
    const u=a.length(), v=b.length(), w=c.length()
    if (Math.max(u,v,w)<radius*.99) continue
    if (Math.min(u,v,w)<radius*.99 || Math.max(u,v,w)>radius*1.01) return
    angle+=2*Math.atan2(a.dot(cross.crossVectors(b,c)),u*v*w+a.dot(b)*w+b.dot(c)*u+c.dot(a)*v)
    count++
  }
  if (count>=32 && Math.abs(Math.abs(angle)-4*Math.PI)<.0001) return sphere(new Sphere(center,radius))
}

// A single enclosing box can close a doorway or the gap between two props.
// Divide long axes into thirds, then bound only triangles overlapping each
// cell. Keep the native collision set small (at most 27 movement boxes).
function movementBoxes(bounds:Box3, coords:Float32Array, triangles:number[]) {
  const size=bounds.getSize(new Vector3())
  const [nx,ny,nz]=size.toArray().map(n=>n>1?3:1)
  const count=nx*ny*nz
  if (count===1) return [box(bounds)]
  const step=size.divide(new Vector3(nx,ny,nz))
  const cells=Array.from({length:count},()=>new Box3())
  const tri=new Box3(), p=new Vector3()
  const cell=(x:number,axis:number,n:number)=>n===1?0:
    Math.max(0,Math.min(n-1,Math.floor((x-bounds.min.getComponent(axis))/step.getComponent(axis))))
  for (let i=0;i<triangles.length;i+=3) {
    tri.makeEmpty()
    for(let k=0;k<3;k++) tri.expandByPoint(p.fromArray(coords,3*triangles[i+k]))
    const xMax=cell(tri.max.x,0,nx), yMax=cell(tri.max.y,1,ny), zMax=cell(tri.max.z,2,nz)
    for(let z=cell(tri.min.z,2,nz);z<=zMax;z++)
      for(let y=cell(tri.min.y,1,ny);y<=yMax;y++)
        for(let x=cell(tri.min.x,0,nx);x<=xMax;x++)
          cells[x+nx*(y+ny*z)].union(tri)
  }
  // A closed box leaves only its middle cell empty.
  if (cells.filter(c=>c.isEmpty()).length<=(count===27?1:0)) return [box(bounds)]
  const result:Uint8Array[]=[]
  cells.forEach((part,i)=>{
    if (part.isEmpty()) return
    const min=new Vector3(i%nx, Math.floor(i/nx)%ny, Math.floor(i/(nx*ny))).multiply(step).add(bounds.min)
    const clipped=part.intersect(new Box3(min,min.clone().add(step)))
    if (!clipped.isEmpty()) result.push(box(clipped))
  })
  return result.length?result:[box(bounds)]
}

function mesh({positions,indices}:CollisionGeometry, solidBounds?:Box3) {
  if (!positions.length || !indices.length || positions.length%3 || indices.length%3 || indices.length>1500000 || positions.length>4500000)
    throw Error('Use indexed collision geometry with at most 500,000 triangles.')
  const coords = new Float32Array(positions), limit = coords.length/3
  if (!coords.every(Number.isFinite)) throw Error('Invalid collision vertex.')
  const a=new Vector3(), b=new Vector3(), c=new Vector3()
  const triangles:number[] = []
  for (let i=0; i<indices.length; i+=3) {
    const p=indices[i], q=indices[i+1], r=indices[i+2]
    if (![p,q,r].every(v=>Number.isInteger(v) && v>=0 && v<limit)) throw Error('Collision index outside the vertex array.')
    a.fromArray(coords,3*p)
    b.fromArray(coords,3*q).sub(a)
    c.fromArray(coords,3*r).sub(a)
    if (b.cross(c).lengthSq()>0) triangles.push(p,q,r)
  }
  if (!triangles.length) throw Error('Collision geometry needs a non-degenerate triangle.')
  // IndexedTriangleList derives both counts from byte lengths. Do not
  // prefix counts as in MESH/VTXA, or narrow indices to 16 bits.
  const exact=form('CMSH',form('0000',form('IDTL',form('0000',
    chunk('VERT',floats(positions)),chunk('INDX',numbers(triangles))))))
  if (!solidBounds) return exact
  // PRE-CU uses CMSH for ray hits, but CollisionDetect::testExtents and
  // CollisionResolve::explodeExtent skip ET_Mesh for player movement.
  // CMPT accepts hits on any child. DTAL would require every child to hit.
  const round=roundShell(solidBounds,coords,triangles)
  const proxies=round?[round]:movementBoxes(solidBounds,coords,triangles)
  return form('CMPT',form('0000',form('CPST',form('0000',...proxies,exact))))
}

/** All vertices, winding, bounds and HPNT chunks are already in SWG space. */
export function buildAppearance(bounds:Box3, points:Uint8Array[], mode:CollisionMode, geometry?:CollisionGeometry):Uint8Array {
  if (bounds.isEmpty()) throw Error('The appearance has no bounds.')
  const visual = box(bounds)
  let collision:Uint8Array
  switch (mode) {
    case 'none': collision=form('NULL'); break
    case 'sphere': collision=sphere(bounds.getBoundingSphere(new Sphere())); break
    case 'box': collision=visual; break
    case 'solid':
    case 'mesh':
      if (!geometry) throw Error('Supply triangles for mesh collision.')
      collision=mesh(geometry,mode==='solid'?bounds:undefined)
      break
    default: throw Error('Unknown collision type.')
  }
  return form('APPR',form('0003',visual,collision,hardpoints(points),form('FLOR',chunk('DATA',new Uint8Array([0])))))
}

// Retain original byte slices including the IFF header. This lets transforms
// replace numbers in a private copy without reordering native forms.
type Part = { tag:string, raw:Uint8Array, data:Uint8Array, form:boolean }
const text = new TextDecoder()
function check(ok:unknown):asserts ok {
  if (!ok) throw Error('Invalid SWG appearance, extent or hardpoint data.')
}
function parts(bytes:Uint8Array) {
  const list:Part[] = [], view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  for (let at=0; at<bytes.length;) {
    check(list.length<4096 && at+8<=bytes.length)
    const end=at+8+view.getUint32(at+4), form=view.getUint32(at)===0x464f524d
    const start=at+(form?12:8), name=form?at+8:at
    check(end>=start && end<=bytes.length)
    list.push({tag:text.decode(bytes.subarray(name,name+4)),form,raw:bytes.subarray(at,end),data:bytes.subarray(start,end)})
    at=end
  }
  return list
}
function only(bytes:Uint8Array, tag:string, form=true) {
  const partsHere=parts(bytes)
  check(partsHere.length===1 && partsHere[0].tag===tag && partsHere[0].form===form)
  return partsHere[0].data
}
function view(p:Part) { return new DataView(p.data.buffer,p.data.byteOffset,p.data.length) }
function read(data:DataView, at:number) {
  const n=data.getFloat32(at,true)
  check(Number.isFinite(n))
  return n
}
function write(data:DataView, at:number, n:number) {
  check(Number.isFinite(Math.fround(n)))
  data.setFloat32(at,n,true)
}
function vertex(data:DataView, at=0) { return new Vector3(read(data,at),read(data,at+4),read(data,at+8)) }
function writeVertex(data:DataView,at:number,v:Vector3) {
  write(data,at,v.x); write(data,at+4,v.y); write(data,at+8,v.z)
}

function point(p:Part, transform?:Matrix4) {
  check(p.tag==='HPNT' && !p.form && p.data.length>49 && p.data.length<=304 && p.data.indexOf(0,48)===p.data.length-1)
  const d=view(p), matrix=new Matrix4()
  for (let i=0;i<12;i++) matrix.elements[(i%4)*4+(i>>2)]=read(d,i*4)
  if (transform) {
    matrix.premultiply(transform)
    // Preserve the socket's forward direction and re-orthogonalize its
    // up vector. Hardpoint rotations must never contain object scale.
    const z=new Vector3().setFromMatrixColumn(matrix,2).normalize()
    const x=new Vector3().setFromMatrixColumn(matrix,1).cross(z).normalize()
    check(x.lengthSq()>.99 && z.lengthSq()>.99)
    const y=new Vector3().crossVectors(z,x), t=new Vector3().setFromMatrixPosition(matrix)
    matrix.makeBasis(x,y,z).setPosition(t).transpose()
    for (let i=0;i<12;i++) write(d,i*4,matrix.elements[i])
  }
  return text.decode(p.data.subarray(48,-1))
}
function hardpoints(points:Uint8Array[]) {
  check(points.length<=4096)
  const names=new Set<string>()
  for (const bytes of points) {
    const list=parts(bytes)
    check(list.length===1)
    const name=point(list[0]).toLowerCase()
    if (names.has(name)) throw Error('Duplicate hardpoint '+name)
    names.add(name)
  }
  return form('HPTS',...points)
}

/** Validate an IDTL and transform its vertices in place in a private output copy. */
export function transformTriangleList(bytes:Uint8Array, matrix?:Matrix4) {
  const data=parts(only(only(bytes,'IDTL'),'0000'))
  check(data.length===2 && data[0].tag==='VERT' && !data[0].form && data[1].tag==='INDX' && !data[1].form)
  const vertices=view(data[0]), indices=view(data[1])
  check(vertices.byteLength>0 && indices.byteLength>0 && !(vertices.byteLength%12) && !(indices.byteLength%12))
  const count=vertices.byteLength/12
  for (let at=0;at<vertices.byteLength;at+=12) {
    const v=vertex(vertices,at)
    if (matrix) writeVertex(vertices,at,v.applyMatrix4(matrix))
  }
  for (let at=0;at<indices.byteLength;at+=4) check(indices.getUint32(at,true)<count)
  if (matrix && matrix.determinant()<0) for (let at=0;at<indices.byteLength;at+=12) {
    const first=indices.getUint32(at,true)
    indices.setUint32(at,indices.getUint32(at+8,true),true)
    indices.setUint32(at+8,first,true)
  }
  return indices.byteLength/12
}

function compatible(ok:boolean,shape:string) {
  if (!ok) throw Error('This transform cannot preserve the native '+shape+'. Rebuild collision or adjust the transform.')
}
function transformExtent(p:Part, collision:boolean, matrix?:Matrix4, depth=0):number {
  check(p.form && depth<16)
  if (p.tag==='NULL') { check(!p.data.length); return 0 }
  if (p.tag==='CMSH') return transformTriangleList(only(p.data,'0000'),matrix)
  if (p.tag==='CMPT' || p.tag==='DTAL') {
    const children=parts(only(only(only(p.data,'0000'),'CPST'),'0000'))
    check(children.length>0)
    return children.reduce((n,child)=>n+transformExtent(child,collision,matrix,depth+1),0)
  }
  if (p.tag==='EXBX' || p.tag==='EXSP') {
    const version=parts(p.data)
    check(version.length===1 && version[0].form && /^000[01]$/.test(version[0].tag))
    const fields=parts(version[0].data), legacy=version[0].tag==='0000'
    const isBox=p.tag==='EXBX'
    if (isBox) {
      const field=fields[legacy ? 0 : 1]
      check(field && !field.form && field.tag==='BOX ' && field.data.length===24)
      const d=view(field), bounds=new Box3(vertex(d,12),vertex(d))
      check(!bounds.isEmpty())
      if (matrix) {
        if (collision) for (let i=0;i<3;i++) {
          const axis=new Vector3().setFromMatrixColumn(matrix,i).normalize()
          compatible(Math.max(Math.abs(axis.x),Math.abs(axis.y),Math.abs(axis.z))>1-1e-10,'axis-aligned collision box')
        }
        bounds.applyMatrix4(matrix)
        writeVertex(d,0,bounds.max); writeVertex(d,12,bounds.min)
      }
      if (!legacy) {
        check(fields.length===2 && fields[0].tag==='EXSP')
        transformExtent(fields[0],false,matrix,depth+1)
        return 0
      }
    }
    const center=fields[isBox?1:0], radius=fields.at(-1)!
    check(fields.length===Number(isBox)+(legacy?2:1) && !center.form && !radius.form)
    check(legacy ? center.tag==='CNTR' && center.data.length===12 && radius.tag==='RADI' && radius.data.length===4
      : center.tag==='SPHR' && center.data.length===16)
    const at=legacy?0:12, r=read(view(radius),at), position=vertex(view(center))
    check(r>=0)
    if (matrix) {
      const scale=new Vector3().setFromMatrixScale(matrix)
      if (collision) compatible(Math.max(...scale.toArray())-Math.min(...scale.toArray())<1e-6*matrix.getMaxScaleOnAxis(),'sphere')
      writeVertex(view(center),0,position.applyMatrix4(matrix))
      write(view(radius),at,r*matrix.getMaxScaleOnAxis())
    }
    return 0
  }
  if (p.tag==='XCYL') {
    const bytes=only(only(p.data,'0000'),'CYLN',false)
    check(bytes.length===20)
    const d=new DataView(bytes.buffer,bytes.byteOffset,20)
    const base=vertex(d), radius=read(d,12), height=read(d,16)
    check(radius>=0 && height>=0)
    if (matrix) {
      const scale=new Vector3().setFromMatrixScale(matrix), up=new Vector3().setFromMatrixColumn(matrix,1)
      compatible(Math.abs(up.y)>=(1-1e-10)*scale.y && Math.abs(scale.x-scale.z)<1e-6*scale.x,'vertical cylinder')
      if (up.y<0) base.y+=height
      writeVertex(d,0,base.applyMatrix4(matrix))
      write(d,12,radius*scale.x); write(d,16,height*scale.y)
    }
    return 0
  }
  if (matrix) throw Error('Unsupported native extent '+p.tag+'. Rebuild collision before transforming this model.')
  return 0
}

const shapes:Record<string,string> = { NULL:'none', EXBX:'box', EXSP:'sphere', XCYL:'cylinder', CMSH:'mesh', CMPT:'compound', DTAL:'detail' }
function collisionName(collision?:Part) {
  if (!collision) return 'none'
  if (collision.tag==='CMPT') {
    const children=parts(only(only(only(collision.data,'0000'),'CPST'),'0000'))
    const proxies=children.slice(0,-1)
    if (children.at(-1)?.tag==='CMSH' && proxies.length) {
      if (proxies.length===1 && proxies[0].tag==='EXSP') return 'mesh + sphere'
      if (proxies.every(p=>p.tag==='EXBX')) return proxies.length===1?'mesh + box':'mesh + '+proxies.length+' boxes'
    }
  }
  return shapes[collision.tag] ?? collision.tag
}
function appearance(appr:Uint8Array) {
  const top=parts(only(appr,'APPR'))
  check(top.length===1 && top[0].form && /^000[1-3]$/.test(top[0].tag))
  const version=top[0].tag, fields=parts(top[0].data)
  const extent=fields[0], collision=version==='0003'?fields[1]:undefined
  check(extent?.form && (version!=='0003' || collision?.form))
  const hardpoints=fields.find(f=>f.tag==='HPTS')
  const floor=fields.find(f=>f.tag==='FLOR')
  const data=floor && only(floor.data,'DATA',false)
  if (data) check(data.length>=1 && (!data[0] || data.length>=3 && data.at(-1)===0))
  return {version,fields,extent,collision,hardpoints,floor:data?.[0]?text.decode(data.subarray(1,-1)):undefined}
}

export function appearanceInfo(appr:Uint8Array) {
  const {extent,collision,hardpoints,floor}=appearance(appr)
  transformExtent(extent,false)
  return {
    extent:shapes[extent.tag] ?? extent.tag,
    collision:collisionName(collision),
    triangles:collision ? transformExtent(collision,true) : 0,
    hardpoints:hardpoints?parts(hardpoints.data).map(p=>point(p)):[],
    floor,
  }
}

/** The input is the complete native FORM APPR. Socket overrides, if supplied,
 * are HPNT chunks in the output coordinate frame. No game bytes are mutated. */
export function transformAppearance(appr:Uint8Array, transform:Matrix4, points?:Uint8Array[]) {
  const out=new Uint8Array(appr), identity=transform.equals(new Matrix4())
  if (identity && !points) return out
  const {version,fields,extent,collision,hardpoints:original,floor}=appearance(out)
  if (!identity) {
    const e=transform.elements
    check(e.every(Number.isFinite) && !e[3] && !e[7] && !e[11] && e[15]===1 && Math.abs(transform.determinant())>1e-15)
    const axes=[0,1,2].map(i=>new Vector3().setFromMatrixColumn(transform,i).normalize())
    compatible(axes.every((axis,i)=>Math.abs(axis.dot(axes[(i+1)%3]))<1e-5),'extents under shear')
    if (floor) throw Error('This model uses the external floor '+floor+'. Keep its original transform or rebuild the floor separately.')
    if (fields.some(f=>f!==extent && f!==collision && f!==original && f.tag!=='FLOR'))
      throw Error('Unsupported native appearance field. Keep the original transform.')
    transformExtent(extent,false,transform)
    if (collision) transformExtent(collision,true,transform)
    if (!points && original) for (const p of parts(original.data)) point(p,transform)
  }
  if (!points) return out
  const blocks=fields.map(p=>p.raw)
  if (original) blocks[fields.indexOf(original)]=hardpoints(points)
  else blocks.splice(collision?2:1,0,hardpoints(points))
  return form('APPR',form(version,...blocks))
}
