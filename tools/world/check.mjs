// Run against a local Studio image with a simulated game receipt. No real realm.
import {chromium} from 'playwright'
import {execFileSync,spawn} from 'node:child_process'
import {createHash,randomBytes} from 'node:crypto'
import {request} from 'node:http'
import {existsSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

const cwd=mkdtempSync(resolve(tmpdir(),'studio-check-'))
const cli=resolve('tools/world/server.mjs')
const run=(...args)=>execFileSync(process.execPath,[cli,...args],{cwd,encoding:'utf8'})
run('init','core3','private.example.test','tatooine')
const path=name=>resolve(cwd,'studio-world',name)
const read=name=>readFileSync(path(name),'utf8')
const asset='object/static/shared_test.iff'
const studio='http://world.localhost:18095'
writeFileSync(path('config.json'),JSON.stringify({...JSON.parse(read('config.json')),studio,templates:{[asset]:'object/static/test.iff'}}))
const grant={...JSON.parse(run('enrollment')),verifiedAt:Date.now(),private:true,write:true,agents:true,expires:Date.now()+120000}
// SWG_CHECK_ADMIN=1 also exercises the registry with a one-use admin identity.
// Keep the bearer out of Docker's arguments, browser, logs and fixture files.
const checkAdmin=process.env.SWG_CHECK_ADMIN==='1'
const bearer=randomBytes(32).toString('hex')
const adminHost='admin.localhost:18095',origin='http://'+adminHost
const adminEnv=checkAdmin?['-e','SWG_ADMIN_ORIGIN='+origin,'-e',
  'SWG_WORLD_ADMINS='+JSON.stringify({tester:createHash('sha256').update(bearer).digest('hex')})]:[]
async function admin(action,params={}){
  const body=JSON.stringify({action,...params})
  const res=await new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:18095,path:'/live/admin',method:'POST',
      signal:AbortSignal.timeout(10000),
      headers:{Host:adminHost,Origin:origin,Authorization:'Bearer '+bearer,
        'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},resolve)
    req.once('error',reject)
    req.end(body)
  })
  let result=''
  for await(const chunk of res)result+=chunk
  assert.equal(res.statusCode,200,'Admin '+action+' failed')
  return JSON.parse(result)
}
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim()
const id=docker('run','--rm','-d','-p','127.0.0.1:18095:8080',...adminEnv,'-e','SWG_WORLD_TRUST='+JSON.stringify([grant]),process.argv[2]||'swg-studio:archive-check')
let browser,operator
const poll=setInterval(()=>{
  if(existsSync(path('request.txt')))writeFileSync(path('receipt.txt'),read('request.txt'))
},50)
try{
  browser=await chromium.launch({channel:existsSync(chromium.executablePath())?'chromium':process.platform==='win32'?'msedge':'chrome'})
  const page=await browser.newPage()
  await delay(1800)
  await page.goto(studio)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await click('Connect Agent')
  await page.waitForFunction(()=>document.querySelector('[aria-label="Agent link"]')?.value)
  await click('Close')
  const invoke=(name,args={})=>page.evaluate(async({name,args})=>{
    const link=document.querySelector('[aria-label="Agent link"]').value
    const res=await fetch(link+'/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(args)})
    const data=await res.json()
    if(!res.ok)throw Error(data.error)
    return data
  },{name,args})
  async function pair(flags){
    await invoke('connect_server')
    const code=await page.locator('.server-panel code').innerText()
    assert.ok(!JSON.stringify(await invoke('server_status')).includes(code))
    operator=spawn(process.execPath,[cli,'pair',...flags],{cwd,stdio:['pipe','pipe','inherit']})
    operator.stdout.on('data',chunk=>{
      if(chunk.toString().includes('Paste the code'))operator.stdin.end(code+'\n')
    })
    await page.getByText('Load server objects',{exact:true}).waitFor({timeout:12000})
  }
  await pair(['--write','--agents','--editor=builder'])
  const {revision}=await invoke('load_server')
  const placed=await invoke('place_template',{path:asset,position:[2,3,4]})
  await invoke('move_object',{id:placed.id,position:[9,8,7]})
  await assert.rejects(invoke('save_server',{revision:'0'.repeat(32)}),/revision/)
  assert.equal((await invoke('save_server',{revision})).count,1)
  assert.match(read('objects.txt'),/ 9 8 7 /)
  assert.equal((await invoke('load_server',{replace:true})).count,1)
  await invoke('disconnect_server')
  await delay(500)
  await pair([])
  await assert.rejects(invoke('load_server',{replace:true}),/disabled|access/)
  page.once('dialog',d=>d.accept())
  await click('Load server objects')
  await page.getByText(/In sync/).waitFor()
  assert.ok(await page.getByRole('button',{name:'Save to server'}).isDisabled())
  await assert.rejects(invoke('get_scene'),/disabled/)
  if(checkAdmin){
    const {events}=await admin('audit')
    const moved=events.find(e=>e.action==='draft.move_object'&&e.actor==='agent')
    const saved=events.find(e=>e.action==='save.completed'&&e.actor==='agent')
    assert.ok(moved&&saved,'Expected both agent draft and acknowledged save events')
    assert.equal(moved.identity,saved.identity)
    assert.match(saved.identity,/^builder · /)
    assert.deepEqual(moved.changes[0].before.position,[2,3,4])
    assert.deepEqual(moved.changes[0].after.position,[9,8,7])
    assert.deepEqual(saved.changes[0].after,moved.changes[0].after)
    assert.ok(events.some(e=>e.action==='load.completed'&&e.actor==='user'&&e.identity!==saved.identity))
    const {servers}=await admin('status')
    const active=servers.find(server=>server.key===grant.key)
    assert.ok(active?.online,'Expected a verified active server')
    await admin('revoke',{id:active.id,reason:'test'})
    await page.getByRole('button',{name:'Request pairing',exact:true}).waitFor({timeout:5000})
    assert.equal((await invoke('server_status')).state,'disconnected')
    assert.equal((await admin('status')).servers.length,0)
    console.log('Verified draft and save audit attribution and immediate session revocation.')
  }else await click('Disconnect')
  console.log('Verified browser, agent, relay, CLI, layer round trip and read-only access.')
}finally{
  clearInterval(poll)
  operator?.kill()
  await browser?.close()
  docker('stop',id)
}
