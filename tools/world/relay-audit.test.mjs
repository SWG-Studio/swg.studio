import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {generateKeyPairSync,sign} from 'node:crypto'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {createWorldRelay,enrollment} from '../../agent/world.mjs'
import {openRegistry} from '../../agent/worldRegistry.mjs'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const revision='a'.repeat(32),nextRevision='b'.repeat(32)
const prop=(id,east=0)=>({id,asset:'object/static/shared_crate.iff',position:[east,2,3],q:[1,0,0,0]})
const send=(ws,msg)=>ws.send(JSON.stringify(msg))
const next=async ws=>JSON.parse((await once(ws,'message'))[0].toString())

async function open(t,write=true,store){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const key=publicKey.export({type:'spki',format:'der'}).toString('base64')
  const host='private.example.test',engine='bevy',planet='tatooine',agents=true
  const grant={key,host,engine,planet,write,agents,private:true,verifiedAt:Date.now(),expires:Date.now()+60000}
  const events=[]
  const registry=store??{
    trusted:new Map(),online:new Set(),
    onRevoke(listener){this.revoke=listener},
    audit(event){events.push(event)}
  }
  const srv=createServer()
  srv.on('upgrade',createWorldRelay('[]',registry))
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>srv.close())
  const connect=editor=>{
    const ws=new WebSocket('ws://127.0.0.1:'+srv.address().port+'/live/world',{
      headers:{Host:'world.localhost'},origin:editor?'http://world.localhost':undefined
    })
    t.after(()=>ws.terminate())
    return ws
  }
  // A dashboard enrollment must become usable without restarting the relay.
  let session
  if(store)session=await store.enroll(grant)
  else registry.trusted.set(key,enrollment(JSON.stringify([grant])).get(key))
  const editor=connect(true)
  if(store){
    await once(editor,'open')
    send(editor,{type:'authenticate',token:session.token})
  }
  const {code}=await next(editor)
  const operator=connect(false)
  const {challenge}=await next(operator)
  const payload=JSON.stringify(['swgs-world-v1',challenge,code,host,engine,planet,write,agents])
  const verified=next(editor),ready=next(operator)
  const signature=sign(null,Buffer.from(payload),privateKey).toString('base64')
  send(operator,{key,host,engine,planet,write,agents,code,signature})
  const {auditing,sessionId}=await verified
  assert.equal((await ready).type,'ready')
  assert.equal(auditing,true)
  assert.ok(sessionId&&sessionId!==code)
  assert.ok(registry.online.has(key))
  async function load(){
    send(editor,{type:'load',id:1})
    assert.equal((await next(operator)).type,'load')
    send(operator,{type:'result',id:1,revision,objects:[prop(1),prop(2)],templates:[prop(1).asset]})
    assert.equal((await next(editor)).revision,revision)
  }
  return {registry,events,editor,operator,key,load,sessionId,privateValues:[code,challenge,key,signature]}
}

test('admin approval and revocation take effect immediately and audit survives reopening',{timeout:6000},async t=>{
  const file=join(await mkdtemp(join(tmpdir(),'swgs-audit-')),'registry.db')
  let proof
  const store=openRegistry(file,'[]',async()=>[[proof]])
  const admin=msg=>store.admin('operator',msg)
  store.enroll=async request=>{
    const pending=await admin({action:'submit',request})
    proof=pending.dnsValue
    await admin({action:'approve',id:pending.id,confirmedPrivate:true,write:true,agents:true})
    const {code}=await admin({action:'createUser',username:'builder'})
    const session=await store.accounts.user({action:'activate',username:'builder',password:'test-only-password',code})
    await admin({action:'grantUser',id:session.id,serverId:store.trusted.get(request.key).id,write:true,agents:true,reason:'Testing'})
    return session
  }
  const {editor,operator,load,sessionId}=await open(t,true,store)
  await load()
  const {servers:[server]}=await admin({action:'status'})
  assert.equal(server.online,true)
  const closed=Promise.all([once(editor,'close'),once(operator,'close')])
  await admin({action:'revoke',id:server.id,reason:'Test completed'})
  await closed
  assert.equal(store.trusted.size,0)
  store.close()
  const db=openRegistry(file,'[]')
  t.after(()=>db.close())
  const {events}=await db.admin('operator',{action:'audit'})
  assert.deepEqual(events.map(e=>e.action),[
    'session.ended','server.revoked','access.removed','load.completed','load.requested','session.started',
    'access.granted','user.activated','user.created','request.approved','request.submitted'
  ])
  assert.equal(events[5].identity,'builder · '+sessionId)
  assert.ok(events[5].detail.includes(server.id))
})

test('relay separates agent drafts from acknowledged user saves and omits private fields',{timeout:6000},async t=>{
  const {events,editor,operator,load,sessionId,privateValues}=await open(t)
  await load()
  const objects=[{...prop(1,100),notes:'sensitive'},prop(3)]
  send(editor,{type:'edit',action:'move_object',agent:true,objects:[prop(1,25),prop(2)]})
  send(editor,{type:'edit',action:'delete_object',agent:false,objects:[prop(1,25)]})
  send(editor,{type:'edit',action:'region',agent:true,objects:[{...prop(2),asset:'sensitive'}]})
  send(editor,{type:'save',id:2,revision,objects})
  assert.equal((await next(operator)).type,'save')
  assert.equal(events.at(-1).action,'save.requested')
  send(operator,{type:'result',id:2,revision:nextRevision,count:2})
  assert.equal((await next(editor)).revision,nextRevision)
  assert.deepEqual(events.map(e=>[e.actor,e.action]),[
    ['system','session.started'],['user','load.requested'],['user','load.completed'],
    ['agent','draft.move_object'],['user','draft.delete_object'],['user','save.requested'],['user','save.completed']
  ])
  assert.deepEqual(events[3].changes,[{before:prop(1),after:prop(1,25)}])
  assert.deepEqual(events[4].changes,[{before:prop(2)}])
  const receipt=events.at(-1)
  assert.deepEqual(receipt.changes,[{before:prop(1),after:prop(1,100)},{before:prop(2)},{after:prop(3)}])
  assert.equal(receipt.previous,revision)
  assert.equal(receipt.revision,nextRevision)
  send(editor,{type:'save',agent:true,id:3,revision:nextRevision,objects:[prop(3)]})
  assert.equal((await next(operator)).agent,true)
  send(operator,{type:'result',id:3,revision:'c'.repeat(32),count:1})
  await next(editor)
  assert.equal(events.at(-1).actor,'agent')
  assert.deepEqual(events.at(-1).changes,[{before:prop(1,100)}])
  assert.ok(events.every(e=>e.identity===sessionId&&e.host==='private.example.test'))
  for(const value of [...privateValues,'sensitive'])assert.ok(!JSON.stringify(events).includes(value))
})

test('revocation disconnects both peers and marks an unacknowledged save uncertain',{timeout:6000},async t=>{
  const {events,editor,operator,registry,key,load}=await open(t)
  await load()
  send(editor,{type:'save',agent:true,id:2,revision,objects:[prop(2)]})
  await next(operator)
  const closed=Promise.all([once(editor,'close'),once(operator,'close')])
  registry.revoke(key)
  registry.trusted.delete(key)
  assert.ok(!registry.online.has(key))
  await closed
  assert.deepEqual(events.slice(-2).map(e=>e.action),['save.uncertain','session.ended'])
  assert.equal(events.at(-2).actor,'agent')
  assert.deepEqual(events.at(-2).changes,[{before:prop(1)}])
  assert.ok(!events.some(e=>e.action==='save.completed'))
})

test('missing and stale revisions never reach the game, failures do not count as saves',{timeout:6000},async t=>{
  const {events,editor,operator,load}=await open(t)
  const save={type:'save',id:2,agent:true,revision,objects:[]}
  send(editor,save)
  assert.match((await next(editor)).error,/revision/)
  await load()
  send(editor,{...save,revision:'sensitive'})
  assert.match((await next(editor)).error,/revision/)
  send(editor,{...save,objects:[prop(1),prop(1)]})
  assert.match((await next(editor)).error,/prop/)
  send(editor,save)
  assert.equal((await next(operator)).type,'save')
  send(operator,{type:'result',id:2,error:'sensitive'})
  await next(editor)
  assert.equal(events.at(-1).action,'save.failed')
  assert.equal(events.filter(e=>e.action==='save.denied').length,3)
  assert.ok(!JSON.stringify(events).includes('sensitive'))
})

test('audit store failure blocks writes before forwarding',{timeout:6000},async t=>{
  const {registry,editor,operator,load}=await open(t)
  await load()
  const record=registry.audit
  registry.audit=event=>{
    if(event.action==='save.requested')throw Error('Storage unavailable')
    record(event)
  }
  const closed=once(operator,'close')
  const messages=[]
  operator.on('message',msg=>messages.push(msg))
  send(editor,{type:'save',id:2,revision,objects:[]})
  await closed
  assert.deepEqual(messages,[])
})

test('read-only session records drafts and rejects writes',{timeout:6000},async t=>{
  const {events,editor,load}=await open(t,false)
  await load()
  send(editor,{type:'edit',action:'undo',agent:false,objects:[prop(1)]})
  send(editor,{type:'save',id:2,revision,objects:[]})
  assert.equal((await once(editor,'close'))[0],1008)
  assert.ok(events.some(e=>e.action==='draft.undo'))
  assert.ok(events.some(e=>e.action==='save.denied'))
})
