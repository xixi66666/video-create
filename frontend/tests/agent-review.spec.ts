import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import {applyCommand,initialState,type Catalog,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

type CommandBody={type:string;payload:Record<string,any>;expectedVersion?:number}

/**
 * 显式模拟服务端工作区与命令合同：/workspace 始终由服务端返回，
 * /commands 按 CAS 版本和领域命令校验后更新服务端状态；不再依赖浏览器本地存储。
 */
async function mockWorkspaceServer(page:Page,initial:WorkspaceState){
 let state=initial
 const commands:CommandBody[]=[]
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{code:0,data:state}}))
 await page.route('**/api/v1/commands',route=>{
  const command=route.request().postDataJSON() as CommandBody
  commands.push(command)
  if(command.expectedVersion!==undefined&&command.expectedVersion!==state.version)
   return route.fulfill({status:409,json:{code:409,message:'工作区版本已变化，请刷新后重试'}})
  try{
   state=applyCommand(state,{type:command.type,payload:command.payload,expectedVersion:command.expectedVersion},catalog)
   return route.fulfill({json:{code:0,message:'已保存',data:state}})
  }catch(error){
   return route.fulfill({status:400,json:{code:400,message:error instanceof Error?error.message:'操作失败'}})
  }
 })
 await page.route('**/api/v1/agent-runs**',route=>{
  const pathname=new URL(route.request().url()).pathname
  if(pathname.endsWith('/readiness'))
   return route.fulfill({json:{code:0,data:{online:false,liveModelsEnabled:false,message:'隔离测试未连接协作服务'}}})
  return route.fulfill({json:{code:0,data:[]}})
 })
 await page.route('**/api/v1/production-tools**',route=>{
  const pathname=new URL(route.request().url()).pathname
  if(pathname.endsWith('/readiness'))
   return route.fulfill({json:{code:0,data:{huobaoExpectedVersion:'0.1.0',kitsuExpectedVersion:'0.1.0',zouExpectedVersion:'0.1.0',ltxExpectedVersion:'0.1.0',huobao:{configured:false,online:false,message:'隔离测试未配置火宝'},kitsu:{configured:false,online:false,message:'隔离测试未配置 Kitsu'},ltx:{online:false,message:'隔离测试未配置 LTX'}}}})
  return route.fulfill({json:{code:0,data:{}}})
 })
 return {state:()=>state,commands}
}

test('专家测试草稿显示风险，修改后重新确认，并将人工确认送至服务端',async({page})=>{
 const state=initialState(catalog),node=state.projects[0].nodes.N08
 node.status='DRAFT';node.draft='测试正文';node.agentDraftReview={runId:'run_test_example',fixture:true,uncertainties:['未核验事实'],candidateVersion:2,fixtureBody:'测试正文'}
 const server=await mockWorkspaceServer(page,state)
 await page.goto('/projects/sample_focus?node=N08')
 await expect(page.getByRole('heading',{name:'测试产物 · 仅供流程验证'})).toBeVisible()
 await expect(page.getByText('未核验事实')).toBeVisible()
 const complete=page.getByRole('button',{name:'标记产物完成',exact:true})
 await expect(complete).toBeDisabled()
 const acknowledged=page.getByRole('checkbox',{name:/我已核对草稿和待核实事项/})
 const replaced=page.getByRole('checkbox',{name:/我已移除测试正文与占位内容/})
 await acknowledged.check();await replaced.check();await expect(complete).toBeEnabled()
 await page.getByLabel('本节点产物').fill('用户提供的真实想法')
 await expect(acknowledged).not.toBeChecked();await expect(replaced).not.toBeChecked();await expect(complete).toBeDisabled()
 await acknowledged.check();await replaced.check();await complete.click()
 await expect(page).toHaveURL(/node=N24/)
 const command=server.commands.at(-1)
 expect(command?.type).toBe('SAVE_NODE')
 expect(command?.payload).toMatchObject({projectId:'sample_focus',nodeId:'N08',text:'用户提供的真实想法',complete:true})
 expect(command?.payload.agentReview).toEqual({runId:'run_test_example',acknowledged:true,fixtureReplaced:true})
 const saved=server.state().projects[0].nodes.N08
 expect(saved.status).toBe('COMPLETED')
 expect(saved.draft).toBe('用户提供的真实想法')
 expect(saved.output).toBe('用户提供的真实想法')
 expect(saved.agentDraftReview?.reviewedByHuman).toBe(true)
 expect(saved.agentDraftReview?.reviewedAt).toBeTruthy()
 await expect(page.locator('.editor-top .node-id')).toHaveText('N24')
 await page.locator('.node-item').filter({hasText:'N08'}).click()
 await expect(page.getByText('当前完成版本已记录人工确认；修改后需重新确认。')).toBeVisible()
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('普通手写产物不要求专家审阅确认',async({page})=>{
 const state=initialState(catalog),node=state.projects[0].nodes.N08
 node.status='NOT_STARTED';node.draft='';node.output='';node.revision=0
 delete node.agentDraftReview
 const server=await mockWorkspaceServer(page,state)
 await page.goto('/projects/sample_focus?node=N08')
 await expect(page.locator('.agent-review')).toHaveCount(0)
 await page.getByLabel('本节点产物').fill('手工填写的内容')
 const complete=page.getByRole('button',{name:'标记产物完成',exact:true})
 await expect(complete).toBeEnabled()
 await page.getByRole('button',{name:'保存草稿',exact:true}).click()
 await expect(page.locator('.editor-save-state')).toHaveText('内容已保存')
 const command=server.commands.at(-1)
 expect(command?.type).toBe('SAVE_NODE')
 expect(command?.payload).toMatchObject({projectId:'sample_focus',nodeId:'N08',text:'手工填写的内容',complete:false})
 expect(command?.payload.agentReview).toBeUndefined()
 const saved=server.state().projects[0].nodes.N08
 expect(saved.status).toBe('DRAFT')
 expect(saved.draft).toBe('手工填写的内容')
 expect(saved.output).toBe('')
})

test('服务端确认后可完成并跨刷新保留人工复核状态',async({page})=>{
 const state=initialState(catalog),node=state.projects[0].nodes.N08
 node.status='DRAFT';node.draft='测试正文';node.agentDraftReview={runId:'run_server_fixture',fixture:true,fixtureBody:'测试正文',uncertainties:['来源待核实']}
 const server=await mockWorkspaceServer(page,state)
 await page.goto('/projects/sample_focus?node=N08')
 const complete=page.getByRole('button',{name:'标记产物完成',exact:true})
 await page.getByLabel('本节点产物').fill('用户亲自提供的材料')
 await page.getByRole('checkbox',{name:/我已核对草稿和待核实事项/}).check()
 await page.getByRole('checkbox',{name:/我已移除测试正文与占位内容/}).check()
 await complete.click()
 await expect(page).toHaveURL(/node=N24/)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N24')
 const command=server.commands.at(-1)
 expect(command?.type).toBe('SAVE_NODE')
 expect(command?.payload.agentReview).toEqual({runId:'run_server_fixture',acknowledged:true,fixtureReplaced:true})
 const saved=server.state().projects[0].nodes.N08
 expect(saved.status).toBe('COMPLETED')
 expect(saved.draft).toBe('用户亲自提供的材料')
 expect(saved.output).toBe('用户亲自提供的材料')
 expect(saved.agentDraftReview?.reviewedByHuman).toBe(true)
 expect(saved.agentDraftReview?.reviewedAt).toBeTruthy()
 await page.locator('.node-item').filter({hasText:'N08'}).click()
 await expect(page.getByText('当前完成版本已记录人工确认；修改后需重新确认。')).toBeVisible()
 await page.reload()
 await expect(page.locator('.editor-top .node-id')).toHaveText('N08')
 await expect(page.getByLabel('本节点产物')).toHaveValue('用户亲自提供的材料')
 await expect(page.getByText('当前完成版本已记录人工确认；修改后需重新确认。')).toBeVisible()
})
