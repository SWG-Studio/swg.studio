import {test,expect} from '@playwright/test'

test('World Builder activates a user, checks assigned access and signs out of a paired session',async({page,baseURL})=>{
  const token='test-session'.padEnd(43,'a'),code='test-activation'.padEnd(43,'b')
  const password='example-only-password'
  const server={serverId:'server1',host:'dev.example.test',planet:'tatooine',engine:'core3',write:true,agents:false}
  const user={id:'user1',username:'dev-builder',expires:Date.now()+3600000}
  let assigned=false,revoked=false,authenticated=false,loggedOut=false
  await page.route('**/live/account',route=>{
    const request=route.request(),data=request.postDataJSON()
    const {action}=data
    expect(request.method()).toBe('POST')
    if(action==='config')return route.fulfill({json:{required:true}})
    if(action==='activate'||action==='login'){
      expect(data).toEqual({action,username:user.username,password,...(action==='activate'?{code}:{})})
      return route.fulfill({json:{...user,token,grants:assigned?[server]:[]}})
    }
    expect(request.headers().authorization).toBe('Bearer '+token)
    if(action==='logout'){
      loggedOut=true
      return route.fulfill({json:{ok:true}})
    }
    expect(action).toBe('status')
    if(revoked)return route.fulfill({status:401,json:{error:'Access revoked.'}})
    return route.fulfill({json:{...user,grants:assigned?[server]:[]}})
  })
  await page.routeWebSocket('**/live/world',ws=>{
    expect(ws.url()).not.toContain(token)
    ws.onMessage(raw=>{
      expect(JSON.parse(raw.toString())).toEqual({type:'authenticate',token})
      authenticated=true
      ws.send(JSON.stringify({type:'verified',...server,auditing:true,expires:Date.now()+300000}))
    })
  })
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const field=(label:string)=>page.getByLabel(label,{exact:true})
  const pairing=page.getByRole('button',{name:'Request pairing',disabled:false})
  await button('Live server').click()
  await button('Activate account').click()
  await expect(pairing).toHaveCount(0)
  await expect(field('Activation code')).toHaveAttribute('type','password')
  await field('Username').fill(user.username)
  await field('Activation code').fill(code)
  await field('Password').fill(password)
  await field('Confirm password').fill(password+'x')
  await button('Activate and sign in').click()
  await expect(field('Confirm password')).toHaveJSProperty('validationMessage','Passwords must match.')
  await field('Confirm password').fill(password)
  await button('Activate and sign in').click()
  await expect(page.getByText(/No servers assigned/)).toBeVisible()
  await expect(pairing).toHaveCount(0)
  assigned=true
  await button('Refresh access').click()
  await expect(field('Assigned servers')).toContainText(server.host)
  await expect(field('Assigned servers')).toContainText('Agents off')
  await expect(field('Assigned servers')).toContainText('Read and write')
  await pairing.click()
  await expect(button('Verified server')).toBeVisible()
  expect(authenticated).toBe(true)
  const visible=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href,document.body.outerHTML]))
  for(const secret of [token,code,password])expect(visible.includes(secret)).toBe(false)
  await button('Sign out').click()
  await expect.poll(()=>loggedOut).toBe(true)
  await expect(button('Verified server')).toHaveCount(0)
  await expect(pairing).toHaveCount(0)
  await field('Username').fill(user.username)
  await field('Password').fill(password)
  await button('Sign in').click()
  await expect(pairing).toBeEnabled()
  revoked=true
  await button('Refresh access').click()
  await expect(page.getByText(/Access expired or revoked/)).toBeVisible()
  await expect(pairing).toHaveCount(0)
  await expect(field('Password')).toHaveValue('')
})

test('offline World Builder works without credentials when accounts are disabled',async({page,baseURL})=>{
  await page.route('**/live/account',route=>route.fulfill({json:{required:false}}))
  await page.goto(baseURL!.replace('3d.localhost','world.localhost'))
  await page.getByRole('button',{name:'Live server'}).click()
  await expect(page.getByText(/Live access is off/)).toBeVisible()
  await expect(page.getByRole('button',{name:'Request pairing',disabled:false})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Sign in',exact:true})).toHaveCount(0)
  await expect(page.getByLabel('Planet overview')).toBeVisible()
})
