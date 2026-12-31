// Run on an administrator's workstation. Only the digest belongs on the relay.
import {randomBytes,createHash} from 'node:crypto'
import {mkdir,writeFile} from 'node:fs/promises'

const name=process.argv[2]
if(!name||!/^[-a-zA-Z0-9_.@]{1,64}$/.test(name))throw Error('Supply an administrator name, e.g. node tools/world/admin-token.mjs alex')
const token=randomBytes(32).toString('base64url')
const digest=createHash('sha256').update(token).digest('hex')
const path='private/admin-'+name+'-'+digest.slice(0,10)+'.token'
await mkdir('private',{mode:0o700,recursive:true})
await writeFile(path,token,{flag:'wx',mode:0o600})
console.error('Move the token from '+path+' to your password manager. Only the following digest configuration goes in SWG_WORLD_ADMINS.')
console.log(JSON.stringify({[name]:digest}))
