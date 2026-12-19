import {test,expect} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'

useIsolatedBackend()

test('整部作品准备批量应用合并两人选角、换稿清空确认且N23到配音再到协作运行不自动启动',async({page,request})=>{
 test.setTimeout(90000)
 const marker=`${Date.now().toString(36)}${Math.random().toString(36).slice(2,6)}`
 const projectId=`batch_proj_${marker}`
 const projectTitle=`批量选角隔离验收-${marker}`
 const voiceVersion='1.0.0'
 const roleAId=`voice_q_${marker}`,roleBId=`voice_ex_${marker}`
 const voiceAName=`清亮疑问女声-${marker}`,voiceBName=`沉稳感叹男声-${marker}`
 const profileAId=`profile_q_${marker}`,profileBId=`profile_ex_${marker}`
 const profileAName=`疑问短句角色-${marker}`,profileBName=`感叹长句角色-${marker}`
 const rightsNote=`已获得模拟授权，仅用于隔离批量选角验收 ${marker}`
 const legacyCast={speaker:'旧角色',roleId:'legacy_voice',name:'旧版旁白',version:'0.9.0'}
 const expectedCast=[
  legacyCast,
  {speaker:'甲',roleId:roleAId,name:voiceAName,version:voiceVersion,profileId:profileAId,profileRevision:1},
  {speaker:'乙',roleId:roleBId,name:voiceBName,version:voiceVersion,profileId:profileBId,profileRevision:1},
 ]
 const scriptReady='甲：可以吗？\n乙：今天的风真是太舒服了，我们马上出发吧！'
 const scriptEdited='甲：真的可以吗？\n乙：今天的风真是太舒服了，我们马上就出发吧！'

 const workspace=async():Promise<any>=>((await(await request.get(api+'/api/v1/workspace')).json()).data)
 let state=await workspace()
 let version=state.version
 async function command(type:string,payload:Record<string,unknown>){
  const response=await request.post(api+'/api/v1/commands',{data:{type,expectedVersion:version,payload}})
  const body=await response.json().catch(()=>({}))
  expect(response.ok(),`${type} ${JSON.stringify(body)}`).toBe(true)
  state=body.data
  version=state.version
  return state
 }
 await command('CREATE_PROJECT',{id:projectId,title:projectTitle,brief:'隔离测试批量选角，不调用付费模型',template:'SCREENCAST'})
 for(const profile of [
  {id:profileAId,name:profileAName,voiceTraits:['疑问语气','短句干脆'],voiceRoleId:roleAId},
  {id:profileBId,name:profileBName,voiceTraits:['感叹语气','长句连贯'],voiceRoleId:roleBId},
 ]){
  await command('SAVE_CHARACTER_PROFILE',{profile:{
   ...profile,revision:0,ageGroup:'',faceShape:'',appearance:'',tags:[],
   voiceVersion,portraitAssetId:'',portraitAllowed:false,sourceUrl:'',rightsNote,voiceAllowed:true,
  }})
 }
 await command('SET_VOICE_CAST',{projectId,cast:[legacyCast]})

 const voiceRequests:any[]=[]
 const forbiddenVoiceActions=['character_search','character_extract','portrait_fetch','extract','speak','dub_start','dub_auto_start','audio','select','rename']
 await page.route('**/api/v1/speech/voice',async route=>{
  const body:any=route.request().postDataJSON()
  voiceRequests.push(body)
  if(body?.action==='list'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{mimoConfigured:false,storage:'local',roles:[
    {id:roleAId,name:voiceAName,version:voiceVersion,selected:1,clips:[],samples:[]},
    {id:roleBId,name:voiceBName,version:voiceVersion,selected:1,clips:[],samples:[]},
   ]}})})
  }
  if(body?.action==='dub_list'){
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:{runs:[]}})})
  }
  return route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'隔离批量选角用例仅允许角色库与配音记录读取'})})
 })

 const commands:any[]=[]
 const agentStarts:string[]=[]
 const generationRequests:string[]=[]
 page.on('request',req=>{
  const url=new URL(req.url())
  if(req.method()==='POST'&&url.pathname==='/api/v1/commands'){
   try{const body:any=req.postDataJSON();if(body?.type==='SET_VOICE_CAST')commands.push(body)}catch{}
  }
  if(req.method()==='POST'&&url.pathname==='/api/v1/agent-runs')agentStarts.push(url.pathname)
  if(req.method()==='POST'&&/^\/api\/v1\/(?:visual-jobs|comfy-runs|media-jobs|external\/)/.test(url.pathname))generationRequests.push(`${req.method()} ${url.pathname}`)
 })
 const expectContextUrl=(pathname:string,nodeId:string)=>expect.poll(()=>{
  const url=new URL(page.url())
  return `${url.pathname}|${url.searchParams.get('projectId')}|${url.searchParams.get('node')}`
 }).toBe(`${pathname}|${projectId}|${nodeId}`)

 await page.goto('/projects/'+encodeURIComponent(projectId)+'?node=N23')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.locator('.node-id')).toHaveText('N23')
 const voiceLink=page.locator('.workspace-heading .heading-actions').getByRole('link',{name:'配音工作台',exact:true})
 await expect(voiceLink).toBeVisible()
 await voiceLink.click()
 await expectContextUrl('/voice','N23')
 await expect(page.getByRole('heading',{name:'配音工作台',exact:true})).toBeVisible()
 await expect(page.locator('.voice-role').filter({hasText:voiceAName})).toBeVisible()
 await expect(page.locator('.voice-role').filter({hasText:voiceBName})).toBeVisible()

 const scriptInput=page.getByLabel('每行一句，格式为“说话人：台词”')
 const applyButton=page.getByRole('button',{name:'合并应用到作品选角',exact:true})
 const checkboxFor=(speaker:string)=>page.getByRole('checkbox',{name:speaker,exact:true})
 await scriptInput.fill(scriptReady)
 await expect(page.locator('.cp-row')).toHaveCount(2)
 await expect(page.locator('.cp-row .cp-status')).toHaveText(['建议应用','建议应用'])
 await checkboxFor('甲').check()
 await checkboxFor('乙').check()
 await expect(checkboxFor('甲')).toBeChecked()
 await expect(checkboxFor('乙')).toBeChecked()
 await expect(applyButton).toBeEnabled()

 await scriptInput.fill(scriptEdited)
 await expect(page.locator('.cp-row')).toHaveCount(2)
 await expect(checkboxFor('甲')).not.toBeChecked()
 await expect(checkboxFor('乙')).not.toBeChecked()
 await expect(applyButton).toBeDisabled()
 expect(commands).toHaveLength(0)

 await scriptInput.fill(scriptReady)
 await expect(page.locator('.cp-row .cp-status')).toHaveText(['建议应用','建议应用'])
 await checkboxFor('甲').check()
 await checkboxFor('乙').check()
 await expect(applyButton).toBeEnabled()
 await applyButton.click()
 await expect(page.locator('.toast')).toContainText('已合并应用 2 项选角')
 await expect(page.locator('.cp-row .cp-status')).toHaveText(['保持现有','保持现有'])
 await expect(applyButton).toBeDisabled()
 await expect.poll(()=>commands.length).toBe(1)
 expect(commands[0]).toMatchObject({type:'SET_VOICE_CAST',payload:{projectId,cast:expectedCast}})
 expect(commands[0].payload.cast).toEqual(expectedCast)
 const afterApply=await workspace()
 expect(afterApply.projects.find((item:any)=>item.id===projectId).voiceCast).toEqual(expectedCast)

 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'配音工作台',exact:true})).toBeVisible()
 await expect(page.locator('.voice-role').filter({hasText:voiceAName})).toBeVisible()
 const castList=page.locator('.voice-cast-list')
 await expect(castList).toContainText('旧角色')
 await expect(castList).toContainText('旧版旁白')
 await expect(castList).toContainText('v0.9.0')
 await expect(castList).toContainText(`甲 · ${voiceAName}`)
 await expect(castList).toContainText(`乙 · ${voiceBName}`)
 await expect(castList).toContainText('档案 v1')
 const afterReload=await workspace()
 expect(afterReload.projects.find((item:any)=>item.id===projectId).voiceCast).toEqual(expectedCast)

 await page.getByLabel('每行一句，格式为“说话人：台词”').fill(scriptReady)
 await expect(page.locator('.cp-row')).toHaveCount(2)
 await expect(page.locator('.cp-row .cp-status')).toHaveText(['保持现有','保持现有'])
 await expect(checkboxFor('甲')).toHaveCount(0)
 await expect(checkboxFor('乙')).toHaveCount(0)
 const expertLink=page.getByRole('link',{name:/交给专家/})
 await expect(expertLink).toBeVisible()
 const expertHref=await expertLink.getAttribute('href')
 expect(expertHref).toBeTruthy()
 const expertUrl=new URL(expertHref??'','http://127.0.0.1')
 expect(expertUrl.pathname).toBe('/runs')
 expect(expertUrl.searchParams.get('projectId')).toBe(projectId)
 expect(expertUrl.searchParams.get('node')).toBe('N23')
 await expertLink.click()
 await expectContextUrl('/runs','N23')
 await expect(page.getByRole('combobox',{name:'作品',exact:true})).toHaveValue(projectId)
 await expect(page.getByRole('combobox',{name:'节点',exact:true})).toHaveValue('N23')

 const finalState=await workspace()
 const finalProject=finalState.projects.find((item:any)=>item.id===projectId)
 expect(finalProject.voiceCast).toEqual(expectedCast)
 expect(finalProject.nodes.N23).toMatchObject({status:'NOT_STARTED',revision:0})
 expect(commands).toHaveLength(1)
 expect(agentStarts).toEqual([])
 expect(generationRequests).toEqual([])
 expect(voiceRequests.filter((item:any)=>forbiddenVoiceActions.includes(item.action))).toEqual([])
 expect(voiceRequests.every((item:any)=>['list','dub_list'].includes(item.action))).toBe(true)
})
