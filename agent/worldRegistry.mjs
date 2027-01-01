// Private registry for a single SWG Tools relay. The database is outside the static site.
import {createRequire} from 'node:module'
import {createHash,randomUUID,randomBytes,verify} from 'node:crypto'
import {Resolver} from 'node:dns/promises'
import {isAbsolute} from 'node:path'
import {enrollment,privateProfile} from './world.mjs'
import {HttpError} from './relay.mjs'
import {createAccounts} from './worldAccounts.mjs'

const day=86400000
const resolver=new Resolver({timeout:2500,tries:2})
function demand(value,message,status=400){
  if(!value)throw new HttpError(status,message)
}
function profile(raw){
  const {host,engine,planet,key}=raw??{}
  const info={host,engine,planet,key}
  demand(privateProfile(info)&&typeof key==='string'&&key.length===60,'Invalid private realm, engine, planet or public key.')
  const verifiedAt=Date.now()
  const pub=enrollment(JSON.stringify([{...info,private:true,verifiedAt,expires:verifiedAt+day}])).get(key)?.publicKey
  demand(pub?.export({format:'der',type:'spki'}).toString('base64')===key,'Invalid public key.')
  return {info,pub}
}
const rowData=row=>row&&JSON.parse(row.data)
const fingerprint=key=>createHash('sha256').update(key).digest('hex').slice(0,16)
const rights=grant=>(grant.write?'Read/write':'Read only')+(grant.agents?', agents enabled':', agents disabled')
export function openRegistry(path,seed,lookup=name=>resolver.resolveTxt(name)){
  if(!isAbsolute(path))throw Error('SWG_WORLD_DB must point to an absolute private file path.')
  const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite')
  const db=new DatabaseSync(path)
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY, key TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, expires INTEGER NOT NULL,
      UNIQUE(key,kind)
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, identity TEXT NOT NULL,
      host TEXT NOT NULL, engine TEXT NOT NULL, planet TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS eventHost ON events(host,id);
    CREATE INDEX IF NOT EXISTS eventActor ON events(actor,id);
    CREATE TABLE IF NOT EXISTS submissions (signature TEXT PRIMARY KEY, expires INTEGER NOT NULL);
  `)
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const result=fn();db.exec('COMMIT');return result}
    catch(err){db.exec('ROLLBACK');throw err}
  }
  const log=db.prepare('INSERT INTO events(at,actor,identity,host,engine,planet,action,detail,payload) VALUES (?,?,?,?,?,?,?,?,?)')
  function audit({actor,identity,host,engine,planet,action,detail,revision,previous,changes,username,agentId}){
    log.run(Date.now(),actor,identity,host,engine,planet,action,detail,JSON.stringify({revision,previous,changes,username,agentId}))
  }
  const events=(row,actor,identity,action,detail)=>audit({...row,actor,identity,action,
    detail:detail+' · key '+fingerprint(row.key)+' · '+row.id})
  const records=kind=>db.prepare('SELECT data FROM records WHERE kind=? ORDER BY rowid DESC').all(kind).map(rowData)
  const insert=(kind,row)=>db.prepare('INSERT INTO records VALUES (?,?,?,?,?)').run(row.id,row.key,kind,JSON.stringify(row),row.expires)
  const remove=id=>db.prepare('DELETE FROM records WHERE id=?').run(id)
  function find(id,kind){
    const row=typeof id==='string'&&rowData(db.prepare('SELECT data FROM records WHERE id=? AND kind=?').get(id,kind))
    demand(row,'This entry has already changed. Refresh the dashboard.',409)
    return row
  }
  // Environment grants are imported exactly once. A restart must never undo a revocation.
  if(!db.prepare('PRAGMA user_version').get().user_version)transaction(()=>{
    for(const grant of enrollment(seed).values()){
      const {info}=profile(grant)
      const row={...info,private:true,id:randomUUID(),verifiedAt:grant.verifiedAt,expires:grant.expires,
        write:grant.write===true,agents:grant.agents===true}
      insert('server',row)
      events(row,'system','registry','server.imported',rights(row))
    }
    db.exec('PRAGMA user_version=1')
  })
  const trusted=enrollment(JSON.stringify(records('server')))
  const accounts=createAccounts({db,audit,trusted})
  const online=new Set()
  let revoke=()=>{}
  const onRevoke=fn=>{revoke=fn}
  function expire(){
    const expired=db.prepare('SELECT kind,data FROM records WHERE expires<=?').all(Date.now())
    if(!expired.length)return
    transaction(()=>{
      for(const item of expired){
        const row=rowData(item)
        events(row,'system','registry',item.kind+'.expired','Expired')
        if(item.kind==='server')accounts.dropServer(row.key)
        remove(row.id)
      }
    })
    for(const item of expired)if(item.kind==='server'){
      const {key}=rowData(item)
      revoke(key)
      trusted.delete(key)
    }
  }
  expire()
  const timer=setInterval(()=>{try{expire()}catch{console.error('Failed to record world expiry. Check registry storage.')}},60000)
  timer.unref()
  function submit(info,admin,signature){
    const created=Date.now()
    const id=randomUUID(),expires=created+2*day
    const dnsValue='swgs='+randomBytes(32).toString('hex')
    const row={...info,id,created,expires,dnsName:'_swgs.'+info.host,dnsValue}
    transaction(()=>{
      if(signature){
        db.prepare('DELETE FROM submissions WHERE expires<=?').run(created)
        demand(!db.prepare('SELECT 1 FROM submissions WHERE signature=?').get(signature),'This signed request has already been submitted.',409)
        db.prepare('INSERT INTO submissions VALUES (?,?)').run(signature,created+600000)
      }
      demand(!db.prepare('SELECT 1 FROM records WHERE key=?').get(info.key),'This key already has an active grant or pending request.',409)
      demand(db.prepare("SELECT count(*) AS n FROM records WHERE kind='request'").get().n<100,'Request queue full.',429)
      insert('request',row)
      events(row,admin?'admin':'user',admin||'operator-'+fingerprint(info.key),'request.submitted',admin?'Imported by administrator':'Signed by server operator')
    })
    return {id,dnsName:row.dnsName,dnsValue,expires}
  }
  function request(raw,origin){
    const {info,pub}=profile(raw)
    const {host,engine,planet,key}=info
    const {at,signature}=raw
    demand(Number.isSafeInteger(at)&&Math.abs(at-Date.now())<300000,'Check the operator clock and try again.')
    const payload=JSON.stringify(['swgs-request-v1',origin,host,engine,planet,key,at])
    demand(typeof signature==='string'&&signature.length===88&&Buffer.from(signature,'base64').toString('base64')===signature&&
      verify(null,Buffer.from(payload),pub,Buffer.from(signature,'base64')),'Invalid operator signature.',403)
    expire()
    return submit(info,null,signature)
  }
  function history({before=Number.MAX_SAFE_INTEGER,host,actor,username,agentId}){
    demand(Number.isSafeInteger(before)&&before>0,'Invalid audit cursor.')
    const params=[before],where=['id < ?']
    if(host){
      demand(typeof host==='string'&&host.length<=200,'Invalid audit host.')
      where.push('host = ?');params.push(host)
    }
    if(actor){
      demand(['user','agent','admin','system'].includes(actor),'Invalid audit role.')
      where.push('actor = ?');params.push(actor)
    }
    if(username){
      demand(typeof username==='string'&&username.length<=32,'Invalid username.')
      where.push("json_extract(payload,'$.username') = ?");params.push(username.toLowerCase())
    }
    if(agentId){
      demand(typeof agentId==='string'&&agentId.length<=64,'Invalid agent ID.')
      where.push("json_extract(payload,'$.agentId') = ?");params.push(agentId.toLowerCase())
    }
    const rows=db.prepare('SELECT * FROM events WHERE '+where.join(' AND ')+' ORDER BY id DESC LIMIT 41').all(...params)
    return {events:rows.slice(0,40).map(({payload,...row})=>({...row,...JSON.parse(payload)})),more:rows.length>40}
  }
  async function admin(name,msg){
    expire()
    const {action,id}=msg??{}
    if(action==='status')return {admin:name,servers:records('server').map(s=>({...s,online:online.has(s.key)})),requests:records('request')}
    if(action==='audit')return history(msg)
    if(['users','createUser','resetUser','setDisabled','grantUser','revokeUser'].includes(action))return accounts.admin(name,msg)
    if(action==='submit')return submit(profile(msg.request).info,name)
    demand(['approve','deny','revoke','permissions'].includes(action),'Unknown action.')
    const row=find(id,action==='revoke'||action==='permissions'?'server':'request')
    if(action==='approve'){
      demand(msg.confirmedPrivate===true,'Verify the private deployment independently before approval.')
      const {info}=profile(row)
      let answers=[]
      try{answers=await lookup(row.dnsName)}catch{ /* A missing TXT record fails closed. */ }
      demand(answers.some(parts=>parts.join('')===row.dnsValue),'DNS proof missing or incorrect. Check the TXT record and try again.',409)
      // Another administrator may have denied the request while DNS was resolving.
      find(id,'request')
      const verifiedAt=Date.now()
      demand(row.expires>verifiedAt,'Request expired.',409)
      demand(trusted.size<100,'Server registry full.',409)
      const server={...info,id:randomUUID(),private:true,verifiedAt,expires:verifiedAt+7*day,write:msg.write===true,agents:msg.agents===true}
      const grant=enrollment(JSON.stringify([server])).get(info.key)
      demand(grant,'Invalid server grant.')
      transaction(()=>{
        remove(id);insert('server',server)
        events(server,'admin',name,'request.approved',rights(server)+' until '+new Date(server.expires).toISOString()+' · request '+id)
      })
      trusted.set(info.key,grant)
    }else{
      const reason=typeof msg.reason==='string'&&msg.reason.trim()
      demand(reason&&reason.length<=240&&!/[\x00-\x1f]/.test(reason),'Enter a one-line reason up to 240 characters.')
      if(action==='permissions'){
        demand(typeof msg.write==='boolean'&&typeof msg.agents==='boolean','Choose both permissions.')
        demand(msg.write!==row.write||msg.agents!==row.agents,'No permission changes.')
        // A new grant ID prevents a stale dialog from overwriting a later decision.
        const next={...row,id:randomUUID(),write:msg.write,agents:msg.agents}
        const grant=enrollment(JSON.stringify([next])).get(row.key)
        demand(grant,'Server authorization expired.',409)
        transaction(()=>{
          accounts.limitServer(row.key,next.write,next.agents)
          remove(id);insert('server',next)
          events(next,'admin',name,'server.permissions',rights(row)+' → '+rights(next)+' · '+reason+' · prior grant '+id)
        })
        revoke(row.key)
        trusted.set(row.key,grant)
        return {ok:true}
      }
      transaction(()=>{
        if(action==='revoke')accounts.dropServer(row.key)
        remove(id)
        events(row,'admin',name,action==='deny'?'request.denied':'server.revoked',reason)
      })
      if(action==='revoke'){revoke(row.key);trusted.delete(row.key)}
    }
    return {ok:true}
  }
  return {request,admin,audit,accounts,trusted,online,onRevoke,close(){clearInterval(timer);db.close()}}
}
