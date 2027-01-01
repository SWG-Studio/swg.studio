import { SkinnedMesh } from 'three'
import { channels, lookOf, pose, shapes, validShader, workspaces, type Workspace, type Channel, type Entry, type Model, type Item, type Shape, type Transform, type Vec } from './project'
import type { Session } from './session'
import { brief, nudge, told, update, type Entry as Note } from '../agent/feed.mjs'
import type { Catalog } from './npc/treLibrary'
import {controllers,directions as motionDirections,loadMachine} from './npc/machine'
import {availableActions,playControllers} from './npc/playState'
import {animationCatalog,modelAnimations,filterClips,readAnimation,assignAnimation,replacesAnimation} from './npc/animation'
import { currentLibrary, loadNpc } from './npc/sources'
import { correctJoint } from './rig'
import { validEvents } from './swgEvents'
import { installed, riggable, rigger } from './autorig/autorig'
import { readWorkflow } from '../agent/workflows.mjs'
import { reportOf } from './build/build'
import { checkBuild, type Build, type Part } from './build/recipe'
import { checkModel, type Target } from './check'
import { compare, matchView, readReference } from './reference'
import { slots } from './sheet/spec'
import { exportScene } from './exports'
import { readPicture } from './material/files'
import { presets as looks, surfaceOf } from './material/presets'
import { faultOf, mapNames, settingKeys, tidy, tints, type MapName, type Pictures, type Surface } from './material/surface'
import { dressed } from './material/looks'
import { Portrait, turnAt, shapeNames, automatic } from './portrait'

import { expressionCount, preset, rigAssignment, rigTarget } from './rigMaterials'
import { materialMotionSupport } from './illustrated/materialMotion'

export type Command = { id: string, tool: string, args: Record<string, unknown>, file: boolean, by?: string }
type Package = { name:string, blob:Blob }
type Review = (file:Package)=>void

function materialStatus(model:Model,entry:Entry,item:Item) {
  const assignment=rigAssignment(model,entry,item)
  if (model.avatar || !assignment.profile) return assignment
  const warning=materialMotionSupport(model.root,model.rigMaterials).get(entry.object)
  return {...assignment,warning}
}

function rigStatus():Record<string,unknown> {
  const {id,name,progress,result,error}=rigger.state
  return progress ? {status:'working',id,name,step:progress.step,progress:Math.round(progress.done*100)/100}
    : result ? {status:'done',id,name,...result} : error ? {status:'failed',id,name,error} : {status:'idle'}
}

/** What each part measures, with the id of its object in the scene. */
function partsOf(s:Session,root:string) {
  const {entries,root:object}=s.stage.models.get(root)!
  return (reportOf(object)??[]).map(({closed:_,...report})=>({id:entries.find(e=>e.parent&&e.initial.name===report.name)?.id,...report}))
}

const directions:Record<string,Vec> = { front:[0,0,1], back:[0,0,-1], left:[-1,0,0], right:[1,0,0], top:[0,1,.001], 'three-quarter':[.7,.35,1] }
const rounded=(values:Transform)=>Object.fromEntries(channels.map(c=>[c,values[c].map(n=>Math.round(n*1e4)/1e4)]))

// The bridge submits typed edits through the same model as the controls. No script
// evaluation, filesystem operations, fetching URLs, or generic property setters.
// Describe every tool in agent/tools.mjs, which is what agents see.
export async function applyCommand(s: Session, {tool, args}: Pick<Command,'tool'|'args'|'by'>, review?:Review, file?:Blob) {
  const { doc, stage, frame } = s
  if(stage.busy)throw Error('The editor is still working on the last picture. Try again in a moment.')
  if(stage.baking)throw Error('The editor is baking a GLB. Try again after export.')
  if(stage.exporting)throw Error('A movie is rendering. Try again after export.')
  const id = String(args.id)
  const entry = stage.entries.get(id)
  const item = doc.items[id]
  const avatarPart = (e:Entry) => e.type==='part' && e.parent===e.root && !!stage.models.get(e.root)?.avatar
  const target = () => {
    if (!entry || !item || item.deleted) throw new Error('Unknown object')
    s.select(id)
  }
  const time = () => {
    const f = args.frame
    if (typeof f !== 'number' || !Number.isInteger(f) || f > doc.duration || f < 0) throw new Error('Frame out of range')
    return f
  }
  /** The model that an id belongs to. */
  const model = () => {
    if (!entry || !item || item.deleted || doc.items[entry.root].deleted) throw new Error('Unknown object')
    return entry.root
  }
  const made = () => {
    const root = model(), build = doc.assets.find(a => a.id === root)?.build
    if (!build) throw new Error('This model was not made with build_model, so it has no parts to edit.')
    return { id: root, build } satisfies { id: string, build: Build }
  }
  if (stage.gizmo.dragging) throw new Error('A transform is in progress. Try again after the drag.')
  switch (tool) {
    case 'get_scene': {
      const count=(value?:object)=>value ? Object.keys(value).length || undefined : undefined
      return {
        name:doc.name, workspace:s.workspace, swgSource:s.swgSource?.id, frame, fps:doc.fps, duration:doc.duration,
        selected:s.selected, people:s.people?.(), view:stage.view,
        environment:{...doc.environment,look:lookOf(doc),panorama:doc.environment.panorama&&doc.images?.[doc.environment.panorama]?.name}, reference:doc.reference&&{name:doc.reference.name,width:doc.reference.width,height:doc.reference.height},
        materials:Object.fromEntries(Object.entries(doc.materials).map(([key,{photo,maps,...material}])=>[key,{...material,photo:photo&&{...photo,image:doc.images?.[photo.image]?.name},
          textures:maps&&Object.fromEntries(Object.entries(maps).filter(([,id])=>id).map(([map,id])=>[map,doc.images?.[id]?.name]))}])),
        objects:[...stage.entries.values()].filter(e=>!doc.items[e.id].deleted).map(e=>{
          const obj=doc.items[e.id], rig=stage.models.get(e.root)
          const keys=Object.fromEntries(channels.flatMap(c=>count(obj.keys[c]) ? [[c,count(obj.keys[c])]] : []))
          return { id:e.id, parent:e.parent, type:e.type, name:obj.name, hidden:obj.hidden||undefined, ...rounded(pose(obj,frame)),
            materials:e.slots.length ? e.slots : undefined, keyframes:count(keys) && keys, light:obj.light, explode:obj.explode, madeOfParts:!e.parent&&doc.assets.some(a=>a.id===e.id&&a.build)||undefined, expressions:expressionCount(e) || undefined,
            rigMaterial:rig && rigTarget(rig,e) ? materialStatus(rig,e,obj) : undefined,
            parameters:stage.models.get(e.id)?.avatar?.parameters.length }
        }),
      }
    }
    case 'get_object': {
      if(!entry||!item||item.deleted)throw Error('Unknown object')
      const swg=s.swgRigs.some(a=>a.id===entry.root)
      return { id, root:entry.root, parent:entry.parent, type:entry.type, name:item.name, visible:!item.hidden,
        npcSource:swg&&id===entry.root?doc.assets.find(a=>a.id===id)?.npcSource:undefined,
        swgEvents:swg&&id===entry.root?item.swgEvents??[]:undefined,
        swgShader:swg&&entry.object instanceof SkinnedMesh?item.swgShader??entry.object.userData.swgShader??'':undefined,
        parameters:stage.models.get(id)?.avatar?.parameters.map(p=>({...p,value:item.parameters?.[p.id]??p.default})),
        rigMaterial:entry.rigDefault ? materialStatus(stage.models.get(entry.root)!,entry,item) : undefined,
        corrections:avatarPart(entry) ? item.corrections ?? {} : undefined,
        expressions:item.morphs && Object.fromEntries(Object.entries(shapeNames(entry)).map(([k,i])=>[k,item.morphs![i]])),
        mappings:item.morphs && Object.fromEntries(Object.keys(shapeNames(entry)).map(k=>[k,item.mappings?.[k] ?? automatic(k)])),
        materials:entry.slots, ...pose(item,frame), keys:item.keys, light:item.light,
        jointOffset:entry.type==='bone' ? item.jointOffset ?? [0,0,0] : undefined }
    }
    case 'set_view': {
      const direction=args.direction as keyof typeof directions|undefined
      if(args.eye!==undefined||args.fov!==undefined){
        const {eye=stage.view.eye,target=stage.view.target,fov=stage.view.fov}=args as {eye?:Vec,target?:Vec,fov?:number}
        if(Math.hypot(...eye.map((v,i)=>v-target[i]))<.001)throw Error('eye and target are the same point.')
        stage.setView({eye,target,fov})
        if(args.focus===undefined&&direction===undefined)return {view:stage.view}
      }
      if(direction===undefined&&args.focus===undefined)throw Error('Give a direction, an object to focus on, or both.')
      if(direction!==undefined&&!Object.hasOwn(directions,direction))throw Error('Unknown direction')
      if(args.focus!==undefined&&!(typeof args.focus==='string'&&stage.entries.has(args.focus)&&!doc.items[args.focus].deleted))throw Error('Unknown object')
      if(direction)stage.align(directions[direction])
      if(args.focus)stage.focus(args.focus as string)
      return {view:stage.view}
    }
    case 'set_light': {
      if(!item?.light||item.deleted)throw Error('Choose a light.')
      const {color=item.light.color,intensity=item.light.intensity}=args
      if(typeof color!=='string'||!/^#[a-f0-9]{6}$/i.test(color)||typeof intensity!=='number'||!(intensity>=0&&intensity<=8))throw Error('Invalid light')
      s.patch({light:{color,intensity}},false,id)
      break
    }
    case 'set_environment': {
      const presets:Record<string,number[]>={'Studio Softbox':[1,0,1],'Golden Hour':[1.15,65,1.15],Moonlight:[.65,185,.65]}
      const current=doc.environment
      const preset=args.preset===undefined ? current.preset : String(args.preset)
      if(!Object.hasOwn(presets,preset))throw Error('Unknown preset')
      const base=preset===current.preset ? [current.intensity,current.rotation,current.exposure] : presets[preset]
      const [intensity,rotation,exposure]=(['intensity','rotation','exposure'] as const).map((key,i)=>args[key]??base[i]) as number[]
      const look=args.look??current.look
      if(![intensity,rotation,exposure].every(Number.isFinite)||look!==undefined&&look!=='standard'&&look!=='cel')throw Error('Invalid environment')
      s.environment({preset,intensity,rotation,exposure,...look&&{look}})
      return {preset,intensity,rotation,exposure,look:lookOf(s.doc)}
    }
    case 'rename_object': {
      const name=typeof args.name==='string' ? args.name.trim() : ''
      if(!item||item.deleted||!name)throw Error('Choose an object and a name.')
      s.patch({name:name.slice(0,80)},false,id)
      break
    }
    case 'duplicate_object': target(); await s.duplicate(); break
    case 'delete_object': {
      if(!entry||!item||item.deleted)throw Error('Unknown object')
      if(entry.type==='bone')throw Error('Bones can’t be deleted. Delete the model they belong to.')
      target()
      s.remove()
      break
    }
    case 'delete_keyframe': {
      const c=args.channel as Channel, f=time()
      if(!channels.includes(c)||!item?.keys[c]?.[f])throw Error('There is no keyframe there.')
      const track={...item.keys[c]}
      delete track[f]
      target()
      s.patch({keys:{...item.keys,[c]:track}})
      break
    }
    case 'set_timeline': {
      const {fps=doc.fps,duration=doc.duration}=args
      if(typeof fps!=='number'||!(fps>=1&&fps<=240)||typeof duration!=='number'||!Number.isInteger(duration)||duration<1||duration>100000)
        throw Error('Invalid timing')
      const last=Math.max(0,...Object.values(doc.items).flatMap(i=>[...channels.flatMap(c=>Object.keys(i.keys[c]??{}).map(Number)),
        ...(i.swgEvents??[]).map(e=>e.frame)]))
      if(duration<last)throw Error(`There are keyframes up to frame ${last}. Remove them or choose a longer duration.`)
      s.change({...doc,fps,duration})
      if(s.frame>duration)s.seek(duration)
      return {fps,duration}
    }
    case 'import_model': {
      if(!file)throw Error('No model was sent.')
      await s.importGLB(file,String(args.name))
      break
    }
    case 'export_model': return {file:(await exportScene(s,'glb')).file}
    case 'get_workflow': return readWorkflow(args.name as string|undefined)
    case 'build_model': {
      const built=await s.addBuild({parts:args.parts as Part[]},String(args.name))
      return {id:built,parts:partsOf(s,built)}
    }
    case 'get_model_parts': {
      const {id,build}=made()
      return {id,name:doc.items[id].name,parts:build.parts,report:partsOf(s,id)}
    }
    case 'edit_model_parts': {
      const {id,build}=made(), gone=new Set(args.remove as string[]|undefined), next=new Map(build.parts.map(p=>[p.name,p]))
      for(const name of gone)if(!next.delete(name))throw Error(`There is no part called "${name}". The parts are ${build.parts.map(p=>p.name).join(', ')}.`)
      for(const change of (args.parts??[]) as Part[]){
        // null takes a setting away.
        const merged=Object.fromEntries(Object.entries({...next.get(change.name),...change}).filter(([,v])=>v!==null)) as Part
        if(!merged.shape)throw Error(`"${change.name}" is a new part, so it needs a shape. The parts are ${build.parts.map(p=>p.name).join(', ')}.`)
        next.set(change.name,merged)
      }
      const parts={parts:[...next.values()]}
      checkBuild(parts)
      const built=await s.editBuild(id,parts)
      return {id:built,parts:partsOf(s,built)}
    }
    case 'set_reference': {
      if(args.clear===true){s.change({...doc,reference:undefined});return {reference:null}}
      let picture=file
      if(!picture){
        if(typeof args.image!=='string')throw Error('Send the picture’s bytes, or its base64 in image.')
        try{picture=new Blob([Uint8Array.from(atob(args.image.replace(/^data:[^,]*,/,'')),c=>c.charCodeAt(0))])}
        catch{throw Error('image is not valid base64.')}
      }
      const reference=await readReference(picture,String(args.name??'Reference'))
      s.change({...s.doc,reference})
      return {reference:{name:reference.name,width:reference.width,height:reference.height}}
    }
    case 'match_view': return {...await matchView(s),view:stage.view}
    case 'compare_reference': {
      const {result,sheet}=await compare(s)
      return args.scores_only===true?result:{png:sheet.toDataURL('image/png'),...result}
    }
    case 'check_model': return checkModel(s,model(),args.target as Target)
    case 'simplify_model': {
      const {simplify}=await import('./simplify')
      return simplify(s,model(),args.triangles as number)
    }
    case 'light_scene': await s.light(String(args.setup)); break
    case 'switch_workspace': {
      const workspace=args.workspace
      if(!workspaces.includes(workspace as Workspace))throw Error('Unknown workspace')
      s.switchWorkspace(workspace as Workspace)
      return {workspace,selected:s.selected}
    }
    case 'list_swg_states':
    case 'assign_swg_state': {
      const files=currentLibrary(),root=model(),rig=stage.models.get(root)
      const path=doc.assets.find(a=>a.id===root)?.npcSource?.path
      if(!files||!rig||!path?.endsWith('.sat'))throw Error('Choose a rig opened from a linked SAT.')
      const machines=[]
      for(const descriptor of controllers(await files.read(path)))machines.push(await loadMachine(files,descriptor))
      const main=machines[0]
      if(!main)throw Error('No controllers on this SAT.')
      const start=[...main.states.keys()][0],to=String(args.state??start),from=String(args.from??start)
      const speed=Number(args.speed??0),direction=Number(args.direction??4),turn=Number(args.turn??0)
      if(!main.states.has(to)||!main.states.has(from))throw Error('Use a state path from list_swg_states.')
      if(!motionDirections.has(direction)||![-1,0,1].includes(turn)||!(speed>=0&&speed<=50))throw Error('Invalid movement inputs.')
      const actions=availableActions(machines,to,speed>0)
      if(tool==='list_swg_states')return {
        id:root,state:to,states:[...main.states.keys()],actions,directions:Object.fromEntries(motionDirections),
        controllers:machines.map(m=>({path:m.path,hierarchy:m.hierarchy,variables:Object.fromEntries([...m.variables].map(([k,v])=>[k,[...v]]))}))
      }
      const name=String(args.action??'')
      if(name&&!actions.includes(name))throw Error('This state does not map that action.')
      const variables:Record<string,string>={gender:machines.some(m=>/_f_face\.skt$/i.test(m.skeleton))?'f':'m'}
      for(const [key,value] of Object.entries(args.variables??{})){
        if(!machines.some(m=>m.variables.get(key)?.has(String(value))))throw Error('Unsupported selector choice for '+key)
        variables[key]=String(value)
      }
      const {clip,queue,notes,sources}=await playControllers(files,machines,rig.entries,doc.fps,from,to,{speed,direction,turn,variables},name)
      if(files!==currentLibrary()||s.doc!==doc||stage.models.get(root)!==rig)throw Error('Scene or library changed. Retry.')
      if(clip.missing.length&&args.partial!==true)throw Error('Review unmatched joints '+clip.missing.slice(0,10).join(', ')+'. Set partial to accept.')
      if(replacesAnimation(doc,root,clip,args.travel===true)&&args.replace!==true)throw Error('Set replace to overwrite matching keys and events.')
      s.change(assignAnimation(doc,root,clip,args.travel===true),false,root)
      s.seek(0)
      return {id:root,state:to,queue,notes,sources,missing:clip.missing,end:clip.end,loopStart:clip.repeatFrom}
    }
    case 'list_swg_animations': {
      const files=currentLibrary()
      if (!files) return {treLinked:false,total:0,clips:[]}
      const source=args.id===undefined ? undefined : doc.assets.find(a=>a.id===model())?.npcSource
      if (args.id!==undefined && !source) throw Error('Choose a native model to filter by animation table or omit id for all clips.')
      const table=source ? await modelAnimations(files,source.path) : undefined
      const offset=Number(args.offset??0)
      if (!Number.isInteger(offset) || offset<0) throw Error('Choose a non-negative offset.')
      const results=filterClips(animationCatalog(files),String(args.search??''),table?.clips)
      return {treLinked:true,total:results.length,offset,missingTables:table?.missing,
        clips:results.slice(offset,offset+100).map(path=>({path,archive:files.archiveOf?.(path)}))}
    }
    case 'assign_swg_animation': {
      const files=currentLibrary(), root=model(), rig=stage.models.get(root)
      if (!files || !rig || !s.swgRigs.some(r=>r.id===root)) throw Error('Link TREs and choose a rig first.')
      const clip=await readAnimation(files,String(args.path),rig.entries,doc.fps)
      const travel=args.travel===true
      if(files!==currentLibrary() || s.doc!==doc || stage.models.get(root)!==rig) throw Error('Scene or library changed. Retry.')
      if (clip.matched<clip.total && args.partial!==true) throw Error('Unmatched joints include '+clip.missing.slice(0,5).join(', ')+'. Set partial to apply only matching joints.')
      if (replacesAnimation(doc,root,clip,travel) && args.replace!==true) throw Error('Existing tracks or events. Set replace to overwrite.')
      s.change(assignAnimation(doc,root,clip,travel),false,root)
      s.seek(0)
      return {id:root,path:clip.path,end:clip.end,matched:clip.matched,missing:clip.missing,events:clip.events.length}
    }
    case 'list_character_options': {
      const files=currentLibrary()
      const query=typeof args.search==='string' ? args.search.trim() : ''
      const category=args.parts===true ? 'parts' : args.category ?? 'models'
      if (typeof category!=='string' || (files && !Object.hasOwn(files.counts,category))) throw Error('Choose a game library category.')
      const choices=files?.search(query,100,category as Catalog)
      return {
        treLinked:!!files, category, counts:files?.counts, avatars:(choices ?? []).map(({name,path,archive,kind,sat,cdf})=>({name,path,archive,kind,sat,cdf})),
      }
    }
    case 'add_avatar': {
      const library=currentLibrary()
      const avatar=library?.search(String(args.avatar),500).find(d=>d.path===args.avatar || d.name===args.avatar)
      if(!avatar)throw Error('Choose a game appearance from list_character_options after linking the TRE library.')
      const name = typeof args.name==='string' && args.name.trim() ? args.name.trim().slice(0,80) : avatar.name
      const detail=args.detail ?? 0
      if (typeof detail!=='number' || !Number.isInteger(detail) || detail<0 || detail>31) throw Error('Choose an available detail level starting at zero.')
      await loadNpc(s, { ...avatar, name, detail })
      break
    }
    case 'auto_rig': {
      const asset=entry&&!item?.deleted ? riggable(s,entry.root) : undefined, mode=args.mode??'new'
      if(!asset)throw Error('Choose a GLB model. Characters made in the editor are already rigged.')
      if(mode!=='new'&&mode!=='keep')throw Error('Unknown mode')
      if(mode==='keep'&&!stage.models.get(asset.id)!.entries.some(e=>e.type==='bone'))throw Error('This model has no bones yet. Use mode new.')
      if(rigger.busy)throw Error('Another model is being rigged. Poll get_auto_rig.')
      if(args.download!==true&&!await installed())throw Error('The rigging model is not on this computer yet. It is a one-time 1.1 GB download. Ask the user, then call again with download true.')
      // Rigging outlasts one call, so the agent polls get_auto_rig.
      rigger.run(s,asset.id,mode,{mirror:args.mirror!==false,seed:typeof args.seed==='number'?args.seed:1}).catch(()=>{})
      return rigStatus()
    }
    case 'get_auto_rig': return rigStatus()
    case 'set_swg_shader': {
      if(!(entry?.object instanceof SkinnedMesh)||item?.deleted||!s.swgRigs.some(a=>a.id===entry.root))
        throw Error('Choose a skinned surface ID.')
      const path=args.path??null
      if(path!==null&&path!==''&&!validShader(path))throw Error('Expected a shader path such as shader/metal.sht.')
      s.patch({swgShader:path??undefined},false,id)
      return {id,swgShader:path??entry.object.userData.swgShader??''}
    }
    case 'set_swg_events': {
      if(!s.swgRigs.some(a=>a.id===id))throw Error('Choose a skinned GLB root.')
      if(!validEvents(args.events)||args.events.some(e=>e.frame>doc.duration))
        throw Error('Use unique message and frame pairs within the timeline.')
      const swgEvents=args.events.map(({name,frame})=>({name,frame})).sort((a,b)=>a.frame-b.frame)
      s.change({...doc,items:{...doc.items,[id]:{...item,swgEvents}}})
      return {id,swgEvents}
    }
    case 'get_preview': {
      const aspect = stage.camera.aspect
      return { png:stage.png(Math.round(Math.min(1200,900*aspect)), Math.round(Math.min(900,1200/aspect))) }
    }
    case 'select_object': target(); break
    case 'preview_head_turn': {
      const seconds = args.seconds
      if (entry?.type!=='bone' || typeof seconds!=='number' || !(seconds>=0 && seconds<=6)) throw new Error('Choose a head bone and time from 0 to 6.')
      const previous = stage.portrait
      try {
        stage.portrait = new Portrait(stage,entry)
        stage.portrait.seconds=seconds
        stage.portrait.rotation.copy(turnAt(seconds))
        return {png:stage.png(900,900)}
      } finally {
        stage.portrait = previous
        stage.draw()
      }
    }
    case 'set_joint_offset': {
      const v = args.offset
      if (entry?.type !== 'bone' || !Array.isArray(v) || v.length !== 3 ||
        !v.every(n=>Number.isFinite(n) && Math.abs(n)<=10000)) throw new Error('Invalid joint or offset')
      const next = correctJoint(doc, stage.models.get(entry.root)!, entry, [v[0],v[1],v[2]])
      target()
      s.change(next)
      break
    }
    case 'pose_bone':
    case 'set_transform': {
      if (tool==='pose_bone' && entry?.type!=='bone') throw new Error('Select a bone')
      const values:Partial<Transform> = {}
      for (const c of channels) {
        const v = args[c]
        if (v === undefined) continue
        if (!Array.isArray(v) || v.length!==3 || !v.every(n=>Number.isFinite(n) && Math.abs(n)<=1e6)) throw new Error('Invalid vector')
        values[c] = [v[0],v[1],v[2]]
      }
      target()
      if (tool==='pose_bone' && args.frame!==undefined && values.rotation) {
        const f = time()
        s.seek(f)
        s.patch({keys:{...item.keys,rotation:{...item.keys.rotation,[f]:values.rotation}}})
      } else s.adjust(values)
      break
    }
    case 'set_visibility':
      if (!entry || entry.type==='bone' || item.deleted || typeof args.visible!=='boolean') throw new Error('Choose a mesh or group.')
      s.patch({hidden:!args.visible},false,id)
      break
    case 'set_material': {
      const material = doc.materials[id]
      if (!Object.hasOwn(doc.materials,id)) throw new Error('Unknown material')
      let next:Surface=material
      const pictures:Pictures={}
      if(args.preset!==undefined){
        const preset=looks.find(p=>p.name===args.preset)
        if(!preset)throw Error('Unknown preset. Choose one of '+looks.map(p=>p.name).join(', ')+'.')
        const mesh=stage.models.get(id.split(':')[0])?.slots.get(id)
        next={...surfaceOf(preset),own:mesh&&dressed(mesh)?false:undefined}
      }
      const add=async(name:string,value:unknown)=>{
        if(typeof value!=='string')throw Error(name+' should be a picture as base64.')
        let file:Blob
        try{file=new Blob([Uint8Array.from(atob(value.replace(/^data:[^,]*,/,'')),c=>c.charCodeAt(0))])}
        catch{throw Error(name+' is not valid base64.')}
        const key=crypto.randomUUID()
        pictures[key]=await readPicture(file,name)
        return key
      }
      const changes=Object.fromEntries(['color','roughness','metalness','pattern','mapping','own',...settingKeys,...tints].filter(key=>args[key]!==undefined).map(key=>[key,args[key]??undefined])) as Partial<Surface>
      next={...next,...changes}
      if(changes.pattern)Object.assign(next,{photo:undefined,maps:undefined})
      if(args.photo!==undefined)Object.assign(next,{photo:{image:await add('photo',args.photo)},pattern:undefined,maps:undefined,color:changes.color??'#ffffff'})
      if(args.textures!==undefined){
        const maps:Surface['maps']={}
        for(const [key,value] of Object.entries(args.textures as object)){
          if(!Object.hasOwn(mapNames,key))throw Error('Unknown texture: '+key)
          maps[key as MapName]=await add(key,value)
        }
        Object.assign(next,{maps:{...next.maps,...maps},color:changes.color??(maps.color?'#ffffff':next.color),roughness:changes.roughness??(maps.roughness||maps.packed?1:next.roughness),metalness:changes.metalness??(maps.metalness||maps.packed?1:next.metalness)})
      }
      const { color, roughness, metalness } = next
      if (typeof color!=='string' || !/^#[a-fA-F0-9]{6}$/.test(color) || typeof roughness!=='number' || typeof metalness!=='number'
        || ![roughness,metalness].every(n => n>=0 && n<=1)) throw new Error('Invalid material parameters')
      const fault=faultOf(tidy(next))
      if(fault)throw Error(fault)
      if(!Object.hasOwn(s.doc.materials,id))throw Error('The material is gone. Read the scene again.')
      s.change({...s.doc,images:Object.keys(pictures).length?{...s.doc.images,...pictures}:s.doc.images,materials:{...s.doc.materials,[id]:tidy(next)}})
      await stage.settle()
      break
    }
    case 'prepare_swg_package': {
      const model=entry&&stage.models.get(entry.root)
      if(!review||!model||!item||item.deleted)throw Error('Choose a rig or one of its bones.')
      const {swgBundle}=await import('./swg')
      if(doc!==s.doc)throw Error('Scene changed before export. Try again.')
      const items=new Map(model.entries.map(e=>[e.object,doc.items[e.id]]))
      const pack=swgBundle(model.root,String(args.name),String(args.shader??''),{
        items,fps:doc.fps,loop:args.loop===true,objects:args.objects===true,
        preserveShaders:args.preserve_shaders!==false,rootMotion:args.root_motion===true
      })
      review({name:pack.name,blob:pack.blob})
      return {manifest:pack.manifest,bytes:pack.blob.size,download:'Ready. The user saves it from the agent dialog in the editor.'}
    }
    case 'add_primitive':
      if (args.kind!=='Light' && !shapes.includes(args.kind as Shape)) throw new Error('Unknown shape')
      await s.add(args.kind as Shape|'Light')
      break
    case 'seek_frame': s.seek(time()); break
    case 'set_keyframe': {
      const c = args.channel as Channel
      if (!channels.includes(c)) throw new Error('Invalid channel')
      target()
      s.patch({keys:{...item.keys,[c]:{...item.keys[c],[time()]:pose(item,frame)[c]}}})
      break
    }
    case 'undo': s.undo(); break
    case 'redo': s.redo(); break
    default: throw new Error('Unknown command')
  }
  return {selected:s.selected,frame:s.frame}
}

/** What the interface shows. "Moved" means another tab took over the link. */
export type AgentState = 'off' | 'starting' | 'ready' | 'connected' | 'retrying' | 'moved' | 'failed'
export type Activity = { id: string, tool: string, at: number, error?: string }
const kept = 300

const store = 'swgstudio-agent'
const model = 'model/gltf-binary'
class Refused extends Error {
  constructor(public status: number, message: string) { super(message) }
}
declare global {
  interface Window { agentHost?: {
    start: () => Promise<{ base?: string, error?: string }>
    post?: (action: string, options: RequestInit) => Promise<Response>
  } }
}

/** Keeps one private link open for agents. The link survives reloads until the user turns it off. */
export type PortalBridge={
  workspace:'home'|'world'|'scene'
  account?:string
  retireInvite?:()=>void
  execute:(command:Command)=>Promise<Record<string,unknown>>
}
export class AgentLink {
  inviteId=''
  get workspace(){return 'workspace' in this.studio&&'execute' in this.studio?this.studio.workspace:undefined}
  state: AgentState = 'off'
  link = ''
  name = ''
  error = ''
  activity: Activity[] = []
  /** What the agent was asked and what it did, for the chat box. */
  chat: Note[] = []
  pending?: Package
  onNotice: (message: string) => void = () => {}
  private secret: string
  private session = ''
  private base = ''
  private run?: AbortController
  private last?: { id: string, body: Blob | object }
  private version = 0
  private listeners = new Set<() => void>()

  /** A live session runs commands its own way and keeps no link of its own. */
  constructor(private studio: Session | PortalBridge, private live?: { secret: string, run: typeof applyCommand }) {
    this.secret = live?.secret ?? ''

    window.addEventListener('pagehide', () => {
      if (this.session) void this.post('close', {}, undefined, true).catch(() => {})
    })
    // A page restored from the back button has lost its session.
    window.addEventListener('pageshow', e => { if (e.persisted && this.secret && this.state !== 'moved') this.start() })
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.version
  private set(changes: Partial<Pick<AgentLink, 'state' | 'link' | 'name' | 'error' | 'activity' | 'pending' | 'chat'>>) {
    Object.assign(this, changes)
    this.version++
    this.listeners.forEach(fn => fn())
  }
  get active() { return this.state === 'ready' || this.state === 'connected' || this.state === 'retrying' }

  /** Reconnect without a click if an agent was given this link before. */
  resume() {
    try { if (/^[a-f0-9]{64}$/.test(localStorage.getItem(store) ?? '')) this.start() } catch { /* Storage is blocked. */ }
  }
  /** Keep the link for the next visit. */
  remember() {
    if (this.live || this.workspace==='world') return
    try { localStorage.setItem(store, this.secret) } catch { /* The link lasts until the tab closes. */ }
  }
  start = () => {
    this.run?.abort()
    const run = this.run = new AbortController()
    if (!this.secret) {
      let saved = ''
      try { if(this.workspace!=='world')saved = localStorage.getItem(store) ?? '' } catch { /* Storage is blocked. */ }
      this.secret = /^[a-f0-9]{64}$/.test(saved) ? saved
        : Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('')
    }
    this.set({ state: 'starting', error: '' })
    void this.listen(run.signal)
  }
  /** Close the connection and retire the link for good. */
  stop = () => {
    this.run?.abort()
    if (this.session) void this.post('close').catch(() => {})
    if (!this.live) try { localStorage.removeItem(store) } catch { /* Storage is blocked. */ }
    this.secret = this.session = this.inviteId = ''
    this.last = undefined
    this.set({ state: 'off', link: '', name: '', error: '', activity: [], pending: undefined })
  }
  settle(save: boolean) {
    const file = this.pending
    this.set({ pending: undefined })
    return save ? file : undefined
  }

  private async post(action: string, headers: Record<string, string> = {}, body: Blob | object = {}, keepalive = false, signal?: AbortSignal) {
    const blob = body instanceof Blob
    const options: RequestInit = {
      method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer', keepalive, signal,
      headers: { Authorization: 'Bearer ' + this.secret, 'X-Studio-Session': this.session, 'Content-Type': blob ? model : 'application/json', ...headers },
      body: blob ? body : JSON.stringify(body),
    }
    const response = window.agentHost?.post ? await window.agentHost.post(action, options) : await fetch(this.base + 'editor/' + action, options)
    if (response.ok) return response
    const reason = await response.json().then(data => String(data.error), () => '')
    throw new Refused(response.status, reason)
  }
  private async open(signal: AbortSignal) {
    if (window.agentHost) {
      const host = await window.agentHost.start()
      if (!host.base) throw new Refused(500, host.error || 'The agent connection could not start.')
      this.base = host.base
    } else this.base = new URL('agent/', document.baseURI).href
    const account='account' in this.studio&&this.workspace==='world'?this.studio.account:undefined
    const response = await this.post('open', this.workspace?{'X-Studio-Workspace':this.workspace}:{}, {account}, false, signal)
    // A plain file server answers with a page.
    const { key, session, inviteId } = await response.json().catch(() => ({}))
    if (!key) throw new Refused(404, '')
    signal.throwIfAborted()
    this.session = session
    this.inviteId=inviteId||''
    this.set({ state: this.name ? 'connected' : 'ready', link: this.base + key })
  }

  private async listen(signal: AbortSignal) {
    let wait = 0
    while (!signal.aborted) {
      try {
        if (!this.session) await this.open(signal)
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(40000)])
        const { agent, command } = await (await this.post('poll', {}, {}, false, timeout)).json() as { agent?: string, command?: Command }
        if (signal.aborted) return
        wait = 0
        if (agent && (agent !== this.name || this.state !== 'connected')) {
          if (agent !== this.name) this.onNotice(`${agent} connected`)
          this.remember()
          this.set({ state: 'connected', name: agent })
        } else if (this.state === 'retrying') this.set({ state: this.name ? 'connected' : 'ready' })
        if (command) await this.answer(command, signal)
      } catch (error) {
        if (signal.aborted) return
        const status = error instanceof Refused ? error.status : 0
        if(status===401&&this.workspace==='world'){
          this.stop()
          return this.set({state:'failed',error:'Sign in again to invite an agent to your server session.'})
        }
        if (status === 410) { this.session = ''; continue }
        if (status === 409) { this.session = ''; return this.set({ state: 'moved' }) }
        if (!this.link && (status === 404 || status === 405 || status === 501)) {
          return this.set({ state: 'failed', error: 'This copy of SWG Tools is hosted without the agent service. Run it with npm run dev, the desktop app or the Docker image.' })
        }
        if (!this.link && status) return this.set({ state: 'failed', error: (error as Error).message || 'The agent connection could not start.' })
        this.set({ state: 'retrying' })
        await new Promise(resolve => setTimeout(resolve, wait = Math.min(15000, wait * 2 || 1000)))
      }
    }
  }
  private note(entry: Pick<Note, 'kind'> & Partial<Note>) {
    const full = { id: crypto.randomUUID(), at: Date.now(), by: this.name || 'Agent', agent: true, ...entry }
    const known = this.chat.some(e => e.id === full.id)
    this.set({ chat: known ? this.chat.map(e => e.id === full.id ? full : e) : [...this.chat.slice(-kept + 1), full] })
    return full
  }
  private share(args: Record<string, unknown>) {
    const entries = told(args)
    if (!entries.length) throw Error('Give an instruction, a message, or both.')
    entries.forEach(entry => this.note(entry))
    return { shown: true }
  }
  private async answer(command: Command, signal: AbortSignal) {
    const headers = { 'X-Studio-Command': command.id }
    // The same command comes back if its result never arrived. Don't apply it twice.
    if (this.last?.id !== command.id) {
      let body: Blob | object, error: string | undefined
      // The live service keeps the chat of a live session itself.
      const doing = this.live || command.tool === update ? undefined
        : this.note({ kind: 'action', tool: command.tool, args: brief(command.args), state: 'doing' })
      try {
        const file = command.file ? await (await this.post('file', headers, {}, false, signal)).blob() : undefined
        const result: { file?: Blob } | Record<string, unknown> = "execute" in this.studio ? await this.studio.execute(command) :
          command.tool === update ? this.share(command.args) : await (this.live?.run ?? applyCommand)(this.studio, command, pending => {
          this.set({ pending })
          this.onNotice('Your agent prepared a package. Open the agent dialog to save it.')
        }, file)
        const quiet = !this.workspace && doing && command.tool === 'get_scene' && !this.chat.some(e => e.kind === 'instruction')
        body = result.file ?? { result: quiet ? { ...result, note: nudge } : result }
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
        body = { error }
      }
      if (doing) this.note({ ...doing, state: error ? 'failed' : 'done', error })
      this.last = { id: command.id, body }
      const { id, tool } = command
      this.set({ activity: [{ id, tool, at: Date.now(), error }, ...this.activity].slice(0, 6) })
    }
    try { await this.post('result', headers, this.last!.body, false, signal) }
    catch (error) {
      if (!(error instanceof Refused) || error.status !== 413) throw error
      await this.post('result', headers, { error: 'The result is too large to send.' }, false, signal)
    }
  }
}
