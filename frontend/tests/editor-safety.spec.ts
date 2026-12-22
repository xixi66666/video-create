import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {applyCommand,initialState,type Catalog,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const GATE_SHOT_DIR=(process.env.GATE_SHOT_DIR??'').trim()

type CommandBody={type:string;payload:Record<string,any>;expectedVersion?:number}

/**
 * 显式模拟服务端工作区与命令合同：/workspace 始终由服务端返回，/commands 按
 * CAS 版本和领域命令校验后更新服务端状态，不依赖浏览器本地保存。
 * 其余 API 仅放行已知只读模拟，未登记接口与外部主机请求一律阻止。
 */
async function mockWorkspaceServer(page:Page,initial:WorkspaceState,options:{failCommands?:boolean|((command:CommandBody)=>boolean)}={}){
 let state=initial
 const commands:CommandBody[]=[]
 const blockedRequests:string[]=[]
 const externalRequests:string[]=[]
 await page.route(url=>['http:','https:'].includes(url.protocol)&&!['127.0.0.1','localhost'].includes(url.hostname),async route=>{
  externalRequests.push(route.request().url())
  await route.abort('blockedbyclient')
 })
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url())
  if(!['127.0.0.1','localhost'].includes(url.hostname)){
   externalRequests.push(request.url())
   await route.abort('blockedbyclient')
   return
  }
  const pathname=url.pathname
  if(pathname==='/api/v1/workspace')return route.fulfill({json:{code:0,data:state}})
  if(pathname==='/api/v1/commands'){
   const command=request.postDataJSON() as CommandBody
   commands.push(command)
   const failed=typeof options.failCommands==='function'?options.failCommands(command):options.failCommands===true
   if(failed)return route.fulfill({status:409,json:{code:409,message:'测试版本冲突'}})
   if(command.expectedVersion!==undefined&&command.expectedVersion!==state.version)
    return route.fulfill({status:409,json:{code:409,message:'工作区版本已变化，请刷新后重试'}})
   try{
    state=applyCommand(state,{type:command.type,payload:command.payload,expectedVersion:command.expectedVersion},catalog)
    return route.fulfill({json:{code:0,message:'已保存',data:state}})
   }catch(error){
    return route.fulfill({status:400,json:{code:400,message:error instanceof Error?error.message:'操作失败'}})
   }
  }
  if(pathname.startsWith('/api/v1/agent-runs')){
   if(pathname.endsWith('/readiness'))
    return route.fulfill({json:{code:0,data:{online:false,liveModelsEnabled:false,message:'隔离测试未连接协作服务'}}})
   return route.fulfill({json:{code:0,data:[]}})
  }
  if(pathname.startsWith('/api/v1/production-tools')){
   if(pathname.endsWith('/readiness'))
    return route.fulfill({json:{code:0,data:{huobaoExpectedVersion:'0.1.0',kitsuExpectedVersion:'0.1.0',zouExpectedVersion:'0.1.0',ltxExpectedVersion:'0.1.0',huobao:{configured:false,online:false,message:'隔离测试未配置火宝'},kitsu:{configured:false,online:false,message:'隔离测试未配置 Kitsu'},ltx:{online:false,message:'隔离测试未配置 LTX'}}}})
   return route.fulfill({json:{code:0,data:{}}})
  }
  if(pathname.startsWith('/api/v1/comfy-runs')){
   if(pathname.endsWith('/readiness'))
    return route.fulfill({json:{code:0,data:{enabled:false,online:false,onDemand:false,templates:[],message:'隔离测试未连接 ComfyUI'}}})
   return route.fulfill({json:{code:0,data:[]}})
  }
  blockedRequests.push(`${request.method()} ${pathname}`)
  return route.fulfill({status:503,json:{code:503,message:'隔离测试已阻止未登记接口请求'}})
 })
 return {state:()=>state,commands,blockedRequests,externalRequests}
}

async function openNode(page:Page,node='N02',options:{failCommands?:boolean|((command:CommandBody)=>boolean)}={}){
 const server=await mockWorkspaceServer(page,initialState(catalog),options)
 await page.goto('/projects/sample_focus?node='+node)
 return server
}

test('切换节点可取消或保存草稿，返回与刷新后文本仍在',async({page})=>{
 const server=await openNode(page,'N02')
 await page.getByLabel('本节点产物').fill('未保存的创作内容')
 await page.locator('.node-item').filter({hasText:'N03'}).click()
 await expect(page.getByRole('dialog')).toBeVisible()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('未保存的创作内容')
 expect(server.commands).toHaveLength(0)
 await page.locator('.node-item').filter({hasText:'N03'}).click()
 await page.getByRole('button',{name:'保存草稿并继续'}).click()
 await expect(page).toHaveURL(/node=N03/)
 expect(server.commands).toHaveLength(1)
 expect(server.commands[0]).toMatchObject({type:'SAVE_NODE',payload:{projectId:'sample_focus',nodeId:'N02',text:'未保存的创作内容',complete:false}})
 expect(server.state().projects[0].nodes.N02.draft).toBe('未保存的创作内容')
 await page.locator('.node-item').filter({hasText:'N02'}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('未保存的创作内容')
 await page.reload();await expect(page.getByLabel('本节点产物')).toHaveValue('未保存的创作内容')
})

test('离开作品、覆盖模板及导入文本都保护编辑内容',async({page})=>{
 const server=await openNode(page,'N02')
 await page.getByLabel('本节点产物').fill('保留我的草稿')
 await page.getByRole('button',{name:'插入字段模板'}).click()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('保留我的草稿')
 await page.locator('input[type=file]').setInputFiles({name:'draft.txt',mimeType:'text/plain',buffer:Buffer.from('导入的新文本')})
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page.getByLabel('本节点产物')).toHaveValue('保留我的草稿')
 await page.getByRole('link',{name:'我的作品',exact:true}).first().click()
 await page.getByRole('button',{name:'取消',exact:true}).click()
 await expect(page).toHaveURL(/projects\/sample_focus/)
 await expect(page.getByLabel('本节点产物')).toHaveValue('保留我的草稿')
 expect(server.commands).toHaveLength(0)
 expect(server.state().version).toBe(0)
 expect(server.state().projects[0].nodes.N02.draft).not.toBe('保留我的草稿')
})

test('阻塞节点提示可执行的下一步',async({page})=>{
 const server=await mockWorkspaceServer(page,initialState(catalog))
 await page.goto('/projects/sample_focus?node=N10')
 await expect(page.locator('.blocked-note')).toContainText('等待方向确认（G01）')
 await page.getByRole('button',{name:'去确认 G01',exact:true}).click()
 await expect(page).toHaveURL(/gate=G01/)
 await expect(page.locator('.gate-review')).toContainText('方向确认')
 await page.goto('/projects/sample_focus?node=N50')
 await expect(page.locator('.blocked-note')).toContainText('等待 N49')
 await page.getByRole('button',{name:'去完成 N49',exact:true}).click()
 await expect(page).toHaveURL(/node=N49/)
 expect(server.commands).toHaveLength(0)
})

test('拍板打开对应材料与版本清单，并保留逐项查看上下文',async({page})=>{
 const server=await mockWorkspaceServer(page,initialState(catalog))
 await page.goto('/approvals')
 await page.locator('.approval-card').filter({hasText:'选题立项'}).filter({hasText:'把时间，留给重要的事'}).getByRole('link',{name:'打开材料'}).click()
 await expect(page).toHaveURL(/gate=G02/)
 await expect(page.locator('.gate-review')).toContainText('选题立项')
 await expect(page.locator('.gate-material')).toHaveCount(7)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N14')
 await page.locator('.gate-material').filter({hasText:'N08'}).click()
 await expect(page).toHaveURL(/gate=G02/)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N08')
 expect(server.commands).toHaveLength(0)
 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
 fs.mkdirSync('ui-artifacts',{recursive:true})
 await page.screenshot({path:'ui-artifacts/gate-materials-mobile.png',fullPage:true,animations:'disabled'})
})

test('刷新触发原生未保存提示，取消刷新后保留输入',async({page})=>{
 const server=await openNode(page,'N02')
 await page.getByLabel('本节点产物').fill('刷新前未保存的文字')
 const dialog=page.waitForEvent('dialog')
 // 取消 beforeunload 后不会完成导航，限定导航等待而不等待测试总超时。
 const reload=page.reload({timeout:2000}).catch(()=>null)
 const warning=await dialog
 expect(warning.type()).toBe('beforeunload')
 await warning.dismiss()
 await reload
 await expect(page.getByLabel('本节点产物')).toHaveValue('刷新前未保存的文字')
 expect(server.commands).toHaveLength(0)
 expect(server.state().version).toBe(0)
})

 test('保存失败时保留输入且阻止离开，明确放弃后才能切换',async({page})=>{
 const server=await openNode(page,'N02',{failCommands:true})
 await page.getByLabel('本节点产物').fill('保存失败仍保留')
 await page.locator('.node-item').filter({hasText:'N03'}).click()
 await expect(page.getByRole('dialog')).toBeVisible()
 await page.getByRole('button',{name:'保存草稿并继续'}).click()
 await expect(page.locator('.toast.error')).toContainText('测试版本冲突')
 await expect(page.getByRole('dialog')).toBeVisible()
 await expect(page.getByLabel('本节点产物')).toHaveValue('保存失败仍保留')
 await expect(page).toHaveURL(/node=N02/)
 expect(server.commands).toHaveLength(1)
 expect(server.commands[0]).toMatchObject({type:'SAVE_NODE',payload:{projectId:'sample_focus',nodeId:'N02',text:'保存失败仍保留',complete:false}})
 expect(server.state().version).toBe(0)
 expect(server.state().projects[0].nodes.N02.draft).not.toBe('保存失败仍保留')
 await page.getByRole('button',{name:'放弃修改并继续'}).click()
 await expect(page).toHaveURL(/node=N03/)
})

function g03ScenarioState():WorkspaceState{
 const state=initialState(catalog)
 const project=state.projects.find(item=>item.id==='sample_focus')
 if(!project)throw new Error('测试状态缺少 sample_focus 作品')
 const complete=(id:string,text:string)=>{
  const node=project.nodes[id]
  if(!node)throw new Error('测试状态缺少节点 '+id)
  node.status='COMPLETED'
  node.revision=Math.max(1,node.revision)
  node.draft=text
  node.output=text
 }
 for(const id of ['N16','N17','N18','N19','N20','N21','N22','N23'])complete(id,`已采用产物 ${id}`)
 complete('N24','{"shots":[],"claims":[],"sourceRefs":["隔离验收原创分镜"]}')
 complete('N25','隔离验收已完成 N25')
 complete('N26','隔离验收已完成 N26')
 project.nodes.N27.status='NOT_STARTED'
 project.nodes.N27.draft=''
 project.nodes.N27.output=''
 return state
}

function blockedG03Button(page:Page){
 return page.locator('.blocked-note').getByRole('button',{name:'去确认 G03',exact:true})
}

async function scrollBlockedG03ButtonIntoView(page:Page){
 const button=blockedG03Button(page)
 await expect(button).toBeVisible()
 await button.evaluate(element=>element.scrollIntoView({block:'center',inline:'nearest'}))
 await expect.poll(async()=>await button.evaluate(element=>{
  const box=element.getBoundingClientRect()
  const topbar=document.querySelector('.topbar')?.getBoundingClientRect()
  return box.top>=(topbar?.bottom??0)&&box.bottom<=window.innerHeight&&box.left>=0&&box.right<=window.innerWidth
 })).toBe(true)
 return button
}

async function gatePositionSnapshot(page:Page){
 return await page.evaluate(()=>{
  const rect=(element:Element|null)=>{
   if(!element)return null
   const box=element.getBoundingClientRect()
   return {top:box.top,bottom:box.bottom,left:box.left,right:box.right,width:box.width,height:box.height}
  }
  const panel=document.querySelector('.gate-review')
  const topbar=document.querySelector('.topbar')
  const heading=document.querySelector('.gate-review-heading')
  const confirm=document.querySelector('.gate-review-heading button')
  const active=document.activeElement as HTMLElement|null
  return {
   topbar:rect(topbar),panel:rect(panel),heading:rect(heading),confirm:rect(confirm),
   activeIsPanel:!!panel&&active===panel,
   activeIsConfirm:!!confirm&&active===confirm,
   activeClass:typeof active?.className==='string'?active.className:'',
   panelTabIndex:panel?.getAttribute('tabindex')??'',
   innerHeight:window.innerHeight,innerWidth:window.innerWidth,scrollY:window.scrollY,
  }
 })
}

async function expectGateReviewPositioned(page:Page){
 await expect(page.locator('.gate-review')).toBeVisible()
 await expect.poll(async()=>{
  const snapshot=await gatePositionSnapshot(page)
  if(!snapshot.topbar||!snapshot.panel||!snapshot.heading||!snapshot.confirm)return false
  const barBottom=snapshot.topbar.bottom
  return snapshot.activeIsPanel
   &&snapshot.panel.top>=barBottom-1
   &&snapshot.panel.bottom<=snapshot.innerHeight+1
   &&snapshot.heading.top>=barBottom-1&&snapshot.heading.bottom<=snapshot.innerHeight+1
   &&snapshot.confirm.top>=barBottom-1&&snapshot.confirm.bottom<=snapshot.innerHeight+1
 },{timeout:8000}).toBe(true)
 const snapshot=await gatePositionSnapshot(page)
 expect(snapshot.activeIsPanel,'焦点应落在 .gate-review 区域本身').toBe(true)
 expect(snapshot.activeIsConfirm,'不能自动聚焦确认按钮').toBe(false)
 expect(snapshot.activeClass).toContain('gate-review')
 expect(snapshot.panelTabIndex,'.gate-review 应设置 tabindex=-1').toBe('-1')
 const barBottom=snapshot.topbar!.bottom
 for(const item of [
  {label:'审阅面板',rect:snapshot.panel!},
  {label:'标题区',rect:snapshot.heading!},
  {label:'确认按钮',rect:snapshot.confirm!},
 ]){
  expect(item.rect.top,`${item.label}不应被固定顶栏遮住`).toBeGreaterThanOrEqual(barBottom-1)
  expect(item.rect.bottom,`${item.label}应完整位于视口高度内`).toBeLessThanOrEqual(snapshot.innerHeight+1)
  expect(item.rect.left,`${item.label}不应超出视口左侧`).toBeGreaterThanOrEqual(-1)
  expect(item.rect.right,`${item.label}不应超出视口右侧`).toBeLessThanOrEqual(snapshot.innerWidth+1)
 }
 expect(snapshot.confirm!.width).toBeGreaterThan(0)
 expect(snapshot.confirm!.height).toBeGreaterThanOrEqual(32)
}

function expectPreservedGateUrl(page:Page,gate:'G03'|null){
 const url=new URL(page.url())
 expect(url.pathname).toBe('/projects/sample_focus')
 expect(url.searchParams.get('node')).toBe('N27')
 expect(url.searchParams.get('source')).toBe('bottom')
 if(gate)expect(url.searchParams.get('gate')).toBe(gate)
 else expect(url.searchParams.has('gate')).toBe(false)
}

async function maybeGateShot(page:Page,viewportId:string){
 if(!GATE_SHOT_DIR)return
 fs.mkdirSync(GATE_SHOT_DIR,{recursive:true})
 await page.screenshot({path:path.join(GATE_SHOT_DIR,`gate-from-blocked-${viewportId}.png`),animations:'disabled'})
}

test('阻塞提示定位 G03 审阅面板：桌面与手机几何、焦点、重复点击与取消未保存守卫',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'})
 const server=await mockWorkspaceServer(page,g03ScenarioState())
 const base='/projects/sample_focus?node=N27&source=bottom'
 const viewports=[{id:'desktop',width:1366,height:850},{id:'mobile',width:390,height:844}]
 for(const viewport of viewports){
  await page.setViewportSize({width:viewport.width,height:viewport.height})
  await page.goto(base)
  await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
  await expect(page.locator('.editor-top .node-id')).toHaveText('N27')
  await expect(page.locator('.gate-review')).toHaveCount(0)

  // 点击前先把 N27 底部的阻塞提示按钮滚进视区，此时审阅面板尚未插入上方。
  const button=await scrollBlockedG03ButtonIntoView(page)
  const beforeClick=await page.evaluate(()=>({scrollY:window.scrollY,innerHeight:window.innerHeight}))
  expect(beforeClick.scrollY,'应从页面下方滚动按钮进入视区').toBeGreaterThan(0)
  const buttonBox=await button.boundingBox()
  expect(buttonBox).not.toBeNull()
  expect(buttonBox!.y).toBeGreaterThanOrEqual(0)
  expect(buttonBox!.y+buttonBox!.height).toBeLessThanOrEqual(viewport.height+1)

  await button.click()
  await expectGateReviewPositioned(page)
  expectPreservedGateUrl(page,'G03')
  expect(await page.evaluate(()=>window.scrollY),'定位后应从底部重新滚到上方审阅面板').toBeLessThan(beforeClick.scrollY)
  await expect(page.locator('.editor-top .node-id')).toHaveText('N27')
  await expect(page.locator('.gate-review-heading')).toContainText('G03')
  await expect(page.locator('.gate-review-heading')).toContainText('制作方案确认')
  const confirmButton=page.locator('.gate-review-heading button')
  await expect(confirmButton).toBeEnabled()
  await expect(confirmButton).toHaveText('确认当前版本')
  await maybeGateShot(page,viewport.id)
  expect(server.commands).toHaveLength(0)
  expect(server.state().version).toBe(0)
  expect(server.state().projects[0].approvals.G03).toBeUndefined()

  // 从底部再次点击同一按钮（URL 已含 gate=G03）也必须重新定位并聚焦面板。
  await scrollBlockedG03ButtonIntoView(page)
  expect(await page.evaluate(()=>window.scrollY)).toBeGreaterThan(0)
  await blockedG03Button(page).click()
  await expectGateReviewPositioned(page)
  expectPreservedGateUrl(page,'G03')
  await expect(page.locator('.editor-top .node-id')).toHaveText('N27')
  await expect(confirmButton).toBeEnabled()
  expect(server.commands).toHaveLength(0)
  expect(server.state().version).toBe(0)

  // 有未保存修改时点击按钮：取消守卫后不得跳转、滚动、丢草稿或发命令。
  await page.goto(base)
  await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
  const draft=`未保存的 N27 草稿 ${viewport.id}`
  await page.getByLabel('本节点产物').fill(draft)
  await expect(page.locator('.editor-save-state')).toContainText('有未保存的修改')
  const guardButton=await scrollBlockedG03ButtonIntoView(page)
  const scrollBeforeGuard=await page.evaluate(()=>window.scrollY)
  await guardButton.click()
  const dialog=page.locator('dialog[open]')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('保护当前编辑内容')
  await expect(dialog).toContainText('未保存的修改')
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  expectPreservedGateUrl(page,null)
  await expect(page.locator('.gate-review')).toHaveCount(0)
  await expect(page.getByLabel('本节点产物')).toHaveValue(draft)
  await expect(page.locator('.editor-top .node-id')).toHaveText('N27')
  await expect(blockedG03Button(page)).toBeVisible()
  const afterCancel=await page.evaluate(()=>({scrollY:window.scrollY,activeIsGate:!!document.activeElement?.classList.contains('gate-review')}))
  expect(Math.abs(afterCancel.scrollY-scrollBeforeGuard),'取消守卫后不应滚动到面板').toBeLessThanOrEqual(2)
  expect(afterCancel.activeIsGate,'取消守卫后不应聚焦审阅面板').toBe(false)
  expect(server.commands).toHaveLength(0)
  expect(server.state().version).toBe(0)
  expect(server.state().projects[0].nodes.N27.draft).not.toBe(draft)
  expect(server.state().projects[0].approvals.G03).toBeUndefined()
  // 还原为已保存状态，避免下个视口导航触发 beforeunload。
  await page.getByLabel('本节点产物').fill('')
 }
 expect(server.blockedRequests,'不得请求未登记的接口或服务').toEqual([])
 expect(server.externalRequests,'不得请求外部主机').toEqual([])
 expect(server.commands,'只读定位与取消守卫均不得发送命令').toHaveLength(0)
})
