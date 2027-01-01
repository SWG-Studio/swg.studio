import {test,expect} from '@playwright/test'

test('server admin reviews requests, inspects agent changes and revokes a connected server',async({page,baseURL})=>{
  const host='private.example.test'
  const token='test-only'.padEnd(32,'0')
  const profile={host,engine:'core3',planet:'tatooine',key:'a'.repeat(60)}
  const pending={...profile,id:'pending',dnsName:'_swgs.'+host,dnsValue:'swgs='+'b'.repeat(64),
    created:Date.now(),expires:Date.now()+3600000}
  const grant={...profile,id:'grant',agents:true,write:true,verifiedAt:Date.now(),expires:Date.now()+3600000,online:true}
  const prop={asset:'object/static/shared_crate.iff',id:17,position:[11,0,13],q:[1,0,0,0]}
  const agentId='d5df3b31-3bf9-4adc-9999-e2bd1050fc05'
  const event={...profile,id:8,at:Date.now(),action:'save.completed',identity:'alex · session-1',username:'alex',agentId,actor:'agent',
    detail:'1 changed prop.',previous:'a'.repeat(32),revision:'b'.repeat(32),changes:[{before:prop,after:{...prop,position:[12,0,13]}}]}
  const actions:Record<string,unknown>[]=[]
  let submitted=false,approved=false,dns=false,expired=false
  await page.route('**/live/admin',route=>{
    const req=route.request()
    if(expired||req.method()!=='POST'||req.headers().authorization!=='Bearer '+token)
      return route.fulfill({status:401,json:{error:'Unauthorized'}})
    const body=req.postDataJSON()
    if(body.action==='status')return route.fulfill({json:{
      admin:'operator',requests:submitted?[pending]:[],servers:approved?[grant]:[]
    }})
    if(body.action==='audit'){
      actions.push(body)
      return route.fulfill({json:{events:[event],more:false}})
    }
    if(body.action==='approve'&&!dns)return route.fulfill({status:409,json:{error:'DNS proof missing.'}})
    actions.push(body)
    if(body.action==='submit')submitted=true
    if(body.action==='approve'||body.action==='deny')submitted=false
    if(body.action==='approve')approved=true
    if(body.action==='permissions')Object.assign(grant,{write:body.write,agents:body.agents,online:false})
    if(body.action==='revoke')approved=false
    return route.fulfill({json:{ok:true}})
  })
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const dialog=page.getByRole('dialog')
  const mobile=async()=>{
    await page.setViewportSize({width:375,height:800})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(375)
    if(await dialog.count())expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true)
  }
  const submit=async()=>{
    await button('Import request').click()
    await page.getByLabel('Enrollment JSON').fill(JSON.stringify(profile))
    await button('Add request').click()
    await expect(dialog).toContainText(pending.dnsValue)
  }
  await page.goto(baseURL!.replace('3d.localhost','admin.localhost'))
  await expect(page.getByLabel('Admin token')).toHaveAttribute('type','password')
  await mobile()
  await page.getByLabel('Admin token').fill(token)
  await button('Sign in').click()
  await expect(page.getByText('No verified servers')).toBeVisible()
  await expect(page.getByText('Connect Agent')).toHaveCount(0)
  expect(await page.evaluate(t=>JSON.stringify([localStorage,sessionStorage]).includes(t),token)).toBe(false)
  await submit()
  await mobile()
  await button('Cancel').click()
  await button('Deny').click()
  await page.getByLabel('Reason').fill('Public realm')
  await button('Deny request').click()
  await expect(page.getByText('No pending requests')).toBeVisible()

  await submit()
  await page.getByLabel('Allow writes').check()
  await page.getByLabel('Allow agents').check()
  await button('Verify DNS and approve').click()
  await expect(dialog).toBeVisible()
  await page.getByLabel(/I verified/).check()
  await button('Verify DNS and approve').click()
  await expect(page.getByRole('alert')).toHaveText('DNS proof missing.')
  dns=true
  await button('Verify DNS and approve').click()
  await expect(page.getByText('Connected',{exact:true})).toBeVisible()
  await mobile()
  await button('Details').click()
  await button('Edit permissions').click()
  await page.getByLabel('Allow agents').uncheck()
  await button('Cancel').click()
  await expect(page.getByText('Read and write · Agents on')).toBeVisible()
  await button('Details').click()
  await button('Edit permissions').click()
  await expect(dialog).toContainText('Saving closes any live session')
  await expect(page.getByLabel('Allow agents')).toBeChecked()
  await page.getByLabel('Allow writes').uncheck()
  await page.getByLabel('Reason').fill('Review only')
  await button('Save permissions').click()
  await expect(dialog).toBeVisible()
  await page.getByLabel('I confirm these permission changes').check()
  await button('Save permissions').click()
  await expect(page.getByText('Read only · Agents on')).toBeVisible()
  await expect(page.getByText('Connected',{exact:true})).toHaveCount(0)
  await button('Details').click()
  await button('View audit log').click()
  await page.getByLabel('Actor',{exact:true}).selectOption('agent')
  await page.getByLabel('Audit username').fill('alex')
  await page.getByLabel('Agent ID').fill(agentId)
  await button('Apply filters').click()
  await page.getByText('Save completed').click()
  await expect(dialog).toContainText('alex · session-1')
  await expect(dialog).toContainText(agentId)
  await expect(dialog).toContainText('11, 0, 13')
  await expect(dialog).toContainText('12, 0, 13')
  await mobile()
  await button('Close').click()
  await page.setViewportSize({width:1280,height:850})
  await page.getByRole('button',{name:/Verified servers/}).click()
  await button('Revoke').click()
  await page.getByLabel('Reason').fill('Test complete')
  await button('Revoke access').click()
  await expect(page.getByText('No verified servers')).toBeVisible()
  expect(actions).toEqual([
    {action:'submit',request:profile},{action:'deny',id:'pending',reason:'Public realm'},
    {action:'submit',request:profile},{action:'approve',id:'pending',write:true,agents:true,confirmedPrivate:true},
    {action:'permissions',id:'grant',write:false,agents:true,reason:'Review only'},
    {action:'audit',host},{action:'audit',host,actor:'agent',username:'alex',agentId},
    {action:'revoke',id:'grant',reason:'Test complete'}
  ])
  expired=true
  await button('Refresh').click()
  await expect(page.getByLabel('Admin token')).toHaveValue('')
  await expect(button('Sign out')).toHaveCount(0)
})

test('admin provisions individual users and independently controls each private server',async({page,baseURL})=>{
  const account={id:'account-01',username:'alex_1',disabled:false,active:false,
    grants:[] as {serverId:string,write:boolean,agents:boolean}[]}
  const servers=['first','second'].map((id,index)=>({
    id,host:id+'.example.test',engine:'core3',planet:'tatooine',key:id,verifiedAt:Date.now(),expires:Date.now()+3600000,
    write:!index,agents:!index,online:false
  }))
  const changes:Record<string,unknown>[]=[]
  const code='test-only-activation-code'
  let created=false
  await page.route('**/live/admin',route=>{
    const body=route.request().postDataJSON()
    if(body.action==='status')return route.fulfill({json:{admin:'reviewer',servers,requests:[]}})
    if(body.action==='users')return route.fulfill({json:{users:created?[account]:[]}})
    changes.push(body)
    if(body.action==='createUser'||body.action==='resetUser'){
      created=true
      account.active=false
      return route.fulfill({json:{code,username:account.username,expires:Date.now()+1800000}})
    }
    if(body.action==='setDisabled')account.disabled=body.disabled
    if(body.action==='grantUser'||body.action==='revokeUser'){
      account.grants=account.grants.filter(item=>item.serverId!==body.serverId)
      if(body.action==='grantUser')account.grants.push({serverId:body.serverId,write:body.write,agents:body.agents})
    }
    return route.fulfill({json:{ok:true}})
  })
  const dialog=page.getByRole('dialog')
  const click=(name:string)=>dialog.getByRole('button',{name,exact:true}).click()
  const form=async(name:string,reason:string)=>{
    await dialog.getByLabel('Reason').fill(reason)
    await click(name)
  }
  await page.setViewportSize({width:375,height:800})
  await page.goto(baseURL!.replace('3d.localhost','admin.localhost'))
  await page.getByLabel('Admin token').fill('test'.padEnd(32,'0'))
  await page.getByRole('button',{name:'Sign in'}).click()
  await page.getByRole('button',{name:'Users',exact:true}).click()
  await expect(page.getByText('No user accounts')).toBeVisible()
  await page.getByRole('button',{name:'Create user'}).click()
  await dialog.getByLabel('Username').fill(account.username)
  await click('Create user')
  await expect(dialog.getByLabel('Activation code')).toHaveAttribute('type','password')
  await click('Show')
  await expect(dialog.getByLabel('Activation code')).toHaveValue(code)
  await click('Done')
  await expect(page.getByLabel('Activation code')).toHaveCount(0)
  expect(await page.evaluate(c=>JSON.stringify([localStorage,sessionStorage]).includes(c),code)).toBe(false)
  await page.getByRole('button',{name:'Manage'}).click()
  await click('Grant server access')
  await dialog.getByLabel('Allow writes').check()
  await dialog.getByLabel('Allow agents').check()
  await dialog.getByLabel('Verified server').selectOption('second')
  for(const field of ['Allow writes','Allow agents']){
    await expect(dialog.getByLabel(field)).not.toBeChecked()
    await expect(dialog.getByLabel(field)).toBeDisabled()
  }
  await form('Grant server access','Review')
  await expect(dialog).toContainText('Read only · Agents off')
  await click('Grant server access')
  await dialog.getByLabel('Allow writes').check()
  await dialog.getByLabel('Allow agents').check()
  await form('Grant server access','Builder')
  await expect(dialog).toContainText('Read and write · Agents on')
  expect(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth)).toBe(true)
  const first=dialog.locator('.sa-access').filter({hasText:servers[0].host})
  await first.getByText('Edit').click()
  await dialog.getByLabel('Allow writes').uncheck()
  await form('Save access','Remove writes')
  await expect(first).toContainText('Read only · Agents on')
  await click('Disable user')
  await form('Disable user','Suspended')
  await expect(dialog.getByText('Edit',{exact:true})).toHaveCount(0)
  await first.getByText('Revoke').click()
  await form('Revoke server access','Rotation complete')
  await expect(dialog).toContainText(servers[1].host)
  await expect(first).toHaveCount(0)
  await click('Enable user')
  await form('Enable user','Resumed')
  await click('Reissue code')
  await form('Issue new code','Replacement')
  await expect(dialog.getByLabel('Activation code')).toHaveAttribute('type','password')
  await click('Done')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(375)
  const id=account.id
  expect(changes).toEqual([
    {action:'createUser',username:account.username},
    {action:'grantUser',id,serverId:'second',write:false,agents:false,reason:'Review'},
    {action:'grantUser',id,serverId:'first',write:true,agents:true,reason:'Builder'},
    {action:'grantUser',id,serverId:'first',write:false,agents:true,reason:'Remove writes'},
    {action:'setDisabled',id,disabled:true,reason:'Suspended'},
    {action:'revokeUser',id,serverId:'first',reason:'Rotation complete'},
    {action:'setDisabled',id,disabled:false,reason:'Resumed'},
    {action:'resetUser',id,reason:'Replacement'}
  ])
})
