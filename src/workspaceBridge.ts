import {useLayoutEffect} from 'react'
import type {PortalBridge} from './agent'
import {repo,workspaceUrl} from './links'

const host=location.hostname.split('.')[0]
const workspace=host==='scene'||host==='world'?host:'home'
const info:PortalBridge['execute']=async({tool})=>{
  if(tool!=='get_scene')throw Error('Open the relevant workspace first.')
  return {workspace,readOnly:true,tools:['world','3d','scene'].map(id=>({id,url:workspaceUrl(id)})),
    contributions:repo+'/tree/live/tools/addons'}
}
export const bridge:PortalBridge={workspace,execute:info}
// A link created offline or by the previous user must never inherit live access.
export function useAgentAccount(token?:string){
  useLayoutEffect(()=>{
    if(bridge.account!==token)bridge.retireInvite?.()
    bridge.account=token
    return ()=>{
      if(token)bridge.retireInvite?.()
      bridge.account=undefined
    }
  },[token])
}
export function useWorkspace(handler:PortalBridge['execute'],enabled=true){
  useLayoutEffect(()=>{
    if(!enabled)return
    bridge.execute=handler
    return ()=>{bridge.execute=info}
  },[handler,enabled])
}
