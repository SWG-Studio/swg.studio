// Run from the private game server's working directory, never on the hosted SWG Tools site.
import {readFile,writeFile,rename,mkdir,open,unlink} from 'node:fs/promises'
import {randomBytes,generateKeyPairSync,createPublicKey,sign} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {request as http} from 'node:http'
import {request as https} from 'node:https'
import {WebSocket} from 'ws'
import {privateProfile} from '../../agent/world.mjs'

const nonce=()=>randomBytes(16).toString('hex')
const shared=/^object\/(?:[a-z0-9_-]+\/)+shared_[a-z0-9_-]+\.iff$/
const internal=/^object\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+\.iff$/
const scene=/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.glb$/
const demand=(ok,error)=>{if(!ok)throw Error(error)}

export function profile(config){
  demand(privateProfile(config),'Only approved private development realms are supported.')
  const entries=Object.entries(config.templates)
  demand(entries.length>0&&entries.length<=512,'Configure a private prop allowlist first.')
  const mapping=new Map()
  for(const [asset,name] of entries){
    demand(asset.length<=200&&shared.test(asset)&&typeof name==='string'&&name.length<=200&&
      (config.engine==='bevy'?scene:internal).test(name),'Invalid template mapping.')
    mapping.set(asset,name)
  }
  return mapping
}
export function validate(objects,mapping){
  demand(Array.isArray(objects)&&objects.length<=500,'The live layer supports up to 500 props.')
  const ids=new Set()
  return objects.map(o=>{
    demand(Number.isInteger(o.id)&&o.id>0&&o.id<2147483647&&!ids.has(o.id),'Invalid or duplicate prop ID.')
    ids.add(o.id)
    demand(mapping.has(o.asset),'Object template was not approved by the server operator.')
    demand(Array.isArray(o.position)&&o.position.length===3&&o.position.every(n=>Number.isFinite(n)&&Math.abs(n)<=8192),'Invalid position.')
    demand(Array.isArray(o.q)&&o.q.length===4&&o.q.every(Number.isFinite)&&Math.abs(Math.hypot(...o.q)-1)<.001,'Invalid orientation.')
    return {id:o.id,asset:o.asset,position:o.position,q:o.q}
  })
}
export function layer(folder,config){
  const mapping=profile(config)
  const file=name=>resolve(folder,name)
  async function atomic(name,text){
    const temp=file(name+'.'+nonce())
    await writeFile(temp,text,{flag:'wx',mode:0o600})
    // Windows can temporarily block replacement while the engine reads the old file.
    for(let attempt=0;;attempt++){
      try{await rename(temp,file(name));return}
      catch(error){
        if(process.platform!=='win32'||attempt>=6||!['EPERM','EACCES','EBUSY'].includes(error.code)){
          await unlink(temp).catch(()=>{})
          throw error
        }
        await delay(25)
      }
    }
  }
  const prefix=config.engine+' '+config.planet+' '
  function encode(rev,objects){
    return [prefix+rev,...validate(objects,mapping).map(o=>[o.id,o.asset,mapping.get(o.asset),...o.position,...o.q].join(' '))].join('\n')+'\n'
  }
  async function read(){
    const raw=await readFile(file('objects.txt'),'utf8')
    const [head,...lines]=raw.trimEnd().split(/\r?\n/)
    const revision=head.slice(prefix.length)
    demand(head.startsWith(prefix)&&/^[0-9a-f]{32}$/.test(revision),'Wrong engine, planet or layer revision.')
    const objects=validate(lines.map(line=>{
      const [id,asset,name,...values]=line.split(' ')
      demand(name===mapping.get(asset)&&values.length===7,'Prop mapping or row mismatch.')
      return {id:Number(id),asset,position:values.slice(0,3).map(Number),q:values.slice(3).map(Number)}
    }),mapping)
    return {revision,objects,raw}
  }
  async function sync(revision){
    const proof=prefix+revision+' '+nonce()
    await atomic('request.txt',proof+'\n')
    for(let i=0;i<60;i++){
      await delay(150)
      const result=await readFile(file('receipt.txt'),'utf8').catch(()=>'')
      if(result.trim()===proof)return
    }
    throw Error('The running game add-on did not confirm this revision.')
  }
  async function transact(msg){
    const lock=await open(file('editing.lock'),'wx',0o600)
    try{
      const current=await read()
      await sync(current.revision)
      if(msg.type==='load')return {revision:current.revision,objects:current.objects,templates:[...mapping.keys()]}
      demand(msg.type==='save'&&msg.revision===current.revision,'Stale world revision. Reload before editing.')
      const revision=nonce(),next=encode(revision,msg.objects)
      demand((await read()).raw===current.raw,'The layer changed during this save.')
      await atomic('previous.txt',current.raw)
      await atomic('objects.txt',next)
      try{await sync(revision)}
      catch{
        if((await read()).raw!==next)throw Error('World changed externally. Check the server before retrying.')
        await atomic('objects.txt',current.raw)
        try{await sync(current.revision)}catch{throw Error('Game status uncertain. Prior file restored. Verify the server before retrying.')}
        throw Error('Save rejected. Previous revision restored.')
      }
      return {revision,count:msg.objects.length}
    }finally{await lock.close();await unlink(file('editing.lock'))}
  }
  return {transact,encode}
}

async function requestEnrollment(url,info,privateKey){
  const {host,engine,planet,key}=info,at=Date.now()
  const payload=JSON.stringify(['swgs-request-v1',url.origin,host,engine,planet,key,at])
  const signature=sign(null,Buffer.from(payload),privateKey).toString('base64')
  const body=JSON.stringify({...info,at,signature})
  // Native requests never follow redirects. Keep the signed origin and Host
  // identical even on systems where world.localhost does not resolve.
  const send=url.protocol==='https:'?https:http
  let response
  try{
    response=await new Promise((resolve,reject)=>{
      const req=send({
        hostname:url.hostname==='world.localhost'?'127.0.0.1':url.hostname,
        port:url.port,method:'POST',path:'/live/world-request',signal:AbortSignal.timeout(10000),
        headers:{Host:url.host,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}
      },resolve)
      req.once('error',reject)
      req.end(body)
    })
  }catch{throw Error('Unable to reach the configured SWG Tools site. Check the origin and TLS settings.')}
  const status=response.statusCode
  if(status<200||status>=300){
    response.destroy()
    throw Error('SWG Tools declined enrollment (HTTP '+status+'). Check with the SWG Tools administrator.')
  }
  let result
  try{
    let text=''
    for await(const chunk of response){
      text+=chunk
      if(text.length>4096)throw Error()
    }
    result=JSON.parse(text)
  }catch{throw Error('Invalid enrollment response from SWG Tools.')}
  const {id,dnsName,dnsValue,expires}=result??{}
  demand(typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)&&dnsName==='_swgs.'+host&&
    typeof dnsValue==='string'&&/^swgs=[a-f0-9]{64}$/.test(dnsValue)&&
    Number.isSafeInteger(expires)&&expires>Date.now()&&expires<=8640000000000000,'Invalid enrollment challenge from SWG Tools.')
  console.log('Request',id,'is pending administrator approval.')
  console.log('Publish a DNS TXT record at',dnsName,'with value',dnsValue)
  console.log('Ask the administrator to verify it before',new Date(expires).toISOString())
}

async function run(){
  const [action,engine,host,planet]=process.argv.slice(2)
  const folder=resolve('studio-world')
  const file=name=>resolve(folder,name)
  if(action==='init'){
    demand(privateProfile({engine,host,planet}),'Use init core3|source|bevy private.example.test tatooine')
    await mkdir(folder,{mode:0o700})
    const {privateKey}=generateKeyPairSync('ed25519')
    await writeFile(file('identity.pem'),privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600,flag:'wx'})
    await writeFile(file('config.json'),JSON.stringify({engine,host,planet,studio:'',templates:{}},null,2),{flag:'wx'})
    await writeFile(file('objects.txt'),engine+' '+planet+' '+nonce()+'\n',{flag:'wx'})
    console.log('Configure studio-world/config.json, then run request for dashboard approval or enrollment for offline review. Keep identity.pem private.')
    return
  }
  const config=JSON.parse(await readFile(file('config.json'),'utf8'))
  const privateKey=await readFile(file('identity.pem'))
  const key=createPublicKey(privateKey).export({type:'spki',format:'der'}).toString('base64')
  const controller=layer(folder,config)
  const info={host:config.host,engine:config.engine,planet:config.planet,key}
  if(action==='enrollment'){
    console.log(JSON.stringify(info,null,2))
    return
  }
  demand(action==='pair'||action==='request','Use init, request, enrollment or pair.')
  const url=new URL(config.studio)
  demand(url.hostname.startsWith('world.')&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash&&
    (url.protocol==='https:'&&url.hostname!=='world.localhost'||url.hostname==='world.localhost'&&url.protocol==='http:'),'Configure a trusted HTTPS World Builder origin.')
  if(action==='request')return requestEnrollment(url,info,privateKey)
  url.protocol=url.protocol==='http:'?'ws:':'wss:'
  url.pathname='/live/world'
  let write=process.argv.includes('--write'),agents=process.argv.includes('--agents')
  const editor=process.argv.find(arg=>arg.startsWith('--editor='))?.slice(9)
  demand(editor===undefined||/^[a-zA-Z0-9_.-]{1,24}$/.test(editor),'Use --editor=alias with a short non-secret editor name.')
  console.log('Pairing',info.host,info.engine,info.planet,'with',url.host,write?'READ/WRITE':'READ ONLY',agents?'AGENTS ENABLED':'NO AGENTS')
  const {createInterface}=await import('node:readline/promises')
  const prompt=createInterface({input:process.stdin,output:process.stdout})
  const code=(await prompt.question('Paste the code from the trusted editor to approve this session: ')).trim()
  prompt.close()
  demand(/^[\w-]{32}$/.test(code),'Invalid pairing code.')
  const ws=new WebSocket(url.hostname==='world.localhost'?url.href.replace('world.localhost','127.0.0.1'):url,{
    headers:{Host:url.host},followRedirects:false,maxPayload:512*1024,handshakeTimeout:10000})
  let stage='new'
  ws.on('error',()=>console.error('Private connection failed.'))
  ws.on('close',()=>console.log('Disconnected.'))
  ws.on('message',async raw=>{
    try{
      const msg=JSON.parse(raw.toString())
      if(stage==='new'&&msg.type==='challenge'){
        stage='verifying'
        await controller.transact({type:'load'})
        const payload=JSON.stringify(['swgs-world-v1',msg.challenge,code,info.host,info.engine,info.planet,write,agents,...(editor?[editor]:[])])
        const signature=sign(null,Buffer.from(payload),privateKey).toString('base64')
        ws.send(JSON.stringify({...info,code,write,agents,editor,signature}))
        stage='pending'
      }else if(stage==='pending'&&msg.type==='ready'){
        stage='ready'
        write=write&&msg.write===true
        agents=agents&&msg.agents===true
        console.log('Effective permissions:',write?'READ/WRITE':'READ ONLY',agents?'AGENTS ENABLED':'NO AGENTS')
        console.log('Verified until',new Date(msg.expires).toISOString(), '· Ctrl+C to revoke')
      }else{
        demand(stage==='ready'&&(msg.type==='load'||write&&msg.type==='save')&&(!msg.agent||agents),'Access denied.')
        stage='busy'
        const reply={type:'result',id:msg.id}
        try{Object.assign(reply,await controller.transact(msg))}
        catch(e){reply.error=e.code?'Check the private layer files and editing lock.':e.message}
        console.log(new Date().toISOString(),msg.agent?'agent':'editor',msg.type,reply.error||reply.revision)
        stage='ready'
        if(ws.readyState===1)ws.send(JSON.stringify(reply))
      }
    }catch(e){console.error(e.message);ws.close()}
  })
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e.message);process.exitCode=1})
