export type SwgEvent={name:string,frame:number}

export function validEvents(events:unknown):events is SwgEvent[]{
  if(!Array.isArray(events)||events.length>4096)return false
  const names=new Map<string,Set<number>>()
  for(const event of events){
    if(typeof event?.name!=='string'||!/^[-A-Za-z0-9_:./ ]{1,128}$/.test(event.name)||!event.name.trim()
      ||!Number.isInteger(event.frame)||event.frame<0||event.frame>32767)return false
    const frames=names.get(event.name)??new Set<number>()
    if(frames.has(event.frame))return false
    frames.add(event.frame)
    names.set(event.name,frames)
  }
  return names.size<=1024
}

// Read an unwrapped frame interval. A stalled tab must not enqueue an
// unbounded backlog of effects when it resumes.
export function crossedMessages(events:SwgEvent[],after:number,through:number,end:number,repeat?:number) {
  if(!events.length||through<=after||end<=0)return []
  const length=repeat===undefined?0:end-repeat
  const result:{event:SwgEvent,at:number}[]=[]
  const start=Math.max(after+1,through-Math.max(end,120))
  for(const event of events){
    if(event.frame>end)continue
    const step=repeat!==undefined&&event.frame>=repeat ? length : 0
    const first=event.frame+(step?Math.max(0,Math.ceil((start-event.frame)/step))*step:0)
    for(let at=first;at>=start&&at<=through;at+=step){
      result.push({event,at})
      if(!step||result.length>=4096)break
    }
    if(result.length>=4096)break
  }
  return result.sort((a,b)=>a.at-b.at||b.event.frame-a.event.frame)
}

export function dispatchMessages(root:string,events:SwgEvent[],after:number,through:number,
  end:number,repeat:number|undefined,source:'preview'|'timeline'){
  const hits=crossedMessages(events,after,through,end,repeat)
  for(const {event,at} of hits){
    // Native messages describe cues. Never execute asset data as commands.
    window.dispatchEvent(new CustomEvent('swg:animation-message',{
      detail:{...event,root,source,elapsedFrames:through-at}
    }))
  }
  return hits.at(-1)?.event
}
