import {test,expect,type Locator,type Page} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {
 FIXED_CARD_IDS,FIXED_TIMESTAMP,PROJECT_RICH,STUDIO_IMAGES,canvasCardIds,canvasCatalog,
 createCanvasWorkspace,spokenText,storyboardDocument,validateCanvasLayout,
 type CanvasLayout,type ProjectWithCanvas,
} from './support/canvas-fixtures'
import {applyCommand,type WorkspaceState} from '../src/lib/domain'

/**
 * 创作画布「同步剧本角色」浏览器验收（内存拦截）。
 * 全部作品数据、文件字节与接口响应都由本文件通过 page.route 在内存构造并拦截：
 * 不连接真实后端、数据库、外部服务，也不向产品代码写入样本。
 * 可选截图：设置 CANVAS_SHOT_DIR 指向临时目录后输出空闲、失败、同步后、角色详情、选型需求与窄屏截图。
 */

const SHOT_ROOT=(process.env.CANVAS_SHOT_DIR??'').trim()
const SYNC='SYNC_SCRIPT_CHARACTERS'
const SYNC_BUTTON='同步剧本角色'
const VIEW_NEED='查看选型需求'
const PENDING='待选型'
const NEW_ROLE='阿青'
const NEW_CHARACTER_ID='char_sync_3'
const NEW_NEED_ID='need_char_sync_3'
const NEW_CHARACTER_CARD=`character:${NEW_CHARACTER_ID}`
const NEW_NEED_CARD=`need:${NEW_NEED_ID}`
const NEW_NEED_TITLE=`人物选型 · ${NEW_ROLE}`
const MANUAL_CHARACTER_ID='char_manual'
const CANVAS='.creative-canvas'
const INSPECTOR='.canvas-inspector'
const FIT='适应画布'
const CLOSE_DETAILS='关闭详情'

interface CommandLog{type:string;payload:Record<string,any>;expectedVersion:number|undefined;stateVersionBefore:number;ok:boolean;status:number;message:string}

interface ScriptCharacterServer{
 state:WorkspaceState
 commands:CommandLog[]
 unexpected:string[]
 external:string[]
 mutations:string[]
 workspaceGets:number
 failSync:boolean
 failureMessage:string
}

type LooseRecord=Record<string,any>
type LooseProject=ProjectWithCanvas&{nodes:Record<string,LooseRecord>;visualWorkbench?:LooseRecord}

const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value))
const canvasOf=(page:Page)=>page.locator(CANVAS)
const inspectorOf=(page:Page)=>page.locator(INSPECTOR)
const cardOf=(page:Page,id:string)=>canvasOf(page).locator(`[data-canvas-id="${id}"]`)
const buttonOf=(scope:Page|Locator,name:string)=>scope.getByRole('button',{name,exact:true})

/* ---------- 内存工作区：保留既有角色、需求与手工资料，并追加无台词表演角色 ---------- */

function scriptCharacterWorkspace():WorkspaceState{
 const state=createCanvasWorkspace()
 const project=state.projects.find(item=>item.id===PROJECT_RICH) as unknown as LooseProject|undefined
 if(!project)throw new Error('模拟工作区缺少作品')
 const wb=project.visualWorkbench as {characters:LooseRecord[];needs:LooseRecord[]}
 wb.characters.push({
  id:MANUAL_CHARACTER_ID,name:'手工配角',description:'手工建档资料应保留，不参与剧本自动匹配',
  views:{front:'cand_sage'},revision:3,updatedAt:FIXED_TIMESTAMP,
 })
 const n23=project.nodes.N23
 project.nodes.N23={...n23,draft:`${spokenText()}\n${NEW_ROLE}：船来了，灯别灭。`,status:'DRAFT',revision:1,updatedAt:FIXED_TIMESTAMP}
 const storyboard=storyboardDocument() as unknown as {shots:LooseRecord[]}
 storyboard.shots.push({
  id:'S04',action:'阿青抬头望向海面，远处雾笛响起',framing:'中景',durationMs:3000,source:'AI生成',transition:'硬切',
  prompt:'灯塔下，阿青抬头望向海面',dialogue:[],
  performance:[{actor:NEW_ROLE,cue:'雾笛响起',action:'抬头望向海面'}],productionSpec:{keyShot:false},
 })
 project.nodes.N24={...project.nodes.N24,draft:JSON.stringify(storyboard,null,2),status:'DRAFT',revision:1,updatedAt:FIXED_TIMESTAMP}
 return state
}

/* ---------- 模拟服务端的 SYNC_SCRIPT_CHARACTERS：只读已保存草稿，补齐角色与选型需求 ---------- */

interface RoleInfo{name:string;shotIds:string[];lineCount:number}

const NOISE_SPEAKER=/^(?:旁白|画外音|解说|narrator|voiceover|vo)(?:$|[\s（(·:：-])/i
const EPISODE_HEADING=/^第\s*[0-9一二三四五六七八九十百零]+\s*集(?:\s*[：:、.\-].*)?$/
const isNarrationNoise=(name:string)=>NOISE_SPEAKER.test(name.trim())

function scriptText(project:LooseProject,nodeId:string){
 const node=project.nodes?.[nodeId]
 const draft=typeof node?.draft==='string'?node.draft.trim():''
 if(draft)return draft
 return typeof node?.output==='string'?node.output.trim():''
}

function spokenLines(text:string){
 if(!text)return [] as Array<{speaker:string;text:string}>
 let source=text
 try{
  const parsed=JSON.parse(text)
  if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&typeof parsed.spokenScript==='string')source=parsed.spokenScript
 }catch{}
 const rows:Array<{speaker:string;text:string}>=[]
 for(const raw of source.split(/\r?\n/)){
  const line=raw.trim()
  if(!line||EPISODE_HEADING.test(line))continue
  const match=/^([^：:]{1,100})[：:]\s*(.+)$/.exec(line)
  if(!match)continue
  rows.push({speaker:match[1].trim(),text:match[2].trim()})
 }
 return rows
}

function scriptSpeakers(text:string){
 if(!text)return [] as string[]
 try{
  const parsed=JSON.parse(text)
  const segments=Array.isArray(parsed?.segments)?parsed.segments:[]
  const names:string[]=[]
  for(const segment of segments){
   if(!segment||typeof segment!=='object')continue
   const dialogue=Array.isArray((segment as LooseRecord).dialogue)?(segment as LooseRecord).dialogue:[]
   for(const row of dialogue){
    if(row&&typeof row==='object'&&typeof (row as LooseRecord).speaker==='string')names.push(((row as LooseRecord).speaker as string).trim())
   }
  }
  return names
 }catch{return []}
}

function storyboardShots(text:string){
 if(!text)return [] as Array<{id:string;speakers:string[]}>
 try{
  const parsed=JSON.parse(text)
  const shots=Array.isArray(parsed?.shots)?parsed.shots:[]
  const rows:Array<{id:string;speakers:string[]}>=[]
  for(const shot of shots){
   if(!shot||typeof shot!=='object')continue
   const record=shot as LooseRecord
   const id=typeof record.id==='string'?record.id.trim():''
   if(!id)continue
   const speakers:string[]=[]
   if(Array.isArray(record.dialogue))for(const line of record.dialogue)if(line&&typeof line.speaker==='string')speakers.push(String(line.speaker).trim())
   if(Array.isArray(record.performance))for(const entry of record.performance)if(entry&&typeof entry.actor==='string')speakers.push(String(entry.actor).trim())
   rows.push({id,speakers})
  }
  return rows
 }catch{return []}
}

function collectRoles(project:LooseProject):RoleInfo[]{
 const byName=new Map<string,RoleInfo>(),order:string[]=[]
 const ensure=(rawName:string)=>{
  const name=rawName.trim()
  if(!name||isNarrationNoise(name))return undefined
  let role=byName.get(name)
  if(!role){role={name,shotIds:[],lineCount:0};byName.set(name,role);order.push(name)}
  return role
 }
 for(const line of spokenLines(scriptText(project,'N23'))){
  const role=ensure(line.speaker)
  if(role)role.lineCount+=1
 }
 for(const shot of storyboardShots(scriptText(project,'N24'))){
  for(const speaker of shot.speakers){
   const role=ensure(speaker)
   if(role&&!role.shotIds.includes(shot.id))role.shotIds.push(shot.id)
  }
 }
 for(const name of scriptSpeakers(scriptText(project,'N22')))ensure(name)
 return order.map(name=>byName.get(name)!)
}

function applyMockSync(server:ScriptCharacterServer,projectId:string):{ok:boolean;status:number;message:string}{
 const project=server.state.projects.find(item=>item.id===projectId) as unknown as LooseProject|undefined
 if(!project)return {ok:false,status:404,message:'作品不存在'}
 if(!project.visualWorkbench){
  project.visualWorkbench={schemaVersion:3,revision:0,needs:[],batches:[],candidates:[],placements:[],uses:[],legacyAdoptions:[],characters:[]}
 }
 const wb=project.visualWorkbench
 if(!Array.isArray(wb.characters))wb.characters=[]
 if(!Array.isArray(wb.needs))wb.needs=[]
 wb.batches=Array.isArray(wb.batches)?wb.batches:[]
 wb.candidates=Array.isArray(wb.candidates)?wb.candidates:[]
 wb.placements=Array.isArray(wb.placements)?wb.placements:[]
 const roles=collectRoles(project)
 const now=new Date().toISOString()
 const characters=wb.characters as LooseRecord[]
 const needs=wb.needs as LooseRecord[]
 roles.forEach((role,index)=>{
  let character=characters.find(item=>item?.scriptRole&&typeof item.scriptRole==='object'&&item.scriptRole.name===role.name)
  if(!character)character=characters.find(item=>!item?.scriptRole&&typeof item?.name==='string'&&item.name.trim()===role.name)
  const isNew=!character
  if(!character){
   const ids=new Set(characters.map(item=>String(item.id)))
   let id=`char_sync_${index+1}`
   while(ids.has(id))id=`${id}_x`
   character={id,name:role.name,description:'',views:{},revision:0,updatedAt:now}
   characters.push(character)
  }
  const initialName=typeof character.scriptRole?.name==='string'&&character.scriptRole.name?character.scriptRole.name:role.name
  let needId=typeof character.scriptRole?.needId==='string'&&character.scriptRole.needId?character.scriptRole.needId:undefined
  if(isNew&&!needId){
   let candidate=`need_${character.id}`,suffix=1
   while(needs.some(item=>item.id===candidate)){suffix+=1;candidate=`need_${character.id}_${suffix}`}
   needs.push({
    id:candidate,title:`人物选型 · ${role.name}`,description:`由剧本同步建立的选型画面需求（待选型）`,
    productionNodeId:'N27',motionIntent:'STILL',revision:0,createdAt:now,
   })
   needId=candidate
  }
  character.scriptRole={name:initialName,shotIds:[...role.shotIds],lineCount:role.lineCount,...(needId?{needId}:{})}
 })
 wb.revision=(Number(wb.revision)||0)+1
 server.state.version=(Number(server.state.version)||0)+1
 return {ok:true,status:200,message:'成功'}
}

/* ---------- 路由拦截：只放行内存工作区、内存 PNG 与登记的写命令 ---------- */

async function installScriptCharacterRoutes(page:Page,baseURL?:string):Promise<ScriptCharacterServer>{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const server:ScriptCharacterServer={
  state:scriptCharacterWorkspace(),
  commands:[],unexpected:[],external:[],mutations:[],workspaceGets:0,
  failSync:false,failureMessage:'模拟角色同步失败：远端数据库暂不可用',
 }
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
  if(method==='GET'&&url.pathname.startsWith('/api/v1/files/')){
   const image=STUDIO_IMAGES.find(item=>item.fileRef===url.pathname)
   if(image){
    await route.fulfill({status:200,contentType:'image/png',body:image.bytes})
    return
   }
   await route.fulfill({status:404,json:{code:404,message:'模拟素材不存在'}})
   return
  }
  if(method==='GET'&&url.pathname==='/api/v1/workspace'){
   server.workspaceGets+=1
   await route.fulfill({json:{code:0,message:'成功',data:clone(server.state)}})
   return
  }
  if(method==='GET'&&url.pathname==='/api/v1/agent-runs'){
   await route.fulfill({json:{code:0,message:'成功',data:[]}})
   return
  }
  if(method==='POST'&&url.pathname==='/api/v1/commands'){
   const stateVersionBefore=server.state.version
   let body:LooseRecord|null=null
   try{body=request.postDataJSON() as LooseRecord}catch{body=null}
   const type=typeof body?.type==='string'?body.type:''
   const payload=body&&body.payload&&typeof body.payload==='object'&&!Array.isArray(body.payload)?body.payload as Record<string,any>:{}
   const expectedVersion=typeof body?.expectedVersion==='number'?body.expectedVersion:undefined
   const record:CommandLog={type,payload,expectedVersion,stateVersionBefore,ok:false,status:200,message:''}
   server.commands.push(record)
   if(type===SYNC&&server.failSync){
    record.status=503;record.message=server.failureMessage
    await route.fulfill({status:503,json:{code:503,message:record.message}})
    return
   }
   if(!body||typeof body.type!=='string'||!body.payload||typeof body.payload!=='object'||Array.isArray(body.payload)){
    record.status=400;record.message='命令格式无效'
    await route.fulfill({status:400,json:{code:400,message:record.message}})
    return
   }
   if(expectedVersion===undefined){
    record.status=400;record.message='写命令必须携带 expectedVersion'
    await route.fulfill({status:400,json:{code:400,message:record.message}})
    return
   }
   if(expectedVersion!==server.state.version){
    record.status=409;record.message='工作区版本已变化，请刷新后重试'
    await route.fulfill({status:409,json:{code:409,message:record.message}})
    return
   }
   if(type===SYNC){
    const keys=Object.keys(payload).sort()
    if(keys.length!==1||keys[0]!=='projectId'||typeof payload.projectId!=='string'||!payload.projectId.trim()){
     record.status=400;record.message='同步命令只能包含有效作品编号'
     await route.fulfill({status:400,json:{code:400,message:record.message}})
     return
    }
    const result=applyMockSync(server,payload.projectId)
    record.ok=result.ok;record.status=result.status;record.message=result.message
    if(result.ok)await route.fulfill({json:{code:0,message:'成功',data:clone(server.state)}})
    else await route.fulfill({status:result.status,json:{code:result.status,message:result.message}})
    return
   }
   if(type==='SAVE_CREATIVE_CANVAS'){
    const project=server.state.projects.find(item=>item.id===payload.projectId)
    if(!project){record.status=404;record.message='作品不存在';await route.fulfill({status:404,json:{code:404,message:record.message}});return}
    const layoutError=validateCanvasLayout(payload.layout,canvasCardIds(project))
    if(layoutError){record.status=400;record.message='布局无效：'+layoutError;await route.fulfill({status:400,json:{code:400,message:record.message}});return}
    ;(project as ProjectWithCanvas).creativeCanvas=clone(payload.layout as CanvasLayout)
    server.state.version+=1;record.ok=true
    await route.fulfill({json:{code:0,message:'成功',data:clone(server.state)}})
    return
   }
   try{
    server.state=applyCommand(server.state,{type,payload},canvasCatalog)
    record.ok=true
    await route.fulfill({json:{code:0,message:'成功',data:clone(server.state)}})
   }catch(error){
    const message=error instanceof Error?error.message:'操作失败'
    record.status=400;record.message=message
    await route.fulfill({status:400,json:{code:400,message}})
   }
   return
  }
  if(!['GET','HEAD','OPTIONS'].includes(method))server.mutations.push(`${method} ${url.pathname}`)
  server.unexpected.push(`${method} ${url.pathname}`)
  await route.fulfill({status:403,json:{code:403,message:'角色同步用例已阻止未登记的接口请求'}})
 })
 return server
}

/* ---------- 画布交互与几何断言 ---------- */

function expectServerClean(server:ScriptCharacterServer){
 expect(server.unexpected,'不应访问未登记的 API').toEqual([])
 expect(server.external,'不应访问外部网络').toEqual([])
}

async function settleFrames(page:Page){
 await page.evaluate(async()=>{
  await document.fonts?.ready
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
 })
}

async function canvasFitted(page:Page){
 return await canvasOf(page).evaluate(root=>{
  const pane=(root.querySelector('.vue-flow') as HTMLElement|null)??root
  const bounds=pane.getBoundingClientRect()
  const cards=Array.from(root.querySelectorAll<HTMLElement>('[data-canvas-id]'))
  if(!cards.length||bounds.width<=0||bounds.height<=0)return false
  return cards.every(card=>{
   const rect=card.getBoundingClientRect()
   return getComputedStyle(card).visibility!=='hidden'&&rect.width>8&&rect.height>8&&rect.left>=bounds.left-2&&rect.right<=bounds.right+2&&rect.top>=bounds.top-2&&rect.bottom<=bounds.bottom+2
  })
 })
}

async function fitCanvas(page:Page){
 const fit=buttonOf(page,FIT)
 await expect(fit).toBeVisible()
 await expect(fit).toBeEnabled()
 for(let attempt=0;attempt<3;attempt++){
  await fit.click()
  await settleFrames(page)
  try{
   await expect.poll(()=>canvasFitted(page),{message:'适应画布后全部卡片应完整落在画布区域',timeout:2500}).toBe(true)
   await settleFrames(page)
   return
  }catch(error){
   if(attempt===2)throw error
  }
 }
}

async function openCard(page:Page,id:string){
 const target=cardOf(page,id)
 await expect(target).toBeVisible()
 await target.click()
 const inspector=inspectorOf(page)
 await expect(inspector).toBeVisible()
 await settleFrames(page)
 return inspector
}

async function closeDetails(page:Page){
 const inspector=inspectorOf(page)
 if(!(await inspector.count()))return
 const scoped=buttonOf(inspector,CLOSE_DETAILS)
 const close=(await scoped.count())?scoped.first():buttonOf(page,CLOSE_DETAILS)
 await expect(close).toBeVisible()
 await close.click()
 await expect(inspector).toHaveCount(0)
}

const syncButton=(page:Page)=>page.getByRole('button',{name:SYNC_BUTTON,exact:true}).filter({visible:true}).first()

async function openCanvas(page:Page,server:ScriptCharacterServer){
 await page.goto(`/projects/${PROJECT_RICH}/canvas`)
 const canvas=canvasOf(page)
 await expect(canvas).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(cardOf(page,id)).toBeVisible()
 return {canvas,server}
}

/* ---------- 窄屏布局与截图辅助 ---------- */

async function measureLayout(page:Page){
 return await page.evaluate(()=>{
  const doc=document.documentElement,body=document.body,viewport=window.innerWidth
  const canvas=document.querySelector('.creative-canvas') as HTMLElement|null
  const inspector=document.querySelector('.canvas-inspector') as HTMLElement|null
  const inspectorBody=inspector?.querySelector('.inspector-body') as HTMLElement|null
  const canvasRect=canvas?.getBoundingClientRect()
  const inspectorRect=inspector?.getBoundingClientRect()
  return {
   viewport,
   documentScrollWidth:doc.scrollWidth,
   bodyScrollWidth:body.scrollWidth,
   canvasLeft:canvasRect?Math.round(canvasRect.left*10)/10:null,
   canvasRight:canvasRect?Math.round(canvasRect.right*10)/10:null,
   inspectorLeft:inspectorRect?Math.round(inspectorRect.left*10)/10:null,
   inspectorRight:inspectorRect?Math.round(inspectorRect.right*10)/10:null,
   inspectorScrollWidth:inspector?inspector.scrollWidth:null,
   inspectorClientWidth:inspector?inspector.clientWidth:null,
   bodyScrollWidthInner:inspectorBody?inspectorBody.scrollWidth:null,
   bodyClientWidthInner:inspectorBody?inspectorBody.clientWidth:null,
  }
 })
}

function expectNoOverflowReport(report:{viewport:number;documentScrollWidth:number;bodyScrollWidth:number;canvasLeft:number|null;canvasRight:number|null;inspectorLeft:number|null;inspectorRight:number|null;inspectorScrollWidth:number|null;inspectorClientWidth:number|null;bodyScrollWidthInner:number|null;bodyClientWidthInner:number|null},label:string){
 expect(report.documentScrollWidth,`${label} 页面横向溢出`).toBeLessThanOrEqual(report.viewport+1)
 expect(report.bodyScrollWidth,`${label} body 横向溢出`).toBeLessThanOrEqual(report.viewport+1)
 expect(report.canvasLeft,`${label} 画布应有左边界`).not.toBeNull()
 expect(report.canvasRight,`${label} 画布应有右边界`).not.toBeNull()
 expect(report.canvasLeft!,'画布左边界不应超出视口').toBeGreaterThanOrEqual(-1)
 expect(report.canvasRight!,'画布右边界不应超出视口').toBeLessThanOrEqual(report.viewport+1)
 if(report.inspectorLeft!==null){
  expect(report.inspectorLeft,`${label} 侧栏左边界不应超出视口`).toBeGreaterThanOrEqual(-1)
  expect(report.inspectorRight!,'侧栏右边界不应超出视口').toBeLessThanOrEqual(report.viewport+1)
  expect(report.inspectorScrollWidth!-report.inspectorClientWidth!,`${label} 侧栏内部横向溢出`).toBeLessThanOrEqual(2)
  expect(report.bodyScrollWidthInner!-report.bodyClientWidthInner!,`${label} 详情正文横向溢出`).toBeLessThanOrEqual(2)
 }
}

async function expectPrimaryVisibleInViewport(target:Locator,label:string){
 await target.scrollIntoViewIfNeeded()
 const report=await target.evaluate(el=>{
  const rect=el.getBoundingClientRect()
  const body=el.closest('.inspector-body') as HTMLElement|null
  const bodyRect=body?.getBoundingClientRect()
  return {
   viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,
   rect:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height},
   body:bodyRect?{left:bodyRect.left,top:bodyRect.top,right:bodyRect.right,bottom:bodyRect.bottom}:null,
  }
 })
 expect(report.rect.width,`${label} 应有可见宽度`).toBeGreaterThan(20)
 expect(report.rect.height,`${label} 应有可见高度`).toBeGreaterThan(20)
 expect(report.rect.left,`${label} 左边界应在视口内`).toBeGreaterThanOrEqual(-1)
 expect(report.rect.right,`${label} 右边界应在视口内`).toBeLessThanOrEqual(report.viewportWidth+1)
 expect(report.rect.top,`${label} 上边界应在视口内`).toBeGreaterThanOrEqual(-1)
 expect(report.rect.bottom,`${label} 下边界应在视口内`).toBeLessThanOrEqual(report.viewportHeight+1)
 if(report.body){
  expect(report.rect.left,`${label} 不应超出侧栏左边界`).toBeGreaterThanOrEqual(report.body.left-1)
  expect(report.rect.right,`${label} 不应超出侧栏右边界`).toBeLessThanOrEqual(report.body.right+1)
  expect(report.rect.top,`${label} 不应被侧栏顶部裁剪`).toBeGreaterThanOrEqual(report.body.top-1)
  expect(report.rect.bottom,`${label} 不应被侧栏底部裁剪`).toBeLessThanOrEqual(report.body.bottom+1)
 }
}

async function settleForShot(page:Page){
 await page.evaluate(async()=>{
  await document.fonts?.ready
  const active=document.activeElement as HTMLElement|null
  if(active&&typeof active.blur==='function')active.blur()
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
 })
 await page.mouse.move(3,3)
}

async function captureShot(page:Page,name:string){
 if(!SHOT_ROOT)return
 fs.mkdirSync(SHOT_ROOT,{recursive:true})
 await settleForShot(page)
 await page.screenshot({path:path.join(SHOT_ROOT,`${name}.png`),fullPage:false,animations:'disabled'})
}

test.beforeEach(async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'})
})

test('无自动写：打开画布、人物库与角色详情不自动同步，也不发出任何写请求',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const server=await installScriptCharacterRoutes(page,baseURL)
 const before=JSON.stringify(server.state)
 await openCanvas(page,server)
 await expect(cardOf(page,'character:char_linxia')).toContainText('林夏')
 await expect(cardOf(page,`character:${MANUAL_CHARACTER_ID}`)).toContainText('手工配角')
 await expect(cardOf(page,NEW_CHARACTER_CARD)).toHaveCount(0)
 await expect(cardOf(page,NEW_NEED_CARD)).toHaveCount(0)
 await fitCanvas(page)

 let inspector=await openCard(page,'cast')
 await expect(inspector).toContainText('手工建档')
 const sync=buttonOf(inspector,SYNC_BUTTON)
 await expect(sync).toBeVisible()
 await expect(sync).toBeEnabled()
 await page.waitForTimeout(350)
 expect(server.commands,'打开人物库不应自动发出同步命令').toEqual([])
 expect(server.mutations,'仅浏览画布不得产生写请求').toEqual([])
 await captureShot(page,'script-characters-1440x900-cast-idle')
 await closeDetails(page)

 inspector=await openCard(page,'character:char_linxia')
 await expect(inspector).toContainText('林夏')
 await expect(inspector).toContainText('手工建档')
 await page.waitForTimeout(200)
 expect(server.commands,'打开角色详情不应自动写入').toEqual([])
 expect(server.mutations,'打开角色详情不得产生写请求').toEqual([])
 await closeDetails(page)

 expect(server.state.version).toBe(12)
 expect(JSON.stringify(server.state),'浏览后模拟工作区应完全不变').toBe(before)
 expect(server.workspaceGets).toBeGreaterThanOrEqual(1)
 expectServerClean(server)
})

test('手动同步：失败提示可见且不自动重试，重试成功补齐待选型角色与 N27 STILL 选型需求并可跳转',async({page,baseURL})=>{
 test.setTimeout(90_000)
 const server=await installScriptCharacterRoutes(page,baseURL)
 const baseline=JSON.stringify(server.state)
 const versionBefore=server.state.version
 await openCanvas(page,server)
 await fitCanvas(page)

 const inspector=await openCard(page,'cast')
 const sync=buttonOf(inspector,SYNC_BUTTON)
 await expect(sync).toBeVisible()
 await expect(sync).toBeEnabled()

 // 第一次同步失败：503 错误可见、状态不变、不自动重试
 server.failSync=true
 server.failureMessage='模拟角色同步失败：远端数据库暂不可用'
 await sync.click()
 await expect.poll(()=>server.commands.filter(item=>item.type===SYNC).length,{message:'点击同步应发出 SYNC_SCRIPT_CHARACTERS'}).toBe(1)
 const toast=page.locator('.toast.error')
 await expect(toast).toBeVisible()
 await expect(toast).toContainText('模拟角色同步失败')
 await expect(inspector.getByRole('alert').filter({hasText:'模拟角色同步失败'})).toBeVisible()
 const failed=server.commands[0]
 expect(failed.type).toBe(SYNC)
 expect(failed.ok).toBe(false)
 expect(failed.status).toBe(503)
 expect(Object.keys(failed.payload).sort()).toEqual(['projectId'])
 expect(failed.payload.projectId).toBe(PROJECT_RICH)
 expect(failed.expectedVersion).toBe(versionBefore)
 expect(failed.stateVersionBefore).toBe(versionBefore)
 await expect(sync).toBeEnabled()
 await page.waitForTimeout(350)
 expect(server.commands.filter(item=>item.type===SYNC).length,'失败后不得自动重试').toBe(1)
 expect(server.state.version).toBe(versionBefore)
 expect(JSON.stringify(server.state)).toBe(baseline)
 await expect(cardOf(page,NEW_CHARACTER_CARD)).toHaveCount(0)
 await expect(cardOf(page,NEW_NEED_CARD)).toHaveCount(0)
 await captureShot(page,'script-characters-1440x900-sync-failed')

 // 手动重试成功：沿用失败前版本号，payload 仍只有 projectId
 server.failSync=false
 await sync.click()
 await expect.poll(()=>server.commands.filter(item=>item.type===SYNC&&item.ok).length,{message:'重试同步应成功'}).toBe(1)
 await expect(inspector).toContainText('阿青')
 await expect(page.locator('.toast.error')).toHaveCount(0)
 const retried=server.commands.filter(item=>item.type===SYNC&&item.ok)[0]
 expect(retried.expectedVersion).toBe(failed.stateVersionBefore)
 expect(retried.stateVersionBefore).toBe(versionBefore)
 expect(Object.keys(retried.payload).sort()).toEqual(['projectId'])
 expect(retried.payload.projectId).toBe(PROJECT_RICH)
 expect(server.state.version).toBe(versionBefore+1)

 // 状态合同：匹配既有角色、保留手工资料与历史、旁白不入库、新角色待选型并得到 N27 STILL 需求
 const project=server.state.projects.find(item=>item.id===PROJECT_RICH) as unknown as LooseProject
 const wb=project.visualWorkbench!
 const characters=wb.characters as LooseRecord[]
 const needs=wb.needs as LooseRecord[]
 expect(new Set(characters.map(item=>item.name))).toEqual(new Set(['林夏','老周','手工配角','阿青']))
 expect(characters.some(item=>/旁白/.test(String(item.name)))).toBe(false)
 const aqing=characters.find(item=>item.name==='阿青')!
 expect(aqing).toBeTruthy()
 expect(aqing.views).toEqual({})
 expect(aqing.scriptRole).toEqual({name:'阿青',shotIds:['S04'],lineCount:1,needId:NEW_NEED_ID})
 const linxia=characters.find(item=>item.id==='char_linxia')!
 expect(linxia).toMatchObject({name:'林夏',description:'年轻守塔人，二十出头，深蓝雨衣，眼神沉静坚定',views:{front:'cand_apricot',fullBody:'cand_harbor'},revision:1})
 expect(linxia.scriptRole).toEqual({name:'林夏',shotIds:['S01'],lineCount:1})
 const laozhou=characters.find(item=>item.id==='char_laozhou')!
 expect(laozhou).toMatchObject({name:'老周',description:'退休前的老守塔人，花白短发，旧呢大衣，手背粗糙',views:{front:'cand_aurora'},revision:1})
 expect(laozhou.scriptRole).toEqual({name:'老周',shotIds:['S02'],lineCount:1})
 const manual=characters.find(item=>item.id===MANUAL_CHARACTER_ID)!
 expect(manual).toMatchObject({name:'手工配角',description:'手工建档资料应保留，不参与剧本自动匹配',views:{front:'cand_sage'},revision:3,updatedAt:FIXED_TIMESTAMP})
 expect(manual.scriptRole).toBeUndefined()
 const need=needs.find(item=>item.id===NEW_NEED_ID)!
 expect(need).toMatchObject({id:NEW_NEED_ID,title:NEW_NEED_TITLE,productionNodeId:'N27',motionIntent:'STILL'})
 expect(needs.some(item=>item.id==='need_lighthouse')).toBe(true)
 expect(needs.some(item=>item.id==='need_dawn')).toBe(true)
 expect(wb.batches).toHaveLength(3)
 expect(wb.candidates).toHaveLength(6)
 expect(wb.placements).toEqual([])
 expect(project.voiceCast).toBeUndefined()
 expect(project.approvals).toEqual({})
 expect(project.nodes.N23.status).toBe('DRAFT')
 expect(project.nodes.N24.status).toBe('DRAFT')
 expect(project.nodes.N23.output).toBe('')
 expect(project.nodes.N24.output).toBe('')
 expect(server.state.assets).toEqual(JSON.parse(baseline).assets)

 // 界面：新角色卡待选型、选型需求卡出现，旧角色与手工角色仍在
 await closeDetails(page)
 await fitCanvas(page)
 await expect(cardOf(page,NEW_CHARACTER_CARD)).toContainText('阿青')
 await expect(cardOf(page,NEW_CHARACTER_CARD)).toContainText(PENDING)
 await expect(cardOf(page,NEW_NEED_CARD)).toContainText(NEW_NEED_TITLE)
 await expect(cardOf(page,'character:char_linxia')).toContainText('林夏')
 await expect(cardOf(page,'character:char_laozhou')).toContainText('老周')
 await expect(cardOf(page,`character:${MANUAL_CHARACTER_ID}`)).toContainText('手工配角')
 await expect(cardOf(page,'cast')).toContainText('4 位人物')
 await expect(canvasOf(page).locator('[data-canvas-id^="character:"]')).toHaveCount(4)
 await expect(canvasOf(page).locator('[data-canvas-id^="need:"]')).toHaveCount(3)
 await captureShot(page,'script-characters-1440x900-synced')

 // 新角色详情：待选型、查看选型需求按钮可跳转到对应需求卡
 const characterInspector=await openCard(page,NEW_CHARACTER_CARD)
 const visual=characterInspector.locator('.visual-inspector')
 await expect(visual).toHaveAttribute('data-inspector-kind','character')
 await expect(visual).toHaveAttribute('data-inspector-ref',NEW_CHARACTER_ID)
 await expect(characterInspector).toContainText('阿青')
 await expect(characterInspector).toContainText(PENDING)
 await expect(characterInspector).toContainText('初始剧本名')
 await expect(characterInspector).toContainText('1 句')
 const viewNeed=buttonOf(characterInspector,VIEW_NEED)
 await expect(viewNeed).toBeVisible()
 await expect(viewNeed).toBeEnabled()
 await captureShot(page,'script-characters-1440x900-character-detail')
 await viewNeed.click()
 await expect.poll(()=>inspectorOf(page).locator('.visual-inspector').getAttribute('data-inspector-kind'),{message:'查看选型需求应切换到需求卡片详情'}).toBe('need')
 const needInspector=inspectorOf(page)
 await expect(needInspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref',NEW_NEED_ID)
 await expect(needInspector).toContainText(NEW_NEED_TITLE)
 await expect(needInspector).toContainText('主体内容 · N27')
 await expect(needInspector).toContainText('有意静止')
 await expect(cardOf(page,NEW_NEED_CARD)).toBeVisible()
 await captureShot(page,'script-characters-1440x900-need-detail')

 expect(server.commands.map(item=>`${item.type}:${item.ok}`)).toEqual([`${SYNC}:false`,`${SYNC}:true`])
 expect(server.state.version).toBe(versionBefore+1)
 expect(server.mutations.filter(item=>item.startsWith('POST ')).length,'只应发出两次手动同步请求').toBe(2)
 expectServerClean(server)
})

test('窄屏 390/320：同步按钮、待选型角色详情与选型需求跳转可见且无横向溢出',async({page,baseURL})=>{
 test.setTimeout(120_000)
 const server=await installScriptCharacterRoutes(page,baseURL)
 for(const viewport of [{id:'390x844',width:390,height:844},{id:'320x720',width:320,height:720}]){
  await page.setViewportSize({width:viewport.width,height:viewport.height})
  await openCanvas(page,server)
  await fitCanvas(page)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 画布全景`)

  let inspector=await openCard(page,'cast')
  await expect(inspector).toBeVisible()
  const sync=buttonOf(inspector,SYNC_BUTTON)
  await expect(sync).toBeVisible()
  await expect(sync).toBeEnabled()
  const syncBox=await sync.boundingBox()
  expect(syncBox,`${viewport.id} 同步按钮应有可见区域`).not.toBeNull()
  expect(syncBox!.x,`${viewport.id} 同步按钮不应超出左边界`).toBeGreaterThanOrEqual(-1)
  expect(syncBox!.x+syncBox!.width,`${viewport.id} 同步按钮不应超出右边界`).toBeLessThanOrEqual(viewport.width+1)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 人物库详情`)

  const okBefore=server.commands.filter(item=>item.type===SYNC&&item.ok).length
  await sync.click()
  await expect.poll(()=>server.commands.filter(item=>item.type===SYNC&&item.ok).length,{message:`${viewport.id} 窄屏点击同步应成功`}).toBe(okBefore+1)
  await expect(inspector).toContainText('阿青')
  await captureShot(page,`script-characters-${viewport.id}-cast-synced`)
  await closeDetails(page)
  await fitCanvas(page)
  await expect(cardOf(page,NEW_CHARACTER_CARD)).toContainText('阿青')
  await expect(cardOf(page,NEW_CHARACTER_CARD)).toContainText(PENDING)
  await expect(cardOf(page,NEW_NEED_CARD)).toContainText(NEW_NEED_TITLE)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 同步后画布`)

  inspector=await openCard(page,NEW_CHARACTER_CARD)
  const visual=inspector.locator('.visual-inspector')
  await expect(visual).toHaveAttribute('data-inspector-kind','character')
  await expect(visual).toHaveAttribute('data-inspector-ref',NEW_CHARACTER_ID)
  await expect(inspector).toContainText('阿青')
  await expect(inspector).toContainText(PENDING)
  const viewNeed=buttonOf(inspector,VIEW_NEED)
  await expect(viewNeed).toBeVisible()
  await expect(viewNeed).toBeEnabled()
  await expectPrimaryVisibleInViewport(viewNeed,`${viewport.id} 查看选型需求按钮`)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 角色详情`)
  await captureShot(page,`script-characters-${viewport.id}-character-detail`)

  await viewNeed.click()
  await expect.poll(()=>inspectorOf(page).locator('.visual-inspector').getAttribute('data-inspector-kind'),{message:`${viewport.id} 查看选型需求应切换到需求详情`}).toBe('need')
  await expect(inspectorOf(page).locator('.visual-inspector')).toHaveAttribute('data-inspector-ref',NEW_NEED_ID)
  await expect(inspectorOf(page)).toContainText(NEW_NEED_TITLE)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 需求详情`)
  await captureShot(page,`script-characters-${viewport.id}-need-detail`)
  await closeDetails(page)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 关闭详情后`)
 }
 expect(server.commands.map(item=>`${item.type}:${item.ok}`)).toEqual([`${SYNC}:true`,`${SYNC}:true`])
 expect(server.state.version).toBe(14)
 expect(canvasOf(page).locator('[data-canvas-id="character:char_sync_3"]')).toHaveCount(1)
 expectServerClean(server)
})
