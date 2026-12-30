import type {Parameter,Values} from './keyforms'

// Both sides use the model's naming convention. The character's R appears
// on screen left. Share one reference frame across all paint in the ear.
export const earParts=/^Ear(?:Back|Rim|Bowl|Tuft|Fold)?([RL])$/
export const earControls:Parameter[]=['FarWidth','NearWidth','TipSpread','TipLift'].map(name=>({
  id:'StudioEar'+name,min:-1,max:1,default:0,
}))

export function earFrame(xy:Float32Array) {
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity
  for(let i=1;i<xy.length;i+=2){
    left=Math.min(left,xy[i]);right=Math.max(right,xy[i])
    top=Math.min(top,xy[i+1]);bottom=Math.max(bottom,xy[i+1])
  }
  const height=Math.max(1,(bottom-top)*.73)
  return {x:(left+right)/2,y:top+height,height}
}

export function shapeEar(frame:ReturnType<typeof earFrame>,side:number,pose:Values,x:number,y:number) {
  const yaw=Math.max(-1,Math.min(1,(pose.ParamAngleX||0)/30))*side
  const t=Math.max(0,Math.min(1,(frame.y-y)/frame.height))
  const w=t*t*(3-2*t)
  const width=(yaw>0?pose.StudioEarFarWidth:pose.StudioEarNearWidth)*.36
  // Rotate the tip outward and change projected width together. Weight goes
  // to zero at the hair so the attachment and the frontal drawing stay put.
  const spread=side*pose.StudioEarTipSpread*frame.height*.17
  const lift=pose.StudioEarTipLift*frame.height*.12
  return [x+Math.abs(yaw)*(width*(x-frame.x)*Math.min(1,2*w)+spread*w),y-Math.abs(yaw)*lift*w]
}
