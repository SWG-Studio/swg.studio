import * as T from 'three'
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js'
import {sampleMotion} from './avatar/motion'
import {expressionTargets, faceChannels} from './portrait'
import {BodyPlayer} from './live/bodyTake'
import {preservePaint} from './illustrated/export'
import {channels,sample,type Project,type Model,type Entry,type Vec} from './project'

export type PhysicsMode=boolean|'bones'|'rotations'
export interface GLBExportOptions {
  bakePhysics?:PhysicsMode
  onProgress?:(frame:number,total:number)=>void
  signal?:AbortSignal
}

function timelineTracks(project:Project,entries:Entry[],swings:Map<string, number[]>){
  const tracks: T.KeyframeTrack[] = []
  const { items, fps } = project
  const times=swings.size?Array.from({length:project.duration+1},(_,i)=>i/fps):[]
  for (const entry of entries) {
    const {id, root, object, morphClip, initial}=entry
    const item = items[id]
    let visible = object.visible
    object.traverseAncestors(parent => { if (!parent.visible) visible = false })
    if (!visible) continue
    const rotations=swings.get(id)
    if(rotations)tracks.push(new T.QuaternionKeyframeTrack(object.uuid+'.quaternion',times,rotations))
    const face=object instanceof T.Mesh && object.morphTargetInfluences && items[root].motion
    if(morphClip || face && expressionTargets([entry],project,Object.fromEntries(faceChannels.map(key=>[key,0]))).length){
      const end=Math.max(morphClip?.end??0,face?Math.round(face.at(-1)!.time*fps):0)
      const frames=Array.from({length:end+1},(_,i)=>i)
      const values=frames.flatMap(f=>{
        const v=morphClip?morphClip.sample(f).map((v,i)=>v+(item.morphs?.[i]??0)-(initial.morphs?.[i]??0)):
          [...item.morphs??initial.morphs??[]]
        if(face)for(const {index,value} of expressionTargets([entry],project,sampleMotion(face,f/fps,new T.Quaternion())))v[index]=value
        return v
      })
      tracks.push(new T.NumberKeyframeTrack(object.uuid+'.morphTargetInfluences',frames.map(f=>f/fps),values))
    }
    for (const channel of channels) {
      const keys = Object.keys(item.keys[channel] || {}).map(Number)
      if (!keys.length || channel === 'rotation' && rotations) continue
      if (channel === 'rotation') {
        // Bake each frame so a 360 degree spin cannot collapse to an identity quaternion.
        const frames = Array.from({length: keys.at(-1)! - keys[0] + 1}, (_,i) => i + keys[0])
        const rotations = frames.flatMap(f => {
          const r = sample(item, channel, f).map(T.MathUtils.degToRad) as Vec
          return new T.Quaternion().setFromEuler(new T.Euler(...r,object.rotation.order)).toArray()
        })
        tracks.push(new T.QuaternionKeyframeTrack(object.uuid + '.quaternion', frames.map(f => f/fps), rotations))
      } else {
        tracks.push(new T.VectorKeyframeTrack(object.uuid + '.' + channel, keys.map(f => f/fps), keys.flatMap(f => sample(item, channel, f))))
      }
    }
  }
  return tracks
}

export async function writeGLB(project:Project,sources:Map<string,Model>,world:T.Group,options:GLBExportOptions,root?:string,swings=new Map<string, number[]>()){
  const {signal}=options
  signal?.throwIfAborted()
  const assets=project.assets.filter(a=>!root||a.id===root)
  const models=new Map(assets.map(a=>[a.id,sources.get(a.id)!]))
  const bake=options.bakePhysics?await import('./physicsBake'):undefined
  if(bake){
    signal?.throwIfAborted()
    world=new T.Group()
    for(const [id,model] of models){
      const copy=bake.snapshot(model)
      models.set(id,copy)
      world.add(copy.root)
    }
  }
  const actor=root?models.get(root):undefined
  const player=actor&&root?new BodyPlayer(project.items[root].bodyTake!,actor):undefined
  const tracks=player?player.tracks():timelineTracks(project,[...models.values()].flatMap(m=>m.entries),swings)
  if(bake)await bake.bakePhysics(project,models,tracks,options,player,swings)
  signal?.throwIfAborted()
  const exporter=new GLTFExporter()
  if(options.bakePhysics==='bones'||options.bakePhysics==='rotations')exporter.register(writer=>({
    afterParse(){
      // GLTFExporter assumes that joint 0 is the root of each skeleton.
      // Imported skins can list joints in any order. Omit the optional
      // skeleton hint if it excludes any branches, including new helpers.
      type Skin={joints:number[];skeleton?:number}
      const {json}=writer as unknown as {json:{nodes?:{children?:number[]}[];skins?:Skin[]}}
      if(!json.skins)return
      const parents=new Map<number,number>()
      json.nodes?.forEach((node,id)=>node.children?.forEach(c=>parents.set(c,id)))
      for(const skin of json.skins){
        for(const joint of skin.joints){
          let ancestor:number|undefined=joint
          while(ancestor!==undefined && ancestor!==skin.skeleton)ancestor=parents.get(ancestor)
          if(ancestor===undefined){delete skin.skeleton;break}
        }
      }
    },
  }))
  let scene:T.Scene|T.Group=world
  if(root && actor){
    // Keep the source's root layout, without reparenting any live objects.
    scene=new T.Scene()
    actor.root.updateMatrix()
    scene.children=actor.root.matrix.equals(new T.Matrix4())?actor.root.children.slice():[actor.root]
    const illustrated=project.items[root].illustrated
    exporter.register(()=>({
      writeNode(object,node){
        if(!(object instanceof T.Mesh)||(!illustrated&&!object.userData.swgstudioIllustrated))return
        node.extras={...(node.extras as object),swgstudioIllustrated:!!illustrated}
      },
    }))
  }
  const finish=preservePaint(exporter,assets,models)
  const animations=tracks.length?[new T.AnimationClip(player?'Full body':'SWG Tools',player?.take.seconds??-1,tracks)]:[]
  const data=await exporter.parseAsync(scene,{binary:true,onlyVisible:true,trs:true,animations})
  signal?.throwIfAborted()
  const glb=await finish(data as ArrayBuffer)
  signal?.throwIfAborted()
  return glb
}
