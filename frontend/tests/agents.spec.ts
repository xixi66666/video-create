import {test,expect,type APIRequestContext,type Page,type Request} from '@playwright/test'
import fs from 'node:fs'
import {api,useIsolatedBackend} from './support/isolated-backend'
useIsolatedBackend()

interface PolicyNode{id:string;name:string;agentRole:string;reviewPolicy?:{risk?:string;checks?:{criterion:string;evidence:string;repair:string}[];consultants?:{role:string;reason:string}[]}}
interface PolicyCatalog{nodes:PolicyNode[];agents:{id:string;name:string}[]}

function loadCatalog():PolicyCatalog{return JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as PolicyCatalog}
function sortedRoles(roles:string[]){return [...roles].sort()}
function policyConsultants(node:PolicyNode,catalog:PolicyCatalog){
 if(!node.reviewPolicy)return []
 const valid=new Set(catalog.agents.map(agent=>agent.id)),seen=new Set<string>(),roles:string[]=[]
 const limit=node.reviewPolicy.risk==='HIGH'?2:1
 for(const item of node.reviewPolicy.consultants??[]){
  if(item.role===node.agentRole||!valid.has(item.role)||seen.has(item.role))continue
  seen.add(item.role);roles.push(item.role)
  if(roles.length>=limit)break
 }
 return roles
}
function preferredNode(catalog:PolicyCatalog){
 const preferred=['N08','N02'].map(id=>catalog.nodes.find(node=>node.id===id)).filter((node):node is PolicyNode=>!!node)
 return preferred.find(node=>policyConsultants(node,catalog).length>0)??preferred[0]??catalog.nodes[0]
}
async function createProject(request:APIRequestContext,title:string){
 const state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 const projectId='agent_policy_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8)
 const response=await request.post(api+'/api/v1/commands',{data:{type:'CREATE_PROJECT',expectedVersion:state.version,payload:{id:projectId,title,brief:'隔离测试数据，不调用付费模型'}}})
 expect(response.ok(),await response.text()).toBe(true)
 return projectId
}
async function selectedRoles(page:Page,catalog:PolicyCatalog){
 const ids=catalog.agents.map(agent=>agent.id)
 return await page.locator('input[type=checkbox]:checked').evaluateAll((elements,roleIds)=>elements.map(element=>(element as HTMLInputElement).value).filter(value=>roleIds.includes(value)),ids)
}
async function expectSelectedRoles(page:Page,catalog:PolicyCatalog,expected:string[]){
 await expect.poll(async()=>sortedRoles(await selectedRoles(page,catalog)),{timeout:10000}).toEqual(sortedRoles(expected))
}
function consultantBox(page:Page,role:string){return page.locator(`input[type=checkbox][value="${role}"]`)}
async function expectPrimaryExcluded(page:Page,node:PolicyNode,catalog:PolicyCatalog,expected:string[]){
 expect(expected).not.toContain(node.agentRole)
 await expectSelectedRoles(page,catalog,expected)
 expect(await selectedRoles(page,catalog)).not.toContain(node.agentRole)
 const primaryBox=consultantBox(page,node.agentRole)
 if(await primaryBox.count())await expect(primaryBox).toBeDisabled()
}
async function policySelectionSnapshot(page:Page,catalog:PolicyCatalog,node:PolicyNode){
 const roles=sortedRoles(await selectedRoles(page,catalog))
 const head=(await page.locator('.consultation-policy-head').evaluateAll(elements=>elements.map(element=>element.textContent??''))).join('')
 const riskBadge=(await page.locator('.consultation-policy-head .badge').evaluateAll(elements=>elements.map(element=>(element.textContent??'').trim()))).join('')
 let primaryExcluded=!roles.includes(node.agentRole)
 const primaryBox=consultantBox(page,node.agentRole)
 if(primaryExcluded&&await primaryBox.count())primaryExcluded=await primaryBox.isDisabled()&&!await primaryBox.isChecked()
 const risk=node.reviewPolicy?.risk,limit=risk==='HIGH'?2:risk==='STANDARD'?1:0,riskLabel=risk==='HIGH'?'高风险':'标准风险'
 return {roles,risk:riskBadge===riskLabel&&head.includes(`当前节点评审策略推荐 ${limit} 位会诊专家`),primaryExcluded}
}
function clearConsultantsButton(page:Page){return page.locator('form.run-launch').getByRole('button',{name:'清空',exact:true})}
function restoreRecommendedButton(page:Page){return page.locator('form.run-launch').getByRole('button',{name:'恢复推荐',exact:true})}
async function openAdvancedOptions(page:Page){
 const details=page.locator('form.run-launch details.run-advanced')
 if(!(await details.evaluate(element=>(element as HTMLDetailsElement).open)))await details.locator('summary').click()
 await expect(details).toHaveAttribute('open','')
}

test('真实框架协作、返工、采纳为草稿、删除与恢复',async({page,request})=>{
 const ready=await(await request.get(api+'/api/v1/agent-runs/readiness')).json();expect(ready.data.online).toBe(true);expect(ready.data.liveModelsEnabled).toBe(false);expect(ready.data.profiles).toHaveLength(22)
 let state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 const projectId='agent_browser_'+Date.now()
 expect((await request.post(api+'/api/v1/commands',{data:{type:'CREATE_PROJECT',expectedVersion:state.version,payload:{id:projectId,title:'Agent 协作浏览器验收',brief:'隔离测试数据，不调用付费模型'}}})).ok()).toBe(true)
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto('/projects/'+projectId+'?node=N08');await page.getByRole('link',{name:'启动 Agent 协作'}).click();await expect(page).toHaveURL(new RegExp('/runs\\?projectId='+projectId+'&node=N08'))
 await page.getByRole('button',{name:'启动测试协作'}).click();await expect(page.getByRole('heading',{name:'等你采纳',exact:true})).toBeVisible({timeout:25000})
 await expect(page.locator('.candidate-panel')).toContainText('第 2 版候选');await expect(page.locator('.candidate-panel')).toContainText('要求返工');await expect(page.locator('.run-timeline')).toContainText('task → 选题研究');await expect(page.locator('.run-timeline')).toContainText('独立评审')
 fs.mkdirSync('ui-artifacts',{recursive:true});await page.screenshot({path:'ui-artifacts/agent-run-desktop.png',fullPage:false,animations:'disabled'})
 await page.getByRole('button',{name:'采纳为草稿'}).click();await expect(page.getByRole('heading',{name:'已采纳为草稿',exact:true})).toBeVisible({timeout:12000})
 state=(await(await request.get(api+'/api/v1/workspace')).json()).data;const node=state.projects.find((p:any)=>p.id===projectId).nodes.N08;expect(node.status).toBe('DRAFT');expect(node.output).toBe('');expect(node.draft).toContain('测试模型产物')
 await page.getByRole('button',{name:'删除运行记录'}).click();await expect(page.locator('.run-inbox .run-card')).toHaveCount(0);await page.getByRole('button',{name:'已删除',exact:true}).click();await expect(page.locator('.run-inbox .run-card')).toHaveCount(1);await page.getByRole('button',{name:'恢复记录'}).click();await expect(page.locator('.run-inbox .run-card')).toHaveCount(0)
 await page.getByRole('button',{name:'返回运行列表'}).click();await expect(page.locator('.run-inbox .run-card')).toHaveCount(1)
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'ui-artifacts/agent-run-mobile.png',fullPage:false,animations:'disabled'});expect(errors).toEqual([])
})

test('采纳过期草稿被拒绝，缺失依赖与真实调用被拦截',async({request})=>{
 const state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 const projectId='agent_stale_'+Date.now()
 await request.post(api+'/api/v1/commands',{data:{type:'CREATE_PROJECT',expectedVersion:state.version,payload:{id:projectId,title:'过期候选测试'}}})
 const id='run_'+crypto.randomUUID();expect((await request.post(api+'/api/v1/agent-runs',{data:{id,projectId,nodeId:'N08',mode:'FIXTURE'}})).ok()).toBe(true)
 await expect.poll(async()=>((await(await request.get(api+'/api/v1/agent-runs/'+id)).json()).data.runtime?.status),{timeout:25000}).toBe('WAITING_ACCEPTANCE')
 const current=(await(await request.get(api+'/api/v1/workspace')).json()).data
 await request.post(api+'/api/v1/commands',{data:{type:'SAVE_NODE',expectedVersion:current.version,payload:{projectId,nodeId:'N08',text:'更新后的人工草稿',complete:false}}})
 const response=await request.post(api+'/api/v1/agent-runs/'+id+'/decision',{data:{decision:'ACCEPT'}});expect(response.status()).toBe(409);expect((await response.json()).message).toContain('过期')
 expect((await request.post(api+'/api/v1/agent-runs',{data:{id:'run_'+crypto.randomUUID(),projectId,nodeId:'N15',mode:'FIXTURE'}})).status()).toBe(409)
 expect((await request.post(api+'/api/v1/agent-runs',{data:{id:'run_'+crypto.randomUUID(),projectId,nodeId:'N08',mode:'LIVE'}})).status()).toBe(409)
})

test('FIXTURE按节点策略默认自动选人、排除主责、清空与恢复手动选择并在切换节点后重算',async({page,request})=>{
 test.setTimeout(90000)
 const catalog=loadCatalog(),node=preferredNode(catalog),expected=policyConsultants(node,catalog)
 expect(expected.length,`${node.id} 应有节点策略推荐的会诊角色`).toBeGreaterThan(0)
 const projectId=await createProject(request,'节点策略会诊界面验收')
 await page.goto(`/runs?projectId=${projectId}&node=${node.id}`)
 await expect(page.getByRole('combobox',{name:'节点',exact:true})).toHaveValue(node.id)
 await expectPrimaryExcluded(page,node,catalog,expected)
 await openAdvancedOptions(page)

 const first=expected[0]
 const extra=catalog.agents.find(agent=>agent.id!==node.agentRole&&!expected.includes(agent.id))!.id
 const clearButton=clearConsultantsButton(page),restoreButton=restoreRecommendedButton(page)
 await consultantBox(page,first).uncheck();await consultantBox(page,extra).check()
 await expectSelectedRoles(page,catalog,[...expected.slice(1),extra])
 await restoreButton.click()
 await expectSelectedRoles(page,catalog,expected)
 await consultantBox(page,extra).check()
 await expectSelectedRoles(page,catalog,[...expected,extra])
 await clearButton.click()
 await expectSelectedRoles(page,catalog,[])
 await restoreButton.click()
 await expectSelectedRoles(page,catalog,expected)

 const hasPrimaryInPolicy=(item:PolicyNode)=>(item.reviewPolicy?.consultants??[]).some(entry=>entry.role===item.agentRole)
 const different=(item:PolicyNode)=>item.id!==node.id&&JSON.stringify(sortedRoles(policyConsultants(item,catalog)))!==JSON.stringify(sortedRoles(expected))
 const second=catalog.nodes.find(item=>['N02','N08'].includes(item.id)&&different(item))
  ??catalog.nodes.find(item=>different(item)&&hasPrimaryInPolicy(item))
  ??catalog.nodes.find(hasPrimaryInPolicy)
  ??catalog.nodes.find(different)
  ??catalog.nodes.find(item=>item.id!==node.id)!
 const secondExpected=policyConsultants(second,catalog)
 await consultantBox(page,first).uncheck();await consultantBox(page,extra).check()
 await expectSelectedRoles(page,catalog,[...expected.slice(1),extra])
 await page.getByRole('combobox',{name:'节点',exact:true}).selectOption(second.id)
 await expect(page.getByRole('combobox',{name:'节点',exact:true})).toHaveValue(second.id)
 await expectPrimaryExcluded(page,second,catalog,secondExpected)
 await page.getByRole('combobox',{name:'节点',exact:true}).selectOption(node.id)
 await expectSelectedRoles(page,catalog,expected)

 expect(catalog.nodes).toHaveLength(49)
 const runPosts:string[]=[]
 const trackRunPost=(request:Request)=>{
  if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/v1/agent-runs')runPosts.push(request.url())
 }
 page.on('request',trackRunPost)
 try{
  const nodeSelect=page.getByRole('combobox',{name:'节点',exact:true})
  for(const item of catalog.nodes){
   expect(item.reviewPolicy?.risk,`${item.id} 应配置评审策略风险`).toMatch(/^(STANDARD|HIGH)$/)
   const limit=item.reviewPolicy?.risk==='HIGH'?2:1,itemExpected=policyConsultants(item,catalog)
   expect(itemExpected.length,`${item.id} 应按风险推荐 ${limit} 名会诊`).toBe(limit)
   await nodeSelect.selectOption(item.id,{timeout:5000})
   await expect(nodeSelect).toHaveValue(item.id)
   await page.evaluate(()=>new Promise<void>(resolve=>setTimeout(resolve,0)))
   await expect.poll(async()=>await policySelectionSnapshot(page,catalog,item),{timeout:3000,intervals:[20,50,100]}).toEqual({
    roles:sortedRoles(itemExpected),risk:true,primaryExcluded:true,
   })
  }
 }finally{
  page.off('request',trackRunPost)
 }
 expect(runPosts,'仅切换节点不应发起运行 POST').toEqual([])
})

test('FIXTURE真实提交节点策略推荐角色并在评审结果展示checkResults模拟项',async({page,request})=>{
 test.setTimeout(45000)
 const catalog=loadCatalog(),node=preferredNode(catalog),expected=policyConsultants(node,catalog)
 expect(expected.length,`${node.id} 应有节点策略推荐的会诊角色`).toBeGreaterThan(0)
 const projectId=await createProject(request,'节点策略运行结果验收')
 await page.goto(`/runs?projectId=${projectId}&node=${node.id}`)
 await expectPrimaryExcluded(page,node,catalog,expected)
 const launch=page.getByRole('button',{name:'启动测试协作'})
 await expect(launch).toBeEnabled()
 const submitted=page.waitForRequest(req=>req.method()==='POST'&&new URL(req.url()).pathname==='/api/v1/agent-runs')
 const createdResponse=page.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname==='/api/v1/agent-runs')
 await launch.click()
 const requestBody=(await submitted).postDataJSON()
 expect(requestBody.projectId).toBe(projectId);expect(requestBody.nodeId).toBe(node.id);expect(requestBody.mode).toBe('FIXTURE')
 expect(Array.isArray(requestBody.consultationRoles)).toBe(true)
 expect(requestBody.consultationRoles).not.toContain(node.agentRole)
 expect(sortedRoles(requestBody.consultationRoles)).toEqual(sortedRoles(expected))
 expect(new Set(requestBody.consultationRoles).size).toBe(requestBody.consultationRoles.length)
 const created=(await(await createdResponse).json()).data
 expect(sortedRoles(created.consultationRoles)).toEqual(sortedRoles(expected))
 await expect(page.getByRole('heading',{name:'等你采纳',exact:true})).toBeVisible({timeout:25000})
 const consultantNames=expected.map(role=>catalog.agents.find(agent=>agent.id===role)?.name??role).join('、')
 await expect(page.locator('.run-consultants')).toContainText(consultantNames)
 let detail:any
 await expect.poll(async()=>{detail=(await(await request.get(api+'/api/v1/agent-runs/'+created.id)).json()).data;return detail.runtime?.status},{timeout:25000}).toBe('WAITING_ACCEPTANCE')
 expect(sortedRoles(detail.consultationRoles)).toEqual(sortedRoles(expected))
 const reviews=(detail.runtime?.artifacts??[]).filter((artifact:any)=>artifact.kind==='REVIEW')
 expect(reviews.length).toBeGreaterThan(0)
 const checkCount=node.reviewPolicy?.checks?.length??0
 expect(checkCount).toBeGreaterThanOrEqual(2)
 for(const review of reviews){
  const results=review.content?.checkResults
  expect(Array.isArray(results),'评审产物应包含 checkResults').toBe(true)
  expect(results.length).toBe(checkCount)
  results.forEach((result:any,index:number)=>{
   expect(result.index).toBe(index)
   expect(['PASS','REVISE','UNVERIFIED']).toContain(result.status)
   expect(typeof result.evidence).toBe('string');expect(result.evidence.trim().length).toBeGreaterThan(0)
   expect(typeof result.action).toBe('string');expect(result.action.trim().length).toBeGreaterThan(0)
  })
  const marked=/模拟|FIXTURE|fixture|simulated/i.test(JSON.stringify(review.content))||/模拟|测试/i.test(JSON.stringify(results))
  expect(marked,'FIXTURE 评审结果须标明模拟').toBe(true)
 }
 const allResults=reviews.flatMap((review:any)=>review.content.checkResults) as {index:number;status:string;evidence:string;action:string}[]
 const latestResults=reviews[reviews.length-1].content.checkResults as {index:number;status:string;evidence:string;action:string}[]
 const summaries=page.locator('.run-detail details summary')
 for(let index=0;index<await summaries.count();index++){
  const summary=summaries.nth(index),text=(await summary.textContent())??''
  if(/检查结果|逐项检查|checkResults|评审检查/.test(text)&&await summary.isVisible())await summary.click()
 }
 const reviewText=await page.locator('.run-detail').evaluate(element=>element.textContent??'')
 for(const item of latestResults)expect(reviewText,`应展示检查项 ${item.index} 的证据`).toContain(item.evidence)
 const actionItem=latestResults.find(item=>item.status!=='PASS')??allResults.find(item=>item.status!=='PASS')??latestResults[0]
 expect(reviewText,`应展示检查项 ${actionItem.index} 的整改或处理`).toContain(actionItem.action)
 const statusPatterns:Record<string,RegExp>={PASS:/PASS|通过/,REVISE:/REVISE|返工/,UNVERIFIED:/UNVERIFIED|未核验|待核证|模拟/}
 for(const status of new Set(allResults.map(item=>item.status)))expect(reviewText,`应展示检查状态 ${status}`).toMatch(statusPatterns[status]??new RegExp(status))
 expect(reviewText).toMatch(/模拟|测试|FIXTURE|fixture/i)
})
