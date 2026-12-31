import {useEffect,useRef,useState,type ReactNode} from 'react'
import {
  ArrowRight, ArrowUpRight, Ban, BookOpen, Check, ChevronLeft, ChevronRight, ClipboardCopy,
  History, Inbox, KeyRound, LogOut, Plus, RefreshCw, Search, Server, ShieldCheck, X
} from 'lucide-react'
import '@fontsource-variable/inter'
import './serverAdmin.css'
import mark from '../branding/swg-studio-avatar.png'
import {repo,studioUrl} from './links'

type Profile={id:string,host:string,planet:string,engine:'core3'|'source'|'bevy',key:string,expires:number}
type Verified=Profile & {write:boolean,agents:boolean,verifiedAt:number,online:boolean}
type Pending=Profile & {created:number,dnsName:string,dnsValue:string}
type Status={admin:string,servers:Verified[],requests:Pending[]}
type Session={token:string,status:Status}
type Prop={id:number,asset:string,position:number[],q:number[]}
type RecordEntry={id:number,at:number,actor:string,identity:string,host:string,engine:string,planet:string,
  action:string,detail:string,previous?:string,revision?:string,changes?:{before?:Prop,after?:Prop}[]}
type Audit={events:RecordEntry[],more:boolean}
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
      <a href={studioUrl()} className="sa-brand"><img src={mark} alt=""/>SWG Studio</a>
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

function Dashboard({session,logout}:{session:Session,logout:(reason?:string)=>void}){
  const [status,setStatus]=useState(session.status)
  const [tab,setTab]=useState<'servers'|'requests'|'audit'>('servers')
  const [query,setQuery]=useState('')
  const [panel,show]=useState<Panel>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [audit,setAudit]=useState<Audit>({events:[],more:false})
  const [host,setHost]=useState('')
  const [actor,setActor]=useState('')
  const [cursors,setCursors]=useState<number[]>([])
  const servers=status.servers.filter(item=>item.expires>Date.now())
  const api=<T,>(body:Body)=>request<T>(session.token,body)
  const open=(p?:Panel)=>{setError('');setNotice('');show(p)}
  async function run(task:()=>Promise<void>){
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{await task()}
    catch(e){
      if(e instanceof Unauthorized)logout(e.message)
      else setError(message(e))
    }finally{setBusy(false)}
  }
  function history(filterHost='',filterActor='',pages:number[]=[]){
    void run(async()=>{
      const data=await api<Audit>({action:'audit',host:filterHost.trim()||undefined,actor:filterActor||undefined,before:pages.at(-1)})
      setHost(filterHost);setActor(filterActor);setAudit(data);setCursors(pages);show(undefined);setTab('audit')
    })
  }
  function refresh(section:'requests'|'servers'){
    void run(async()=>{
      setStatus(await api<Status>({action:'status'}))
      if(tab!==section)setQuery('')
      setTab(section)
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
        <button disabled={busy} onClick={()=>tab==='audit'?history(host,actor):refresh(tab)}><RefreshCw/>Refresh</button>
        {add}
      </div>
    </div>
    <div className="sa-tabs" role="group" aria-label="Dashboard views">
      <button aria-pressed={tab==='servers'} disabled={busy} onClick={()=>refresh('servers')}><Server/>Verified servers <span>{servers.length}</span></button>
      <button aria-pressed={tab==='requests'} disabled={busy} onClick={()=>refresh('requests')}><Inbox/>Requests <span>{status.requests.length}</span></button>
      <button aria-pressed={tab==='audit'} disabled={busy} onClick={()=>history()}><History/>Audit log</button>
    </div>
    {!panel&&issue}
    {!panel&&notice&&<p role="status">{notice}</p>}
    <section className="sa-list" aria-busy={busy}>
      {tab==='audit'?<>
        <form className="sa-filter" onSubmit={e=>{e.preventDefault();history(host,actor)}}>
          <div className="sa-input"><Search/><input type="search" aria-label="Server hostname" placeholder="Exact server hostname" value={host} onChange={e=>setHost(e.target.value)} disabled={busy}/></div>
          <select aria-label="Actor" disabled={busy} value={actor} onChange={e=>setActor(e.target.value)}>
            <option value="">All actors</option><option value="user">User</option><option value="agent">Agent</option>
            <option value="admin">Admin</option><option value="system">System</option>
          </select>
          <button disabled={busy}>Apply filters</button>
        </form>
        {!audit.events.length&&<div className="sa-empty"><History/><h2>No matching events</h2></div>}
        {audit.events.map(event=><button key={event.id} className="sa-event" onClick={()=>open({action:'event',item:event})} disabled={busy}>
          <div><strong>{summarize(event.action)}</strong><small>{date(event.at)}</small></div>
          <div><span className={'sa-tag '+event.actor}>{event.actor}</span><small>{identityLabel(event.identity)}</small></div>
          <div><strong>{event.host}</strong><small>{event.detail.split(/ · (?:key|request|grant|prior grant) /)[0]}</small></div><ChevronRight/>
        </button>)}
        {(audit.more||cursors.length>0)&&<div className="sa-pages">
          <button disabled={busy||!cursors.length} onClick={()=>history(host,actor,cursors.slice(0,-1))}><ChevronLeft/>Newer</button>
          Page {cursors.length+1}
          <button disabled={busy||!audit.more} onClick={()=>cursor&&history(host,actor,[...cursors,cursor])}>Older<ChevronRight/></button>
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
            <button type="button" disabled={busy} onClick={()=>history(panel.item.host)}><History/>View audit log</button>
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
