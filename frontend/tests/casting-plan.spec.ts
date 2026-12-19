import {test,expect,type APIRequestContext,type Page,type Route} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'

useIsolatedBackend()

const SAFE_QUERY_TERMS=new Set(['疑问语气','短句干脆','感叹语气','自然陈述','中文配音','音色','通用','人物','肖像','正面'])

function ok(data:unknown){
 return {status:200,contentType:'application/json',body:JSON.stringify({data})}
}

async function workspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 expect(response.ok()).toBe(true)
 return (await response.json()).data
}

async function command(request:APIRequestContext,type:string,payload:Record<string,unknown>){
 const current=await workspace(request)
 const response=await request.post(api+'/api/v1/commands',{data:{type,expectedVersion:current.version,payload}})
 let body:any={}
 try{body=await response.json()}catch{}
 return {response,body}
}

async function createProject(request:APIRequestContext,projectId:string,title:string){
 const created=await command(request,'CREATE_PROJECT',{id:projectId,title,brief:'第五阶段整部作品素材准备隔离验收',template:'SCREENCAST'})
 expect(created.response.ok(),JSON.stringify(created.body)).toBe(true)
}

function expectSafeGenericQuery(query:string,forbidden:string[]){
 expect(query.length).toBeGreaterThan(0)
 for(const term of query.split(' '))expect(SAFE_QUERY_TERMS.has(term),`外发检索词包含非受控通用词：${term}`).toBe(true)
 for(const value of forbidden)expect(query).not.toContain(value)
}

function trackPageRequests(page:Page){
 const nonLocal:string[]=[]
 const mutating:string[]=[]
 page.on('request',event=>{
  const url=new URL(event.url())
  if((url.protocol==='http:'||url.protocol==='https:')&&url.hostname!=='127.0.0.1')nonLocal.push(event.url())
  if(['POST','PUT','PATCH','DELETE'].includes(event.method())&&url.pathname!=='/api/v1/speech/voice')mutating.push(`${event.method()} ${url.pathname}`)
 })
 return {nonLocal,mutating}
}

function castSection(page:Page){
 return page.locator('section.voice-create').filter({has:page.locator('.voice-section-head h2').filter({hasText:/^为作品选角$/})})
}

function speakerSection(page:Page,name:string){
 return page.locator('.sc-speaker').filter({has:page.getByRole('heading',{name,exact:true})}).first()
}

async function openVoiceProject(page:Page,projectId:string){
 await page.goto('/voice?projectId='+encodeURIComponent(projectId))
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'配音工作台',exact:true})).toBeVisible()
 const section=castSection(page)
 await expect(section).toHaveCount(1)
 await expect(section.locator(`.voice-form-grid select option[value="${projectId}"]`)).toHaveCount(1)
 await section.locator('.voice-form-grid select').selectOption(projectId)
}

function mockSpeechRoute(page:Page,requests:any[],searchHandler:(body:any,route:Route)=>Promise<void>|void){
 return page.route('**/api/v1/speech/voice',async route=>{
  const body:any=route.request().postDataJSON()
  requests.push(body)
  if(body?.action==='list'){
   return route.fulfill(ok({mimoConfigured:false,storage:'local',roles:[{id:'mock_casting_voice',name:'模拟清亮女声（占位，非真实）',version:'1.0.0',selected:1,clips:[{start:0,end:3}],samples:[{file:'mock-casting.wav'}]}]}))
  }
  if(body?.action==='dub_list')return route.fulfill(ok({runs:[]}))
  if(body?.action==='character_search'){
   await searchHandler(body,route)
   return
  }
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'隔离用例未登记该配音动作，不应发送'})})
 })
}

test('整部作品素材准备：计划与缺口、未确认零请求、确认后去重仅发通用词、候选转交素材库不自动取用',async({page,request})=>{
 test.setTimeout(90000)
 const marker=`cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`
 const projectId=`proj_${marker}`,projectTitle=`整部作品素材准备作品-${marker}`
 const profileId=`profile_${marker}`,profileName=`未授权角色档案-${marker}`
 const mockVoiceId='mock_casting_voice',mockVoiceName='模拟清亮女声（占位，非真实）',mockVoiceVersion='1.0.0'
 await createProject(request,projectId,projectTitle)
 const profileSaved=await command(request,'SAVE_CHARACTER_PROFILE',{profile:{id:profileId,revision:0,name:profileName,ageGroup:'青年',voiceTraits:['疑问语气','短句干脆'],faceShape:'',appearance:'',tags:['古风'],voiceRoleId:mockVoiceId,voiceVersion:mockVoiceVersion,portraitAssetId:'',portraitViews:{},sourceUrl:'',rightsNote:'仅用于第五阶段整部作品素材准备隔离测试，不授权声音克隆或肖像复用',voiceAllowed:false,portraitAllowed:false}})
 expect(profileSaved.response.ok(),JSON.stringify(profileSaved.body)).toBe(true)
 const seeded=await workspace(request)
 expect(seeded.projects.some((project:any)=>project.id===projectId)).toBe(true)
 expect(seeded.characterProfiles.find((profile:any)=>profile.id===profileId)).toMatchObject({revision:1,name:profileName,voiceAllowed:false,portraitAllowed:false})
 const baseline=await workspace(request)
 const baselineCast=baseline.projects.find((project:any)=>project.id===projectId).voiceCast??[]

 const {nonLocal,mutating}=trackPageRequests(page)
 const voiceRequests:any[]=[]
 const searchRequests:any[]=[]
 const voiceSource='https://example.com/voices/mock-casting-a'
 const portraitSource='https://commons.wikimedia.org/wiki/File:Mock_casting_portrait_a.png'
 const voiceSearchResult={
  results:[
   {title:'授权声音来源甲',url:voiceSource,snippet:'模拟授权声音候选线索，需人工核对来源与授权',license:'未核验',author:'来源作者甲'},
   {title:'授权声音来源乙',url:'https://example.com/voices/mock-casting-b',snippet:'第二条模拟声音线索',license:'未核验',author:'来源作者乙'},
   {title:'内网危险声音来源',url:'http://127.0.0.1/private-voice',snippet:'不应展示'},
  ],
  note:'模拟声音候选未核验；不会自动下载或入库。',
 }
 const portraitSearchResult={
  results:[
   {title:'宜用石雕肖像甲.png',url:portraitSource,snippet:'模拟公开雕塑肖像候选',pageId:920001,license:'CC0 1.0',author:'Roman Sculptor'},
   {title:'受限许可肖像.png',url:'https://commons.wikimedia.org/wiki/File:Mock_casting_restricted.png',snippet:'许可不合规应隐藏',pageId:920002,license:'CC BY-SA 4.0',author:'Other'},
   {title:'公有领域肖像乙.png',url:'https://commons.wikimedia.org/wiki/File:Mock_casting_portrait_b.png',snippet:'模拟公有领域候选',pageId:920003,license:'Public domain',author:'Museum Archive'},
  ],
  note:'模拟 Commons 候选需人工核对许可与署名；不会自动下载。',
 }
 await mockSpeechRoute(page,voiceRequests,async(body,route)=>{
  searchRequests.push(body)
  if(body.kind==='voice')return route.fulfill(ok(voiceSearchResult))
  if(body.kind==='portrait')return route.fulfill(ok(portraitSearchResult))
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'未知检索类型，不应发送'})})
 })

 await openVoiceProject(page,projectId)
 await expect(page.locator('.voice-role').filter({hasText:mockVoiceName})).toBeVisible()
 const script=page.getByLabel('每行一句，格式为“说话人：台词”')
 await script.fill('林青：你来了吗？\n苏晚：你去哪了？')

 const planPanel=page.locator('.cp-panel')
 await expect(planPanel).toBeVisible()
 await expect(planPanel.getByRole('heading',{name:/整部作品 AI 素材准备/})).toBeVisible()
 await expect(planPanel.locator('.cp-tag')).toHaveText('说话人 2 位')
 await expect(planPanel.locator('.cp-row')).toHaveCount(2)
 for(const speaker of ['林青','苏晚']){
  const row=planPanel.locator('.cp-row').filter({hasText:speaker})
  await expect(row).toHaveCount(1)
  await expect(row.locator('.cp-status')).toHaveText('缺少可用素材')
  await expect(row.locator('.cp-status')).toHaveClass(/missing/)
  await expect(row.locator('section[aria-label="声音准备"]')).toContainText('缺少可用的已授权声音档案')
  await expect(row.locator('section[aria-label="肖像准备"]')).toContainText('缺少可用的人物肖像档案')
  await expect(row.locator('.cp-reasons')).toContainText('当前特征基于台词规则估算')
  await expect(row.locator('.cp-reasons')).toContainText('缺少可用的已授权声音档案')
  await expect(row.locator('input[type="checkbox"]')).toHaveCount(0)
 }
 await expect(planPanel.locator('.cp-warnings')).toContainText('缺少可用匹配')
 await expect(planPanel.locator('.cp-warnings')).toContainText('林青')
 await expect(planPanel.locator('.cp-warnings')).toContainText('苏晚')
 await expect(planPanel.getByRole('button',{name:'合并应用到作品选角',exact:true})).toBeDisabled()
 await expect(planPanel.locator('.cp-head-actions')).toContainText('交给专家（协作运行）')

 for(const speaker of ['林青','苏晚']){
  const section=speakerSection(page,speaker)
  await expect(section).toHaveCount(1)
  const voiceMatches=section.locator('section[aria-label="声音匹配"]')
  await expect(voiceMatches).toHaveCount(1)
  await expect(voiceMatches.locator('.sc-blocked-list')).toContainText(profileName)
  await expect(voiceMatches.locator('.sc-blocked-list')).toContainText('未授权声音克隆（voiceAllowed=false）')
  await expect(section.locator('.sc-gap-list')).toContainText('缺少可用的已授权声音档案')
 }

 const queue=page.locator('.casting-search-queue')
 await expect(queue).toBeVisible()
 await expect(queue.locator('.csq-tag')).toHaveText('2 个去重缺口 · 本批上限 6')
 await expect(queue.locator('.csq-gap')).toHaveCount(2)
 const voiceGap=queue.locator('.csq-gap').filter({has:page.locator('.csq-kind.voice')})
 const portraitGap=queue.locator('.csq-gap').filter({has:page.locator('.csq-kind.portrait')})
 await expect(voiceGap).toHaveCount(1)
 await expect(voiceGap).toContainText('疑问语气 短句干脆 中文配音 音色')
 await expect(voiceGap).toContainText('可信研究服务')
 await expect(voiceGap.getByRole('checkbox',{name:'角色：林青',exact:true})).toBeChecked()
 await expect(voiceGap.getByRole('checkbox',{name:'角色：苏晚',exact:true})).toBeChecked()
 await expect(voiceGap.locator('.csq-role')).toHaveCount(2)
 await expect(portraitGap).toHaveCount(1)
 await expect(portraitGap).toContainText('通用 人物 肖像 正面')
 await expect(portraitGap).toContainText('Wikimedia Commons 免费公开图片')
 await expect(portraitGap.getByRole('checkbox',{name:'角色：林青',exact:true})).toBeChecked()
 await expect(portraitGap.getByRole('checkbox',{name:'角色：苏晚',exact:true})).toBeChecked()
 await expect(portraitGap.locator('.csq-role')).toHaveCount(2)

 await queue.getByRole('button',{name:'选择前 6 个有效查询',exact:true}).click()
 await expect(queue.locator('.csq-toolbar .csq-muted')).toContainText('已选 2 / 6 个不同查询')
 const consent=queue.getByRole('checkbox',{name:/我确认由我主动发起本批外部素材搜索/})
 await expect(consent).not.toBeChecked()
 const runButton=queue.getByRole('button',{name:'确认搜索本批（2 个查询）',exact:true})
 await expect(runButton).toBeDisabled()
 await expect(queue.locator('.csq-preview-box')).toContainText('"query": "疑问语气 短句干脆 中文配音 音色"')
 await expect(queue.locator('.csq-preview-box')).toContainText('"kind": "voice"')
 await expect(queue.locator('.csq-preview-box')).toContainText('"provider": "commons"')
 await expect(queue.locator('.csq-preview-box')).toContainText('对应角色：林青、苏晚')
 expect(voiceRequests.filter((item:any)=>item?.action==='character_search')).toEqual([])

 await consent.check()
 await expect(runButton).toBeEnabled()
 await runButton.click()
 await expect.poll(()=>searchRequests.length).toBe(2)
 expect(searchRequests).toEqual([
  {action:'character_search',query:'疑问语气 短句干脆 中文配音 音色',kind:'voice',confirmed:true},
  {action:'character_search',query:'通用 人物 肖像 正面',kind:'portrait',confirmed:true,provider:'commons'},
 ])
 for(const requestBody of searchRequests)expectSafeGenericQuery(requestBody.query,['林青','苏晚','你来了吗','你去哪了'])

 await expect(queue.locator('.csq-results')).toBeVisible()
 await expect(queue.locator('.csq-result-group')).toHaveCount(2)
 const voiceGroup=queue.locator('.csq-result-group').filter({has:page.locator('.csq-kind.voice')})
 const portraitGroup=queue.locator('.csq-result-group').filter({has:page.locator('.csq-kind.portrait')})
 await expect(voiceGroup).toContainText('对应角色：林青、苏晚')
 await expect(voiceGroup).toContainText('2 个合规候选')
 await expect(voiceGroup).toContainText('已隐藏 1 个链接不安全或许可不合规的候选')
 await expect(voiceGroup).toContainText('授权声音来源甲')
 await expect(voiceGroup).toContainText('授权声音来源乙')
 await expect(voiceGroup).not.toContainText('内网危险声音来源')
 await expect(voiceGroup.locator('.csq-candidate')).toHaveCount(2)
 const firstVoiceCandidate=voiceGroup.locator('.csq-candidate').filter({hasText:'授权声音来源甲'})
 await expect(firstVoiceCandidate.getByRole('link',{name:/打开来源网页/})).toHaveAttribute('href',voiceSource)
 await expect(firstVoiceCandidate.getByRole('link',{name:/打开来源网页/})).toHaveAttribute('rel','noopener noreferrer')
 await expect(portraitGroup).toContainText('2 个合规候选')
 await expect(portraitGroup).toContainText('已隐藏 1 个链接不安全或许可不合规的候选')
 await expect(portraitGroup).toContainText('宜用石雕肖像甲.png')
 await expect(portraitGroup).toContainText('许可：CC0 1.0')
 await expect(portraitGroup).toContainText('署名：Roman Sculptor')
 await expect(portraitGroup).toContainText('Commons #920001')
 await expect(portraitGroup).toContainText('公有领域肖像乙.png')
 await expect(portraitGroup).toContainText('许可：Public domain')
 await expect(portraitGroup).not.toContainText('受限许可肖像.png')
 await expect(portraitGroup.locator('.csq-candidate')).toHaveCount(2)

 const afterSearch=await workspace(request)
 expect(afterSearch.version).toBe(baseline.version)
 expect(afterSearch.assets).toEqual(baseline.assets)
 expect(afterSearch.characterProfiles).toEqual(baseline.characterProfiles)
 expect(afterSearch.projects.find((project:any)=>project.id===projectId).voiceCast??[]).toEqual(baselineCast)

 const portraitCandidate=portraitGroup.locator('.csq-candidate').filter({hasText:'宜用石雕肖像甲.png'})
 await portraitCandidate.getByRole('button',{name:'交给「林青」',exact:true}).click()
 const casting=page.locator('.sc-section')
 await expect(casting.locator('.sc-library-prefill')).toContainText('已转交「宜用石雕肖像甲.png」到来源搜索候选预览（肖像）')
 await expect(casting.locator('.sc-library-prefill')).toContainText('未重新发起检索')
 const library=page.locator('.character-library')
 await expect(library.locator('.character-source-draft')).toContainText(portraitSource)
 const searchPanel=library.locator('.character-search')
 await expect(searchPanel.getByRole('button',{name:'收起来源搜索',exact:true})).toBeVisible()
 await expect(searchPanel.getByLabel('检索类型',{exact:true})).toHaveValue('portrait')
 await expect(searchPanel.getByLabel('检索来源',{exact:true})).toHaveValue('commons')
 await expect(searchPanel.getByLabel('检索词',{exact:true})).toHaveValue('通用 人物 肖像 正面')
 await expect(searchPanel.locator('.character-results')).toBeVisible()
 await expect(searchPanel.locator('.character-note').filter({hasText:'已从整部作品准备队列转入该候选'})).toBeVisible()
 await expect(searchPanel.locator('.character-result')).toHaveCount(1)
 await expect(searchPanel.locator('.character-result')).toContainText('宜用石雕肖像甲.png')
 await expect(searchPanel.locator('.character-result')).toContainText('许可：CC0 1.0')
 await expect(searchPanel.locator('.character-result')).toContainText('Roman Sculptor')
 await expect(searchPanel.locator('.character-result')).toContainText('Commons #920001')
 await expect(searchPanel.locator('.character-result')).toContainText('已选用为来源')
 await expect(searchPanel.locator('.character-selected-source')).toContainText(portraitSource)
 await expect(searchPanel.locator('.character-commons-meta')).toContainText('宜用石雕肖像甲.png')
 await expect(searchPanel.locator('.character-commons-meta')).toContainText('CC0 1.0')
 await expect(searchPanel.locator('.character-commons-meta')).toContainText('Roman Sculptor')
 await expect(searchPanel.locator('.character-commons-meta')).toContainText('920001')
 await expect(searchPanel.locator('.character-extract')).toContainText('Commons 免费公开图片获取')
 const fetchConsent=searchPanel.getByRole('checkbox',{name:/我确认由我主动获取该 Wikimedia Commons 公开图片/})
 await expect(fetchConsent).not.toBeChecked()
 await expect(searchPanel.getByRole('button',{name:'确认获取公开图片',exact:true})).toBeDisabled()
 await expect(searchPanel.locator('.character-fetched')).toHaveCount(0)
 await expect(searchPanel.locator('.character-success')).toHaveCount(0)

 await expect.poll(()=>searchRequests.length).toBe(2)
 const actions=voiceRequests.map((item:any)=>item?.action)
 expect(actions.filter(action=>action==='character_search')).toHaveLength(2)
 expect(actions.filter(action=>!['list','dub_list','character_search'].includes(action))).toEqual([])
 expect(mutating).toEqual([])
 expect(nonLocal).toEqual([])
 const finalState=await workspace(request)
 expect(finalState.version).toBe(baseline.version)
 expect(finalState.assets).toEqual(baseline.assets)
 expect(finalState.characterProfiles).toEqual(baseline.characterProfiles)
 expect(finalState.projects.find((project:any)=>project.id===projectId).voiceCast??[]).toEqual(baselineCast)

 await page.setViewportSize({width:390,height:844})
 await expect(planPanel).toBeVisible()
 await expect(queue).toBeVisible()
 await expect(searchPanel).toBeVisible()
 await expect(planPanel.getByRole('button',{name:'合并应用到作品选角',exact:true})).toBeVisible()
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true)
})

test('整部作品素材准备：限流返回 429 时立即停止后续查询、不重试且失败可见',async({page,request})=>{
 test.setTimeout(90000)
 const marker=`cp429_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`
 const projectId=`proj_${marker}`,projectTitle=`整部作品限流隔离作品-${marker}`
 await createProject(request,projectId,projectTitle)
 const baseline=await workspace(request)
 const {nonLocal,mutating}=trackPageRequests(page)
 const voiceRequests:any[]=[]
 const searchRequests:any[]=[]
 await mockSpeechRoute(page,voiceRequests,async(body,route)=>{
  searchRequests.push(body)
  if(body.kind==='portrait'){
   return route.fulfill({status:429,contentType:'application/json',body:JSON.stringify({message:'模拟 Wikimedia Commons 限流，已停止请求'})})
  }
  return route.fulfill(ok({results:[{title:'首条成功声音候选',url:'https://example.com/voices/first',snippet:'模拟成功候选',license:'未核验',author:'来源'}],note:'模拟候选未核验'}))
 })

 await openVoiceProject(page,projectId)
 const script=page.getByLabel('每行一句，格式为“说话人：台词”')
 await script.fill('林青：你来了吗？\n苏晚：风起了！\n顾言：夜色渐深，渡口最后一盏灯亮了。')
 const planPanel=page.locator('.cp-panel')
 await expect(planPanel.locator('.cp-row')).toHaveCount(3)
 const queue=page.locator('.casting-search-queue')
 await expect(queue.locator('.csq-tag')).toHaveText('4 个去重缺口 · 本批上限 6')
 await expect(queue.locator('.csq-gap')).toHaveCount(4)
 const portraitGap=queue.locator('.csq-gap').filter({has:page.locator('.csq-kind.portrait')})
 await expect(portraitGap).toHaveCount(1)
 await expect(portraitGap).toContainText('通用 人物 肖像 正面')
 await expect(portraitGap.locator('.csq-role')).toHaveCount(3)
 for(const speaker of ['林青','苏晚','顾言'])await expect(portraitGap.getByRole('checkbox',{name:'角色：'+speaker,exact:true})).toBeChecked()

 await queue.getByRole('button',{name:'选择前 6 个有效查询',exact:true}).click()
 const consent=queue.getByRole('checkbox',{name:/我确认由我主动发起本批外部素材搜索/})
 await consent.check()
 const runButton=queue.getByRole('button',{name:'确认搜索本批（4 个查询）',exact:true})
 await expect(runButton).toBeEnabled()
 await runButton.click()
 await expect.poll(()=>searchRequests.length).toBe(2)
 expect(searchRequests).toEqual([
  {action:'character_search',query:'疑问语气 短句干脆 中文配音 音色',kind:'voice',confirmed:true},
  {action:'character_search',query:'通用 人物 肖像 正面',kind:'portrait',confirmed:true,provider:'commons'},
 ])
 await expect(queue.locator('.csq-results')).toBeVisible()
 await expect(queue.locator('.csq-result-group')).toHaveCount(1)
 await expect(queue.locator('.csq-result-group')).toContainText('首条成功声音候选')
 const stop=queue.locator('.csq-stop')
 await expect(stop).toBeVisible()
 await expect(stop).toHaveClass(/limited/)
 await expect(stop).toContainText('已因限流立即停止后续查询')
 await expect(stop).toContainText('剩余 2 个查询未发送')
 await expect(stop).toContainText('不会自动重试')
 const failures=queue.locator('.csq-failures')
 await expect(failures).toBeVisible()
 await expect(failures.locator('li')).toHaveCount(1)
 await expect(failures).toContainText('肖像 · 通用 人物 肖像 正面')
 await expect(failures).toContainText('（林青、苏晚、顾言）')
 await expect(failures).toContainText('模拟 Wikimedia Commons 限流，已停止请求')
 await expect(failures.locator('.csq-badge.danger')).toHaveText('限流')
 await expect(queue.locator('.csq-status')).toHaveCount(0)
 await expect(consent).not.toBeChecked()
 await expect(runButton).toBeDisabled()
 await page.waitForTimeout(300)
 expect(searchRequests).toHaveLength(2)
 const queries=searchRequests.map((item:any)=>item.query)
 expect(queries).not.toContain('感叹语气 短句干脆 中文配音 音色')
 expect(queries).not.toContain('自然陈述 中文配音 音色')
 await expect(queue.locator('.csq-gap')).toHaveCount(4)
 expect(mutating).toEqual([])
 expect(nonLocal).toEqual([])
 const after=await workspace(request)
 expect(after.version).toBe(baseline.version)
 expect(after.assets).toEqual(baseline.assets)
 expect(after.characterProfiles).toEqual(baseline.characterProfiles)
})

test('整部作品素材准备：已授权声音档案按计划合并应用到真实作品选角并持久化',async({page,request})=>{
 test.setTimeout(90000)
 const marker=`cpapply_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`
 const projectId=`proj_${marker}`,projectTitle=`整部作品选角应用隔离作品-${marker}`
 const profileId=`profile_${marker}`,profileName=`已授权声音档案-${marker}`
 const mockVoiceId='mock_casting_voice',mockVoiceName='模拟清亮女声（占位，非真实）',mockVoiceVersion='1.0.0'
 await createProject(request,projectId,projectTitle)
 const profileSaved=await command(request,'SAVE_CHARACTER_PROFILE',{profile:{id:profileId,revision:0,name:profileName,ageGroup:'',voiceTraits:['疑问语气','短句干脆'],faceShape:'',appearance:'',tags:[],voiceRoleId:mockVoiceId,voiceVersion:mockVoiceVersion,portraitAssetId:'',portraitViews:{},sourceUrl:'',rightsNote:'已获授权仅用于第五阶段整部作品素材准备隔离测试',voiceAllowed:true,portraitAllowed:false}})
 expect(profileSaved.response.ok(),JSON.stringify(profileSaved.body)).toBe(true)
 const seeded=await workspace(request)
 expect(seeded.characterProfiles.find((profile:any)=>profile.id===profileId)).toMatchObject({revision:1,name:profileName,voiceAllowed:true,portraitAllowed:false,voiceRoleId:mockVoiceId,voiceVersion:mockVoiceVersion})
 const baseline=await workspace(request)

 const {nonLocal}=trackPageRequests(page)
 const commandRequests:any[]=[]
 page.on('request',event=>{
  const url=new URL(event.url())
  if(event.method()==='POST'&&url.pathname==='/api/v1/commands')commandRequests.push(event.postDataJSON())
 })
 const voiceRequests:any[]=[]
 const searchRequests:any[]=[]
 await mockSpeechRoute(page,voiceRequests,async(body,route)=>{
  searchRequests.push(body)
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'未确认外部搜索不应发送'})})
 })

 await openVoiceProject(page,projectId)
 const script=page.getByLabel('每行一句，格式为“说话人：台词”')
 await script.fill('林青：你来了吗？')
 const planPanel=page.locator('.cp-panel')
 const row=planPanel.locator('.cp-row').filter({hasText:'林青'})
 await expect(planPanel.locator('.cp-row')).toHaveCount(1)
 await expect(row.locator('.cp-status')).toHaveText('建议应用')
 await expect(row.locator('.cp-status')).toHaveClass(/recommend/)
 await expect(row.locator('section[aria-label="声音准备"]')).toContainText(profileName)
 await expect(row.locator('section[aria-label="声音准备"]')).toContainText('可用')
 await expect(row.locator('section[aria-label="声音准备"]')).toContainText(mockVoiceId)
 await expect(row.locator('section[aria-label="肖像准备"]')).toContainText('缺少可用的人物肖像档案')
 const checkbox=row.getByRole('checkbox')
 await expect(checkbox).toBeEnabled()
 const applyButton=planPanel.getByRole('button',{name:'合并应用到作品选角',exact:true})
 await expect(applyButton).toBeDisabled()
 const queue=page.locator('.casting-search-queue')
 await expect(queue).toBeVisible()
 await expect(queue.locator('.csq-tag')).toHaveText('2 个去重缺口 · 本批上限 6')
 expect(searchRequests).toEqual([])

 await checkbox.check()
 await expect(planPanel.locator('.cp-action-hint')).toContainText('已勾选 1 位说话人')
 await expect(applyButton).toBeEnabled()
 await applyButton.click()
 await expect(page.locator('.toast')).toContainText('已合并应用 1 项选角')
 await expect.poll(async()=>{
  const state=await workspace(request)
  return (state.projects.find((project:any)=>project.id===projectId)?.voiceCast??[]).length
 }).toBe(1)
 const expectedCast=[{speaker:'林青',roleId:mockVoiceId,name:mockVoiceName,version:mockVoiceVersion,profileId,profileRevision:1}]
 const applied=await workspace(request)
 expect(applied.projects.find((project:any)=>project.id===projectId).voiceCast).toEqual(expectedCast)
 expect(applied.assets).toEqual(baseline.assets)
 expect(applied.characterProfiles).toEqual(baseline.characterProfiles)
 expect(commandRequests).toHaveLength(1)
 expect(commandRequests[0]).toMatchObject({type:'SET_VOICE_CAST',payload:{projectId,cast:expectedCast}})
 await expect(row.locator('.cp-status')).toHaveText('保持现有')
 await expect(row.getByRole('checkbox')).toHaveCount(0)
 await expect(applyButton).toBeDisabled()
 expect(searchRequests).toEqual([])

 await openVoiceProject(page,projectId)
 const reloadedScript=page.getByLabel('每行一句，格式为“说话人：台词”')
 await reloadedScript.fill('林青：你来了吗？')
 const reloadedRow=page.locator('.cp-panel .cp-row').filter({hasText:'林青'})
 await expect(reloadedRow.locator('.cp-status')).toHaveText('保持现有')
 await expect(reloadedRow.locator('section[aria-label="声音准备"]')).toContainText(profileName)
 await expect(reloadedRow.locator('.cp-reasons')).toContainText('保留已有有效选角')
 const persisted=await workspace(request)
 expect(persisted.projects.find((project:any)=>project.id===projectId).voiceCast).toEqual(expectedCast)
 const actions=voiceRequests.map((item:any)=>item?.action)
 expect(actions.filter(action=>!['list','dub_list'].includes(action))).toEqual([])
 expect(nonLocal).toEqual([])
 const currentProfile=persisted.characterProfiles.find((profile:any)=>profile.id===profileId)
 const revoked=await command(request,'SAVE_CHARACTER_PROFILE',{profile:{...currentProfile,voiceAllowed:false,portraitAllowed:false}})
 expect(revoked.response.ok(),JSON.stringify(revoked.body)).toBe(true)
})

test('整部作品素材准备：切稿清空确认与选择，在途旧结果返回后丢弃且不再发送剩余查询',async({page,request})=>{
 test.setTimeout(90000)
 const marker=`cpplan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`
 const projectId=`proj_${marker}`,projectTitle=`整部作品切稿隔离作品-${marker}`
 await createProject(request,projectId,projectTitle)
 const baseline=await workspace(request)
 const {nonLocal,mutating}=trackPageRequests(page)
 const voiceRequests:any[]=[]
 const searchRequests:any[]=[]
 let releaseFirst!:()=>void
 const firstGate=new Promise<void>(resolve=>{releaseFirst=resolve})
 let held=false
 let firstDelivered=false
 await mockSpeechRoute(page,voiceRequests,async(body,route)=>{
  searchRequests.push(body)
  if(!held){
   held=true
   await firstGate
   await route.fulfill(ok({results:[{title:'旧稿候选不应保留',url:'https://example.com/voices/old-plan',snippet:'旧稿',license:'未核验',author:'旧稿作者'}],note:'旧稿结果说明'}))
   firstDelivered=true
   return
  }
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'脚本切换后不应继续发送旧批查询'})})
 })

 await openVoiceProject(page,projectId)
 const script=page.getByLabel('每行一句，格式为“说话人：台词”')
 await script.fill('林青：你来了吗？\n苏晚：你去哪了？')
 const planPanel=page.locator('.cp-panel')
 const queue=page.locator('.casting-search-queue')
 await expect(planPanel.locator('.cp-row')).toHaveCount(2)
 await expect(queue.locator('.csq-tag')).toHaveText('2 个去重缺口 · 本批上限 6')
 const consent=queue.getByRole('checkbox',{name:/我确认由我主动发起本批外部素材搜索/})
 await queue.getByRole('button',{name:'选择前 6 个有效查询',exact:true}).click()
 await expect(queue.locator('.csq-toolbar .csq-muted')).toContainText('已选 2 / 6 个不同查询')
 await consent.check()
 await expect(consent).toBeChecked()
 await expect(queue.getByRole('button',{name:'确认搜索本批（2 个查询）',exact:true})).toBeEnabled()
 expect(searchRequests).toEqual([])

 await script.fill('顾言：风起了！')
 await expect(planPanel.locator('.cp-row')).toHaveCount(1)
 await expect(queue.locator('.csq-tag')).toHaveText('2 个去重缺口 · 本批上限 6')
 await expect(queue.locator('.csq-gap')).toHaveCount(2)
 await expect(consent).toHaveCount(0)
 await expect(queue.locator('.csq-toolbar .csq-muted')).toContainText('已选 0 / 6 个不同查询')
 await expect(queue.locator('.csq-preview-box')).toContainText('尚未选择本批查询')
 await expect(queue.getByRole('button',{name:'确认搜索本批（2 个查询）',exact:true})).toHaveCount(0)
 expect(searchRequests).toEqual([])

 await queue.getByRole('button',{name:'选择前 6 个有效查询',exact:true}).click()
 await expect(queue.locator('.csq-toolbar .csq-muted')).toContainText('已选 2 / 6 个不同查询')
 await expect(consent).toBeVisible()
 await expect(consent).not.toBeChecked()
 const runningButton=queue.getByRole('button',{name:'确认搜索本批（2 个查询）',exact:true})
 await expect(runningButton).toBeDisabled()
 await consent.check()
 await expect(consent).toBeChecked()
 await expect(runningButton).toBeEnabled()
 await runningButton.click()
 await expect.poll(()=>searchRequests.length).toBe(1)
 await expect(queue.locator('.csq-status')).toBeVisible()
 await expect(queue.locator('.csq-status')).toContainText('正在按顺序逐个请求现有 character_search')
 await expect(queue.getByRole('button',{name:'本批搜索中…',exact:true})).toBeDisabled()

 await script.fill('顾言：风起了！\n白芷：你来了吗？')
 await expect(planPanel.locator('.cp-row')).toHaveCount(2)
 await expect(queue.locator('.csq-tag')).toHaveText('3 个去重缺口 · 本批上限 6')
 await expect(queue.locator('.csq-gap')).toHaveCount(3)
 await expect(queue.locator('.csq-status')).toHaveCount(0)
 await expect(consent).toHaveCount(0)
 await expect(queue.locator('.csq-toolbar .csq-muted')).toContainText('已选 0 / 6 个不同查询')
 await expect(queue.locator('.csq-preview-box')).toContainText('尚未选择本批查询')
 await expect(queue.getByRole('button',{name:'确认搜索本批（3 个查询）',exact:true})).toHaveCount(0)

 releaseFirst()
 await expect.poll(()=>firstDelivered).toBe(true)
 await page.waitForTimeout(300)
 await expect(queue.locator('.csq-results')).toHaveCount(0)
 await expect(queue).not.toContainText('旧稿候选不应保留')
 await expect(queue).not.toContainText('旧稿结果说明')
 await expect(queue.locator('.csq-failures')).toHaveCount(0)
 await expect(queue.locator('.csq-stop')).toHaveCount(0)
 await expect(queue.locator('.csq-status')).toHaveCount(0)
 await expect(consent).toHaveCount(0)
 await expect(queue.locator('.csq-toolbar .csq-muted')).toContainText('已选 0 / 6 个不同查询')
 await queue.getByRole('button',{name:'选择前 6 个有效查询',exact:true}).click()
 await expect(consent).toBeVisible()
 await expect(consent).not.toBeChecked()
 await expect(queue.getByRole('button',{name:'确认搜索本批（3 个查询）',exact:true})).toBeDisabled()
 await expect(queue.locator('.csq-results')).toHaveCount(0)
 expect(searchRequests).toHaveLength(1)
 expect(searchRequests[0]).toEqual({action:'character_search',query:'感叹语气 短句干脆 中文配音 音色',kind:'voice',confirmed:true})
 expectSafeGenericQuery(searchRequests[0].query,['顾言','白芷','你来了吗','风起了'])
 const actions=voiceRequests.map((item:any)=>item?.action)
 expect(actions.filter(action=>!['list','dub_list','character_search'].includes(action))).toEqual([])
 expect(mutating).toEqual([])
 expect(nonLocal).toEqual([])
 const after=await workspace(request)
 expect(after.version).toBe(baseline.version)
 expect(after.assets).toEqual(baseline.assets)
 expect(after.characterProfiles).toEqual(baseline.characterProfiles)
})
