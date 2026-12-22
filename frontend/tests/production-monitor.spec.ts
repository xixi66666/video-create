import {test,expect,type Locator,type Page} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {initialState,makeProject,statusNames,type Catalog,type NodeStatus,type Project,type WorkspaceState} from '../src/lib/domain'

/**
 * 制作流程动态观察面板只读验收。
 * 工作区数据由现有节点目录在内存中构造，通过 page.route 拦截 /api/**；
 * 未登记者与外部请求一律阻止，不连接真实后端、数据库或模型服务。
 * 可选截图：设置环境变量 PRODUCTION_MONITOR_SHOT_DIR 指向临时目录。
 */

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const nodesById=new Map(catalog.nodes.map(node=>[node.id,node]))
const SHOT_ROOT=(process.env.PRODUCTION_MONITOR_SHOT_DIR??'').trim()
const NODE_COUNT=49
const PROJECT_A='monitor_alpha',PROJECT_B='monitor_beta'
const TITLE_A='流程验证作品甲',TITLE_B='流程验证作品乙'
const STATUS_WORDS=Object.values(statusNames)
const MONITOR='.production-monitor'
const INSPECTOR='.flow-inspector'

interface MonitorServer{
 state:WorkspaceState
 workspaceGets:number
 workspaceFails:number
 failWorkspace:boolean
 writes:string[]
 mutations:string[]
 unexpected:string[]
 external:string[]
}

type EdgeRelation='upstream'|'downstream'|'none'

interface GraphEdgeView{id:string;from:string;to:string;d:string;highlight:EdgeRelation}
interface GraphFlowView{d:string;relation:EdgeRelation;strokeDashoffset:string}
interface GraphSnapshot{edges:GraphEdgeView[];flows:GraphFlowView[]}

function buildProject(id:string,title:string,overrides:Record<string,NodeStatus>):Project{
 const project=makeProject({
  id,title,brief:`${title}：仅用于流程观察面板的内存验证数据。`,template:'SCREENCAST',platforms:['DOUYIN','XIAOHONGSHU'],budget:120,sample:false,
 },catalog.nodes)
 project.createdAt='2026-01-01T00:00:00.000Z'
 project.updatedAt='2026-01-01T00:00:00.000Z'
 for(const def of catalog.nodes){
  const status=overrides[def.id]??'NOT_STARTED'
  project.nodes[def.id]={
   status,
   draft:status==='NOT_STARTED'||status==='SKIPPED'?'':`${def.id} 测试正文`,
   output:status==='COMPLETED'?`${def.id} 测试正文`:'',
   revision:status==='NOT_STARTED'?0:1,
   dependencies:Object.fromEntries(def.dependsOn.map(dep=>[dep,overrides[dep]&&overrides[dep]!=='NOT_STARTED'?1:0])),
   updatedAt:project.updatedAt,
   ...(status==='SKIPPED'?{skipReason:'验证场景标记跳过'}:{}),
  }
 }
 return project
}

function createMonitorWorkspace():WorkspaceState{
 const projectA=buildProject(PROJECT_A,TITLE_A,{N02:'DRAFT',N03:'SKIPPED',N08:'COMPLETED',N20:'COMPLETED',N21:'COMPLETED',N22:'NEEDS_REVALIDATION'})
 const projectB=buildProject(PROJECT_B,TITLE_B,{N02:'COMPLETED',N03:'NEEDS_REVALIDATION',N08:'SKIPPED',N19:'DRAFT',N20:'COMPLETED',N21:'NOT_STARTED',N22:'COMPLETED'})
 const base=initialState(catalog)
 return {...base,version:7,projects:[projectA,projectB,...base.projects]}
}

async function installMonitorRoutes(page:Page,baseURL:string|undefined):Promise<MonitorServer>{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const server:MonitorServer={state:createMonitorWorkspace(),workspaceGets:0,workspaceFails:0,failWorkspace:false,writes:[],mutations:[],unexpected:[],external:[]}
 page.on('request',request=>{
  const method=request.method().toUpperCase()
  if(!['GET','HEAD','OPTIONS'].includes(method))server.mutations.push(`${method} ${request.url()}`)
 })
 await page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  server.external.push(`${route.request().method()} ${route.request().url()}`)
  await route.abort('blockedbyclient')
 })
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method().toUpperCase()
  if(url.origin!==origin){
   server.external.push(`${method} ${request.url()}`)
   await route.abort('blockedbyclient')
   return
  }
  if(method==='GET'&&url.pathname==='/api/v1/workspace'){
   if(server.failWorkspace){
    server.workspaceFails+=1
    await route.fulfill({status:503,json:{code:503,message:'模拟工作区读取失败'}})
    return
   }
   server.workspaceGets+=1
   await route.fulfill({json:{code:0,message:'成功',data:server.state}})
   return
  }
  if(!['GET','HEAD','OPTIONS'].includes(method))server.writes.push(`${method} ${url.pathname}`)
  server.unexpected.push(`${method} ${url.pathname}`)
  await route.fulfill({status:403,json:{code:403,message:'流程观察只读用例已阻止该请求'}})
 })
 return server
}

function expectNoSideEffects(server:MonitorServer){
 expect(server.writes,'流程观察面板不应发出接口写请求').toEqual([])
 expect(server.mutations,'流程观察面板不应发出任何非只读请求').toEqual([])
 expect(server.unexpected,'流程观察面板不应访问未登记的 API').toEqual([])
 expect(server.external,'流程观察面板不应访问外部服务').toEqual([])
}

const monitorOf=(page:Page)=>page.locator(MONITOR)
const inspectorOf=(page:Page)=>monitorOf(page).locator(INSPECTOR)
const nodeButton=(page:Page,id:string)=>monitorOf(page).locator(`button[data-flow-node="${id}"]`)

function currentUrl(page:Page){return new URL(page.url())}
function escapeRegExp(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}

async function openWorkflow(page:Page,baseURL:string|undefined){
 const server=await installMonitorRoutes(page,baseURL)
 await page.goto('/workflow')
 const monitor=monitorOf(page)
 await expect(monitor).toBeVisible()
 await expect(monitor.locator('button[data-flow-node]')).toHaveCount(NODE_COUNT)
 return {server,monitor}
}

const CLOCK_START=new Date('2026-01-01T08:00:00.000Z')
const CLOCK_PAUSE=new Date('2026-01-01T08:06:00.000Z')

async function openWorkflowWithPausedClock(page:Page,baseURL:string|undefined){
 const server=await installMonitorRoutes(page,baseURL)
 await page.clock.install({time:CLOCK_START})
 await page.goto('/workflow')
 const monitor=monitorOf(page)
 await expect(monitor).toBeVisible()
 await expect(monitor.locator('button[data-flow-node]')).toHaveCount(NODE_COUNT)
 // 页面加载完成后冻结时钟，由用例显式推进时间触发定时读取
 await page.clock.pauseAt(CLOCK_PAUSE)
 await page.waitForTimeout(150)
 return {server,monitor}
}

async function readGraphSnapshot(page:Page):Promise<GraphSnapshot>{
 return (await monitorOf(page).evaluate(root=>{
  const relationOf=(el:Element):'upstream'|'downstream'|'none'=>el.classList.contains('is-upstream')?'upstream':el.classList.contains('is-downstream')?'downstream':'none'
  const edges=Array.from(root.querySelectorAll('.graph-edges path[data-flow-edge]')).map(path=>({
   id:path.getAttribute('data-flow-edge')??'',
   from:path.getAttribute('data-from')??'',
   to:path.getAttribute('data-to')??'',
   d:path.getAttribute('d')??'',
   highlight:relationOf(path),
  }))
  const flows=Array.from(root.querySelectorAll('.graph-flow path.flow-edge-flow')).map(path=>({
   d:path.getAttribute('d')??'',
   relation:relationOf(path),
   strokeDashoffset:getComputedStyle(path).strokeDashoffset,
  }))
  return {edges,flows}
 })) as GraphSnapshot
}

async function sampleFlowPaths(page:Page):Promise<GraphFlowView[]>{
 return (await monitorOf(page).locator('.graph-flow path.flow-edge-flow').evaluateAll(paths=>paths.map(path=>({
  d:path.getAttribute('d')??'',
  relation:path.classList.contains('is-upstream')?'upstream':path.classList.contains('is-downstream')?'downstream':'none',
  strokeDashoffset:getComputedStyle(path).strokeDashoffset,
 })))) as GraphFlowView[]
}

function expectedRelatedEdges(nodeId:string){
 const expected=new Map<string,EdgeRelation>()
 for(const dep of nodesById.get(nodeId)?.dependsOn??[])expected.set(`${dep}->${nodeId}`,'upstream')
 for(const node of catalog.nodes)if(node.dependsOn.includes(nodeId))expected.set(`${nodeId}->${node.id}`,'downstream')
 return expected
}

async function expectRelatedFlowGraph(page:Page,nodeId:string){
 const snapshot=await readGraphSnapshot(page)
 const expected=expectedRelatedEdges(nodeId)
 const highlighted=snapshot.edges.filter(edge=>edge.highlight!=='none')
 expect(highlighted.map(edge=>`${edge.from}->${edge.to}`).sort(),`节点 ${nodeId} 的相关高亮路径集合应与目录依赖一致`).toEqual([...expected.keys()].sort())
 for(const edge of highlighted){
  const key=`${edge.from}->${edge.to}`
  expect(edge.highlight,`节点 ${nodeId} 的高亮路径 ${key} 方向应与目录依赖一致`).toBe(expected.get(key))
 }
 const relatedPairs=highlighted.map(edge=>`${edge.highlight}|${edge.d}`).sort()
 const flowPairs=snapshot.flows.map(flow=>`${flow.relation}|${flow.d}`).sort()
 expect(snapshot.flows.length,`节点 ${nodeId} 的流动路径数量应等于相关高亮路径数量`).toBe(highlighted.length)
 expect(flowPairs,`节点 ${nodeId} 的 .graph-flow 流动路径 d 与关系应与 .graph-edges 高亮路径一一对应`).toEqual(relatedPairs)
 return {snapshot,relatedPairs}
}

async function expectFlowPathsAnimate(page:Page,label:string){
 const baseline=await sampleFlowPaths(page)
 expect(baseline.length,`${label} 应存在 .graph-flow path.flow-edge-flow 流动路径`).toBeGreaterThan(0)
 await expect.poll(async()=>{
  const current=await sampleFlowPaths(page)
  if(current.length!==baseline.length)return false
  return current.some((item,index)=>item.d===baseline[index].d&&item.relation===baseline[index].relation&&item.strokeDashoffset!==baseline[index].strokeDashoffset)
 },{message:`${label} 的 .graph-flow path.flow-edge-flow strokeDashoffset 应随时间变化`}).toBe(true)
}

async function expectSelectedNode(page:Page,id:string){
 const pressed=monitorOf(page).locator('button[data-flow-node][aria-pressed="true"]')
 await expect(pressed).toHaveCount(1)
 await expect(pressed).toHaveAttribute('data-flow-node',id)
 await expect(nodeButton(page,id)).toHaveAttribute('aria-pressed','true')
}

async function expectDependencies(page:Page,nodeId:string){
 const def=nodesById.get(nodeId)
 expect(def,`目录应包含节点 ${nodeId}`).toBeTruthy()
 expect(def!.dependsOn.length,`验证节点 ${nodeId} 应存在依赖`).toBeGreaterThan(0)
 const inspector=inspectorOf(page)
 await expect(inspector).toContainText(def!.name)
 const text=(await inspector.innerText()).replace(/\s+/g,' ')
 for(const dep of def!.dependsOn){
  const depName=nodesById.get(dep)?.name??''
  expect(text.includes(dep)||(!!depName&&text.includes(depName)),`节点 ${nodeId} 详情应显示依赖 ${dep}（${depName}）`).toBe(true)
 }
}

async function expectNoPageOverflow(page:Page,label:string){
 const report=await page.evaluate(()=>{
  const doc=document.documentElement,body=document.body,viewport=window.innerWidth
  const monitor=document.querySelector('.production-monitor') as HTMLElement|null
  const rect=monitor?.getBoundingClientRect()
  return {
   viewport,
   documentScrollWidth:doc.scrollWidth,
   bodyScrollWidth:body.scrollWidth,
   monitorLeft:rect?Math.round(rect.left*10)/10:null,
   monitorRight:rect?Math.round(rect.right*10)/10:null,
  }
 })
 expect(report.documentScrollWidth,`${label} 页面横向溢出：scrollWidth=${report.documentScrollWidth}, viewport=${report.viewport}`).toBeLessThanOrEqual(report.viewport+1)
 expect(report.bodyScrollWidth,`${label} body 横向溢出：scrollWidth=${report.bodyScrollWidth}, viewport=${report.viewport}`).toBeLessThanOrEqual(report.viewport+1)
 expect(report.monitorLeft,`${label} 动态面板应存在左边界`).not.toBeNull()
 expect(report.monitorRight,`${label} 动态面板应存在右边界`).not.toBeNull()
 expect(report.monitorLeft!,'动态面板左边界不应超出视口').toBeGreaterThanOrEqual(-1)
 expect(report.monitorRight!,'动态面板右边界不应超出视口').toBeLessThanOrEqual(report.viewport+1)
}

async function settleForShot(page:Page){
 await page.evaluate(async()=>{
  await document.fonts?.ready
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
 })
}

async function clearGraphHoverAndFocus(page:Page){
 // 失焦并把鼠标移到固定顶栏的空白处，避免节点悬浮提示遮挡截图
 await page.evaluate(()=>{
  const active=document.activeElement as HTMLElement|null
  if(active&&typeof active.blur==='function')active.blur()
 })
 const topbar=page.locator('.topbar')
 const box=await topbar.boundingBox()
 if(box)await page.mouse.move(box.x+box.width*0.5,box.y+box.height*0.5)
 await page.waitForTimeout(40)
}

async function maybeScreenshot(page:Page,monitor:Locator,nameBase:string){
 if(!SHOT_ROOT)return
 fs.mkdirSync(SHOT_ROOT,{recursive:true})
 // 仅截首屏视口与面板本身，避免整页 49 行列表过长；手机首屏从页面顶部起截
 await page.evaluate(()=>{
  window.scrollTo(0,0)
  document.documentElement.scrollTop=0
  document.body.scrollTop=0
 })
 await clearGraphHoverAndFocus(page)
 await settleForShot(page)
 await page.screenshot({path:path.join(SHOT_ROOT,`${nameBase}-viewport.png`),fullPage:false,animations:'disabled'})
 await monitor.scrollIntoViewIfNeeded()
 await clearGraphHoverAndFocus(page)
 await settleForShot(page)
 await monitor.screenshot({path:path.join(SHOT_ROOT,`${nameBase}-panel.png`),animations:'disabled'})
}

test.beforeEach(async({page})=>{
 // 减少动效偏好：稳定布局与截图，避免依赖入场动画。
 await page.emulateMedia({reducedMotion:'reduce'})
})

test('通用态：默认可见只读动态面板，49 个节点无 N01，点图只更新节点查询与详情',async({page,baseURL})=>{
 expect(catalog.nodes,'现有目录应保持 49 个活动节点').toHaveLength(NODE_COUNT)
 expect(catalog.nodes.map(node=>node.id)).not.toContain('N01')
 const {server,monitor}=await openWorkflow(page,baseURL)

 // 面板位于流程列表上方
 const placement=await page.evaluate(()=>{
  const panel=document.querySelector('.production-monitor')
  const list=document.querySelector('.workflow-filter-bar')??document.querySelector('.workflow-row')
  if(!panel||!list)return {exists:false,docBefore:false,above:false}
  const panelRect=panel.getBoundingClientRect(),listRect=list.getBoundingClientRect()
  return {
   exists:true,
   docBefore:!!(panel.compareDocumentPosition(list)&Node.DOCUMENT_POSITION_FOLLOWING),
   above:panelRect.bottom<=listRect.top+1,
  }
 })
 expect(placement.exists,'应同时存在动态面板与流程列表').toBe(true)
 expect(placement.docBefore,'动态面板应位于流程列表之前').toBe(true)
 expect(placement.above,'动态面板应在流程列表上方可见').toBe(true)
 await expect(page.getByLabel('流程所属作品')).toHaveValue('')

 // 节点集合来自现有目录：恰好 49 个、无 N01、原生按钮、可访问名称含节点名
 const buttons=monitor.locator('button[data-flow-node]')
 await expect(buttons).toHaveCount(NODE_COUNT)
 const snapshot=await buttons.evaluateAll(items=>items.map(item=>({
  id:item.getAttribute('data-flow-node')??'',
  text:(item.textContent??'').replace(/\s+/g,' ').trim(),
  label:(item.getAttribute('aria-label')??item.textContent??'').replace(/\s+/g,' ').trim(),
  pressed:item.getAttribute('aria-pressed'),
  tag:item.tagName,
 })))
 expect(snapshot.map(item=>item.id)).not.toContain('N01')
 expect(new Set(snapshot.map(item=>item.id)).size).toBe(NODE_COUNT)
 expect([...snapshot.map(item=>item.id)].sort()).toEqual([...catalog.nodes.map(node=>node.id)].sort())
 const byId=new Map(snapshot.map(item=>[item.id,item]))
 for(const def of catalog.nodes){
  const item=byId.get(def.id)!
  expect(item.tag,`节点 ${def.id} 应为原生 button`).toBe('BUTTON')
  expect(item.pressed,`节点 ${def.id} 应提供 aria-pressed`).toMatch(/^(true|false)$/)
  expect(item.text,`节点 ${def.id} 应显示编号`).toContain(def.id)
  expect(item.label,`节点 ${def.id} 的可访问名称应包含节点名`).toContain(def.name)
 }
 await expect(monitor.locator('[data-flow-node="N01"]')).toHaveCount(0)
 expect(await monitor.evaluate(el=>/\bN01\b/.test(el.textContent??'')),'动态面板不应出现已退役的 N01').toBe(false)
 const rowCodes=(await page.locator('.workflow-row code').allTextContents()).map(code=>code.trim())
 expect(rowCodes).toHaveLength(NODE_COUNT)
 expect(rowCodes).not.toContain('N01')
 await expect(nodeButton(page,'N22')).toHaveAccessibleName(new RegExp(escapeRegExp(nodesById.get('N22')!.name)))

 // 通用态点击节点：只改 node 查询与详情，不显示虚构状态，不进入作品
 await nodeButton(page,'N02').click()
 await expectSelectedNode(page,'N02')
 let url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('node')).toBe('N02')
 expect(url.searchParams.get('projectId')).toBeNull()
 const inspector=inspectorOf(page)
 await expect(inspector).toHaveCount(1)
 await expect(inspector).toBeVisible()
 await expect(inspector).toContainText('N02')
 await expect(inspector).toContainText(nodesById.get('N02')!.name)
 for(const word of STATUS_WORDS)await expect(inspector,`通用模式不应为节点显示虚构状态「${word}」`).not.toContainText(word)
 const refresh=monitor.getByRole('button',{name:'刷新状态',exact:true})
 await expect(refresh).toBeVisible()
 await expect(refresh).toBeDisabled()

 await nodeButton(page,'N22').click()
 await expectSelectedNode(page,'N22')
 url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('node')).toBe('N22')
 await expect(inspector).toContainText(nodesById.get('N22')!.name)
 await expectDependencies(page,'N22')
 await expect(page.locator('.workflow-node-preview')).toHaveCount(1)
 await expect(page.locator('.workflow-node-preview')).toContainText('N22')
 await expect(page.getByRole('button',{name:'先在上方选择作品',exact:true})).toHaveCount(1)
 await expect(page.getByRole('button',{name:'先在上方选择作品',exact:true})).toBeDisabled()

 // 原列表按钮在通用态仍只更新节点查询，并同步选中与详情
 const row=page.locator('.workflow-row').filter({has:page.locator('code',{hasText:/^N08$/})})
 await row.click()
 await expectSelectedNode(page,'N08')
 url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('node')).toBe('N08')
 await expect(inspector).toContainText('N08')
 await expect(inspector).toContainText(nodesById.get('N08')!.name)
 expectNoSideEffects(server)
})

test('选择与切换作品：详情显示中文状态与依赖，点图不进入作品，原预览与列表保持',async({page,baseURL})=>{
 const {server,monitor}=await openWorkflow(page,baseURL)
 const select=page.getByLabel('流程所属作品')
 const inspector=inspectorOf(page)
 const refresh=monitor.getByRole('button',{name:'刷新状态',exact:true})

 await select.selectOption(PROJECT_A)
 let url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_A)

 // 点图选中带依赖的节点：不直接进入作品页
 await nodeButton(page,'N22').click()
 await expectSelectedNode(page,'N22')
 url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_A)
 expect(url.searchParams.get('node')).toBe('N22')
 await expect(inspector).toContainText('N22')
 await expect(inspector).toContainText(nodesById.get('N22')!.name)
 await expect(inspector).toContainText(statusNames.NEEDS_REVALIDATION)
 await expectDependencies(page,'N22')
 await expect(refresh).toBeVisible()
 await expect(refresh).toBeEnabled()

 // 作品节点的五种中文状态均在详情中可读
 const statusCases:[string,NodeStatus][]=[['N02','DRAFT'],['N03','SKIPPED'],['N08','COMPLETED'],['N22','NEEDS_REVALIDATION'],['N19','NOT_STARTED']]
 for(const [id,status] of statusCases){
  await nodeButton(page,id).click()
  await expectSelectedNode(page,id)
  await expect(inspector).toContainText(id)
  await expect(inspector).toContainText(nodesById.get(id)!.name)
  await expect(inspector).toContainText(statusNames[status])
  url=currentUrl(page)
  expect(url.pathname,'点图不应离开流程页').toBe('/workflow')
  expect(url.searchParams.get('projectId')).toBe(PROJECT_A)
  expect(url.searchParams.get('node')).toBe(id)
 }

 // 另一个依赖组合：N24 依赖 N23 与 N19
 await nodeButton(page,'N24').click()
 await expectSelectedNode(page,'N24')
 await expect(inspector).toContainText(nodesById.get('N24')!.name)
 await expectDependencies(page,'N24')

 // 原节点说明与打开按钮保持原文且页面仅出现一次
 await expect(page.locator('.workflow-node-preview')).toHaveCount(1)
 const preview=page.locator('.workflow-node-preview')
 await expect(preview).toBeVisible()
 const openButton=page.getByRole('button',{name:'在所选作品中打开此节点',exact:true})
 await expect(openButton).toHaveCount(1)
 await expect(openButton).toBeEnabled()

 // 切换作品：同一选中节点显示新作品状态，编辑查询保持
 await nodeButton(page,'N22').click()
 await expectSelectedNode(page,'N22')
 await expect(inspector).toContainText(statusNames.NEEDS_REVALIDATION)
 await select.selectOption(PROJECT_B)
 url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_B)
 expect(url.searchParams.get('node')).toBe('N22')
 await expectSelectedNode(page,'N22')
 await expect(inspector).toContainText('N22')
 await expect(inspector).toContainText(nodesById.get('N22')!.name)
 await expect(inspector).toContainText(statusNames.COMPLETED)
 await expect(inspector).not.toContainText(statusNames.NEEDS_REVALIDATION)
 await expectDependencies(page,'N22')

 await select.selectOption(PROJECT_A)
 await expect(inspector).toContainText(statusNames.NEEDS_REVALIDATION)

 // 切回通用态：刷新禁用，详情不保留作品状态
 await select.selectOption('')
 url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBeNull()
 await expect(inspector).toContainText('N22')
 await expect(inspector).not.toContainText(statusNames.COMPLETED)
 await expect(inspector).not.toContainText(statusNames.NEEDS_REVALIDATION)
 await expect(refresh).toBeDisabled()
 expectNoSideEffects(server)
})

test('刷新状态：重新读取工作区，节点由草稿变为已完成且不产生写请求',async({page,baseURL})=>{
 const {server,monitor}=await openWorkflow(page,baseURL)
 await page.getByLabel('流程所属作品').selectOption(PROJECT_A)
 await nodeButton(page,'N02').click()
 await expectSelectedNode(page,'N02')
 const inspector=inspectorOf(page)
 await expect(inspector).toContainText('N02')
 await expect(inspector).toContainText(nodesById.get('N02')!.name)
 await expect(inspector).toContainText(statusNames.DRAFT)

 // 模拟远端工作区已在服务端更新，刷新后应读到新状态
 const project=server.state.projects.find(item=>item.id===PROJECT_A)!
 project.nodes.N02={...project.nodes.N02,status:'COMPLETED',draft:'N02 测试正文',output:'N02 测试正文',revision:2,updatedAt:'2026-01-02T00:00:00.000Z'}
 server.state.version+=1
 const getsBefore=server.workspaceGets
 const refresh=monitor.getByRole('button',{name:'刷新状态',exact:true})
 await expect(refresh).toBeEnabled()
 await refresh.click()
 await expect.poll(()=>server.workspaceGets,{message:'刷新状态应重新读取服务端工作区'}).toBeGreaterThan(getsBefore)
 await expect(inspector).toContainText(nodesById.get('N02')!.name)
 await expect(inspector).toContainText(statusNames.COMPLETED)
 await expect(inspector).not.toContainText(statusNames.DRAFT)
 const url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_A)
 expect(url.searchParams.get('node')).toBe('N02')
 await expectSelectedNode(page,'N02')
 expectNoSideEffects(server)
})

test('自动读取：选作品且面板可见时由定时器读取服务端更新（mock clock）',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openWorkflowWithPausedClock(page,baseURL)
 await page.getByLabel('流程所属作品').selectOption(PROJECT_A)
 await nodeButton(page,'N22').click()
 await expectSelectedNode(page,'N22')
 const inspector=inspectorOf(page)
 await expect(inspector).toContainText('N22')
 await expect(inspector).toContainText(nodesById.get('N22')!.name)
 await expect(inspector).toContainText(statusNames.NEEDS_REVALIDATION)
 // 等可能随选择立即触发的读取先结束，再在服务端把同一节点改为已完成
 await page.waitForTimeout(120)
 const project=server.state.projects.find(item=>item.id===PROJECT_A)!
 project.nodes.N22={...project.nodes.N22,status:'COMPLETED',revision:2,output:'N22 测试正文',updatedAt:'2026-01-02T00:00:00.000Z'}
 server.state.version+=1
 const before=server.workspaceGets+server.workspaceFails
 await page.clock.fastForward(10*60*1000)
 await expect.poll(()=>server.workspaceGets+server.workspaceFails,{message:'面板可见且已选作品时应自动读取工作区'}).toBeGreaterThan(before)
 await expect(inspector).toContainText(nodesById.get('N22')!.name)
 await expect(inspector).toContainText(statusNames.COMPLETED)
 await expect(inspector).not.toContainText(statusNames.NEEDS_REVALIDATION)
 await expectSelectedNode(page,'N22')
 const url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_A)
 expect(url.searchParams.get('node')).toBe('N22')
 expectNoSideEffects(server)
})

test('刷新失败保留旧值，恢复后读取新值（mock clock）',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server,monitor}=await openWorkflowWithPausedClock(page,baseURL)
 await page.getByLabel('流程所属作品').selectOption(PROJECT_A)
 await nodeButton(page,'N02').click()
 await expectSelectedNode(page,'N02')
 const inspector=inspectorOf(page)
 await expect(inspector).toContainText('N02')
 await expect(inspector).toContainText(nodesById.get('N02')!.name)
 await expect(inspector).toContainText(statusNames.DRAFT)
 await page.waitForTimeout(120)
 const project=server.state.projects.find(item=>item.id===PROJECT_A)!
 project.nodes.N02={...project.nodes.N02,status:'COMPLETED',draft:'N02 测试正文',output:'N02 测试正文',revision:2,updatedAt:'2026-01-02T00:00:00.000Z'}
 server.state.version+=1
 const refresh=monitor.getByRole('button',{name:'刷新状态',exact:true})
 await expect(refresh).toBeEnabled()

 // 模拟 GET 读取失败：刷新后仍保留旧状态与选中查询
 server.failWorkspace=true
 const failsBefore=server.workspaceFails
 await refresh.click()
 await expect.poll(()=>server.workspaceFails,{message:'刷新状态应请求工作区，并在模拟失败时收到错误响应'}).toBeGreaterThan(failsBefore)
 await expect(inspector).toContainText(nodesById.get('N02')!.name)
 await expect(inspector).toContainText(statusNames.DRAFT)
 await expect(inspector).not.toContainText(statusNames.COMPLETED)
 await expectSelectedNode(page,'N02')
 let url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_A)
 expect(url.searchParams.get('node')).toBe('N02')
 await page.waitForTimeout(120)

 // 恢复读取后再刷新，读到服务端新状态
 server.failWorkspace=false
 const getsBefore=server.workspaceGets
 await expect(refresh).toBeEnabled()
 await refresh.click()
 await expect.poll(()=>server.workspaceGets,{message:'恢复后刷新应成功读取工作区'}).toBeGreaterThan(getsBefore)
 await expect(inspector).toContainText(nodesById.get('N02')!.name)
 await expect(inspector).toContainText(statusNames.COMPLETED)
 await expect(inspector).not.toContainText(statusNames.DRAFT)
 await expectSelectedNode(page,'N02')
 url=currentUrl(page)
 expect(url.pathname).toBe('/workflow')
 expect(url.searchParams.get('projectId')).toBe(PROJECT_A)
 expect(url.searchParams.get('node')).toBe('N02')
 expectNoSideEffects(server)
})

test('正常动效：流动路径 strokeDashoffset 变化随选中切换，且与高亮路径 d 对应',async({page,baseURL})=>{
 test.setTimeout(60_000)
 await page.emulateMedia({reducedMotion:'no-preference'})
 const {server}=await openWorkflow(page,baseURL)
 expect(await page.evaluate(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches),'本用例应运行在正常动效偏好下').toBe(false)
 await page.getByLabel('流程所属作品').selectOption(PROJECT_A)
 const inspector=inspectorOf(page)

 // 全量依赖边：.graph-edges path[data-flow-edge] 的 data-from/data-to 与目录 dependsOn 一致
 const initial=await readGraphSnapshot(page)
 const actualEdges=initial.edges.map(edge=>`${edge.from}->${edge.to}`).sort()
 const expectedEdges=catalog.nodes.flatMap(node=>node.dependsOn.map(dep=>`${dep}->${node.id}`)).sort()
 expect(initial.edges.every(edge=>edge.from.length>0&&edge.to.length>0),'每条依赖路径都应提供 data-from 与 data-to').toBe(true)
 expect(actualEdges,'.graph-edges 的 data-from/data-to 全集合应与目录 dependsOn 完全一致').toEqual(expectedEdges)

 // 选中 N22：相关高亮路径与 .graph-flow 流动路径 d 对应，strokeDashoffset 随时间变化
 await nodeButton(page,'N22').click()
 await expectSelectedNode(page,'N22')
 await expect(inspector).toContainText('N22')
 const graph22=await expectRelatedFlowGraph(page,'N22')
 await expectFlowPathsAnimate(page,'N22')

 // 切换到 N24：相关高亮路径与流动路径同步更新并保持 d 对应
 await nodeButton(page,'N24').click()
 await expectSelectedNode(page,'N24')
 await expect(inspector).toContainText('N24')
 const graph24=await expectRelatedFlowGraph(page,'N24')
 expect(graph24.relatedPairs,'切换到 N24 后相关高亮路径与流动路径应随选中变化').not.toEqual(graph22.relatedPairs)
 await expectFlowPathsAnimate(page,'N24')

 // 切回 N22：高亮路径与流动路径恢复对应并继续流动
 await nodeButton(page,'N22').click()
 await expectSelectedNode(page,'N22')
 await expect(inspector).toContainText('N22')
 const graph22Again=await expectRelatedFlowGraph(page,'N22')
 expect(graph22Again.relatedPairs,'切回 N22 后高亮路径与流动路径应恢复对应').toEqual(graph22.relatedPairs)
 await expectFlowPathsAnimate(page,'N22 切回')
 expectNoSideEffects(server)
})

test('桌面与手机 320/390 无页面横向溢出，减少动效偏好下关闭非必要动效',async({page,baseURL})=>{
 test.setTimeout(90_000)
 if(SHOT_ROOT)console.log('流程观察面板截图临时目录：'+SHOT_ROOT)
 const server=await installMonitorRoutes(page,baseURL)
 const viewports=[
  {id:'desktop-1440',width:1440,height:1040},
  {id:'mobile-390',width:390,height:844},
  {id:'mobile-320',width:320,height:720},
 ]
 for(const viewport of viewports){
  await page.setViewportSize({width:viewport.width,height:viewport.height})
  await page.goto('/workflow')
  const monitor=monitorOf(page)
  await expect(monitor).toBeVisible()
  await expect(monitor.locator('button[data-flow-node]')).toHaveCount(NODE_COUNT)
  await expectNoPageOverflow(page,`${viewport.id} 通用态`)
  await maybeScreenshot(page,monitor,viewport.id==='desktop-1440'?'production-monitor-desktop-default':`production-monitor-${viewport.id}-default`)

  await page.getByLabel('流程所属作品').selectOption(PROJECT_A)
  await nodeButton(page,'N22').click()
  await expectSelectedNode(page,'N22')
  const inspector=inspectorOf(page)
  await expect(inspector).toBeVisible()
  await expect(inspector).toContainText('N22')
  await expect(inspector).toContainText(nodesById.get('N22')!.name)
  await expect(inspector).toContainText(statusNames.NEEDS_REVALIDATION)
  await expectNoPageOverflow(page,`${viewport.id} 选作品后`)

  // 减少动效：面板内过渡/动画时长被压缩为瞬时，且无运行中的 Web 动画
  const motion=await monitor.evaluate(root=>{
   const toSeconds=(value:string)=>{
    let max=0
    for(const part of value.split(',')){
     const text=part.trim()
     if(!text)continue
     const number=parseFloat(text)
     if(Number.isNaN(number))continue
     const seconds=text.endsWith('ms')?number/1000:text.endsWith('s')?number:0
     if(seconds>max)max=seconds
    }
    return max
   }
   let maxDuration=0,worst=''
   const elements=[root,...Array.from(root.querySelectorAll('*'))]
   for(const el of elements){
    const style=getComputedStyle(el)
    for(const prop of ['animationDuration','transitionDuration'] as const){
     const duration=toSeconds(style[prop])
     if(duration>maxDuration){
      maxDuration=duration
      worst=`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className??'').replace(/\s+/g,' ').trim().slice(0,48)} ${prop}=${style[prop]}`
     }
    }
   }
   const running=document.getAnimations().filter(animation=>{
    if(animation.playState!=='running')return false
    const target=(animation.effect as KeyframeEffect|null)?.target
    return !!target&&root.contains(target)
   }).length
   return {reduced:window.matchMedia('(prefers-reduced-motion: reduce)').matches,maxDuration,worst,running}
  })
  expect(motion.reduced,'用例应处于减少动效偏好').toBe(true)
  expect(motion.maxDuration,`减少动效偏好下仍有非必要动画：${motion.worst}`).toBeLessThanOrEqual(0.01)
  expect(motion.running,'减少动效偏好下仍有运行中的 Web 动画').toBe(0)

  await maybeScreenshot(page,monitor,viewport.id==='desktop-1440'?'production-monitor-desktop-project':`production-monitor-${viewport.id}`)
 }
 expectNoSideEffects(server)
})
