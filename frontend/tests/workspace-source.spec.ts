import {test,expect} from '@playwright/test'
import fs from 'node:fs'
import {initialState,type Catalog} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
function workspace(title:string){const state=initialState(catalog);state.projects[0].title=title;return state}
async function refreshStore(page:import('@playwright/test').Page){
 return page.evaluate(async()=>{
  const module=await new Function("return import('/src/stores/workbench.ts')")()
  const store=module.useWorkbench()
  const ok=await store.init()
  return {ok,connection:store.connection,title:store.state.projects[0].title,notice:store.notice}
 })
}

test('服务端刷新失败时保留原工作区，不混入浏览器本地数据',async({page})=>{
 await page.addInitScript(state=>localStorage.setItem('creator-workbench-v1',JSON.stringify(state)),workspace('浏览器本地项目'))
 let count=0
 await page.route('**/api/v1/workspace',route=>++count===1?route.fulfill({json:{data:workspace('服务端项目')}}):route.fulfill({status:503,json:{message:'不可用'}}))
 await page.goto('/')
 await expect(page.getByText('服务端项目').first()).toBeVisible()
 const result=await refreshStore(page)
 expect(result.ok).toBe(false)
 expect(result.connection).toBe('server')
 expect(result.title).toBe('服务端项目')
 expect(result.notice).toBe('无法连接远端作品数据库，请检查后端和网络后重试')
})

test('工作区刷新等待排队中的保存，避免旧快照覆盖新修改',async({page})=>{
 const state=workspace('服务端项目')
 let commandCompleted=false,refreshAfterSave=false,count=0
 await page.route('**/api/v1/workspace',route=>{
  if(++count>1)refreshAfterSave=commandCompleted
  return route.fulfill({json:{data:state}})
 })
 await page.route('**/api/v1/commands',async route=>{
  await new Promise(resolve=>setTimeout(resolve,150))
  commandCompleted=true
  await route.fulfill({json:{data:state}})
 })
 await page.goto('/')
 await expect(page.getByText('服务端项目').first()).toBeVisible()
 await page.evaluate(async()=>{
  const module=await new Function("return import('/src/stores/workbench.ts')")()
  const store=module.useWorkbench()
  await Promise.all([store.command({type:'ADD_IDEA',payload:{text:'测试保存'}},''),store.init()])
 })
 expect(refreshAfterSave).toBe(true)
})

test('初始服务端失败不回退浏览器工作区，恢复后只读取服务端数据',async({page})=>{
 await page.addInitScript(state=>localStorage.setItem('creator-workbench-v1',JSON.stringify(state)),workspace('浏览器本地项目'))
 let available=false,requests=0
 await page.route('**/api/v1/workspace',route=>{
  requests++
  return available?route.fulfill({json:{data:workspace('服务端项目')}}):route.fulfill({status:503,json:{message:'不可用'}})
 })
 await page.goto('/')
 await expect(page.getByRole('heading',{name:'连接作品数据库'})).toBeVisible()
 await expect(page.locator('.workspace-note')).toContainText('数据库未连接')
 await expect(page.getByText('无法连接远端作品数据库，请检查后端和网络后重试').first()).toBeVisible()
 await expect(page.getByText('浏览器本地项目')).toHaveCount(0)
 await expect(page.getByText('服务端项目')).toHaveCount(0)
 const failed=await refreshStore(page)
 expect(failed.ok).toBe(false)
 expect(failed.connection).not.toBe('server')
 expect(failed.title).not.toBe('浏览器本地项目')
 expect(failed.notice).toContain('无法连接远端作品数据库')
 const stateBeforeRecovery=await page.evaluate(async()=>{
  const module=await new Function("return import('/src/stores/workbench.ts')")()
  const store=module.useWorkbench()
  return {ready:store.ready,connection:store.connection,projects:store.state.projects.map((p:{title:string})=>p.title)}
 })
 expect(stateBeforeRecovery.ready).toBe(false)
 expect(stateBeforeRecovery.connection).not.toBe('server')
 expect(stateBeforeRecovery.projects).not.toContain('浏览器本地项目')
 // 服务端恢复后由操作者点击“重新连接”重新读取服务端工作区，浏览器旧数据仍不混入。
 available=true
 await page.getByRole('button',{name:'重新连接',exact:true}).click()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'连接作品数据库'})).toHaveCount(0)
 await expect(page.getByText('服务端项目').first()).toBeVisible()
 await expect(page.getByText('浏览器本地项目')).toHaveCount(0)
 const recovered=await refreshStore(page)
 expect(recovered.ok).toBe(true)
 expect(recovered.connection).toBe('server')
 expect(recovered.title).toBe('服务端项目')
 expect(requests).toBeGreaterThanOrEqual(3)
})

test('已删除的待采纳运行不能从界面采纳或拒绝',async({page})=>{
 const state=workspace('服务端项目'),id='run_deleted_0001'
 const candidate={body:'待核对候选',fields:{},sources:[],uncertainties:[],fixture:true,executionMode:'GENERATE_TEXT',version:1,sha256:'a'.repeat(64)}
 const run={id,projectId:state.projects[0].id,nodeId:'N08',state:'SUBMITTED',deletedAt:'2026-01-01T00:00:00Z',createdAt:'2026-01-01T00:00:00Z',mode:'FIXTURE',executionMode:'GENERATE_TEXT',models:{},limits:{maxModelCalls:30,maxReworks:1},runtime:{status:'WAITING_ACCEPTANCE',artifacts:[{kind:'CANDIDATE',version:1,content:candidate}]},events:[]}
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.route('**/api/v1/agent-runs/readiness',route=>route.fulfill({json:{data:{online:true,liveModelsEnabled:false}}}))
 await page.route('**/api/v1/agent-runs/'+id,route=>route.fulfill({json:{data:run}}))
 await page.route('**/api/v1/agent-runs',route=>route.fulfill({json:{data:[run]}}))
 await page.goto('/runs?run='+id)
 await expect(page.getByText('待核对候选')).toBeVisible()
 await expect(page.getByRole('button',{name:'恢复记录'})).toBeVisible()
 await expect(page.getByRole('button',{name:'采纳为草稿'})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'拒绝候选'})).toHaveCount(0)
})

test('协作服务轮询失败后不再显示已连接，恢复后可重新显示',async({page})=>{
 let available=true
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:workspace('服务端项目')}}))
 await page.route('**/api/v1/agent-runs/readiness',route=>available?route.fulfill({json:{data:{online:true,liveModelsEnabled:true}}}):route.fulfill({status:503,json:{message:'服务暂时不可用'}}))
 await page.route('**/api/v1/agent-runs',route=>route.fulfill({json:{data:[]}}))
 await page.goto('/runs')
 await expect(page.getByText('协作运行服务已连接')).toBeVisible()
 available=false
 await page.getByRole('button',{name:'刷新状态'}).click()
 await expect(page.getByText('运行服务未连接')).toBeVisible()
 await expect(page.getByRole('alert')).toContainText('服务暂时不可用')
 await expect(page.locator('.run-launch-submit')).toBeDisabled()
 available=true
 await page.getByRole('button',{name:'刷新状态'}).click()
 await expect(page.getByText('协作运行服务已连接')).toBeVisible()
})

test('取消未确认时显示重试入口，并在确认前禁止删除',async({page})=>{
 const state=workspace('服务端项目'),id='run_cancel_0001'
 const run={id,projectId:state.projects[0].id,nodeId:'N08',state:'CANCEL_SYNC_FAILED',createdAt:'2026-01-01T00:00:00Z',mode:'FIXTURE',executionMode:'GENERATE_TEXT',models:{},limits:{maxModelCalls:30,maxReworks:1},runtime:{status:'RUNNING',artifacts:[]},events:[]}
 let action=''
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.route('**/api/v1/agent-runs/readiness',route=>route.fulfill({json:{data:{online:true,liveModelsEnabled:false}}}))
 await page.route('**/api/v1/agent-runs/'+id+'/control',route=>{action=route.request().postDataJSON().action;run.state='CANCEL_PENDING_SYNC';return route.fulfill({json:{data:run}})})
 await page.route('**/api/v1/agent-runs/'+id,route=>route.fulfill({json:{data:run}}))
 await page.route('**/api/v1/agent-runs',route=>route.fulfill({json:{data:[run]}}))
 await page.goto('/runs?run='+id)
 await expect(page.getByRole('heading',{name:'取消结果未确认'})).toBeVisible()
 await expect(page.getByRole('button',{name:'删除运行记录'})).toBeDisabled()
 await page.getByRole('button',{name:'重试取消'}).click()
 await expect(page.getByRole('heading',{name:'取消同步中'})).toBeVisible()
 await expect(page.getByRole('button',{name:'删除运行记录'})).toBeDisabled()
 expect(action).toBe('RETRY')
})

test('投递失败时保留取消入口并提示远端状态未知',async({page})=>{
 const state=workspace('服务端项目'),id='run_failed_0001'
 const run={id,projectId:state.projects[0].id,nodeId:'N08',state:'SUBMISSION_FAILED',createdAt:'2026-01-01T00:00:00Z',mode:'FIXTURE',executionMode:'GENERATE_TEXT',models:{},limits:{maxModelCalls:30,maxReworks:1},events:[]}
 let action=''
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.route('**/api/v1/agent-runs/readiness',route=>route.fulfill({json:{data:{online:true,liveModelsEnabled:false}}}))
 await page.route('**/api/v1/agent-runs/'+id+'/control',route=>{action=route.request().postDataJSON().action;run.state='CANCEL_PENDING_SYNC';return route.fulfill({json:{data:run}})})
 await page.route('**/api/v1/agent-runs/'+id,route=>route.fulfill({json:{data:run}}))
 await page.route('**/api/v1/agent-runs',route=>route.fulfill({json:{data:[run]}}))
 await page.goto('/runs?run='+id)
 await expect(page.getByText('请求可能已经到达远端；取消需要确认远端状态。')).toBeVisible()
 await expect(page.getByRole('button',{name:'删除运行记录'})).toBeDisabled()
 await page.getByRole('button',{name:'取消运行'}).click()
 await expect(page.getByRole('heading',{name:'取消同步中'})).toBeVisible()
 expect(action).toBe('CANCEL')
})

test('协作运行页默认使用全局模型、自动定位可执行节点并就近提示阻塞',async({page})=>{
 const state=workspace('服务端项目')
 state.models=[{id:'model_oc',name:'DeepSeek V4.1 Flash 1214',provider:'OpenCode Go',protocol:'CHAT_COMPLETIONS_COMPATIBLE',baseUrl:'https://opencode.ai/inference/go/openai/v1',remoteModelId:'deepseek-v4.1-flash',credentialRef:'OPENCODE_API_KEY',capabilities:['TEXT_REASONING'],parameters:{},enabled:false,verified:false}]
 state.globalBindings={$default:'model_oc'}
 const project=state.projects[0]
 project.nodes=Object.fromEntries(catalog.nodes.map(node=>[node.id,{status:'NOT_STARTED',draft:'',output:'',revision:0,dependencies:{}}])) as any
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.route('**/api/v1/agent-runs/readiness',route=>route.fulfill({json:{data:{online:true,liveModelsEnabled:true,profiles:[]}}}))
 await page.route('**/api/v1/agent-runs',route=>route.fulfill({json:{data:[]}}))
 await page.goto('/runs')
 const modelSelect=page.getByRole('combobox',{name:'运行模型',exact:true})
 await expect(modelSelect).toHaveValue('LIVE')
 await expect(modelSelect.locator('option:checked')).toContainText('DeepSeek V4.1 Flash 1214')
 await expect(page.locator('form.run-launch')).not.toContainText('白名单')
 const details=page.locator('form.run-launch details.run-advanced')
 expect(await details.evaluate(element=>(element as HTMLDetailsElement).open)).toBe(false)
 const projectSelect=page.getByRole('combobox',{name:'作品',exact:true})
 await projectSelect.selectOption(project.id)
 const nodeSelect=page.getByRole('combobox',{name:'节点',exact:true})
 await expect(nodeSelect).toHaveValue('N02')
 await expect(page.getByRole('button',{name:'启动模型协作',exact:true})).toBeEnabled()
 await nodeSelect.selectOption('N18')
 const blocking=page.locator('.run-blocking')
 await expect(blocking).toContainText('等待 N17 实际验证')
 await expect(blocking.getByRole('link',{name:/去处理 N17 实际验证/})).toHaveAttribute('href',`/projects/${project.id}?node=N17`)
 await expect(page.getByRole('button',{name:'启动模型协作',exact:true})).toBeDisabled()
 await blocking.getByRole('button',{name:/改选 N02 盘点自身条件/}).click()
 await expect(nodeSelect).toHaveValue('N02')
 await expect(page.getByRole('button',{name:'启动模型协作',exact:true})).toBeEnabled()
 await details.locator('summary').click()
 expect(await details.evaluate(element=>(element as HTMLDetailsElement).open)).toBe(true)
})
