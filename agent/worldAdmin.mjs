import {createHash,timingSafeEqual} from 'node:crypto'
import {body,reply,HttpError} from './relay.mjs'
import {openRegistry} from './worldRegistry.mjs'

function authenticate(raw){
  const config=JSON.parse(raw)
  const entries=Object.entries(config)
  if(Array.isArray(config)||entries.length<1||entries.length>50||new Set(Object.values(config)).size!==entries.length||
    entries.some(([name,hash])=>!/^[-a-zA-Z0-9_.@]{1,64}$/.test(name)||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)))
    throw Error('Configure unique SHA-256 token digests for named administrators.')
  return authorization=>{
    const token=/^Bearer ([a-zA-Z0-9_-]{32,128})$/.exec(authorization)?.[1]
    if(!token)return
    const digest=createHash('sha256').update(token).digest()
    return entries.find(([,hash])=>timingSafeEqual(digest,Buffer.from(hash,'hex')))?.[0]
  }
}

export function createWorldAdmin(env=process.env,lookup){
  const origin=env.SWG_ADMIN_ORIGIN
  const enabled=!!(origin||env.SWG_WORLD_ADMINS||env.SWG_WORLD_DB)
  let registry,login,world
  if(enabled){
    const url=new URL(origin)
    if(url.origin!==origin||!url.hostname.startsWith('admin.')||
      (url.protocol!=='https:'&&!(url.hostname==='admin.localhost'&&url.protocol==='http:')))
      throw Error('Set SWG_ADMIN_ORIGIN to the exact HTTPS admin origin without a trailing slash.')
    login=authenticate(env.SWG_WORLD_ADMINS)
    url.hostname=url.hostname.replace(/^admin\./,'world.')
    world=url.origin
    registry=openRegistry(env.SWG_WORLD_DB||'/var/lib/swg-studio/servers.sqlite',env.SWG_WORLD_TRUST,lookup)
  }
  function matches(req,expected){
    const protocol=req.socket.encrypted||req.headers['x-forwarded-proto']==='https'?'https':'http'
    return protocol+'://'+req.headers.host===expected
  }
  let reset=0,requests=0
  async function handle(req,res,admin){
    const account=req.url==='/live/account'
    if(!registry&&account)return reply(res,200,{required:false})
    if(!registry)throw new HttpError(503,'Server administration is disabled on this deployment.')
    if(!matches(req,admin?origin:world)|| (admin?req.headers.origin!==origin:account?req.headers.origin!==world:!!req.headers.origin))
      throw new HttpError(403,'Use the configured SWG Tools origin.')
    if(req.method!=='POST'||req.headers['content-type']?.split(';')[0]!=='application/json')
      throw new HttpError(400,'Expected a JSON POST.')
    const name=admin&&login(req.headers.authorization)
    if(admin&&!name)throw new HttpError(401,'Invalid admin token.')
    if(!admin&&!account){
      if(Date.now()>=reset){reset=Date.now()+60000;requests=0}
      if(++requests>30)throw new HttpError(429,'Too many enrollment requests. Try again in a minute.')
    }
    const raw=await body(req,8192)
    let msg
    try{msg=JSON.parse(raw.toString())}catch{throw new HttpError(400,'Invalid JSON.')}
    if(account){
      if(msg?.action==='config')return reply(res,200,{required:true})
      const token=/^Bearer (\S+)$/.exec(req.headers.authorization)?.[1]
      return reply(res,200,await registry.accounts.user(msg,token))
    }
    reply(res,200,admin?await registry.admin(name,msg):registry.request(msg,world))
  }
  function http(req,res){
    if(!['/live/admin','/live/world-request','/live/account'].includes(req.url))return false
    handle(req,res,req.url==='/live/admin').catch(error=>{
      if(error instanceof HttpError)reply(res,error.status,{error:error.message})
      else reply(res,500,{error:'Registry unavailable. Check storage and refresh before retrying.'})
    })
    return true
  }
  return {registry,http,allowsWorld:req=>!registry||matches(req,world),
    openAgent(req,token){
      const user=registry&&matches(req,world)&&req.headers.origin===world&&registry.accounts.resolve(token)
      if(!user)throw new HttpError(401,'Sign in again before inviting an agent.')
      return user
    }}
}
