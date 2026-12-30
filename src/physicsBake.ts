import {sampleMotion} from './avatar/motion'
import {expressionTargets} from './portrait'
import {Bone, Quaternion, Mesh, QuaternionKeyframeTrack, type BufferGeometry, type KeyframeTrack, type Object3D} from 'three'
import {clone} from 'three/addons/utils/SkeletonUtils.js'
import type {GLBExportOptions} from './glbExport'
import {seekEntry,type Model,type Project} from './project'
import {IllustratedDynamics} from './illustrated/dynamics'
import {motionPlan} from './illustrated/materialMotion'
import {rigTimeline} from './rigTimeline'
import {ElbowDynamics} from './live/elbow'
import type {BodyPlayer} from './live/bodyTake'
import {MorphBake} from './cloth/morphBake'
import {BoneBake,bakedTargets,bakeBaseShapes} from './cloth/boneBake'
import {bakeRotations} from './cloth/rotationBake'
import {scaleMotion} from './cloth/scaleMotion'

const rest=new WeakMap<Mesh,BufferGeometry>()

// Keep the preview, playhead and original GLB untouched, even if the bake is
// cancelled between frames. Textures and materials are only read by the writer.
export function snapshot(model:Model):Model{
  const root=clone(model.root)
  const nodes=new Map<Object3D,Object3D>()
  const geometry=new Map<BufferGeometry,BufferGeometry>()
  const original:Model['original']=new Map()
  function pair(src:Object3D,dst:Object3D){
    nodes.set(src,dst)
    if(src instanceof Mesh && dst instanceof Mesh){
      const solid=model.wires.get(src)?.solid??src.geometry
      let copy=geometry.get(solid)
      if(!copy)geometry.set(solid,copy=solid.clone())
      dst.geometry=copy
      rest.set(dst,solid)
      dst.material=model.original.get(src)??src.material
      original.set(dst,dst.material)
    }
    src.children.forEach((child,i)=>pair(child,dst.children[i]))
  }
  pair(model.root,root)
  const entries=model.entries.map(e=>({...e,object:nodes.get(e.object)!}))
  const rigMaterials=new Map([...model.rigMaterials].map(([o,p])=>[nodes.get(o)!,p]))
  return {root,entries,original,rigMaterials,sourceMaterials:model.sourceMaterials,
    hulls:new Map(),wraps:new Map(),wires:new Map(),bindings:[],pick:new Map(),slots:model.slots}
}

function visible(node:Object3D){
  for(let p:Object3D|null=node;p;p=p.parent)if(!p.visible)return false
  return true
}

function replace(tracks:KeyframeTrack[],track:KeyframeTrack){
  const index=tracks.findIndex(t=>t.name===track.name)
  if(index<0)tracks.push(track)
  else tracks[index]=track
}

function makeSampler(model:Model,project:Project,times:Float32Array,allocate:(bytes:number)=>void,
  shapes:Map<string,KeyframeTrack>|undefined,player?:BodyPlayer,scales?:Map<string,KeyframeTrack>,swings?:Map<string,number[]>){
  if(!model.root.visible)return
  const springs=player?new IllustratedDynamics(model.root):rigTimeline(model,project.items)?.springs
  const bonesOnly=!!shapes
  const scale=scales&&scaleMotion(model,scales)
  const animated=new Map<Mesh,KeyframeTrack|undefined>()
  if(shapes)for(const mesh of model.original.keys()){
    const track=shapes.get(mesh.uuid+'.morphTargetInfluences')
    if(track||bakedTargets(mesh)||scale?.surfaces.has(mesh))animated.set(mesh,track)
  }
  if(!springs&&!animated.size&&!scale)return
  const elbows=!player&&model.entries.some(e=>e.object.userData.swgstudioPaint===true)
    ?new ElbowDynamics(model.root):undefined
  const surfaces=new Map<Mesh,MorphBake>()
  const skins=new Map<Mesh,BoneBake>()
  const bones=new Map<Bone,Float32Array>()
  // Clone attributes start with version 0. Only solver writes mark positions
  // dirty. Don't generate a target for every static body, face or prop.
  const meshes=[...model.original.keys()].filter(mesh=>visible(mesh)&&mesh.geometry.attributes.position)
  function frame(i:number,seconds:number){
    if(player)player.apply(seconds)
    else{
      for(const e of model.entries){
        seekEntry(e,project.items[e.id],i)
        const swing=swings?.get(e.id)
        if(swing)e.object.quaternion.fromArray(swing,4*i)
      }
      const face=project.items[model.entries[0].root]?.motion
      if(face)for(const target of expressionTargets(model.entries,project,sampleMotion(face,seconds,new Quaternion())))
        target.weights[target.index]=target.value
      elbows?.update()
    }
    try{
      // Takes already include accessory joint rotations. The same replay mode
      // as LivePortrait applies drape and contact once on top of those poses.
      springs?.update(seconds*1000,model.rigMaterials,player?'surfaces':'all')
      if(bonesOnly)model.root.updateMatrixWorld(true)
      scale?.capture()
      if(!i){
        const plan=motionPlan(model.root,model.rigMaterials)
        for(const {object} of model.entries){
          if(!(object instanceof Bone) || !visible(object))continue
          const accessory=plan.parts.has(object)
          const sleeve=elbows && /^CanopyElbow_[LR]_/.test(object.name)
          if(!accessory && !sleeve)continue
          if(!player){
            allocate(16*times.length)
            bones.set(object,new Float32Array(4*times.length))
          }
        }
      }
      for(const [node,values] of bones){
        const offset=i*4
        node.quaternion.toArray(values,offset)
        if(i){
          let dot=0
          for(let k=offset;k<offset+4;k++)dot+=values[k]*values[k-4]
          if(dot<0)for(let k=offset;k<offset+4;k++)values[k]*=-1
        }
      }
      for(const mesh of meshes){
        const a=mesh.geometry.attributes.position
        const changed=!!('version' in a?a.version:a.data.version)
        if(!changed&&!animated.has(mesh))continue
        if(bonesOnly){
          let skin=skins.get(mesh)
          if(!skin)skins.set(mesh,skin=new BoneBake(mesh,rest.get(mesh)!,times,allocate,animated.get(mesh)))
          skin.capture(i,changed,scale?.surfaces.get(mesh))
          continue
        }
        let surface=surfaces.get(mesh)
        if(!surface){
          surfaces.set(mesh,surface=new MorphBake(mesh,rest.get(mesh)!,allocate))
          if(i)surface.zero(times[i-1])
        }
        surface.capture(times[i])
      }
    }finally{
      springs?.restore()
    }
  }
  function finish(tracks:KeyframeTrack[]){
    for(const [bone,values] of bones){
      replace(tracks,new QuaternionKeyframeTrack(bone.uuid+'.quaternion',times,values))
    }
    const plan=motionPlan(model.root,model.rigMaterials)
    for(const node of plan.parts.keys())node.userData.swgstudioPhysicsBaked=true
    for(const [mesh,surface] of surfaces){
      const name=mesh.uuid+'.morphTargetInfluences'
      const track=surface.finish(tracks.find(t=>t.name===name))
      if(track)replace(tracks,track)
    }
  }
  return {frame,finish,skins,model}
}

export async function bakePhysics(project:Project,models:Map<string,Model>,tracks:KeyframeTrack[],
  {signal,onProgress,bakePhysics:format}:GLBExportOptions,player?:BodyPlayer,swings?:Map<string,number[]>){
  const times=player?player.physicsTimes(Math.max(30,project.fps)):
    Float32Array.from({length:project.duration+1},(_,i)=>i/project.fps)
  let allocated=0
  function allocate(bytes:number){
    allocated+=bytes
    // GLTFExporter additionally copies accessors, animation values and the
    // binary container. Bound retained data before growing any large arrays.
    if(allocated>128*1024*1024)throw Error('Physics animation is too large. Shorten the clip, simplify the clothing or export without baking.')
  }
  if(player){
    const visibleTracks=new Set<string>()
    for(const model of models.values())for(const {object} of model.entries)if(visible(object))visibleTracks.add(object.uuid)
    for(let i=tracks.length-1;i>=0;i--)if(!visibleTracks.has(tracks[i].name.split('.')[0]))tracks.splice(i,1)
  }
  const bonesOnly=format==='bones'||format==='rotations'
  const shapes=bonesOnly?new Map(tracks.filter(t=>t.name.endsWith('.morphTargetInfluences')).map(t=>[t.name,t])):undefined
  const scales=format==='rotations'?new Map(tracks.filter(t=>t.name.endsWith('.scale')).map(t=>[t.name.split('.')[0],t])):undefined
  const samplers=[...models.values()].map(m=>makeSampler(m,project,times,allocate,shapes,player,scales,swings)).filter(s=>!!s)
  let yielded=performance.now()
  onProgress?.(samplers.length?0:times.length,times.length)
  for(let i=0;samplers.length&&i<times.length;i++){
    signal?.throwIfAborted()
    for(const sampler of samplers)sampler.frame(i,player?times[i]:i/project.fps)
    onProgress?.(i+1,times.length)
    if(performance.now()-yielded>40){
      await new Promise(resolve=>setTimeout(resolve,0))
      yielded=performance.now()
    }
  }
  signal?.throwIfAborted()
  for(const sampler of samplers)sampler.finish(tracks)
  if(bonesOnly){
    bakeBaseShapes(models,tracks)
    let sequence=0
    for(const {model,skins} of samplers)for(const skin of skins.values()){
      signal?.throwIfAborted()
      await skin.finish(model,tracks,'Studio_Physics_'+(++sequence),signal)
    }
    if(format==='rotations')await bakeRotations(models,tracks,times,allocate,signal)
  }
}
