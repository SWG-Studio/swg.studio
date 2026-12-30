import * as T from 'three/webgpu'
import { abs, dot, max, mix, normalView, output, positionViewDirection, screenUV, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl'
import type { Model } from '../project'

// Shade in camera space so a turning actor stays in the same illustrated light.
// Keep authored unlit layers (including lashes, lips and irises) intact.
function painted(source:T.Material) {
  if(!(source instanceof T.MeshStandardMaterial))return source
  const mat=new T.MeshBasicNodeMaterial()
  mat.map=source.map
  mat.alphaMap=source.alphaMap
  mat.alphaTest=source.alphaTest
  mat.vertexColors=source.vertexColors
  mat.side=source.side
  mat.transparent=source.transparent
  mat.depthTest=source.depthTest
  mat.depthWrite=source.depthWrite
  mat.blending=source.blending
  mat.polygonOffset=source.polygonOffset
  mat.polygonOffsetFactor=source.polygonOffsetFactor
  mat.polygonOffsetUnits=source.polygonOffsetUnits
  const facing=abs(dot(normalView,positionViewDirection))
  const key=dot(normalView,vec3(-.26,.47,.84))
  const light=smoothstep(-.19,.24,key)
  const edge=smoothstep(.025,.26,facing)
  const jewel=source.userData.swgstudioFinish==='jewel' || (source.metalness>.18 && !source.metalnessMap && source.roughness<.5)
  const shade=mix(jewel?vec3(.44,.32,.29):vec3(.82,.72,.69),vec3(1.04,1.02,1),light)
  const rim=mix(vec3(.2,.1,.11),vec3(1),edge)
  let rgb=output.rgb.mul(shade).mul(rim)
  if(jewel){
    const spark=smoothstep(.97,.994,dot(normalView,vec3(-.29,.44,.85)))
    rgb=rgb.mul(.83).add(spark.mul(vec3(.86,.79,.72)))
  }else if(source.userData.swgstudioFinish==='hair'){
    const streak=smoothstep(.09,.52,output.r)
    rgb=rgb.mul(vec3(1.13,.87,.78)).add(streak.mul(streak).mul(vec3(.31,.21,.19)))
  }
  mat.outputNode=vec4(rgb,output.a)
  return mat
}

// A screen-space ink layer. Work on contrast in the finished drawing instead
// of tracing every triangle or UV seam. Keep coverage for transparent output.
function overlay(target:T.RenderTarget,pixel:ReturnType<typeof pixelUniform>) {
  const sample=(x:number,y:number)=>texture(target.texture,screenUV.add(pixel.mul(vec2(x,y))))
  const value=(s:ReturnType<typeof sample>)=>dot(s.rgb,vec3(.299,.587,.114)).add(.014).sqrt()
  const c=sample(0,0),l=sample(-1,0),r=sample(1,0),u=sample(0,-1),d=sample(0,1)
  const v=value(c),a=value(l),b=value(r),e=value(u),f=value(d)
  const contrast=max(abs(a.sub(b)),abs(e.sub(f)))
  const border=max(abs(l.a.sub(r.a)),abs(u.a.sub(d.a)))
  const average=a.add(b).add(e).add(f).mul(.25)
  const dark=smoothstep(-.04,.08,average.sub(v))
  const ink=max(smoothstep(.08,.32,contrast).mul(dark),border).mul(.83)
  const gain=v.sub(average).mul(1.24).clamp(-.21,.19).add(1)
  const mat=new T.NodeMaterial()
  mat.depthTest=mat.depthWrite=false
  mat.fragmentNode=vec4(c.rgb.mul(gain).mul(mix(vec3(1),vec3(.28,.14,.18),ink)),c.a)
  return new T.QuadMesh(mat)
}

const pixelUniform=()=>uniform(new T.Vector2())

export class Illustration {
  private static cache=new WeakMap<T.Material,T.Material>()
  private pixel=pixelUniform()
  private size=new T.Vector2()
  private target=new T.RenderTarget(1,1,{samples:4,type:T.HalfFloatType})
  private layer=overlay(this.target,this.pixel)
  private brush=(source:T.Material)=>{
    let mat=Illustration.cache.get(source)
    if(!mat){
      mat=painted(source)
      Illustration.cache.set(source,mat)
      if(mat!==source){
        const brush=mat
        const release=()=>{
          brush.dispose()
          Illustration.cache.delete(source)
          source.removeEventListener('dispose',release)
        }
        source.addEventListener('dispose',release)
      }
    }
    if(mat instanceof T.MeshBasicNodeMaterial && source instanceof T.MeshStandardMaterial){
      mat.color.copy(source.color)
      mat.opacity=source.opacity
      mat.visible=source.visible
    }
    return mat
  }
  draw(renderer:T.WebGPURenderer,models:Model[],isolated:boolean,render:()=>void){
    const previous=renderer.getRenderTarget(),tone=renderer.toneMapping
    const restore=new Map<T.Mesh,T.Mesh['material']>()
    try {
      for(const model of models)for(const mesh of model.original.keys()){
        const material=mesh.material
        restore.set(mesh,material)
        mesh.material=Array.isArray(material)?material.map(this.brush):this.brush(material)
      }
      // Never apply the full-frame layer to unrelated objects in a mixed scene.
      if(!isolated){render();return}
      const {x:w,y:h}=renderer.getDrawingBufferSize(this.size)
      // Above HD the intermediate half-float color and depth buffers alone
      // would require hundreds of MiB at 4x MSAA. Keep the contour pass at
      // native resolution without allocating extra multisample surfaces.
      this.target.samples=w*h>2304000?0:4
      this.target.setSize(w,h)
      const radius=T.MathUtils.clamp(h/1080,.92,2.5)
      this.pixel.value.set(radius/w,radius/h)
      renderer.toneMapping=T.NoToneMapping
      renderer.setRenderTarget(this.target)
      render()
      renderer.setRenderTarget(previous)
      this.layer.render(renderer)
    }finally{
      if(renderer.getRenderTarget()!==previous)renderer.setRenderTarget(previous)
      renderer.toneMapping=tone
      for(const [mesh,material] of restore)mesh.material=material
    }
  }
  dispose(){
    this.target.dispose()
    for(const m of [this.layer.material].flat())m.dispose()
  }
}
