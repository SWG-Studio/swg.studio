import { MathUtils, Quaternion, Vector3 } from 'three'
export type Calibration = {
  serial:string; fx:number; fy:number; cx:number; cy:number
  width:number; height:number; depthWidth:number; depthHeight:number
}

/** MediaPipe pose landmark numbers. Left and right are the person's own. */
export const joints = {
  nose:0, leftEar:7, rightEar:8, leftShoulder:11, rightShoulder:12, leftElbow:13, rightElbow:14, leftWrist:15, rightWrist:16,
  leftPinky:17, rightPinky:18, leftIndex:19, rightIndex:20, leftHip:23, rightHip:24, leftKnee:25, rightKnee:26,
  leftAnkle:27, rightAnkle:28, leftHeel:29, rightHeel:30, leftToe:31, rightToe:32,
} as const
export const jointCount = 33

export type Landmark = {x:number;y:number;z:number;visibility?:number}
/** Meters. X points to the right of the picture, Y up and Z toward the sensor. */
export type Body = { points:Vector3[]; confidence:number[] }

const torso = [joints.leftShoulder,joints.rightShoulder,joints.leftHip,joints.rightHip]
// The sensor sees skin and clothes. Joints lie roughly this far behind them.
const inset = (joint:number)=>joint>=joints.leftHip && joint<=joints.rightHip ? .11 : joint===joints.leftShoulder||joint===joints.rightShoulder ? .08
  : joint>=joints.leftKnee && joint<=joints.rightKnee ? .055 : .035

/** The bridge sends the sensor's mirrored picture. Pictures here are already unmirrored. */
export function depthAt(depth:Uint16Array,c:Calibration,u:number,v:number) {
  const scale = c.width/c.depthWidth
  const column = Math.floor((c.width-1-u)/scale), row = Math.floor(v/scale)
  const values:number[] = []
  for (let y=row-2;y<=row+2;y++) for (let x=column-2;x<=column+2;x++) {
    if (x<0||y<0||x>=c.depthWidth||y>=c.depthHeight) continue
    const value = depth[y*c.depthWidth+x]
    if (value) values.push(value)
  }
  if (values.length<4) return
  // Favor the nearer surface so a thin arm isn't averaged with the wall behind it.
  return values.sort((a,b)=>a-b)[Math.floor(values.length*.3)]/1000
}

export function unproject(c:Calibration,u:number,v:number,z:number) {
  return new Vector3((u-(c.width-1-c.cx))/c.fx*z,-(v-c.cy)/c.fy*z,-z)
}

/**
 * The pose model knows the shape of a body but only guesses its distance. Depth
 * is measured but has holes and hits the wrong surface at outlines. Place the
 * body by its torso, then accept each measurement that agrees with the shape.
 */
export function fuse(image:Landmark[],shape:Landmark[],depth:Uint16Array,c:Calibration):Body|undefined {
  const pixel = (i:number)=>[image[i].x*c.width,image[i].y*c.height] as const
  const measured = image.map((p,i)=>{
    const [u,v] = pixel(i)
    // A face is too small for the depth sensor to resolve its features.
    const z = i>10 && (p.visibility??0)>.5 ? depthAt(depth,c,u,v) : undefined
    return z===undefined ? undefined : z+inset(i)
  })
  const placed = torso.flatMap(i=>measured[i]===undefined?[]:[measured[i]!-shape[i].z]).sort((a,b)=>a-b)
  if (!placed.length) return
  const middle = placed.length>>1
  const distance = placed.length%2 ? placed[middle] : (placed[middle-1]+placed[middle])/2
  const points = image.map((_,i)=>{
    const guess = Math.max(.3,distance+shape[i].z)
    const z = measured[i]
    const [u,v] = pixel(i)
    // Trust fades with disagreement, so a joint near the limit doesn't flip between the two.
    return unproject(c,u,v,z===undefined ? guess : MathUtils.lerp(guess,z,.8*(1-MathUtils.smoothstep(Math.abs(z-guess),.15,.35))))
  })
  const inside = (i:number)=>image[i].x>0 && image[i].x<1 && image[i].y>0 && image[i].y<1
  return {points,confidence:image.map((p,i)=>inside(i)?MathUtils.smoothstep(p.visibility??0,.35,.7):0)}
}

const gain = (hz:number,dt:number)=>1-Math.exp(-2*Math.PI*hz*dt)

/**
 * One Euro filter. Steady when still, with little delay on fast movement. Speed is
 * tracked as a direction, so noise that jumps back and forth doesn't count as movement.
 * A pace below 1 smooths more and follows later.
 */
export class Steady {
  private value?:Vector3
  private last = new Vector3()
  private velocity = new Vector3()
  constructor(private still:number,private response:number) {}
  next(point:Vector3,dt:number,pace=1) {
    if (!this.value || dt>.5) {
      this.velocity.set(0,0,0)
      this.value = point.clone()
    } else {
      this.velocity.lerp(point.clone().sub(this.last).divideScalar(dt),gain(1,dt))
      this.value.lerp(point,gain(pace*(this.still+this.response*this.velocity.length()),dt))
    }
    this.last.copy(point)
    return this.value.clone()
  }
}

/** The same filter for rotations. */
export class SteadyTurn {
  private value?:Quaternion
  private last = new Quaternion()
  private velocity = new Vector3()
  constructor(private still:number,private response:number) {}
  next(turn:Quaternion,dt:number,pace=1) {
    if (!this.value || dt>.5) {
      this.velocity.set(0,0,0)
      this.value = turn.clone()
    } else {
      const step = turn.clone().multiply(this.last.invert())
      if (step.w<0) step.set(-step.x,-step.y,-step.z,-step.w)
      const axis = new Vector3(step.x,step.y,step.z), angle = 2*Math.atan2(axis.length(),step.w)
      // Nobody turns a joint faster than this. Anything quicker is a tracking error.
      this.velocity.lerp(axis.normalize().multiplyScalar(Math.min(15,angle/dt)),gain(1,dt))
      this.value.slerp(turn,gain(pace*(this.still+this.response*this.velocity.length()),dt)).normalize()
    }
    this.last.copy(turn)
    return this.value.clone()
  }
}

/** Steadies a whole body. Distance from the sensor is noisier than position in the picture. */
export class SteadyBody {
  private flat = Array.from({length:jointCount},()=>new Steady(1.2,4))
  private distance = Array.from({length:jointCount},()=>new Steady(.6,3))
  private recent = Array.from({length:jointCount},()=>[] as number[])
  private confidence?:number[]
  next({points,confidence}:Body,dt:number):Body {
    const ease = gain(1.5,dt)
    this.confidence = confidence.map((v,i)=>MathUtils.lerp(this.confidence?.[i]??v,v,ease))
    return {
      points:points.map((p,i)=>{
        // The middle of three readings drops a single bad depth sample.
        const recent = this.recent[i]
        if (dt>.5) recent.length = 0
        recent.push(p.z)
        if (recent.length>3) recent.shift()
        const z = [...recent].sort((a,b)=>a-b)[recent.length>>1]
        return this.flat[i].next(new Vector3(p.x,p.y,0),dt).add(this.distance[i].next(new Vector3(0,0,z),dt))
      }),
      confidence:this.confidence,
    }
  }
}

export function mirrorBody(body:Body):Body {
  // Landmarks alternate left and right after the nose, except the first six eye points.
  const twin = (i:number)=>i===0?0:i<=6?(i<=3?i+3:i-3):i%2?i+1:i-1
  return {
    points:body.points.map((_,i)=>{ const p=body.points[twin(i)].clone(); p.x*=-1; return p }),
    confidence:body.confidence.map((_,i)=>body.confidence[twin(i)]),
  }
}
export const mirrorRotation = (q:Quaternion)=>new Quaternion(q.x,-q.y,-q.z,q.w)
export function mirrorWeights(weights:Record<string,number>) {
  return Object.fromEntries(Object.entries(weights).map(([key,value])=>
    [key.replace(/Left|Right/,side=>side==='Left'?'Right':'Left'),value]))
}
