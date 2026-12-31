// Legacy administrator CLI for deployments without the persistent dashboard.
import {readFile} from 'node:fs/promises'
import {resolveTxt} from 'node:dns/promises'
import {createHash,randomBytes} from 'node:crypto'
import {privateProfile,enrollment} from '../../agent/world.mjs'

async function run(){
  const [path,challenge]=process.argv.slice(2)
  const {host,engine,planet,key}=JSON.parse(await readFile(path,'utf8'))
  const verifiedAt=Date.now()
  const grant={host,engine,planet,key,private:true,verifiedAt,expires:verifiedAt+7*86400000,
    write:process.argv.includes('--write'),agents:process.argv.includes('--agents')}
  if(!privateProfile(grant)||!enrollment(JSON.stringify([grant])).size)throw Error('Invalid private server request.')
  const name='_swgs.'+host
  const nonce=challenge||randomBytes(24).toString('hex')
  if(!/^[0-9a-f]{48}$/.test(nonce))throw Error('Invalid challenge.')
  const value='swgs='+createHash('sha256').update(JSON.stringify([nonce,host,engine,planet,key])).digest('hex')
  if(!challenge){
    console.log('Ask the verified private operator to publish a TXT record at',name,'with value',value)
    console.log('Keep this challenge for the approval step:',nonce)
    return
  }
  if(!process.argv.includes('--confirmed-private'))throw Error('Independently confirm this is an isolated private test realm first.')
  if(!(await resolveTxt(name)).some(parts=>parts.join('')===value))throw Error('Missing operator DNS proof.')
  console.log(JSON.stringify([grant]))
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
