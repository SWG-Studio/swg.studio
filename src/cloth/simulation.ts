import { Vector3 } from 'three'
import type {Plan, Profiles} from '../illustrated/materialMotion'
import {bindings, type Binding} from './bindings'
import {distance, topology} from './topology'
import {BodyContacts} from './body'
import {ClothContacts} from './contacts'

type Net=ReturnType<typeof topology>
function relax(x:Float32Array,goal:Float32Array,{links,mass}:Net,reverse:boolean){
  for(let k=reverse?links.length-4:0;k>=0 && k<links.length;k+=reverse?-4:4){
    const a=links[k], b=links[k+1], length=distance(a,b,x)
    if(length<1e-10)continue
    const rest=links[k+2]<0?distance(a,b,goal):links[k+2]
    const strain=(1-rest/length)*links[k+3]
    const wa=mass[a/3]*strain,wb=mass[b/3]*strain
    for(let j=0;j<3;j++){
      const d=x[b+j]-x[a+j]
      x[a+j]+=wa*d
      x[b+j]-=wb*d
    }
  }
}

function visible(piece:Binding){
  for(let obj:import('three').Object3D|null=piece.mesh;obj;obj=obj.parent)if(!obj.visible)return false
  return true
}

// Shared contact pass for preview, timeline, live capture and body replay.
// Simulate in world space after skinning. Geometry edits last one draw only.
export class ClothSimulation {
  static create(plan:Plan,profiles:Profiles){
    if(!plan.parts.size && !plan.fringe)return
    plan.root.updateWorldMatrix(true,true)
    const input=bindings(plan,profiles)
    if(!input.bindings.length)return
    return new ClothSimulation(plan,input)
  }
  private readonly net
  private readonly body
  private readonly contacts
  private readonly pieces
  private readonly scale
  private readonly positions
  private readonly previous
  private readonly x
  private readonly from
  private readonly velocity
  private readonly goal
  private readonly lastGoal
  private readonly inverseMass
  private readonly radii
  private readonly correction
  private readonly contactCount
  private readonly probeStart
  private readonly v=new Vector3()
  private readonly active:boolean[]=[]
  private paused=false

  private constructor(plan:Plan,input:ReturnType<typeof bindings>){
    this.pieces=input.bindings
    this.scale=input.scale
    const net=this.net=topology(this.pieces,this.scale)
    this.body=new BodyContacts(plan.root,input.dynamic)
    this.contacts=new ClothContacts(net.faces,net.groups,net.rest)
    const count=net.n+net.probes.length/3
    this.positions=new Float32Array(3*count)
    this.previous=new Float32Array(3*count)
    this.x=this.positions.subarray(0,3*net.n)
    this.from=this.previous.subarray(0,3*net.n)
    this.velocity=new Float32Array(3*net.n)
    this.goal=net.rest.slice()
    this.lastGoal=net.rest.slice()
    this.inverseMass=new Float32Array(count)
    this.radii=new Float32Array(count)
    this.correction=new Float32Array(net.rest.length)
    this.contactCount=new Uint32Array(net.n)
    this.probeStart=new Float32Array(net.probes.length)
  }

  update(elapsed:number,reset:boolean){
    const {pieces,x,from,net,goal,lastGoal,velocity}=this
    let moving=false
    for(const [i,piece] of pieces.entries()){
      const enabled=visible(piece)
      if(this.active[i]!==enabled)reset=true
      this.active[i]=enabled
      if(!enabled)continue
      moving=true
      for(const index of piece.samples)piece.sample(index,this.v).toArray(goal,3*piece.ids[index])
    }
    if(!moving){this.paused=true;return}
    if(this.paused){this.paused=false;reset=true}
    if(!reset && !elapsed && goal.some((v,i)=>v!==lastGoal[i]))reset=true
    if(reset){
      velocity.fill(0)
      x.set(goal)
      lastGoal.set(goal)
    }
    for(let i=0;i<net.n;i++){
      const active=this.active[net.groups[i]]
      this.inverseMass[i]=active?net.mass[i]:0
      this.radii[i]=active?net.radii[i]:0
    }
    if(reset || elapsed>0){
      this.body.update(reset)
      const steps=reset?1:Math.min(8,Math.max(1,Math.ceil(elapsed*75-1e-6)))
      const dt=reset?0:elapsed/steps
      for(let s=0;s<steps;s++){
        from.set(x)
        if(dt)this.integrate(dt,s,steps)
        // Alternate stretch/bend and collision projections. End on body
        // clearance so a fold cannot force a garment through the wearer.
        for(let pass=0;pass<2;pass++){
          relax(x,goal,net,false)
          relax(x,goal,net,true)
          this.contacts.project(from,x,this.inverseMass.subarray(0,net.n),this.radii.subarray(0,net.n),true)
          this.hitBody(s/steps,(s+1)/steps)
        }
        if(dt)for(let i=0;i<net.n;i++){
          const j=3*i
          const k=Math.min(1/dt,2*this.scale/Math.max(1e-10,distanceBetweenSteps(x,from,j)))
          for(let a=j;a<j+3;a++)velocity[a]=(x[a]-from[a])*k
        }
      }
      lastGoal.set(goal)
    }
    for(const [i,p] of pieces.entries())if(this.active[i])p.write(x,goal)
  }

  private integrate(dt:number,step:number,steps:number){
    const {x,lastGoal,goal,net,velocity,scale}=this
    const fraction=(step+1)/steps
    for(let i=0;i<net.n;i++){
      const j=3*i
      const amount=net.inertia[i]
      const spring=1-Math.exp(-dt*(7+26*net.stiffness[i]))
      const damping=Math.exp(-dt*(3+16*net.damping[i]))
      for(let k=j;k<j+3;k++){
        const change=goal[k]-lastGoal[k]
        const anchor=lastGoal[k]+change*fraction
        if(!this.inverseMass[i]){x[k]=anchor;continue}
        if(!amount){
          // Joint-driven geometry already has inertia from its spring bones.
          // Follow that pose, relaxing only last frame's contact correction.
          x[k]=anchor+(x[k]+change/steps-anchor)*(1-spring)
          continue
        }
        const free=x[k]+velocity[k]*dt*damping+(1-damping)*(1-amount)*change/steps
          -(k===j+1?net.gravity[i]*dt*dt:0)
        const limit=scale*(.012+.17*amount)
        x[k]=anchor+Math.max(-limit,Math.min(limit,(free-anchor)*(1-spring)))
      }
    }
  }

  private hitBody(start:number,end:number){
    const {n,probes}=this.net
    const {positions:x,previous:from,inverseMass:w,radii,contactCount,correction,probeStart}=this
    for(let j=0;j<probes.length;j+=3){
      const a=probes[j],b=probes[j+1],c=probes[j+2]
      const id=n+j/3, count=c<0?2:3
      w[id]=(w[a]+w[b]+(c<0?0:w[c]))/count
      radii[id]=(radii[a]+radii[b]+(c<0?0:radii[c]))/count
      for(let k=0;k<3;k++){
        const o=id*3+k
        probeStart[j+k]=x[o]=(x[3*a+k]+x[3*b+k]+(c<0?0:x[3*c+k]))/count
        from[o]=(from[3*a+k]+from[3*b+k]+(c<0?0:from[3*c+k]))/count
      }
    }
    this.body.project(from,x,w,radii,start,end)
    if(!probes.length)return
    contactCount.fill(0)
    correction.fill(0)
    for(let j=0;j<probes.length;j+=3){
      const o=n*3+j
      if(!w[n+j/3] || (x[o]===probeStart[j] && x[o+1]===probeStart[j+1] && x[o+2]===probeStart[j+2]))continue
      // Corner particles may already have received the same push. Only
      // distribute the residual correction along the contact normal.
      const a=probes[j]*3,b=probes[j+1]*3,c=probes[j+2]*3
      let dot=0,length=0
      for(let k=0;k<3;k++){
        const d=x[o+k]-probeStart[j+k]
        const current=(x[a+k]+x[b+k]+(c<0?0:x[c+k]))/(c<0?2:3)
        dot+=d*(x[o+k]-current)
        length+=d*d
      }
      if(dot<=0 || !length)continue
      const amount=Math.min(1,dot/length)
      for(let t=j;t<j+3;t++){
        const i=probes[t]
        if(i<0 || !w[i])continue
        const influence=amount*w[i]/w[n+j/3]
        contactCount[i]++
        for(let k=0;k<3;k++)correction[i*3+k]+=influence*(x[o+k]-probeStart[j+k])
      }
    }
    for(let i=0;i<n;i++)if(contactCount[i])
      for(let k=i*3;k<i*3+3;k++)x[k]+=correction[k]/contactCount[i]
  }

  restore(){for(const part of this.pieces)part.restore()}
}

function distanceBetweenSteps(x:Float32Array,from:Float32Array,j:number){
  const dx=x[j]-from[j],dy=x[j+1]-from[j+1],dz=x[j+2]-from[j+2]
  return Math.sqrt(dx*dx+dy*dy+dz*dz)
}
