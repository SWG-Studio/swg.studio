import * as T from 'three'
import {continuousEuler} from '../importAnimation'
import type {Entry,Track,Vec} from '../project'
import {readAnimation,type NativeClip} from './animation'
import {Cursor,info,one,parseIff,requireData} from './iff'
import {actions,resolve,traversal,type Generator,type Inputs,type Machine,type Plan} from './machine'
import type {TreLibrary} from './treLibrary'
import {validEvents} from '../swgEvents'

type Pose={p:T.Vector3,q:T.Quaternion}
type Sample={
  end:number,speed:number,priority:Map<string,number>,events:NativeClip['events'],
  at:(id:string,frame:number)=>Pose|undefined,generator?:Generator,travel:boolean
}
const quat=(v:Vec)=>new T.Quaternion().setFromEuler(new T.Euler(...v.map(T.MathUtils.degToRad) as Vec))
function mix(a:Pose|undefined,b:Pose|undefined,t:number) {
  if(!a||!b)return a??b
  return {p:a.p.lerp(b.p,t),q:a.q.slerp(b.q,t)}
}
function curve(track:Track|undefined,rotation=false) {
  const keys=track?Object.keys(track).map(Number):[]
  return (at:number):Vec=>{
    if(!track||!keys.length)return [0,0,0]
    let i=0,j=keys.length
    while(i+1<j){
      const mid=(i+j)>>>1
      if(keys[mid]<=at)i=mid
      else j=mid
    }
    const a=track[keys[i]]
    if(j===keys.length||keys[i]===at)return a
    const b=track[keys[j]], t=(at-keys[i])/(keys[j]-keys[i])
    if(rotation)return continuousEuler(new T.Euler().setFromQuaternion(quat(a).slerp(quat(b),t)))
    return a.map((v,k)=>v+(b[k]-v)*t) as Vec
  }
}
function combine(a:Sample,b:Sample,t:number,priority=false):Sample {
  const end=priority?a.end:Math.max(1,Math.round(a.end+(b.end-a.end)*t))
  const primary=priority||t<.5?a:b
  const ranks=new Map(a.priority)
  for(const [id,p] of b.priority) ranks.set(id,Math.max(p,ranks.get(id)??-Infinity))
  return {end,priority:ranks,speed:a.speed+(b.speed-a.speed)*t,travel:a.travel||b.travel,
    events:primary.events.map(e=>({...e,frame:Math.round(e.frame*end/primary.end)})),generator:primary.generator,
    at(id,f){
      const av=a.at(id,f*a.end/end),bv=b.at(id,priority?f%b.end:f*b.end/end)
      if(priority)return (a.priority.get(id)??-Infinity)>=(b.priority.get(id)??-Infinity)?av??bv:bv??av
      return mix(av,bv,t)
    }}
}

export function chooseAmbient(gen:Generator,random=Math.random()) {
  const total=gen.choices.reduce((sum,c)=>sum+Math.max(0,c.weight),0)
  let roll=random*total
  return gen.choices.find(c=>(roll-=Math.max(0,c.weight))<0)?.name
}

// Resolve the selected state into editable local keys. Decode only the
// relevant branches and keep the animation graph independent of scene pose.
export async function playState(lib:TreLibrary,machine:Machine,entries:Entry[],fps:number,from:string,to:string,
  input:Inputs,actionName='',signal?:AbortSignal) {
  const src=machine.states.get(from),dest=machine.states.get(to)
  requireData(src&&dest,'Select a valid state.')
  requireData(Number.isFinite(input.speed)&&input.speed>=0&&input.speed<=50)
  const pending=new Map<string,Promise<NativeClip>>(), missing=new Set<string>()
  const bones=new Map(entries.filter(e=>e.type==='bone').map(e=>[e.id,e]))
  const ranks=new Map<string,number>(), masks=new Map<string,Set<string>>()
  if(lib.has('animation/priority_map.iff')){
    const pri=info(one(parseIff(await lib.read('animation/priority_map.iff')),'0000'))
    while(pri.left())ranks.set(pri.string().toLowerCase(),(pri.u16()<<16)>>16)
  }
  const rank=(key:string)=>ranks.get(key)??0
  const notes=new Set<string>()
  async function build(plan:Plan):Promise<Sample> {
    signal?.throwIfAborted()
    if('path' in plan){
      const {path,rate,priority,generator}=plan
      requireData(pending.size<64,'Too many clip dependencies.')
      if(!pending.has(path))pending.set(path,readAnimation(lib,path,entries,fps))
      const clip=await pending.get(path)!
      const mask=priority.length===4?priority[1]:''
      if(mask && !masks.has(mask)){
        const c=new Cursor(one(one(parseIff(await lib.read(mask)),'0000'),'INGR').bytes)
        const names=new Set<string>()
        for(let i=c.u16();i>0;i--)names.add(c.string().toLowerCase())
        masks.set(mask,names)
      }
      const values=new Map<string,number>()
      const curves=new Map<string,(f:number)=>Pose>()
      function bind(id:string,tracks:NativeClip['travel'],value:number){
        if(!tracks)return
        const p=curve(tracks.position),q=curve(tracks.rotation,true)
        curves.set(id,(f)=>({p:new T.Vector3(...p(f)),q:quat(q(f))}))
        values.set(id,value)
      }
      for(const [id,channels] of clip.tracks){
        const bone=bones.get(id)!
        const name=String(bone.object.userData.swgJoint??bone.object.name).toLowerCase()
        bind(id,channels,rank(mask?priority[masks.get(mask)!.has(name)?2:3]:priority[1]))
      }
      values.set('',rank(priority[0]))
      bind('',clip.travel,rank(priority[0]))
      clip.missing.forEach(n=>missing.add(n))
      const end=Math.max(1,Math.round(clip.end/rate))
      return {end,speed:(clip.speed??0)*rate,priority:values,travel:!!clip.travel,generator,
        events:clip.events.map(e=>({...e,frame:Math.round(e.frame*end/clip.end)})),
        at:(id,f)=>curves.get(id)?.(f*clip.end/end)}
    }
    const children:Sample[]=[]
    for(const p of plan.children){
      try{ children.push(await build(p)) }
      catch(e){
        signal?.throwIfAborted()
        if(plan.kind!=='speed')throw e
        notes.add(e instanceof Error?e.message:String(e))
      }
    }
    requireData(children.length,'No playable movement clips in this state.')
    if(plan.kind==='priority')return combine(children[0],children[1],0,true)
    if(plan.kind==='direction')return combine(children[0],children[1],plan.weight)
    children.sort((a,b)=>a.speed-b.speed)
    const moving=children.filter(c=>c.speed>0)
    if(!moving.length || input.speed===0)return children[0]
    const index=moving.findIndex(c=>c.speed>=input.speed)
    const track=index<=0?moving[index<0?moving.length-1:0]:combine(moving[index-1],moving[index],
      (input.speed-moving[index-1].speed)/(moving[index].speed-moving[index-1].speed))
    const end=Math.max(1,Math.round(track.end*track.speed/input.speed))
    return {...track,end,events:track.events.map(e=>({...e,frame:Math.round(e.frame*end/track.end)})),
      at:(id,t)=>track.at(id,t*track.end/end)}
  }

  const loop=await build(resolve(machine,dest.loop,input,true))
  const transitions=traversal(src,dest)
  const action=actions(dest,input.speed>0).get(actionName)
  if(actionName&&!action)throw Error('Unknown action in '+dest.path)
  const queue:{track:Sample,add:boolean,name:string}[]=[]
  for(const name of transitions){
    if(!machine.animations.has(name)){notes.add('No transition mapping for '+name);continue}
    queue.push({track:await build(resolve(machine,name,input)),add:false,name})
  }
  if(action)queue.push({track:await build(resolve(machine,action.logical,input)),add:action.add,name:action.logical})
  signal?.throwIfAborted()
  // The client defers the new locomotion loop by the priority blend time.
  // Keep both clocks running while the action track owns individual joints.
  const delay=transitions.length?Math.ceil(.25*fps):0
  const prior=delay&&src.loop!==dest.loop?await build(resolve(machine,src.loop,input,true)):loop
  const actionEnd=queue.reduce((n,c)=>n+c.track.end,0)
  const release=queue.length?Math.ceil(.25*fps):0
  const repeatFrom=Math.max(delay,actionEnd+release)
  const end=repeatFrom+loop.end
  const selected=[...bones.keys()].filter(id=>loop.priority.has(id)||prior.priority.has(id)||queue.some(c=>c.track.priority.has(id)))
  requireData(end<=10000 && end*(selected.length+1)<=90000,'State sequence exceeds the editable timeline limit.')
  const tracks:NativeClip['tracks']=new Map()
  let travel:NativeClip['travel']
  const events:NativeClip['events']=[]
  const segments=queue.map((q,i)=>({...q,start:queue.slice(0,i).reduce((n,p)=>n+p.track.end,0)}))
  const channel=(frame:number)=>frame<delay?prior:loop
  const phase=(frame:number)=>frame<delay?frame%prior.end:(frame-delay)%loop.end
  // TrackAnimationController_PriorityBlendAnimation chooses the message
  // owner by locomotion priority. AddAnimation delivers both sources.
  const owns=(a:Sample,b:Sample,id:string)=>(a.priority.get(id)??-Infinity)>=(b.priority.get(id)??-Infinity)
  for(const {track,start,add} of segments){
    for(const event of track.events){
      const frame=start+event.frame
      if(add||owns(track,channel(frame),''))events.push({...event,frame})
    }
  }
  for(const [base,start,limit] of [[prior,0,delay],[loop,delay,end]] as const){
    if(start>=limit)continue
    for(const event of base.events)for(let frame=start+event.frame;frame<=limit;frame+=base.end){
      if(frame===limit && limit!==end)break
      const active=segments.find(q=>frame>=q.start&&frame<q.start+q.track.end)
      if(!active||active.add||!owns(active.track,base,''))events.push({...event,frame})
      requireData(events.length<=8192,'Too many repeated animation messages.')
    }
  }
  const unique=[...new Map(events.map(e=>[e.frame+':'+e.name,e])).values()].sort((a,b)=>a.frame-b.frame)
  requireData(validEvents(unique),'Invalid action messages at this frame rate.')
  for(const id of [...selected,...(loop.travel||prior.travel||queue.some(q=>q.track.travel)?['']:[])]){
    const initial=bones.get(id)?.initial
    const rest=():Pose=>({p:new T.Vector3(...(initial?.position??[0,0,0])),q:quat(initial?.rotation??[0,0,0])})
    const position:Track={},rotation:Track={}
    let previous:Vec|undefined,last:Pose|undefined,anchor:Pose|undefined
    let weight=0,held:Pose|undefined
    let travelOrigin:Pose|undefined,previousPhase=-1
    for(let frame=0;frame<=end;frame++){
      const active=segments.find(q=>frame>=q.start&&frame<q.start+q.track.end)
      const base=channel(frame),time=phase(frame)
      const pose=base.at(id,time)??rest()
      if(!id){
        if(frame>0 && (frame===delay||time<previousPhase)){
          const tip=channel(frame-1).at('',channel(frame-1).end)??rest()
          if(travelOrigin){
            tip.p.applyQuaternion(travelOrigin.q).add(travelOrigin.p)
            tip.q.premultiply(travelOrigin.q)
          }
          travelOrigin=tip
        }
        previousPhase=time
        if(travelOrigin){
          pose.p.applyQuaternion(travelOrigin.q).add(travelOrigin.p)
          pose.q.premultiply(travelOrigin.q)
        }
      }
      const sample=active?.track.at(id,frame-active.start)
      if(active&&frame===active.start)anchor=last
      const wins=!!sample && !!active && (active.add||owns(active.track,base,id))
      // AddAnimation composes the full offset, without a priority ramp.
      weight=active?.add&&wins?1:T.MathUtils.clamp(weight+(wins?1:-1)/(.25*fps),0,1)
      if(sample&&active&&wins){
        if(active.add){
          const bind=rest()
          sample.p.sub(bind.p).add(pose.p)
          // SWG applies the additive rotation on the left of the base pose.
          sample.q.multiply(bind.q.invert()).multiply(pose.q)
        }
        const t=(frame-active.start)/(.15*fps)
        held=anchor&&t<1?mix({p:anchor.p.clone(),q:anchor.q.clone()},sample,t):sample
      }
      const value=held&&weight>0?mix(pose,held,weight)!:pose
      position[frame]=value.p.toArray()
      previous=rotation[frame]=continuousEuler(new T.Euler().setFromQuaternion(value.q),previous)
      last=value
    }
    if(id)tracks.set(id,{position,rotation})
    else travel={position,rotation}
  }
  const clip:NativeClip={path:dest.loop,end,fps,matched:tracks.size,total:tracks.size+missing.size,missing:[...missing],
    tracks,travel,events:unique,repeatFrom}
  if(action?.hide)clip.hideHeld=[segments.at(-1)!.start,actionEnd]
  return {clip,queue:queue.map(c=>c.name),generator:loop.generator,hide:!!action?.hide,notes:[...notes],sources:[...pending.keys()]}
}
type Result=Awaited<ReturnType<typeof playState>>
export function availableActions(machines:Machine[],state:string,moving:boolean) {
  const names=new Set<string>()
  for(const machine of machines){
    const dest=machine.states.get(state)
    if(dest) for(const [name,action] of actions(dest,moving))
      if(machine.animations.has(action.logical))names.add(name)
  }
  return [...names].sort()
}

export async function playControllers(lib:TreLibrary,machines:Machine[],entries:Entry[],fps:number,
  from:string,to:string,input:Inputs,actionName:string,signal?:AbortSignal) {
  const results:Result[]=[]
  const mapped=new Set<string>()
  for(const machine of machines){
    const dest=machine.states.get(to)??[...machine.states.values()][0]
    const current=machine.states.get(from)??dest
    const action=actions(dest,input.speed>0).get(actionName)
    const name=action && machine.animations.has(action.logical)?actionName:''
    const result=await playState(lib,machine,entries,fps,current.path,dest.path,input,name,signal)
    result.queue.forEach(n=>mapped.add(n))
    results.push(result)
  }
  const primary=results[0]
  if(results.length===1)return primary
  // Action messages share the game clock. A face loop continues while the
  // body plays a transition and vice versa. Never stretch a blink to a gait.
  const repeatFrom=Math.max(...results.map(r=>r.clip.repeatFrom??0))
  const end=repeatFrom+primary.clip.end-(primary.clip.repeatFrom??0)
  const tracks:NativeClip['tracks']=new Map()
  const events:NativeClip['events']=[]
  const missing=new Set<string>()
  let travel:NativeClip['travel']
  requireData(end<=10000 && end*results.reduce((n,r)=>n+r.clip.matched,0)<=180000,'Sequence too large to bake.')
  for(const {clip} of results){
    const start=clip.repeatFrom??0,len=clip.end-start
    function extend(track:Track|undefined){
      if(!track)return
      const next:Track={}
      for(let f=0;f<=end;f++)next[f]=track[f<clip.end?f:start+(f-start)%len]
      if(end===clip.end)next[end]=track[end]
      return next
    }
    for(const [id,v] of clip.tracks)if(!tracks.has(id))tracks.set(id,{position:extend(v.position),rotation:extend(v.rotation)})
    if(clip.travel&&!travel)travel={position:extend(clip.travel.position),rotation:extend(clip.travel.rotation)}
    for(const e of clip.events)for(let f=e.frame;f<=end;f+=len){
      events.push({...e,frame:f})
      if(f<start)break
      requireData(events.length<=4096)
    }
    clip.missing.forEach(n=>missing.add(n))
  }
  const unique=[...new Map(events.map(e=>[e.frame+':'+e.name,e])).values()].sort((a,b)=>a.frame-b.frame)
  requireData(validEvents(unique))
  const clip={...primary.clip,hideHeld:results.find(r=>r.clip.hideHeld)?.clip.hideHeld,end,repeatFrom,tracks,travel,matched:tracks.size,total:tracks.size+missing.size,missing:[...missing],events:unique}
  const notes=results.flatMap(r=>r.notes).filter(message=>!mapped.has(message.replace('No transition mapping for ','')))
  return {...primary,clip,notes,hide:results.some(r=>r.hide),sources:results.flatMap(r=>r.sources),queue:[...mapped]}
}
