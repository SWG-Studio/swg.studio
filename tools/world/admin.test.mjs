import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes,createHash,sign} from 'node:crypto'
import {createServer,request} from 'node:http'
import {once} from 'node:events'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createWorldAdmin} from '../../agent/worldAdmin.mjs'
import {openRegistry} from '../../agent/worldRegistry.mjs'

const path=()=>join(mkdtempSync(join(tmpdir(),'swgs-dashboard-')),'test.sqlite')
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const key=publicKey.export({format:'der',type:'spki'}).toString('base64')
const info={host:'dev.example.test',engine:'core3',planet:'tatooine',key}
const admin='https://admin.example.test',world='https://world.example.test'
const digest=token=>createHash('sha256').update(token).digest('hex')
const token=randomBytes(32).toString('hex')
const env={SWG_WORLD_ADMINS:JSON.stringify({reviewer:digest(token)}),SWG_ADMIN_ORIGIN:admin}
function signed(at=Date.now()){
  const challenge=JSON.stringify(['swgs-request-v1',world,info.host,info.engine,info.planet,key,at])
  return {...info,at,signature:sign(null,Buffer.from(challenge),privateKey).toString('base64')}
}
async function endpoint(t,settings,lookup){
  const handler=createWorldAdmin(settings,lookup)
  const srv=createServer((req,res)=>{if(!handler.http(req,res))res.writeHead(404).end()})
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>{srv.close();handler.registry?.close()})
  const post=(payload,expected=200,operator=false,overrides={})=>new Promise((resolve,reject)=>{
    const headers={Host:new URL(operator?world:admin).host,'Content-Type':'application/json','X-Forwarded-Proto':'https',
      ...(!operator?{Origin:admin,Authorization:'Bearer '+token}:{}),...overrides}
    const req=request({host:'127.0.0.1',port:srv.address().port,path:operator?'/live/world-request':'/live/admin',
      method:'POST',headers},async res=>{
      try{
        assert.equal(res.headers['access-control-allow-origin'],undefined)
        assert.equal(res.headers['cache-control'],'no-store')
        let data=''
        for await(const chunk of res)data+=chunk
        assert.equal(res.statusCode,expected)
        resolve(JSON.parse(data))
      }catch(error){reject(error)}
    })
    req.on('error',reject)
    req.end(JSON.stringify(payload))
  })
  return post
}

test('admin is opt in, token and origin protected, no authority from the editor',async t=>{
  const status={action:'status'}
  const disabled=await endpoint(t,{})
  await disabled(status,503)
  assert.throws(()=>createWorldAdmin({...env,SWG_ADMIN_ORIGIN:'http://admin.example.test'}))
  assert.throws(()=>createWorldAdmin({...env,SWG_WORLD_ADMINS:'{}'}))
  const post=await endpoint(t,{...env,SWG_WORLD_DB:path()})
  await post(status,401,false,{Authorization:'Bearer wrong'})
  await post(status,403,false,{Origin:world})
  await post(status,403,false,{Host:'world.example.test'})
  await post(status,403,false,{'X-Forwarded-Proto':'http'})
  await post(signed(),403,true,{Origin:world})
  assert.deepEqual(await post(status),{admin:'reviewer',servers:[],requests:[]})
})

test('signed request, DNS approval, revocation, denial and actor history',async t=>{
  let answer=''
  const post=await endpoint(t,{...env,SWG_WORLD_DB:path()},async name=>{
    assert.equal(name,'_swgs.dev.example.test')
    return [[answer.slice(0,4),answer.slice(4)]]
  })
  const raw=signed()
  await post({...raw,planet:'naboo'},403,true)
  await post(signed(Date.now()-400000),400,true)
  await post({...raw,host:'play.swglegends.com'},400,true)
  const {id,dnsValue}=await post(raw,200,true)
  await post(raw,409,true)
  const approve={action:'approve',id,confirmedPrivate:true,write:true,agents:false}
  await post({...approve,confirmedPrivate:false},400)
  await post(approve,409)
  answer=dnsValue
  await post(approve)
  const {servers,requests}=await post({action:'status'})
  assert.equal(requests.length,0)
  assert.equal(servers.length,1)
  assert.equal(servers[0].agents,false)
  assert.equal(servers[0].write,true)
  const edit={action:'permissions',id:servers[0].id,write:false,agents:true,reason:'Read-only agent review'}
  await post(edit)
  await post(edit,409)
  const changed=(await post({action:'status'})).servers[0]
  assert.equal(changed.write,false)
  assert.equal(changed.agents,true)
  assert.equal(changed.expires,servers[0].expires)
  await post({action:'revoke',id:changed.id,reason:''},400)
  await post({action:'revoke',id:changed.id,reason:'Realm retired'})
  await post(raw,409,true)
  const renewed=await post({action:'submit',request:info})
  assert.notEqual(renewed.dnsValue,dnsValue)
  await post({...approve,id:renewed.id},409)
  await post({action:'deny',id:renewed.id,reason:'Private deployment unconfirmed'})
  const {events}=await post({action:'audit',actor:'admin',host:info.host})
  assert.deepEqual(events.map(e=>e.action),['request.denied','request.submitted','server.revoked','server.permissions','request.approved'])
  assert.ok(events.every(e=>e.identity==='reviewer'))
  assert.equal((await post({action:'audit',before:events.at(-1).id})).events[0].actor,'user')
  for(const secret of [token,dnsValue,raw.signature,key])assert.ok(!JSON.stringify(events).includes(secret))
})

test('a denial during a pending DNS lookup wins',async t=>{
  let answer
  const registry=openRegistry(path(),undefined,()=>new Promise(resolve=>{answer=resolve}))
  t.after(()=>registry.close())
  const {id,dnsValue}=await registry.admin('first',{action:'submit',request:info})
  const approving=registry.admin('first',{action:'approve',id,confirmedPrivate:true})
  await registry.admin('second',{action:'deny',id,reason:'Invalid evidence'})
  answer([[dnsValue]])
  await assert.rejects(approving,/already changed/)
  assert.equal(registry.trusted.size,0)
})

test('legacy seeds cannot restore a revoked server and audit pages persist',async t=>{
  const file=path()
  const seed=JSON.stringify([{...info,private:true,verifiedAt:Date.now(),expires:Date.now()+60000}])
  const original=openRegistry(file,seed)
  const {servers}=await original.admin('reviewer',{action:'status'})
  await original.admin('reviewer',{action:'revoke',id:servers[0].id,reason:'Expired authorization'})
  for(let n=0;n<41;n++)original.audit({...info,actor:'system',identity:'test',action:'test',detail:String(n)})
  original.close()
  const reopened=openRegistry(file,seed)
  t.after(()=>reopened.close())
  assert.equal(reopened.trusted.size,0)
  const {events,more}=await reopened.admin('reviewer',{action:'audit'})
  assert.equal(events.length,40)
  assert.ok(more)
  const last=await reopened.admin('reviewer',{action:'audit',before:events.at(-1).id})
  assert.equal(last.more,false)
  assert.deepEqual(last.events.map(e=>e.action),['test','server.revoked','server.imported'])
})
