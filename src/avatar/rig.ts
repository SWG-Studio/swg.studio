import * as T from 'three/webgpu'
import { materialOpacity, screenUV, texture } from 'three/tsl'
import { AvatarPhysics } from './physics'
import { LayerMotion } from './materialMotion'
import { LayerContacts, type ContactPart } from './layerContacts'
import type { RigMaterial } from '../rigMaterials'
import { correctionAt, type Corrections } from './corrections'
import { earControls, earFrame, earParts, shapeEar } from './ears'
import { unpack, type AvatarData, type Values } from './keyforms'

type Part = ContactPart & {
  mesh:T.Mesh<T.BufferGeometry,T.MeshBasicNodeMaterial>
  geometry:T.BufferGeometry; material:T.MeshBasicNodeMaterial
  forms:Float32Array
}
type Mask = {scene:T.Scene; target:T.RenderTarget; proxy:T.Mesh; source:Part}

export function driveFace(p:Values,weights:Values) {
  const w=(key:string)=>weights[key]||0
  for(const side of ['Left','Right']) {
    const suffix=side[0]
    p['ParamEye'+suffix+'Open']=(1-w('eyeBlink'+side))*(1+.3*w('eyeWide'+side))
    p['ParamEye'+suffix+'Smile']=Math.max(w('eyeSquint'+side),w('cheekSquint'+side))
    p['ParamBrow'+suffix+'Y']=w('browInnerUp')*.55+w('browOuterUp'+side)*.65-w('browDown'+side)
    p['ParamBrow'+suffix+'Angle']=w('browInnerUp')-w('browOuterUp'+side)
  }
  p.ParamEyeBallX=w('eyeLookOutLeft')+w('eyeLookInRight')-w('eyeLookInLeft')-w('eyeLookOutRight')
  p.ParamEyeBallY=w('eyeLookUpLeft')+w('eyeLookUpRight')-w('eyeLookDownLeft')-w('eyeLookDownRight')
  p.ParamMouthOpenY=w('jawOpen')*1.55-w('mouthClose')*.6
  p.ParamMouthForm=(w('mouthSmileLeft')+w('mouthSmileRight')-w('mouthFrownLeft')-w('mouthFrownRight'))*.65-w('mouthPucker')*.75
}

export class AvatarRig {
  root=new T.Group()
  head=new T.Bone()
  readonly parameters: AvatarData['parameters']
  readonly corrections=new Map<T.Object3D,Corrections>()
  readonly rigMaterials=new Map<T.Object3D,RigMaterial>()
  private parts:Part[]=[]
  private masks:Mask[]=[]
  private physics?:AvatarPhysics
  private contacts:LayerContacts
  private previous:Values={}
  private constructor(public data:AvatarData) {
    this.contacts=new LayerContacts(data)
    this.parameters=data.layers.some(l=>/^Ear[RL]$/.test(l.id)) ?
      [...data.parameters,...earControls.filter(p=>!data.parameters.some(k=>k.id===p.id))]:data.parameters
    this.head.name='Head'
    if(data.generation)this.head.position.x=(data.pivot[0]-data.width/2)/data.ppu
    this.head.position.y=(data.height-data.pivot[1])/data.ppu
    this.root.add(this.head)
    if(data.physics)this.physics=new AvatarPhysics(data.physics)
  }

  static async create(data:AvatarData) {
    const forms=await unpack(data)
    const rig=new AvatarRig(data)
    const loader=new T.TextureLoader()
    const atlas=await Promise.all(data.atlas.map(async url=>{
      const map=await loader.loadAsync(url)
      if(map.image.width>4096 || map.image.height>4096)throw Error('Atlas exceeds 4096 pixels.')
      map.colorSpace=T.SRGBColorSpace
      map.flipY=false
      return map
    }))
    let offset=0
    for(const definition of data.layers) {
      const {id,bindings,order,indices,uvs}=definition
      const geometry=new T.BufferGeometry()
      geometry.setIndex(indices)
      geometry.setAttribute('uv',new T.Float32BufferAttribute(uvs,2))
      geometry.setAttribute('position',new T.BufferAttribute(new Float32Array(uvs.length*1.5),3).setUsage(T.DynamicDrawUsage))
      const material=new T.MeshBasicNodeMaterial({map:atlas[definition.texture],color:definition.tint??'#ffffff',side:T.DoubleSide,
        transparent:true,depthWrite:false,toneMapped:false,forceSinglePass:true})
      const mesh=new T.Mesh(geometry,material)
      mesh.name=id
      mesh.renderOrder=order+1
      mesh.frustumCulled=false
      const sample=new Float32Array(uvs.length+1)
      const count=bindings.reduce((n,b)=>n*b.keys.length,sample.length)
      const motion=new LayerMotion(definition,data,rig.physics?.outputIds)
      if(definition.rigMaterial)rig.rigMaterials.set(mesh,definition.rigMaterial)
      rig.parts.push({mesh,definition,geometry,material,forms:forms.subarray(offset,offset+count),sample,motion,dx:0,dy:0})
      offset+=count
      rig.root.add(mesh)
    }
    // Draw each shared clipping surface once. Its deformed alpha is sampled at
    // the same screen pixel by all dependents, including during camera zoom.
    for(const id of new Set(data.layers.flatMap(l=>l.maskIds))) {
      const source=rig.parts.find(p=>p.definition.id===id)!
      const scene=new T.Scene()
      const proxy=new T.Mesh(source.geometry,source.material)
      proxy.matrixAutoUpdate=false
      proxy.frustumCulled=false
      scene.add(proxy)
      const target=new T.RenderTarget(1,1,{depthBuffer:false})
      rig.masks.push({scene,target,proxy,source})
      for(const part of rig.parts) if(part.definition.maskIds.includes(id))
        part.material.opacityNode=materialOpacity.mul(texture(target.texture,screenUV).a)
    }
    rig.pose({})
    return rig
  }

  pose(manual:Values,rotation?:T.Quaternion,weights?:Values,seconds?:number) {
    const {pivot,rollDegrees,width,height,ppu}=this.data
    const parameters=this.parameters
    const values:Values={}
    for(const p of parameters)values[p.id]=manual[p.id]??p.default
    // The head controller also accepts normal keyed Euler animation.
    const angles=new T.Euler().setFromQuaternion(rotation??this.head.quaternion,'YXZ')
    const deg=T.MathUtils.radToDeg
    values.ParamAngleX=(values.ParamAngleX||0)+deg(angles.y)
    values.ParamAngleY=(values.ParamAngleY||0)-deg(angles.x)*1.45
    values.ParamAngleZ=rollDegrees ? (values.ParamAngleZ||0)-deg(angles.z)*30/rollDegrees : 0
    if(rotation) {
      values.ParamBodyAngleX=(values.ParamBodyAngleX||0)+values.ParamAngleX*.18
      values.ParamBodyAngleY=(values.ParamBodyAngleY||0)+values.ParamAngleY*.15
      values.ParamBodyAngleZ=(values.ParamBodyAngleZ||0)+values.ParamAngleZ*.16
      if(seconds!==undefined)values.ParamBreath=(values.ParamBreath||0)+.32*(1-Math.cos(seconds*Math.PI/2))
    }
    if(weights)driveFace(values,weights)
    const clamp=()=>{for(const p of parameters)values[p.id]=T.MathUtils.clamp(values[p.id],p.min,p.max)}
    clamp()
    const inputs=seconds===undefined?values:{...values}
    if(seconds!==undefined) {
      // Treat secondary controls as trim on top of the simulated movement.
      this.physics?.apply(values,seconds)
      for(const p of parameters)if(values[p.id]!==inputs[p.id])values[p.id]+=inputs[p.id]-p.default
      clamp()
    }
    else this.physics?.reset()
    const changed=new Set(parameters.filter(p=>this.previous[p.id]!==values[p.id]).map(p=>p.id))
    const radians=T.MathUtils.degToRad(values.ParamAngleZ*rollDegrees/30)
    const co=Math.cos(radians),si=Math.sin(radians)
    const earChange=earControls.some(p=>changed.has(p.id)) || changed.has('ParamAngleX') || changed.has('ParamAngleY')
      || changed.has('ParamEarR') || changed.has('ParamEarL')
    const first=!Object.keys(this.previous).length
    const dirty=new Set<Part>()
    for(const part of this.parts){
      const l=part.definition
      const [dx,dy]=correctionAt(this.corrections.get(part.mesh),values,parameters)
      const responding=part.motion.update(this.rigMaterials.get(part.mesh),seconds,inputs,values)
      const moved=dx!==part.dx || dy!==part.dy
      part.dx=dx
      part.dy=dy
      if(first || moved || responding || (earChange && earParts.test(l.id))
        || (l.roll && changed.has('ParamAngleZ')) || l.bindings.some(b=>changed.has(b.id))){
        part.motion.sample(part.forms,part.sample,values)
        dirty.add(part)
      }
      // An obstacle can move while the garment stays still. Discard only
      // the previous contact result, keeping the unclipped animation sample.
      if(part.clipped){
        dirty.add(part)
        part.clipped=undefined
      }
    }
    const ears=new Map<string,ReturnType<typeof earFrame>>()
    if(earControls.some(p=>values[p.id]))for(const part of this.parts)
      if(/^Ear[RL]$/.test(part.definition.id))ears.set(part.definition.id.slice(-1),earFrame(part.sample))
    if(seconds!==undefined && this.rigMaterials.size)this.contacts.solve(this.parts,this.rigMaterials,{co,si,values,ears})
    for(const part of this.parts) {
      if(!part.clipped && !dirty.has(part))continue
      const {definition:l,geometry,material,dx,dy}=part
      const sample=part.clipped??part.sample
      material.opacity=T.MathUtils.clamp(sample[0],0,1)
      const pos=geometry.attributes.position
      const side=l.id.slice(-1), ear=earParts.test(l.id)?ears.get(side):undefined
      for(let j=0;j<pos.count;j++) {
        let x=sample[2*j+1], y=sample[2*j+2]
        if(ear)[x,y]=shapeEar(ear,side==='R'?-1:1,values,x,y)
        x+=dx
        y+=dy
        if(l.roll && radians) {
          const a=x-pivot[0],b=y-pivot[1]
          x=pivot[0]+co*a-si*b
          y=pivot[1]+si*a+co*b
        }
        pos.setXYZ(j,(x-width/2)/ppu,(height-y)/ppu,0)
      }
      pos.needsUpdate=true
      geometry.boundingBox=null
      geometry.boundingSphere=null
    }
    this.previous=values
  }
  masksFor(renderer:T.WebGPURenderer,camera:T.Camera) {
    const old=renderer.getRenderTarget()
    const clear=renderer.getClearColor(new T.Color()),alpha=renderer.getClearAlpha()
    const {x,y}=renderer.getDrawingBufferSize(new T.Vector2())
    const scale=Math.min(1,1920/Math.max(x,y))
    this.root.updateWorldMatrix(true,true)
    try {
      renderer.setClearColor(0,0)
      for(const {scene,target,source,proxy} of this.masks) {
        target.setSize(Math.max(1,Math.round(x*scale)),Math.max(1,Math.round(y*scale)))
        proxy.matrix.copy(source.mesh.matrixWorld)
        proxy.matrixWorldNeedsUpdate=true
        proxy.visible=source.mesh.visible
        renderer.setRenderTarget(target)
        renderer.render(scene,camera)
      }
    } finally {
      renderer.setRenderTarget(old)
      renderer.setClearColor(clear,alpha)
    }
  }
  dispose(){this.masks.forEach(m=>m.target.dispose())}
}
