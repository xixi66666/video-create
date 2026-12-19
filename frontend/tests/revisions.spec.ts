import {test,expect,type APIRequestContext,type Locator,type Page} from '@playwright/test'
import fs from 'node:fs'
import {api,isolated,useIsolatedBackend} from './support/isolated-backend'

// 这些用例依赖远端工作区的真实命令与持久化，只在隔离后端下运行。
useIsolatedBackend()
test.beforeEach(()=>test.setTimeout(120000))

const createdModelIds:string[]=[]
const marker=()=>`${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`

async function workspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}
async function commandOk(request:APIRequestContext,type:string,payload:Record<string,unknown>){
 const version=(await workspace(request)).version
 const response=await request.post(api+'/api/v1/commands',{data:{type,payload,expectedVersion:version}})
 const text=await response.text()
 expect(response.ok(),`${type}: ${text}`).toBe(true)
 return JSON.parse(text).data
}
async function createTestModel(request:APIRequestContext,id:string,name:string){
 const state=await commandOk(request,'SAVE_MODEL',{model:{id,name,provider:'验证',protocol:'CUSTOM_HTTP',baseUrl:'https://example.invalid',remoteModelId:id,credentialRef:'CREATOR_TEST_KEY',capabilities:['TEXT_REASONING'],parameters:{},enabled:false,verified:false}})
 createdModelIds.push(id)
 return state
}
async function openConnected(page:Page,path='/'){
 await page.goto(path)
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
}
async function submitAndWaitCommand(page:Page,action:()=>Promise<unknown>){
 const responsePromise=page.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname==='/api/v1/commands')
 await action()
 const response=await responsePromise
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}
async function clickAndWaitCommand(page:Page,locator:Locator){
 return await submitAndWaitCommand(page,()=>locator.click())
}
async function selectModelDefault(page:Page,label:string,modelId:string){
 await submitAndWaitCommand(page,()=>page.getByLabel(label,{exact:true}).selectOption(modelId))
}
test.afterEach(async({request})=>{
 if(!isolated)return
 for(const id of createdModelIds.splice(0)){
  const current=await request.get(api+'/api/v1/workspace')
  if(!current.ok())continue
  const version=(await current.json()).data.version
  const removed=await request.post(api+'/api/v1/commands',{data:{type:'DELETE_MODEL',payload:{id},expectedVersion:version}})
  expect(removed.ok(),await removed.text()).toBe(true)
 }
})

test('顶部全局模型、作品与节点继承及清除覆盖',async({page,request})=>{
 const suffix=marker()
 const globalModel={id:`writer_g_${suffix}`,name:`全局写作模型 ${suffix}`}
 const localModel={id:`writer_l_${suffix}`,name:`局部编辑模型 ${suffix}`}
 await createTestModel(request,globalModel.id,globalModel.name)
 await createTestModel(request,localModel.id,localModel.name)
 await openConnected(page)
 await page.locator('.global-model-control summary').click()
 await selectModelDefault(page,'全局默认模型',globalModel.id)
 await page.locator('.global-model-control summary').click()
 await page.goto('/projects/sample_ai?node=N22')
 const binding=page.locator('.model-binding').filter({hasText:'LLM 语言与推理'})
 await expect(binding).toContainText(`全局默认 · ${globalModel.name}`)
 await selectModelDefault(page,'作品默认模型',localModel.id)
 await expect(page.locator('.model-binding').first()).toContainText(`作品默认 · ${localModel.name}`)
 await selectModelDefault(page,'本节点默认模型',globalModel.id)
 await expect(page.locator('.model-binding').first()).toContainText(`节点默认 · ${globalModel.name}`)
 await selectModelDefault(page,'本节点默认模型','')
 await selectModelDefault(page,'作品默认模型','')
 await expect(page.locator('.model-binding').first()).toContainText(`全局默认 · ${globalModel.name}`)
 let state=await workspace(request)
 expect(state.globalBindings.$default).toBe(globalModel.id)
 const sample=state.projects.find((p:any)=>p.id==='sample_ai')
 expect(sample.bindings.$default).toBeUndefined()
 expect(sample.nodeBindings.N22?.$default).toBeUndefined()
 await page.getByRole('link',{name:'模型中心',exact:true}).click()
 await expect(page.locator('.global-default-panel').getByLabel('全局默认模型',{exact:true})).toHaveValue(globalModel.id)
})

test('通用流程先看说明，所选作品明确决定跳转目标',async({page})=>{
 await openConnected(page,'/workflow')
 await expect(page.getByLabel('流程所属作品')).toHaveValue('')
 await page.locator('.workflow-row').filter({hasText:'N22'}).click()
 await expect(page).toHaveURL(/\/workflow\?node=N22/)
 await expect(page.locator('.workflow-node-preview')).toContainText('完成标准')
 await expect(page.getByRole('button',{name:'先在上方选择作品'})).toBeDisabled()
 await page.getByLabel('流程所属作品').selectOption('sample_ai')
 await page.getByRole('button',{name:'在所选作品中打开此节点'}).click()
 await expect(page).toHaveURL(/\/projects\/sample_ai\?node=N22/)
 await expect(page.getByRole('heading',{name:'普通人的 AI 使用手册',exact:true})).toBeVisible()
 await expect(page.locator('.editor-top .node-id')).toHaveText('N22')
 await expect(page.locator('.node-editor h2')).toContainText('写完整脚本')
 await expect(page.locator('.node-item')).toHaveCount(49)
 await expect(page.locator('.node-sidebar')).not.toContainText('明确副业目标')
 await page.getByRole('link',{name:'查看此作品的完整流程'}).click()
 await expect(page.getByLabel('流程所属作品')).toHaveValue('sample_ai')
 await page.getByLabel('流程所属作品').selectOption('sample_studio')
 await page.locator('.workflow-row').filter({hasText:'N08'}).click()
 await expect(page).toHaveURL(/\/projects\/sample_studio\?node=N08/)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N08')
 await page.goto('/workflow?node=N22')
 await expect(page.getByLabel('流程所属作品')).toHaveValue('')
 await expect(page.locator('.workflow-node-preview')).toContainText('完成标准')
 fs.mkdirSync('ui-artifacts',{recursive:true})
 await page.screenshot({path:'ui-artifacts/workflow-context.png',fullPage:false,animations:'disabled'})
})

test('删除任务可取消、可恢复，作品与节点仍保留；角色页说明实际状态',async({page,request})=>{
 await openConnected(page,'/projects/sample_ai')
 await clickAndWaitCommand(page,page.getByRole('button',{name:'检查下一步',exact:true}))
 let state=await workspace(request)
 const createdTask=state.tasks.find((task:any)=>task.projectId==='sample_ai'&&task.title==='制作计划检查'&&!task.deletedAt)
 expect(createdTask,'检查下一步应通过服务端记录一条任务').toBeTruthy()
 const sampleBefore=state.projects.find((p:any)=>p.id==='sample_ai')
 const nodesBefore=JSON.stringify(sampleBefore.nodes)
 const approvalsBefore=JSON.stringify(sampleBefore.approvals)

 await page.getByRole('link',{name:'任务中心',exact:true}).click()
 await expect(page.locator('.task-list article')).toHaveCount(1)
 await page.getByRole('button',{name:'删除任务：制作计划检查'}).click()
 await page.getByRole('button',{name:'保留任务'}).click()
 await expect(page.locator('.task-list article')).toHaveCount(1)
 state=await workspace(request)
 expect(state.tasks.find((task:any)=>task.id===createdTask.id).deletedAt).toBeUndefined()

 await page.getByRole('button',{name:'删除任务：制作计划检查'}).click()
 await clickAndWaitCommand(page,page.getByRole('button',{name:'删除任务记录',exact:true}))
 await expect(page.locator('.task-list article')).toHaveCount(0)
 await expect(page.locator('.task-list .empty-state')).toContainText('制作记录，会在这里发生')
 state=await workspace(request)
 expect(state.tasks.find((task:any)=>task.id===createdTask.id).deletedAt).toBeTruthy()

 await page.getByRole('button',{name:'已删除',exact:true}).click()
 await expect(page.locator('.task-list article')).toHaveCount(1)
 await clickAndWaitCommand(page,page.getByRole('button',{name:'恢复任务',exact:true}))
 await expect(page.locator('.task-list article')).toHaveCount(0)
 await expect(page.locator('.task-list .empty-state')).toContainText('没有已删除任务')
 await page.getByRole('button',{name:'全部任务',exact:true}).click()
 await expect(page.locator('.task-list article')).toHaveCount(1)

 state=await workspace(request)
 expect(state.tasks.find((task:any)=>task.id===createdTask.id).deletedAt).toBeUndefined()
 const sampleAfter=state.projects.find((p:any)=>p.id==='sample_ai')
 expect(JSON.stringify(sampleAfter.nodes)).toBe(nodesBefore)
 expect(JSON.stringify(sampleAfter.approvals)).toBe(approvalsBefore)

 await page.getByRole('link',{name:'Agent 团队',exact:true}).click()
 await expect(page.locator('.info-strip')).toContainText('当前使用测试模型')
 await expect(page.locator('.agent-card')).toHaveCount(22)
 await expect(page.getByRole('link',{name:'阅读实际代码与完整协作设计'})).toHaveAttribute('href','/guides/agent-runtime.md')
})
