import {test,expect,type APIRequestContext,type Locator,type Page,type Response} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'

// 真实界面到隔离后端的画布持久化验收，只在联合测试的隔离服务下运行。
useIsolatedBackend()
test.beforeEach(()=>test.setTimeout(120000))

const FIXED_CARD_IDS=['script','spoken','storyboard','cast','lottery'] as const
const marker=()=>`${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`

async function fetchWorkspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}

async function postCommand(request:APIRequestContext,type:string,payload:Record<string,unknown>,expectedVersion:number){
 const response=await request.post(api+'/api/v1/commands',{data:{type,payload,expectedVersion}})
 const text=await response.text()
 expect(response.ok(),`${type}: ${text}`).toBe(true)
 return JSON.parse(text).data
}

function projectOf(state:any,id:string){
 const project=state.projects.find((item:any)=>item.id===id)
 expect(project,`作品应存在：${id}`).toBeTruthy()
 return project
}

function isSaveCommandResponse(response:Response){
 if(response.request().method()!=='POST')return false
 if(new URL(response.url()).pathname!=='/api/v1/commands')return false
 try{return response.request().postDataJSON()?.type==='SAVE_CREATIVE_CANVAS'}catch{return false}
}

function canvasEntry(page:Page){
 return page.getByRole('link',{name:/创作画布/}).or(page.getByRole('button',{name:/创作画布/})).filter({visible:true}).first()
}

function layoutSaveButton(page:Page){
 return page.getByRole('button',{name:/保存/}).filter({visible:true}).filter({hasNotText:/草稿/}).first()
}

async function dragCard(page:Page,card:Locator,dx:number,dy:number){
 await card.scrollIntoViewIfNeeded()
 const before=await card.boundingBox()
 expect(before,'创作画布卡片应有可拖动区域').not.toBeNull()
 const startX=before!.x+before!.width/2
 const startY=before!.y+before!.height/2
 const viewport=page.viewportSize()
 const targetX=viewport?Math.min(Math.max(startX+dx,24),viewport.width-24):startX+dx
 const targetY=viewport?Math.min(Math.max(startY+dy,24),viewport.height-24):startY+dy
 await page.mouse.move(startX,startY)
 await page.mouse.down()
 await page.mouse.move(targetX,targetY,{steps:16})
 await page.mouse.up()
 await expect.poll(async()=>{
  const box=await card.boundingBox()
  if(!box)return 0
  return Math.abs(box.x-before!.x)+Math.abs(box.y-before!.y)
 },{timeout:5000}).toBeGreaterThan(20)
 const after=await card.boundingBox()
 expect(after,'拖动后卡片应保留新位置').not.toBeNull()
 expect(Math.abs(after!.x-before!.x)+Math.abs(after!.y-before!.y)).toBeGreaterThan(20)
 return after!
}

async function saveLayout(page:Page,projectId:string,expectedVersion:number){
 const button=layoutSaveButton(page)
 await expect(button).toBeVisible()
 await expect(button).toBeEnabled()
 const [response]=await Promise.all([
  page.waitForResponse(isSaveCommandResponse),
  button.click(),
 ])
 const requestBody=response.request().postDataJSON()
 expect(requestBody.type).toBe('SAVE_CREATIVE_CANVAS')
 expect(requestBody.expectedVersion).toBe(expectedVersion)
 expect(Object.keys(requestBody.payload??{}).sort()).toEqual(['layout','projectId'])
 expect(requestBody.payload.projectId).toBe(projectId)
 expect(requestBody.payload.layout).toBeTruthy()
 return {response,requestBody}
}

test('真实画布拖动保存往返隔离后端并在 CAS 冲突时保留本地未保存状态',async({page,request})=>{
 const suffix=marker()
 const projectId=`p_canvas_${suffix}`
 const title=`画布真实后端验收 ${suffix}`
 const draftText='画布保存不得改动的节点草稿：保留镜头与节点内容。'

 let state=await postCommand(request,'CREATE_PROJECT',{id:projectId,title},(await fetchWorkspace(request)).version)
 state=await postCommand(request,'SAVE_NODE',{projectId,nodeId:'N22',text:draftText,complete:false},state.version)

 const baseline=await fetchWorkspace(request)
 const beforeProject=projectOf(baseline,projectId)
 expect(beforeProject.creativeCanvas,'新作品初始不应有画布布局').toBeUndefined()
 expect(beforeProject.nodes.N22.draft).toBe(draftText)
 const baselineVersion=baseline.version

 // 从作品页真实点击进入作品专属画布。
 await page.goto(`/projects/${projectId}`)
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 const entry=canvasEntry(page)
 await expect(entry).toBeVisible()
 await entry.click()
 await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/canvas(?:$|[?#])`))

 const canvas=page.locator('.creative-canvas')
 await expect(canvas).toBeVisible()
 const scriptCard=canvas.locator('[data-canvas-id="script"]')
 await expect(scriptCard).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(canvas.locator(`[data-canvas-id="${id}"]`)).toHaveCount(1)

 // 拖动固定卡 script 并保存布局。
 await dragCard(page,scriptCard,140,70)
 const saved=await saveLayout(page,projectId,baselineVersion)
 expect(saved.response.status(),await saved.response.text()).toBe(200)
 expect(saved.requestBody.payload.layout.version).toBe(1)
 expect(saved.requestBody.payload.layout.positions.some((item:any)=>item.id==='script')).toBe(true)

 // 刷新页面确认画布与固定卡片可恢复，再 GET 验证只写入布局并推进版本。
 await page.reload()
 await expect(canvas).toBeVisible()
 await expect(scriptCard).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(canvas.locator(`[data-canvas-id="${id}"]`)).toHaveCount(1)

 const persisted=await fetchWorkspace(request)
 expect(persisted.version).toBe(baselineVersion+1)
 const savedProject=projectOf(persisted,projectId)
 const layout=savedProject.creativeCanvas
 expect(layout,'保存后作品应包含 creativeCanvas').toBeTruthy()
 expect(Object.keys(layout).sort()).toEqual(['groups','links','positions','version'])
 expect(layout.version).toBe(1)
 expect(Array.isArray(layout.positions)).toBe(true)
 expect(Array.isArray(layout.links)).toBe(true)
 expect(Array.isArray(layout.groups)).toBe(true)
 const ids=layout.positions.map((item:any)=>item.id)
 expect(new Set(ids).size).toBe(ids.length)
 for(const id of FIXED_CARD_IDS)expect(ids).toContain(id)
 for(const item of layout.positions){
  expect(Object.keys(item).sort()).toEqual(['id','x','y'])
  expect(typeof item.id).toBe('string')
  expect(Number.isFinite(item.x)).toBe(true)
  expect(Number.isFinite(item.y)).toBe(true)
  expect(Math.abs(item.x)).toBeLessThanOrEqual(100000)
  expect(Math.abs(item.y)).toBeLessThanOrEqual(100000)
 }
 const persistedScript=layout.positions.find((item:any)=>item.id==='script')
 expect(persistedScript).toBeTruthy()

 // 仅布局与版本变化：移除 creativeCanvas 后作品完全一致，节点、审批与其他作品均保留。
 const savedWithoutCanvas=JSON.parse(JSON.stringify(savedProject))
 delete savedWithoutCanvas.creativeCanvas
 expect(savedWithoutCanvas).toEqual(beforeProject)
 expect(savedProject.nodes).toEqual(beforeProject.nodes)
 expect(savedProject.nodes.N22.draft).toBe(draftText)
 expect(savedProject.approvals).toEqual(beforeProject.approvals)
 expect(persisted.projects.filter((item:any)=>item.id!==projectId)).toEqual(baseline.projects.filter((item:any)=>item.id!==projectId))
 for(const key of Object.keys(baseline)){
  if(key==='version'||key==='projects')continue
  expect(persisted[key],`顶层字段 ${key} 不应被画布保存改动`).toEqual(baseline[key])
 }

 // CAS 冲突：用隔离 API 推进工作区版本，再在页面拖动并保存，应返回 409 并保留本地未保存状态。
 const beforeConflict=await fetchWorkspace(request)
 const advanced=await postCommand(request,'ADD_IDEA',{text:`画布 CAS 冲突推进 ${suffix}`},beforeConflict.version)
 expect(advanced.version).toBe(beforeConflict.version+1)
 const serverLayoutBeforeConflict=JSON.parse(JSON.stringify(layout))

 const movedAgain=await dragCard(page,scriptCard,-100,60)
 const canvasBoxBeforeConflict=await canvas.boundingBox()
 expect(canvasBoxBeforeConflict).not.toBeNull()
 const relativeBefore={x:movedAgain.x-canvasBoxBeforeConflict!.x,y:movedAgain.y-canvasBoxBeforeConflict!.y}
 const conflictSave=await saveLayout(page,projectId,beforeConflict.version)
 expect(conflictSave.response.status()).toBe(409)
 expect(await conflictSave.response.text()).toContain('工作区')
 const attemptedScript=conflictSave.requestBody.payload.layout.positions.find((item:any)=>item.id==='script')
 expect(attemptedScript).toBeTruthy()
 expect(attemptedScript).not.toEqual(persistedScript)

 // 错误必须可见，卡片相对画布仍停留在拖动后的位置且保存可重试，服务器布局未被冲突保存改写。
 await expect(page.getByText(/工作区已在其他窗口更新|请刷新后重试|保存冲突|保存失败|冲突/).filter({visible:true}).first()).toBeVisible()
 const boxAfterConflict=await scriptCard.boundingBox()
 const canvasBoxAfterConflict=await canvas.boundingBox()
 expect(boxAfterConflict,'冲突失败后本地卡片不应被重置').not.toBeNull()
 expect(canvasBoxAfterConflict).not.toBeNull()
 expect(Math.abs((boxAfterConflict!.x-canvasBoxAfterConflict!.x)-relativeBefore.x)).toBeLessThan(2)
 expect(Math.abs((boxAfterConflict!.y-canvasBoxAfterConflict!.y)-relativeBefore.y)).toBeLessThan(2)
 await expect(layoutSaveButton(page)).toBeEnabled()

 const afterConflict=await fetchWorkspace(request)
 expect(afterConflict.version).toBe(advanced.version)
 const projectAfterConflict=projectOf(afterConflict,projectId)
 expect(projectAfterConflict.creativeCanvas).toEqual(serverLayoutBeforeConflict)
 expect(projectAfterConflict.nodes).toEqual(beforeProject.nodes)
})
