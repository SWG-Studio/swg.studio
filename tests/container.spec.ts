import {expect,test} from '@playwright/test'

// Node's HTTP client does not resolve *.localhost like a browser does.
test.use({baseURL:'http://127.0.0.1:' + (process.env.SWG_CONTAINER_PORT || '8080')})

test('serve only production assets and reject uploads',async({request},info)=>{
  test.skip(!info.project.metadata.container,'Requires the production Nginx image')
  const health=await request.get('/healthz')
  expect(health.status()).toBe(200)
  expect((await health.text()).trim()).toBe('ok')
  const home=await request.get('/')
  expect(home.status()).toBe(200)
  expect(home.headers()['cache-control']).toContain('no-cache')
  expect(home.headers()['permissions-policy']).toContain('camera=()')
  expect(home.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  const script=(await home.text()).match(/src="\.?(\/assets\/[^"]+\.js)"/)?.[1]
  expect(script).toBeTruthy()
  const bundle=await request.head(script!)
  expect(bundle.status()).toBe(200)
  expect(bundle.headers()['cache-control']).toContain('immutable')
  expect(bundle.headers()['content-type']).toContain('javascript')
  for(const file of ['/character/human.bin','/tracking/face_landmarker.task','/studio-output.html']){
    expect((await request.head(file)).status(),file).toBe(404)
  }
  expect(await home.text()).toContain('SWG Studio')
  for(const path of ['/demo/demos.json','/client.tre','/private/work_unit.swgstudio','/private/patch.tre',
    '/proof/portrait.y4m','/src/main.tsx','/.git/config','/package.json','/.env']){
    expect((await request.head(path)).status(),path).toBe(404)
  }
  expect((await request.head('/desktop/../package.json')).status()).toBe(404)
  expect((await request.post('/upload',{data:'synthetic test'})).status()).toBe(405)
})

test('serve staged SWGWeb with the browser renderer or omit it entirely', async ({request},info) => {
  test.skip(!info.project.metadata.container, 'Requires the production Nginx image')
  const marker = await request.get('/swgweb/swg-studio.json')
  if (marker.status() === 404) {
    expect((await request.head('/swgweb/index.html')).status()).toBe(404)
    return
  }
  expect(await marker.json()).toMatchObject({adapter:'swg-studio-offline-v1'})
  expect((await request.head('/swgweb/index.html')).status()).toBe(200)
  for (const module of ['archive_worker','web_client','world_reader']) {
    const wasm = await request.head('/swgweb/pkg/'+module+'_bg.wasm')
    expect(wasm.status()).toBe(200)
    expect(wasm.headers()['content-type']).toContain('application/wasm')
  }
})
