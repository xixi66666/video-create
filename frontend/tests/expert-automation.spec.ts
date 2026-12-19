import {test,expect,type APIRequestContext,type Locator,type Page} from '@playwright/test'
import fs from 'node:fs'
import {api,useIsolatedBackend} from './support/isolated-backend'

/**
 * 6D 专家自动协作真实隔离端到端：只在隔离后端运行（未隔离自动跳过）。
 * 只用测试模型 FIXTURE；LIVE 仅在服务端开关关闭时验证会被拒绝，绝不触发真实模型或付费服务。
 * 项目、运行与脚本均使用唯一标记，不依赖也不改写其他用例的作品。
 */

useIsolatedBackend()

interface CatalogAgent{id:string;name:string}
interface CatalogNode{id:string;name:string;agentRole:string;reviewPolicy?:{risk?:string;consultants?:{role:string}[]}}
const CATALOG=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as {nodes:CatalogNode[];agents:CatalogAgent[]}
const ROOT_AUTO_NODES=['N02','N08'] as const

function nodeDefinition(nodeId:string):CatalogNode{
 const node=CATALOG.nodes.find(item=>item.id===nodeId)
 if(!node)throw new Error('目录缺少节点 '+nodeId)
 return node
}

function expectedConsultants(nodeId:string):string[]{
 const node=nodeDefinition(nodeId),policy=node.reviewPolicy
 const limit=policy?.risk==='HIGH'?2:policy?.risk==='STANDARD'?1:0
 const valid=new Set(CATALOG.agents.map(agent=>agent.id)),seen=new Set<string>(),roles:string[]=[]
 for(const entry of policy?.consultants??[]){
  if(roles.length>=limit)break
  const role=entry?.role
  if(!role||role===node.agentRole||!valid.has(role)||seen.has(role))continue
  seen.add(role);roles.push(role)
 }
 return roles
}

function agentName(role:string):string{
 return CATALOG.agents.find(agent=>agent.id===role)?.name??role
}

async function getWorkspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 expect(response.ok(),await response.text()).toBe(true)
 return (await response.json()).data as any
}

async function getProject(request:APIRequestContext,projectId:string){
 const workspace=await getWorkspace(request)
 const project=workspace.projects.find((item:any)=>item.id===projectId)
 expect(project,`作品 ${projectId} 应存在`).toBeTruthy()
 return project as any
}

async function sendCommand(request:APIRequestContext,type:string,payload:Record<string,unknown>){
 const workspace=await getWorkspace(request)
 const response=await request.post(api+'/api/v1/commands',{data:{type,expectedVersion:workspace.version,payload}})
 const body=await response.json().catch(()=>({}))
 return {response,body}
}

async function createProject(request:APIRequestContext,prefix:string,titlePrefix:string){
 const marker=`${Date.now().toString(36)}_${Math.random().toString(36).slice(2,8)}`
 const project={id:`${prefix}_${marker}`,title:`${titlePrefix} ${marker}`}
 const result=await sendCommand(request,'CREATE_PROJECT',{id:project.id,title:project.title,brief:'隔离测试数据，仅验证专家自动协作，不调用付费模型',template:'SCREENCAST'})
 expect(result.response.ok(),JSON.stringify(result.body)).toBe(true)
 return project
}

async function automationStatus(request:APIRequestContext,projectId:string){
 const response=await request.get(api+'/api/v1/agent-runs/automation?projectId='+encodeURIComponent(projectId))
 expect(response.ok(),await response.text()).toBe(true)
 return (await response.json()).data as {used:number;items:any[]}
}

async function runsForProject(request:APIRequestContext,projectId:string){
 const response=await request.get(api+'/api/v1/agent-runs')
 expect(response.ok(),await response.text()).toBe(true)
 const runs=(await response.json()).data as any[]
 return runs.filter(run=>run.projectId===projectId)
}

async function runDetail(request:APIRequestContext,runId:string){
 const response=await request.get(api+'/api/v1/agent-runs/'+encodeURIComponent(runId))
 expect(response.ok(),await response.text()).toBe(true)
 return (await response.json()).data as any
}

function itemByNode(status:{items:any[]},nodeId:string){
 const item=status.items.find(entry=>entry.nodeId===nodeId)
 expect(item,`自动化状态应包含节点 ${nodeId}`).toBeTruthy()
 return item as any
}

async function openWorkspace(page:Page,projectId:string,nodeId='N02'){
 await page.goto(`/projects/${encodeURIComponent(projectId)}?node=${nodeId}`,{waitUntil:'domcontentloaded'})
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接',{timeout:15000})
 const panel=page.getByTestId('expert-automation')
 await expect(panel).toBeVisible()
 return panel
}

async function expandPanel(panel:Locator){
 const toggle=panel.getByTestId('expert-automation-toggle')
 if((await toggle.getAttribute('aria-expanded'))!=='true'){
  await expect(toggle).toBeVisible()
  await toggle.click()
 }
 await expect(toggle).toHaveAttribute('aria-expanded','true')
 const body=panel.locator('#expert-automation-panel')
 await expect(body).toBeVisible()
 return body
}

function panelItem(panel:Locator,nodeId:string){
 return panel.locator('.ea-node-id').filter({hasText:new RegExp(`^${nodeId}$`)}).locator('xpath=ancestor::article[1]')
}

function trackBrowserTraffic(page:Page){
 const automationRequests:string[]=[],manualRunPosts:any[]=[],commands:any[]=[]
 page.on('request',request=>{
  const url=new URL(request.url())
  if(request.method()==='GET'&&url.pathname==='/api/v1/agent-runs/automation')automationRequests.push(url.search)
  if(request.method()==='POST'&&url.pathname==='/api/v1/agent-runs'){
   try{manualRunPosts.push(request.postDataJSON())}catch{manualRunPosts.push(null)}
  }
  if(request.method()==='POST'&&url.pathname==='/api/v1/commands'){
   let body:any=null
   try{body=request.postDataJSON()}catch{/* 非 JSON 命令由页面自行处理 */}
   commands.push(body)
  }
 })
 return {automationRequests,manualRunPosts,commands}
}

async function expectAutoRunsWaiting(request:APIRequestContext,projectId:string){
 await expect.poll(async()=>{
  const status=await automationStatus(request,projectId)
  const n02=status.items.find(item=>item.nodeId==='N02'),n08=status.items.find(item=>item.nodeId==='N08')
  const autoIds=[n02?.runId,n08?.runId].every((id:unknown)=>typeof id==='string'&&id.startsWith('run_auto_'))
  return {used:status.used,n02:n02?.status,n08:n08?.status,autoIds}
 },{timeout:120000,intervals:[300,500,800,1000,1500],message:`等待作品 ${projectId} 的自动运行与候诊进入等待人工采纳`}).toEqual({
  used:2,n02:'WAITING_ACCEPTANCE',n08:'WAITING_ACCEPTANCE',autoIds:true,
 })
 const status=await automationStatus(request,projectId)
 return {status,n02:itemByNode(status,'N02'),n08:itemByNode(status,'N08')}
}

async function expectAutoRunEvidence(request:APIRequestContext,run:any,nodeId:string){
 const expected=expectedConsultants(nodeId)
 expect(expected.length,'节点应有推荐会诊角色').toBeGreaterThan(0)
 expect(run.nodeId).toBe(nodeId)
 expect(String(run.id)).toMatch(/^run_auto_/)
 expect(run.mode).toBe('FIXTURE')
 expect([...(run.consultationRoles??[])].sort()).toEqual([...expected].sort())
 const detail=await runDetail(request,run.id)
 expect(detail.runtime?.status).toBe('WAITING_ACCEPTANCE')
 expect(detail.mode).toBe('FIXTURE')
 expect(['ACCEPTED','ACCEPT_PENDING_SYNC','ADOPTED','ADOPTED_SYNC_FAILED']).not.toContain(detail.state)
 const artifacts=(detail.runtime?.artifacts??[]) as any[]
 const consultations=artifacts.filter((artifact:any)=>artifact.kind==='CONSULTATION')
 expect(consultations.length,`运行 ${run.id} 应有会诊产物`).toBeGreaterThan(0)
 const latestOpinions=consultations[consultations.length-1].content
 expect(Array.isArray(latestOpinions),'会诊产物应包含专家意见数组').toBe(true)
 expect(latestOpinions.map((opinion:any)=>opinion.role).sort()).toEqual([...expected].sort())
 for(const opinion of latestOpinions){
  expect(typeof opinion.analysis).toBe('string')
  expect(opinion.analysis.trim().length).toBeGreaterThan(0)
  expect(String(opinion.sha256)).toMatch(/^[a-f0-9]{64}$/)
  expect(Array.isArray(opinion.sources)).toBe(true)
  expect(Array.isArray(opinion.uncertainties)).toBe(true)
 }
 const candidates=artifacts.filter((artifact:any)=>artifact.kind==='CANDIDATE')
 expect(candidates.length,`运行 ${run.id} 应生成候选`).toBeGreaterThan(0)
 const latestCandidate=candidates[candidates.length-1].content
 expect(latestCandidate.fixture,'模拟候选必须带 fixture 标记').toBe(true)
 expect((latestCandidate.consultations??[]).map((opinion:any)=>opinion.role).sort()).toEqual([...expected].sort())
 const events=(detail.events??[]) as any[]
 const finishedRoles=new Set(events.filter((event:any)=>event.kind==='CONSULTATION_FINISHED').map((event:any)=>event.role as string))
 for(const role of expected)expect(finishedRoles.has(role),`运行 ${run.id} 应有 ${role} 的会诊完成事件`).toBe(true)
}

async function expectAutoProjectUntouched(request:APIRequestContext,projectId:string){
 const project=await getProject(request,projectId)
 for(const nodeId of ROOT_AUTO_NODES){
  const node=project.nodes[nodeId]
  expect(node.status,`自动运行等待人工时 ${nodeId} 不得被自动完成`).toBe('NOT_STARTED')
  expect(node.draft??'').toBe('')
  expect(node.output??'').toBe('')
  expect(node.revision??0).toBe(0)
  expect(node.agentDraftReview??null).toBeFalsy()
 }
 expect(Object.keys(project.approvals??{})).toEqual([])
 expect(Object.values(project.nodes).filter((node:any)=>node.status==='COMPLETED')).toHaveLength(0)
 return project
}

async function expectNoHorizontalOverflow(page:Page,label:string){
 const metrics=await page.evaluate(()=>({scrollWidth:document.documentElement.scrollWidth,innerWidth:window.innerWidth,bodyScrollWidth:document.body.scrollWidth}))
 expect(metrics.scrollWidth,`${label} 出现整页横向溢出：scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}, bodyScrollWidth=${metrics.bodyScrollWidth}`).toBeLessThanOrEqual(metrics.innerWidth)
}

async function expectNarrowPanelFits(page:Page,panel:Locator,width:number,height:number){
 await page.setViewportSize({width,height})
 await page.waitForTimeout(100)
 await expect(panel).toBeVisible()
 await expectNoHorizontalOverflow(page,`专家自动协作面板 ${width}×${height}`)
 const box=await panel.boundingBox()
 expect(box,`专家自动协作面板在 ${width}×${height} 应可见`).not.toBeNull()
 if(!box)return
 expect(Math.floor(box.x),`面板左边界在 ${width}px 下越界`).toBeGreaterThanOrEqual(0)
 expect(Math.ceil(box.x+box.width),`面板右边界在 ${width}px 下越界`).toBeLessThanOrEqual(width+1)
}

test('智能模拟自动协作：默认手动、界面启用后自动运行与会诊、等待人工不自动完成、去重、暂停恢复、刷新与窄屏',async({page,request})=>{
 test.setTimeout(240_000)
 const project=await createProject(request,'exp_auto_primary','专家自动协作验收')
 const traffic=trackBrowserTraffic(page)

 // 契约：新作品缺省手动，不写入 expertAutomation；自动化状态全部 MANUAL。
 expect((await getProject(request,project.id)).expertAutomation).toBeUndefined()
 const initialStatus=await automationStatus(request,project.id)
 expect(initialStatus.used).toBe(0)
 expect(initialStatus.items).toHaveLength(49)
 expect(new Set(initialStatus.items.map((item:any)=>item.nodeId)).size).toBe(49)
 expect(initialStatus.items.every((item:any)=>item.status==='MANUAL')).toBe(true)
 for(const nodeId of ROOT_AUTO_NODES){
  const item=itemByNode(initialStatus,nodeId)
  expect(item.role).toBe(nodeDefinition(nodeId).agentRole)
  expect([...item.consultationRoles].sort()).toEqual([...expectedConsultants(nodeId)].sort())
 }

 const panel=await openWorkspace(page,project.id)
 await expect(panel).toHaveAttribute('data-mode','MANUAL')
 await expect(panel).toHaveAttribute('data-run-mode','FIXTURE')
 await expect(panel).toHaveAttribute('data-status','MANUAL')
 await expect(panel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','MANUAL')
 await expect(panel.getByTestId('expert-automation-status')).toHaveText('手动模式')
 await expect(panel.getByTestId('expert-automation-usage')).toHaveText('上限 10 次')
 await expect(panel.getByTestId('expert-automation-toggle')).toHaveAttribute('aria-expanded','false')
 await expect(panel.locator('select[aria-label="运行模式"]')).toHaveCount(0)
 await expandPanel(panel)
 await expect(panel.locator('.ea-manual-note')).toContainText('不自动派发新运行，也不会请求自动状态接口')
 await expect(panel.getByRole('button',{name:'启用自动调度',exact:true})).toBeEnabled()
 await expect(panel.getByRole('button',{name:'暂停自动调度',exact:true})).toHaveCount(0)
 expect(traffic.automationRequests,'手动模式不应轮询自动状态接口').toEqual([])

 // 等待超过一个自动调度周期：手动模式不会在后台自动派发任何运行。
 await page.waitForTimeout(2600)
 expect(await runsForProject(request,project.id)).toEqual([])
 expect((await automationStatus(request,project.id)).used).toBe(0)

 // 通过工作区真实面板启用 SMART FIXTURE，累计上限设为 2。
 await panel.locator('select[aria-label="运行模式"]').selectOption('FIXTURE')
 await panel.locator('input[aria-label="累计自动运行上限"]').fill('2')
 await expect(panel.locator('.ea-consent')).toHaveCount(0)
 const enableButton=panel.getByRole('button',{name:'启用自动调度',exact:true})
 await expect(enableButton).toBeEnabled()
 await enableButton.click()
 await expect(panel).toHaveAttribute('data-mode','SMART')
 await expect(panel).toHaveAttribute('data-run-mode','FIXTURE')
 await expect(page.locator('.toast')).toContainText('专家团队自动协作已启用（SMART · FIXTURE）')
 await expect(panel.getByTestId('expert-automation-usage')).toBeVisible()
 expect(traffic.manualRunPosts,'启用自动调度不得由浏览器手动发起运行').toEqual([])
 const setCommands=()=>traffic.commands.filter((command:any)=>command?.type==='SET_EXPERT_AUTOMATION')
 expect(setCommands()).toHaveLength(1)
 expect(setCommands()[0].payload).toEqual({projectId:project.id,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})
 const enabledProject=await getProject(request,project.id)
 expect(enabledProject.expertAutomation).toEqual({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})
 expect(Object.keys(enabledProject.expertAutomation).sort()).toEqual(['maxRuns','mode','paused','runMode'])

 // 无需手动点击运行：后端自动为两个根节点创建 FIXTURE 运行并完成会诊，随后停在等待人工采纳。
 const waiting=await expectAutoRunsWaiting(request,project.id)
 const runs=await runsForProject(request,project.id)
 expect(runs).toHaveLength(2)
 const runsByNode:Record<string,any>={}
 for(const run of runs)runsByNode[run.nodeId]=run
 expect(Object.keys(runsByNode).sort()).toEqual([...ROOT_AUTO_NODES].sort())
 for(const nodeId of ROOT_AUTO_NODES){
  const item=nodeId==='N02'?waiting.n02:waiting.n08
  const run=runsByNode[nodeId]
  expect(item.status).toBe('WAITING_ACCEPTANCE')
  expect(item.role).toBe(nodeDefinition(nodeId).agentRole)
  expect([...item.consultationRoles].sort()).toEqual([...expectedConsultants(nodeId)].sort())
  expect(run).toBeTruthy()
  expect(run.id).toBe(item.runId)
  await expectAutoRunEvidence(request,run,nodeId)
 }
 expect(traffic.manualRunPosts,'全程未点击手动运行').toEqual([])
 const untouched=await expectAutoProjectUntouched(request,project.id)
 expect(untouched.expertAutomation).toEqual({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})

 // 面板同步显示等待人工采纳、用量与每个节点的会诊专家、运行链接。
 const n02Row=panelItem(panel,'N02'),n08Row=panelItem(panel,'N08')
 await expect(panel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','WAITING_ACCEPTANCE',{timeout:15000})
 await expect(panel.getByTestId('expert-automation-usage')).toContainText('2 / 2 次',{timeout:15000})
 await expect(panel.getByTestId('expert-automation-usage')).toContainText('已达上限')
 await expect(panel.locator('.ea-usage-meta')).toContainText('已达累计上限，不再自动派发')
 await expect(panel.locator('[role="progressbar"][aria-label="自动运行累计使用量"]')).toHaveAttribute('aria-valuenow','2')
 await expect(n02Row).toHaveAttribute('data-status','WAITING_ACCEPTANCE')
 await expect(n08Row).toHaveAttribute('data-status','WAITING_ACCEPTANCE')
 for(const [nodeId,item,row] of [['N02',waiting.n02,n02Row],['N08',waiting.n08,n08Row]] as const){
  await expect(row.locator('.ea-item-status')).toHaveText('等待人工采纳')
  await expect(row.locator('.ea-consult')).toContainText(`会诊 ${expectedConsultants(nodeId).length} 位`)
  for(const role of expectedConsultants(nodeId))await expect(row.locator('.ea-consult')).toContainText(agentName(role))
  await expect(row.locator('.ea-run-id')).toHaveText(item.runId)
  const link=row.locator('.ea-item-link')
  await expect(link).toContainText('核对候选')
  const href=await link.getAttribute('href')
  expect(href).toContain('/runs?')
  expect(href).toContain('projectId='+project.id)
  expect(href).toContain('node='+nodeId)
  expect(href).toContain('run='+item.runId)
 }

 // 去重：再等待多个调度周期，不重复创建同一节点的运行，也不改挂已有 runId。
 const baselineIds=runs.map((run:any)=>run.id).sort()
 await page.waitForTimeout(4600)
 const dedupeStatus=await automationStatus(request,project.id)
 const dedupeRuns=await runsForProject(request,project.id)
 expect(dedupeStatus.used).toBe(2)
 expect(dedupeRuns.map((run:any)=>run.id).sort()).toEqual(baselineIds)
 for(const nodeId of ROOT_AUTO_NODES){
  expect(dedupeRuns.filter((run:any)=>run.nodeId===nodeId)).toHaveLength(1)
  const item=itemByNode(dedupeStatus,nodeId)
  expect(item.status).toBe('WAITING_ACCEPTANCE')
  expect(item.runId).toBe(runsByNode[nodeId].id)
 }

 // 暂停：仅停止新派发，不取消已存在运行。
 await panel.getByRole('button',{name:'暂停自动调度',exact:true}).click()
 await expect(panel).toHaveAttribute('data-mode','SMART')
 await expect(panel).toHaveAttribute('data-paused','true')
 await expect(panel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','PAUSED')
 await expect(panel.getByRole('button',{name:'恢复自动调度',exact:true})).toBeVisible()
 await expect(panel.locator('.ea-paused-note')).toContainText('暂停仅停止新派发')
 const pausedProject=await getProject(request,project.id)
 expect(pausedProject.expertAutomation).toEqual({mode:'SMART',paused:true,runMode:'FIXTURE',maxRuns:2})
 const pausedStatus=await automationStatus(request,project.id)
 expect(pausedStatus.used).toBe(2)
 expect(pausedStatus.items).toHaveLength(49)
 expect(pausedStatus.items.every((item:any)=>item.status==='PAUSED')).toBe(true)
 expect((await runsForProject(request,project.id)).map((run:any)=>run.id).sort()).toEqual(baselineIds)
 expect((await runDetail(request,runsByNode.N02.id)).runtime?.status).toBe('WAITING_ACCEPTANCE')
 await expect(n02Row).toHaveAttribute('data-status','PAUSED',{timeout:12000})

 // 恢复：回到等待人工采纳状态，用量与运行不变化，不重复派发。
 await panel.getByRole('button',{name:'恢复自动调度',exact:true}).click()
 await expect(panel).toHaveAttribute('data-mode','SMART')
 await expect(panel).toHaveAttribute('data-paused','false')
 await expect(page.locator('.toast')).toContainText('专家团队自动调度已恢复（SMART · FIXTURE）')
 await expect.poll(async()=>(await getProject(request,project.id)).expertAutomation).toEqual({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})
 const resumedStatus=await automationStatus(request,project.id)
 expect(resumedStatus.used).toBe(2)
 for(const nodeId of ROOT_AUTO_NODES){
  const item=itemByNode(resumedStatus,nodeId)
  expect(item.status).toBe('WAITING_ACCEPTANCE')
  expect(item.runId).toBe(runsByNode[nodeId].id)
 }
 await expect(panel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','WAITING_ACCEPTANCE',{timeout:12000})
 expect((await runsForProject(request,project.id)).map((run:any)=>run.id).sort()).toEqual(baselineIds)
 expect(setCommands()).toHaveLength(3)
 expect(setCommands()[1].payload).toEqual({projectId:project.id,mode:'SMART',paused:true,runMode:'FIXTURE',maxRuns:2})
 expect(setCommands()[2].payload).toEqual({projectId:project.id,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})

 // 刷新：配置、用量、等待人工状态与运行记录保持一致，节点仍未被自动完成。
 await page.reload({waitUntil:'domcontentloaded'})
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 const reloadedPanel=page.getByTestId('expert-automation')
 await expect(reloadedPanel).toBeVisible()
 await expect(reloadedPanel).toHaveAttribute('data-mode','SMART')
 await expect(reloadedPanel).toHaveAttribute('data-run-mode','FIXTURE')
 await expect(reloadedPanel.getByTestId('expert-automation-usage')).toContainText('2 / 2 次',{timeout:15000})
 await expect(reloadedPanel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','WAITING_ACCEPTANCE',{timeout:15000})
 await expandPanel(reloadedPanel)
 for(const nodeId of ROOT_AUTO_NODES){
  const row=panelItem(reloadedPanel,nodeId)
  await expect(row).toHaveAttribute('data-status','WAITING_ACCEPTANCE',{timeout:15000})
  await expect(row.locator('.ea-run-id')).toHaveText(runsByNode[nodeId].id)
  await expect(row.locator('.ea-item-status')).toHaveText('等待人工采纳')
 }
 expect(setCommands(),'刷新不应重复提交自动协作命令').toHaveLength(3)
 expect(traffic.manualRunPosts,'刷新后仍不得出现手动运行请求').toEqual([])
 const refreshedStatus=await automationStatus(request,project.id)
 expect(refreshedStatus.used).toBe(2)
 expect((await runsForProject(request,project.id)).map((run:any)=>run.id).sort()).toEqual(baselineIds)
 await expectAutoProjectUntouched(request,project.id)

 // 移动窄屏：390 与 320 宽度下面板与整页不得横向溢出。
 await expectNarrowPanelFits(page,reloadedPanel,390,844)
 await expectNarrowPanelFits(page,reloadedPanel,320,720)
})

test('旧作品保持手动兼容，已有草稿或运行不被自动调度重复派发',async({page,request})=>{
 test.setTimeout(180_000)
 const traffic=trackBrowserTraffic(page)

 // 旧示例作品没有 expertAutomation 字段，自动状态全部 MANUAL，不自动启用。
 const initialWorkspace=await getWorkspace(request)
 const sample=initialWorkspace.projects.find((item:any)=>item.id==='sample_ai')
 expect(sample,'初始示例作品 sample_ai 应存在').toBeTruthy()
 expect(sample.expertAutomation).toBeUndefined()
 const sampleStatus=await automationStatus(request,'sample_ai')
 expect(sampleStatus.used).toBe(0)
 expect(sampleStatus.items).toHaveLength(49)
 expect(sampleStatus.items.every((item:any)=>item.status==='MANUAL')).toBe(true)

 // 不传 expertAutomation 新建的旧式作品也保持手动。
 const legacy=await createProject(request,'exp_manual_legacy','旧手动兼容验收')
 expect((await getProject(request,legacy.id)).expertAutomation).toBeUndefined()
 const legacyStatus=await automationStatus(request,legacy.id)
 expect(legacyStatus.used).toBe(0)
 expect(legacyStatus.items).toHaveLength(49)
 expect(legacyStatus.items.every((item:any)=>item.status==='MANUAL')).toBe(true)

 const panel=await openWorkspace(page,legacy.id)
 await expect(panel).toHaveAttribute('data-mode','MANUAL')
 await expect(panel).toHaveAttribute('data-run-mode','FIXTURE')
 await expect(panel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','MANUAL')
 await expect(panel.getByTestId('expert-automation-usage')).toHaveText('上限 10 次')
 await expandPanel(panel)
 await expect(panel.locator('.ea-manual-note')).toContainText('不自动派发新运行，也不会请求自动状态接口')
 expect(traffic.automationRequests,'旧作品手动模式不应请求自动状态接口').toEqual([])
 await page.waitForTimeout(2600)
 expect(await runsForProject(request,legacy.id)).toEqual([])
 expect((await automationStatus(request,legacy.id)).used).toBe(0)

 // 旧手动入口仍可用：可进入协作运行页，手动启动测试协作按钮可用。
 const manualEntry=page.locator('.workspace-heading .heading-actions').getByRole('link',{name:'启动 Agent 协作',exact:true})
 await expect(manualEntry).toBeVisible()
 await manualEntry.click()
 await expect.poll(()=>{
  const url=new URL(page.url())
  return `${url.pathname}|${url.searchParams.get('projectId')}|${url.searchParams.get('node')}`
 }).toBe(`/runs|${legacy.id}|N02`)
 await expect(page.locator('.run-launch')).toBeVisible()
 await expect(page.getByRole('button',{name:'启动测试协作',exact:true})).toBeEnabled({timeout:15000})
 expect(traffic.automationRequests).toEqual([])
 expect(traffic.manualRunPosts,'仅打开手动入口不得自动发起运行').toEqual([])

 // 去重：N02 已有人工草稿、N08 已有手动运行；启用自动调度后不覆盖、不重复派发。
 const dedupe=await createProject(request,'exp_dedupe','既有工作去重验收')
 const draftText='人工草稿：已有自己的 N02 准备结果，不应被自动调度覆盖或重复派发。'
 const draftSave=await sendCommand(request,'SAVE_NODE',{projectId:dedupe.id,nodeId:'N02',text:draftText,complete:false})
 expect(draftSave.response.ok(),JSON.stringify(draftSave.body)).toBe(true)
 expect((await getProject(request,dedupe.id)).nodes.N02.draft).toBe(draftText)
 const manualRunId=`run_manual_${Date.now().toString(36)}${Math.random().toString(36).slice(2,8)}`
 const manualCreate=await request.post(api+'/api/v1/agent-runs',{data:{id:manualRunId,projectId:dedupe.id,nodeId:'N08',mode:'FIXTURE',consultationRoles:expectedConsultants('N08')}})
 expect(manualCreate.ok(),await manualCreate.text()).toBe(true)
 await expect.poll(async()=>{
  const detail=await runDetail(request,manualRunId)
  return detail.runtime?.status
 },{timeout:60000,intervals:[300,500,800,1000]}).toBe('WAITING_ACCEPTANCE')
 const enableSmart=await sendCommand(request,'SET_EXPERT_AUTOMATION',{projectId:dedupe.id,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})
 expect(enableSmart.response.ok(),JSON.stringify(enableSmart.body)).toBe(true)
 expect((await getProject(request,dedupe.id)).expertAutomation).toEqual({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})
 await page.waitForTimeout(4600)
 const dedupeStatus=await automationStatus(request,dedupe.id)
 expect(dedupeStatus.used,'已有草稿与手动运行不应计入自动运行').toBe(0)
 const n02=itemByNode(dedupeStatus,'N02')
 expect(n02.status).toBe('BLOCKED')
 expect(String(n02.reason??'')).toMatch(/草稿|产物|人工处理/)
 expect(n02.runId).toBeUndefined()
 const n08=itemByNode(dedupeStatus,'N08')
 expect(n08.status).toBe('WAITING_ACCEPTANCE')
 expect(n08.runId).toBe(manualRunId)
 const runs=await runsForProject(request,dedupe.id)
 expect(runs.map((run:any)=>run.id)).toEqual([manualRunId])
 expect(runs.filter((run:any)=>String(run.id).startsWith('run_auto_'))).toEqual([])
 const dedupeProject=await getProject(request,dedupe.id)
 expect(dedupeProject.nodes.N02.draft).toBe(draftText)
 expect(dedupeProject.nodes.N02.status).toBe('DRAFT')
 expect(dedupeProject.nodes.N02.output??'').toBe('')
 expect(dedupeProject.nodes.N08.status).toBe('NOT_STARTED')
 expect(dedupeProject.nodes.N08.output??'').toBe('')
 expect(Object.keys(dedupeProject.approvals??{})).toEqual([])
 const manualDetail=await runDetail(request,manualRunId)
 expect(manualDetail.runtime?.status).toBe('WAITING_ACCEPTANCE')
 expect(['ACCEPTED','ADOPTED']).not.toContain(manualDetail.state)

 // 面板如实显示 0 / 2 次：N02 因人工草稿受阻，N08 关联原有手动运行而非新建自动运行。
 const dedupePanel=await openWorkspace(page,dedupe.id)
 await expect(dedupePanel).toHaveAttribute('data-mode','SMART')
 await expect(dedupePanel.getByTestId('expert-automation-usage')).toContainText('0 / 2 次',{timeout:15000})
 await expandPanel(dedupePanel)
 const dedupeN02=panelItem(dedupePanel,'N02'),dedupeN08=panelItem(dedupePanel,'N08')
 await expect(dedupeN02).toHaveAttribute('data-status','BLOCKED',{timeout:15000})
 await expect(dedupeN08).toHaveAttribute('data-status','WAITING_ACCEPTANCE')
 await expect(dedupeN08.locator('.ea-item-status')).toHaveText('等待人工采纳')
 await expect(dedupeN08.locator('.ea-run-id')).toHaveText(manualRunId)
 expect(traffic.manualRunPosts,'去重场景同样不得由浏览器新建运行').toEqual([])
})

test('未授权 LIVE 被拒绝；暂停态不下发，恢复后自动派发测试模型协作',async({page,request})=>{
 test.setTimeout(200_000)
 const project=await createProject(request,'exp_live_pause','LIVE门禁与暂停恢复验收')
 const traffic=trackBrowserTraffic(page)
 const panel=await openWorkspace(page,project.id)
 await expect(panel).toHaveAttribute('data-mode','MANUAL')
 await expect(panel).toHaveAttribute('data-run-mode','FIXTURE')
 await expandPanel(panel)

 // 选择 LIVE 后必须先勾选显式同意，未勾选时主按钮禁用且不发任何命令。
 await panel.locator('input[aria-label="累计自动运行上限"]').fill('2')
 await panel.locator('select[aria-label="运行模式"]').selectOption('LIVE')
 const consent=panel.locator('.ea-consent')
 await expect(consent).toBeVisible()
 const consentCheckbox=consent.locator('input[type=checkbox]')
 await expect(consentCheckbox).not.toBeChecked()
 const enableButton=panel.getByRole('button',{name:'启用自动调度',exact:true})
 await expect(enableButton).toBeDisabled()
 expect(traffic.commands).toEqual([])

 // 直接调用接口：缺少 confirmLive 返回 409；即使确认，隔离服务关闭 LIVE 仍被拒绝。
 const before=await getWorkspace(request)
 const versionBefore=before.version
 const missingConsent=await request.post(api+'/api/v1/commands',{data:{type:'SET_EXPERT_AUTOMATION',expectedVersion:versionBefore,payload:{projectId:project.id,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:2}}})
 expect(missingConsent.status()).toBe(409)
 expect((await missingConsent.json()).message).toContain('显式确认')
 const withConsent=await request.post(api+'/api/v1/commands',{data:{type:'SET_EXPERT_AUTOMATION',expectedVersion:versionBefore,payload:{projectId:project.id,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:2,confirmLive:true}}})
 expect(withConsent.status()).toBe(409)
 expect(String((await withConsent.json()).message)).toMatch(/LIVE|白名单|开关|真实模型/)
 const afterApiReject=await getWorkspace(request)
 expect(afterApiReject.version).toBe(versionBefore)
 expect(afterApiReject.projects.find((item:any)=>item.id===project.id).expertAutomation).toBeUndefined()
 expect(await runsForProject(request,project.id)).toEqual([])

 // 通过面板勾选同意后点击启用：服务端拒绝，界面显示错误并保持 MANUAL，不写入 LIVE 配置。
 await consentCheckbox.check()
 await expect(enableButton).toBeEnabled()
 await enableButton.click()
 await expect(panel.locator('.ea-error')).toBeVisible()
 await expect(panel.locator('.ea-error')).toContainText('未变更')
 await expect(page.locator('.toast')).toContainText(/LIVE|白名单|服务端未开启/)
 await expect(panel).toHaveAttribute('data-mode','MANUAL')
 await expect(panel).toHaveAttribute('data-run-mode','FIXTURE')
 await expect(panel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','MANUAL')
 const uiCommands=traffic.commands.filter((command:any)=>command?.type==='SET_EXPERT_AUTOMATION')
 expect(uiCommands).toHaveLength(1)
 expect(uiCommands[0].payload).toEqual({projectId:project.id,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:2,confirmLive:true})
 const afterUiReject=await getWorkspace(request)
 expect(afterUiReject.version).toBe(versionBefore)
 expect(afterUiReject.projects.find((item:any)=>item.id===project.id).expertAutomation).toBeUndefined()
 expect(await runsForProject(request,project.id)).toEqual([])
 expect(traffic.automationRequests,'LIVE 被拒绝且仍未启用时不应轮询自动状态接口').toEqual([])
 expect(traffic.manualRunPosts,'被拒绝的 LIVE 尝试不得创建运行').toEqual([])

 // 以暂停态保存 SMART FIXTURE：等待超过调度周期仍无任何自动运行，状态接口全部 PAUSED。
 const pausedSave=await sendCommand(request,'SET_EXPERT_AUTOMATION',{projectId:project.id,mode:'SMART',paused:true,runMode:'FIXTURE',maxRuns:2})
 expect(pausedSave.response.ok(),JSON.stringify(pausedSave.body)).toBe(true)
 expect((await getProject(request,project.id)).expertAutomation).toEqual({mode:'SMART',paused:true,runMode:'FIXTURE',maxRuns:2})
 await page.reload({waitUntil:'domcontentloaded'})
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 const reloadedPanel=page.getByTestId('expert-automation')
 await expect(reloadedPanel).toBeVisible()
 await expect(reloadedPanel).toHaveAttribute('data-mode','SMART')
 await expect(reloadedPanel).toHaveAttribute('data-run-mode','FIXTURE')
 await expect(reloadedPanel).toHaveAttribute('data-paused','true')
 await expect(reloadedPanel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','PAUSED')
 await expect(reloadedPanel.getByRole('button',{name:'恢复自动调度',exact:true})).toBeVisible()
 await expect(reloadedPanel.getByTestId('expert-automation-usage')).toContainText('0 / 2 次',{timeout:15000})
 await expandPanel(reloadedPanel)
 await expect(reloadedPanel.locator('.ea-paused-note')).toContainText('暂停仅停止新派发')
 await expect(panelItem(reloadedPanel,'N02')).toHaveAttribute('data-status','PAUSED',{timeout:15000})
 await page.waitForTimeout(3200)
 const pausedStatus=await automationStatus(request,project.id)
 expect(pausedStatus.used).toBe(0)
 expect(pausedStatus.items).toHaveLength(49)
 expect(pausedStatus.items.every((item:any)=>item.status==='PAUSED')).toBe(true)
 expect(await runsForProject(request,project.id)).toEqual([])

 // 在面板点击“恢复自动调度”：后端开始派发，自动创建 N02/N08 测试运行并完成会诊。
 await reloadedPanel.getByRole('button',{name:'恢复自动调度',exact:true}).click()
 await expect(page.locator('.toast')).toContainText('专家团队自动调度已恢复（SMART · FIXTURE）')
 await expect.poll(async()=>(await getProject(request,project.id)).expertAutomation).toEqual({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})
 const waiting=await expectAutoRunsWaiting(request,project.id)
 const runs=await runsForProject(request,project.id)
 expect(runs).toHaveLength(2)
 expect(runs.every((run:any)=>run.mode==='FIXTURE')).toBe(true)
 for(const run of runs){
  expect(String(run.id)).toMatch(/^run_auto_/)
  expect([...run.consultationRoles].sort()).toEqual([...expectedConsultants(run.nodeId)].sort())
  await expectAutoRunEvidence(request,run,run.nodeId)
 }
 for(const nodeId of ROOT_AUTO_NODES){
  const item=itemByNode(waiting.status,nodeId)
  expect(item.status).toBe('WAITING_ACCEPTANCE')
  expect([...item.consultationRoles].sort()).toEqual([...expectedConsultants(nodeId)].sort())
  expect(item.runId).toBe(runs.find((run:any)=>run.nodeId===nodeId)?.id)
 }
 await expectAutoProjectUntouched(request,project.id)
 expect(traffic.manualRunPosts,'恢复自动调度同样不得由浏览器发起手动运行').toEqual([])
 const resumedCommands=traffic.commands.filter((command:any)=>command?.type==='SET_EXPERT_AUTOMATION')
 expect(resumedCommands).toHaveLength(2)
 expect(resumedCommands[0].payload).toEqual({projectId:project.id,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:2,confirmLive:true})
 expect(resumedCommands[1].payload).toEqual({projectId:project.id,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:2})

 // 面板轮询到等待人工采纳，可进入核对候选；运行均为 FIXTURE，未产生 LIVE 调用。
 await expect(reloadedPanel.getByTestId('expert-automation-status')).toHaveAttribute('data-status','WAITING_ACCEPTANCE',{timeout:15000})
 await expect(reloadedPanel.getByTestId('expert-automation-usage')).toContainText('2 / 2 次',{timeout:15000})
 for(const nodeId of ROOT_AUTO_NODES){
  const row=panelItem(reloadedPanel,nodeId)
  await expect(row).toHaveAttribute('data-status','WAITING_ACCEPTANCE')
  await expect(row.locator('.ea-item-link')).toContainText('核对候选')
 }
 expect(runs.every((run:any)=>run.mode==='FIXTURE'&&String(run.id).startsWith('run_auto_'))).toBe(true)
})
