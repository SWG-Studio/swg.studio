import {useEffect,useRef,useSyncExternalStore} from 'react'
import {AgentLink} from './agent'
import {Connect,agentLabel} from './Connect'
import {bridge} from './workspaceBridge'

const agent=new AgentLink(bridge)
bridge.retireInvite=agent.stop
export default function PortalAgent(){
  const dialog=useRef<HTMLDialogElement>(null)
  useSyncExternalStore(agent.subscribe,agent.snapshot)
  useEffect(()=>{dialog.current?.showModal()},[])
  const close=()=>dialog.current?.close()
  return <>
    <button className="outline" onClick={()=>{if(!agent.active)agent.start();dialog.current?.showModal()}}>{agentLabel(agent)}</button>
    <dialog ref={dialog} aria-label="Connect Agent">
      <div className="agent-header"><strong>Connect Agent</strong><button onClick={close}>Close</button></div>
      {agent.inviteId&&<p>Agent ID <code>{agent.inviteId}</code><br/>Share this link with one agent only. Retire it before switching agents.</p>}
      <Connect agent={agent} close={close}/>
      {agent.active&&agent.state!=='connected'&&<button onClick={agent.stop}>Disconnect and retire link</button>}
    </dialog>
  </>
}
