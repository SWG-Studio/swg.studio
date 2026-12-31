import {useEffect,useRef,useState} from 'react'
import * as T from 'three/webgpu'
import {form,chunk,ints} from './swg'
import {snapshot} from './sceneExport'
import {planets,type Triple} from './sceneProject'

export type LiveProp={id:number,asset:string,position:Triple,q:[number,number,number,number]}
type Grant={host:string,engine:'core3'|'source'|'bevy',planet:string,write:boolean,agents:boolean,expires:number,auditing:boolean}
type Result={revision:string,objects?:LiveProp[],templates?:string[],count?:number}
type Request={id:number,accept:(result:Result)=>void,reject:(error:Error)=>void,timer:number}
export const engines={core3:'Core3',source:'SWG Source',bevy:'Bevy'}
export function liveSnapshot(rows:LiveProp[]){
  if(!Array.isArray(rows)||rows.length>500)throw Error('Invalid live layer.')
  const doc=snapshot(form('WSNP',form('0001',form('NODS'),chunk('OTNL',ints(0)))))
  for(const {id,asset,position,q} of rows){
    if(!Number.isInteger(id)||id<1||id>=2147483647||typeof asset!=='string'||asset.length>200||
      !/^object\/(?:[a-z0-9_-]+\/)+shared_[a-z0-9_-]+\.iff$/.test(asset)||
      !Array.isArray(position)||position.length!==3||!position.every(n=>Number.isFinite(n)&&Math.abs(n)<=8192)||
      !Array.isArray(q)||q.length!==4||!q.every(Number.isFinite)||Math.abs(Math.hypot(...q)-1)>.001)
      throw Error('Invalid live object.')
    doc.add(asset,new T.Quaternion(q[1],-q[2],-q[3],q[0]),new T.Vector3(...position),id)
  }
  return doc.finish()
}

export function useWorldServer(){
  const [grant,setGrant]=useState<Grant>(),[code,setCode]=useState(''),[error,fail]=useState('')
  const [connecting,setConnecting]=useState(false)
  const socket=useRef<WebSocket|null>(null),request=useRef<Request|null>(null)
  const seq=useRef(0)
  function disconnect(message=''){
    const ws=socket.current
    socket.current=null;ws?.close()
    const pending=request.current
    request.current=null
    if(pending){
      clearTimeout(pending.timer)
      pending.reject(Error('Session ended during a request. Reload to check the current server revision.'))
    }
    setGrant(undefined);setCode('');setConnecting(false);fail(message)
  }
  useEffect(()=>()=>disconnect(),[])
  function connect(){
    if(socket.current)throw Error('A session is already open.')
    const url=new URL('/live/world',location.href)
    url.protocol=location.protocol==='https:'?'wss:':'ws:'
    const ws=socket.current=new WebSocket(url)
    fail('');setConnecting(true)
    ws.onclose=()=>{if(socket.current===ws)disconnect('Session closed or expired. Pair again to reconnect.')}
    ws.onmessage=event=>{
      if(socket.current!==ws)return
      try{
        const msg=JSON.parse(event.data)
        if(msg.type==='error')return disconnect(msg.message)
        if(msg.type==='pair')return setCode(msg.code)
        if(msg.type==='verified'){
          const {host,engine,planet,write,agents,expires}=msg
          if(!Object.hasOwn(engines,engine)||!planets.some(p=>p.toLowerCase()===planet))throw Error()
          setGrant({host,engine,planet,write,agents,expires,auditing:msg.auditing===true});setCode('');setConnecting(false)
          return
        }
        const pending=request.current
        if(!pending||msg.type!=='result'||msg.id!==pending.id)throw Error()
        request.current=null;clearTimeout(pending.timer)
        if(msg.error)pending.reject(Error(msg.error))
        else if(!/^[a-f0-9]{32}$/.test(msg.revision))pending.reject(Error('Invalid revision.'))
        else pending.accept(msg)
      }catch{disconnect('Invalid response from private server.')}
    }
    return {pending:true,instructions:'The operator must approve the code displayed in World Builder.'}
  }
  function call(type:'load'|'save',agent:boolean,payload?:{objects:LiveProp[],revision:string}){
    const ws=socket.current
    if(!grant||!ws||ws.readyState!==1||grant.expires<=Date.now())throw Error('Pair a private server first.')
    if(agent&&!grant.agents)throw Error('The operator did not grant agent access.')
    if(type==='save'&&!grant.write)throw Error('This server session is read-only.')
    if(request.current)throw Error('A server operation is already in progress.')
    const id=++seq.current
    return new Promise<Result>((accept,reject)=>{
      const timer=window.setTimeout(()=>disconnect('Server request timed out.'),35000)
      request.current={id,accept,reject,timer}
      ws.send(JSON.stringify({type,id,agent,...payload}))
    })
  }
  function draft(action:string,agent:boolean,bytes:Uint8Array){
    const ws=socket.current
    if(!grant?.auditing||!ws||ws.readyState!==1)return
    const {roots}=snapshot(bytes)
    if(roots.size>500)return
    const objects:LiveProp[]=Array.from(roots,([id,{asset,position,q}])=>({
      id,asset,position:position.toArray(),q:[q.w,q.x,-q.y,-q.z]
    }))
    ws.send(JSON.stringify({type:'edit',agent,action,objects}))
  }
  return {grant,code,error,connecting,connect,disconnect,call,draft}
}
