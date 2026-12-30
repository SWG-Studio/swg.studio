import {test,expect} from '@playwright/test'
import {readFile} from 'node:fs/promises'

test('studio host links to three independent workspaces', async({page,baseURL})=>{
  const root=new URL(baseURL!)
  root.hostname='localhost'
  await page.goto(root.href)
  for(const [title,prefix] of [['World Builder','world'],['3D Studio','3d'],['Scene Builder','scene']]){
    await expect(page.getByRole('link',{name:new RegExp(title)})).toHaveAttribute('href',root.href.replace('localhost',prefix+'.localhost'))
  }
  await page.getByRole('link',{name:/World Builder/}).click()
  await expect(page.getByText(/Core3/)).toBeVisible()
  await page.getByRole('link',{name:'SWG Studio'}).click()
  await page.setViewportSize({width:375,height:800})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(375)
})

test('select a region, place a prop and export a render',async({page,baseURL})=>{
  await page.goto(baseURL!.replace('3d.localhost','scene.localhost'))
  await page.getByLabel('Planet').selectOption('1')
  await page.getByLabel('Choose map location').click()
  await expect(page.getByRole('button',{name:'Export PNG'})).toBeEnabled({timeout:15000})
  await page.getByLabel('3D scene').click()
  await expect(page.getByText(/1 objects?/)).toBeVisible()
  const widths=[]
  for (const option of ['0','1','2']){
    await page.getByLabel('Render mode').selectOption(option)
    const saving=page.waitForEvent('download')
    await page.getByText('Export PNG').click()
    const file=await saving
    expect(file.suggestedFilename()).toMatch(/^Naboo-.*\.png$/)
    const png=await readFile(await file.path())
    expect(png.length).toBeGreaterThan(10000)
    widths.push(png.readUInt32BE(16))
  }
  expect(widths).toEqual([widths[0],widths[0],2*widths[0]])
  await page.getByText('Undo placement').click()
  await expect(page.getByText(/0 objects/)).toBeVisible()
})
