import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {createPublicKey,verify} from 'node:crypto'
import {once} from 'node:events'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,writeFile,unlink,rmdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

test('operator submits signed enrollment and only prints a validated challenge',async t=>{
  const server=createServer()
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const cwd=await mkdtemp(join(tmpdir(),'studio-enrollment-'))
  const cli=fileURLToPath(new URL('server.mjs',import.meta.url))
  const run=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{cwd,windowsHide:true})
  const host='dev.example.test',engine='source',planet='naboo'
  await run('init',engine,host,planet)
  const folder=join(cwd,'studio-world')
  t.after(async()=>{
    for(const name of ['identity.pem','config.json','objects.txt'])await unlink(join(folder,name))
    await rmdir(folder)
    await rmdir(cwd)
  })
  const studio='http://world.localhost:'+server.address().port
  const config={host,engine,planet,studio,templates:{'object/static/shared_test.iff':'object/static/test.iff'}}
  await writeFile(join(folder,'config.json'),JSON.stringify(config))
  const offline=JSON.parse((await run('enrollment')).stdout)
  const dnsName='_swgs.'+host,dnsValue='swgs='+'f'.repeat(64)
  const result={id:'test-123',dnsName,dnsValue,expires:Date.now()+3600000}
  const received=[]
  let status=201,data=result
  server.on('request',async(req,res)=>{
    let body=''
    for await(const chunk of req)body+=chunk
    received.push({path:req.url,method:req.method,host:req.headers.host,body})
    res.writeHead(status,{'Content-Type':'application/json',Location:'/redirect'}).end(JSON.stringify(data))
  })
  const {stdout}=await run('request')
  assert.ok(stdout.includes(dnsName)&&stdout.includes(dnsValue)&&stdout.includes(result.id))
  assert.equal(received.length,1)
  const request=received[0]
  assert.equal(request.path,'/live/world-request')
  assert.equal(request.method,'POST')
  assert.equal(request.host,new URL(studio).host)
  const {signature,at,...submitted}=JSON.parse(request.body)
  assert.deepEqual(submitted,offline)
  assert.deepEqual(Object.keys(submitted).sort(),['engine','host','key','planet'])
  assert.ok(Math.abs(Date.now()-at)<60000)
  const key=createPublicKey({key:Buffer.from(offline.key,'base64'),type:'spki',format:'der'})
  const payload=JSON.stringify(['swgs-request-v1',studio,host,engine,planet,offline.key,at])
  assert.ok(verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')))
  status=307
  data={error:'untrusted response'}
  await assert.rejects(run('request'),e=>e.stderr.includes('HTTP 307')&&!e.stderr.includes(data.error))
  assert.equal(received.length,2)
  status=200
  data={...result,dnsName:'unrelated.test'}
  await assert.rejects(run('request'),e=>!e.stdout&&e.stderr.includes('Invalid enrollment challenge'))
  await writeFile(join(folder,'config.json'),JSON.stringify({...config,studio:studio+'/path'}))
  await assert.rejects(run('request'),/trusted HTTPS World Builder origin/)
  assert.equal(received.length,3)
})
