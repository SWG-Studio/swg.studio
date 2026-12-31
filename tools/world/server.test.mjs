import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {generateKeyPairSync,sign} from 'node:crypto'
import {once} from 'node:events'
import {WebSocket} from 'ws'
import {createWorldRelay,enrollment,privateProfile} from '../../agent/world.mjs'
import {profile,validate,layer} from './server.mjs'
import {mkdtemp,writeFile,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

const {privateKey,publicKey}=generateKeyPairSync('ed25519')
const key=publicKey.export({type:'spki',format:'der'}).toString('base64')
const grant={key,engine:'core3',planet:'tatooine',host:'private.example.test',private:true,verifiedAt:Date.now(),expires:Date.now()+60000}
test('failed game acknowledgement restores the previous revision', {timeout:20000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'studio-rollback-'))
  const asset='object/static/shared_test.iff',revision='1'.repeat(32)
  const {encode,transact}=layer(dir,{...grant,templates:{[asset]:'object/static/test.iff'}})
  const initial=encode(revision,[{id:2,asset,q:[1,0,0,0],position:[1,2,3]}])
  await writeFile(join(dir,'objects.txt'),initial)
  let confirmed=''
  const poll=setInterval(async()=>{
    const request=await readFile(join(dir,'request.txt'),'utf8').catch(()=>'')
    if(request.includes(revision)&&request!==confirmed){
      await writeFile(join(dir,'receipt.txt'),request)
      confirmed=request
    }
  },50)
  t.after(()=>clearInterval(poll))
  await assert.rejects(transact({type:'save',revision:'2'.repeat(32),objects:[]}),/Stale/)
  await assert.rejects(transact({type:'save',revision,objects:[]}),/Previous revision restored/)
  for(const file of ['objects.txt','previous.txt'])assert.equal(await readFile(join(dir,file),'utf8'),initial)
  assert.equal((await transact({type:'load'})).objects[0].id,2)
})
test('private enrollment fails closed',()=>{
  for(const host of ['swglegends.com','play.swgr.org','restoration.test','swg-nfs.net','foo.cuemu.net','swgemu.com','127.0.0.1','localhost','swg.emu.com','game.galaxiesreborn.com'])
    assert.equal(privateProfile({...grant,host}),false)
  for(const diff of [{private:false},{verifiedAt:undefined},{expires:0},{expires:Date.now()+8*86400000},{engine:'other'},{key:'bad'}])
    assert.equal(enrollment(JSON.stringify([{...grant,...diff}])).size,0)
  assert.equal(enrollment().size,0)
})
test('only approved templates and unique finite transforms',()=>{
  const asset='object/static/shared_test.iff'
  for(const engine of ['bevy','source','core3']){
    const mapping=profile({...grant,engine,templates:{[asset]:engine==='bevy'?'props/test.glb':'object/static/test.iff'}})
    const prop={asset,id:1,q:[1,0,0,0],position:[1,2,3]}
    assert.deepEqual(validate([prop],mapping),[prop])
    for(const invalid of [[prop,prop],[{...prop,asset:'other'}],[{...prop,q:[0,0,0,0]}],[{...prop,position:[Infinity,0,0]}]])
      assert.throws(()=>validate(invalid,mapping))
  }
})
for(const mode of ['accepted','unregistered','wrong engine','invalid proof','read only','no agents','excess rights']){
  test('relay '+mode,{timeout:6000},async t=>{
    const srv=createServer()
    const write=!['read only','excess rights'].includes(mode),agents=mode!=='no agents'
    srv.on('upgrade',createWorldRelay(JSON.stringify([{...grant,write,agents}])))
    srv.listen(0,'127.0.0.1')
    await once(srv,'listening')
    t.after(()=>srv.close())
    const connect=editor=>{
      const ws=new WebSocket('ws://127.0.0.1:'+srv.address().port+'/live/world',{headers:{Host:'world.localhost'},origin:editor?'http://world.localhost':undefined})
      t.after(()=>ws.terminate())
      return ws
    }
    const next=async ws=>JSON.parse((await once(ws,'message'))[0].toString())
    const browser=connect(true)
    const {code}=await next(browser)
    const operator=connect(false)
    const {challenge}=await next(operator)
    const {host,engine,planet}=grant
    const rights=write||mode==='excess rights'
    const payload=JSON.stringify(['swgs-world-v1',mode==='invalid proof'?'old':challenge,code,host,engine,planet,rights,agents])
    const status=next(browser)
    const closed=once(operator,'close')
    operator.send(JSON.stringify({host,engine:mode==='wrong engine'?'source':engine,planet,key:mode==='unregistered'?'unknown':key,code,write:rights,agents,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')}))
    if(['unregistered','invalid proof','wrong engine','excess rights'].includes(mode)){
      assert.equal((await closed)[0],1008)
      return
    }
    assert.equal((await status).type,'verified')
    const ended=once(browser,'close')
    browser.send(JSON.stringify({type:'save',id:1,agent:true}))
    if(mode!=='accepted')return assert.equal((await ended)[0],1008)
    assert.equal((await next(operator)).type,'save')
    operator.send(JSON.stringify({type:'result',id:1,count:3}))
    assert.equal((await next(browser)).count,3)
  })
}
