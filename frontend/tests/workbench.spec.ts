import {test,expect,type APIRequestContext,type Page,type Request} from '@playwright/test'
import fs from 'node:fs'
import {api,isolated,useIsolatedBackend} from './support/isolated-backend'

// 首页、作品、模型与灵感现在都读写远端工作区，用例只在隔离后端下运行。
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
function ensureArtifacts(){fs.mkdirSync('ui-artifacts',{recursive:true})}
async function expectNoPageOverflow(page:Page,label:string){
 const sizes=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,inner:window.innerWidth}))
 expect(sizes.scroll,`${label} 不应出现整页横向滚动`).toBeLessThanOrEqual(sizes.inner)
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

test('桌面首页、全节点与真实创建保存刷新',async({page,request})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 const title=`浏览器验收作品 ${marker()}`
 await openConnected(page)
 await expect(page.getByRole('heading',{name:'让好想法，成为下一条作品.'})).toBeVisible()
 ensureArtifacts();await page.screenshot({path:'ui-artifacts/dashboard-desktop.png',fullPage:true,animations:'disabled'})
 await page.getByRole('button',{name:'新建作品',exact:true}).click()
 await page.getByLabel('作品名称').fill(title)
 await page.getByLabel('最初的想法').fill('检查 49 节点与持久化')
 await submitAndWaitCommand(page,()=>page.getByRole('button',{name:'创建作品',exact:true}).click())
 await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible()
 await expect(page.locator('.node-item')).toHaveCount(49)
 await page.getByLabel('本节点产物').fill('资源：每周有三小时，有麦克风和录屏环境。')
 await submitAndWaitCommand(page,()=>page.getByRole('button',{name:'标记产物完成',exact:true}).click())
 await expect(page).toHaveURL(/node=N03/)
 await expect(page.locator('.editor-top .node-id')).toHaveText('N03')
 await page.locator('.node-item').filter({hasText:'N02'}).click()
 await expect(page.locator('.editor-top')).toContainText('已完成')
 await expect(page.getByLabel('本节点产物')).toHaveValue('资源：每周有三小时，有麦克风和录屏环境。')
 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByLabel('本节点产物')).toHaveValue('资源：每周有三小时，有麦克风和录屏环境。')
 await page.screenshot({path:'ui-artifacts/workspace-desktop.png',fullPage:true,animations:'disabled'})
 expect(errors).toEqual([])
 const state=await workspace(request)
 const project=state.projects.find((p:any)=>p.title===title)
 expect(project,'新建作品应真实写入远端工作区').toBeTruthy()
 expect(project.sample).toBe(false)
 expect(Object.keys(project.nodes)).toHaveLength(49)
 expect(project.nodes.N02).toMatchObject({status:'COMPLETED',output:'资源：每周有三小时，有麦克风和录屏环境。'})
})

test('模型配置、全局绑定与秘密引用校验',async({page,request})=>{
 const modelName=`验收写作模型 ${marker()}`
 await openConnected(page)
 await page.getByRole('link',{name:'模型中心',exact:true}).click()
 await page.getByRole('button',{name:'登记模型',exact:true}).click()
 const dialog=page.locator('dialog[open]')
 await expect(dialog).toBeVisible()
 await dialog.getByLabel('显示名称').fill(modelName)
 await dialog.getByLabel('服务商',{exact:true}).fill('本地验收服务')
 await dialog.getByLabel('真实模型 ID').fill('test-writer')
 await dialog.getByLabel('服务地址').fill('https://provider.example.invalid/v1')
 // 认证引用只接受环境变量名称，粘贴密钥时浏览器校验应阻止表单提交。
 const credential=dialog.getByLabel(/认证环境变量名称/)
 await credential.fill('sk-live-secret-value')
 let commandRequests=0
 const countCommand=(request:Request)=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/v1/commands')commandRequests++}
 page.on('request',countCommand)
 await dialog.getByRole('button',{name:'保存模型',exact:true}).click()
 await expect(dialog).toBeVisible()
 expect(await credential.evaluate((element:HTMLInputElement)=>element.validity.patternMismatch)).toBe(true)
 expect(commandRequests,'密钥字符串不得作为认证引用提交到服务端').toBe(0)
 page.off('request',countCommand)
 await credential.fill('CREATOR_MODEL_KEY')
 await submitAndWaitCommand(page,()=>dialog.getByRole('button',{name:'保存模型',exact:true}).click())
 await expect(page.locator('dialog[open]')).toHaveCount(0)
 await expect(page.locator('.model-table')).toContainText(modelName)
 await expect(page.locator('.model-table')).toContainText('待接入验证')
 let state=await workspace(request)
 const saved=state.models.find((m:any)=>m.name===modelName)
 expect(saved,'模型档案应保存到远端工作区').toBeTruthy()
 expect(saved).toMatchObject({provider:'本地验收服务',remoteModelId:'test-writer',credentialRef:'CREATOR_MODEL_KEY',verified:false})
 expect(saved.credentialRef).not.toContain('sk-live-secret-value')
 createdModelIds.push(saved.id)
 await submitAndWaitCommand(page,()=>page.locator('.binding-grid label').filter({hasText:'LLM 语言与推理'}).locator('select').selectOption({label:modelName}))
 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.locator('.binding-grid label').filter({hasText:'LLM 语言与推理'}).locator('select')).toHaveValue(new RegExp('^model_'))
 state=await workspace(request)
 expect(state.globalBindings.TEXT_REASONING).toBe(saved.id)
 ensureArtifacts();await page.screenshot({path:'ui-artifacts/models-desktop.png',fullPage:true,animations:'disabled'})
})

test('灵感、未接入工具说明与手机布局',async({page,request})=>{
 const idea=`一条真实保存的验收灵感 ${marker()}`
 await openConnected(page)
 await page.getByRole('textbox',{name:'记录灵感',exact:true}).fill(idea)
 await submitAndWaitCommand(page,()=>page.getByRole('button',{name:'保存灵感',exact:true}).click())
 let state=await workspace(request)
 expect(state.ideas.some((item:any)=>item.text===idea),'灵感应写入远端工作区').toBe(true)
 await page.getByRole('link',{name:'灵感收件箱',exact:true}).click()
 await expect(page.locator('.idea-list')).toContainText(idea)
 // 工具页的未接入状态用独立模拟的就绪响应固定下来，不依赖测试机是否碰巧启动 ComfyUI。
 await page.route('**/api/v1/comfy-runs/readiness',route=>route.fulfill({json:{data:{enabled:false,online:false,templates:[],message:'隔离测试：本机 ComfyUI 未连接'}}}))
 await page.getByRole('link',{name:'工具与环境',exact:true}).click()
 await expect(page.locator('.tool-card')).toHaveCount(6)
 await expect(page.locator('.tool-card').first()).toContainText('未接入')
 await page.setViewportSize({width:390,height:844})
 await page.goto('/')
 await expect(page.getByRole('heading',{name:'让好想法，成为下一条作品.'})).toBeVisible()
 await expect(page.getByRole('button',{name:'打开菜单'})).toBeVisible()
 await expectNoPageOverflow(page,'首页 390px')
 ensureArtifacts();await page.screenshot({path:'ui-artifacts/dashboard-mobile.png',fullPage:true,animations:'disabled'})
 await page.setViewportSize({width:320,height:720})
 await expect(page.getByRole('heading',{name:'让好想法，成为下一条作品.'})).toBeVisible()
 await expectNoPageOverflow(page,'首页 320px')
})
