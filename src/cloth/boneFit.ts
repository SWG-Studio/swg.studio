// Each moving vertex retains its original parents. Fit the extra motion of
// the strongest parent as a convex combination of shared translation tracks.
// A zero track refers to that parent itself, so pins never need helpers.
export type Curve={
  kind:'physics'|'shape'|'combined'
  vertex:number
  parent:number
  slot:number
  weight:number
  capacity:number
  path:Float32Array
}
type Share={joint:number;weight:number}
type Fit={curve:Curve;shares:Share[];error:number;priority:number;group:number}

function peak(path:Float32Array){
  let max=0
  for(let i=0;i<path.length;i+=3)max=Math.max(max,path[i]**2+path[i+1]**2+path[i+2]**2)
  return max
}

function blend(out:Float32Array,shares:Share[],helpers:Curve[]){
  out.fill(0)
  for(const {joint,weight} of shares)if(joint>=0){
    const a=helpers[joint].path
    for(let j=0;j<a.length;j++)out[j]+=weight*a[j]
  }
}

// Minimize squared error along the line from the current fit to a new
// candidate. Accept only improvements in the worst frame, so a one-frame
// contact is not lost to a long stretch of nearly stationary animation.
function improve(fit:Fit,from:Share[],helpers:Curve[],work:Float32Array){
  const {curve}=fit
  const target=curve.path,id=helpers.length-1,next=helpers[id].path
  let mix=1
  if(from.length){
    blend(work,from,helpers)
    let dot=0,length=0
    for(let j=0;j<next.length;j++){
      const d=next[j]-work[j]
      dot+=d*(target[j]-work[j])
      length+=d*d
    }
    if(dot<=0 || !length)return
    mix=Math.min(1,dot/length)
  }
  let error=0
  for(let j=0;j<next.length;j+=3){
    const x=target[j]-next[j]*mix-work[j]*(1-mix)
    const y=target[j+1]-next[j+1]*mix-work[j+1]*(1-mix)
    const z=target[j+2]-next[j+2]*mix-work[j+2]*(1-mix)
    error=Math.max(error,x*x+y*y+z*z)
    if(error>=fit.error)return
  }
  fit.error=error
  fit.shares=mix===1?[]:from.map(s=>({joint:s.joint,weight:s.weight*(1-mix)}))
  fit.shares.push({joint:id,weight:mix})
}

export async function fitCurves(curves:Curve[],scale:number,limit:number,signal?:AbortSignal){
  const helpers:Curve[]=[]
  const fits:Fit[]=curves.map(curve=>{
    const error=peak(curve.path)
    // A blink or lip closure can be tiny relative to the mesh's full height.
    // Judge facial error against its range of motion. Keep shape coefficients
    // and sampled time curves in separate groups, even on the same head.
    const gain=curve.kind==='physics'?1:Math.max(1,scale/Math.max(scale*.02,8*Math.sqrt(error)))
    const group=curve.parent*3+(curve.kind==='physics'?0:curve.kind==='shape'?1:2)
    return {curve,error,shares:[{joint:-1,weight:1}],priority:(curve.weight*gain)**2,group}
  })
  const groups=new Map<number,Fit[]>()
  for(const fit of fits){
    if(!groups.has(fit.group))groups.set(fit.group,[])
    groups.get(fit.group)!.push(fit)
  }
  if(groups.size>limit)throw Error('Too many moving joints on one surface. Split the mesh or use the morph target format.')
  const scratch=new Map<number,Float32Array>()
  const represented=new Set<number>()
  let yielded=performance.now()
  while(helpers.length<limit){
    signal?.throwIfAborted()
    // Reserve the last helpers for contacts with more than 0.1% of the
    // surface's span in residual movement. Small parts rarely need them.
    const tolerance=scale*(helpers.length>=96 ? .001 : .00002)
    let pivot:Fit|undefined,worst=tolerance*tolerance
    for(const fit of fits){
      if(represented.size<groups.size && represented.has(fit.group))continue
      const score=fit.error*fit.priority
      if(score>worst || !pivot && !represented.has(fit.group)){
        pivot=fit
        worst=score
      }
    }
    if(!pivot)break
    const anchor=pivot.curve
    helpers.push(anchor)
    represented.add(pivot.group)
    const length=anchor.path.length
    let work=scratch.get(length)
    if(!work)scratch.set(length,work=new Float32Array(length))
    for(const fit of groups.get(pivot.group)!){
      if(fit===pivot){
        fit.shares=[{joint:helpers.length-1,weight:1}]
        fit.error=0
        continue
      }
      if(fit.error*fit.priority<=tolerance*tolerance)continue
      const {capacity}=fit.curve
      if(fit.shares.length<capacity)improve(fit,fit.shares,helpers,work)
      else if(capacity===1)improve(fit,[],helpers,work)
      else{
        // Retain the four-influence limit even on a blended sleeve seam.
        for(const {joint} of fit.shares)improve(fit,[{joint,weight:1}],helpers,work)
      }
      if(performance.now()-yielded>45){
        await new Promise(resolve=>setTimeout(resolve,0))
        signal?.throwIfAborted()
        yielded=performance.now()
      }
    }
  }
  return {helpers,fits}
}
