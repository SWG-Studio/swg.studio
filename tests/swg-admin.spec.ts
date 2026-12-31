import {test,expect} from '@playwright/test'

test('server admin reviews requests, inspects agent changes and revokes a connected server',async({page,baseURL})=>{
  const host='private.example.test'
  const token='test-only'.padEnd(32,'0')
  const profile={host,engine:'core3',planet:'tatooine',key:'a'.repeat(60)}
  const pending={...profile,id:'pending',dnsName:'_swgs.'+host,dnsValue:'swgs='+'b'.repeat(64),
    created:Date.now(),expires:Date.now()+3600000}
  const grant={...profile,id:'grant',agents:true,write:true,verifiedAt:Date.now(),expires:Date.now()+3600000,online:true}
  const prop={asset:'object/static/shared_crate.iff',id:17,position:[11,0,13],q:[1,0,0,0]}
  const event={...profile,id:8,at:Date.now(),action:'save.completed',identity:'session-1',actor:'agent',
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
  await button('Apply filters').click()
  await page.getByText('Save completed').click()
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
    {action:'audit',host},{action:'audit',host,actor:'agent'},
    {action:'revoke',id:'grant',reason:'Test complete'}
  ])
  expired=true
  await button('Refresh').click()
  await expect(page.getByLabel('Admin token')).toHaveValue('')
  await expect(button('Sign out')).toHaveCount(0)
})
