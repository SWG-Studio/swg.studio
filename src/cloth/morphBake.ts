import {Box3,BufferAttribute,NumberKeyframeTrack,Vector3,type BufferGeometry,type Mesh,type KeyframeTrack} from 'three'

type Key={
  time:number
  position?:Float32Array
  normal?:Float32Array
  target?:number
  // Bound the accumulated error for the segment ending at this sample.
  error:number
  cost?:number
}

function delta(current:BufferGeometry,rest:BufferGeometry,name:'position'|'normal'){
  const a=current.attributes[name],b=rest.attributes[name]
  if(!a || !b)return
  let values:Float32Array|undefined
  for(let i=0;i<a.count;i++){
    const x=a.getX(i)-b.getX(i),y=a.getY(i)-b.getY(i),z=a.getZ(i)-b.getZ(i)
    if(x===0 && y===0 && z===0)continue
    if(!Number.isFinite(x+y+z))throw Error('Invalid simulated geometry. Check the rig and its scale before baking.')
    values??=new Float32Array(3*a.count)
    values[3*i]=x
    values[3*i+1]=y
    values[3*i+2]=z
  }
  return values
}

function deviation(a:Float32Array|undefined,b:Float32Array|undefined,c:Float32Array|undefined,t:number){
  const n=(a??b??c)?.length??0
  let max=0
  for(let i=0;i<n;i++){
    const start=a?.[i]??0
    max=Math.max(max,Math.abs((b?.[i]??0)-start-t*((c?.[i]??0)-start)))
  }
  return max
}

// The exporter receives relative mesh-space offsets, before skinning. The
// same vertex can already have face shapes and can follow several joints.
// A pair of adjacent targets blends linearly, including in ordinary players.
export class MorphBake {
  private readonly keys:Key[]=[]
  private readonly scale
  private readonly limit
  constructor(private readonly mesh:Mesh,private readonly rest:BufferGeometry,private readonly allocate:(bytes:number)=>void){
    const box=new Box3(),point=new Vector3(),a=rest.attributes.position
    for(let i=0;i<a.count;i++)box.expandByPoint(point.fromBufferAttribute(a,i))
    this.scale=Math.max(box.getSize(new Vector3()).length(),1e-6)
    // Keep the complete set within a 256-layer morph texture. Existing
    // expressions always keep their original slots.
    this.limit=256-(mesh.morphTargetInfluences?.length??0)
  }

  zero(time:number){this.keys.push({time,error:0})}

  capture(time:number){
    const {keys,mesh,rest}=this
    const position=delta(mesh.geometry,rest,'position')
    const normal=delta(mesh.geometry,rest,'normal')
    this.allocate((position?.byteLength??0)+(normal?.byteLength??0))
    keys.push({time,position,normal,error:0})
    // Drop essentially linear samples. For long animations, retain the
    // frames that best describe turns and contacts. Never silently truncate.
    if(keys.length<3)return
    const last=keys.length-2
    if(this.cost(last)<1e-5)this.remove(last)
    if(keys.length>Math.max(2,this.limit)){
      let best=1
      for(let i=2;i<keys.length-1;i++)if(this.cost(i)<this.cost(best))best=i
      if(this.cost(best)>.002)this.tooComplex()
      this.remove(best)
    }
  }

  private tooComplex():never{
    throw Error('Too many distinct shapes to bake '+(this.mesh.name||'this mesh')+' accurately. Use a shorter animation or turn off baking.')
  }
  private cost(i:number){
    const a=this.keys[i-1],b=this.keys[i],c=this.keys[i+1]
    if(b.cost!==undefined)return b.cost
    const t=(b.time-a.time)/(c.time-a.time)
    const movement=deviation(a.position,b.position,c.position,t)/this.scale
    const lighting=deviation(a.normal,b.normal,c.normal,t)/25
    return b.cost=Math.max(movement,lighting)+Math.max(b.error,c.error)
  }
  private remove(i:number){
    const {keys}=this
    keys[i+1].error=this.cost(i)
    keys[i+1].cost=keys[i-1].cost=undefined
    const [key]=keys.splice(i,1)
    this.allocate(-(key.position?.byteLength??0)-(key.normal?.byteLength??0))
  }

  finish(source?:KeyframeTrack){
    const {mesh,keys}=this
    const targets=keys.filter(key=>key.position||key.normal)
    if(!targets.length)return
    if(targets.length>this.limit)this.tooComplex()
    const geometry=mesh.geometry
    const original=mesh.morphTargetInfluences??[]
    const width=original.length+targets.length
    const dictionary=mesh.morphTargetDictionary??{}
    const attrs=geometry.morphAttributes
    const size=geometry.attributes.position.count*3
    const normals=!!attrs.normal?.length||targets.some(k=>k.normal)
    const empty=()=>{
      this.allocate(size*4)
      return new BufferAttribute(new Float32Array(size),3)
    }
    // The only solver inputs with existing shapes use relative attributes.
    if(original.length&&!geometry.morphTargetsRelative)throw Error('Convert absolute shape keys to relative targets before baking.')
    geometry.morphTargetsRelative=true
    attrs.position??=Array.from({length:original.length},empty)
    if(normals)attrs.normal??=Array.from({length:original.length},empty)
    for(const [i,key] of targets.entries()){
      key.target=original.length+i
      let label='Studio_Physics_'+String(i+1).padStart(3,'0')
      while(Object.hasOwn(dictionary,label))label+='_'
      dictionary[label]=key.target
      attrs.position.push(key.position?new BufferAttribute(key.position,3):empty())
      if(normals)attrs.normal!.push(key.normal?new BufferAttribute(key.normal,3):empty())
    }
    mesh.morphTargetDictionary=dictionary
    mesh.userData.swgstudioPhysicsBaked=true
    mesh.userData.swgstudioPhysicsTargets=targets.length

    // glTF has only one weights channel per node. Merge the two time grids
    // instead of discarding expression keys between physics samples.
    const grid=new Set(keys.map(k=>k.time))
    if(source)for(const time of source.times)grid.add(time)
    const times=Float32Array.from(grid).sort()
    this.allocate(times.length*width*4)
    const values=new Float32Array(times.length*width)
    let shape=0,frame=0
    for(let i=0;i<times.length;i++){
      const t=times[i],offset=i*width
      if(source){
        const {times:knots,values:weights}=source
        while(frame+1<knots.length && knots[frame+1]<=t)frame++
        const to=Math.min(frame+1,knots.length-1)
        const mix=to===frame?0:Math.max(0,(t-knots[frame])/(knots[to]-knots[frame]))
        for(let k=0;k<original.length;k++){
          const a=weights[frame*original.length+k],b=weights[to*original.length+k]
          values[offset+k]=a+mix*(b-a)
        }
      }else values.set(original,offset)
      while(shape+1<keys.length && keys[shape+1].time<=t)shape++
      const a=keys[shape],b=keys[shape+1]
      const mix=b?Math.max(0,(t-a.time)/(b.time-a.time)):0
      if(a.target!==undefined)values[offset+a.target]=1-mix
      if(b?.target!==undefined)values[offset+b.target]=mix
    }
    mesh.morphTargetInfluences=Array.from(values.subarray(0,width))
    return new NumberKeyframeTrack(mesh.uuid+'.morphTargetInfluences',times,values)
  }
}
