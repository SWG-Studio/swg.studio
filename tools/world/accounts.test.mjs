import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes,generateKeyPairSync} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync} from 'node:fs'
import {createAccounts} from '../../agent/worldAccounts.mjs'
import {openRegistry} from '../../agent/worldRegistry.mjs'

const password=randomBytes(24).toString('hex')
function setup(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const server={id:'one',key:'realm-a',host:'test.example.test',engine:'core3',planet:'tatooine',
    write:true,agents:true,expires:Date.now()+600000}
  const other={...server,id:'two',key:'realm-b',host:'other.example.test',write:false}
  const trusted=new Map([[server.key,server],[other.key,other]])
  const audit=[],changes=[]
  const accounts=createAccounts({db,trusted,audit:e=>audit.push(e)})
  accounts.onChange(e=>changes.push(e))
  const admin=(action,data={})=>accounts.admin('reviewer',{action,reason:'Operator review',...data})
  const create=username=>admin('createUser',{username})
  const activate=({username,code},pw=password)=>accounts.user({action:'activate',username,code,password:pw})
  const login=(username,pw=password)=>accounts.user({action:'login',username,password:pw})
  const grant=(id,write=false,agents=false,serverId='one')=>admin('grantUser',{id,write,agents,serverId})
  return {db,accounts,audit,changes,admin,create,activate,login,grant,server,other}
}

test('individual logins, single-use codes, unique names and nonsecret audit entries',async t=>{
  const {accounts,admin,create,activate,login,db,audit}=setup(t)
  assert.throws(()=>create('a bad name'))
  const invite=create('Alex')
  assert.equal(invite.username,'alex')
  assert.throws(()=>create('ALEX'),/in use/)
  await assert.rejects(activate(invite,'short'),/password/)
  const [one,two]=await Promise.allSettled([activate(invite),activate(invite)])
  assert.equal([one,two].filter(r=>r.status==='fulfilled').length,1)
  const signedIn=[one,two].find(r=>r.status==='fulfilled').value
  const principal=accounts.resolve(signedIn.token)
  assert.ok(accounts.valid(principal))
  assert.equal(accounts.resolve(principal.sessionId),null)
  assert.equal(principal.id,signedIn.id)
  await assert.rejects(login('alex',password+'wrong'),{status:401})
  await assert.rejects(login('unknown'),{status:401})
  const next=await login('ALEX')
  assert.ok(signedIn.token!==next.token)
  assert.deepEqual((await accounts.user({action:'status'},next.token)).grants,[])
  assert.equal(admin('users').users[0].active,true)
  assert.ok(audit.some(e=>e.actor==='user'&&e.identity==='alex'&&e.action==='user.login'))
  const serialized=JSON.stringify([audit,admin('users'),db.prepare('SELECT * FROM world_users').all(),db.prepare('SELECT * FROM world_logins').all()])
  for(const privateValue of [invite.code,next.token,signedIn.token,password])assert.ok(!serialized.includes(privateValue))
  await accounts.user({action:'logout'},signedIn.token)
  assert.equal(accounts.resolve(next.token),null)
  assert.equal(accounts.valid(principal),false)
  await assert.rejects(accounts.user({action:'status'},next.token),{status:401})
})

test('grants are private, bounded by server permissions and invalidated immediately',async t=>{
  const {accounts,admin,create,activate,grant,changes,server,other,audit}=setup(t)
  const first=create('alex')
  const id=admin('users').users[0].id
  grant(id,true,true)
  const alex=await activate(first)
  const user=accounts.resolve(alex.token)
  const second=accounts.resolve((await activate(create('bea'))).token)
  assert.deepEqual(alex.grants,[{serverId:'one',host:server.host,planet:server.planet,engine:server.engine,write:true,agents:true}])
  assert.equal(accounts.can(second,server.key),null)
  assert.equal(accounts.can({...user,id:second.id},server.key),null)
  assert.equal(accounts.can(user,other.key),null)
  assert.deepEqual(accounts.can(user,server.key),{write:true,agents:true})
  assert.throws(()=>grant(id,true,false,'two'),/exceeds/)
  assert.throws(()=>grant(id,true,false,'unknown'),{status:409})
  grant(id,false,true,'two')
  grant(id,false,false)
  assert.deepEqual(changes.at(-1),{id,key:server.key})
  assert.deepEqual(accounts.can(user,server.key),{write:false,agents:false})
  admin('revokeUser',{id,serverId:server.id})
  assert.equal(accounts.can(user,server.key),null)
  assert.deepEqual(accounts.can(user,other.key),{write:false,agents:true})
  assert.ok(audit.some(e=>e.actor==='admin'&&e.identity==='reviewer'&&e.username==='alex'&&e.action==='access.revoked'&&e.host===server.host))
  accounts.limitServer(other.key,false,false)
  assert.deepEqual(accounts.can(user,other.key),{write:false,agents:false})
  accounts.dropServer(other.key)
  assert.equal(accounts.can(user,other.key),null)
  assert.ok(accounts.valid(user))
  grant(id)
  server.expires=0
  assert.equal(accounts.can(user,server.key),null)
  assert.deepEqual((await accounts.user({action:'status'},alex.token)).grants,[])
})

test('disable, reset, session expiry and activation expiry reject old credentials',async t=>{
  const {accounts,admin,create,activate,login,grant,changes,db,server}=setup(t)
  const alex=await activate(create('alex'))
  const id=alex.id
  grant(id,true,true)
  const principal=accounts.resolve(alex.token)
  const pending=login('alex')
  admin('setDisabled',{id,disabled:true})
  await assert.rejects(pending,{status:401})
  assert.deepEqual(changes.at(-1),{id})
  assert.equal(accounts.valid(principal),false)
  assert.equal(accounts.can(principal,server.key),null)
  await assert.rejects(login('alex'),{status:401})
  admin('revokeUser',{id,serverId:server.id})
  admin('setDisabled',{id,disabled:false})
  const before=await login('alex')
  const old=admin('resetUser',{id})
  assert.equal(accounts.resolve(before.token),null)
  await assert.rejects(login('alex'),{status:401})
  const fresh=admin('resetUser',{id})
  await assert.rejects(activate(old),{status:401})
  const newPassword=randomBytes(24).toString('hex')
  const signedIn=await activate(fresh,newPassword)
  await assert.rejects(login('alex'),{status:401})
  const current=accounts.resolve(signedIn.token)
  db.exec('UPDATE world_logins SET expires=0')
  assert.equal(accounts.valid(current),false)
  assert.equal(accounts.resolve(signedIn.token),null)
  const expired=create('bea')
  db.exec('UPDATE world_users SET deadline=0')
  await assert.rejects(activate(expired),{status:401})
})

test('registry persists account grants, drops sessions on restart and never restores revoked rights',async t=>{
  const path=join(mkdtempSync(join(tmpdir(),'swgs-accounts-')),'registry.sqlite')
  const key=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64')
  const profile={key,host:'sandbox.example.test',planet:'tatooine',engine:'core3'}
  const seed=JSON.stringify([{...profile,verifiedAt:Date.now(),expires:Date.now()+60000,private:true,write:true,agents:true}])
  let proof
  let registry=openRegistry(path,seed)
  t.after(()=>registry.close())
  const admin=(action,data={})=>registry.admin('reviewer',{action,reason:'Operator review',...data})
  const {username,code}=await admin('createUser',{username:'alex'})
  const {id,token}=await registry.accounts.user({action:'activate',username,code,password})
  const serverId=registry.trusted.get(key).id
  await admin('grantUser',{id,serverId,write:true,agents:true})
  registry.close()
  registry=openRegistry(path,seed,async()=>[[proof]])
  assert.equal(registry.accounts.resolve(token),null)
  const before=await registry.accounts.user({action:'login',username,password})
  const principal=registry.accounts.resolve(before.token)
  assert.deepEqual(registry.accounts.can(principal,key),{write:true,agents:true})
  await admin('permissions',{id:serverId,write:false,agents:true})
  await admin('permissions',{id:registry.trusted.get(key).id,write:true,agents:true})
  assert.deepEqual(registry.accounts.can(principal,key),{write:false,agents:true})
  await admin('revoke',{id:registry.trusted.get(key).id})
  const pending=await admin('submit',{request:profile})
  proof=pending.dnsValue
  await admin('approve',{id:pending.id,confirmedPrivate:true,write:true,agents:true})
  assert.equal(registry.accounts.can(principal,key),null)
  const history=await admin('audit',{username:'Alex'})
  assert.deepEqual(history.events.map(e=>e.action),[
    'access.removed','access.limited','user.login','access.granted','user.activated','user.created'
  ])
})
