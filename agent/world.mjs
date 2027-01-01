// Outbound-only private server pairing. No address, port or URL comes from an editor.
import {WebSocketServer} from 'ws'
import {createPublicKey,randomBytes,randomUUID,verify} from 'node:crypto'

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

// Only the fields the game actually persists belong in the audit log.
function layer(rows){
  if(!Array.isArray(rows)||rows.length>500)throw Error('Invalid prop list')
  const objects=new Map()
  for(const {id,asset,position,q} of rows){
    if(!Number.isInteger(id)||id<1||id>=2147483647||objects.has(id)||
      typeof asset!=='string'||asset.length>200||!/^object\/(?:[a-z0-9_-]+\/)+shared_[a-z0-9_-]+\.iff$/.test(asset)||
      !Array.isArray(position)||position.length!==3||!position.every(v=>Number.isFinite(v)&&Math.abs(v)<=8192)||
      !Array.isArray(q)||q.length!==4||!q.every(Number.isFinite)||Math.abs(Math.hypot(...q)-1)>.001)
      throw Error('Invalid prop')
    objects.set(id,{id,asset,position,q})
  }
  return objects
}
function diff(previous,current){
  const changes=[]
  for(const [id,before] of previous){
    const after=current.get(id)
    if(!after)changes.push({before})
    else if(before.asset!==after.asset||before.position.some((v,i)=>v!==after.position[i])||before.q.some((v,i)=>v!==after.q[i]))
      changes.push({before,after})
  }
  for(const [id,after] of current)if(!previous.has(id))changes.push({after})
  return changes
}

export function createWorldRelay(config=process.env.SWG_WORLD_TRUST,registry,claimCommand){
  const accounts=registry?.accounts
  const trusted=registry?.trusted??enrollment(config)
  const pending=new Map(),sessions=new Map(),active=registry?.online??new Set()
  const wss=new WebSocketServer({noServer:true,maxPayload:512*1024,perMessageDeflate:false})
  const send=(s,msg)=>{if(s.readyState===1)s.send(JSON.stringify(msg))}
  function audit(pair,actor,action,detail,fields){
    registry?.audit({...pair.context,actor,action,detail,...fields})
  }
  function end(pair,detail){
    if(!pair||pair.ended)return
    pair.ended=true
    pending.delete(pair.code)
    clearTimeout(pair.timer)
    pair.editor.close(1000,'Session ended')
    pair.operator?.close(1000,'Session ended')
    if(!pair.key)return
    sessions.delete(pair.key)
    active.delete(pair.key)
    // Closing either socket cannot undo work already sent to the companion.
    // Never allow an unavailable audit store to keep a revoked session open.
    try{
      const req=pair.request
      if(req)audit(pair,req.actor,req.type+'.uncertain','Connection ended before acknowledgement.',{...req.proposal,agentId:req.agentId})
      audit(pair,'system','session.ended',detail)
    }catch{console.error('World session close could not be recorded.')}
  }
  registry?.onRevoke(key=>end(sessions.get(key),'Server authorization revoked.'))
  accounts?.onChange(({id,key})=>{
    for(const p of [...pending.values(),...sessions.values()]){
      if(p.user?.id===id&&(!key||!p.key||p.key===key))end(p,'User access changed.')
    }
  })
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
      end(pair,editor?'Editor disconnected.':'Operator disconnected.')
    })
    function begin(user){
      if(!Array.from(trusted).some(([key,g])=>g.expires>Date.now()&&(!accounts||accounts.can(user,key)))){
        send(socket,{type:'error',message:'No approved private servers are assigned to this account.'})
        return reject()
      }
      const code=token()
      pair={code,editor:socket,deadline,user}
      pending.set(code,pair)
      send(socket,{type:'pair',code})
    }
    if(editor){
      if(!accounts)begin()
    }else{
      challenge=token()
      send(socket,{type:'challenge',challenge})
    }
    socket.on('message',(data,binary)=>{
      try{
        if(socket.readyState!==1||binary)return reject()
        const msg=JSON.parse(data.toString())
        if(editor&&!pair&&accounts){
          const user=msg.type==='authenticate'&&accounts.resolve(msg.token)
          if(!user){
            send(socket,{type:'error',message:'Sign in to World Builder first.'})
            return reject()
          }
          return begin(user)
        }
        if(!editor&&!pair){
          const grant=trusted.get(msg.key),p=pending.get(msg.code)
          if(!grant||!p||p.editor.readyState!==1||active.has(msg.key)||grant.expires<=Date.now())return reject()
          const {host,engine,planet}=grant
          if(msg.host!==host||msg.engine!==engine||msg.planet!==planet)return reject()
          let write=msg.write===true,agents=msg.agents===true
          if((write&&grant.write!==true)||(agents&&grant.agents!==true))return reject()
          const label=msg.editor
          if(label!==undefined&&(typeof label!=='string'||!/^[a-zA-Z0-9_.-]{1,24}$/.test(label)))return reject()
          const payload=JSON.stringify(['swgs-world-v1',challenge,msg.code,host,engine,planet,write,agents,...(label?[label]:[])])
          if(!verify(null,Buffer.from(payload),grant.publicKey,Buffer.from(msg.signature,'base64')))return reject()
          const sessionId=randomUUID()
          const username=p.user?.username
          const context={host,engine,planet,username,identity:username?username+' · '+sessionId:sessionId}
          if(accounts){
            const rights=accounts.can(p.user,msg.key)
            if(!rights){
              audit({context},'user','session.denied','No grant for this server.')
              return reject()
            }
            write=write&&rights.write
            agents=agents&&rights.agents
          }
          const grantId=typeof grant.id==='string'&&/^[a-f0-9-]{36}$/.test(grant.id)?' · grant '+grant.id:''
          audit({context},'system','session.started',
            (write?'Read and write':'Read only')+(agents?' with agents.':' without agents.')+grantId)
          pair=p
          clearTimeout(deadline);clearTimeout(pair.deadline)
          pending.delete(pair.code);active.add(msg.key);sessions.set(msg.key,pair)
          const expires=Math.min(Date.now()+1800000,grant.expires,p.user?.expires??Infinity)
          Object.assign(pair,{key:msg.key,operator:socket,write,agents,expires,context})
          pair.timer=setTimeout(()=>end(pair,'Session expired.'),expires-Date.now())
          pair.timer.unref()
          send(socket,{type:'ready',expires,write,agents})
          send(pair.editor,{type:'verified',host,engine,planet,write,agents,expires,sessionId,auditing:!!registry})
          return
        }
        if(!pair?.operator||pair.ended||!trusted.has(pair.key)||Date.now()>=pair.expires)return reject()
        if(editor){
          const {type,id}=msg,agent=msg.agent===true,actor=agent?'agent':'user'
          const rights=accounts?.can(pair.user,pair.key)
          if(accounts&&(!rights||pair.write&&!rights.write||pair.agents&&!rights.agents))return end(pair,'Access expired.')
          const tool=type==='edit'||type==='regionEdit'?msg.action:type+'_server'
          const agentId=accounts&&agent?claimCommand?.(pair.user,msg.commandId,tool):undefined
          if(accounts&&(agent?!agentId||!pair.agents:msg.commandId!==undefined)){
            audit(pair,'user','command.denied','Missing or unauthorized agent command.')
            return reject()
          }
          if(type==='regionEdit'){
            if(!registry||!pair.draft||agent&&!pair.agents||
              !['place_asset','duplicate_object','delete_object','move_object','rotate_object','scale_object','transform',
                'snap_to_grid','snap_to_terrain','group_objects','ungroup_objects','undo'].includes(msg.action))return
            if(!Array.isArray(msg.ids)||!msg.ids.length||msg.ids.length>2000||
              msg.ids.some(id=>typeof id!=='string'||!/^(ws-\d{1,10}|[a-f0-9-]{36})$/.test(id)))return
            audit(pair,actor,'region.'+msg.action,'3D region draft · '+msg.ids.join(', '),{revision:pair.revision,agentId})
            return
          }
          if(type==='edit'){
            // Editor-reported drafts are advisory. Never advance the acknowledged
            // layer or send a draft to the game, even in a writable session.
            if(!registry||!pair.draft||agent&&!pair.agents||
              !['move_object','rotate_object','duplicate_object','delete_object','place_template','undo','redo','region'].includes(msg.action))return
            let draft
            try{draft=layer(msg.objects)}catch{return}
            const changes=diff(pair.draft,draft)
            if(!changes.length)return
            audit(pair,actor,'draft.'+msg.action,changes.length===1?'1 local prop change.':changes.length+' local prop changes.',{changes,revision:pair.revision,agentId})
            pair.draft=draft
            return
          }
          if(!['load','save'].includes(type))return reject()
          if(pair.request||type==='save'&&!pair.write||agent&&!pair.agents||!Number.isSafeInteger(id)){
            audit(pair,actor,type+'.denied','Invalid request or insufficient permissions.',{agentId})
            return reject()
          }
          const request={id,type,actor,agentId}
          if(registry&&type==='save'){
            if(!pair.objects||pair.revision!==msg.revision){
              audit(pair,actor,'save.denied','No matching loaded revision.',{agentId})
              return send(socket,{type:'result',id,error:'Load the current revision first.'})
            }
            try{request.objects=layer(msg.objects)}catch{
              audit(pair,actor,'save.denied','Invalid prop list.',{agentId})
              return send(socket,{type:'result',id,error:'Invalid prop list.'})
            }
            request.proposal={previous:pair.revision,changes:diff(pair.objects,request.objects)}
          }
          audit(pair,actor,type+'.requested',type==='save'?'Save requested.':'Load requested.',{...request.proposal,agentId})
          pair.request=request
          send(pair.operator,{id,type,revision:msg.revision,objects:msg.objects,agent})
        }else{
          const req=pair.request
          if(!req||msg.type!=='result'||msg.id!==req.id)return reject()
          if(registry){
            if(msg.error){
              const uncertain=msg.error==='Game status uncertain. Prior file restored. Verify the server before retrying.'||
                msg.error==='World changed externally. Check the server before retrying.'
              audit(pair,req.actor,req.type+(uncertain?'.uncertain':'.failed'),
                uncertain?'Check game state before retrying.':'Server rejected the request.',{agentId:req.agentId})
            }else{
              const {revision}=msg
              if(typeof revision!=='string'||!/^[0-9a-f]{32}$/.test(revision))return reject()
              if(req.type==='save'&&(msg.count!==req.objects.size||revision===pair.revision))return reject()
              const objects=req.type==='save'?req.objects:layer(msg.objects)
              const count=req.type==='save'?req.proposal.changes.length:objects.size
              const detail=(req.type==='save'?'Changed ':'Loaded ')+count+(count===1?' prop.':' props.')
              audit(pair,req.actor,req.type+'.completed',detail,{...req.proposal,revision,agentId:req.agentId})
              Object.assign(pair,{revision,objects,draft:objects})
            }
          }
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
