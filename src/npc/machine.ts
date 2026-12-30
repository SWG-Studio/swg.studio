import {Cursor, info, one, parseIff, requireData, type IffNode} from './iff'
import type {TreLibrary} from './treLibrary'

const lower=(s:string)=>s.replaceAll('\\','/').toLowerCase()
export type Action={name:string,logical:string,hide:boolean,add:boolean}
export type State={
  path:string,loop:string,parent?:State,links:Map<string,string>,actions:Map<string,Action[]>
}
export type Table={path:string,hierarchy:string,animations:Map<string,IffNode>,variables:Map<string,Set<string>>}
export type Machine=Table & {states:Map<string,State>,skeleton:string}
export type Inputs={speed:number,direction:number,turn:number,variables:Record<string,string>}
export const directions=new Map([[4,'Forward'],[5,'Forward right'],[1,'Right'],[9,'Back right'],[8,'Back'],[10,'Back left'],[2,'Left'],[6,'Forward left']])

export function controllers(data:Uint8Array) {
  const sat=one(parseIff(data),'0003')
  const result:{skeleton:string,path:string}[]=[]
  for (const entry of sat.children.filter(n=>n.tag==='LATX')){
    const c=new Cursor(entry.bytes)
    for(let n=c.u16();n>0;n--){
      const skeleton=lower(c.string()), path=lower(c.string())
      requireData(result.length<16 && path.endsWith('.lat'),'Invalid SAT animation table.')
      result.push({skeleton,path})
    }
    c.done()
  }
  return result
}

export function readHierarchy(bytes:Uint8Array) {
  const root=parseIff(bytes), states=new Map<string,State>()
  requireData(root.tag==='ASHT')
  function visit(node:IffNode,parent?:State) {
    const c=info(node)
    const path=(parent?parent.path+'/':'')+lower(c.string())
    const state:State={path,loop:lower(c.string()),links:new Map(),actions:new Map(),parent}
    c.done()
    requireData(!states.has(path) && states.size<4096,'Duplicate or excessive animation states.')
    states.set(path,state)
    function basic(n:IffNode):Action {
      const v=new Cursor(n.bytes)
      const a={name:lower(v.string()),logical:lower(v.string()),hide:!!v.u8(),add:!!v.u8()}
      v.done()
      return a
    }
    for (const group of node.children) {
      if (!['ACTS','LNKS','CHLD'].includes(group.tag))continue
      const items=group.children.filter(n=>n.tag!=='INFO')
      requireData(items.length===info(group).u16(),'Invalid '+group.tag+' count.')
      for (const item of items) {
        if (item.tag==='STAT') visit(item,state)
        else if (item.tag==='LINK') {
          const v=new Cursor(item.bytes)
          const parts:string[]=[]
          for(let i=v.u16();i>0;i--)parts.push(lower(v.string()))
          const play=v.u8(), animation=lower(v.string())
          v.done()
          state.links.set(parts.join('/'),play?animation:'')
        } else {
          const actions=item.tag==='MVAC'?item.children.filter(n=>n.tag==='ACTN').map(basic):[basic(item)]
          requireData(actions.length===(item.tag==='MVAC'?2:1))
          state.actions.set(actions[0].name,actions)
        }
      }
    }
  }
  visit(one(one(root,'0002'),'STAT'))
  return states
}

function selector(node:IffNode) {
  const variable=lower(info(node).string()), values=new Map<string,number>()
  const val=node.children.find(n=>n.tag==='VAL '), def=node.children.find(n=>n.tag==='DFLT')
  if (val) {
    const c=new Cursor(val.bytes)
    for(let i=c.u16();i>0;i--)values.set(lower(c.string()),c.u16())
    c.done()
  }
  return {variable,values,fallback:def?new Cursor(def.bytes).u16():values.get('default')??0}
}

export function readTable(path:string,bytes:Uint8Array):Table {
  const root=parseIff(bytes)
  requireData(root.tag==='LATT')
  const table=one(root,'0000'), head=info(table), hierarchy=lower(head.string())
  const animations=new Map<string,IffNode>(),variables=new Map<string,Set<string>>()
  function visit(n:IffNode) {
    if(n.tag==='SSAT'){
      const sel=selector(one(n,'0000'))
      const choices=variables.get(sel.variable)??new Set<string>()
      sel.values.forEach((_,v)=>choices.add(v))
      variables.set(sel.variable,choices)
    }
    n.children.forEach(visit)
  }
  const entries=table.children.filter(n=>n.tag==='ANIM')
  requireData(entries.length===head.u16(),'Invalid logical animation count.')
  for (const anim of entries) {
    const key=lower(info(anim).string())
    const node=anim.children.find(n=>n.tag!=='INFO')
    requireData(node,'No controller for '+key)
    animations.set(key,node)
    visit(node)
  }
  return {path,hierarchy,animations,variables}
}

export async function loadMachine(lib:TreLibrary,descriptor:{path:string,skeleton:string}):Promise<Machine> {
  const table=readTable(descriptor.path,await lib.read(descriptor.path))
  const states=readHierarchy(await lib.read(table.hierarchy))
  return {...table,states,skeleton:descriptor.skeleton}
}

// Leaf definitions override actions inherited from ancestors. MVAC's second
// record is the moving variant, even when its internal name differs.
export function actions(state:State,moving:boolean) {
  const result=new Map<string,Action>()
  for(let s:State|undefined=state;s;s=s.parent)
    for(const [name,pair] of s.actions)if(!result.has(name))result.set(name,pair[moving?1:0]??pair[0])
  return result
}

// Follow StateHierarchyAnimationController's longest destination shortcut,
// then ascend to the common parent and descend through explicit links.
export function traversal(from:State,to:State) {
  const chain=(s:State)=>{
    const nodes:State[]=[]
    for(let n:State|undefined=s;n;n=n.parent)nodes.unshift(n)
    return nodes
  }
  const src=chain(from),dest=chain(to), result:string[]=[]
  let common=0
  while(common<src.length && src[common]===dest[common])common++
  requireData(common>0,'States belong to different controllers.')
  let focus=from
  function jump(nodes:State[],first:number,last:number,step:number) {
    for(let i=first;i!==last;i+=step){
      const logical=focus.links.get(nodes[i].path)
      if(logical===undefined)continue
      if(logical)result.push(logical)
      focus=nodes[i]
      return i
    }
    return -1
  }
  let at=common-1
  for(let i=src.length-1;i>=common;){
    const target=jump(dest,dest.length-1,common-1,-1)
    if(target>=0){at=target;break}
    const parent=jump(src,common-1,i,1)
    if(parent>=0)i=parent
    else focus=src[--i]
  }
  while(at<dest.length-1){
    const target=jump(dest,dest.length-1,at,-1)
    if(target<0)focus=dest[++at]
    else at=target
  }
  return result
}

export type Generator={min:number,max:number,choices:{name:string,weight:number}[]}
export type Leaf={path:string,rate:number,priority:string[],generator?:Generator}
export type Plan=Leaf | {kind:'speed'|'priority'|'direction',children:Plan[],weight:number}
class EmptyChoice extends Error {}
export function resolve(machine:Table,logical:string,input:Inputs,fallback=false):Plan {
  const root=machine.animations.get(logical)??(fallback?machine.animations.get('default'):undefined)
  requireData(root,'No mapping for '+logical+' in '+machine.path)
  function follow(node:IffNode,rate:number,generator?:Generator):Plan {
    requireData(node,'No animation for this selector value.')
    const b=one(node,'0000')
    const visit=(child:IffNode)=>follow(child,rate,generator)
    const forms=b.children.filter(n=>n.children.length)
    switch(node.tag){
      case 'PXAT':{
        const path=lower(info(b).string())
        if(!path)throw new EmptyChoice('Empty proxy in '+logical)
        requireData(path.endsWith('.ans'),'Invalid ANS reference.')
        const priority:string[]=[]
        const p=b.children.find(n=>n.tag==='PUNF'||n.tag==='PPTR')
        if(p){
          const c=new Cursor(p.bytes)
          while(c.left())priority.push(lower(c.string()))
        }
        return {path,rate,priority,generator}
      }
      case 'TSCL':{
        const scale=info(b).float()
        requireData(scale>0 && scale<=100,'Unsupported time scale.')
        return follow(forms[0],rate*scale,generator)
      }
      case 'SSAT':{
        const {variable,values,fallback}=selector(b)
        const choices=one(b,'ANMS').children.filter(n=>n.tag!=='INFO')
        const index=values.get(input.variables[variable]??'')??fallback
        return visit(choices[index])
      }
      case 'YWAT':{
        const tag=input.turn<0?'YNEG':input.turn>0?'YPOS':'NONE'
        const choice=forms.find(n=>n.tag===tag)??forms.find(n=>n.tag==='NONE')
        requireData(choice,'No matching yaw animation.')
        return visit(choice.children[0])
      }
      case 'AGAT':{
        const c=info(b), gen:Generator={min:c.float(),max:c.float(),choices:[]}
        const actions=b.children.find(n=>n.tag==='ACTN')
        if(actions){
          const a=new Cursor(actions.bytes)
          for(let i=a.u16();i>0;i--)gen.choices.push({name:lower(a.string()),weight:a.float()})
          a.done()
        }
        const loop=forms.find(n=>n.tag==='LOOP')
        if(!loop)throw new EmptyChoice('This action generator has no base loop.')
        return follow(loop.children[0],rate,gen)
      }
      case 'SPAT':{
        requireData(forms.length===info(b).u8())
        // Some shipped speed tables have vacant choices. A missing
        // placeholder must not prevent playback of their valid siblings.
        const children:Plan[]=[]
        for(const child of forms){
          try{children.push(visit(child))}
          catch(e){if(!(e instanceof EmptyChoice))throw e}
        }
        if(!children.length)throw new EmptyChoice('No movement clips in '+logical)
        return {kind:'speed',children,weight:input.speed}
      }
      case 'PBAT':{
        const primary=info(b).u8()
        requireData(forms.length===2 && primary<=1)
        return {kind:'priority',children:[visit(forms[primary].children[0]),visit(forms[1-primary].children[0])],weight:1}
      }
      case 'DRAT':{
        const codes=[...directions.keys()]
        const aim=codes.indexOf(input.direction)
        const options=forms.map(d=>({angle:codes.indexOf(info(d).u8()),node:d.children.find(n=>n.tag!=='INFO')!}))
        requireData(options.length>0 && options.every(o=>o.angle>=0))
        const nearest=(sign:number)=>options.map(o=>({...o,delta:((o.angle-aim)*sign+8)%8})).sort((a,b)=>a.delta-b.delta)[0]
        const left=nearest(-1),right=nearest(1)
        if(!left.delta||left.node===right.node)return visit(left.node)
        return {kind:'direction',children:[visit(left.node),visit(right.node)],weight:left.delta/(left.delta+right.delta)}
      }
      default:throw Error('Unsupported controller '+node.tag)
    }
  }
  return follow(root,1)
}
