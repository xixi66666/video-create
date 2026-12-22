import {test,expect,type APIRequestContext,type Locator,type Page,type Response} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {api,useIsolatedBackend} from './support/isolated-backend'

/**
 * 真实隔离后端的「同步剧本角色」验收。
 * 仅在联合测试脚本创建的隔离服务下运行（useIsolatedBackend 校验实例标记与端口）；
 * 本文件真实新建作品，以 SAVE_NODE 保存 N23/N24 草稿（不完成节点，自动完成补齐由后端 H2 集成测试覆盖），
 * 通过真实画布点击「同步剧本角色」并验证刷新持久化、幂等与不自动授权/选角/生成。
 * 可选截图：设置 CANVAS_SHOT_DIR 指向临时目录后输出同步后卡片、角色详情与选型需求跳转截图。
 */

useIsolatedBackend()
test.beforeEach(()=>test.setTimeout(180000))

const SHOT_ROOT=(process.env.CANVAS_SHOT_DIR??'').trim()
const SYNC='SYNC_SCRIPT_CHARACTERS'
const NEW_ROLE='阿青'
const ROLE_BOATMAN='船夫'
const FIXED_CARD_IDS=['script','spoken','storyboard','cast','lottery'] as const
const marker=()=>`${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`

async function fetchWorkspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}

async function postCommand(request:APIRequestContext,type:string,payload:Record<string,unknown>,expectedVersion:number){
 const response=await request.post(api+'/api/v1/commands',{data:{type,payload,expectedVersion}})
 const text=await response.text()
 expect(response.ok(),`${type}: ${text}`).toBe(true)
 return JSON.parse(text).data
}

function projectOf(state:any,id:string){
 const project=state.projects.find((item:any)=>item.id===id)
 expect(project,`作品应存在：${id}`).toBeTruthy()
 return project
}

function isSyncCommandResponse(response:Response){
 if(response.request().method()!=='POST')return false
 if(new URL(response.url()).pathname!=='/api/v1/commands')return false
 try{return response.request().postDataJSON()?.type===SYNC}catch{return false}
}

const spoken={
 narration1:'海雾漫过礁石，灯塔的光在雨夜里一明一灭。',
 linxia:'今晚由我守塔。你听，雾笛响了。',
 laozhou:'记住，灯不是给海看的，是给人看的。',
 narration2:'雨声渐密，一束暖光扫过防波堤。',
 aqing:'船来了，灯别灭。',
}

function n23Draft(){
 return JSON.stringify({
  spokenScript:[
   '第一集 灯塔守望者',
   `旁白：${spoken.narration1}`,
   `林夏：${spoken.linxia}`,
   `老周：${spoken.laozhou}`,
   `旁白：${spoken.narration2}`,
   `${NEW_ROLE}：${spoken.aqing}`,
  ].join('\n'),
  pronunciationGuide:[],
  timingEstimate:12,
  previewRefs:[],
 },null,2)
}

function n24Draft(){
 return JSON.stringify({
  title:'灯塔守望者·分镜稿',
  style:'冷蓝雨夜与暖橙灯光对比',
  shots:[
   {
    id:'S01',action:'雨夜，灯塔光束扫过防波堤，林夏提灯走上湿滑石阶',framing:'远景',durationMs:4200,source:'AI生成',transition:'硬切',
    prompt:'雨夜海边灯塔，暖橙光束扫过防波堤',
    dialogue:[{line:1,speaker:'旁白',text:spoken.narration1}],
    performance:[{actor:'林夏',cue:'雾笛响起',action:'提灯走上石阶'}],
    productionSpec:{keyShot:true,endState:'灯塔光束扫过防波堤'},
   },
   {
    id:'S02',action:'灯塔内部，老周把黄铜钥匙放进林夏掌心',framing:'中景',durationMs:3600,source:'AI生成',transition:'叠化',
    prompt:'灯塔内部，老手把钥匙交给年轻守塔人',
    dialogue:[{line:2,speaker:'林夏',text:spoken.linxia},{line:3,speaker:'老周',text:spoken.laozhou}],
    performance:[{actor:'老周',cue:'交出钥匙',action:'低头看向林夏'}],
    productionSpec:{keyShot:false},
   },
   {
    id:'S03',action:'雨停，船夫站在堤岸抬头望向海面',framing:'中景',durationMs:3000,source:'AI生成',transition:'淡出',
    prompt:'清晨港湾，船夫抬头远望',dialogue:[],
    performance:[{actor:ROLE_BOATMAN,cue:'雾笛响起',action:'抬头望向海面'}],
    productionSpec:{keyShot:false},
   },
   {
    id:'S04',action:'第一艘渔船顺着灯塔光束驶入港湾，阿青指向船影',framing:'全景',durationMs:5000,source:'AI生成',transition:'淡出',
    prompt:'清晨港湾，渔船归航，阿青指向船影',
    dialogue:[{line:4,speaker:'旁白',text:spoken.narration2},{line:5,speaker:NEW_ROLE,text:spoken.aqing}],
    productionSpec:{keyShot:false},
   },
  ],
  assetNeeds:[{needId:'need_lighthouse',label:'雨夜灯塔主视觉'}],
  styleGuideRef:'冷蓝雨夜 / 暖橙灯光',
  animaticRef:'不适用：本用例仅验证已保存草稿同步',
  hardShotTest:'不适用：本用例仅验证已保存草稿同步',
 },null,2)
}

async function settleFrames(page:Page){
 await page.evaluate(async()=>{
  await document.fonts?.ready
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
 })
}

async function canvasFitted(page:Page,canvas:Locator){
 return await canvas.evaluate(root=>{
  const pane=(root.querySelector('.vue-flow') as HTMLElement|null)??root
  const bounds=pane.getBoundingClientRect()
  const cards=Array.from(root.querySelectorAll<HTMLElement>('[data-canvas-id]'))
  if(!cards.length||bounds.width<=0||bounds.height<=0)return false
  return cards.every(card=>{
   const rect=card.getBoundingClientRect()
   return getComputedStyle(card).visibility!=='hidden'&&rect.width>8&&rect.height>8&&rect.left>=bounds.left-2&&rect.right<=bounds.right+2&&rect.top>=bounds.top-2&&rect.bottom<=bounds.bottom+2
  })
 })
}

async function fitCanvas(page:Page,canvas:Locator){
 const fit=page.getByRole('button',{name:'适应画布',exact:true})
 await expect(fit).toBeVisible()
 await expect(fit).toBeEnabled()
 for(let attempt=0;attempt<3;attempt++){
  await fit.click()
  await settleFrames(page)
  try{
   await expect.poll(()=>canvasFitted(page,canvas),{message:'适应画布后全部卡片应完整落在画布区域',timeout:2500}).toBe(true)
   await settleFrames(page)
   return
  }catch(error){
   if(attempt===2)throw error
  }
 }
}

async function settleForShot(page:Page){
 await page.evaluate(async()=>{
  await document.fonts?.ready
  const active=document.activeElement as HTMLElement|null
  if(active&&typeof active.blur==='function')active.blur()
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
 })
 await page.mouse.move(3,3)
}

async function captureShot(page:Page,name:string){
 if(!SHOT_ROOT)return
 fs.mkdirSync(SHOT_ROOT,{recursive:true})
 await settleForShot(page)
 await page.screenshot({path:path.join(SHOT_ROOT,`${name}.png`),fullPage:false,animations:'disabled'})
}

test('真实新建项目保存 N23/N24 草稿后同步：角色与 N27 STILL 选型需求持久化，重复同步幂等',async({page,request})=>{
 const suffix=marker()
 const projectId=`p_script_chars_${suffix}`
 const title=`剧本角色同步验收 ${suffix}`

 let state=await fetchWorkspace(request)
 state=await postCommand(request,'CREATE_PROJECT',{id:projectId,title},state.version)
 const n23=n23Draft(),n24=n24Draft()
 state=await postCommand(request,'SAVE_NODE',{projectId,nodeId:'N23',text:n23,complete:false},state.version)
 state=await postCommand(request,'SAVE_NODE',{projectId,nodeId:'N24',text:n24,complete:false},state.version)

 const beforeSync=await fetchWorkspace(request)
 const beforeProject=projectOf(beforeSync,projectId)
 const baselineVersion=beforeSync.version
 const baselineNodes=JSON.stringify(beforeProject.nodes)
 const assetsBefore=JSON.stringify(beforeSync.assets)
 const otherProjectsBefore=JSON.stringify(beforeSync.projects.filter((item:any)=>item.id!==projectId))
 expect(beforeProject.nodes.N23.status).toBe('DRAFT')
 expect(beforeProject.nodes.N24.status).toBe('DRAFT')
 expect(beforeProject.nodes.N23.draft).toBe(n23)
 expect(beforeProject.nodes.N24.draft).toBe(n24)
 expect(beforeProject.nodes.N23.output).toBe('')
 expect(beforeProject.nodes.N24.output).toBe('')
 expect(beforeProject.visualWorkbench?.characters??[]).toEqual([])
 expect(beforeProject.visualWorkbench?.needs??[]).toEqual([])

 // 进入真实画布：同步前没有自动创建的角色或选型需求卡
 await page.goto(`/projects/${projectId}/canvas`)
 const canvas=page.locator('.creative-canvas')
 await expect(canvas).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(canvas.locator(`[data-canvas-id="${id}"]`)).toHaveCount(1)
 await expect(canvas.locator('[data-canvas-id^="character:"]')).toHaveCount(0)
 await expect(canvas.locator('[data-canvas-id^="need:"]')).toHaveCount(0)
 await fitCanvas(page,canvas)

 // 从人物库详情手动点击「同步剧本角色」，捕获真实请求合同
 await canvas.locator('[data-canvas-id="cast"]').click()
 const inspector=page.locator('.canvas-inspector')
 await expect(inspector).toBeVisible()
 const syncButton=inspector.getByRole('button',{name:'同步剧本角色',exact:true})
 await expect(syncButton).toBeVisible()
 await expect(syncButton).toBeEnabled()
 const [response]=await Promise.all([page.waitForResponse(isSyncCommandResponse),syncButton.click()])
 const responseText=await response.text()
 expect(response.status(),responseText).toBe(200)
 const requestBody=response.request().postDataJSON()
 expect(requestBody.type).toBe(SYNC)
 expect(Object.keys(requestBody.payload??{}).sort()).toEqual(['projectId'])
 expect(requestBody.payload.projectId).toBe(projectId)
 expect(requestBody.expectedVersion).toBe(baselineVersion)
 const responseBody=JSON.parse(responseText).data
 expect(responseBody.version).toBe(baselineVersion+1)
 await expect(inspector).toContainText(NEW_ROLE)
 await expect(inspector).toContainText('待选型')

 // 持久化结果：草稿节点保持 DRAFT/未完成，角色与 N27 STILL 选型需求补齐，旁白不入库
 const afterSync=await fetchWorkspace(request)
 expect(afterSync.version).toBe(baselineVersion+1)
 const project=projectOf(afterSync,projectId)
 expect(JSON.stringify(project.nodes)).toBe(baselineNodes)
 expect(project.visualWorkbench,'同步后应写入 visualWorkbench').toBeTruthy()
 const wb=project.visualWorkbench
 const characters=wb.characters as any[]
 const needs=wb.needs as any[]
 expect(Array.isArray(characters)).toBe(true)
 expect(Array.isArray(needs)).toBe(true)
 expect(project.voiceCast??[]).toEqual([])
 expect(project.creativeCanvas).toBeUndefined()
 expect(project.approvals).toEqual({})
 expect(project.bindings).toEqual({})
 expect(project.nodeBindings).toEqual({})
 const {updatedAt:_updatedAtA,visualWorkbench:_wbA,...afterProjectRest}=project
 const {updatedAt:_updatedAtB,visualWorkbench:_wbB,...beforeProjectRest}=beforeProject
 expect(afterProjectRest).toEqual(beforeProjectRest)
 expect(afterSync.assets).toEqual(JSON.parse(assetsBefore))
 expect(afterSync.projects.filter((item:any)=>item.id!==projectId)).toEqual(JSON.parse(otherProjectsBefore))
 for(const key of Object.keys(beforeSync)){
  if(key==='version'||key==='projects')continue
  expect(afterSync[key],`顶层字段 ${key} 不应被角色同步改动`).toEqual(beforeSync[key])
 }

 expect(characters).toHaveLength(4)
 expect(needs).toHaveLength(4)
 const byName=new Map<string,any>(characters.map((character:any)=>[character.name,character]))
 expect(new Set(byName.keys())).toEqual(new Set(['林夏','老周',NEW_ROLE,ROLE_BOATMAN]))
 for(const noise of ['旁白','画外音']){
  expect(byName.has(noise),`旁白噪音不应建档：${noise}`).toBe(false)
 }
 const expected:Record<string,{lineCount:number;shotIds:string[]}>={
  '林夏':{lineCount:1,shotIds:['S01','S02']},
  '老周':{lineCount:1,shotIds:['S02']},
  [NEW_ROLE]:{lineCount:1,shotIds:['S04']},
  [ROLE_BOATMAN]:{lineCount:0,shotIds:['S03']},
 }
 const needIds=new Set<string>()
 for(const character of characters){
  expect(typeof character.id).toBe('string')
  expect(character.id).toMatch(/^[\p{L}\p{N}_.-]{1,120}$/u)
  expect(typeof character.description).toBe('string')
  expect(character.views).toEqual({})
  expect(Number.isInteger(character.revision)).toBe(true)
  expect(character.revision).toBeGreaterThanOrEqual(0)
  expect(typeof character.updatedAt).toBe('string')
  expect(character.profileId).toBeUndefined()
  expect(character.profileRevision).toBeUndefined()
  expect(character.voiceAllowed).toBeUndefined()
  expect(character.portraitAllowed).toBeUndefined()
  const role=character.scriptRole
  expect(role,`角色 ${character.name} 应带 scriptRole`).toBeTruthy()
  expect(Object.keys(role).sort()).toEqual(['lineCount','name','needId','shotIds'])
  expect(role.name).toBe(character.name)
  expect(role.lineCount).toBe(expected[character.name].lineCount)
  expect([...role.shotIds].sort()).toEqual([...expected[character.name].shotIds].sort())
  expect(typeof role.needId).toBe('string')
  expect(role.needId).toMatch(/^[A-Za-z0-9_-]{1,100}$/)
  expect(needIds.has(role.needId),'不同角色不应共用同一条选型需求').toBe(false)
  needIds.add(role.needId)
  const need=needs.find((item:any)=>item.id===role.needId)
  expect(need,`角色 ${character.name} 的 needId 应指向存在的需求`).toBeTruthy()
  expect(need.title).toBe(`人物选型 · ${character.name}`)
  expect(need.productionNodeId).toBe('N27')
  expect(need.motionIntent).toBe('STILL')
  expect(Number.isInteger(need.revision)).toBe(true)
  expect(typeof need.createdAt).toBe('string')
 }
 expect(needIds.size).toBe(4)
 expect(new Set(needs.map((item:any)=>item.title))).toEqual(new Set(['人物选型 · 林夏','人物选型 · 老周',`人物选型 · ${NEW_ROLE}`,`人物选型 · ${ROLE_BOATMAN}`]))
 // 不自动授权、选角、生成或补素材
 expect(wb.batches??[]).toEqual([])
 expect(wb.candidates??[]).toEqual([])
 expect(wb.placements??[]).toEqual([])

 // 原有视图校验仍须通过才能手动保存角色（views:{} 不允许）
 const rejected=await request.post(api+'/api/v1/commands',{
  data:{type:'SAVE_VISUAL_CHARACTER',payload:{projectId,id:'char_manual_empty',name:'手工空视图',description:'',views:{}},expectedVersion:afterSync.version},
 })
 const rejectedText=await rejected.text()
 expect(rejected.status(),rejectedText).toBe(400)
 expect(JSON.parse(rejectedText).message).toMatch(/视图/)
 const afterRejected=await fetchWorkspace(request)
 expect(afterRejected.version).toBe(afterSync.version)

 // 刷新页面后角色卡与选型需求卡仍在，待选型角色可查看选型需求并跳转
 await page.reload()
 await expect(canvas).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(canvas.locator(`[data-canvas-id="${id}"]`)).toHaveCount(1)
 await fitCanvas(page,canvas)
 for(const character of characters){
  const card=canvas.locator(`[data-canvas-id="character:${character.id}"]`)
  await expect(card,`刷新后应显示角色卡 ${character.name}`).toBeVisible()
  await expect(card).toContainText(character.name)
  const needCard=canvas.locator(`[data-canvas-id="need:${character.scriptRole.needId}"]`)
  await expect(needCard,`刷新后应显示选型需求卡 ${character.name}`).toBeVisible()
  await expect(needCard).toContainText(`人物选型 · ${character.name}`)
 }
 const aqing=byName.get(NEW_ROLE)
 const aqingCard=canvas.locator(`[data-canvas-id="character:${aqing.id}"]`)
 await expect(aqingCard).toContainText('待选型')
 await captureShot(page,'script-characters-backend-synced')
 await aqingCard.click()
 const reopened=page.locator('.canvas-inspector')
 await expect(reopened).toBeVisible()
 await expect(reopened.locator('.visual-inspector')).toHaveAttribute('data-inspector-kind','character')
 await expect(reopened.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref',aqing.id)
 await expect(reopened).toContainText(NEW_ROLE)
 await expect(reopened).toContainText('待选型')
 const viewNeed=reopened.getByRole('button',{name:'查看选型需求',exact:true})
 await expect(viewNeed).toBeVisible()
 await expect(viewNeed).toBeEnabled()
 await captureShot(page,'script-characters-backend-character-detail')
 await viewNeed.click()
 await expect.poll(()=>reopened.locator('.visual-inspector').getAttribute('data-inspector-kind'),{message:'查看选型需求应切换到需求详情'}).toBe('need')
 await expect(reopened.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref',aqing.scriptRole.needId)
 await expect(reopened).toContainText(`人物选型 · ${NEW_ROLE}`)
 await expect(reopened).toContainText('N27')
 await captureShot(page,'script-characters-backend-need-detail')

 // 幂等：再次同步不重复创建角色或选型需求，关联与内容保持稳定
 const beforeSecond=await fetchWorkspace(request)
 const second=await postCommand(request,SYNC,{projectId},beforeSecond.version)
 expect(second.version).toBeGreaterThanOrEqual(beforeSecond.version)
 const afterSecond=await fetchWorkspace(request)
 const projectAgain=projectOf(afterSecond,projectId)
 const wbAgain=projectAgain.visualWorkbench
 const charactersAgain=wbAgain.characters as any[]
 const needsAgain=wbAgain.needs as any[]
 expect(charactersAgain).toHaveLength(characters.length)
 expect(needsAgain).toHaveLength(needs.length)
 expect(new Set(charactersAgain.map((item:any)=>item.id))).toEqual(new Set(characters.map((item:any)=>item.id)))
 expect(new Set(needsAgain.map((item:any)=>item.id))).toEqual(new Set(needs.map((item:any)=>item.id)))
 const characterSignature=(item:any)=>JSON.stringify({id:item.id,name:item.name,description:item.description,views:item.views,scriptRole:item.scriptRole})
 const needSignature=(item:any)=>JSON.stringify({id:item.id,title:item.title,description:item.description??'',productionNodeId:item.productionNodeId,motionIntent:item.motionIntent})
 expect(new Set(charactersAgain.map(characterSignature))).toEqual(new Set(characters.map(characterSignature)))
 expect(new Set(needsAgain.map(needSignature))).toEqual(new Set(needs.map(needSignature)))
 expect(JSON.stringify(projectAgain.nodes)).toBe(baselineNodes)
 expect(projectAgain.voiceCast??[]).toEqual([])
 expect(afterSecond.assets).toEqual(JSON.parse(assetsBefore))
})
