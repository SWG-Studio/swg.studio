// Persistent identities and grants. Browser sessions are scoped to this relay process.
import {createHash,randomBytes,randomUUID,scrypt,timingSafeEqual} from 'node:crypto'
import {promisify} from 'node:util'
import {HttpError} from './relay.mjs'

const derive=promisify(scrypt)
const secret=()=>randomBytes(32).toString('base64url')
const digest=text=>createHash('sha256').update(text).digest()
const validToken=text=>typeof text==='string'&&/^[A-Za-z0-9_-]{43}$/.test(text)
const lifetime=8*60*60*1000
const credentialsError='Invalid username, password or activation code.'
function demand(ok,message,status=400){
  if(!ok)throw new HttpError(status,message)
}
function usernameOf(value){
  demand(typeof value==='string'&&/^[a-zA-Z0-9_.-]{3,32}$/.test(value),'Use 3–32 letters, digits, dots, underscores or hyphens.')
  return value.toLowerCase()
}
function reasonOf(value){
  const reason=typeof value==='string'&&value.trim()
  demand(reason&&reason.length<=240&&!/[\x00-\x1f]/.test(reason),'Enter a one-line reason up to 240 characters.')
  return reason
}
const rights=g=>(g.write?'Read/write':'Read only')+(g.agents?', agents enabled':', agents disabled')
const fields=row=>({write:!!row.write,agents:!!row.agents})

export function createAccounts({db,audit,trusted}){
  db.exec(`
    CREATE TABLE IF NOT EXISTS world_users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, disabled INTEGER NOT NULL DEFAULT 0,
      generation INTEGER NOT NULL DEFAULT 0, salt BLOB, password_hash BLOB, invite BLOB, deadline INTEGER
    );
    CREATE TABLE IF NOT EXISTS world_access (
      user_id TEXT NOT NULL REFERENCES world_users(id), key TEXT NOT NULL,
      can_write INTEGER NOT NULL, agents INTEGER NOT NULL, PRIMARY KEY (user_id,key)
    );
    CREATE TEMP TABLE IF NOT EXISTS world_logins (
      session_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, digest BLOB UNIQUE NOT NULL, expires INTEGER NOT NULL
    );
  `)
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const result=fn();db.exec('COMMIT');return result}
    catch(error){db.exec('ROLLBACK');throw error}
  }
  function log(actor,identity,action,detail,server,username=identity){
    const {host='',engine='',planet=''}=server??{}
    audit({actor,identity,action,detail,host,engine,planet,username})
  }
  const byId=db.prepare('SELECT id,username,disabled FROM world_users WHERE id=?')
  const byName=db.prepare('SELECT * FROM world_users WHERE username=?')
  const assigned=db.prepare('SELECT key,can_write AS write,agents FROM world_access WHERE user_id=?')
  const access=db.prepare('SELECT can_write AS write,agents FROM world_access WHERE user_id=? AND key=?')
  const deleteAccess=db.prepare('DELETE FROM world_access WHERE user_id=? AND key=?')
  const saveAccess=db.prepare('INSERT OR REPLACE INTO world_access VALUES (?,?,?,?)')
  const kill=db.prepare('DELETE FROM world_logins WHERE user_id=?')
  const credentials=db.prepare(`SELECT u.id,u.username,l.session_id AS sessionId,l.expires FROM world_logins l
    JOIN world_users u ON u.id=l.user_id WHERE l.digest=? AND l.expires>? AND u.disabled=0`)
  const active=db.prepare(`SELECT 1 FROM world_logins l JOIN world_users u ON u.id=l.user_id
    WHERE l.session_id=? AND u.id=? AND u.username=? AND l.expires>? AND u.disabled=0`)
  const authorize=db.prepare(`SELECT a.can_write AS write,a.agents FROM world_logins l
    JOIN world_users u ON u.id=l.user_id JOIN world_access a ON a.user_id=u.id
    WHERE l.session_id=? AND u.id=? AND u.username=? AND l.expires>? AND u.disabled=0 AND a.key=?`)
  let changed=()=>{}
  function resolve(token){
    return validToken(token)?credentials.get(digest(token),Date.now())??null:null
  }
  function valid(principal){
    return !!(principal?.sessionId&&active.get(principal.sessionId,principal.id,principal.username,Date.now()))
  }
  function can(principal,key){
    const server=trusted.get(key)
    if(!server||server.expires<=Date.now()||!principal?.sessionId)return null
    const row=authorize.get(principal.sessionId,principal.id,principal.username,Date.now(),key)
    return row?{write:!!row.write&&server.write===true,agents:!!row.agents&&server.agents===true}:null
  }
  function grants(id,publicProfile=false){
    const result=[]
    for(const row of assigned.all(id)){
      const server=trusted.get(row.key)
      if(!server||server.expires<=Date.now())continue
      const {host,planet,engine}=server
      result.push({serverId:server.id,...(publicProfile?{host,planet,engine}:{}),...fields(row)})
    }
    return result
  }
  function admin(name,msg){
    const {action,id}=msg??{}
    if(action==='users'){
      const rows=db.prepare('SELECT id,username,disabled,password_hash IS NOT NULL AS active FROM world_users ORDER BY username').all()
      return {users:rows.map(row=>({...row,disabled:!!row.disabled,active:!!row.active,grants:grants(row.id)}))}
    }
    const create=action==='createUser'
    const account=create?{id:randomUUID(),username:usernameOf(msg.username)}:typeof id==='string'&&byId.get(id)
    demand(account,'Account unavailable.',404)
    const {username}=account
    const actor=(action,detail,server)=>log('admin',name,action,detail,server,username)
    const reason=create?'':reasonOf(msg.reason)
    if(create||action==='resetUser'){
      demand(!account.disabled,'Enable this account before resetting it.',409)
      const code=secret(),expires=Date.now()+30*60000
      transaction(()=>{
        if(create){
          demand(!byName.get(username),'Username already in use.',409)
          db.prepare('INSERT INTO world_users(id,username) VALUES (?,?)').run(account.id,username)
        }
        db.prepare(`UPDATE world_users SET generation=generation+1,salt=NULL,password_hash=NULL,invite=?,deadline=? WHERE id=?`)
          .run(digest(code),expires,account.id)
        kill.run(account.id)
        actor(create?'user.created':'user.reset',create?username:username+' · '+reason)
      })
      if(!create)changed({id})
      return {username,code,expires}
    }
    if(action==='setDisabled'){
      demand(typeof msg.disabled==='boolean'&&msg.disabled!==!!account.disabled,'Choose a different account status.',409)
      transaction(()=>{
        db.prepare('UPDATE world_users SET disabled=?,generation=generation+1,invite=NULL,deadline=NULL WHERE id=?').run(+msg.disabled,id)
        kill.run(id)
        actor(msg.disabled?'user.disabled':'user.enabled',username+' · '+reason)
      })
      changed({id})
      return {ok:true}
    }
    demand(action==='grantUser'||action==='revokeUser','Unknown account action.')
    const server=[...trusted.values()].find(g=>g.id===msg.serverId&&g.expires>Date.now())
    demand(server,'Server authorization changed. Refresh the dashboard.',409)
    const key=server.key
    const prior=access.get(id,key)
    transaction(()=>{
      if(action==='revokeUser'){
        demand(prior,'The user has no access to this server.',409)
        deleteAccess.run(id,key)
        actor('access.revoked',username+' · '+rights(prior)+' · '+reason+' · grant '+server.id,server)
      }else{
        demand(!account.disabled,'Enable this account before granting access.',409)
        demand(typeof msg.write==='boolean'&&typeof msg.agents==='boolean','Choose both permissions.')
        demand((!msg.write||server.write===true)&&(!msg.agents||server.agents===true),'User access exceeds server permissions.')
        demand(!prior||!!prior.write!==msg.write||!!prior.agents!==msg.agents,'No permission changes.')
        saveAccess.run(id,key,+msg.write,+msg.agents)
        actor(prior?'access.updated':'access.granted',username+' · '+(prior?rights(prior)+' → ':'')+rights(msg)+' · '+reason+' · grant '+server.id,server)
      }
    })
    changed({id,key})
    return {ok:true}
  }
  // Called inside the server transaction. Removing a server permanently clears
  // its user grants, even if that key is approved again at a later date.
  function adjustServer(key,limit){
    const rows=db.prepare(`SELECT u.id,u.username,a.can_write AS write,a.agents FROM world_access a
      JOIN world_users u ON u.id=a.user_id WHERE a.key=?`).all(key)
    const server=trusted.get(key)
    for(const row of rows){
      const next=limit&&{write:!!row.write&&limit.write===true,agents:!!row.agents&&limit.agents===true}
      if(next){
        if(next.write===!!row.write&&next.agents===!!row.agents)continue
        saveAccess.run(row.id,key,+next.write,+next.agents)
      }else deleteAccess.run(row.id,key)
      log('system','registry',next?'access.limited':'access.removed',
        row.username+' · '+rights(row)+(next?' → '+rights(next):'')+' · server authorization changed',server,row.username)
    }
  }

  // Cap expensive work even for unknown names. Use the same password cost for
  // absent, disabled and active accounts. Only successful logins are persisted.
  const attempts=new Map()
  let busy=0
  async function authenticate({action,username:raw,password,code}){
    const username=usernameOf(raw),activate=action==='activate'
    demand(typeof password==='string'&&password.length>=12&&password.length<=128,'Use a password of 12–128 characters.')
    const now=Date.now()
    for(const [name,entry] of attempts)if(entry.until<=now)attempts.delete(name)
    const entry=attempts.get(username)??{until:now+60000,n:0}
    demand(entry.n<10&&busy<3&&attempts.size<1024,'Too many sign-in attempts. Try again shortly.',429)
    entry.n++
    attempts.set(username,entry)
    const start=byName.get(username)
    const salt=(!activate&&start?.salt)||randomBytes(16)
    let hash
    busy++
    try{hash=await derive(password,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024})}
    finally{busy--}
    const token=secret(),expires=Date.now()+lifetime
    // Never issue a session for stale credentials after an asynchronous hash.
    const current=byName.get(username)
    demand(current&&current.generation===start?.generation&&!current.disabled,credentialsError,401)
    const {id}=current
    if(activate)demand(validToken(code)&&current.invite&&current.deadline>Date.now()&&
      timingSafeEqual(current.invite,digest(code)),credentialsError,401)
    else demand(current.password_hash&&timingSafeEqual(current.password_hash,hash),credentialsError,401)
    transaction(()=>{
      if(activate)db.prepare(`UPDATE world_users SET generation=generation+1,salt=?,password_hash=?,invite=NULL,deadline=NULL WHERE id=?`)
        .run(salt,hash,id)
      db.prepare('DELETE FROM world_logins WHERE expires<=?').run(Date.now())
      db.prepare('INSERT INTO world_logins VALUES (?,?,?,?)').run(randomUUID(),id,digest(token),expires)
      log('user',username,activate?'user.activated':'user.login','Signed in')
    })
    attempts.delete(username)
    return {id,username,expires,token,grants:grants(id,true)}
  }
  async function user(msg,token){
    if(msg?.action==='activate'||msg?.action==='login')return authenticate(msg)
    const session=resolve(token)
    demand(session,'Sign in to World Builder.',401)
    const {id,username,expires}=session
    if(msg?.action==='status')return {id,username,expires,grants:grants(id,true)}
    demand(msg?.action==='logout','Unknown account action.')
    transaction(()=>{
      db.prepare('UPDATE world_users SET generation=generation+1 WHERE id=?').run(id)
      kill.run(id)
      log('user',username,'user.logout','Signed out of all sessions')
    })
    changed({id})
    return {ok:true}
  }
  return {admin,user,resolve,valid,can,onChange(fn){changed=fn},dropServer:key=>adjustServer(key,null),
    limitServer:(key,write,agents)=>adjustServer(key,{write,agents})}
}
