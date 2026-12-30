import {Vector3,type KeyframeTrack,type Mesh} from 'three'

// A long recording can have thousands of frames but only a few dozen facial
// controls. For vertices attached to one parent, skinning is linear in the
// shape offsets. Fit the offsets once per channel, then expand only the
// selected helper bones at the original sample times.
export class ShapeMotion {
  readonly deltas=new Map<number,Float32Array>()
  private readonly channels:{index:number;start:number;range:number}[]=[]
  private weights:Float32Array
  private readonly width:number
  private readonly direction=new Vector3()

  constructor(private mesh:Mesh,source:KeyframeTrack,authored:number,frames:number,allocate:(bytes:number)=>void){
    const {geometry}=mesh
    const shapes=geometry.morphAttributes.position
    const base=geometry.attributes.position
    const {values}=source
    const stride=mesh.morphTargetInfluences!.length
    if(source.getValueSize()!==stride)throw Error('Expression animation does not match the number of shapes.')
    // Exclude unchanged controls. Keep nonzero first-frame shapes in the base
    // mesh and represent the difference from that pose, including reopening
    // an eye if the recording starts in the middle of a blink.
    for(let k=0;k<authored;k++){
      if(!shapes?.[k])continue
      const start=values[k]
      let range=0
      for(let j=k+stride;j<values.length;j+=stride)range=Math.max(range,Math.abs(values[j]-start))
      if(!Number.isFinite(range))throw Error('Invalid expression weights. Check the animation before baking.')
      if(range)this.channels.push({index:k,start,range})
    }
    this.width=this.channels.length
    allocate(4*frames*this.width)
    this.weights=new Float32Array(frames*this.width)
    const original=new Vector3(),v=this.direction
    for(const [j,{index,range}] of this.channels.entries()){
      const shape=shapes![index]
      for(let i=0;i<shape.count;i++){
        v.fromBufferAttribute(shape,i)
        if(!geometry.morphTargetsRelative)v.sub(original.fromBufferAttribute(base,i))
        if(v.lengthSq()===0)continue
        if(!Number.isFinite(v.lengthSq()))throw Error('Invalid expression positions. Check the mesh before baking.')
        let offsets=this.deltas.get(i)
        if(!offsets){
          allocate(12*this.width)
          this.deltas.set(i,offsets=new Float32Array(3*this.width))
        }
        v.multiplyScalar(range).toArray(offsets,3*j)
      }
    }
  }

  capture(frame:number){
    const values=this.mesh.morphTargetInfluences!
    for(let j=0;j<this.width;j++){
      const {index,start,range}=this.channels[j]
      this.weights[frame*this.width+j]=(Math.fround(values[index])-start)/range
    }
  }

  add(offset:Vector3,delta:Float32Array,frame:number){
    for(let j=0;j<this.width;j++){
      const w=this.weights[frame*this.width+j]
      if(w)offset.addScaledVector(this.direction.fromArray(delta,j*3),w)
    }
    return offset
  }

  expand(delta:Float32Array,path:Float32Array){
    const v=new Vector3()
    for(let k=0;k<path.length;k+=3){
      this.add(v.fromArray(path,k),delta,k/3).toArray(path,k)
    }
  }

  dispose(allocate:(bytes:number)=>void){
    allocate(-this.weights.byteLength-12*this.width*this.deltas.size)
    this.weights=new Float32Array()
    this.deltas.clear()
  }
}
