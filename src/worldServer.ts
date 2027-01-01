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
type Access=Pick<Grant,'host'|'engine'|'planet'|'write'|'agents'>&{serverId:string}
type User={id:string,username:string,expires:number,grants:Access[]}
type Credentials={username:string,password:string,code?:string}
class Expired extends Error {}

async function accountRequest(action:string,token?:string,credentials?:Credentials){
  const res=await fetch('/live/account',{
    method:'POST',credentials:'omit',cache:'no-store',mode:'same-origin',redirect:'error',
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
    body:JSON.stringify({action,...credentials}),signal:AbortSignal.timeout(20000),keepalive:action==='logout'
  })
  if(token&&(res.status===401||res.status===403))throw new Expired('Access expired or revoked. Sign in again.')
  const data=await res.json().catch(()=>null)
  if(!res.ok||!data)throw Error(data?.error||'Unable to reach the account service.')
  return data
}

// Session credentials stay outside editor state, agent status and project exports.
function useAccount(disconnect:()=>void){
  const [required,requireLogin]=useState<boolean>()
  const [user,setUser]=useState<User>()
  const [error,fail]=useState('')
  const [busy,setBusy]=useState(false)
  const token=useRef<string|undefined>(undefined)
  const version=useRef(0)
  function logout(reason=''){
    ++version.current
    const auth=token.current
    token.current=undefined
    setUser(undefined);fail(reason);setBusy(false);disconnect()
    if(auth)void accountRequest('logout',auth).catch(()=>{})
  }
  async function update(credentials?:Credentials){
    const pending=++version.current
    setBusy(true);fail('')
    const auth=token.current
    try{
      const action=credentials?(credentials.code?'activate':'login'):auth?'status':'config'
      const data=await accountRequest(action,auth,credentials)
      if(pending!==version.current){
        if(credentials&&data.token)void accountRequest('logout',data.token).catch(()=>{})
        return
      }
      if(action==='config'){
        if(typeof data.required!=='boolean')throw Error('Unable to check account requirements.')
        requireLogin(data.required)
        return
      }
      if(data.required===false){requireLogin(false);logout();return}
      const {id,username,expires,grants}=data
      if(!Array.isArray(grants)||!Number.isSafeInteger(expires)||expires<=Date.now()||
        (credentials&&typeof data.token!=='string'))throw Error('Invalid account response.')
      if(credentials)token.current=data.token
      setUser({id,username,expires,grants})
    }catch(e){
      if(pending!==version.current)return
      if(e instanceof Expired)return logout(e.message)
      fail(e instanceof Error?e.message:'Unable to check account access.')
    }finally{if(pending===version.current)setBusy(false)}
  }
  useEffect(()=>{
    void update()
    const clear=()=>logout()
    window.addEventListener('pagehide',clear)
    return ()=>{window.removeEventListener('pagehide',clear);clear()}
  },[])
  useEffect(()=>{
    if(!user)return
    const expiry=window.setTimeout(()=>logout('Session expired. Sign in again.'),user.expires-Date.now())
    const refresh=window.setInterval(()=>{if(!document.hidden&&token.current)void update()},60000)
    return ()=>{clearTimeout(expiry);clearInterval(refresh)}
  },[user])
  const canPair=!!(required&&user&&user.expires>Date.now()&&user.grants.length)
  return {account:{required,user,error,busy,update,logout},authToken:token.current,canPair}
}

export type WorldAccountState=ReturnType<typeof useAccount>['account']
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
  const accountState=useAccount(disconnect)
  function connect(){
    if(socket.current)throw Error('A session is already open.')
    if(!accountState.canPair)throw Error('Sign in with an assigned server before pairing.')
    const url=new URL('/live/world',location.href)
    url.protocol=location.protocol==='https:'?'wss:':'ws:'
    const ws=socket.current=new WebSocket(url)
    fail('');setConnecting(true)
    ws.onopen=()=>{
      if(socket.current===ws&&accountState.account.required)
        ws.send(JSON.stringify({type:'authenticate',token:accountState.authToken}))
    }
    const ended=(message:string)=>{
      if(socket.current!==ws)return
      disconnect(message)
      if(accountState.authToken)void accountState.account.update()
    }
    ws.onclose=()=>ended('Session closed or expired. Pair again to reconnect.')
    ws.onmessage=event=>{
      if(socket.current!==ws)return
      try{
        const msg=JSON.parse(event.data)
        if(msg.type==='error')return ended(msg.message)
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
  function call(type:'load'|'save',agent:boolean,payload?:{objects:LiveProp[],revision:string},commandId?:string){
    const ws=socket.current
    if(!grant||!ws||ws.readyState!==1||grant.expires<=Date.now())throw Error('Pair a private server first.')
    if(agent&&!grant.agents)throw Error('The operator did not grant agent access.')
    if(type==='save'&&!grant.write)throw Error('This server session is read-only.')
    if(request.current)throw Error('A server operation is already in progress.')
    const id=++seq.current
    return new Promise<Result>((accept,reject)=>{
      const timer=window.setTimeout(()=>disconnect('Server request timed out.'),35000)
      request.current={id,accept,reject,timer}
      ws.send(JSON.stringify({type,id,agent,commandId:agent?commandId:undefined,...payload}))
    })
  }
  function draft(action:string,agent:boolean,bytes:Uint8Array,commandId?:string){
    const ws=socket.current
    if(!grant?.auditing||!ws||ws.readyState!==1)return
    const {roots}=snapshot(bytes)
    if(roots.size>500)return
    const objects:LiveProp[]=Array.from(roots,([id,{asset,position,q}])=>({
      id,asset,position:position.toArray(),q:[q.w,q.x,-q.y,-q.z]
    }))
    ws.send(JSON.stringify({type:'edit',agent,commandId:agent?commandId:undefined,action,objects}))
  }
  function regionEdit(action:string,ids:string[],commandId?:string){
    const ws=socket.current
    if(grant?.auditing&&ws?.readyState===1)ws.send(JSON.stringify({type:'regionEdit',action,ids,agent:!!commandId,commandId}))
  }
  return {grant,code,error,connecting,connect,disconnect,call,draft,regionEdit,...accountState}
}
