import {test,expect,type APIRequestContext,type Page,type Request,type Route} from '@playwright/test'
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
function homePrimary(page:Page,name:'新建作品'|'保存灵感'){
 return page.getByRole('button',{name,exact:true}).and(page.locator('.dashboard .btn.primary'))
}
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
 const brief='检查 49 节点与持久化'
 await openConnected(page)
 await expect(page.locator('.app-shell')).toHaveClass(/\bis-home\b/)
 await expect(page.locator('.dashboard.page-content')).toBeVisible()
 await expect(page.getByRole('heading',{name:'今天想创作什么？',exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'创作',exact:true})).toHaveAttribute('aria-pressed','true')
 await expect(page.getByRole('button',{name:'灵感',exact:true})).toHaveAttribute('aria-pressed','false')
 ensureArtifacts();await page.screenshot({path:'ui-artifacts/dashboard-desktop.png',fullPage:true,animations:'disabled'})
 const ideaInput=page.getByRole('textbox',{name:'记录灵感',exact:true})
 await ideaInput.fill(brief)
 const createButton=homePrimary(page,'新建作品')
 await expect(createButton).toBeVisible()
 await createButton.click()
 const dialog=page.locator('dialog[open]')
 await expect(dialog).toBeVisible()
 await expect(dialog.getByLabel('最初的想法')).toHaveValue(brief)
 await dialog.getByRole('button',{name:'关闭',exact:true}).click()
 await expect(page.locator('dialog[open]')).toHaveCount(0)
 // 创作允许空白；再次打开时按当前输入重新预填，不残留上次内容。
 await ideaInput.fill('')
 await createButton.click()
 await expect(dialog).toBeVisible()
 await expect(dialog.getByLabel('最初的想法')).toHaveValue('')
 await dialog.getByLabel('作品名称').fill(title)
 await dialog.getByLabel('最初的想法').fill(brief)
 await submitAndWaitCommand(page,()=>dialog.getByRole('button',{name:'创建作品',exact:true}).click())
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
 const modeCreate=page.getByRole('button',{name:'创作',exact:true})
 const modeIdea=page.getByRole('button',{name:'灵感',exact:true})
 const ideaInput=page.getByRole('textbox',{name:'记录灵感',exact:true})
 await openConnected(page)
 await expect(modeCreate).toHaveAttribute('aria-pressed','true')
 await expect(modeIdea).toHaveAttribute('aria-pressed','false')
 await expect(homePrimary(page,'新建作品')).toBeVisible()
 // 共用输入框：切换模式时保留已输入的想法。
 await ideaInput.fill('切换模式时保留的想法')
 await modeIdea.click()
 await expect(modeIdea).toHaveAttribute('aria-pressed','true')
 await expect(modeCreate).toHaveAttribute('aria-pressed','false')
 await expect(ideaInput).toHaveValue('切换模式时保留的想法')
 await expect(homePrimary(page,'保存灵感')).toBeVisible()
 await modeCreate.click()
 await expect(modeCreate).toHaveAttribute('aria-pressed','true')
 await expect(ideaInput).toHaveValue('切换模式时保留的想法')
 await expect(homePrimary(page,'新建作品')).toBeVisible()
 // 空白灵感（含仅空白字符）禁止提交，不得触发写入命令。
 await modeIdea.click()
 let commandRequests=0
 const countCommand=(request:Request)=>{if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/v1/commands')commandRequests++}
 page.on('request',countCommand)
 const saveIdea=homePrimary(page,'保存灵感')
 await ideaInput.fill('')
 await expect(saveIdea).toBeDisabled()
 await ideaInput.fill('   \n\t  ')
 await expect(saveIdea).toBeDisabled()
 expect(commandRequests,'空白灵感不应触发写入命令').toBe(0)
 page.off('request',countCommand)
 await ideaInput.fill(idea)
 await expect(saveIdea).toBeEnabled()
 await submitAndWaitCommand(page,()=>saveIdea.click())
 let state=await workspace(request)
 expect(state.ideas.some((item:any)=>item.text===idea),'灵感应写入远端工作区').toBe(true)
 await page.getByRole('link',{name:'灵感收件箱',exact:true}).click()
 await expect(page.locator('.idea-list')).toContainText(idea)
 // 工具页状态用独立模拟的就绪响应固定下来，不依赖测试机是否碰巧启动 ComfyUI 或安装 FFmpeg。
 let comfyProbes=0
 await page.route('**/api/v1/comfy-runs/readiness',route=>{comfyProbes++;return route.fulfill({json:{data:{enabled:true,online:false,onDemand:true,templates:[{id:'local-video',name:'本机视频模板',ready:false,startable:true}],message:'本机 ComfyUI 将按需启动，任务处理完毕后自动退出。'}}})})
 await page.route('**/api/v1/video-post/readiness',route=>route.fulfill({json:{data:{ffmpeg:{name:'FFmpeg',enabled:true,available:true,message:'FFmpeg 可用',version:'8.1.1'},ffprobe:{name:'FFprobe',enabled:true,available:true,message:'FFprobe 可用',version:'8.1.1'}}}}))
 await page.route('**/api/v1/remotion/readiness',route=>route.fulfill({json:{data:{enabled:true,available:true,message:'Remotion 已就绪，可渲染 3 个模板',remotionVersion:'4.0.550',nodeVersion:'v22.14.0',templates:[{id:'data-card',name:'数据卡片',description:'数字动画',revision:'1.0.0',compositionId:'DataCard',width:1080,height:1920,fps:30,durationInFrames:120,params:[]}],missing:[]}}}))
 await page.getByRole('link',{name:'工具与环境',exact:true}).click()
 await expect(page.locator('.tool-card')).toHaveCount(6)
 await expect(page.locator('.tool-card').nth(0)).toContainText('未连接 · 可按需启动')
 await expect(page.locator('.tool-card').nth(1)).toContainText('本机可用')
 await expect(page.locator('.tool-card').nth(2)).toContainText('本机可用')
 await expect(page.locator('.tool-card').nth(2)).toContainText('模板 1 个')
 await expect(page.locator('.tool-card').nth(3)).toContainText('人工流程')
 await expect(page.locator('.tool-card').nth(4)).toContainText('人工流程')
 await expect(page.locator('.tool-card').nth(5)).toContainText('未接入')
 const probesBeforeRefresh=comfyProbes
 await page.getByRole('button',{name:'重新检测',exact:true}).click()
 await expect.poll(()=>comfyProbes).toBeGreaterThan(probesBeforeRefresh)
 await page.setViewportSize({width:390,height:844})
 await page.goto('/')
 await expect(page.locator('.app-shell.is-home')).toBeVisible()
 await expect(page.getByRole('heading',{name:'今天想创作什么？',exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'打开菜单'})).toBeVisible()
 await expect(modeCreate).toBeVisible()
 await expect(modeIdea).toBeVisible()
 await expect(ideaInput).toBeVisible()
 await expect(homePrimary(page,'新建作品')).toBeVisible()
 await expectNoPageOverflow(page,'首页 390px')
 ensureArtifacts();await page.screenshot({path:'ui-artifacts/dashboard-mobile.png',fullPage:true,animations:'disabled'})
 // 移动端入口可用：切换模式后主提交随之切换，并可打开创作弹窗。
 await modeIdea.click()
 await expect(ideaInput).toBeVisible()
 await expect(homePrimary(page,'保存灵感')).toBeVisible()
 await modeCreate.click()
 await homePrimary(page,'新建作品').click()
 const mobileDialog=page.locator('dialog[open]')
 await expect(mobileDialog).toBeVisible()
 await mobileDialog.getByRole('button',{name:'关闭',exact:true}).click()
 await expect(page.locator('dialog[open]')).toHaveCount(0)
 await page.setViewportSize({width:320,height:720})
 await expect(page.getByRole('heading',{name:'今天想创作什么？',exact:true})).toBeVisible()
 await expect(modeCreate).toBeVisible()
 await expect(modeIdea).toBeVisible()
 await expect(ideaInput).toBeVisible()
 await expect(homePrimary(page,'新建作品')).toBeVisible()
 await expectNoPageOverflow(page,'首页 320px')
})

test('首页快捷工具、Ctrl+K 搜索与灵感保存失败重试',async({page,request,baseURL})=>{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const externalRequests:string[]=[]
 await page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  externalRequests.push(route.request().url())
  await route.abort('blockedbyclient')
 })
 await openConnected(page)
 // 快捷工具：四个入口地址固定（不约束顺序），四张配图全部加载成功。
 const toolLinks=page.locator('.studio-tools a')
 await expect(toolLinks).toHaveCount(4)
 const toolHrefs=await toolLinks.evaluateAll(links=>links.map(link=>link.getAttribute('href')))
 expect(toolHrefs.slice().sort(),'首页快捷工具应指向四个指定入口').toEqual(['/candidates','/flows','/library','/voice'])
 const toolImages=page.locator('.studio-tools img')
 await expect(toolImages).toHaveCount(4)
 await expect.poll(async()=>toolImages.evaluateAll(images=>images.map(image=>{
  const img=image as HTMLImageElement
  return img.complete&&img.naturalWidth>0&&img.naturalHeight>0
 }))).toEqual([true,true,true,true])
 // Ctrl+K 打开搜索，搜索节点 N24 并关闭弹窗。
 await page.keyboard.press('Control+k')
 const searchDialog=page.locator('dialog[open]')
 await expect(searchDialog).toBeVisible()
 const searchInput=searchDialog.getByRole('textbox',{name:'搜索作品、节点',exact:true})
 await searchInput.fill('N24')
 await expect(searchInput).toHaveValue('N24')
 const n24Result=searchDialog.locator('.search-results button').filter({hasText:'N24'})
 await expect(n24Result.first()).toBeVisible()
 await expect(n24Result.first()).toContainText('制作节点')
 await expect(searchDialog.locator('.search-results')).not.toContainText('没有找到匹配内容')
 await searchDialog.getByRole('button',{name:'关闭',exact:true}).click()
 await expect(page.locator('dialog[open]')).toHaveCount(0)
 // 灵感提交：仅拦截这一次 ADD_IDEA 并模拟失败，不转发真实请求；输入保留后可重试。
 await page.getByRole('button',{name:'灵感',exact:true}).click()
 const ideaInput=page.getByRole('textbox',{name:'记录灵感',exact:true})
 const saveIdea=homePrimary(page,'保存灵感')
 const idea=`模拟失败后重试的灵感 ${marker()}`
 await ideaInput.fill(idea)
 await expect(saveIdea).toBeEnabled()
 let interceptedAddIdea=0
 const failFirstAddIdea=async(route:Route)=>{
  const request=route.request()
  if(request.method()!=='POST'||new URL(request.url()).pathname!=='/api/v1/commands'){await route.continue();return}
  let commandType=''
  try{commandType=String((request.postDataJSON() as {type?:unknown}|null)?.type??'')}catch{/* 非 JSON 请求按非 ADD_IDEA 处理 */}
  if(commandType==='ADD_IDEA'&&interceptedAddIdea===0){
   interceptedAddIdea++
   await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'隔离测试：模拟灵感保存失败'})})
   return
  }
  await route.continue()
 }
 await page.route('**/api/v1/commands',failFirstAddIdea)
 const failedResponsePromise=page.waitForResponse(response=>{
  const request=response.request()
  if(request.method()!=='POST'||new URL(response.url()).pathname!=='/api/v1/commands')return false
  try{return (request.postDataJSON() as {type?:unknown}|null)?.type==='ADD_IDEA'}catch{return false}
 })
 await saveIdea.click()
 const failedResponse=await failedResponsePromise
 expect(failedResponse.status()).toBe(503)
 expect(interceptedAddIdea,'用例应只拦截一次 ADD_IDEA').toBe(1)
 await page.unroute('**/api/v1/commands',failFirstAddIdea)
 await expect(ideaInput).toHaveValue(idea)
 await expect(saveIdea).toBeEnabled()
 await expect(page.locator('.toast.error')).toContainText('隔离测试：模拟灵感保存失败')
 let state=await workspace(request)
 expect(state.ideas.some((item:any)=>item.text===idea),'模拟失败的灵感不得真实写入远端工作区').toBe(false)
 // 真实重试写入隔离后端。
 await submitAndWaitCommand(page,()=>saveIdea.click())
 state=await workspace(request)
 expect(state.ideas.filter((item:any)=>item.text===idea),'重试后灵感应真实写入远端工作区且只保留一条').toHaveLength(1)
 expect(externalRequests,'用例不得发起外部网络请求').toEqual([])
})

test('Remotion 模板面板按 N33/N34 阶段渲染并提交参数',async({page})=>{
 const template={id:'data-card',name:'数据卡片',description:'竖屏数据卡片',revision:'1.0.0',compositionId:'DataCard',width:1080,height:1920,fps:30,durationInFrames:120,params:[
  {key:'eyebrow',label:'小标题',type:'text',required:false,default:'关键数据',maxLength:20},
  {key:'value',label:'数值',type:'text',required:true,default:'38',maxLength:12},
  {key:'title',label:'说明标题',type:'text',required:true,default:'完播率提升',maxLength:30},
  {key:'accent',label:'强调色',type:'enum',required:true,default:'indigo',options:['indigo','amber','emerald']},
 ]}
 await page.route('**/api/v1/remotion/readiness',route=>route.fulfill({json:{code:'OK',message:'成功',data:{enabled:true,available:true,message:'Remotion 已就绪，可渲染 1 个模板',remotionVersion:'4.0.550',nodeVersion:'v22.14.0',templates:[template],missing:[]}}}))
 let posted:any
 const job:any={id:'rem_00000000-0000-0000-0000-000000000000',projectId:'sample_ai',nodeId:'N34',state:'QUEUED',message:'已受理，等待 Remotion 渲染',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),template:{...template,params:undefined}}
 await page.route('**/api/v1/remotion/jobs**',route=>{
  const request=route.request()
  if(request.method()==='POST'){
   posted=request.postDataJSON()
   job.id=posted.id
   job.request={projectId:posted.projectId,nodeId:posted.nodeId,templateId:posted.templateId,templateRevision:posted.templateRevision,params:posted.params}
   return route.fulfill({json:{code:'OK',message:'成功',data:job}})
  }
  return route.fulfill({json:{code:'OK',message:'成功',data:[job]}})
 })
 await openConnected(page,'/projects/sample_ai?node=N34')
 const panel=page.locator('.remotion-panel')
 await expect(panel).toBeVisible()
 await expect(panel).toContainText('Remotion · 说明画面模板')
 await expect(panel).toContainText('本机可用')
 await panel.getByLabel('说明标题',{exact:true}).fill('新数据卡')
 await panel.getByLabel('数值',{exact:true}).fill('42')
 await panel.getByLabel('强调色',{exact:true}).selectOption('amber')
 await panel.getByRole('button',{name:'渲染模板',exact:true}).click()
 await expect.poll(()=>posted?.nodeId).toBe('N34')
 expect(posted.templateId).toBe('data-card')
 expect(posted.templateRevision).toBe('1.0.0')
 expect(posted.params).toMatchObject({title:'新数据卡',value:'42',accent:'amber',eyebrow:'关键数据'})
 await expect(panel.locator('.rm-job')).toContainText('排队中')
 await expect(panel.locator('.rm-job')).toContainText('N34 · 数据卡片 v1.0.0')
 await page.goto('/projects/sample_ai?node=N33')
 await expect(page.locator('.remotion-panel')).toContainText('Remotion · 字幕与文字动画模板')
})
