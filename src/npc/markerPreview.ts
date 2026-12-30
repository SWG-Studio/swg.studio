import * as T from 'three'
import type { Model } from '../project'
import type { Marker, StaticOptions } from './staticWrite'

/** Defaults for a +Z facing SWG model. Both the UI and writer use these
 * positions. Authored sockets always have priority over inferred sockets. */
export function suggestedMarkers(bounds:T.Box3,mode:StaticOptions['attachments']) {
  const result:Marker[]=[]
  const middle=bounds.getCenter(new T.Vector3())
  const add=(name:string,x:number,y:number,z:number)=>result.push({name,x,y,z,rx:0,ry:0,rz:0})
  if (mode==='weapon') {
    add('muzzle',middle.x,middle.y,bounds.max.z)
    add('scope',middle.x,bounds.max.y,middle.z)
    add('stock',middle.x,middle.y,bounds.min.z)
  } else if (mode==='prop') add('attach',middle.x,bounds.min.y,middle.z)
  return result
}

const reflect=new T.Matrix4().makeScale(-1,1,1)
export function previewMarkers(model:Model,mode:StaticOptions['attachments']) {
  if (mode==='none') return []
  const bounds=new T.Box3(), points=new Map<string,Marker>(), v=new T.Vector3()
  model.root.updateWorldMatrix(true,true)
  model.root.traverseVisible(node=>{
    const name=node.userData.swgHardpoint ?? (/^hp_[\w.-]+$/i.test(node.name) ? node.name.slice(3) : undefined)
    if (typeof name==='string' && /^[a-zA-Z][\w.-]{0,62}$/.test(name) && !points.has(name.toLowerCase())) {
      const m=node.matrixWorld.clone().premultiply(reflect).multiply(reflect)
      const {x,y,z}=new T.Vector3().setFromMatrixPosition(m)
      const r=new T.Euler().setFromRotationMatrix(new T.Matrix4().extractRotation(m),'XYZ')
      points.set(name.toLowerCase(),{name,x,y,z,rx:r.x*180/Math.PI,ry:r.y*180/Math.PI,rz:r.z*180/Math.PI})
    }
    if (node instanceof T.Mesh && model.original.has(node) && (mode==='weapon'||mode==='prop')) {
      const g=node.geometry
      for(let i=0;i<g.attributes.position.count;i++) {
        node.getVertexPosition(i,v).applyMatrix4(node.matrixWorld)
        v.x*=-1
        bounds.expandByPoint(v)
      }
    }
  })
  if (!bounds.isEmpty()) for (const p of suggestedMarkers(bounds,mode)) if (!points.has(p.name)) points.set(p.name,p)
  return [...points.values()]
}
