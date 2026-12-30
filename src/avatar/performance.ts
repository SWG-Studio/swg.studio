import type { Values } from './keyforms'

// Ten-second review take. All values are authored in parameter space.
// Cubic Hermite interpolation carries velocity through intermediate poses.
const keys=[
  // time, yaw, lift, roll, torso yaw, gaze X/Y, brow, smile
  [0,0,0,0,0,0,0,0,0],
  [.28,0,0,0,0,0,0,0,0],
  [.51,-2,-2,1,0,-.42,.06,.12,.08],
  [1.12,-25,1,2,-3,-.17,.07,.27,.14],
  [1.45,-30,5,1,-5,.02,0,.18,.17],
  [1.92,-27,12,-2,-5,.11,.16,.23,.18],
  [2.12,-25,11,-2,-5,.42,.07,.2,.17],
  [2.62,1,-5,0,-1,.45,.06,.08,.16],
  [3.18,29,2,3,4,.04,.02,.2,.27],
  [3.42,30,5,2,5,-.08,0,.23,.25],
  [3.8,26,10,-1,5,-.29,-.04,.2,.23],
  [4.36,2,1,-3,2,-.07,-.13,.04,.13],
  [4.96,-5,-24,-7,-1,0,-.32,-.16,.18],
  [5.28,-5,-15,-6,-2,0,.16,.06,.24],
  [5.84,0,5,-1,0,.04,.03,.34,.45],
  [6.19,3,6,3,0,.12,.05,.29,.5],
  [6.68,10,2,10,1,.02,.02,.16,.34],
  [7.08,12,-3,13,2,-.13,.01,.34,.6],
  [7.56,5,3,7,2,-.41,.2,.21,.62],
  [8.08,-16,12,-4,-1,.05,.14,.16,.41],
  [8.49,-19,10,-8,-3,.31,.02,.2,.33],
  [8.97,-9,-1,-7,-2,.14,0,.08,.45],
  [9.4,1,2,1,0,0,0,.06,.21],
  [9.86,0,0,0,0,0,0,0,0],
  [10,0,0,0,0,0,0,0,0],
]
function curve(t:number) {
  let i=0
  while(i<keys.length-2 && t>keys[i+1][0])i++
  const a=keys[Math.max(0,i-1)],b=keys[i],c=keys[i+1],d=keys[Math.min(keys.length-1,i+2)]
  const span=c[0]-b[0],u=Math.min(1,Math.max(0,(t-b[0])/span)),v=1-u
  return b.map((x,k)=>{
    const m=(c[k]-x)*(x-a[k])>0?(c[k]-a[k])*span/(c[0]-a[0]):0
    const n=(d[k]-c[k])*(c[k]-x)>0?(d[k]-x)*span/(d[0]-b[0]):0
    return v*v*((1+2*u)*x+u*m)+u*u*((1+2*v)*c[k]-v*n)
  })
}
export function actingAt(t:number):Values {
  const [,x,y,z,body,gaze,up,brow,smile]=curve(t)
  const bell=(time:number,attack:number,release:number)=>{
    const u=(t-time)/(t<time?attack:release)
    return Math.abs(u)<1 ? .5+.5*Math.cos(u*Math.PI) : 0
  }
  const blink=(delay:number)=>Math.min(1,1.14*(bell(2.47+delay,.094,.153)+bell(4.88+delay,.12,.2)+bell(8.94+delay,.096,.17)))
  const speech=.56*bell(6.05,.17,.16)+.28*bell(6.32,.12,.1)+.83*bell(6.62,.215,.19)
    +.41*bell(6.98,.146,.18)+.24*bell(7.32,.145,.156)
  return {
    ParamAngleX:Math.max(-30,Math.min(30,x)),ParamAngleY:y,ParamAngleZ:z,
    ParamBodyAngleX:body,ParamBodyAngleY:y*.14,ParamBodyAngleZ:z*.19,
    ParamBreath:.35*(1-Math.cos(t*2*Math.PI/5)),
    ParamEyeBallX:gaze,ParamEyeBallY:up,
    ParamEyeLOpen:1-blink(.006),ParamEyeROpen:1-blink(0),
    ParamEyeLSmile:smile*.8,ParamEyeRSmile:smile*.8,
    ParamBrowLY:brow+.22*bell(6.6,.4,.5),ParamBrowRY:brow,
    ParamBrowLAngle:smile*.2,ParamBrowRAngle:smile*.2,
    ParamMouthForm:smile,ParamMouthOpenY:speech,
  }
}
