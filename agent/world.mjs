// Outbound-only private server pairing. No address, port or URL comes from an editor.
import {WebSocketServer} from 'ws'
import {createPublicKey,randomBytes,verify} from 'node:crypto'

const token=()=>randomBytes(24).toString('base64url')
const communities=/legends|restoration|cuemu|swgemu|swgnfs|newfrontiers|galaxiesreborn|precureborn|swginfinity|swgevolve|swgawakening|swgsentinel|swgbeyond|swgempire|swganh|swgbas|swgremastered|swggalaxy|swgreborn|projectswg|swgr3|swgr[.](org|net)/
export function privateProfile({host,engine,planet}){
  if(!['core3','source','bevy'].includes(engine)||!['tatooine','naboo','corellia','dantooine','dathomir','endor','lok','rori','talus','yavin4'].includes(planet))return false
  if(typeof host!=='string'||host.length>200||!/^([a-z0-9][a-z0-9-]*\.)+[a-z]{2,24}$/.test(host)||host.includes('xn--'))return false
  return !communities.test(host)&&!communities.test(host.replace(/[^a-z0-9]/g,''))
}
export function enrollment(raw){
  const trusted=new Map()
  try{
    const list=JSON.parse(raw||'[]')
    if(!Array.isArray(list)||list.length>100)return trusted
    for(const row of list){
      if(row.private!==true||!Number.isSafeInteger(row.verifiedAt)||row.verifiedAt>Date.now()||row.expires-row.verifiedAt>7*86400000||!privateProfile(row)||typeof row.key!=='string'||!Number.isSafeInteger(row.expires)||row.expires<=Date.now())continue
      const publicKey=createPublicKey({key:Buffer.from(row.key,'base64'),format:'der',type:'spki'})
      if(publicKey.asymmetricKeyType!=='ed25519'||trusted.has(row.key))throw Error()
      trusted.set(row.key,{...row,publicKey})
    }
  }catch{trusted.clear()}
  return trusted
}

export function createWorldRelay(config=process.env.SWG_WORLD_TRUST){
  const trusted=enrollment(config)
  const pending=new Map(),active=new Set()
  const wss=new WebSocketServer({noServer:true,maxPayload:512*1024,perMessageDeflate:false})
  const send=(s,msg)=>{if(s.readyState===1)s.send(JSON.stringify(msg))}
  function handle(socket,editor){
    let pair,challenge,waiting=false
    const reject=()=>socket.close(1008,'Private server authorization required')
    socket.on('error',()=>socket.terminate())
    const deadline=setTimeout(()=>socket.terminate(),editor?180000:30000)
    deadline.unref()
    const beat=setInterval(()=>{
      if(socket.bufferedAmount>1024*1024||waiting)return socket.terminate()
      waiting=true;socket.ping()
    },20000)
    beat.unref()
    socket.on('pong',()=>{waiting=false})
    socket.on('close',()=>{
      clearInterval(beat);clearTimeout(deadline)
      if(pair){
        pending.delete(pair.code)
        clearTimeout(pair.timer)
        if(pair.key&&active.has(pair.key)&&!pair.ended){active.delete(pair.key);pair.ended=true}
        const other=editor?pair.operator:pair.editor
        other?.close(1000,'Session ended')
      }
    })
    if(editor){
      if(!trusted.size){send(socket,{type:'error',message:'This Studio has no approved private servers.'});return reject()}
      const code=token()
      pair={code,editor:socket,deadline}
      pending.set(code,pair)
      send(socket,{type:'pair',code})
    }else{
      challenge=token()
      send(socket,{type:'challenge',challenge})
    }
    socket.on('message',(data,binary)=>{
      try{
        if(socket.readyState!==1||binary)return reject()
        const msg=JSON.parse(data.toString())
        if(!editor&&!pair){
          const grant=trusted.get(msg.key),p=pending.get(msg.code)
          if(!grant||!p||p.editor.readyState!==1||active.has(msg.key)||grant.expires<=Date.now())return reject()
          const {host,engine,planet}=grant
          if(msg.host!==host||msg.engine!==engine||msg.planet!==planet)return reject()
          const write=msg.write===true,agents=msg.agents===true
          if((write&&grant.write!==true)||(agents&&grant.agents!==true))return reject()
          const payload=JSON.stringify(['swgs-world-v1',challenge,msg.code,host,engine,planet,write,agents])
          if(!verify(null,Buffer.from(payload),grant.publicKey,Buffer.from(msg.signature,'base64')))return reject()
          pair=p
          clearTimeout(deadline);clearTimeout(pair.deadline)
          pending.delete(pair.code);active.add(msg.key)
          const expires=Math.min(Date.now()+1800000,grant.expires)
          Object.assign(pair,{key:msg.key,operator:socket,write,agents,expires})
          pair.timer=setTimeout(()=>socket.terminate(),expires-Date.now())
          pair.timer.unref()
          send(socket,{type:'ready',expires})
          send(pair.editor,{type:'verified',host,engine,planet,write,agents,expires})
          return
        }
        if(!pair?.operator||Date.now()>=pair.expires)return reject()
        if(editor){
          if(pair.request||!['load','save'].includes(msg.type)||msg.type==='save'&&!pair.write||
            msg.agent===true&&!pair.agents||!Number.isSafeInteger(msg.id))return reject()
          pair.request={id:msg.id}
          send(pair.operator,{id:msg.id,type:msg.type,revision:msg.revision,objects:msg.objects,agent:msg.agent===true})
        }else{
          if(!pair.request||msg.type!=='result'||msg.id!==pair.request.id)return reject()
          pair.request=null
          send(pair.editor,msg)
        }
      }catch{reject()}
    })
  }
  return (req,socket,head)=>{
    if(req.url!=='/live/world')return false
    const {host,origin}=req.headers
    const local=/^world\.localhost(?::\d+)?$/.test(host)
    if(!/^world\./.test(host)||(!local&&req.headers['x-forwarded-proto']!=='https'&&!req.socket.encrypted)||
      (origin&&origin!=='https://'+host&&!(local&&origin==='http://'+host))||wss.clients.size>=128){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }else wss.handleUpgrade(req,socket,head,s=>handle(s,!!origin))
    return true
  }
}
