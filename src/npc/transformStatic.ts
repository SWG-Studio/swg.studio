import { Matrix3, Matrix4, Vector3 } from 'three'
import { Block } from '../swgImport'
import { transformTriangleList } from './collision'

function check(ok:unknown, section:string):asserts ok {
  if (!ok) throw Error('Invalid or unsupported native '+section+' geometry. Rebuild the model or use a supported original.')
}
function get(b:Block, i:number, out:Vector3) {
  return out.set(b.float(i),b.float(i+4),b.float(i+8))
}
function put(b:Block, i:number, v:Vector3) {
  for (let k=0;k<3;k++) {
    const value=Math.fround(v.getComponent(k))
    check(Number.isFinite(value),'vertex')
    b.view.setFloat32(i+4*k,value,true)
  }
}

// ShaderPrimitiveSetTemplate versions 0 and 1 differ in index width.
// SIDX stores one sort direction and a counted index list per camera view.
function sortDirections(b:Block, width:number, count:number, normals?:Matrix3) {
  const n=b.int(), v=new Vector3()
  check(n>0 && n<=1024,'SIDX')
  let offset=4
  for (let i=0;i<n;i++) {
    check(offset+16<=b.data.length && b.int(offset+12)===count,'SIDX')
    // Sorting uses the projection onto the direction. Transform its
    // plane normal so the order remains valid for scaled coordinates.
    if (normals) put(b,offset,get(b,offset,v).applyNormalMatrix(normals))
    offset+=16+width*count
  }
  check(offset===b.data.length,'SIDX')
}

function primitive(part:Block, legacy:boolean, width:number, matrix:Matrix4, normals?:Matrix3) {
  const info=part.one('INFO'), vtx=part.one('VTXA')
  check(info.int()===9 && (legacy || info.data[4]===1),'triangle list')
  const body=vtx.all('0003')[0] ?? vtx.one('0002')
  const format=body.one('INFO'), data=body.one('DATA')
  const flags=format.int(), count=format.int(4), sets=(flags>>>8)&15
  check((flags&0xf7)===5 && sets<=8 && count>0 && count<=65535,'VTXA')
  let stride=flags&8?28:24, tangent=0
  for (let i=0;i<sets;i++) {
    const size=((flags>>>(12+2*i))&3)+1
    // Maya's static writer appends the DOT3 tangent in the last set.
    // Its fourth float is the handedness, independent of rotation.
    if (size===4 && i===sets-1) tangent=stride
    stride+=4*size
  }
  check(stride*count===data.data.length,'VTXA')
  const index=part.one('INDX'), length=legacy?index.data.length/4:index.int()
  check(length>0 && length%3===0 && length*width+(legacy?0:4)===index.data.length,'INDX')
  const sorted=part.all('SIDX')
  check(sorted.length===Number(!legacy && !!info.data[5]),'SIDX')
  if (sorted.length) sortDirections(sorted[0],width,length,normals)
  const v=new Vector3()
  for(let i=0; i<data.data.length; i+=stride) {
    put(data,i,get(data,i,v).applyMatrix4(matrix))
    if (normals) {
      put(data,i+12,get(data,i+12,v).applyNormalMatrix(normals))
      if (tangent) {
        // The original Pre-CU exporter sometimes stored a full quiet-NaN
        // triplet for undefined DOT3 frames on degenerate UVs. Preserve that
        // exact marker, but never treat arbitrary non-finite geometry as valid.
        const at=i+tangent
        if (data.view.getUint32(at,true)===0xffc00000 && data.view.getUint32(at+4,true)===0xffc00000 &&
          data.view.getUint32(at+8,true)===0xffc00000) continue
        put(data,at,get(data,at,v).transformDirection(matrix))
      }
    }
  }
}

/** Work in native coordinates on a private copy. APPR, aliases, component
 * transforms and detail paths are handled separately by the graph writer. */
export function transformNativeGeometry(bytes:Uint8Array, matrix:Matrix4):Uint8Array {
  const out=new Uint8Array(bytes)
  if (matrix.equals(new Matrix4())) return out
  const e=matrix.elements
  check(e.every(Number.isFinite) && !e[3] && !e[7] && !e[11] && e[15]===1 && matrix.determinant()>1e-15,'transform')
  const source=new Block(out), tag=source.text(8,12)
  check(source.text(0,4)==='FORM' && source.view.getUint32(4)+8===bytes.length && ['MESH','DTLA','CMPA'].includes(tag),'static')
  const root=source.one(tag), version=root.text(8,12), body=root.one(version)
  check((tag==='DTLA'?/^000[1-8]$/:/^000[3-5]$/).test(version),tag)
  if (tag==='MESH') {
    const sps=body.one('SPS '), legacy=!!sps.all('0000').length
    const groups=sps.one(legacy?'0000':'0001'), count=groups.one('CNT ').int()
    check(count>0 && count<=128,'SPS')
    const normals=new Matrix3().setFromMatrix4(matrix).equals(new Matrix3()) ? undefined : new Matrix3().getNormalMatrix(matrix)
    for (let i=1;i<=count;i++) {
      const group=groups.one(String(i).padStart(4,'0')), wide=group.all('0000'), small=group.all('0001')
      check(wide.length+small.length>0 && wide.length+small.length===group.one('INFO').int(),'primitive')
      for (const part of wide) primitive(part,legacy,4,matrix,normals)
      for (const part of small) primitive(part,legacy,legacy?4:2,matrix,normals)
    }
  }
  for (const shape of ['RADR','TEST','WRIT']) {
    for (const node of body.all(shape)) {
      const info=node.one('INFO')
      check(info.data.length===4 && node.all('IDTL').length===Number(!!info.int()),shape)
      if (info.int()) {
        const data=node.one('IDTL').data
        transformTriangleList(new Uint8Array(data.buffer,data.byteOffset-12,data.length+12),matrix)
      }
    }
  }
  return out
}
