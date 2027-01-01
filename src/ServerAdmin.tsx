import {useEffect,useRef,useState,type ReactNode} from 'react'
import {
  ArrowRight, ArrowUpRight, Ban, BookOpen, Check, ChevronLeft, ChevronRight, ClipboardCopy,
  History, Inbox, KeyRound, LogOut, Plus, RefreshCw, Search, Server, ShieldCheck, Users, X
} from 'lucide-react'
import '@fontsource-variable/inter'
import './serverAdmin.css'
import mark from '../branding/swg-tools-icon-64.png'
import {repo,workspaceUrl,toolsUrl} from './links'

type Profile={id:string,host:string,planet:string,engine:'core3'|'source'|'bevy',key:string,expires:number}
type Verified=Profile & {write:boolean,agents:boolean,verifiedAt:number,online:boolean}
type Pending=Profile & {created:number,dnsName:string,dnsValue:string}
type Status={admin:string,servers:Verified[],requests:Pending[]}
type Session={token:string,status:Status}
type Grant={serverId:string,write:boolean,agents:boolean}
type Account={id:string,username:string,active:boolean,disabled:boolean,grants:Grant[]}
type Activation={username:string,code:string,expires:number}
type AccountPanel={action:'createUser'}|{action:'activation',result:Activation}
  |{action:'manage'|'resetUser'|'setDisabled',user:Account}
  |{action:'grantUser'|'revokeUser',user:Account,grant?:Grant}
type Prop={id:number,asset:string,position:number[],q:number[]}
type RecordEntry={id:number,at:number,actor:string,identity:string,username?:string,agentId?:string,host:string,engine:string,planet:string,
  action:string,detail:string,previous?:string,revision?:string,changes?:{before?:Prop,after?:Prop}[]}
type Audit={events:RecordEntry[],more:boolean}
type Filters={host?:string,username?:string,agentId?:string,actor?:string}
type Panel={action:'submit'}|{action:'approve'|'deny',item:Pending}|{action:'inspect'|'revoke'|'permissions',item:Verified}|{action:'event',item:RecordEntry}
type Body=Record<string,unknown>
const engines={core3:'Core3',source:'SWG Source',bevy:'Bevy'}
const date=(ms:number)=>new Date(ms).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'medium'})
const describe=(item:Profile)=>engines[item.engine]+' · '+item.planet
const summarize=(action:string)=>action.replace(/[._]/g,' ').replace(/^./,c=>c.toUpperCase())
const identityLabel=(name:string)=>name.replace(/[a-f0-9]{8}-[a-f0-9-]{27}$/,id=>id.slice(0,8))
const message=(e:unknown)=>e instanceof Error?e.message:'Network error. Please retry.'
class Unauthorized extends Error {}

async function request<T>(token:string,body:Body):Promise<T>{
  const response=await fetch('/live/admin',{
    method:'POST',credentials:'omit',mode:'same-origin',redirect:'error',cache:'no-store',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
    body:JSON.stringify(body),signal:AbortSignal.timeout(30000)
  })
  if(response.status===401)throw new Unauthorized('Sign in with a valid administrator token.')
  const data=await response.json().catch(()=>null)
  if(!response.ok||!data)throw Error(data?.error||'Server administration is unavailable.')
  return data
}

export default function ServerAdmin(){
  const [session,setSession]=useState<Session>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const input=useRef<HTMLInputElement>(null)
  function logout(reason=''){setSession(undefined);setError(reason)}
  useEffect(()=>{
    const clear=()=>logout()
    window.addEventListener('pagehide',clear)
    return ()=>window.removeEventListener('pagehide',clear)
  },[])
  async function login(){
    if(!input.current||busy)return
    const token=input.current.value.trim()
    input.current.value=''
    setBusy(true);setError('')
    try{
      const status=await request<Status>(token,{action:'status'})
      setSession({token,status})
    }catch(e){setError(message(e))}
    finally{setBusy(false)}
  }
  return <div className="server-admin">
    <div className="sa-top"><div className="sa-width">
      <a href={toolsUrl} className="sa-brand"><img src={mark} alt=""/>SWG Tools</a>
      <a href={repo+'/blob/live/docs/private-worlds.md'} target="_blank" rel="noreferrer"><BookOpen/>Operator guide<ArrowUpRight/></a>
      {session&&<><span className="sa-account">{session.status.admin}</span>
        <button onClick={()=>logout()}><LogOut/>Sign out</button></>}
    </div></div>
    {session?<Dashboard session={session} logout={logout}/>:<main className="sa-login">
      <form onSubmit={e=>{e.preventDefault();void login()}} autoComplete="off">
        <img src={mark} alt=""/>
        <div className="sa-kicker">World Builder</div>
        <h1>Server administration</h1>
        <p>Review private server access and track changes made by users and agents.</p>
        <label htmlFor="sa-key">Admin token</label>
        <div className="sa-input"><KeyRound/><input type="password" ref={input} id="sa-key"
          placeholder="Enter your admin token" required autoComplete="off" disabled={busy}/></div>
        {error&&<p className="sa-error" role="alert">{error}</p>}
        <button className="sa-primary" disabled={busy}>{busy?'Signing in…':'Sign in'}<ArrowRight/></button>
      </form>
    </main>}
  </div>
}

function CopyLine({label,value}:{label:string,value:string}){
  const [status,setStatus]=useState('')
  return <div className="sa-copy">
    <small>{label}</small>
    <div><code>{value}</code><button aria-label={'Copy '+label} type="button" onClick={()=>{
      void navigator.clipboard.writeText(value).then(()=>setStatus('Copied'),()=>setStatus('Select the text to copy it manually.'))
    }}>{status==='Copied'?<Check/>:<ClipboardCopy/>}</button></div>
    {status&&<small role="status">{status}</small>}
  </div>
}

function Overlay({title,children,cancel,busy}:{title:string,children:ReactNode,cancel:()=>void,busy:boolean}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{ref.current?.showModal()},[])
  return <dialog ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();if(!busy)cancel()}}>
    <div className="sa-head"><h2>{title}</h2><button aria-label="Close" onClick={cancel} disabled={busy}><X/></button></div>
    {children}
  </dialog>
}

function Details({event}:{event:RecordEntry}){
  const describeProp=(title:string,prop?:Prop)=>prop&&<div>
    <small>{title}</small><code>{prop.asset}</code>
    <small>Position (east, up, north)</small><code>{prop.position.join(', ')}</code>
    <small>Rotation (w, x, y, z)</small><code>{prop.q.join(', ')}</code>
  </div>
  return <>
    <strong>{event.action}</strong><p>{event.detail}</p>
    <dl>
      <dt>Time</dt><dd>{new Date(event.at).toISOString()}</dd>
      <dt>Actor</dt><dd>{event.actor} · {event.identity}</dd>
      {event.username&&<><dt>Account</dt><dd>{event.username}</dd></>}
      {event.agentId&&<><dt>Agent ID</dt><dd><code>{event.agentId}</code></dd></>}
      {event.host&&<><dt>Server</dt><dd>{[event.host,event.engine,event.planet].filter(Boolean).join(' · ')}</dd></>}
      {event.previous&&<><dt>Previous revision</dt><dd><code>{event.previous}</code></dd></>}
      {event.revision&&<><dt>Revision</dt><dd><code>{event.revision}</code></dd></>}
    </dl>
    {event.changes&&<h3>Object changes ({event.changes.length})</h3>}
    {event.changes?.map(({before,after},index)=><details key={index} open={event.changes?.length===1}>
      <summary>#{(after??before)?.id} · {before?(after?'Updated':'Removed'):'Added'}</summary>
      <div className="sa-diff">{describeProp('Before',before)}{describeProp('After',after)}</div>
    </details>)}
  </>
}

type OpenAccount=(panel?:AccountPanel)=>void

function Accounts({users,query,search,busy,open}:{
  users:Account[],query:string,search:(q:string)=>void,busy:boolean,open:OpenAccount
}){
  const visible=users.filter(u=>u.username.includes(query.trim().toLowerCase()))
  return <>
    <div className="sa-filter">
      <div className="sa-input"><Search/><input type="search" placeholder="Search by username" aria-label="Filter users"
        value={query} onChange={e=>search(e.target.value)}/></div>
      <small>{users.length} {users.length===1?'account':'accounts'}</small>
    </div>
    {!visible.length&&<div className="sa-empty">
      <Users/><h2>{query?'No matching users':'No user accounts'}</h2>
      <p>{query?'Try another username.':'Create an account, send the activation code privately and grant access to a verified server.'}</p>
    </div>}
    {visible.map(user=><div className="sa-row" key={user.id}>
      <strong>{user.username}</strong>
      <div><span className={'sa-tag '+(user.disabled?'expired':user.active?'verified':'pending')}>
        {user.disabled?'Disabled':user.active?'Active':'Awaiting activation'}
      </span></div>
      <div>{user.grants.length} server {user.grants.length===1?'grant':'grants'}</div>
      <div className="sa-actions"><button disabled={busy} onClick={()=>open({action:'manage',user})}>Manage</button></div>
    </div>)}
  </>
}

function ActivationCode({result}:{result:Activation}){
  const [reveal,setReveal]=useState(false)
  const [feedback,setFeedback]=useState('')
  async function copy(){
    try{await navigator.clipboard.writeText(result.code);setFeedback('Copied')}
    catch{setFeedback('Select and copy the code manually.')}
  }
  return <>
    <strong>{result.username}</strong>
    <p>Send this one-time code privately. It expires on {date(result.expires)}. You cannot retrieve it after closing this window.</p>
    <label>Activation code<input type={reveal?'text':'password'} value={result.code} readOnly autoComplete="off" spellCheck={false}
      onFocus={e=>e.currentTarget.select()}/></label>
    <div className="sa-token">
      <button type="button" onClick={()=>setReveal(!reveal)}>{reveal?'Hide':'Show'}</button>
      <button type="button" onClick={()=>void copy()}><ClipboardCopy/>Copy code</button>
      {feedback&&<small role="status">{feedback}</small>}
    </div>
    <p>The user sets a password in <a target="_blank" rel="noreferrer" href={workspaceUrl('world')}>World Builder <ArrowUpRight/></a> under Live server.</p>
  </>
}

function AccountDialog({panel,servers,open,submit,busy,error,notice,history}:{
  panel:AccountPanel,servers:Verified[],open:OpenAccount,submit:(payload:Body)=>void,busy:boolean,
  error:ReactNode,notice:string,history:(filters:Filters)=>void
}){
  const {action}=panel
  const user='user' in panel?panel.user:undefined
  const grant='grant' in panel?panel.grant:undefined
  const available=servers.filter(s=>!user?.grants.some(g=>g.serverId===s.id))
  const [serverId,setServerId]=useState(grant?.serverId??available[0]?.id)
  const selected=servers.find(s=>s.id===serverId)
  const labels={
    createUser:'Create user',activation:'Account activation',manage:'Manage user',resetUser:'Reset password',
    setDisabled:user?.disabled?'Enable user':'Disable user',revokeUser:'Revoke server access',
    grantUser:grant?'Edit server access':'Grant server access'
  }
  const back=()=>open(user&&action!=='manage'?{action:'manage',user}:undefined)
  const destructive=action==='resetUser'||action==='revokeUser'||action==='setDisabled'&&!user?.disabled
  const close=<button type="button" onClick={back} disabled={busy}>Done</button>
  return <Overlay title={labels[action]} busy={busy} cancel={back}>
    {user&&<><strong>{user.username}</strong><small>Account ID · {user.id}</small></>}
    {notice&&<p role="status">{notice}</p>}
    {action==='manage'?<>
      <h3>Server access</h3>
      {panel.user.grants.map(item=>{
        const server=servers.find(s=>s.id===item.serverId)
        return <div className="sa-access" key={item.serverId}>
          <div><strong>{server?.host??'Server unavailable'}</strong>
            <small>{server?describe(server):item.serverId}</small>
            <small>{item.write?'Read and write':'Read only'} · Agents {item.agents?'on':'off'}</small>
          </div>
          <div className="sa-token">
            {server&&!panel.user.disabled&&<button disabled={busy} onClick={()=>open({action:'grantUser',user:panel.user,grant:item})}>Edit</button>}
            <button className="sa-danger" disabled={busy} onClick={()=>open({action:'revokeUser',user:panel.user,grant:item})}>Revoke</button>
          </div>
        </div>
      })}
      {!servers.length?<p>No verified servers are available.</p>:!panel.user.grants.length&&<p>No servers assigned.</p>}
      {!!available.length&&!panel.user.disabled&&<button className="sa-primary" disabled={busy} onClick={()=>open({action:'grantUser',user:panel.user})}>
        <Plus/>Grant server access
      </button>}
      <h3>Account controls</h3>
      <div className="sa-token">
        {!panel.user.disabled&&<button disabled={busy} onClick={()=>open({action:'resetUser',user:panel.user})}><KeyRound/>
          {panel.user.active?'Reset password':'Reissue code'}
        </button>}
        <button disabled={busy} className={panel.user.disabled?'':'sa-danger'}
          onClick={()=>open({action:'setDisabled',user:panel.user})}>{panel.user.disabled?'Enable user':'Disable user'}</button>
      </div>
      {error}
      <div className="sa-actions">
        <button disabled={busy} onClick={()=>history({username:panel.user.username})}><History/>View audit log</button>{close}
      </div>
    </>:action==='activation'?<>
      <ActivationCode result={panel.result}/>{error}
      <div className="sa-actions">{close}</div>
    </>:<form onSubmit={e=>{
      e.preventDefault()
      const fields=new FormData(e.currentTarget)
      if(action==='createUser')return submit({action,username:String(fields.get('username')).trim()})
      const payload:Body={action,id:panel.user.id,reason:String(fields.get('reason')).trim()}
      if(action==='setDisabled')payload.disabled=!panel.user.disabled
      if(action==='revokeUser'||action==='grantUser')payload.serverId=serverId
      if(action==='grantUser'){
        payload.write=fields.has('write')
        payload.agents=fields.has('agents')
      }
      submit(payload)
    }}>
      {action==='createUser'?<>
        <label>Username<input autoComplete="off" required type="text" name="username" minLength={3} maxLength={32}
          pattern="[A-Za-z0-9_.\-]{3,32}" placeholder="e.g. alex"/></label>
        <p>Use 3–32 letters, numbers, underscores, dots or hyphens. Usernames are saved in lowercase. New users have no server access.</p>
      </>:<>
        {action==='grantUser'&&<>
          {grant?<p>{selected?.host} · {selected&&describe(selected)}</p>:<label>Verified server
            <select required value={serverId} onChange={e=>setServerId(e.target.value)}>
              {available.map(s=><option key={s.id} value={s.id}>{s.host} · {describe(s)}</option>)}
            </select></label>}
          {selected&&<div key={serverId}>
            <p>Access includes reading this server. Server permissions limit the available options.</p>
            <label><input type="checkbox" name="write" disabled={!selected.write} defaultChecked={selected.write&&grant?.write}/>Allow writes</label>
            <label><input type="checkbox" name="agents" disabled={!selected.agents} defaultChecked={selected.agents&&grant?.agents}/>Allow agents</label>
          </div>}
          {grant&&<p className="sa-warning">Changing permissions ends this user’s session on the server.</p>}
        </>}
        {action==='revokeUser'&&<p className="sa-warning">This ends access to {selected?.host??serverId} for {panel.user.username} and their agents.</p>}
        {action==='resetUser'&&<p className="sa-warning">This ends active sessions, invalidates the previous password and issues a new activation code.</p>}
        {action==='setDisabled'&&<p className="sa-warning">{panel.user.disabled?
          'This restores existing grants. If the account has no password, reissue an activation code after enabling it.':
          'This signs the user out, invalidates unused codes and suspends access to all servers. Grants are preserved.'}</p>}
        <label>Reason<input type="text" name="reason" required pattern=".*\S.*" maxLength={240} placeholder="Recorded in the audit log"/></label>
      </>}
      {error}
      <div className="sa-actions">
        <button type="button" onClick={back} disabled={busy}>Cancel</button>
        <button type="submit" className={destructive?'sa-danger':'sa-primary'} disabled={busy||action==='grantUser'&&!selected}>
          {busy?'Saving…':action==='grantUser'&&grant?'Save access':action==='resetUser'?'Issue new code':labels[action]}
        </button>
      </div>
    </form>}
  </Overlay>
}

function Dashboard({session,logout}:{session:Session,logout:(reason?:string)=>void}){
  const [status,setStatus]=useState(session.status)
  const [tab,setTab]=useState<'servers'|'requests'|'users'|'audit'>('servers')
  const [users,setUsers]=useState<Account[]>([])
  const [accountPanel,setAccountPanel]=useState<AccountPanel>()
  const [query,setQuery]=useState('')
  const [panel,show]=useState<Panel>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [audit,setAudit]=useState<Audit>({events:[],more:false})
  const [filters,setFilters]=useState<Filters>({})
  const [applied,setApplied]=useState<Filters>({})
  const [cursors,setCursors]=useState<number[]>([])
  const servers=status.servers.filter(item=>item.expires>Date.now())
  const api=<T,>(body:Body)=>request<T>(session.token,body)
  const open=(p?:Panel)=>{setError('');setNotice('');show(p)}
  const account=(p?:AccountPanel)=>{setError('');setNotice('');setAccountPanel(p)}
  async function run(task:()=>Promise<void>){
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{await task()}
    catch(e){
      if(e instanceof Unauthorized)logout(e.message)
      else setError(message(e))
    }finally{setBusy(false)}
  }
  function history(filter:Filters={},pages:number[]=[]){
    void run(async()=>{
      const data=await api<Audit>({action:'audit',host:filter.host?.trim()||undefined,actor:filter.actor||undefined,
        username:filter.username?.trim()||undefined,agentId:filter.agentId?.trim()||undefined,before:pages.at(-1)})
      setFilters(filter);setApplied(filter);setAudit(data);setCursors(pages)
      setAccountPanel(undefined);show(undefined);setTab('audit')
    })
  }
  async function loadAccounts(){
    const [state,data]=await Promise.all([api<Status>({action:'status'}),api<{users:Account[]}>({action:'users'})])
    setStatus(state);setUsers(data.users)
    return data.users
  }
  function refresh(section:'requests'|'servers'|'users'){
    void run(async()=>{
      if(section==='users')await loadAccounts()
      else setStatus(await api<Status>({action:'status'}))
      if(tab!==section)setQuery('')
      setTab(section)
    })
  }
  function manage(payload:Body){
    void run(async()=>{
      if(payload.action==='createUser'||payload.action==='resetUser'){
        const result=await api<Activation>(payload)
        // Show the one-use code even if the subsequent list refresh fails.
        setAccountPanel({action:'activation',result})
        setQuery('')
        await loadAccounts()
        return
      }
      await api(payload)
      setAccountPanel(undefined)
      const user=(await loadAccounts()).find(item=>item.id===payload.id)
      if(user)setAccountPanel({action:'manage',user})
      setNotice(payload.action==='revokeUser'?'Server access revoked.':payload.action==='grantUser'?'Server access saved.':payload.disabled?'User disabled.':'User enabled.')
    })
  }
  async function submit(form:FormData){
    if(!panel||panel.action==='event'||panel.action==='inspect')return
    const action=panel.action
    const payload:Body={action}
    let key:string|undefined
    if(panel.action==='submit'){
      let data
      try{data=JSON.parse(String(form.get('request')))}catch{throw Error('Paste a valid enrollment JSON object.')}
      if(!data||['key','host','engine','planet'].some(name=>typeof data[name]!=='string')||
        Object.keys(data).length!==4)throw Error('Use the enrollment output with only host, engine, planet and key.')
      key=data.key
      payload.request=data
    }else{
      payload.id=panel.item.id
      if(panel.action==='approve'||panel.action==='permissions'){
        payload.write=form.has('write')
        payload.agents=form.has('agents')
        if(panel.action==='approve')payload.confirmedPrivate=form.has('private')
        if(panel.action==='permissions'&&panel.item.write===payload.write&&panel.item.agents===payload.agents)
          throw Error('Change at least one permission before saving.')
      }
      if(panel.action!=='approve'){
        const reason=String(form.get('reason')??'').trim()
        if(!reason)throw Error('Enter a reason for the audit log.')
        payload.reason=reason
      }
    }
    await api(payload)
    show(undefined)
    setNotice({submit:'Request added.',approve:'Server approved.',deny:'Request denied.',revoke:'Server access revoked.',permissions:'Server permissions updated.'}[action])
    const data=await api<Status>({action:'status'})
    setStatus(data);setQuery('')
    setTab(action==='submit'||action==='deny'?'requests':'servers')
    if(key){
      const item=data.requests.find(r=>r.key===key)
      if(item)show({action:'approve',item})
    }
  }
  const rows: (Verified|Pending)[]=tab==='servers'?status.servers:status.requests
  const visible=rows.filter(item=>(item.host+' '+describe(item)).toLowerCase().includes(query.trim().toLowerCase()))
  const issue=error&&<div className="sa-error" role="alert">{error}</div>
  const add=<button className="sa-primary" disabled={busy} onClick={()=>open({action:'submit'})}><Plus/>Import request</button>
  const cursor=audit.events.at(-1)?.id
  return <main className="sa-width">
    <div className="sa-head">
      <div><div className="sa-kicker">World Builder</div><h1>Server administration</h1></div>
      <div className="sa-actions">
        <button disabled={busy} onClick={()=>tab==='audit'?history(filters):refresh(tab)}><RefreshCw/>Refresh</button>
        {tab==='users'?<button className="sa-primary" disabled={busy} onClick={()=>account({action:'createUser'})}><Plus/>Create user</button>:add}
      </div>
    </div>
    <div className="sa-tabs" role="group" aria-label="Dashboard views">
      <button aria-pressed={tab==='servers'} disabled={busy} onClick={()=>refresh('servers')}><Server/>Verified servers <span>{servers.length}</span></button>
      <button aria-pressed={tab==='requests'} disabled={busy} onClick={()=>refresh('requests')}><Inbox/>Requests <span>{status.requests.length}</span></button>
      <button aria-pressed={tab==='users'} disabled={busy} onClick={()=>refresh('users')}><Users/>Users</button>
      <button aria-pressed={tab==='audit'} disabled={busy} onClick={()=>history()}><History/>Audit log</button>
    </div>
    {!panel&&!accountPanel&&issue}
    {!panel&&!accountPanel&&notice&&<p role="status">{notice}</p>}
    <section className="sa-list" aria-busy={busy}>
      {tab==='users'?<Accounts users={users} query={query} search={setQuery} busy={busy} open={account}/>:tab==='audit'?<>
        <form className="sa-filter" onSubmit={e=>{e.preventDefault();history(filters)}}>
          <div className="sa-input"><Search/><input type="search" aria-label="Server hostname" placeholder="Exact server hostname"
            value={filters.host??''} onChange={e=>setFilters({...filters,host:e.target.value})} disabled={busy}/></div>
          <div className="sa-input"><Search/><input type="search" aria-label="Audit username" placeholder="Exact username"
            value={filters.username??''} onChange={e=>setFilters({...filters,username:e.target.value})} disabled={busy}/></div>
          <div className="sa-input"><Search/><input type="search" aria-label="Agent ID" placeholder="Exact agent ID"
            value={filters.agentId??''} onChange={e=>setFilters({...filters,agentId:e.target.value})} disabled={busy}/></div>
          <select aria-label="Actor" disabled={busy} value={filters.actor??''} onChange={e=>setFilters({...filters,actor:e.target.value})}>
            <option value="">All actors</option><option value="user">User</option><option value="agent">Agent</option>
            <option value="admin">Admin</option><option value="system">System</option>
          </select>
          <button disabled={busy}>Apply filters</button>
        </form>
        {!audit.events.length&&<div className="sa-empty"><History/><h2>No matching events</h2></div>}
        {audit.events.map(event=><button key={event.id} className="sa-event" onClick={()=>open({action:'event',item:event})} disabled={busy}>
          <div><strong>{summarize(event.action)}</strong><small>{date(event.at)}</small></div>
          <div><span className={'sa-tag '+event.actor}>{event.actor}</span><small>{identityLabel(event.identity)}</small>
            {event.username&&!event.identity.startsWith(event.username+' · ')&&event.identity!==event.username&&
              <small>Account · {event.username}</small>}
            {event.agentId&&<small>Agent ID · {event.agentId}</small>}
          </div>
          <div><strong>{event.host||'Account'}</strong><small>{event.detail.split(/ · (?:key|request|grant|prior grant) /)[0]}</small></div><ChevronRight/>
        </button>)}
        {(audit.more||cursors.length>0)&&<div className="sa-pages">
          <button disabled={busy||!cursors.length} onClick={()=>history(applied,cursors.slice(0,-1))}><ChevronLeft/>Newer</button>
          Page {cursors.length+1}
          <button disabled={busy||!audit.more} onClick={()=>cursor&&history(applied,[...cursors,cursor])}>Older<ChevronRight/></button>
        </div>}
      </>:<>
        <div className="sa-filter"><div className="sa-input"><Search/>
          <input type="search" aria-label="Filter servers" placeholder="Search by host, engine or planet" value={query} onChange={e=>setQuery(e.target.value)}/>
        </div>
        <small>{tab==='servers'?status.servers.filter(s=>s.online).length+' connected':rows.length+' pending'}</small></div>
        {!visible.length&&<div className="sa-empty">
          <ShieldCheck/>
          <h2>{query?'No matching servers':tab==='servers'?'No verified servers':'No pending requests'}</h2>
          <p>{query?'Try a different name or planet.':'Import the operator’s enrollment JSON to start DNS verification.'}</p>
        </div>}
        {visible.map(item=>{
          const verified='verifiedAt' in item
          const expired=item.expires<=Date.now()
          return <div key={item.id} className="sa-row">
            <div><strong>{item.host}</strong><small>{describe(item)}</small></div>
            <div>
              <span className={'sa-tag '+(expired?'expired':verified?'verified':'pending')}>
                {expired?'Expired':verified?(item.online?'Connected':'Verified'):'Pending review'}
              </span>
              <small>{verified?(item.write?'Read and write':'Read only')+' · Agents '+(item.agents?'on':'off'):'Submitted '+date(item.created)}</small>
            </div>
            <div>{expired?'Expired':'Expires'}<small>{date(item.expires)}</small></div>
            <div className="sa-actions">{verified?<>
              <button disabled={busy} onClick={()=>open({action:'inspect',item})}>Details</button>
              <button disabled={busy} className="sa-danger" onClick={()=>open({action:'revoke',item})}>Revoke</button>
            </>:<>
              <button disabled={busy} onClick={()=>open({action:'approve',item})}>Review</button>
              <button disabled={busy} className="sa-danger" onClick={()=>open({action:'deny',item})}>Deny</button>
            </>}</div>
          </div>
        })}
      </>}
    </section>
    {accountPanel&&<AccountDialog key={accountPanel.action} panel={accountPanel} servers={servers}
      open={account} busy={busy} submit={manage} error={issue} notice={notice} history={history}/>}
    {panel&&<Overlay cancel={()=>open()} busy={busy} key={panel.action}
      title={{submit:'Import request',approve:'Review request',deny:'Deny request',inspect:'Server details',permissions:'Edit permissions',revoke:'Revoke access',event:'Audit details'}[panel.action]}>
      {panel.action==='event'?<Details event={panel.item}/>:<form onSubmit={e=>{
        e.preventDefault()
        const form=new FormData(e.currentTarget)
        void run(()=>submit(form))
      }}>
        {panel.action==='submit'?<>
          <p>Paste the public JSON from the operator’s enrollment command. Keep the private key on the server.</p>
          <label>Enrollment JSON<textarea required name="request" spellCheck={false} rows={7} maxLength={2048} placeholder='{"host":"…","engine":"…","planet":"…","key":"…"}'/></label>
        </>:<>
          <strong>{panel.item.host}</strong><p>{describe(panel.item)}</p>
          {panel.action==='inspect'&&<>
            <dl>
              <dt>Verified</dt><dd>{date(panel.item.verifiedAt)}</dd>
              <dt>Expires</dt><dd>{date(panel.item.expires)}</dd>
              <dt>Permissions</dt><dd>{panel.item.write?'Read and write':'Read only'} · Agents {panel.item.agents?'on':'off'}</dd>
            </dl>
            <CopyLine label="Public key" value={panel.item.key}/>
          </>}
          {panel.action==='approve'&&<>
            <CopyLine label="Public key" value={panel.item.key}/>
            <h3>Verify domain ownership</h3>
            <p>Ask the operator to publish this DNS TXT record before approval. Check the operator’s identity and confirm the server is private.</p>
            <CopyLine label="TXT name" value={panel.item.dnsName}/>
            <CopyLine label="TXT value" value={panel.item.dnsValue}/>
            <h3>Grant access</h3>
            <label><input type="checkbox" name="write"/> Allow writes</label>
            <label><input type="checkbox" name="agents"/> Allow agents</label>
            <label><input type="checkbox" name="private" required/> I verified this is an isolated private server</label>
          </>}
          {panel.action==='permissions'&&<>
            <label><input type="checkbox" name="write" defaultChecked={panel.item.write}/> Allow writes</label>
            <label><input type="checkbox" name="agents" defaultChecked={panel.item.agents}/> Allow agents</label>
            <p className="sa-warning">Saving closes any live session. The operator must pair again. Access still expires on {date(panel.item.expires)}.</p>
          </>}
          {(panel.action==='deny'||panel.action==='revoke'||panel.action==='permissions')&&<>
            {panel.action!=='permissions'&&<p>{panel.action==='deny'?'This closes the enrollment request.':'This ends the live session and blocks new connections. A save already in progress may finish.'}</p>}
            <label>Reason<input required type="text" name="reason" maxLength={240} placeholder="Recorded in the audit log"/></label>
            {panel.action==='permissions'&&<label><input type="checkbox" required/> I confirm these permission changes</label>}
          </>}
        </>}
        {issue}
        <div className="sa-actions">
          <button type="button" onClick={()=>open()} disabled={busy}>{panel.action==='inspect'?'Done':'Cancel'}</button>
          {panel.action==='inspect'?<>
            <button type="button" disabled={busy} onClick={()=>history({host:panel.item.host})}><History/>View audit log</button>
            <button type="button" disabled={busy} className="sa-primary" onClick={()=>open({action:'permissions',item:panel.item})}>Edit permissions</button>
          </>:
            <button type="submit" disabled={busy} className={panel.action==='revoke'||panel.action==='deny'?'sa-danger':'sa-primary'}>
              {busy?'Working…':{submit:'Add request',approve:'Verify DNS and approve',permissions:'Save permissions',revoke:'Revoke access',deny:'Deny request'}[panel.action]}
            </button>}
        </div>
      </form>}
    </Overlay>}
  </main>
}
