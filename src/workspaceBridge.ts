import {useLayoutEffect} from 'react'
import type {PortalBridge} from './agent'
import {repo,studioUrl} from './links'

const host=location.hostname.split('.')[0]
const workspace=host==='scene'||host==='world'?host:'home'
const info:PortalBridge['execute']=async({tool})=>{
  if(tool!=='get_scene')throw Error('Open the relevant workspace first.')
  return {workspace,readOnly:true,tools:['world','3d','scene'].map(id=>({id,url:studioUrl(id),planned:id==='world'})),
    contributions:repo+'/tree/live/tools/addons'}
}
export const bridge:PortalBridge={workspace,execute:info}
export function useWorkspace(handler:PortalBridge['execute']){
  useLayoutEffect(()=>{
    bridge.execute=handler
    return ()=>{bridge.execute=info}
  },[handler])
}
