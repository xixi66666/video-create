import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {test,expect} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'

const FIXTURE_BYTES=fs.readFileSync(new URL('./fixtures/reference.png',import.meta.url))
const FIXTURE_SHA256=createHash('sha256').update(FIXTURE_BYTES).digest('hex')
const FIXTURE_BASE64=FIXTURE_BYTES.toString('base64')
const SOURCE_A='https://commons.wikimedia.org/wiki/File:Mock_portrait_a.png'
const SOURCE_B='https://commons.wikimedia.org/wiki/File:Mock_portrait_b.png'
const CANDIDATES=[
 {title:'石雕肖像甲.png',url:SOURCE_A,snippet:'模拟公开雕塑肖像候选甲',pageId:900001,license:'CC0 1.0',author:'Roman Sculptor'},
 {title:'石雕肖像乙.png',url:SOURCE_B,snippet:'模拟公开雕塑肖像候选乙',pageId:900002,license:'Public domain',author:'Museum Archive'},
]

useIsolatedBackend()

test('Commons 离线界面：未确认不发送、预览后确认搜索取图、入库来源与PENDING、重复与错哈希拦截、切换候选重置',async({page,request})=>{
 test.setTimeout(90000)
 const workspace=async()=>{
  const response=await request.get(api+'/api/v1/workspace')
  expect(response.ok()).toBe(true)
  return (await response.json()).data
 }
 const before=await workspace()
 const voiceRequests:any[]=[]
 const nonLocalRequests:string[]=[]
 let badHashPageId:number|null=null
 page.on('request',requestEvent=>{
  const url=new URL(requestEvent.url())
  if((url.protocol==='http:'||url.protocol==='https:')&&url.hostname!=='127.0.0.1')nonLocalRequests.push(requestEvent.url())
 })
 await page.route('**/api/v1/speech/voice',async route=>{
  const body:any=route.request().postDataJSON()
  voiceRequests.push(body)
  if(body?.action==='character_search'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{results:CANDIDATES,note:'模拟 Commons 公开候选：保留来源页、许可与署名，不自动授权或生成。'}})})
  }
  if(body?.action==='portrait_fetch'){
   const candidate=CANDIDATES.find(item=>item.pageId===body.pageId)
   if(!candidate||body.confirmed!==true){
    return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'模拟取图请求无效'})})
   }
   const sha256=badHashPageId===body.pageId?'0'.repeat(64):FIXTURE_SHA256
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{imageBase64:FIXTURE_BASE64,mime:'image/png',sourceUrl:candidate.url,license:candidate.license,author:candidate.author,title:candidate.title,sha256}})})
  }
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'离线用例仅允许模拟搜索和取图请求'})})
 })

 await page.goto('/library')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 const search=page.locator('.character-search')
 await search.getByRole('button',{name:'打开来源搜索',exact:true}).click()
 await search.getByLabel('检索类型').selectOption('portrait')
 await search.getByLabel('检索来源').selectOption('commons')
 await search.getByLabel('检索词').fill('portrait bust marble')
 await search.getByRole('button',{name:'预览检索请求',exact:true}).click()
 await expect(search.locator('.character-preview-box')).toContainText('"provider": "commons"')
 expect(voiceRequests).toHaveLength(0)
 const searchConsent=search.getByRole('checkbox',{name:/我确认由我主动发起本次外部素材搜索/})
 await expect(searchConsent).not.toBeChecked()
 const searchButton=search.getByRole('button',{name:'确认搜索',exact:true})
 await expect(searchButton).toBeDisabled()
 expect(voiceRequests).toHaveLength(0)
 await searchConsent.check()
 await expect(searchButton).toBeEnabled()
 await searchButton.click()
 await expect(search.locator('.character-result')).toHaveCount(2)
 expect(voiceRequests).toHaveLength(1)
 expect(voiceRequests[0]).toEqual({action:'character_search',query:'portrait bust marble',kind:'portrait',confirmed:true,provider:'commons'})
 const resultA=search.locator('.character-result').filter({hasText:'石雕肖像甲.png'})
 const resultB=search.locator('.character-result').filter({hasText:'石雕肖像乙.png'})
 await expect(resultA).toContainText('许可：CC0 1.0')
 await expect(resultA).toContainText('署名：Roman Sculptor')
 await expect(resultA).toContainText('Commons #900001')
 await expect(resultB).toContainText('许可：Public domain')
 await expect(resultB).toContainText('署名：Museum Archive')
 await expect(resultB).toContainText('Commons #900002')

 await resultA.getByRole('button',{name:'选用为来源',exact:true}).click()
 await expect(search.locator('.character-selected-source')).toContainText(SOURCE_A)
 await expect(search.locator('.character-commons-meta')).toContainText('石雕肖像甲.png')
 await expect(search.locator('.character-commons-meta')).toContainText('CC0 1.0')
 await expect(search.locator('.character-commons-meta')).toContainText('Roman Sculptor')
 await expect(search.locator('.character-commons-meta')).toContainText('900001')
 expect(voiceRequests).toHaveLength(1)
 const fetchConsent=search.getByRole('checkbox',{name:/我确认由我主动获取该 Wikimedia Commons 公开图片/})
 const fetchButton=search.getByRole('button',{name:'确认获取公开图片',exact:true})
 await expect(fetchConsent).not.toBeChecked()
 await expect(fetchButton).toBeDisabled()
 expect(voiceRequests).toHaveLength(1)

 await fetchConsent.check()
 await expect(fetchButton).toBeEnabled()
 await fetchButton.click()
 await expect(search.locator('.character-fetched')).toBeVisible()
 await expect(search.locator('.character-hash')).toContainText(FIXTURE_SHA256)
 await expect(search.locator('.character-hash')).toContainText('哈希一致')
 await expect(search.locator('.character-fetched-url')).toContainText(SOURCE_A)
 await expect(search.locator('.character-fetched')).toContainText('许可：CC0 1.0 · 署名：Roman Sculptor')
 expect(voiceRequests).toHaveLength(2)
 expect(voiceRequests[1]).toEqual({action:'portrait_fetch',pageId:900001,confirmed:true})
 const beforeSave=await workspace()
 expect(beforeSave.version).toBe(before.version)
 expect(beforeSave.assets).toEqual(before.assets)

 const saveButton=search.getByRole('button',{name:'保存为素材',exact:true})
 await expect(saveButton).toBeEnabled()
 await saveButton.click()
 await expect(search.locator('.character-success')).toContainText('已保存为素材')
 await expect(search.locator('.character-success')).toContainText('未自动开启声音克隆或肖像复用授权')
 const savedBanner=page.locator('.character-source-draft').filter({hasText:'公开图片已保存为素材'})
 await expect(savedBanner).toContainText('石雕肖像甲.png')
 await expect(savedBanner).toContainText('许可 CC0 1.0')
 await expect(savedBanner).toContainText('Roman Sculptor')
 await expect(savedBanner).toContainText('不会自动授权声音克隆或肖像复用')
 await expect.poll(async()=>{
  const state=await workspace()
  return state.assets.find((item:any)=>item.sha256===FIXTURE_SHA256)?.rightsStatus??''
 }).toBe('PENDING')
 const afterSave=await workspace()
 const savedAssets=afterSave.assets.filter((item:any)=>item.sha256===FIXTURE_SHA256)
 expect(savedAssets).toHaveLength(1)
 const savedAsset=savedAssets[0]
 expect(savedAsset.name).toBe('石雕肖像甲.png')
 expect(savedAsset.projectId).toBe('')
 expect(savedAsset.type).toBe('image/png')
 expect(savedAsset.size).toBe(FIXTURE_BYTES.length)
 expect(savedAsset.source).toContain('Wikimedia Commons 免费来源')
 expect(savedAsset.source).toContain('许可：CC0 1.0')
 expect(savedAsset.source).toContain('作者：Roman Sculptor')
 expect(savedAsset.source).toContain(SOURCE_A)
 expect(savedAsset.tags).toEqual(['Wikimedia Commons','公开图片','许可 CC0 1.0'])
 expect(savedAsset.rightsStatus).toBe('PENDING')
 expect(savedAsset.rightsNote).toContain(SOURCE_A)
 expect(savedAsset.rightsNote).toContain('Commons 文件编号：900001')
 expect(savedAsset.rightsNote).toContain('许可：CC0 1.0')
 expect(savedAsset.rightsNote).toContain('作者：Roman Sculptor')
 expect(savedAsset.rightsNote).toContain('标题：石雕肖像甲.png')
 expect(savedAsset.rightsNote).toContain('不会自动确认声音克隆或肖像复用授权')
 expect(afterSave.assets.length).toBe(before.assets.length+1)
 expect(afterSave.projects).toEqual(before.projects)
 expect(afterSave.characterProfiles).toEqual(before.characterProfiles)
 const storedFile=await request.get(api+savedAsset.fileRef)
 expect(storedFile.ok()).toBe(true)
 expect(await storedFile.body()).toEqual(FIXTURE_BYTES)

 await resultB.getByRole('button',{name:'选用为来源',exact:true}).click()
 await expect(search.locator('.character-selected-source')).toContainText(SOURCE_B)
 await expect(search.locator('.character-commons-meta')).toContainText('Public domain')
 await expect(search.locator('.character-commons-meta')).toContainText('Museum Archive')
 await expect(search.locator('.character-commons-meta')).toContainText('900002')
 await expect(search.locator('.character-fetched')).toHaveCount(0)
 await expect(fetchConsent).not.toBeChecked()
 await expect(fetchButton).toBeDisabled()
 await expect(search.getByRole('button',{name:'保存为素材',exact:true})).toHaveCount(0)
 expect(voiceRequests).toHaveLength(2)

 badHashPageId=900002
 await fetchConsent.check()
 await fetchButton.click()
 await expect(search.locator('.character-alert').filter({hasText:'图片 SHA-256 校验不一致'})).toBeVisible()
 await expect(search.locator('.character-fetched')).toHaveCount(0)
 expect(voiceRequests).toHaveLength(3)
 expect(voiceRequests[2]).toEqual({action:'portrait_fetch',pageId:900002,confirmed:true})
 const afterBadHash=await workspace()
 expect(afterBadHash).toEqual(afterSave)

 badHashPageId=null
 if(!(await fetchConsent.isChecked()))await fetchConsent.check()
 await fetchButton.click()
 await expect(search.locator('.character-fetched')).toBeVisible()
 await expect(search.locator('.character-hash')).toContainText(FIXTURE_SHA256)
 await expect(search.locator('.character-note').filter({hasText:'素材库中已存在相同内容'})).toBeVisible()
 await expect(search.locator('.character-note').filter({hasText:'不重复保存'})).toContainText(savedAsset.id)
 const duplicateSave=search.getByRole('button',{name:'已存在相同素材',exact:true})
 await expect(duplicateSave).toBeDisabled()
 expect(voiceRequests).toHaveLength(4)
 expect(voiceRequests[3]).toEqual({action:'portrait_fetch',pageId:900002,confirmed:true})
 const afterDuplicate=await workspace()
 expect(afterDuplicate).toEqual(afterSave)
 expect(voiceRequests.map((item:any)=>item.action)).toEqual(['character_search','portrait_fetch','portrait_fetch','portrait_fetch'])
 expect(nonLocalRequests).toEqual([])
})

function crc32(bytes:Buffer):number{
 let crc=0xffffffff
 for(const byte of bytes){
  crc^=byte
  for(let bit=0;bit<8;bit++)crc=(crc>>>1)^(0xedb88320&-(crc&1))
 }
 return (crc^0xffffffff)>>>0
}

function pngWithComment(source:Buffer,comment:string):Buffer{
 const type=Buffer.from('tEXt','ascii')
 const data=Buffer.from(`Comment\0${comment}`,'latin1')
 const length=Buffer.alloc(4);length.writeUInt32BE(data.length,0)
 const crcValue=Buffer.alloc(4);crcValue.writeUInt32BE(crc32(Buffer.concat([type,data])),0)
 const chunk=Buffer.concat([length,type,data,crcValue])
 const iend=source.length-12
 return Buffer.concat([source.subarray(0,iend),chunk,source.subarray(iend)])
}

test('Commons 离线界面：保存响应延迟期间切换候选，放行后原图许可入库且旧素材不混入新草稿或显示已保存',async({page,request})=>{
 test.setTimeout(90000)
 const imageBytes=pngWithComment(FIXTURE_BYTES,'commons-ui-slow-save')
 const imageSha=createHash('sha256').update(imageBytes).digest('hex')
 const imageBase64=imageBytes.toString('base64')
 const sourceA='https://commons.wikimedia.org/wiki/File:Mock_slow_portrait_a.png'
 const sourceB='https://commons.wikimedia.org/wiki/File:Mock_slow_portrait_b.png'
 const candidates=[
  {title:'延迟保存肖像甲.png',url:sourceA,snippet:'模拟公开雕塑肖像候选甲',pageId:910001,license:'CC0 1.0',author:'Roman Sculptor'},
  {title:'延迟保存肖像乙.png',url:sourceB,snippet:'模拟公开雕塑肖像候选乙',pageId:910002,license:'Public domain',author:'Museum Archive'},
 ]
 const workspace=async()=>{
  const response=await request.get(api+'/api/v1/workspace')
  expect(response.ok()).toBe(true)
  return (await response.json()).data
 }
 const voiceRequests:any[]=[]
 const nonLocalRequests:string[]=[]
 page.on('request',requestEvent=>{
  const url=new URL(requestEvent.url())
  if((url.protocol==='http:'||url.protocol==='https:')&&url.hostname!=='127.0.0.1')nonLocalRequests.push(requestEvent.url())
 })
 await page.route('**/api/v1/speech/voice',async route=>{
  const body:any=route.request().postDataJSON()
  voiceRequests.push(body)
  if(body?.action==='character_search'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{results:candidates,note:'模拟 Commons 公开候选：保留来源页、许可与署名，不自动授权或生成。'}})})
  }
  if(body?.action==='portrait_fetch'){
   const candidate=candidates.find(item=>item.pageId===body.pageId)
   if(!candidate||body.confirmed!==true){
    return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'模拟取图请求无效'})})
   }
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{imageBase64:imageBase64,mime:'image/png',sourceUrl:candidate.url,license:candidate.license,author:candidate.author,title:candidate.title,sha256:imageSha}})})
  }
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'离线用例仅允许模拟搜索和取图请求'})})
 })
 let holdMetadata=true
 let markMetadataSeen!:()=>void
 const metadataSeen=new Promise<void>(resolve=>{markMetadataSeen=resolve})
 let releaseMetadata!:()=>void
 const metadataGate=new Promise<void>(resolve=>{releaseMetadata=resolve})
 await page.route('**/api/v1/commands',async route=>{
  const body:any=route.request().postDataJSON()
  if(holdMetadata&&body?.type==='UPDATE_ASSET_METADATA'){
   holdMetadata=false
   const upstream=await route.fetch()
   markMetadataSeen()
   await metadataGate
   await route.fulfill({response:upstream})
   return
  }
  await route.continue()
 })

 await page.goto('/library')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 const search=page.locator('.character-search')
 await search.getByRole('button',{name:'打开来源搜索',exact:true}).click()
 await search.getByLabel('检索类型').selectOption('portrait')
 await search.getByLabel('检索来源').selectOption('commons')
 await search.getByLabel('检索词').fill('portrait bust marble')
 await search.getByRole('button',{name:'预览检索请求',exact:true}).click()
 const searchConsent=search.getByRole('checkbox',{name:/我确认由我主动发起本次外部素材搜索/})
 await searchConsent.check()
 await search.getByRole('button',{name:'确认搜索',exact:true}).click()
 await expect(search.locator('.character-result')).toHaveCount(2)
 const resultA=search.locator('.character-result').filter({hasText:'延迟保存肖像甲.png'})
 const resultB=search.locator('.character-result').filter({hasText:'延迟保存肖像乙.png'})
 await expect(resultA).toBeVisible()
 await expect(resultB).toBeVisible()

 await resultA.getByRole('button',{name:'选用为来源',exact:true}).click()
 await expect(search.locator('.character-selected-source')).toContainText(sourceA)
 const fetchConsent=search.getByRole('checkbox',{name:/我确认由我主动获取该 Wikimedia Commons 公开图片/})
 const fetchButton=search.getByRole('button',{name:'确认获取公开图片',exact:true})
 await fetchConsent.check()
 await fetchButton.click()
 await expect(search.locator('.character-fetched')).toBeVisible()
 await expect(search.locator('.character-hash')).toContainText(imageSha)
 await expect(search.locator('.character-fetched')).toContainText('许可：CC0 1.0 · 署名：Roman Sculptor')
 expect(voiceRequests).toHaveLength(2)
 expect(voiceRequests[1]).toEqual({action:'portrait_fetch',pageId:910001,confirmed:true})

 const saveButton=search.getByRole('button',{name:'保存为素材',exact:true})
 await expect(saveButton).toBeEnabled()
 const metadataResponse=page.waitForResponse(response=>{
  if(!response.url().endsWith('/api/v1/commands'))return false
  try{return response.request().postDataJSON()?.type==='UPDATE_ASSET_METADATA'}catch{return false}
 })
 await saveButton.click()
 await metadataSeen
 await expect(search.getByRole('button',{name:'保存中…',exact:true})).toBeDisabled()

 await resultB.getByRole('button',{name:'选用为来源',exact:true}).click()
 await expect(search.locator('.character-selected-source')).toContainText(sourceB)
 await expect(search.locator('.character-commons-meta')).toContainText('Public domain')
 await expect(search.locator('.character-commons-meta')).toContainText('Museum Archive')
 await expect(search.locator('.character-commons-meta')).toContainText('910002')
 await expect(search.locator('.character-fetched')).toHaveCount(0)
 await expect(search.locator('.character-success')).toHaveCount(0)
 await expect(fetchConsent).not.toBeChecked()
 await expect(fetchButton).toBeDisabled()
 await expect(search.locator('.character-extract')).not.toContainText('延迟保存肖像甲.png')
 await expect(search.locator('.character-extract')).not.toContainText(sourceA)

 releaseMetadata()
 await metadataResponse
 await expect(page.locator('.toast')).toContainText('公开图片素材已保存')

 await expect(search.locator('.character-selected-source')).toContainText(sourceB)
 await expect(search.locator('.character-commons-meta')).toContainText('Public domain')
 await expect(search.locator('.character-fetched')).toHaveCount(0)
 await expect(search.locator('.character-success')).toHaveCount(0)
 await expect(search.locator('.character-extract')).not.toContainText('延迟保存肖像甲.png')
 await expect(search.locator('.character-extract')).not.toContainText(sourceA)
 await expect(search.getByRole('button',{name:'保存为素材',exact:true})).toHaveCount(0)
 await expect(search.getByRole('button',{name:'已保存',exact:true})).toHaveCount(0)
 await expect(page.locator('.character-source-draft').filter({hasText:'公开图片已保存为素材'})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'用此图片新建人物档案',exact:true})).toHaveCount(0)
 const draftBanner=page.locator('.character-source-draft').filter({hasText:'来源已保存到草稿'})
 await expect(draftBanner).toContainText(sourceB)
 await expect(draftBanner).not.toContainText(sourceA)
 await expect(draftBanner).not.toContainText('延迟保存肖像甲.png')

 const finalState=await workspace()
 const savedAssets=finalState.assets.filter((item:any)=>item.sha256===imageSha)
 expect(savedAssets).toHaveLength(1)
 const savedAsset=savedAssets[0]
 expect(savedAsset.name).toBe('延迟保存肖像甲.png')
 expect(savedAsset.projectId).toBe('')
 expect(savedAsset.type).toBe('image/png')
 expect(savedAsset.size).toBe(imageBytes.length)
 expect(savedAsset.source).toContain('Wikimedia Commons 免费来源')
 expect(savedAsset.source).toContain('许可：CC0 1.0')
 expect(savedAsset.source).toContain('作者：Roman Sculptor')
 expect(savedAsset.source).toContain(sourceA)
 expect(savedAsset.source).not.toContain(sourceB)
 expect(savedAsset.tags).toEqual(['Wikimedia Commons','公开图片','许可 CC0 1.0'])
 expect(savedAsset.rightsStatus).toBe('PENDING')
 expect(savedAsset.rightsNote).toContain(sourceA)
 expect(savedAsset.rightsNote).toContain('Commons 文件编号：910001')
 expect(savedAsset.rightsNote).toContain('许可：CC0 1.0')
 expect(savedAsset.rightsNote).toContain('作者：Roman Sculptor')
 expect(savedAsset.rightsNote).toContain('标题：延迟保存肖像甲.png')
 expect(savedAsset.rightsNote).not.toContain(sourceB)
 expect(savedAsset.rightsNote).toContain('不会自动确认声音克隆或肖像复用授权')
 const storedFile=await request.get(api+savedAsset.fileRef)
 expect(storedFile.ok()).toBe(true)
 expect(await storedFile.body()).toEqual(imageBytes)
 expect(voiceRequests).toHaveLength(2)
 expect(nonLocalRequests).toEqual([])
})
