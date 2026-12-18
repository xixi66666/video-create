import {test,expect,type APIRequestContext,type Page} from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import path from 'node:path'
import {api,useIsolatedBackend} from './support/isolated-backend'

useIsolatedBackend()
test.beforeEach(()=>test.setTimeout(120000))

let sequence=0
let shotDir=''
const suffix=()=>`${Date.now().toString(36)}_${++sequence}`
function shot(name:string){if(!shotDir){shotDir=fs.mkdtempSync(path.join(os.tmpdir(),'creator-workflow-e2e-'));console.log('工作流隔离联调截图临时目录：'+shotDir)}return path.join(shotDir,name)}

const SAMPLE_ROWS=[
 {date:'2026-01-05',close:100},{date:'2026-01-06',close:101.2},{date:'2026-01-07',close:100.6},
 {date:'2026-01-08',close:102.4},{date:'2026-01-09',close:103.1},{date:'2026-01-10',close:102.75},
 {date:'2026-01-11',close:104.3},{date:'2026-01-12',close:105},{date:'2026-01-13',close:104.55},
 {date:'2026-01-14',close:106.2},{date:'2026-01-15',close:107.4},{date:'2026-01-16',close:106.85},
 {date:'2026-01-17',close:108.1},{date:'2026-01-18',close:109.25},{date:'2026-01-19',close:108.9},
 {date:'2026-01-20',close:110.35},{date:'2026-01-21',close:111.6},{date:'2026-01-22',close:110.95},
 {date:'2026-01-23',close:112.4},{date:'2026-01-24',close:113.2}
]
const SAMPLE_INPUT_JSON=JSON.stringify({source:'虚构样本（非真实行情，仅用于演示）',symbol:'FRAME-DEMO',rows:SAMPLE_ROWS})

async function workspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 expect(response.ok(),await response.text()).toBe(true)
 return (await response.json()).data
}
async function rawCommand(request:APIRequestContext,type:string,payload:Record<string,unknown>,expectedVersion?:number){
 const version=expectedVersion??(await workspace(request)).version
 return request.post(api+'/api/v1/commands',{data:{type,payload,expectedVersion:version}})
}
async function commandOk(request:APIRequestContext,type:string,payload:Record<string,unknown>,expectedVersion?:number){
 const response=await rawCommand(request,type,payload,expectedVersion)
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}
async function expectRejected(request:APIRequestContext,type:string,payload:Record<string,unknown>,status:number,expectedVersion?:number){
 const before=await workspace(request)
 const response=await rawCommand(request,type,payload,expectedVersion)
 const text=await response.text()
 expect(response.status(),text).toBe(status)
 return {body:JSON.parse(text),before}
}
function customFlow(id:string,version:number,name:string,steps:unknown[],extra:Record<string,unknown>={}){
 return {id,name,description:'隔离联调自建流程，仅使用合成样本与虚构数据。',version,baseTemplate:'SCREENCAST',steps,...extra}
}
function nodeStep(id:string,componentId:string,name:string,x:number,y:number,dependsOn:string[],extra:Record<string,unknown>={}){
 return {id,componentId,name,x,y,dependsOn,...extra}
}
const sourceStep={id:'src',componentId:'common.source',name:'来源材料',x:40,y:40,dependsOn:[],condition:'ALWAYS',source:'公开来源说明',prompt:'整理来源'}
const reviewStep={id:'review',componentId:'common.review',name:'人工确认',x:360,y:40,dependsOn:['src'],condition:'ALWAYS'}
const artStep={id:'art',componentId:'common.art',name:'场景美术',x:680,y:40,dependsOn:['review'],condition:'ALWAYS'}

async function expectNoHorizontalOverflow(page:Page,label:string){
 const sizes=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,inner:window.innerWidth}))
 expect(sizes.scroll,label+' 不应出现横向滚动').toBeLessThanOrEqual(sizes.inner)
}

test('工作流中心预设、复制、从零可视化搭建、版本历史与错误拒绝',async({page,request})=>{
 const marker=suffix()
 const flowName=`联调自建流程 ${marker}`
 await page.goto('/flows')
 await expect(page.getByRole('heading',{name:'工作流中心'})).toBeVisible()
 await expect(page.locator('.flow-card-item.preset')).toHaveCount(4)
 for(const name of ['财经解读','古风叙事','科技评测','历史科普'])await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()
 await page.screenshot({path:shot('flows-desktop.png'),animations:'disabled'})

 // 只读预览预设
 const financeCard=page.locator('.flow-card-item').filter({hasText:'财经解读'}).first()
 await financeCard.getByRole('button',{name:'只读预览'}).click()
 const previewDialog=page.locator('dialog[open]')
 await expect(previewDialog).toContainText('流程预览 · 财经解读')
 await expect(previewDialog.locator('.preview-step')).toHaveCount(12)
 await previewDialog.locator('.dialog-header .icon-btn').click()
 await expect(page.locator('dialog[open]')).toHaveCount(0)

 // 复制预设为个人流程：新 ID、v1、步骤深拷贝，预设本身不被写入
 await financeCard.getByRole('button',{name:'复制为我的流程'}).click()
 await expect(page.locator('.flow-card-item.mine').filter({hasText:'财经解读（我的流程）'}).first()).toBeVisible()
 let state=await workspace(request)
 const copied=state.workflows.find((flow:any)=>flow.name==='财经解读（我的流程）'&&flow.id.startsWith('wf_'))
 expect(copied).toBeTruthy()
 expect(copied.version).toBe(1)
 expect(copied.steps).toHaveLength(12)
 expect(state.workflows.some((flow:any)=>flow.id==='finance')).toBe(false)

 // 从零新建：添加组件、编辑名称/来源/提示/条件、属性面板连线
 await page.getByRole('button',{name:'新建工作流'}).click()
 await expect(page.locator('.flow-editor')).toBeVisible()
 await page.locator('.flow-name-field input').fill(flowName)
 await page.locator('.editor-description input').fill('从空白搭建的隔离联调流程')

 await page.getByRole('button',{name:'添加组件 来源材料',exact:true}).click()
 await page.getByPlaceholder('步骤名称').fill('素材整理')
 await page.getByPlaceholder('数据来源、依据或补充说明。不要填写密钥或账号。').fill('合成来源说明，不含真实资料')
 await page.getByPlaceholder('给这一步的制作要求、风格或核对重点（可选）。').fill('整理结构化材料并保留出处')

 await page.getByRole('button',{name:'添加组件 人工确认',exact:true}).click()
 await page.getByPlaceholder('步骤名称').fill('人工确认来源')
 await page.locator('.flow-inspector .inspector-field select').first().selectOption('DOUYIN')
 const upstream=page.getByLabel('选择上游步骤')
 const sourceValue=await upstream.locator('option',{hasText:'素材整理'}).getAttribute('value')
 await upstream.selectOption(sourceValue!)
 await page.getByRole('button',{name:'添加依赖',exact:true}).click()
 await expect(page.locator('.dep-row')).toContainText('素材整理')

 await page.getByRole('button',{name:'添加组件 场景美术',exact:true}).click()
 await page.getByPlaceholder('步骤名称').fill('场景美术规则')
 const upstream2=page.getByLabel('选择上游步骤')
 const reviewValue=await upstream2.locator('option',{hasText:'人工确认来源'}).getAttribute('value')
 await upstream2.selectOption(reviewValue!)
 await page.getByRole('button',{name:'添加依赖',exact:true}).click()
 await expect(page.locator('.dep-row')).toContainText('人工确认来源')

 // 画布连线错误拒绝：后锚点指向早锚点应提示错误，自环被画布阻止
 await page.getByRole('button',{name:'从 场景美术规则 连出依赖'}).click()
 await page.getByRole('button',{name:'把连线接到 素材整理'}).click()
 await expect(page.locator('.toast.error')).toContainText('不能依赖顺序更晚的步骤')
 await page.getByRole('button',{name:'从 场景美术规则 连出依赖'}).click()
 await page.getByRole('button',{name:'把连线接到 场景美术规则'}).click()
 await expect(page.locator('.canvas-feedback')).toContainText('步骤不能依赖自己')
 await expect(page.locator('.flow-card')).toHaveCount(3)

 await page.screenshot({path:shot('flow-editor-desktop.png'),animations:'disabled'})

 // 保存 v1
 await page.getByRole('button',{name:'保存版本',exact:true}).click()
 await expect(page.locator('.flow-editor')).toHaveCount(0)
 await expect.poll(async()=>{
  const snapshot=await workspace(request)
  return snapshot.workflows.some((flow:any)=>flow.id.startsWith('wf_')&&flow.name===flowName&&flow.version===1)
 }).toBe(true)
 state=await workspace(request)
 const v1=state.workflows.find((flow:any)=>flow.name===flowName&&flow.version===1)
 expect(v1.id).toMatch(/^wf_/)
 expect(v1.steps).toHaveLength(3)
 const savedSource=v1.steps.find((step:any)=>step.componentId==='common.source')
 expect(savedSource.name).toBe('素材整理')
 expect(savedSource.source).toContain('合成来源说明')
 expect(savedSource.prompt).toContain('整理结构化材料')
 const savedReview=v1.steps.find((step:any)=>step.componentId==='common.review')
 expect(savedReview.condition).toBe('DOUYIN')
 expect(savedReview.dependsOn).toEqual(['common_source'])
 expect(v1.steps.find((step:any)=>step.componentId==='common.art').dependsOn).toEqual(['common_review'])
 const v1Snapshot=JSON.stringify(v1)

 // 编辑最新版另存 v2：不修改 v1
 const mineCard=page.locator('.flow-card-item.mine').filter({hasText:flowName}).first()
 await mineCard.getByRole('button',{name:'编辑最新版'}).click()
 await expect(page.locator('.editor-version')).toContainText('从 v1 另存')
 await page.locator('.flow-card').filter({hasText:'素材整理'}).click()
 await page.getByPlaceholder('步骤名称').fill('素材整理修订')
 await page.getByRole('button',{name:'保存版本',exact:true}).click()
 await expect(page.locator('.flow-editor')).toHaveCount(0)
 await expect.poll(async()=>{
  const snapshot=await workspace(request)
  return snapshot.workflows.some((flow:any)=>flow.id===v1.id&&flow.version===2)
 }).toBe(true)
 state=await workspace(request)
 const versions=state.workflows.filter((flow:any)=>flow.id===v1.id).sort((a:any,b:any)=>a.version-b.version)
 expect(versions).toHaveLength(2)
 expect(JSON.stringify(versions[0])).toBe(v1Snapshot)
 expect(versions[1].steps.find((step:any)=>step.componentId==='common.source').name).toBe('素材整理修订')

 // 浏览历史并从旧版使用：弹窗显示 v1 快照
 await mineCard.getByRole('button',{name:'浏览历史'}).click()
 const historyDialog=page.locator('dialog[open]')
 await expect(historyDialog.locator('.history-item')).toHaveCount(2)
 await expect(historyDialog.locator('.history-item').first()).toContainText('v2')
 await expect(historyDialog.locator('.history-item').first()).toContainText('最新版')
 await expect(historyDialog.locator('.history-item').last()).toContainText('v1')
 await historyDialog.locator('.history-item').last().getByRole('button',{name:'使用此版'}).click()
 const pickDialog=page.locator('dialog[open]').filter({hasText:'从一个好想法开始'})
 await expect(pickDialog.locator('.workflow-pick-preview')).toContainText(flowName)
 await expect(pickDialog.locator('.workflow-pick-preview')).toContainText('v1')
 await pickDialog.locator('.dialog-header .icon-btn').click()
 await expect(page.locator('dialog[open]')).toHaveCount(0)

 // 保存前校验错误拒绝：指标必须直接依赖行情输入
 await page.getByRole('button',{name:'新建工作流'}).click()
 await page.locator('.flow-name-field input').fill('非法指标流程 '+marker)
 await page.getByRole('button',{name:'添加组件 指标计算',exact:true}).click()
 await page.getByRole('button',{name:'保存版本',exact:true}).click()
 await expect(page.locator('.editor-errors')).toContainText('指标必须恰有一个直接依赖 market.input')
 await expect(page.locator('.flow-editor')).toBeVisible()
 await page.locator('.editor-head-right').getByRole('button',{name:'取消'}).click()
 await expect(page.locator('dialog[open]')).toContainText('还有未保存的更改')
 await page.getByRole('button',{name:'放弃更改并离开'}).click()
 await expect(page.locator('.flow-editor')).toHaveCount(0)

 // 窄屏检查与截图
 await page.setViewportSize({width:390,height:844})
 await expectNoHorizontalOverflow(page,'工作流中心窄屏')
 await page.screenshot({path:shot('flows-mobile.png'),animations:'disabled'})
 await mineCard.getByRole('button',{name:'编辑最新版'}).click()
 await expect(page.locator('.flow-editor')).toBeVisible()
 await expectNoHorizontalOverflow(page,'工作流设计器窄屏')
 await page.screenshot({path:shot('flow-editor-mobile.png'),animations:'disabled'})
 await page.locator('.editor-head-right').getByRole('button',{name:'取消'}).click()
 await expect(page.locator('.flow-editor')).toHaveCount(0)
})

test('按版本选用工作流新建作品、刷新恢复、改版不影响旧作与旧作品兼容',async({page,request})=>{
 const marker=suffix()
 const id='wf_ui_'+marker
 const name='选用联调流程 '+marker
 const v1=await commandOk(request,'SAVE_WORKFLOW',{workflow:customFlow(id,0,name,[sourceStep,reviewStep])})
 const savedV1=v1.workflows.find((flow:any)=>flow.id===id&&flow.version===1)
 const v2Source={...sourceStep,name:'来源材料 v2'}
 const v2Flow=customFlow(id,1,name,[v2Source,reviewStep],{baseTemplate:'AI_STORY'})
 await commandOk(request,'SAVE_WORKFLOW',{workflow:v2Flow})
 let state=await workspace(request)
 const savedV2=state.workflows.find((flow:any)=>flow.id===id&&flow.version===2)
 expect(savedV2.baseTemplate).toBe('AI_STORY')
 expect(savedV2.steps[0].name).toBe('来源材料 v2')
 expect(JSON.stringify(state.workflows.find((flow:any)=>flow.id===id&&flow.version===1))).toBe(JSON.stringify(savedV1))

 // 在 /flows 我的流程中查找并通过弹窗选用最新版 v2
 await page.goto('/flows')
 await page.getByRole('tab',{name:/我的流程/}).click()
 await page.getByLabel('搜索工作流').fill(name)
 const card=page.locator('.flow-card-item.mine').filter({hasText:name}).first()
 await expect(card).toContainText('v2')
 await card.getByRole('button',{name:'使用流程'}).click()
 const dialog=page.locator('dialog[open]').filter({hasText:'从一个好想法开始'})
 await expect(dialog.locator('.workflow-pick-preview')).toContainText(name)
 await expect(dialog.locator('.workflow-pick-preview')).toContainText('v2')
 await expect(dialog.locator('select').nth(1)).toBeDisabled()
 await expect(dialog.locator('select').nth(1)).toHaveValue('AI_STORY')
 const title='选用工作流作品 '+marker
 await dialog.getByLabel('作品名称').fill(title)
 await dialog.getByRole('button',{name:'创建作品',exact:true}).click()
 await expect(page).toHaveURL(/\/projects\/project_/)
 await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible()
 const projectId=new URL(page.url()).pathname.split('/').pop()!
 await expect(page.locator('.project-flow')).toContainText(name)
 await expect(page.locator('.project-flow')).toContainText('v2')
 await expect(page.locator('.project-flow')).toContainText('来源材料 v2')
 await page.reload()
 await expect(page.locator('.project-flow')).toContainText(name)
 await expect(page.locator('.project-flow')).toContainText('v2')
 await expect(page.locator('.project-flow')).toContainText('来源材料 v2')

 state=await workspace(request)
 const created=state.projects.find((project:any)=>project.id===projectId)
 expect(created.template).toBe('AI_STORY')
 expect(created.workflow.id).toBe(id)
 expect(created.workflow.version).toBe(2)
 expect(created.workflow.steps[0].name).toBe('来源材料 v2')
 const projectSnapshot=JSON.stringify(created.workflow)

 // 创建后再保存 v3：旧作品仍锁定 v2 快照，旧版本历史记录不变
 const v3Flow=customFlow(id,2,name,[{...sourceStep,name:'来源材料 v3'},reviewStep,artStep],{baseTemplate:'AI_STORY'})
 await commandOk(request,'SAVE_WORKFLOW',{workflow:v3Flow})
 state=await workspace(request)
 expect(JSON.stringify(state.projects.find((project:any)=>project.id===projectId).workflow)).toBe(projectSnapshot)
 const afterV3=state.workflows.filter((flow:any)=>flow.id===id).sort((a:any,b:any)=>a.version-b.version)
 expect(afterV3.map((flow:any)=>flow.version)).toEqual([1,2,3])
 expect(JSON.stringify(afterV3[0])).toBe(JSON.stringify(savedV1))
 expect(afterV3[2].steps[0].name).toBe('来源材料 v3')

 // 直接用历史版本 v1 新建作品，得到 v1 快照
 const oldProjectId='wf_oldver_'+marker
 const oldCreated=await commandOk(request,'CREATE_PROJECT',{id:oldProjectId,title:'旧版工作流作品',workflowId:id,workflowVersion:1,platforms:['DOUYIN','XIAOHONGSHU']})
 const oldProject=oldCreated.projects.find((project:any)=>project.id===oldProjectId)
 expect(oldProject.workflow.version).toBe(1)
 expect(oldProject.workflow.steps[0].name).toBe('来源材料')
 expect(oldProject.workflow.steps).toHaveLength(2)

 // 旧作品（未选择工作流）兼容：无工作流面板、仍可编辑保存，运行工作流步骤被明确拒绝
 const legacyId='wf_legacy_'+marker
 const legacyCreated=await commandOk(request,'CREATE_PROJECT',{id:legacyId,title:'旧作品兼容验证',template:'SCREENCAST'})
 const legacyProject=legacyCreated.projects.find((project:any)=>project.id===legacyId)
 expect(legacyProject.workflow).toBeUndefined()
 expect(legacyProject.workflowResults).toBeUndefined()
 await commandOk(request,'SAVE_NODE',{projectId:legacyId,nodeId:'N02',text:'旧作品兼容草稿',complete:false})
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:legacyId,stepId:'src'},409)
 await page.goto('/projects/'+legacyId+'?node=N02')
 await expect(page.locator('.project-flow')).toHaveCount(0)
 await expect(page.getByLabel('本节点产物')).toHaveValue('旧作品兼容草稿')
})

test('财经预设：行情样本导入、指标可复算、动态图表、上游变更失效与重新验证',async({page,request})=>{
 const marker=suffix()
 const projectId='wf_fin_ui_'+marker
 await commandOk(request,'CREATE_PROJECT',{id:projectId,title:'财经工作流隔离联调 '+marker,workflowId:'finance',workflowVersion:1,platforms:['DOUYIN','XIAOHONGSHU']})
 await page.goto('/projects/'+projectId)
 await expect(page.locator('.project-flow')).toContainText('财经解读')
 await expect(page.locator('.project-flow')).toContainText('预设工作流')

 // 行情输入：载入虚构样本并保存
 await page.locator('.flow-step').filter({hasText:'导入行情数据'}).click()
 await page.getByRole('button',{name:'载入示例数据'}).click()
 await expect(page.locator('.market-status')).toContainText('已载入 20 条虚构样本')
 await expect(page.locator('.market-table tbody tr')).toHaveCount(20)
 await page.getByRole('button',{name:'保存行情'}).click()
 await expect.poll(async()=>{
  const state=await workspace(request)
  const project=state.projects.find((item:any)=>item.id===projectId)
  return project.workflowResults.fin_input?.status
 }).toBe('COMPLETED')
 let state=await workspace(request)
 let project=state.projects.find((item:any)=>item.id===projectId)
 const inputResult=project.workflowResults.fin_input
 expect(inputResult.revision).toBe(1)
 expect(inputResult.dependencies).toEqual({})
 const inputSnapshot=JSON.parse(inputResult.text)
 expect(inputSnapshot.componentId).toBe('market.input')
 expect(inputSnapshot.schemaVersion).toBe(1)
 expect(inputSnapshot.source).toContain('虚构样本')
 expect(inputSnapshot.symbol).toBe('FRAME-DEMO')
 expect(inputSnapshot.rows).toHaveLength(20)
 expect(inputSnapshot.snapshotSha256).toMatch(/^[a-f0-9]{64}$/)
 expect(inputSnapshot.notice).toContain('不代表真实行情')
 await expect(page.locator('.flow-result')).toContainText('已完成')
 await page.locator('.project-flow').scrollIntoViewIfNeeded()
 await page.screenshot({path:shot('finance-path-desktop.png'),animations:'disabled'})
 await page.screenshot({path:shot('finance-input-desktop.png'),animations:'disabled'})

 // 指标计算：服务端按直接上游计算，前端展示复算入口
 await page.locator('.flow-step').filter({hasText:'计算区间指标'}).click()
 await page.getByRole('button',{name:'计算指标',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_indicators?.status
 }).toBe('COMPLETED')
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 const indicatorResult=project.workflowResults.fin_indicators
 expect(indicatorResult.revision).toBe(1)
 expect(indicatorResult.dependencies).toEqual({fin_input:1})
 const indicators=JSON.parse(indicatorResult.text)
 expect(indicators.componentId).toBe('market.indicators')
 expect(indicators.period).toBe(5)
 expect(indicators.inputSha256).toBe(inputSnapshot.snapshotSha256)
 expect(indicators.rows).toHaveLength(20)
 expect(indicators.summary.count).toBe(20)
 expect(indicators.summary.firstDate).toBe('2026-01-05')
 expect(indicators.summary.lastDate).toBe('2026-01-24')
 expect(indicators.summary.firstClose).toBe(100)
 expect(indicators.summary.lastClose).toBe(113.2)
 expect(indicators.summary.intervalChangeAbs).toBeCloseTo(13.2,6)
 expect(indicators.summary.intervalChangePct).toBeCloseTo(13.2,6)
 expect(indicators.summary.maPeriod).toBe(5)
 expect(indicators.summary.maReady).toBe(true)
 expect(indicators.summary.maLatest).toBeCloseTo(111.7,6)
 expect(indicators.summary.maSampleCount).toBe(16)

 // 独立复算：日涨跌幅、MA(5)、区间涨跌与日均波动
 const closes=SAMPLE_ROWS.map(row=>row.close)
 const round6=(value:number)=>Math.round(value*1e6)/1e6
 const expectedChange:Array<number|null>=[null,...closes.slice(1).map((close,index)=>round6((close-closes[index])/closes[index]*100))]
 const expectedMa=closes.map((_,index)=>index>=4?round6(closes.slice(index-4,index+1).reduce((sum,value)=>sum+value,0)/5):null)
 for(let i=0;i<closes.length;i++){
  expect(indicators.rows[i].date).toBe(SAMPLE_ROWS[i].date)
  expect(indicators.rows[i].close).toBeCloseTo(closes[i],6)
  if(expectedChange[i]===null)expect(indicators.rows[i].changePct).toBeNull()
  else expect(indicators.rows[i].changePct).toBeCloseTo(expectedChange[i]!,6)
  if(expectedMa[i]===null)expect(indicators.rows[i].ma).toBeNull()
  else expect(indicators.rows[i].ma).toBeCloseTo(expectedMa[i]!,6)
 }
 const volatility=round6(expectedChange.slice(1).map(value=>Math.abs(value!)).reduce((sum,value)=>sum+value,0)/(closes.length-1))
 expect(indicators.summary.volatilityPct).toBeCloseTo(volatility,5)
 expect(indicators.summary.maLatest).toBeCloseTo(round6(closes.slice(-5).reduce((sum,value)=>sum+value,0)/5),6)
 expect(indicators.method.movingAverage).toContain('样本不足时记为空')
 expect(indicators.snapshotSha256).toMatch(/^[a-f0-9]{64}$/)
 await expect(page.locator('.market-summary-grid')).toContainText('+13.20%')
 await expect(page.locator('.market-table tbody tr')).toHaveCount(20)
 await page.screenshot({path:shot('finance-indicators-desktop.png'),animations:'disabled'})

 // 动态图表：仅由已保存指标生成，画布逐点绘制且注明非成片
 await page.locator('.flow-step').filter({hasText:'生成走势图表'}).click()
 await page.getByRole('button',{name:'生成动态图表',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_chart?.status
 }).toBe('COMPLETED')
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 const chartResult=project.workflowResults.fin_chart
 expect(chartResult.revision).toBe(1)
 expect(chartResult.dependencies).toEqual({fin_indicators:1})
 const chart=JSON.parse(chartResult.text)
 expect(chart.componentId).toBe('market.chart')
 expect(chart.kind).toBe('LINE_CHART')
 expect(chart.categories).toEqual(SAMPLE_ROWS.map(row=>row.date))
 expect(chart.categories).toHaveLength(20)
 expect(chart.series.map((item:any)=>item.key)).toEqual(['close','ma','changePct'])
 const closeSeries=chart.series.find((item:any)=>item.key==='close')
 const maSeries=chart.series.find((item:any)=>item.key==='ma')
 const changeSeries=chart.series.find((item:any)=>item.key==='changePct')
 for(let i=0;i<20;i++){
  expect(closeSeries.points[i].value).toBeCloseTo(closes[i],6)
  if(expectedChange[i]===null)expect(changeSeries.points[i].value).toBeNull()
  else expect(changeSeries.points[i].value).toBeCloseTo(expectedChange[i]!,6)
  if(expectedMa[i]===null)expect(maSeries.points[i].value).toBeNull()
  else expect(maSeries.points[i].value).toBeCloseTo(expectedMa[i]!,6)
  expect(maSeries.points[i].date).toBe(SAMPLE_ROWS[i].date)
 }
 expect(chart.inputSha256).toBe(indicators.snapshotSha256)
 expect(chart.sourceSnapshotSha256).toBe(inputSnapshot.snapshotSha256)
 expect(chart.redraw.pointCount).toBe(20)
 expect(chart.redraw.hasMovingAverage).toBe(true)
 expect(chart.notice).toContain('非成片')
 expect(chart.snapshotSha256).toMatch(/^[a-f0-9]{64}$/)
 const canvas=page.locator('.market-canvas')
 await expect(canvas).toBeVisible()
 await expect(canvas).toHaveAttribute('aria-label',/逐点生长动画预览/)
 await expect(page.locator('.market-chart-card')).toContainText('非成片')
 await page.getByRole('button',{name:'重播动画'}).click()
 await page.waitForTimeout(150)
 const firstFrame=await canvas.evaluate(element=>(element as HTMLCanvasElement).toDataURL())
 await page.waitForTimeout(650)
 const secondFrame=await canvas.evaluate(element=>(element as HTMLCanvasElement).toDataURL())
 expect(firstFrame).not.toBe(secondFrame)
 const painted=await canvas.evaluate(element=>{
  const canvasElement=element as HTMLCanvasElement
  const context=canvasElement.getContext('2d')
  if(!context)return 0
  const data=context.getImageData(0,0,canvasElement.width,canvasElement.height).data
  let count=0
  for(let i=0;i<data.length;i+=4*97)if(data[i]<245||data[i+1]<245||data[i+2]<245)count++
  return count
 })
 expect(painted).toBeGreaterThan(0)
 await canvas.scrollIntoViewIfNeeded()
 await page.screenshot({path:shot('finance-chart-desktop.png'),animations:'disabled'})

 // 上游变更：下游自动失效，旧版本进入历史；过期上游不能直接跑计算
 await page.locator('.flow-step').filter({hasText:'导入行情数据'}).click()
 await page.locator('.workflow-market label').filter({hasText:'来源说明'}).locator('input').fill('虚构样本修订版（非真实行情）')
 await page.locator('.workflow-market label').filter({hasText:'标的代码/名称'}).locator('input').fill('FRAME-DEMO-2')
 await page.getByRole('button',{name:'保存行情'}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  const target=current.projects.find((item:any)=>item.id===projectId)
  return target.workflowResults.fin_input?.revision
 }).toBe(2)
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.fin_input.status).toBe('COMPLETED')
 expect(project.workflowResults.fin_input.revision).toBe(2)
 expect(project.workflowResults.fin_indicators.status).toBe('NEEDS_REVALIDATION')
 expect(project.workflowResults.fin_chart.status).toBe('NEEDS_REVALIDATION')
 expect(project.workflowResults.fin_indicators.dependencies).toEqual({fin_input:1})
 expect(project.workflowResults.fin_chart.dependencies).toEqual({fin_indicators:1})
 expect(project.workflowHistory.fin_input[0].revision).toBe(1)
 expect(project.workflowHistory.fin_indicators.some((entry:any)=>entry.status==='COMPLETED'&&entry.revision===1)).toBe(true)
 expect(project.workflowHistory.fin_chart.some((entry:any)=>entry.status==='COMPLETED'&&entry.revision===1)).toBe(true)
 const staleRun=await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId,stepId:'fin_chart'},409)
 expect(staleRun.body.message).toContain('过期')

 // 重新计算指标与图表，生成新修订版本
 await expect(page.locator('.flow-step').filter({hasText:'计算区间指标'})).toContainText('需重新验证')
 await page.locator('.flow-step').filter({hasText:'计算区间指标'}).click()
 await page.getByRole('button',{name:'计算指标',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_indicators?.status
 }).toBe('COMPLETED')
 await page.locator('.flow-step').filter({hasText:'生成走势图表'}).click()
 await page.getByRole('button',{name:'生成动态图表',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_chart?.status
 }).toBe('COMPLETED')
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.fin_indicators.revision).toBe(2)
 expect(project.workflowResults.fin_indicators.dependencies).toEqual({fin_input:2})
 expect(project.workflowResults.fin_chart.revision).toBe(2)
 expect(project.workflowResults.fin_chart.dependencies).toEqual({fin_indicators:2})
 const renewed=JSON.parse(project.workflowResults.fin_chart.text)
 expect(renewed.snapshotSha256).not.toBe(chart.snapshotSha256)
 expect(renewed.source).toContain('修订版')
 expect(renewed.symbol).toBe('FRAME-DEMO-2')

 // 真实录制图表动画并加入作品素材：使用隔离 Edge 与虚构行情，若浏览器不支持需明确记录
 const recordLabel=/录制动画并加入素材|将动画加入作品素材/
 const recordButton=()=>page.locator('.market-chart-card button').filter({hasText:recordLabel})
 const mediaSupport=await page.evaluate(()=>({
  media:typeof MediaRecorder!=='undefined'&&typeof HTMLCanvasElement!=='undefined'&&typeof HTMLCanvasElement.prototype.captureStream==='function',
  webm:typeof MediaRecorder!=='undefined'&&['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].some(mime=>{try{return MediaRecorder.isTypeSupported(mime)}catch{return false}})
 }))
 const assetsForProject=async()=> (await workspace(request)).assets.filter((asset:any)=>asset.projectId===projectId)
 let recordedAssets=0
 async function expectRecordedAsset(asset:any,expectedChart:any){
  expect(asset).toBeTruthy()
  expect(asset.projectId).toBe(projectId)
  expect(asset.name).toMatch(/^市场图表动画-.*\.webm$/)
  expect(asset.type.startsWith('video/webm')).toBe(true)
  expect(asset.size).toBeGreaterThan(0)
  expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/)
  expect(asset.source).toContain('非成片')
  expect(asset.source).toContain(expectedChart.snapshotSha256)
  expect(asset.source).toContain(expectedChart.sourceSnapshotSha256)
  const file=await request.get(api+asset.fileRef)
  expect(file.ok(),await file.text()).toBe(true)
  const bytes=await file.body()
  expect(bytes.length).toBe(asset.size)
  expect(bytes.subarray(0,4).toString('hex')).toBe('1a45dfa3')
  expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(asset.sha256)
 }
 async function recordChartAsset(expectedCount:number){
  const beforeIds=new Set((await assetsForProject()).map((asset:any)=>asset.id))
  await expect(recordButton()).toBeVisible()
  await expect(recordButton()).toBeEnabled()
  await recordButton().click()
  await expect.poll(async()=> (await assetsForProject()).length,{timeout:25000}).toBe(expectedCount)
  const asset=(await assetsForProject()).find((item:any)=>!beforeIds.has(item.id))
  expect(asset,'应产生新的作品素材').toBeTruthy()
  await expect(page.locator('.market-chart-card .market-status')).toContainText(asset.name,{timeout:10000})
  return asset
 }
 let firstAssetId=''
 if(mediaSupport.media&&mediaSupport.webm){
  expect(await assetsForProject()).toHaveLength(0)
  const firstAsset=await recordChartAsset(1)
  firstAssetId=firstAsset.id
  recordedAssets=1
  await expectRecordedAsset(firstAsset,renewed)
  // 刷新后资产仍在工作区与素材库中可见
  await page.reload()
  await expect(page.locator('.project-flow')).toBeVisible()
  state=await workspace(request)
  expect(state.assets.filter((asset:any)=>asset.projectId===projectId&&asset.id===firstAsset.id)).toHaveLength(1)
  await page.goto('/library')
  await page.locator('.folder-card').filter({hasText:'财经工作流隔离联调 '+marker}).first().click()
  const libraryCard=page.locator('.asset-card').filter({hasText:firstAsset.name}).first()
  await expect(libraryCard).toBeVisible()
  await expect(libraryCard).toContainText('非成片')
  await page.goto('/projects/'+projectId)
  await expect(page.locator('.project-flow')).toBeVisible()
 }else{
  console.warn('当前隔离 Edge 不支持 Canvas 捕获或 WebM MediaRecorder，未执行真实录制入库。')
  await expect(page.locator('.market-chart-card')).toContainText(/不支持/)
 }

 // 再次更改上游：旧图表仍显示旧结果但不可再加入素材，重算后恢复录制入口
 await page.locator('.flow-step').filter({hasText:'导入行情数据'}).click()
 await page.locator('.workflow-market label').filter({hasText:'来源说明'}).locator('input').fill('虚构样本二次修订（非真实行情）')
 await page.locator('.workflow-market label').filter({hasText:'标的代码/名称'}).locator('input').fill('FRAME-DEMO-3')
 await page.getByRole('button',{name:'保存行情'}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_input?.revision
 }).toBe(3)
 await page.locator('.flow-step').filter({hasText:'生成走势图表'}).click()
 await expect(page.locator('.flow-step').filter({hasText:'生成走势图表'})).toContainText('需重新验证')
 await expect(page.locator('.flow-actions .flow-invalidate-note')).toContainText(/已失效|已过期/)
 await expect(recordButton()).toHaveCount(0)
 await expect(page.locator('.market-canvas')).toBeVisible()
 expect(await assetsForProject()).toHaveLength(recordedAssets)

 // 重新计算指标与图表后恢复可加入状态
 await page.locator('.flow-step').filter({hasText:'计算区间指标'}).click()
 await page.getByRole('button',{name:'计算指标',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_indicators?.status
 }).toBe('COMPLETED')
 await page.locator('.flow-step').filter({hasText:'生成走势图表'}).click()
 await page.getByRole('button',{name:'生成动态图表',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_chart?.status
 }).toBe('COMPLETED')
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.fin_input.revision).toBe(3)
 expect(project.workflowResults.fin_indicators.revision).toBe(3)
 expect(project.workflowResults.fin_chart.revision).toBe(3)
 const third=JSON.parse(project.workflowResults.fin_chart.text)
 expect(third.snapshotSha256).not.toBe(renewed.snapshotSha256)
 expect(third.source).toContain('二次修订')
 expect(third.symbol).toBe('FRAME-DEMO-3')
 if(mediaSupport.media&&mediaSupport.webm){
  const secondAsset=await recordChartAsset(2)
  const recordedList=await assetsForProject()
  expect(secondAsset.id).not.toBe(firstAssetId)
  expect(recordedList.some((asset:any)=>asset.id===firstAssetId)).toBe(true)
  await expectRecordedAsset(secondAsset,third)
  const firstStill=recordedList.find((asset:any)=>asset.id===firstAssetId)
  expect(secondAsset.source).not.toBe(firstStill.source)
 }

 // 财经作品窄屏检查：作品路径与图表的桌面/窄屏关键截图
 await page.setViewportSize({width:390,height:844})
 await expectNoHorizontalOverflow(page,'工作流作品窄屏')
 await page.locator('.project-flow').scrollIntoViewIfNeeded()
 await page.screenshot({path:shot('finance-path-mobile.png'),animations:'disabled'})
 await page.locator('.market-canvas').scrollIntoViewIfNeeded()
 await page.screenshot({path:shot('finance-chart-mobile.png'),animations:'disabled'})
})

test('行情草稿离开保护、收起保留与保存回执稳定',async({page,request})=>{
 const marker=suffix()
 const projectId='wf_market_draft_'+marker
 await commandOk(request,'CREATE_PROJECT',{id:projectId,title:'行情草稿保护验证 '+marker,workflowId:'finance',workflowVersion:1,platforms:['DOUYIN','XIAOHONGSHU']})
 await page.goto('/projects/'+projectId)
 await expect(page.locator('.project-flow')).toBeVisible()
 await page.locator('.flow-step').filter({hasText:'导入行情数据'}).click()
 await expect(page.locator('.flow-step.selected')).toContainText('导入行情数据')

 // 载入虚构样本后未保存：出现草稿标记，切换步骤被拦截并可继续编辑
 await page.getByRole('button',{name:'载入示例数据'}).click()
 await expect(page.locator('.market-table tbody tr')).toHaveCount(20)
 await expect(page.locator('.flow-title')).toContainText('有未保存草稿')
 await page.locator('.flow-step').filter({hasText:'补充口径与风险来源'}).click()
 const protectDialog=page.locator('dialog[open]')
 await expect(protectDialog).toContainText('行情输入尚未保存')
 await protectDialog.getByRole('button',{name:'继续编辑'}).click()
 await expect(page.locator('dialog[open]')).toHaveCount(0)
 await expect(page.locator('.flow-step.selected')).toContainText('导入行情数据')
 await expect(page.locator('.market-table tbody tr')).toHaveCount(20)
 await expect(page.locator('.flow-title')).toContainText('有未保存草稿')

 // 收起再展开不丢弃未保存行情，仍可直接提交
 await page.getByRole('button',{name:'收起并查看工作区'}).click()
 await expect(page.getByRole('button',{name:'展开专业流程'})).toBeVisible()
 await page.getByRole('button',{name:'展开专业流程'}).click()
 await expect(page.locator('.market-table tbody tr')).toHaveCount(20)
 const sourceInput=page.locator('.workflow-market label').filter({hasText:'来源说明'}).locator('input')
 await expect(sourceInput).toHaveValue('虚构样本（非真实行情，仅用于演示）')
 await page.getByRole('button',{name:'保存行情'}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.fin_input?.revision
 }).toBe(1)
 await expect.poll(async()=>{
  const text=await page.locator('.market-form .market-status').textContent()
  return !!text&&text.includes('行情已保存')&&!text.includes('等待')
 },{timeout:10000}).toBe(true)
 await expect(page.locator('.flow-title')).not.toContainText('有未保存草稿')

 // 同值重复保存：不推进修订，不永久停留在等待中
 await page.getByRole('button',{name:'保存行情'}).click()
 await page.waitForTimeout(200)
 await expect.poll(async()=>{
  const text=await page.locator('.market-form .market-status').textContent()
  return !!text&&text.includes('行情已保存')&&!text.includes('等待')
 },{timeout:10000}).toBe(true)
 let state=await workspace(request)
 let project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.fin_input.revision).toBe(1)

 // 修改后选择放弃并切换：不写入未保存内容，回到步骤时仍是已保存行情
 await sourceInput.fill('未保存的草稿来源（非真实行情）')
 await expect(page.locator('.flow-title')).toContainText('有未保存草稿')
 await page.locator('.flow-step').filter({hasText:'补充口径与风险来源'}).click()
 await expect(page.locator('dialog[open]')).toContainText('行情输入尚未保存')
 await page.locator('dialog[open]').getByRole('button',{name:'放弃修改并切换'}).click()
 await expect(page.locator('.flow-step.selected')).toContainText('补充口径与风险来源')
 await page.locator('.flow-step').filter({hasText:'导入行情数据'}).click()
 await expect(page.locator('.workflow-market label').filter({hasText:'来源说明'}).locator('input')).toHaveValue('虚构样本（非真实行情，仅用于演示）')
 await expect(page.locator('.flow-title')).not.toContainText('有未保存草稿')
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.fin_input.revision).toBe(1)
})

test('古风叙事预设：保存角色说明、刷新保留、前往节点并返回专业流程',async({page,request})=>{
 const marker=suffix()
 const title='古风叙事联调作品 '+marker
 await page.goto('/flows')
 const card=page.locator('.flow-card-item.preset').filter({hasText:'古风叙事'}).first()
 await expect(card).toContainText('古风叙事')
 await card.getByRole('button',{name:'使用流程'}).click()
 const dialog=page.locator('dialog[open]').filter({hasText:'从一个好想法开始'})
 await expect(dialog.locator('.workflow-pick-preview')).toContainText('古风叙事')
 await expect(dialog.locator('.workflow-pick-preview')).toContainText('v1')
 await dialog.getByLabel('作品名称').fill(title)
 await dialog.getByRole('button',{name:'创建作品',exact:true}).click()
 await expect(page).toHaveURL(/\/projects\/project_/)
 await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible()
 const projectId=new URL(page.url()).pathname.split('/').pop()!
 await expect(page.locator('.project-flow')).toContainText('古风叙事')
 await expect(page.locator('.flow-step').filter({hasText:'选择参考作品'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'角色与口吻设定'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'导入行情数据'})).toHaveCount(0)

 // 保存角色说明并刷新确认写入远端工作区
 await page.locator('.flow-step').filter({hasText:'角色与口吻设定'}).click()
 const roleText='主角口吻设定：克制、清楚，称谓与关系按古风语境核对。'
 await page.locator('.flow-editor').fill(roleText)
 await page.getByRole('button',{name:'保存并提交',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.nar_role?.status
 }).toBe('COMPLETED')
 await expect(page.locator('.flow-result')).toContainText(roleText)
 await page.reload()
 await expect(page.locator('.project-flow')).toContainText('古风叙事')
 await page.locator('.flow-step').filter({hasText:'角色与口吻设定'}).click()
 await expect(page.locator('.flow-result')).toContainText(roleText)

 // 前往固定节点，确认没有被自动完成；返回专业流程仍可查看已保存内容
 await page.getByRole('button',{name:'前往节点 N19 工作台'}).click()
 await expect(page).toHaveURL(/node=N19/)
 await expect(page.getByRole('button',{name:'展开专业流程'})).toBeVisible()
 let state=await workspace(request)
 let project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflow.id).toBe('narrative')
 expect(project.workflow.steps.some((step:any)=>step.componentId.startsWith('market.'))).toBe(false)
 expect(project.workflow.steps.some((step:any)=>step.componentId==='common.role')).toBe(true)
 expect(project.workflowResults.nar_role.text).toBe(roleText)
 expect(project.nodes.N19.status).toBe('NOT_STARTED')
 expect(Object.values(project.nodes).every((node:any)=>node.status==='NOT_STARTED')).toBe(true)
 await page.getByRole('button',{name:'展开专业流程'}).click()
 await expect(page.locator('.flow-step').filter({hasText:'角色与口吻设定'})).toBeVisible()
 await expect(page.locator('.flow-result')).toContainText(roleText)
})

test('科技评测与历史科普预设：各自显示实测和史料步骤且不含财经输入',async({page,request})=>{
 const marker=suffix()
 async function createPresetProject(presetName:string,title:string){
  await page.goto('/flows')
  const card=page.locator('.flow-card-item.preset').filter({hasText:presetName}).first()
  await expect(card).toContainText(presetName)
  await card.getByRole('button',{name:'使用流程'}).click()
  const dialog=page.locator('dialog[open]').filter({hasText:'从一个好想法开始'})
  await expect(dialog.locator('.workflow-pick-preview')).toContainText(presetName)
  await dialog.getByLabel('作品名称').fill(title)
  await dialog.getByRole('button',{name:'创建作品',exact:true}).click()
  await expect(page).toHaveURL(/\/projects\/project_/)
  await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible()
  const projectId=new URL(page.url()).pathname.split('/').pop()!
  await expect(page.locator('.project-flow')).toContainText(presetName)
  return projectId
 }

 const techTitle='科技评测联调作品 '+marker
 const techId=await createPresetProject('科技评测',techTitle)
 await expect(page.locator('.flow-step').filter({hasText:'实测材料'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'规格与来源'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'人工确认评测结论'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'导入行情数据'})).toHaveCount(0)
 await expect(page.locator('.flow-step').filter({hasText:'生成走势图表'})).toHaveCount(0)
 await expect(page.locator('.workflow-market')).toHaveCount(0)
 const techState=await workspace(request)
 const techProject=techState.projects.find((item:any)=>item.id===techId)
 expect(techProject.workflow.id).toBe('tech')
 expect(techProject.template).toBe('REAL_PERSON')
 expect(techProject.workflow.steps.some((step:any)=>step.componentId==='common.test')).toBe(true)
 expect(techProject.workflow.steps.some((step:any)=>step.componentId.startsWith('market.'))).toBe(false)

 const historyTitle='历史科普联调作品 '+marker
 const historyId=await createPresetProject('历史科普',historyTitle)
 await expect(page.locator('.flow-step').filter({hasText:'史料与出处'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'史料交叉核对'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'历史时间线'})).toBeVisible()
 await expect(page.locator('.flow-step').filter({hasText:'导入行情数据'})).toHaveCount(0)
 await expect(page.locator('.flow-step').filter({hasText:'计算区间指标'})).toHaveCount(0)
 await expect(page.locator('.workflow-market')).toHaveCount(0)
 const historyState=await workspace(request)
 const historyProject=historyState.projects.find((item:any)=>item.id===historyId)
 expect(historyProject.workflow.id).toBe('history')
 expect(historyProject.template).toBe('SCREENCAST')
 expect(historyProject.workflow.steps.some((step:any)=>step.componentId==='history.crosscheck')).toBe(true)
 expect(historyProject.workflow.steps.some((step:any)=>step.componentId==='history.timeline')).toBe(true)
 expect(historyProject.workflow.steps.some((step:any)=>step.componentId.startsWith('market.'))).toBe(false)
})

test('通用审核流程：界面提交文本、复核必须确认、上游修改后可重新审核',async({page,request})=>{
 const marker=suffix()
 const flowId='wf_review_ui_'+marker
 const flowName='通用审核联调 '+marker
 await commandOk(request,'SAVE_WORKFLOW',{workflow:customFlow(flowId,0,flowName,[sourceStep,reviewStep])})
 const projectId='wf_review_ui_project_'+marker
 await commandOk(request,'CREATE_PROJECT',{id:projectId,title:'通用人工复核验证 '+marker,workflowId:flowId,workflowVersion:1,platforms:['DOUYIN','XIAOHONGSHU']})
 await page.goto('/projects/'+projectId)
 await expect(page.locator('.project-flow')).toContainText(flowName)

 // 保存上游文本
 await page.locator('.flow-step').filter({hasText:'来源材料'}).click()
 await page.locator('.flow-editor').fill('上游来源材料第一版')
 await page.getByRole('button',{name:'保存并提交',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.src?.status
 }).toBe('COMPLETED')

 // 人工复核：未勾选确认时不能提交，勾选后可完成
 await page.locator('.flow-step').filter({hasText:'人工确认'}).click()
 await page.locator('.flow-editor').fill('已核对第一版来源与适用范围')
 const confirmButton=page.getByRole('button',{name:'提交人工确认',exact:true})
 await expect(confirmButton).toBeDisabled()
 await page.locator('.flow-confirm input[type=checkbox]').check()
 await expect(confirmButton).toBeEnabled()
 await confirmButton.click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.review?.status
 }).toBe('COMPLETED')
 let state=await workspace(request)
 let project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.review.revision).toBe(1)
 expect(project.workflowResults.review.dependencies).toEqual({src:1})
 expect(project.workflowResults.review.text).toBe('已核对第一版来源与适用范围')
 await expect(page.locator('.flow-result')).toContainText('已核对第一版来源与适用范围')

 // 修改上游后复核失效，需要重新确认并生成新版本
 await page.locator('.flow-step').filter({hasText:'来源材料'}).click()
 await page.getByRole('button',{name:'修改材料',exact:true}).click()
 await page.locator('.flow-editor').fill('上游来源材料第二版')
 await page.getByRole('button',{name:'保存并提交',exact:true}).click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  return current.projects.find((item:any)=>item.id===projectId).workflowResults.src?.revision
 }).toBe(2)
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.review.status).toBe('NEEDS_REVALIDATION')
 await expect(page.locator('.flow-step').filter({hasText:'人工确认'})).toContainText('需重新验证')
 await page.locator('.flow-step').filter({hasText:'人工确认'}).click()
 await page.locator('.flow-editor').fill('第二版复核：上游来源已更新，重新确认。')
 const reReviewButton=page.getByRole('button',{name:'提交人工确认',exact:true})
 await expect(reReviewButton).toBeDisabled()
 await page.locator('.flow-confirm input[type=checkbox]').check()
 await expect(reReviewButton).toBeEnabled()
 await reReviewButton.click()
 await expect.poll(async()=>{
  const current=await workspace(request)
  const target=current.projects.find((item:any)=>item.id===projectId)
  return target.workflowResults.review?.status==='COMPLETED'&&target.workflowResults.review?.revision===2
 }).toBe(true)
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.review.dependencies).toEqual({src:2})
 expect(project.workflowResults.review.text).toBe('第二版复核：上游来源已更新，重新确认。')
 expect(project.workflowHistory.review.some((entry:any)=>entry.revision===1&&entry.status==='COMPLETED')).toBe(true)
 await expect(page.locator('.flow-result')).toContainText('第二版复核：上游来源已更新，重新确认。')
})

test('版本冲突、伪造快照、非法图定义与凭据输入均被拒绝',async({request})=>{
 const marker=suffix()
 const base=await workspace(request)
 const currentVersion=base.version

 // CAS 冲突：基于旧版本保存被拒绝
 await expectRejected(request,'SAVE_WORKFLOW',{workflow:customFlow('wf_conflict_'+marker,0,'冲突流程',[sourceStep])},409,currentVersion-1)
 expect((await workspace(request)).version).toBe(currentVersion)

 // 伪造工作流快照/结果、只传一半版本号、模板不一致、不存在版本
 const projectId='wf_forge_'+marker
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_a',title:'伪造快照',workflow:customFlow('finance',1,'伪造',[sourceStep])},400)
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_b',title:'伪造结果',workflowResults:{}},400)
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_c',title:'缺版本',workflowId:'finance'},400)
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_d',title:'缺编号',workflowVersion:1},400)
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_e',title:'不存在',workflowId:'wf_missing_'+marker,workflowVersion:1},400)
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_f',title:'不存在版本',workflowId:'finance',workflowVersion:9},400)
 await expectRejected(request,'CREATE_PROJECT',{id:projectId+'_g',title:'模板不一致',workflowId:'finance',workflowVersion:1,template:'AI_STORY'},400)
 let state=await workspace(request)
 expect(state.projects.some((project:any)=>project.id.startsWith(projectId))).toBe(false)

 // 预设只读、自建 ID 规则与新建/更新版本号规则
 await expectRejected(request,'SAVE_WORKFLOW',{workflow:customFlow('finance',1,'覆盖预设',[sourceStep])},400)
 await expectRejected(request,'SAVE_WORKFLOW',{workflow:customFlow('bad_id_'+marker,0,'非自建ID',[sourceStep])},400)
 const newId='wf_'+marker
 await expectRejected(request,'SAVE_WORKFLOW',{workflow:customFlow(newId,1,'新建版本非0',[sourceStep])},409)
 await commandOk(request,'SAVE_WORKFLOW',{workflow:customFlow(newId,0,'正常ID',[sourceStep])})
 const existingId='wf_rule_'+marker
 await commandOk(request,'SAVE_WORKFLOW',{workflow:customFlow(existingId,0,'规则流程',[sourceStep])})
 await expectRejected(request,'SAVE_WORKFLOW',{workflow:customFlow(existingId,3,'跳版本',[sourceStep])},409)

 // 非法图定义逐项被服务端拒绝
 const invalidFlows:Array<[string,any]>=[
  ['未知根字段',customFlow('wf_bad_'+marker,0,'坏流程',[sourceStep],{extra:1})],
  ['重复步骤 ID',customFlow('wf_bad_'+marker,0,'坏流程',[sourceStep,{...reviewStep,id:'src',dependsOn:[]}])],
  ['自环',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,dependsOn:['src']}])],
  ['悬空依赖',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,dependsOn:['missing']}])],
  ['重复边',customFlow('wf_bad_'+marker,0,'坏流程',[sourceStep,{...reviewStep,dependsOn:['src','src']}])],
  ['环',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,dependsOn:['review']},{...reviewStep}])],
  ['后锚点指向早锚点',customFlow('wf_bad_'+marker,0,'坏流程',[{...artStep,dependsOn:[]},{...sourceStep,dependsOn:['art']}])],
  ['NODE 出边指向同锚点',customFlow('wf_bad_'+marker,0,'坏流程',[nodeStep('n','node.n16','N16',10,10,[]),nodeStep('same','common.source','同锚点材料',300,10,['n'])])],
  ['NODE 设置条件',customFlow('wf_bad_'+marker,0,'坏流程',[nodeStep('n16','node.n16','N16',10,10,[],{condition:'DOUYIN'})])],
  ['重复 NODE 锚点',customFlow('wf_bad_'+marker,0,'坏流程',[nodeStep('n1','node.n16','N16 甲',10,10,[]),nodeStep('n2','node.n16','N16 乙',300,10,[])])],
  ['指标上游错误',customFlow('wf_bad_'+marker,0,'坏流程',[sourceStep,{id:'ind',componentId:'market.indicators',name:'指标',x:360,y:300,dependsOn:['src']}])],
  ['图表上游错误',customFlow('wf_bad_'+marker,0,'坏流程',[sourceStep,{id:'chart',componentId:'market.chart',name:'图表',x:360,y:300,dependsOn:['src']}])],
  ['财经条件不一致',customFlow('wf_bad_'+marker,0,'坏流程',[{id:'in',componentId:'market.input',name:'行情',x:10,y:10,dependsOn:[],condition:'ALWAYS'},{id:'ind',componentId:'market.indicators',name:'指标',x:300,y:10,dependsOn:['in'],condition:'DOUYIN'}])],
  ['非指标设置周期',customFlow('wf_bad_'+marker,0,'坏流程',[{id:'in',componentId:'market.input',name:'行情',x:10,y:10,dependsOn:[],period:5}])],
  ['周期越界',customFlow('wf_bad_'+marker,0,'坏流程',[{id:'in',componentId:'market.input',name:'行情',x:10,y:10,dependsOn:[]},{id:'ind',componentId:'market.indicators',name:'指标',x:300,y:10,dependsOn:['in'],period:1}])],
  ['非 NODE 覆盖角色',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,agentRole:'WRITER'}])],
  ['非 NODE 覆盖模型',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,modelId:'fixture-model'}])],
  ['原型链步骤 ID',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,id:'constructor'}])],
  ['未知组件',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,componentId:'unknown.comp'}])],
  ['来源含疑似凭据',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,source:'api_key=ABCDEFGHIJKLMNOP'}])],
  ['步骤未知字段',customFlow('wf_bad_'+marker,0,'坏流程',[{...sourceStep,extra:true}])]
 ]
 for(const [label,flow] of invalidFlows){
  const response=await rawCommand(request,'SAVE_WORKFLOW',{workflow:flow},(await workspace(request)).version)
  const text=await response.text()
  expect(response.status(),label+'：'+text).toBe(400)
 }

 // 合法自建流程与财经项目用于运行接口拒绝测试
 const financeProjectId='wf_fin_reject_'+marker
 await commandOk(request,'CREATE_PROJECT',{id:financeProjectId,title:'财经拒绝验证',workflowId:'finance',workflowVersion:1,platforms:['DOUYIN','XIAOHONGSHU']})
 const nodeRun=await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_n16',text:'伪造完成'},409)
 expect(nodeRun.body.message).toContain('固定节点')
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_indicators'},409)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_input',text:''},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_input',text:'not json'},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_input',text:JSON.stringify({source:'虚构样本',symbol:'X',rows:[{date:'2026-01-01',close:10},{date:'2026-01-01',close:11}]})},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_input',text:JSON.stringify({source:'api_key=ABCDEFGHIJKLMNOP',symbol:'X',rows:SAMPLE_ROWS.slice(0,2)})},400)
 const beforeValidRun=await workspace(request)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_input',text:SAMPLE_INPUT_JSON},409,beforeValidRun.version-1)
 await commandOk(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_input',text:SAMPLE_INPUT_JSON})
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'fin_indicators',text:'{"伪造":true}'},400)

 // 人工审核必须同时提交说明与确认，且拒绝疑似凭据；跨项目步骤编号不能复用
 const reviewId='wf_review_'+marker
 await commandOk(request,'SAVE_WORKFLOW',{workflow:customFlow(reviewId,0,'审核流程',[{id:'rv',componentId:'common.review',name:'人工确认',x:40,y:40,dependsOn:[],condition:'ALWAYS'}])})
 const reviewProjectId='wf_review_project_'+marker
 await commandOk(request,'CREATE_PROJECT',{id:reviewProjectId,title:'审核拒绝验证',workflowId:reviewId,workflowVersion:1,platforms:['DOUYIN']})
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:reviewProjectId,stepId:'rv',text:'已核对来源'},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:reviewProjectId,stepId:'rv',text:'已核对来源',confirmed:false},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:reviewProjectId,stepId:'rv',text:'   ',confirmed:true},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:reviewProjectId,stepId:'rv',text:'Bearer abcdefghijklmnopqrstuvwxyz',confirmed:true},400)
 await expectRejected(request,'RUN_WORKFLOW_STEP',{projectId:financeProjectId,stepId:'rv',text:'跨项目',confirmed:true},400)
 const reviewed=await commandOk(request,'RUN_WORKFLOW_STEP',{projectId:reviewProjectId,stepId:'rv',text:'已核对来源与适用范围',confirmed:true})
 const reviewedProject=reviewed.projects.find((project:any)=>project.id===reviewProjectId)
 expect(reviewedProject.workflowResults.rv.status).toBe('COMPLETED')
 expect(reviewedProject.workflowResults.rv.text).toBe('已核对来源与适用范围')
})

test('平台条件不适用自动记录、恢复适用需重新验证与工作流页面窄屏',async({request,page})=>{
 const marker=suffix()
 const flowId='wf_condition_'+marker
 await commandOk(request,'SAVE_WORKFLOW',{workflow:customFlow(flowId,0,'条件流程',[
  {id:'xhs',componentId:'platform.xhs.notes',name:'小红书图文补充',x:40,y:40,dependsOn:[],condition:'XIAOHONGSHU'},
  {id:'dy',componentId:'platform.douyin.hook',name:'抖音钩子',x:360,y:40,dependsOn:[],condition:'DOUYIN'}
 ])})
 const projectId='wf_condition_project_'+marker
 let state=await commandOk(request,'CREATE_PROJECT',{id:projectId,title:'平台条件验证',workflowId:flowId,workflowVersion:1,platforms:['DOUYIN']})
 let project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.xhs.status).toBe('SKIPPED')
 expect(project.workflowResults.xhs.reason).toContain('XIAOHONGSHU')
 expect(project.workflowResults.dy).toBeUndefined()
 await commandOk(request,'RUN_WORKFLOW_STEP',{projectId,stepId:'dy',text:'抖音前三秒钩子说明'})
 await commandOk(request,'UPDATE_PROJECT',{projectId,platforms:['XIAOHONGSHU']})
 state=await workspace(request)
 project=state.projects.find((item:any)=>item.id===projectId)
 expect(project.workflowResults.dy.status).toBe('SKIPPED')
 expect(project.workflowResults.xhs.status).toBe('NEEDS_REVALIDATION')
 const reactivated=await commandOk(request,'RUN_WORKFLOW_STEP',{projectId,stepId:'xhs',text:'小红书图文要点与话题'})
 const finalProject=reactivated.projects.find((item:any)=>item.id===projectId)
 expect(finalProject.workflowResults.xhs.status).toBe('COMPLETED')

 // 工作流页面在窄屏无横向溢出（条件步骤与作品选用界面）
 await page.goto('/flows')
 await page.setViewportSize({width:390,height:844})
 await expect(page.getByRole('heading',{name:'工作流中心'})).toBeVisible()
 await expectNoHorizontalOverflow(page,'工作流中心二次窄屏检查')
 const financeProjectId='wf_narrow_'+marker
 await commandOk(request,'CREATE_PROJECT',{id:financeProjectId,title:'窄屏财经流程 '+marker,workflowId:'finance',workflowVersion:1,platforms:['DOUYIN','XIAOHONGSHU']})
 await page.goto('/projects/'+financeProjectId)
 await expect(page.locator('.project-flow')).toBeVisible()
 await expectNoHorizontalOverflow(page,'工作流作品窄屏检查')
})
