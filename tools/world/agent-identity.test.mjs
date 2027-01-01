import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createRelay} from '../../agent/relay.mjs'

test('a command receipt binds one delivered tool call to its user session and private invite',async t=>{
  const first={id:'one',sessionId:'session-one'},other={id:'two',sessionId:'session-two'}
  let valid=true
  const relay=createRelay({administration:{registry:{accounts:{valid:()=>valid}},openAgent:()=>first}})
  const srv=createServer(relay)
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>srv.close())
  const root='http://127.0.0.1:'+srv.address().port+'/agent/editor/'
  const headers={Authorization:'Bearer '+randomBytes(32).toString('hex'),'X-Studio-Workspace':'world'}
  const post=async(action,data={})=>{
    const res=await fetch(root+action,{method:'POST',headers,body:JSON.stringify(data)})
    assert.equal(res.status,200)
    return res.json()
  }
  const {key,session,inviteId}=await post('open',{account:'fixture'})
  assert.ok(inviteId&&inviteId!==session&&inviteId!==key)
  headers['X-Studio-Session']=session
  const reply=relay.send(key,'move_object',{})
  const {command}=await post('poll')
  assert.ok(command.id)
  headers['X-Studio-Command']=command.id
  await post('result',{result:{ok:true}})
  await reply
  assert.equal(relay.claimCommand(other,command.id,'move_object'),undefined)
  assert.equal(relay.claimCommand(first,command.id,'save_server'),undefined)
  assert.equal(relay.claimCommand(first,command.id,'move_object'),inviteId)
  assert.equal(relay.claimCommand(first,command.id,'move_object'),undefined)
  const second=relay.send(key,'save_server',{})
  const {command:save}=await post('poll')
  valid=false
  assert.equal(relay.claimCommand(first,save.id,'save_server'),undefined)
  assert.throws(()=>relay.send(key,'load_server',{}),{status:401})
  const stopped=assert.rejects(second)
  await post('close')
  await stopped
})
