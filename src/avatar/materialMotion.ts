import {isRigid, layerAssignment, preset, type RigMaterial} from '../rigMaterials'
import {interpolate, type AvatarData, type Layer, type Values} from './keyforms'

const defaultHair=preset('hair')

function bounds(xy:Float32Array,axis:number) {
  let min=Infinity, max=-Infinity
  for(let j=axis;j<xy.length;j+=2) {
    min=Math.min(min,xy[j])
    max=Math.max(max,xy[j])
  }
  return {min,max,length:max-min}
}

// Most paint hangs from its upper edge. Wide tails join the torso on the
// edge nearest the character center and bend vertically instead.
function attachment(xy:Float32Array,material:RigMaterial,tailSide:number) {
  const side=material.kind==='tail'?tailSide:0
  const axis=side?1:2
  const {min,max,length}=bounds(xy,axis)
  const seam=side<0?max-length*material.pin:min+length*material.pin
  return {axis,sign:side||1,seam,length}
}

function area(xy:Float32Array,a:number,b:number,c:number) {
  return (xy[b]-xy[a])*(xy[c+1]-xy[a+1])-(xy[c]-xy[a])*(xy[b+1]-xy[a+1])
}

// A sparse artist-supplied mesh can fold across the pinned seam. Preserve
// winding relative to this frame's primary pose, including on mirrored art.
function limitBend(indices:number[],rest:Float32Array,sample:Float32Array) {
  for(let pass=0;pass<8;pass++) {
    let folded=false
    for(let j=0;j<indices.length;j+=3) {
      const a=1+2*indices[j],b=1+2*indices[j+1],c=1+2*indices[j+2]
      const before=area(rest,a,b,c)
      if(before && area(sample,a,b,c)/before<.05) {
        folded=true
        break
      }
    }
    if(!folded)return
    const scale=pass===7?0:.5
    for(let j=1;j<sample.length;j++)sample[j]=rest[j]+scale*(sample[j]-rest[j])
  }
}

/** Each piece owns its response, even if two layers share a physics3 output.
 * The source keyforms, manual sliders and other layers stay unchanged. */
export class LayerMotion {
  private profile?:RigMaterial
  private last?:number
  private driver=0
  private follower=0
  private velocity=0
  private slope=0
  private rest?:Float32Array
  // Pose before secondary movement, including authored trims and motion
  // inherited from the parent. Reused by the 2D outline contact pass.
  primary?:Float32Array
  private constrained?:Float32Array
  private tailSide?:number
  private readonly center:number
  private readonly base:RigMaterial
  private readonly channels:{id:string;mean:number;value:number;trim:number}[]

  constructor(private readonly layer:Layer,data:AvatarData,outputs?:ReadonlySet<string>) {
    this.center=data.pivot[0]
    // An earring's ear axis is the moving parent. Only its own pendulum
    // should respond to pin, damping or a rigid material override.
    const ornament=data.generation?.roles[layer.id]==='ornament'
    this.channels=layer.bindings.filter(b=>outputs?.has(b.id) && !(ornament && /^ParamEar/.test(b.id)))
      .map(({id})=>({id,mean:0,value:0,trim:0}))
    const kind=this.channels.length?layerAssignment(layer,data.generation?.roles[layer.id]).profile?.kind:undefined
    this.base=kind && !isRigid(kind)?preset(kind):defaultHair
  }

  update(material:RigMaterial|undefined,seconds:number|undefined,primary:Values,pose:Values) {
    if(!material || seconds===undefined) {
      const active=!!this.profile
      this.profile=undefined
      this.last=undefined
      this.slope=0
      return active
    }
    const changed=this.profile!==material
    const elapsed=seconds-(this.last??seconds)
    const reset=this.last===undefined || elapsed<0 || elapsed>1 || this.profile?.kind!==material.kind
    this.profile=material
    this.last=seconds
    const {kind,stiffness,damping,motion,pin}=material
    const fixed=!motion || pin===1 || isRigid(kind)
    if(this.channels.length) {
      // The artist's pendulum already drives these axes. Scale the dynamic
      // signal around the manual trim and damp only its fast component.
      // At preset values the authored curve has exactly its original timing.
      const base=this.base
      const gain=fixed?0:motion/base.motion*(1+(base.stiffness-stiffness))
      const smooth=1-Math.exp(-elapsed*9)
      let dirty=changed
      for(const channel of this.channels) {
        const trim=primary[channel.id]
        const delta=pose[channel.id]-trim
        channel.mean=reset?delta:channel.mean+(delta-channel.mean)*smooth
        const value=gain===1 && damping===base.damping?pose[channel.id]:
          trim+gain*(delta+(channel.mean-delta)*(damping-base.damping))
        if(channel.value!==value || channel.trim!==trim)dirty=true
        channel.value=value
        channel.trim=trim
      }
      return dirty
    }

    // For an unbound piece, follow the attachment with a damped spring.
    // A held turn settles. A seek or a new performance starts at equilibrium.
    const head=(primary.ParamAngleX??0)/30, torso=(primary.ParamBodyAngleX??0)/10
    const body=kind==='fabric' || kind==='silk' || kind==='leather' || kind==='tail'
      || (kind==='jewelry' && !this.layer.roll)
    const tilt=body?(primary.ParamBodyAngleZ??0)/10:(primary.ParamAngleZ??0)/30
    const target=(body ? .85*torso+.15*head : head)+.4*tilt
    if(reset || fixed) {
      this.follower=target
      this.velocity=0
    } else if(elapsed>0) {
      const frequency=7+24*stiffness
      const drag=2*frequency*(.16+.84*damping)
      const steps=Math.max(1,Math.ceil(elapsed*120-1e-9)), dt=elapsed/steps
      for(let i=1;i<=steps;i++) {
        const driver=this.driver+(target-this.driver)*i/steps
        this.velocity+=((driver-this.follower)*frequency**2-drag*this.velocity)*dt
        this.follower+=this.velocity*dt
      }
      // Stop dirtying stationary meshes after the spring settles.
      if(Math.abs(this.follower-target)<1e-7 && Math.abs(this.velocity)<1e-6) {
        this.follower=target
        this.velocity=0
      }
    }
    this.driver=target
    const previous=this.slope
    const bend=(this.follower-target)*.29+tilt*.12
    this.slope=fixed?0:motion*(1-.65*stiffness)*Math.max(-.24,Math.min(.24,bend))
    return changed || this.slope!==previous
  }

  sample(forms:Float32Array,sample:Float32Array,pose:Values) {
    const layer=this.layer
    const material=this.profile
    this.primary=undefined
    if(!material || !this.channels.length) {
      interpolate(layer.bindings,pose,forms,sample)
      // Choose the attachment once from the neutral drawing. A turn that
      // crosses the center line must never swap the base and tip.
      if(this.tailSide===undefined) {
        const x=bounds(sample,1),y=bounds(sample,2)
        this.tailSide=x.length>y.length?Math.sign((x.min+x.max)/2-this.center)||1:0
      }
      if(material && this.slope) {
        const rest=this.rest??=new Float32Array(sample.length)
        rest.set(sample)
        this.primary=rest
        const {axis,sign,seam}=attachment(rest,material,this.tailSide)
        const cross=3-axis
        for(let j=0;j<sample.length-1;j+=2)sample[j+cross]+=this.slope*Math.max(0,sign*(rest[j+axis]-seam))
        limitBend(layer.indices,rest,sample)
      }
      return
    }
    const local:Values={}
    for(const {id} of layer.bindings)local[id]=pose[id]
    for(const {id,value} of this.channels)local[id]=value
    interpolate(layer.bindings,local,forms,sample)
    if(this.channels.every(c=>c.value===c.trim))return
    // Pin to the moving primary pose so a turn carries the attachment.
    // A short transition below the pinned seam avoids a hard crease.
    const rest=this.rest??=new Float32Array(sample.length)
    for(const {id,trim} of this.channels)local[id]=trim
    interpolate(layer.bindings,local,forms,rest)
    this.primary=rest
    if(!material.pin)return
    const {axis,sign,seam,length}=attachment(rest,material,this.tailSide??0)
    if(!length)return
    for(let j=1;j<rest.length;j+=2) {
      const free=Math.max(0,Math.min(1,sign*(rest[j-1+axis]-seam)/(.1*length)))
      sample[j]=rest[j]+free*(sample[j]-rest[j])
      sample[j+1]=rest[j+1]+free*(sample[j+1]-rest[j+1])
    }
    limitBend(layer.indices,rest,sample)
  }

  // Keep the unconstrained sample for the next solve. A layer may need
  // to release when its neighbor moves even if its own pose did not.
  constrain(sample:Float32Array,fraction:number,hold=0) {
    const rest=this.primary!
    const out=this.constrained??=new Float32Array(sample.length)
    out[0]=sample[0]
    for(let i=1;i<sample.length;i+=2) {
      const dx=sample[i]-rest[i],dy=sample[i+1]-rest[i+1]
      const k=hold?1-hold/Math.max(hold,Math.sqrt(dx*dx+dy*dy)):fraction
      out[i]=rest[i]+k*dx
      out[i+1]=rest[i+1]+k*dy
    }
    limitBend(this.layer.indices,rest,out)
    return out
  }
}
