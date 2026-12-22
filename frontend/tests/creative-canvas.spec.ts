import {test,expect,type Locator,type Page} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {
 FIXED_CARD_IDS,PROJECT_EMPTY,PROJECT_RICH,RICH_TITLE,STUDIO_IMAGES,
 canvasCardIds,installCanvasRoutes,scriptDocument,spokenText,storyboardDocument,validateCanvasLayout,visualWorkbench,
 type CanvasLayout,type CanvasMockServer,type ProjectWithCanvas,
} from './support/canvas-fixtures'

/**
 * 创作画布浏览器集成验收。
 * 全部作品、素材、候选和接口响应由 tests/support/canvas-fixtures.ts 在内存构造并经 page.route 拦截；
 * 不连接真实后端、数据库或外部服务，也不向产品代码写入测试样本。
 * 可选截图：设置环境变量 CANVAS_SHOT_DIR 指向临时目录，输出 1440x900 全景、选中详情、空项目与手机视口。
 */

const SHOT_ROOT=(process.env.CANVAS_SHOT_DIR??'').trim()
const CANVAS='.creative-canvas'
const INSPECTOR='.canvas-inspector'
const CLOSE_DETAILS='关闭详情'
const SAVE_LAYOUT='保存布局'
const UNDO='撤销'
const REDO='重做'
const FIT='适应画布'
const TIDY='整理布局'
const GROUP='编组'
const SAVE_DRAFT='保存草稿'
const KEEP='保留'
// 本地 PNG 插画由测试路由经 /api/v1/files/* 返回内存生成的位图字节。
const isFixtureImageSrc=(src:string)=>/^\/api\/v1\/files\/canvas_[a-z0-9-]+$/.test(src)

const canvasOf=(page:Page)=>page.locator(CANVAS)
const inspectorOf=(page:Page)=>page.locator(INSPECTOR)
const cardOf=(page:Page,id:string)=>canvasOf(page).locator(`[data-canvas-id="${id}"]`)
const buttonOf=(scope:Page|Locator,name:string)=>scope.getByRole('button',{name,exact:true})

function projectIn(server:CanvasMockServer,id=PROJECT_RICH):ProjectWithCanvas{
 const project=server.state.projects.find(item=>item.id===id)
 if(!project)throw new Error(`模拟工作区缺少作品 ${id}`)
 return project as ProjectWithCanvas
}

function expectCanvasServerClean(server:CanvasMockServer){
 expect(server.unexpected,'不应访问未登记的 API').toEqual([])
 expect(server.unexpectedCommands,'不应发出未登记的写命令').toEqual([])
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
 // 等待 Vue Flow 量取画布尺寸；尺寸就绪前首次点击可能是空操作，最多重试两次。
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

async function openCanvas(page:Page,baseURL:string|undefined,projectId=PROJECT_RICH){
 const server=await installCanvasRoutes(page,baseURL)
 await page.goto(`/projects/${projectId}/canvas`)
 const canvas=canvasOf(page)
 await expect(canvas).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(cardOf(page,id)).toBeVisible()
 return {server,canvas}
}

async function openCard(page:Page,id:string){
 const target=cardOf(page,id)
 await expect(target).toBeVisible()
 await target.click()
 await expect(inspectorOf(page)).toBeVisible()
 await settleFrames(page)
 return inspectorOf(page)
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

async function cardFlowPosition(page:Page,id:string){
 return await cardOf(page,id).evaluate(el=>{
  const node=(el.closest('.vue-flow__node')??el) as HTMLElement
  const transform=getComputedStyle(node).transform
  if(transform&&transform!=='none'){
   const matrix=new DOMMatrixReadOnly(transform)
   if(Number.isFinite(matrix.m41)&&Number.isFinite(matrix.m42))return {x:matrix.m41,y:matrix.m42}
  }
  const left=parseFloat(node.style.left||''),top=parseFloat(node.style.top||'')
  if(Number.isFinite(left)&&Number.isFinite(top))return {x:left,y:top}
  return null
 })
}

async function dragCard(page:Page,id:string,dx:number,dy:number){
 const target=cardOf(page,id)
 const box=await target.boundingBox()
 if(!box)throw new Error(`卡片 ${id} 不可见，无法拖动`)
 const startX=box.x+box.width/2,startY=box.y+box.height/2
 await page.mouse.move(startX,startY)
 await page.mouse.down()
 await page.mouse.move(startX+dx,startY+dy,{steps:14})
 await page.mouse.up()
 await settleFrames(page)
 return box
}

async function expectBoxNear(page:Page,id:string,target:{x:number;y:number},message:string,tolerance=2.5){
 await expect.poll(async()=>{
  const box=await cardOf(page,id).boundingBox()
  if(!box)return Number.POSITIVE_INFINITY
  return Math.max(Math.abs(box.x-target.x),Math.abs(box.y-target.y))
 },{message,timeout:4000}).toBeLessThanOrEqual(tolerance)
}

async function canvasImages(scope:Locator){
 return await scope.evaluate(root=>Array.from(root.querySelectorAll<HTMLImageElement>('img')).map(img=>({
  src:img.getAttribute('src')??'',
  complete:img.complete,
  width:img.naturalWidth,
  height:img.naturalHeight,
  visible:!!(img.offsetWidth||img.offsetHeight),
 })))
}

async function waitForStudioImages(scope:Locator,minimum=1){
 await expect.poll(async()=>{
  const list=await canvasImages(scope)
  return list.filter(img=>isFixtureImageSrc(img.src)&&img.complete&&img.width>0&&img.visible).length
 },{message:'图片候选应由测试路由返回本地 PNG 插画并真实显示',timeout:8000}).toBeGreaterThanOrEqual(minimum)
}

async function waitForAllVisibleStudioImages(scope:Locator,minimum=1){
 await expect.poll(async()=>{
  const list=(await canvasImages(scope)).filter(img=>isFixtureImageSrc(img.src)&&img.visible)
  return list.length>=minimum&&list.every(img=>img.complete&&img.width>0)
 },{message:'画布内可见的本地插画应全部加载完成',timeout:10000}).toBe(true)
}

/** 首屏默认视口只等待落在当前视口内的插画，避免等待尚未懒加载的屏外卡片。 */
async function waitForInViewportImages(scope:Locator,minimum=1){
 await expect.poll(async()=>{
  const list=await scope.evaluate(root=>Array.from(root.querySelectorAll<HTMLImageElement>('img')).map(img=>{
   const rect=img.getBoundingClientRect()
   return {
    src:img.getAttribute('src')??'',
    complete:img.complete,
    width:img.naturalWidth,
    inView:rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight,
   }
  }))
  const relevant=list.filter(img=>isFixtureImageSrc(img.src)&&img.inView)
  return relevant.length>=minimum&&relevant.every(img=>img.complete&&img.width>0)
 },{message:'首屏视口内的候选插画应实际加载完成',timeout:10000}).toBe(true)
}

/** 首屏视口内若有候选插画则等待其真实加载；仅有文字卡（如窄屏默认聚焦剧本）时立即通过。 */
async function waitForVisibleImagesIfAny(scope:Locator){
 await expect.poll(async()=>{
  const list=await scope.evaluate(root=>Array.from(root.querySelectorAll<HTMLImageElement>('img')).map(img=>{
   const rect=img.getBoundingClientRect()
   return {
    src:img.getAttribute('src')??'',
    complete:img.complete,
    width:img.naturalWidth,
    inView:rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight,
   }
  }))
  const relevant=list.filter(img=>isFixtureImageSrc(img.src)&&img.inView)
  return relevant.every(img=>img.complete&&img.width>0)
 },{message:'首屏视口内可见的候选插画应实际加载完成',timeout:10000}).toBe(true)
}

function expectCandidateAssetsConsistent(server:CanvasMockServer,projectId=PROJECT_RICH){
 const project=projectIn(server,projectId)
 const candidates=project.visualWorkbench!.candidates as Array<Record<string,any>>
 const assets=new Map(server.state.assets.filter(asset=>asset.projectId===projectId).map(asset=>[asset.id,asset]))
 expect(candidates.length,'应存在真实可展示的图片候选').toBeGreaterThan(0)
 for(const candidate of candidates){
  const asset=assets.get(String(candidate.assetId))
  expect(asset,`候选 ${candidate.id} 应引用本作品素材`).toBeTruthy()
  expect(asset!.type).toBe('image/png')
  expect(asset!.fileRef).toBe(candidate.fileRef)
  expect(asset!.sha256).toBe(candidate.sha256)
  expect(String(asset!.sha256)).toMatch(/^[a-f0-9]{64}$/)
  expect(asset!.size).toBeGreaterThan(1000)
  expect(String(candidate.fileRef)).toMatch(/^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/)
  // 测试路由返回的本地 PNG 字节与 asset/candidate 的 SHA-256、fileRef、大小完全一致
  const served=STUDIO_IMAGES.find(item=>item.fileRef===candidate.fileRef)
  expect(served,`应存在与 ${candidate.fileRef} 对应的本地 PNG 插画`).toBeTruthy()
  expect(served!.bytes.length).toBe(asset!.size)
  expect(served!.sha256).toBe(asset!.sha256)
  expect(served!.bytes.subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]))
 }
}

async function waitForDefaultView(page:Page,cardId='script'){
 // 不限制默认缩放一定不是 100%；等待初始定位结束、脚本卡完整落在视口/画布内且两帧内位置稳定。
 let last=''
 await expect.poll(async()=>{
  const current=await cardOf(page,cardId).evaluate(el=>{
   const rect=el.getBoundingClientRect()
   const pane=(el.closest('.vue-flow') as HTMLElement|null)?.getBoundingClientRect()
   if(!pane||rect.width<=0||rect.height<=0)return ''
   if(getComputedStyle(el).visibility==='hidden')return ''
   const inPane=rect.left>=pane.left-1&&rect.right<=pane.right+1&&rect.top>=pane.top-1&&rect.bottom<=pane.bottom+1
   const inViewport=rect.left>=0&&rect.right<=window.innerWidth&&rect.top>=0&&rect.bottom<=window.innerHeight
   return inPane&&inViewport?JSON.stringify({x:Math.round(rect.x),y:Math.round(rect.y),w:Math.round(rect.width),h:Math.round(rect.height),paneX:Math.round(pane.x),paneY:Math.round(pane.y)}):''
  })
  if(!current)return false
  const stable=current===last
  last=current
  return stable
 },{message:'默认视口定位完成后剧本卡应完整可见且位置稳定',timeout:6000}).toBe(true)
 await settleFrames(page)
}

/* ---------- 镜头照片预览回归辅助 ---------- */

const shotThumb=(page:Page,shotId:string)=>inspectorOf(page).locator(`[data-shot-thumb="${shotId}"]`)
const shotPreview=(page:Page,shotId:string)=>inspectorOf(page).locator(`[data-shot-preview="${shotId}"]`)

async function expectRealImageLoaded(scope:Locator,label:string,expectedSrc?:string){
 const image=scope.locator('img').first()
 await expect(image,`${label} 应显示真实 img`).toBeVisible()
 if(expectedSrc)await expect.poll(()=>image.getAttribute('src'),{message:`${label} 的图片 src 应一致`}).toBe(expectedSrc)
 await expect.poll(()=>image.evaluate(el=>(el as HTMLImageElement).naturalWidth),{message:`${label} 图片应实际加载成功`}).toBeGreaterThan(0)
 return image
}

async function loadedPreviewImages(scope:Locator){
 return await scope.evaluate(el=>Array.from(el.querySelectorAll<HTMLImageElement>('img')).map(img=>({
  src:img.getAttribute('src')??'',complete:img.complete,width:img.naturalWidth,height:img.naturalHeight,
 })).filter(img=>img.complete&&img.width>0))
}

async function closeShotDialog(page:Page,dialog:Locator){
 const exact=buttonOf(dialog,'关闭')
 const target=(await exact.count())?exact.first():dialog.getByRole('button',{name:/关闭/}).first()
 if(await target.count())await target.click()
 else await page.keyboard.press('Escape')
 await expect(dialog).not.toBeVisible()
 await settleFrames(page)
}

async function expectNoPageOverflow(page:Page,label:string){
 const report=await page.evaluate(()=>({viewport:window.innerWidth,documentScrollWidth:document.documentElement.scrollWidth,bodyScrollWidth:document.body.scrollWidth}))
 expect(report.documentScrollWidth,`${label} 页面横向溢出`).toBeLessThanOrEqual(report.viewport+1)
 expect(report.bodyScrollWidth,`${label} body 横向溢出`).toBeLessThanOrEqual(report.viewport+1)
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

async function expectDialogFitsViewport(dialog:Locator,label:string){
 const report=await dialog.evaluate(el=>{
  const rect=el.getBoundingClientRect()
  return {
   viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,
   documentScrollWidth:document.documentElement.scrollWidth,bodyScrollWidth:document.body.scrollWidth,
   left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height,
   scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,
  }
 })
 expect(report.documentScrollWidth,`${label} 页面横向溢出`).toBeLessThanOrEqual(report.viewportWidth+1)
 expect(report.bodyScrollWidth,`${label} body 横向溢出`).toBeLessThanOrEqual(report.viewportWidth+1)
 expect(report.width,`${label} 对话框应有可见宽度`).toBeGreaterThan(0)
 expect(report.height,`${label} 对话框应有可见高度`).toBeGreaterThan(0)
 expect(report.left,`${label} 对话框左边界不应超出视口`).toBeGreaterThanOrEqual(-1)
 expect(report.right,`${label} 对话框右边界不应超出视口`).toBeLessThanOrEqual(report.viewportWidth+1)
 expect(report.top,`${label} 对话框上边界不应超出视口`).toBeGreaterThanOrEqual(-1)
 expect(report.bottom,`${label} 对话框下边界不应超出视口`).toBeLessThanOrEqual(report.viewportHeight+1)
 expect(report.scrollWidth-report.clientWidth,`${label} 对话框横向溢出`).toBeLessThanOrEqual(2)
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
 // 减少动效偏好：截图与断言不依赖入场动画。
 await page.emulateMedia({reducedMotion:'reduce'})
})

test('拖动卡片后撤销、重做，保存布局并刷新恢复；全部卡片与坐标符合统一合同',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const rich=projectIn(server)
 const allIds=canvasCardIds(rich)
 expect(allIds).toHaveLength(21)
 const shells=canvasOf(page).locator('[data-canvas-id]')
 await expect(shells).toHaveCount(allIds.length)

 // 卡片固定 260x196，布局工具栏常驻按钮可见（「编组」按多选出现，见编组用例）
 for(const name of [SAVE_LAYOUT,UNDO,REDO,FIT,TIDY])await expect(buttonOf(page,name),`应显示「${name}」按钮`).toBeVisible()
 const size=await cardOf(page,'script').evaluate(el=>({width:(el as HTMLElement).offsetWidth,height:(el as HTMLElement).offsetHeight}))
 expect(size.width).toBeGreaterThanOrEqual(258)
 expect(size.width).toBeLessThanOrEqual(262)
 expect(size.height).toBeGreaterThanOrEqual(194)
 expect(size.height).toBeLessThanOrEqual(198)

 const script=cardOf(page,'script')
 const initialFlow=await cardFlowPosition(page,'script')
 const initialBoardFlow=await cardFlowPosition(page,'storyboard')
 expect(initialFlow,'初始卡片应带有 Vue Flow 逻辑坐标').not.toBeNull()
 expect(initialBoardFlow,'默认布局中的分镜卡应带有逻辑坐标').not.toBeNull()
 const beforeDrag=await dragCard(page,'script',150,70)
 expect(beforeDrag).not.toBeNull()
 const afterDrag=await script.boundingBox()
 expect(afterDrag!.x-beforeDrag!.x,'拖动应使卡片右移').toBeGreaterThan(30)
 expect(afterDrag!.y-beforeDrag!.y,'拖动应使卡片下移').toBeGreaterThan(15)
 const movedFlow=await cardFlowPosition(page,'script')
 expect(movedFlow).not.toBeNull()
 expect(Math.abs(movedFlow!.x-initialFlow!.x)+Math.abs(movedFlow!.y-initialFlow!.y),'拖动应改变逻辑坐标').toBeGreaterThan(20)

 // 撤销：回到原位置与原逻辑坐标
 await buttonOf(page,UNDO).click()
 await expectBoxNear(page,'script',{x:beforeDrag!.x,y:beforeDrag!.y},'撤销后卡片应恢复到拖动前位置')
 const undoneFlow=await cardFlowPosition(page,'script')
 expect(Math.abs(undoneFlow!.x-initialFlow!.x)+Math.abs(undoneFlow!.y-initialFlow!.y)).toBeLessThanOrEqual(1)

 // 重做：回到拖动后的位置
 await buttonOf(page,REDO).click()
 await expectBoxNear(page,'script',{x:afterDrag!.x,y:afterDrag!.y},'重做后卡片应恢复拖动后的位置')
 const redoneFlow=await cardFlowPosition(page,'script')
 expect(Math.abs(redoneFlow!.x-movedFlow!.x)+Math.abs(redoneFlow!.y-movedFlow!.y)).toBeLessThanOrEqual(1)

 // 保存布局：payload 严格符合统一合同，expectedVersion 与当前版本一致
 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok).length,{message:'保存布局应发出 SAVE_CREATIVE_CANVAS 并成功'}).toBe(1)
 const saved=server.commands.find(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok)!
 expect(saved.expectedVersion).toBe(saved.stateVersionBefore)
 expect(saved.payload.projectId).toBe(PROJECT_RICH)
 const layout=saved.payload.layout as CanvasLayout
 expect(validateCanvasLayout(layout,allIds),'保存布局应符合统一合同').toBe('')
 expect(layout.version).toBe(1)
 expect(new Set(layout.positions.map(position=>position.id))).toEqual(new Set(allIds))
 const savedScript=layout.positions.find(position=>position.id==='script')!
 expect(Math.abs(savedScript.x-redoneFlow!.x)).toBeLessThanOrEqual(1)
 expect(Math.abs(savedScript.y-redoneFlow!.y)).toBeLessThanOrEqual(1)
 expect(savedScript.x).not.toBeCloseTo(initialFlow!.x,1)
 expect(projectIn(server).creativeCanvas).toEqual(layout)
 expect(server.state.version).toBe(saved.stateVersionBefore+1)
 await expect(page.locator('.toast.error')).toHaveCount(0)

 // 刷新：重新读取工作区后恢复保存的位置，其余卡片默认位置与连线仍可用
 await page.reload()
 await expect(canvasOf(page)).toBeVisible()
 await expect(cardOf(page,'script')).toBeVisible()
 await expect(canvasOf(page).locator('[data-canvas-id]')).toHaveCount(allIds.length)
 await expect.poll(async()=>{
  const position=await cardFlowPosition(page,'script')
  return position?Math.max(Math.abs(position.x-savedScript.x),Math.abs(position.y-savedScript.y)):Number.POSITIVE_INFINITY
 },{message:'刷新后应从服务端 creativeCanvas 恢复拖动后的布局',timeout:8000}).toBeLessThanOrEqual(1)
 const restoredBoard=await cardFlowPosition(page,'storyboard')
 expect(restoredBoard).not.toBeNull()
 expect(Math.abs(restoredBoard!.x-initialBoardFlow!.x),'未拖动的分镜卡刷新后应保持默认坐标').toBeLessThanOrEqual(1)
 expect(Math.abs(restoredBoard!.y-initialBoardFlow!.y),'未拖动的分镜卡刷新后应保持默认坐标').toBeLessThanOrEqual(1)
 expect(server.workspaceGets).toBeGreaterThanOrEqual(2)
 expect(server.commands.map(item=>item.type)).toEqual(['SAVE_CREATIVE_CANVAS'])
 expectCanvasServerClean(server)
})

test('已保存布局载入：恢复当前卡片位置，忽略已消失卡片及关联无效连线与分组，保存时只写现存卡片',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const server=await installCanvasRoutes(page,baseURL)
 const project=projectIn(server)
 const allIds=canvasCardIds(project)
 project.creativeCanvas={
  version:1,
  positions:[
   {id:'script',x:500,y:400},
   {id:'spoken',x:820,y:400},
   {id:'shot:S99',x:100,y:100},
  ],
  links:[
   {source:'script',target:'spoken'},
   {source:'script',target:'shot:S99'},
  ],
  groups:[
   {id:'g_ok',name:'剧本创作组',members:['script','spoken']},
   {id:'g_bad',name:'失效镜头组',members:['script','shot:S99']},
  ],
 }
 await page.goto(`/projects/${PROJECT_RICH}/canvas`)
 await expect(canvasOf(page)).toBeVisible()
 await expect(cardOf(page,'script')).toBeVisible()
 await expect(cardOf(page,'shot:S99')).toHaveCount(0)
 await expect(canvasOf(page).locator('[data-canvas-id]')).toHaveCount(allIds.length)
 await expect.poll(async()=>{
  const position=await cardFlowPosition(page,'script')
  return position?Math.max(Math.abs(position.x-500),Math.abs(position.y-400)):Number.POSITIVE_INFINITY
 },{message:'已保存布局应恢复 script 的坐标'}).toBeLessThanOrEqual(1)
 const spokenPos=await cardFlowPosition(page,'spoken')
 expect(spokenPos).not.toBeNull()
 expect(spokenPos!.x).toBeCloseTo(820,0)
 expect(spokenPos!.y).toBeCloseTo(400,0)
 await expect(canvasOf(page).locator('.board-group-shell')).toHaveCount(1)
 await expect(canvasOf(page).locator('.board-group-shell')).toContainText('剧本创作组')
 await expect(canvasOf(page)).not.toContainText('失效镜头组')

 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok).length,{message:'载入后保存布局应成功'}).toBe(1)
 const saved=server.commands.find(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok)!
 expect(saved.expectedVersion).toBe(saved.stateVersionBefore)
 const layout=saved.payload.layout as CanvasLayout
 expect(validateCanvasLayout(layout,allIds),'保存时应清理失效卡片与无效连线、分组').toBe('')
 expect(layout.positions).toHaveLength(allIds.length)
 expect(layout.positions.some(position=>position.id==='shot:S99')).toBe(false)
 expect(layout.links).toEqual([{source:'script',target:'spoken'}])
 expect(layout.groups).toEqual([{id:'g_ok',name:'剧本创作组',members:['script','spoken']}])
 expect(layout.positions.find(position=>position.id==='script')).toEqual({id:'script',x:500,y:400})
 expect(projectIn(server).creativeCanvas).toEqual(layout)
 expect(server.commands.map(item=>item.type)).toEqual(['SAVE_CREATIVE_CANVAS'])
 expectCanvasServerClean(server)
})

test('保存布局失败：错误可见、未存位置保留且可重试，成功后版本与布局一致',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const allIds=canvasCardIds(projectIn(server))
 server.failCommands.add('SAVE_CREATIVE_CANVAS')
 server.failureMessage='模拟画布保存失败：远端数据库暂不可用'
 const initialFlow=await cardFlowPosition(page,'script')
 expect(initialFlow).not.toBeNull()
 const before=await dragCard(page,'script',140,64)
 expect(before).not.toBeNull()
 const moved=await cardOf(page,'script').boundingBox()
 expect(moved!.x-before!.x).toBeGreaterThan(25)
 expect(moved!.y-before!.y).toBeGreaterThan(12)

 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&!item.ok).length,{message:'失败场景应尝试保存布局并收到错误响应'}).toBe(1)
 const failed=server.commands.find(item=>item.type==='SAVE_CREATIVE_CANVAS'&&!item.ok)!
 expect(failed.status).toBe(503)
 expect(failed.expectedVersion).toBe(failed.stateVersionBefore)
 expect(failed.payload.projectId).toBe(PROJECT_RICH)
 expect(validateCanvasLayout(failed.payload.layout,allIds),'失败请求只是未被接受，提交的布局本身仍应符合合同').toBe('')

 // 错误可见：沿用全局错误提示
 const errorToast=page.locator('.toast.error')
 await expect(errorToast).toBeVisible()
 await expect(errorToast).toContainText('模拟画布保存失败')

 // 服务端未被写入，画布上的未保存位置保留、没有回弹，保存按钮仍可重试
 expect(projectIn(server).creativeCanvas).toBeUndefined()
 expect(server.state.version).toBe(failed.stateVersionBefore)
 const afterFail=await cardOf(page,'script').boundingBox()
 expect(Math.abs(afterFail!.x-moved!.x),'保存失败不应回退未保存的卡片位置').toBeLessThanOrEqual(2)
 expect(Math.abs(afterFail!.y-moved!.y),'保存失败不应回退未保存的卡片位置').toBeLessThanOrEqual(2)
 await expect(buttonOf(page,SAVE_LAYOUT)).toBeEnabled()

 // 重试成功：无需再次拖动，失败前后的版本一致
 server.failCommands.delete('SAVE_CREATIVE_CANVAS')
 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok).length,{message:'重试保存布局应成功'}).toBe(1)
 const retried=server.commands.find(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok)!
 expect(retried.expectedVersion).toBe(failed.stateVersionBefore)
 expect(retried.stateVersionBefore).toBe(failed.stateVersionBefore)
 expect(projectIn(server).creativeCanvas).toBeTruthy()
 expect(validateCanvasLayout(projectIn(server).creativeCanvas,allIds)).toBe('')
 const savedScript=projectIn(server).creativeCanvas!.positions.find(position=>position.id==='script')!
 expect(Math.abs(savedScript.x-initialFlow!.x)+Math.abs(savedScript.y-initialFlow!.y),'重试保存应保存拖动后的坐标').toBeGreaterThan(20)
 expect(server.state.version).toBe(failed.stateVersionBefore+1)
 expect(server.commands.map(item=>`${item.type}:${item.ok}`)).toEqual(['SAVE_CREATIVE_CANVAS:false','SAVE_CREATIVE_CANVAS:true'])
 expectCanvasServerClean(server)
})

test('作品入口：从作品工作区进入 /projects/:id/canvas，固定五卡、多批候选与真实插画齐全且无写入',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const server=await installCanvasRoutes(page,baseURL)
 await page.goto(`/projects/${PROJECT_RICH}`)
 await expect(page.locator('.workspace-page')).toBeVisible()
 await expect(page.locator('.workspace-page')).toContainText(RICH_TITLE)
 await expect.poll(()=>server.agentRunGets,{message:'作品工作区进入前应读取协作运行列表并由 mock 返回空数组'}).toBeGreaterThanOrEqual(1)
 const entry=page.getByRole('link',{name:'创作画布',exact:true})
 await expect(entry, '作品工作区应提供创作画布入口').toBeVisible()
 await expect(entry).toHaveAttribute('href',`/projects/${PROJECT_RICH}/canvas`)
 await entry.click()
 await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_RICH}/canvas$`))
 const canvas=canvasOf(page)
 await expect(canvas).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(cardOf(page,id)).toBeVisible()

 // 由内存作品构造出的 21 张卡：固定五卡 + 2 角色 + 3 镜头 + 2 需求 + 3 批次 + 6 候选
 const richProject=projectIn(server)
 const allIds=canvasCardIds(richProject)
 expect(allIds).toHaveLength(21)
 await expect(canvas.locator('[data-canvas-id]')).toHaveCount(allIds.length)
 for(const id of ['shot:S01','shot:S02','shot:S03','character:char_linxia','character:char_laozhou','need:need_lighthouse','need:need_dawn','batch:batch_night_a','batch:batch_night_b','batch:batch_dawn_a','candidate:cand_harbor','candidate:cand_apricot','candidate:cand_aurora','candidate:cand_sage','candidate:cand_dunes','candidate:cand_dawn']){
  await expect(cardOf(page,id),`应显示卡片 ${id}`).toHaveCount(1)
 }
 // 候选与素材合同：同源合法文件 ID、image/png 元数据、共享 SHA-256 与 fileRef
 expectCandidateAssetsConsistent(server)
 // 入口文案与 B 的卡片实现逐项对照
 await expect(canvas.locator('.project-title')).toHaveText(RICH_TITLE)
 await expect(cardOf(page,'script')).toContainText('完整剧本')
 await expect(cardOf(page,'script')).toContainText('海雾漫过防波堤')
 await expect(cardOf(page,'script')).toContainText('N22 · 3 段 · 3 句对白 · 预计 65 秒')
 await expect(cardOf(page,'spoken')).toContainText('口语稿')
 await expect(cardOf(page,'spoken')).toContainText('N23 · 4 句')
 await expect(cardOf(page,'storyboard')).toContainText('分镜表')
 await expect(cardOf(page,'storyboard')).toContainText('N24 · 3 镜 · 12.8 秒')
 await expect(cardOf(page,'storyboard')).toContainText('2 个关键镜')
 await expect(cardOf(page,'cast')).toContainText('人物选型')
 await expect(cardOf(page,'cast')).toContainText('林夏、老周')
 await expect(cardOf(page,'cast')).toContainText('2 位人物')
 await expect(cardOf(page,'lottery')).toContainText('画面抽卡')
 await expect(cardOf(page,'lottery')).toContainText('2 需求 · 3 批次 · 6 候选')
 await expect(cardOf(page,'lottery')).toContainText('保留 1')
 await expect(cardOf(page,'need:need_lighthouse')).toContainText('雨夜灯塔主视觉')
 await expect(cardOf(page,'need:need_lighthouse')).toContainText('2 个批次 · 5 个候选')
 await expect(cardOf(page,'need:need_lighthouse')).toContainText('N27 主体')
 await expect(cardOf(page,'need:need_lighthouse')).toContainText('分镜 S01')
 await expect(cardOf(page,'batch:batch_night_a')).toContainText('测试图像模型甲')
 await expect(cardOf(page,'batch:batch_night_a')).toContainText('3 个候选')
 await expect(cardOf(page,'batch:batch_night_b')).toContainText('测试图像模型乙')
 await expect(cardOf(page,'batch:batch_night_b')).toContainText('续抽')
 await expect(cardOf(page,'shot:S01')).toContainText('远景')
 await expect(cardOf(page,'shot:S01')).toContainText('4.2 秒')
 await expect(cardOf(page,'shot:S01')).toContainText('关键镜')
 await expect(cardOf(page,'candidate:cand_apricot')).toContainText('暖橙落日·归航灯塔.png')
 await expect(cardOf(page,'candidate:cand_dunes')).toContainText('已淘汰')
 await expect(cardOf(page,'candidate:cand_harbor')).toContainText('已保留')
 await expect(cardOf(page,'character:char_linxia')).toContainText('林夏')
 await expect(cardOf(page,'character:char_laozhou')).toContainText('老周')
 await expect(cardOf(page,'character:char_laozhou')).toContainText('1 视图')

 // 全景下本地 PNG 插画通过测试路由真实加载，候选图片可见且为 480x270 位图
 await fitCanvas(page)
 await waitForAllVisibleStudioImages(canvasOf(page),2)
 const apricotCardImage=cardOf(page,'candidate:cand_apricot').locator('img')
 await expect(apricotCardImage).toBeVisible()
 await expect.poll(()=>apricotCardImage.evaluate(el=>(el as HTMLImageElement).naturalWidth),{message:'候选卡图片应实际加载为位图'}).toBe(480)
 expect(await apricotCardImage.getAttribute('src')).toBe('/api/v1/files/canvas_apricot')
 const images=await canvasImages(canvasOf(page))
 const loaded=images.filter(img=>isFixtureImageSrc(img.src)&&img.complete&&img.width>0)
 expect(loaded.length,'候选插画应真实加载展示').toBeGreaterThanOrEqual(2)
 for(const img of loaded)expect(img.src).toMatch(/^\/api\/v1\/files\/canvas_[a-z0-9-]+$/)
 expect(new Set(loaded.map(img=>img.src)).size).toBeGreaterThanOrEqual(2)
 expect(server.imageGets.length).toBeGreaterThanOrEqual(2)
 expect(server.commands).toEqual([])
 expect(server.mutations).toEqual([])
 expectCanvasServerClean(server)
})

test('候选操作：保留待选候选并写回真实状态，已淘汰候选不可伪造保留或采用',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const assetsBefore=JSON.parse(JSON.stringify(server.state.assets))
 expectCandidateAssetsConsistent(server)

 // 待选候选 cand_apricot：详情显示真实原件与待选状态
 let inspector=await openCard(page,'candidate:cand_apricot')
 await expect(inspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-kind','candidate')
 await expect(inspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref','cand_apricot')
 await expect(inspector).toContainText('暖橙落日·归航灯塔.png')
 await expect(inspector.locator('.vi-section-head .vi-badge')).toHaveText('待选')
 await waitForStudioImages(inspector,1)
 const detailImage=inspector.locator('.vi-detail-stage img')
 await expect(detailImage).toBeVisible()
 await expect.poll(()=>detailImage.evaluate(el=>(el as HTMLImageElement).naturalWidth),{message:'候选详情应显示已加载的本地 PNG 位图'}).toBe(480)
 expect(await detailImage.getAttribute('src')).toBe('/api/v1/files/canvas_apricot')
 const keepButton=buttonOf(inspector,KEEP)
 await expect(keepButton).toBeVisible()
 await expect(keepButton).toBeEnabled()
 await keepButton.click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SET_VISUAL_CANDIDATE_STATUS'&&item.ok).length,{message:'点击「保留」应发出 SET_VISUAL_CANDIDATE_STATUS'}).toBe(1)
 const keepCommand=server.commands.find(item=>item.type==='SET_VISUAL_CANDIDATE_STATUS'&&item.ok)!
 expect(keepCommand.expectedVersion).toBe(keepCommand.stateVersionBefore)
 expect(keepCommand.payload).toMatchObject({projectId:PROJECT_RICH,candidateId:'cand_apricot',status:'KEPT'})
 const savedCandidate=projectIn(server).visualWorkbench!.candidates.find(candidate=>candidate.id==='cand_apricot')!
 expect(savedCandidate.status).toBe('KEPT')
 // 仅改变目标候选状态，其余候选与素材保持原样
 const otherCandidates=projectIn(server).visualWorkbench!.candidates.filter(candidate=>candidate.id!=='cand_apricot')
 expect(otherCandidates.map(candidate=>`${candidate.id}:${candidate.status}`)).toEqual(['cand_harbor:KEPT','cand_aurora:PENDING','cand_sage:PENDING','cand_dunes:REJECTED','cand_dawn:PENDING'])
 expect(projectIn(server).visualWorkbench!.batches).toEqual(visualWorkbench().batches)
 expect(server.state.assets).toEqual(assetsBefore)

 // 界面同步为已保留，卡片也反映真实状态
 await expect(inspector.locator('.vi-section-head .vi-badge')).toHaveText('已保留')
 await expect(buttonOf(inspector,'取消保留')).toBeVisible()
 await expect(cardOf(page,'candidate:cand_apricot')).toContainText('已保留')
 await expect(inspector.getByRole('button',{name:'保留',exact:true})).toHaveCount(0)
 await closeDetails(page)

 // 已淘汰候选 cand_dunes：按钮禁用，不伪装成可保留/可采用
 inspector=await openCard(page,'candidate:cand_dunes')
 await expect(inspector.locator('.vi-section-head .vi-badge')).toHaveText('已淘汰')
 await expect(inspector).toContainText('需先在画面抽卡页恢复后才能保留或采用')
 for(const name of [KEEP,'采用为参考']){
  const control=buttonOf(inspector,name)
  await expect(control,`已淘汰候选的「${name}」应禁用`).toBeVisible()
  await expect(control).toBeDisabled()
 }
 await closeDetails(page)

 // 全程只发出一次候选状态写命令，没有生成、上传或节点完成
 expect(server.commands.map(item=>item.type)).toEqual(['SET_VISUAL_CANDIDATE_STATUS'])
 expect(server.state.version).toBe(keepCommand.stateVersionBefore+1)
 expectCanvasServerClean(server)
})

test('候选对比：同批两张候选并排核对，关闭对比层后选择与详情恢复',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 expectCandidateAssetsConsistent(server)
 const inspector=await openCard(page,'candidate:cand_harbor')
 await expect(inspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref','cand_harbor')
 await waitForStudioImages(inspector,1)

 // 同批候选：cand_harbor 带上 cand_apricot 加入对比
 const addSibling=buttonOf(inspector,'加入对比：暖橙落日·归航灯塔.png')
 await expect(addSibling).toBeVisible()
 await addSibling.click()
 const tray=inspector.locator('.vi-compare-tray')
 await expect(tray).toBeVisible()
 await expect(tray.locator('.vi-compare-chip')).toHaveCount(2)
 await expect(tray).toContainText('雨夜港湾·灯塔主视觉.png')
 await expect(tray).toContainText('暖橙落日·归航灯塔.png')
 await expect(buttonOf(tray,'开始对比（2/2）')).toBeEnabled()
 await buttonOf(tray,'开始对比（2/2）').click()

 // 全屏并排对比层：两张真实候选卡与两张已加载 PNG 位图
 const dialog=page.getByRole('dialog',{name:'候选对比'})
 await expect(dialog).toBeVisible()
 await expect(dialog).toContainText('2 个真实候选并排核对')
 await expect(dialog.locator('.vi-compare-card')).toHaveCount(2)
 await expect(dialog.locator('[data-compare-id="cand_harbor"]')).toBeVisible()
 await expect(dialog.locator('[data-compare-id="cand_apricot"]')).toBeVisible()
 await expect(dialog.locator('[data-compare-id="cand_harbor"] img')).toBeVisible()
 await expect(dialog.locator('[data-compare-id="cand_apricot"] img')).toBeVisible()
 await waitForAllVisibleStudioImages(dialog,2)
 const widths=await dialog.locator('.vi-compare-stage img').evaluateAll(imgs=>imgs.map(img=>(img as HTMLImageElement).naturalWidth))
 expect(widths,'并排对比的两张候选图都应实际加载为 480 宽 PNG').toEqual([480,480])
 const sources=await dialog.locator('.vi-compare-stage img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('src')))
 expect(sources).toEqual(['/api/v1/files/canvas_harbor','/api/v1/files/canvas_apricot'])

 // 关闭对比层：详情、对比栏与两张已选状态保持，可再次打开
 await dialog.getByRole('button',{name:'关闭',exact:true}).click()
 await expect(dialog).toHaveCount(0)
 await expect(inspector).toBeVisible()
 await expect(inspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref','cand_harbor')
 await expect(inspector.locator('.vi-compare-tray')).toBeVisible()
 await expect(inspector.locator('.vi-compare-chip')).toHaveCount(2)
 await expect(buttonOf(inspector,'开始对比（2/2）')).toBeEnabled()
 await expect(inspector.locator('.vi-sibling[aria-pressed="true"]')).toHaveCount(1)
 await expect(inspector.locator('.vi-sibling[aria-pressed="true"]')).toContainText('暖橙落日·归航灯塔.png')

 // 清空对比栏，恢复普通详情
 await buttonOf(inspector.locator('.vi-compare-tray'),'清空').click()
 await expect(inspector.locator('.vi-compare-tray')).toHaveCount(0)
 await expect(inspector.locator('.vi-sibling[aria-pressed="true"]')).toHaveCount(0)
 expect(server.commands).toEqual([])
 expectCanvasServerClean(server)
})

test('手动参考连线：拖动连接点产生参考连线，保存刷新保留，选中后断开并保存移除',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 // 两张位于画布中上部、彼此没有业务连线的相邻卡片，远离四边与工具栏，避免连接时触发自动平移
 const sourceId='storyboard',targetId='cast'
 const sourceHandle=cardOf(page,sourceId).locator('.vue-flow__handle.source')
 const targetHandle=cardOf(page,targetId).locator('.vue-flow__handle.target')
 await expect(sourceHandle).toBeAttached()
 await expect(targetHandle).toBeAttached()
 const sourceBox=await sourceHandle.boundingBox(),targetBox=await targetHandle.boundingBox()
 expect(sourceBox,'源卡片右侧连接点应可见').not.toBeNull()
 expect(targetBox,'目标卡片左侧连接点应可见').not.toBeNull()
 const startX=sourceBox!.x+sourceBox!.width*0.72,startY=sourceBox!.y+sourceBox!.height/2
 const endX=targetBox!.x+targetBox!.width/2,endY=targetBox!.y+targetBox!.height/2
 await page.mouse.move(startX,startY)
 await page.mouse.down()
 await page.mouse.move(startX+4,startY,{steps:3})
 await page.mouse.move(endX,endY,{steps:18})
 await page.mouse.up()
 await settleFrames(page)

 // 拖动手柄产生手动参考连线（edge-reference），布局进入未保存状态
 const manualEdge=canvasOf(page).locator('.vue-flow__edge.edge-reference')
 await expect(manualEdge).toHaveCount(1)
 await expect(manualEdge.locator('.vue-flow__edge-path')).toBeAttached()
 await expect(page.locator('.status-pill.is-dirty')).toContainText('布局有未保存更改')

 // 保存：只把手动参考连线写入 layout.links，且符合统一合同
 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok).length,{message:'保存手动参考连线应成功'}).toBe(1)
 const allIds=canvasCardIds(projectIn(server))
 let saved=server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok)[0]
 expect(saved.expectedVersion).toBe(saved.stateVersionBefore)
 let layout=saved.payload.layout as CanvasLayout
 expect(validateCanvasLayout(layout,allIds),'含参考连线的布局应符合统一合同').toBe('')
 expect(layout.links).toEqual([{source:sourceId,target:targetId}])
 expect(layout.groups).toEqual([])
 expect(projectIn(server).creativeCanvas!.links).toEqual([{source:sourceId,target:targetId}])

 // 刷新后参考连线恢复
 await page.reload()
 await expect(canvasOf(page)).toBeVisible()
 await expect(cardOf(page,sourceId)).toBeVisible()
 await fitCanvas(page)
 const restoredEdge=canvasOf(page).locator('.vue-flow__edge.edge-reference')
 await expect(restoredEdge).toHaveCount(1)
 // 参考连线是 1px SVG 描边且两端被手柄覆盖，直接对同一条参考连线元素触发点击事件以选中它。
 await restoredEdge.locator('.vue-flow__edge-path').dispatchEvent('click',{bubbles:true})
 await settleFrames(page)

 // 选中参考连线后工具栏出现「断开连线」
 const disconnect=buttonOf(page,'断开连线')
 await expect(disconnect).toBeVisible()
 await expect(disconnect).toBeEnabled()
 await disconnect.click()
 await expect(canvasOf(page).locator('.vue-flow__edge.edge-reference')).toHaveCount(0)
 await expect(page.locator('.status-pill.is-dirty')).toContainText('布局有未保存更改')

 // 再次保存：links 清空，断开结果写回服务端
 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok).length,{message:'断开参考连线后保存应成功'}).toBe(2)
 saved=server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok)[1]
 expect(saved.expectedVersion).toBe(saved.stateVersionBefore)
 layout=saved.payload.layout as CanvasLayout
 expect(validateCanvasLayout(layout,allIds),'断开后的布局应符合统一合同').toBe('')
 expect(layout.links).toEqual([])
 expect(projectIn(server).creativeCanvas!.links).toEqual([])
 expect(server.commands.map(item=>`${item.type}:${item.ok}`)).toEqual(['SAVE_CREATIVE_CANVAS:true','SAVE_CREATIVE_CANVAS:true'])
 expectCanvasServerClean(server)
})

test('角色操作：编辑林夏的人物描述并保存递增版本，视图、候选与其他角色不被改写',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const assetsBefore=JSON.parse(JSON.stringify(server.state.assets))
 const inspector=await openCard(page,'character:char_linxia')
 await expect(inspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-kind','character')
 await expect(inspector.locator('.visual-inspector')).toHaveAttribute('data-inspector-ref','char_linxia')
 await expect(inspector).toContainText('林夏')
 const originalDescription='年轻守塔人，二十出头，深蓝雨衣，眼神沉静坚定'
 await expect(inspector).toContainText(originalDescription)
 await expect(inspector).toContainText('版本 1')

 await buttonOf(inspector,'编辑人物').click()
 const dialog=page.getByRole('dialog',{name:'编辑人物'})
 await expect(dialog).toBeVisible()
 await expect(dialog.getByLabel('人物名称')).toHaveValue('林夏')
 const descriptionField=dialog.getByLabel('人物特征与描述')
 await expect(descriptionField).toHaveValue(originalDescription)
 await expect(dialog.getByLabel('正面视图图片')).toHaveValue('cand_apricot')
 await expect(dialog.getByLabel('全身视图图片')).toHaveValue('cand_harbor')
 const newDescription='年轻守塔人，二十出头，墨绿雨衣，眼神沉静坚定（雨夜版）'
 await descriptionField.fill(newDescription)
 await expect(dialog.getByRole('button',{name:'保存人物',exact:true})).toBeEnabled()
 await dialog.getByRole('button',{name:'保存人物',exact:true}).click()
 await expect(dialog).toHaveCount(0)
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_VISUAL_CHARACTER'&&item.ok).length,{message:'保存人物应发出 SAVE_VISUAL_CHARACTER'}).toBe(1)
 const saved=server.commands.find(item=>item.type==='SAVE_VISUAL_CHARACTER'&&item.ok)!
 expect(saved.expectedVersion).toBe(saved.stateVersionBefore)
 expect(saved.payload).toMatchObject({projectId:PROJECT_RICH,id:'char_linxia',name:'林夏',description:newDescription,views:{front:'cand_apricot',fullBody:'cand_harbor'}})

 const characters=projectIn(server).visualWorkbench!.characters as Array<Record<string,any>>
 const updated=characters.find(character=>character.id==='char_linxia')!
 expect(updated.description).toBe(newDescription)
 expect(updated.name).toBe('林夏')
 expect(updated.views).toEqual({front:'cand_apricot',fullBody:'cand_harbor'})
 expect(updated.revision).toBe(2)
 const other=characters.find(character=>character.id==='char_laozhou')!
 expect(other.revision).toBe(1)
 expect(other.description).toBe('退休前的老守塔人，花白短发，旧呢大衣，手背粗糙')
 expect(other.views).toEqual({front:'cand_aurora'})
 expect(projectIn(server).visualWorkbench!.candidates.map(candidate=>`${candidate.id}:${candidate.status}`)).toEqual(['cand_harbor:KEPT','cand_apricot:PENDING','cand_aurora:PENDING','cand_sage:PENDING','cand_dunes:REJECTED','cand_dawn:PENDING'])
 expect(server.state.assets).toEqual(assetsBefore)

 // 侧栏与画布卡片同步显示真实更新后的描述与版本
 await expect(inspector).toContainText(newDescription)
 await expect(inspector).toContainText('版本 2')
 await expect(cardOf(page,'character:char_linxia')).toContainText(newDescription)
 await closeDetails(page)
 expect(server.commands.map(item=>item.type)).toEqual(['SAVE_VISUAL_CHARACTER'])
 expect(server.state.version).toBe(saved.stateVersionBefore+1)
 expectCanvasServerClean(server)
})

test('未保存保护：详情有未保存修改时切换或关闭弹出可见确认，取消保留编辑，放弃后不写入',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 let inspector=await openCard(page,'script')
 const draftAction='尚未保存的灯塔开场（切换保护测试）'
 await inspector.getByLabel('段落动作').first().fill(draftAction)
 await expect(inspector).toContainText('未保存修改')
 await expect(page.locator('.status-group')).toContainText('详情未保存')

 // 点击另一张卡片：被保护弹框拦截，详情与编辑内容保持
 await cardOf(page,'spoken').click()
 const guard=page.getByRole('alertdialog')
 await expect(guard).toBeVisible()
 await expect(guard).toContainText('详情尚未保存')
 await expect(guard).toContainText('当前卡片详情有未保存的修改')
 await guard.getByRole('button',{name:'取消',exact:true}).click()
 await expect(guard).toHaveCount(0)
 await expect(inspector).toContainText('N22')
 await expect(inspector.getByLabel('段落动作').first()).toHaveValue(draftAction)
 await expect(inspector).toContainText('未保存修改')

 // 关闭详情同样受保护；放弃修改后关闭，未写入任何命令
 await buttonOf(inspector,CLOSE_DETAILS).click()
 const closeGuard=page.getByRole('alertdialog')
 await expect(closeGuard).toBeVisible()
 await expect(closeGuard).toContainText('详情尚未保存')
 await closeGuard.getByRole('button',{name:'放弃修改并继续',exact:true}).click()
 await expect(closeGuard).toHaveCount(0)
 await expect(inspectorOf(page)).toHaveCount(0)
 expect(server.commands).toEqual([])
 expect(projectIn(server).nodes.N22.draft).toBe(JSON.stringify(scriptDocument(),null,2))
 expect(server.state.version).toBe(12)

 // 重新打开恢复服务端原稿，未保存内容不会残留
 inspector=await openCard(page,'script')
 await expect(inspector.getByLabel('段落动作').first()).toHaveValue(scriptDocument().segments[0].action)
 await expect(inspector).not.toContainText('未保存修改')
 expectCanvasServerClean(server)
})

test('多选编组、保存刷新保留分组与成员位置',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const allIds=canvasCardIds(projectIn(server))
 const initialFlow=await cardFlowPosition(page,'script')
 expect(initialFlow,'编组前应能读取 script 默认坐标').not.toBeNull()
 await expect(buttonOf(page,GROUP)).toHaveCount(0)

 // 单击选中 script 并打开详情，按住 Control 再点 spoken 加入多选
 await openCard(page,'script')
 await page.keyboard.down('Control')
 await cardOf(page,'spoken').click()
 await page.keyboard.up('Control')
 await expect(page.locator('.canvas-inspector')).toBeVisible()
 await expect(page.locator('.vue-flow__node.selected')).toHaveCount(2)
 for(const id of ['script','spoken']){
  await expect.poll(()=>cardOf(page,id).evaluate(el=>!!el.closest('.vue-flow__node')?.classList.contains('selected')),{message:`卡片 ${id} 应处于多选状态`}).toBe(true)
 }
 await closeDetails(page)

 // 编组按钮出现，点击后生成真实分组背景，布局进入未保存状态
 const groupButton=buttonOf(page,GROUP)
 await expect(groupButton).toBeVisible()
 await expect(groupButton).toBeEnabled()
 await groupButton.click()
 await expect(canvasOf(page).locator('.board-group-shell')).toBeVisible()
 await expect(canvasOf(page).locator('.board-group-shell')).toContainText('编组 1')
 await expect(canvasOf(page).locator('.board-group-shell')).toContainText('2 张')
 await expect(page.locator('.status-pill.is-dirty')).toContainText('布局有未保存更改')

 await buttonOf(page,SAVE_LAYOUT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok).length,{message:'编组后保存布局应成功'}).toBe(1)
 const saved=server.commands.find(item=>item.type==='SAVE_CREATIVE_CANVAS'&&item.ok)!
 expect(saved.expectedVersion).toBe(saved.stateVersionBefore)
 const layout=saved.payload.layout as CanvasLayout
 expect(validateCanvasLayout(layout,allIds),'含分组的布局应符合统一合同').toBe('')
 expect(layout.groups).toHaveLength(1)
 expect(layout.groups[0].name).toBe('编组 1')
 expect([...layout.groups[0].members].sort()).toEqual(['script','spoken'])
 const groupedScript=layout.positions.find(position=>position.id==='script')!
 expect(Math.abs(groupedScript.x-initialFlow!.x)).toBeLessThanOrEqual(1)
 expect(Math.abs(groupedScript.y-initialFlow!.y)).toBeLessThanOrEqual(1)
 expect(projectIn(server).creativeCanvas).toEqual(layout)

 // 刷新后分组与成员位置恢复
 await page.reload()
 await expect(canvasOf(page)).toBeVisible()
 await expect(cardOf(page,'script')).toBeVisible()
 await expect(canvasOf(page).locator('.board-group-shell')).toBeVisible()
 await expect(canvasOf(page).locator('.board-group-shell')).toContainText('编组 1')
 await expect(canvasOf(page).locator('.board-group-shell')).toContainText('2 张')
 const scriptFlow=await cardFlowPosition(page,'script')
 expect(scriptFlow).not.toBeNull()
 expect(Math.abs(scriptFlow!.x-initialFlow!.x),'刷新后编组成员应保持保存坐标').toBeLessThanOrEqual(1)
 expect(Math.abs(scriptFlow!.y-initialFlow!.y),'刷新后编组成员应保持保存坐标').toBeLessThanOrEqual(1)
 expect(server.commands.map(item=>item.type)).toEqual(['SAVE_CREATIVE_CANVAS'])
 expectCanvasServerClean(server)
})

test('整理布局：把移开的卡片重新规整为互不重叠的网格，撤销与重做可往返',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const initial=await cardFlowPosition(page,'script')
 expect(initial).not.toBeNull()
 const beforeDrag=await dragCard(page,'script',150,70)
 expect(beforeDrag).not.toBeNull()
 const moved=await cardFlowPosition(page,'script')
 expect(moved).not.toBeNull()
 expect(Math.abs(moved!.x-initial!.x)+Math.abs(moved!.y-initial!.y),'拖动应改变 script 逻辑坐标').toBeGreaterThan(20)

 await buttonOf(page,TIDY).click()
 await expect.poll(async()=>{
  const position=await cardFlowPosition(page,'script')
  return position?Math.abs(position.x-moved!.x)+Math.abs(position.y-moved!.y):0
 },{message:'整理布局应把移开的卡片重新排布'}).toBeGreaterThan(20)
 const arranged=await cardFlowPosition(page,'script')
 expect(arranged).not.toBeNull()
 const positions=await canvasOf(page).locator('[data-canvas-id]').evaluateAll(cards=>cards.map(card=>{
  const node=card.closest('.vue-flow__node') as HTMLElement|null
  const matrix=node?new DOMMatrixReadOnly(getComputedStyle(node).transform):null
  return {id:card.getAttribute('data-canvas-id')??'',x:matrix?matrix.m41:Number.NaN,y:matrix?matrix.m42:Number.NaN}
 }))
 expect(positions).toHaveLength(21)
 for(const position of positions)expect(Number.isFinite(position.x)&&Number.isFinite(position.y),`卡片 ${position.id} 应有有限坐标`).toBe(true)
 for(let i=0;i<positions.length;i++)for(let j=i+1;j<positions.length;j++){
  const a=positions[i],b=positions[j]
  const overlap=Math.abs(a.x-b.x)<259.5&&Math.abs(a.y-b.y)<195.5
  expect(overlap,`整理布局后卡片 ${a.id} 与 ${b.id} 不应重叠`).toBe(false)
 }

 // 撤销恢复拖动后的布局，重做再次得到整理后的布局
 await buttonOf(page,UNDO).click()
 await expect.poll(async()=>{
  const position=await cardFlowPosition(page,'script')
  return position?Math.max(Math.abs(position.x-moved!.x),Math.abs(position.y-moved!.y)):Number.POSITIVE_INFINITY
 },{message:'撤销整理布局应恢复拖动后的坐标'}).toBeLessThanOrEqual(1)
 await buttonOf(page,REDO).click()
 await expect.poll(async()=>{
  const position=await cardFlowPosition(page,'script')
  return position?Math.max(Math.abs(position.x-arranged!.x),Math.abs(position.y-arranged!.y)):Number.POSITIVE_INFINITY
 },{message:'重做整理布局应恢复整理后的坐标'}).toBeLessThanOrEqual(1)
 expect(server.commands).toEqual([])
 expect(server.state.version).toBe(12)
 expectCanvasServerClean(server)
})

test('剧本与分镜草稿：结构化与纯文本均可保存，未知字段逐项保留且不自动完成节点',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 expect(canvasCardIds(projectIn(server))).toHaveLength(21)

 // N22 结构化分段稿：在分段表单修改动作，未知顶层/段落字段原样保留
 let inspector=await openCard(page,'script')
 await expect(inspector).toContainText('N22')
 await expect(inspector).toContainText('写完整脚本')
 await expect(inspector).toContainText('分段稿')
 const originalScript=scriptDocument()
 const actionField=inspector.getByLabel('段落动作').first()
 await expect(actionField).toHaveValue(originalScript.segments[0].action)
 const newScriptAction='雨后初歇，灯塔光束扫过防波堤，林夏提灯跑上湿滑石阶'
 await actionField.fill(newScriptAction)
 await expect(inspector).toContainText('未保存修改')
 const saveScript=buttonOf(inspector,SAVE_DRAFT)
 await expect(saveScript).toBeEnabled()
 await saveScript.click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N22').length,{message:'保存 N22 草稿应发出 SAVE_NODE'}).toBe(1)
 const save22=server.commands.find(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N22')!
 expect(save22.expectedVersion).toBe(save22.stateVersionBefore)
 expect(save22.payload.projectId).toBe(PROJECT_RICH)
 expect(save22.payload.complete).toBe(false)
 const node22=projectIn(server).nodes.N22
 const savedScript=JSON.parse(node22.draft) as Record<string,any>
 expect(savedScript.segments[0].action).toBe(newScriptAction)
 expect(savedScript.segments[0].id).toBe(originalScript.segments[0].id)
 expect(savedScript.segments[0].heading).toBe(originalScript.segments[0].heading)
 expect(savedScript.segments[0].transition).toBe(originalScript.segments[0].transition)
 expect(savedScript.segments[0].dialogue).toEqual(originalScript.segments[0].dialogue)
 expect(savedScript.segments[0].pace).toBe(originalScript.segments[0].pace)
 expect(savedScript.segments[0].unknownSegmentField).toEqual(originalScript.segments[0].unknownSegmentField)
 expect(savedScript.segments[1]).toEqual(originalScript.segments[1])
 expect(savedScript.segments[2]).toEqual(originalScript.segments[2])
 expect(savedScript.unknownStructuredField).toEqual(originalScript.unknownStructuredField)
 expect(savedScript.narrativeVoice).toBe(originalScript.narrativeVoice)
 expect(savedScript.claims).toEqual(originalScript.claims)
 expect(savedScript.sourceRefs).toEqual(originalScript.sourceRefs)
 expect(savedScript.estimatedDurationMs).toBe(originalScript.estimatedDurationMs)
 expect(node22.status,'保存草稿不应自动完成 N22').toBe('DRAFT')
 expect(node22.output,'保存草稿不应改写正式产物').toBe('')
 expect(node22.revision).toBe(1)
 await expect(inspector).not.toContainText('未保存修改')
 await expect(saveScript).toBeDisabled()
 await expect(inspector.locator('.csi-alert--ok')).toBeVisible()

 // 完整编辑器显示「剧本原文」，其中包含刚保存内容与未知字段原文
 await buttonOf(inspector,'完整编辑器').click()
 const scriptRaw=inspector.getByLabel('剧本原文')
 await expect(scriptRaw).toBeVisible()
 await expect(scriptRaw).toHaveValue(/unknownStructuredField/)
 await expect(scriptRaw).toHaveValue(new RegExp(newScriptAction))
 await buttonOf(inspector,'返回分段编辑').click()
 await closeDetails(page)

 // N23 纯文本台词稿：原文可读，按纯文本保存，未知其它节点字段不受影响
 inspector=await openCard(page,'spoken')
 await expect(inspector).toContainText('N23')
 await expect(inspector).toContainText('口语化与试读')
 const spokenRaw=inspector.getByLabel('台词原文')
 await expect(spokenRaw).toBeVisible()
 await expect(spokenRaw).toHaveValue(spokenText())
 const updatedSpoken=`${spokenText()}\n旁白：灯塔亮了，第一艘渔船驶进港湾。`
 await spokenRaw.fill(updatedSpoken)
 await expect(inspector).toContainText('未保存修改')
 await buttonOf(inspector,SAVE_DRAFT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N23').length,{message:'保存 N23 纯文本草稿应发出 SAVE_NODE'}).toBe(1)
 const save23=server.commands.find(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N23')!
 expect(save23.expectedVersion).toBe(save23.stateVersionBefore)
 expect(save23.payload).toMatchObject({projectId:PROJECT_RICH,nodeId:'N23',text:updatedSpoken,complete:false})
 const node23=projectIn(server).nodes.N23
 expect(node23.draft).toBe(updatedSpoken)
 expect(node23.status).toBe('DRAFT')
 expect(node23.output).toBe('')
 expect(projectIn(server).nodes.N24.draft,'保存 N23 不应改写 N24').toBe(JSON.stringify(storyboardDocument(),null,2))
 await closeDetails(page)

 // N24 分镜：从分镜列表跳到 S01 镜头卡，修改「镜头动作」「景别」后保存草稿
 inspector=await openCard(page,'storyboard')
 await expect(inspector).toContainText('N24')
 await expect(inspector).toContainText('写分镜与素材清单')
 await expect(inspector).toContainText('3 镜')
 await buttonOf(inspector,'打开镜头 S01').click()
 const shotAction=inspector.getByLabel('镜头动作')
 await expect(shotAction).toBeVisible()
 await expect(inspector).toContainText('镜头 S01')
 await expect(inspector).toContainText('第 1 / 3 镜')
 const originalBoard=storyboardDocument()
 await expect(shotAction).toHaveValue(originalBoard.shots[0].action)
 await expect(inspector).toContainText('约 4.2 秒')
 await expect(inspector).not.toContainText('0.004 秒')
 const framing=inspector.getByLabel('景别',{exact:true})
 await expect(framing).toHaveValue('远景')
 const newShotAction='雨夜，灯塔光束急促扫过防波堤，林夏提着马灯快步走上石阶'
 await shotAction.fill(newShotAction)
 await framing.fill('特写')
 await expect(inspector).toContainText('未保存修改')
 await buttonOf(inspector,SAVE_DRAFT).click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N24').length,{message:'保存 N24 分镜草稿应发出 SAVE_NODE'}).toBe(1)
 const save24=server.commands.find(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N24')!
 expect(save24.expectedVersion).toBe(save24.stateVersionBefore)
 expect(save24.payload).toMatchObject({projectId:PROJECT_RICH,nodeId:'N24',complete:false})
 const node24=projectIn(server).nodes.N24
 const savedBoard=JSON.parse(node24.draft) as Record<string,any>
 const savedShots=savedBoard.shots as Record<string,any>[]
 expect(savedShots[0].action).toBe(newShotAction)
 expect(savedShots[0].framing).toBe('特写')
 expect(savedShots[0].id).toBe('S01')
 expect(savedShots[0].durationMs).toBe(originalBoard.shots[0].durationMs)
 expect(savedShots[0].source).toBe(originalBoard.shots[0].source)
 expect(savedShots[0].transition).toBe(originalBoard.shots[0].transition)
 expect(savedShots[0].prompt).toBe(originalBoard.shots[0].prompt)
 expect(savedShots[0].cameraRig).toEqual(originalBoard.shots[0].cameraRig)
 expect(savedShots[0].soundCue).toBe(originalBoard.shots[0].soundCue)
 expect(savedShots[0].dialogue).toEqual(originalBoard.shots[0].dialogue)
 expect(savedShots[0].performance).toEqual(originalBoard.shots[0].performance)
 expect(savedShots[0].productionSpec).toEqual(originalBoard.shots[0].productionSpec)
 expect(savedShots[1]).toEqual(originalBoard.shots[1])
 expect(savedShots[2]).toEqual(originalBoard.shots[2])
 expect(savedBoard.editorialUnknown).toEqual(originalBoard.editorialUnknown)
 expect(savedBoard.title).toBe(originalBoard.title)
 expect(savedBoard.style).toBe(originalBoard.style)
 expect(savedBoard.assetNeeds).toEqual(originalBoard.assetNeeds)
 expect(savedBoard.styleGuideRef).toBe(originalBoard.styleGuideRef)
 expect(savedBoard.animaticRef).toBe(originalBoard.animaticRef)
 expect(savedBoard.hardShotTest).toBe(originalBoard.hardShotTest)
 expect(node24.status,'保存分镜草稿不应自动完成 N24').toBe('DRAFT')
 expect(node24.output,'保存分镜草稿不应改写正式产物').toBe('')
 expect(node24.revision).toBe(1)
 await expect(inspector).not.toContainText('未保存修改')
 await expect(buttonOf(inspector,SAVE_DRAFT)).toBeDisabled()

 // 全程只发生三次草稿保存，未完成节点、未越权拍板、未访问外部
 await closeDetails(page)
 expect(server.commands.map(item=>item.type)).toEqual(['SAVE_NODE','SAVE_NODE','SAVE_NODE'])
 for(const record of server.commands){
  expect(record.ok).toBe(true)
  expect(record.expectedVersion).toBe(record.stateVersionBefore)
 }
 expect(Object.keys(projectIn(server).approvals)).toEqual([])
 const nodeStates=Object.values(projectIn(server).nodes).filter(node=>node.status==='COMPLETED').map(node=>node.status)
 expect(nodeStates.length,'除原有已完成节点外不应新增完成状态').toBe(2)
 expectCanvasServerClean(server)
})

test('空项目：固定五卡可用、动态卡为零，空剧本与空视觉侧栏不报错也不写入',async({page,baseURL})=>{
 test.setTimeout(45_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_EMPTY)
 await fitCanvas(page)
 expect(canvasCardIds(projectIn(server,PROJECT_EMPTY))).toEqual([...FIXED_CARD_IDS])
 const cards=canvasOf(page).locator('[data-canvas-id]')
 await expect(cards).toHaveCount(5)
 for(const prefix of ['shot:','character:','need:','batch:','candidate:'])await expect(canvasOf(page).locator(`[data-canvas-id^="${prefix}"]`)).toHaveCount(0)
 const dynamicCount=await cards.evaluateAll(items=>items.filter(el=>!['script','spoken','storyboard','cast','lottery'].includes(el.getAttribute('data-canvas-id')??'')).length)
 expect(dynamicCount).toBe(0)

 // 空剧本：剧本原文为空，可正常关闭；不会把空白当作已完成
 let inspector=await openCard(page,'script')
 await expect(inspector).toContainText('N22')
 await expect(inspector).toContainText('未开始')
 const emptyRaw=inspector.getByLabel('剧本原文')
 await expect(emptyRaw).toBeVisible()
 await expect(emptyRaw).toHaveValue('')
 await closeDetails(page)

 // 空分镜/抽卡/角色卡：侧栏可打开并显示空态，不抛错不写入
 for(const id of ['storyboard','lottery','cast'] as const){
  inspector=await openCard(page,id)
  await expect(inspector).toBeVisible()
  await expect(inspector.locator('[role="alert"]')).toHaveCount(0)
  await expect(inspector).not.toContainText('未保存修改')
  await closeDetails(page)
 }
 expect(server.commands).toEqual([])
 expect(server.state.version).toBe(12)
 expectCanvasServerClean(server)
})

test('桌面与手机视口 1440/390/320：画布、工具栏与详情侧栏无横向溢出',async({page,baseURL})=>{
 test.setTimeout(90_000)
 const server=await installCanvasRoutes(page,baseURL)
 const viewports=[
  {id:'desktop-1440',width:1440,height:900},
  {id:'mobile-390',width:390,height:844},
  {id:'mobile-320',width:320,height:720},
 ]
 for(const viewport of viewports){
  await page.setViewportSize({width:viewport.width,height:viewport.height})
  await page.goto(`/projects/${PROJECT_RICH}/canvas`)
  await expect(canvasOf(page)).toBeVisible()
  await expect(cardOf(page,'script')).toBeVisible()
  await expect(cardOf(page,'candidate:cand_harbor')).toHaveCount(1)
  await fitCanvas(page)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 画布全景`)

  // 工具栏在窄屏仍可操作且不撑破视口（「编组」按选中状态出现，另见编组用例）
  for(const name of [SAVE_LAYOUT,UNDO,REDO,FIT,TIDY]){
   const control=buttonOf(page,name)
   await expect(control,`${viewport.id} 应显示「${name}」按钮`).toBeVisible()
   const box=await control.boundingBox()
   expect(box,`${viewport.id}「${name}」应有可见区域`).not.toBeNull()
   expect(box!.x,`${viewport.id}「${name}」不应超出左边界`).toBeGreaterThanOrEqual(-1)
   expect(box!.x+box!.width,`${viewport.id}「${name}」不应超出右边界`).toBeLessThanOrEqual(viewport.width+1)
  }

  // 打开剧本详情（字段最多、最容易撑破窄屏），检查页面与侧栏均无横向溢出
  let inspector=await openCard(page,'script')
  await expect(inspector.getByLabel('段落动作').first()).toBeVisible()
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 剧本详情`)
  await closeDetails(page)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 关闭详情后`)

  // 打开带图候选详情，再次核对无横向溢出
  inspector=await openCard(page,'candidate:cand_apricot')
  await expect(inspector).toBeVisible()
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 候选详情`)
  await closeDetails(page)
 }
 expect(server.commands).toEqual([])
 expectCanvasServerClean(server)
})

test('可选截图：首屏默认视口、1440x900 全景/详情/对比、空项目与 390/320 手机视口',async({page,baseURL})=>{
 test.setTimeout(120_000)
 if(SHOT_ROOT)console.log('创作画布截图临时目录：'+SHOT_ROOT)
 const server=await installCanvasRoutes(page,baseURL)

 // 1440x900 首次打开默认视口（未点击适应画布）
 await page.setViewportSize({width:1440,height:900})
 await page.goto(`/projects/${PROJECT_RICH}/canvas`)
 await expect(canvasOf(page)).toBeVisible()
 for(const id of FIXED_CARD_IDS)await expect(cardOf(page,id)).toBeVisible()
 await waitForDefaultView(page)
 // 浏览器对缩放后的 SVG 视口取整可能使相交比例略低于 1；严格四边几何判断仍在 waitForDefaultView 内保留。
 await expect(cardOf(page,'script')).toBeInViewport({ratio:0.99999})
 await waitForVisibleImagesIfAny(canvasOf(page))
 await captureShot(page,'creative-canvas-1440x900-first-open')

 // 1440x900 有素材全景
 await fitCanvas(page)
 await waitForAllVisibleStudioImages(canvasOf(page),2)
 await captureShot(page,'creative-canvas-1440x900-panorama')

 // 1440x900 选中详情：候选卡（本地 PNG 候选与保留操作）
 let inspector=await openCard(page,'candidate:cand_apricot')
 await expect(inspector).toBeVisible()
 await waitForStudioImages(inspector,1)
 await expect(inspector.locator('.vi-detail-stage img')).toBeVisible()
 await waitForInViewportImages(page.locator('body'),1)
 await captureShot(page,'creative-canvas-1440x900-detail-candidate')
 await closeDetails(page)

 // 1440x900 候选并排对比视图（保留对比层截图）
 inspector=await openCard(page,'candidate:cand_harbor')
 await expect(inspector).toBeVisible()
 await waitForStudioImages(inspector,1)
 await buttonOf(inspector,'加入对比：暖橙落日·归航灯塔.png').click()
 await expect(inspector.locator('.vi-compare-chip')).toHaveCount(2)
 await buttonOf(inspector.locator('.vi-compare-tray'),'开始对比（2/2）').click()
 const compareDialog=page.getByRole('dialog',{name:'候选对比'})
 await expect(compareDialog).toBeVisible()
 await expect(compareDialog.locator('.vi-compare-card')).toHaveCount(2)
 await waitForAllVisibleStudioImages(compareDialog,2)
 await captureShot(page,'creative-canvas-1440x900-compare')
 await compareDialog.getByRole('button',{name:'关闭',exact:true}).click()
 await expect(compareDialog).toHaveCount(0)
 await closeDetails(page)

 // 1440x900 选中详情：分镜 S01 镜头
 inspector=await openCard(page,'shot:S01')
 await expect(inspector.getByLabel('镜头动作')).toBeVisible()
 await captureShot(page,'creative-canvas-1440x900-detail-shot')
 await closeDetails(page)

 // 1440x900 空项目
 await page.goto(`/projects/${PROJECT_EMPTY}/canvas`)
 await expect(canvasOf(page)).toBeVisible()
 await expect(cardOf(page,'script')).toBeVisible()
 await fitCanvas(page)
 await captureShot(page,'creative-canvas-1440x900-empty')

 // 手机 390/320：首次打开默认视口、适应画布全景、剧本详情
 for(const viewport of [{id:'390x844',width:390,height:844},{id:'320x720',width:320,height:720}]){
  await page.setViewportSize({width:viewport.width,height:viewport.height})
  await page.goto(`/projects/${PROJECT_RICH}/canvas`)
  await expect(canvasOf(page)).toBeVisible()
  await expect(cardOf(page,'script')).toBeVisible()
  await waitForDefaultView(page)
  // 窄屏默认视口聚焦剧本卡；检查剧本卡完整可见，视口内如有图片则等待实际加载，不强制候选图进入首屏。
  // 浏览器对缩放后的 SVG 视口取整可能使相交比例略低于 1；严格四边几何判断仍在 waitForDefaultView 内保留。
  await expect(cardOf(page,'script')).toBeInViewport({ratio:0.99999})
  await waitForVisibleImagesIfAny(canvasOf(page))
  await captureShot(page,`creative-canvas-${viewport.id}-first-open`)
  await fitCanvas(page)
  await waitForAllVisibleStudioImages(canvasOf(page),1)
  await captureShot(page,`creative-canvas-${viewport.id}-mobile`)
  const mobileInspector=await openCard(page,'script')
  await expect(mobileInspector.getByLabel('段落动作').first()).toBeVisible()
  await captureShot(page,`creative-canvas-${viewport.id}-mobile-detail`)
  await closeDetails(page)
 }
 expectCanvasServerClean(server)
})

test('镜头照片预览：S01 画布卡、分镜列表与详情加载同一真实图片，放大原图可关闭且不产生写入',async({page,baseURL})=>{
 test.setTimeout(60_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const harborAsset=server.state.assets.find(asset=>asset.id==='asset_canvas_harbor')!
 expect(harborAsset.fileRef).toBe('/api/v1/files/canvas_harbor')
 const expectedSrc=harborAsset.fileRef

 // S01 镜头画布卡：真实本地 PNG 预览已加载
 await expectRealImageLoaded(cardOf(page,'shot:S01'),'S01 镜头画布卡',expectedSrc)

 // 分镜列表：S01 缩略图加载同一 src，S02 无图明确显示待配图
 let inspector=await openCard(page,'storyboard')
 const thumbS01=shotThumb(page,'S01')
 await expect(thumbS01).toBeVisible()
 await expectRealImageLoaded(thumbS01,'S01 分镜缩略图',expectedSrc)
 const thumbS02=shotThumb(page,'S02')
 await expect(thumbS02).toBeVisible()
 await expect(thumbS02).toContainText('待配图')
 expect(await loadedPreviewImages(thumbS02),'无图的 S02 缩略图不得显示任何图片或借用他图').toEqual([])

 // 单镜头详情：S01 预览与卡片/列表同一 src，实际加载成功
 await buttonOf(inspector,'打开镜头 S01').click()
 const preview=shotPreview(page,'S01')
 await expect(preview).toBeVisible()
 await expectRealImageLoaded(preview,'S01 镜头详情预览',expectedSrc)
 expect(await preview.getAttribute('data-shot-preview')).toBe('S01')

 // 放大画面：弹出“镜头画面”对话框显示原图，关闭后详情与预览保持
 await buttonOf(inspector,'放大画面').first().click()
 const zoom=page.getByRole('dialog',{name:'镜头画面'})
 await expect(zoom).toBeVisible()
 await expectRealImageLoaded(zoom,'镜头画面放大原图',expectedSrc)
 await expectPrimaryVisibleInViewport(zoom.locator('img').first(),'放大画面原图')
 await closeShotDialog(page,zoom)
 await expect(zoom).not.toBeVisible()
 await expect(preview).toBeVisible()
 await expectRealImageLoaded(preview,'关闭放大后 S01 详情预览',expectedSrc)

 // 同镜多幅画面：下一幅切到同镜另一张已加载的真实图片，上一幅恢复封面，仅切换查看不改草稿
 const otherShotSources=['/api/v1/files/canvas_apricot','/api/v1/files/canvas_aurora','/api/v1/files/canvas_sage']
 await buttonOf(inspector,'下一幅画面').click()
 await expect.poll(()=>preview.locator('img').first().getAttribute('src'),{message:'下一幅画面应切换到同镜另一张图片'}).not.toBe(expectedSrc)
 const nextSrc=await preview.locator('img').first().getAttribute('src')
 expect(otherShotSources,'下一幅画面应来自同一镜头的合法预览来源').toContain(nextSrc)
 await expect.poll(()=>preview.locator('img').first().evaluate(img=>(img as HTMLImageElement).naturalWidth),{message:'切换后的下一幅画面应实际加载成功'}).toBeGreaterThan(0)
 await buttonOf(inspector,'上一幅画面').click()
 await expectRealImageLoaded(preview,'上一幅画面应恢复 S01 封面',expectedSrc)
 expect(server.commands).toEqual([])
 expect(server.state.version).toBe(12)
 expect(projectIn(server).nodes.N24.draft).toBe(JSON.stringify(storyboardDocument(),null,2))
 expectCanvasServerClean(server)
})

test('S02 选择本作照片：未保存不写，保存仅 SAVE_NODE complete:false 并保留未知字段，刷新恢复后可移除',async({page,baseURL})=>{
 test.setTimeout(90_000)
 const {server}=await openCanvas(page,baseURL,PROJECT_RICH)
 await fitCanvas(page)
 const originalBoard=storyboardDocument()
 const originalDraft=JSON.stringify(originalBoard,null,2)
 const assetsBefore=JSON.parse(JSON.stringify(server.state.assets))
 const visualBefore=JSON.parse(JSON.stringify(projectIn(server).visualWorkbench))

 // 初始 S02 无图：详情与列表都明确显示待配图
 let inspector=await openCard(page,'shot:S02')
 await expect(inspector).toContainText('镜头 S02')
 let preview=shotPreview(page,'S02')
 await expect(preview).toBeVisible()
 await expect(preview).toContainText('待配图')
 expect(await loadedPreviewImages(preview),'S02 初始不得显示任何图片').toEqual([])
 await expect(buttonOf(inspector,'移除指定照片')).toHaveCount(0)
 await closeDetails(page)
 inspector=await openCard(page,'storyboard')
 const thumbS02=shotThumb(page,'S02')
 await expect(thumbS02).toContainText('待配图')
 expect(await loadedPreviewImages(thumbS02),'S02 列表缩略图初始不得显示任何图片').toEqual([])
 await buttonOf(inspector,'打开镜头 S02').click()
 preview=shotPreview(page,'S02')
 await expect(preview).toBeVisible()

 // 打开“选择照片”，点击本作合法图片按钮即选中并关闭，仅修改当前草稿
 await buttonOf(inspector,'选择照片').click()
 const picker=page.getByRole('dialog',{name:'选择照片'})
 await expect(picker).toBeVisible()
 const apricotButton=picker.locator('[data-shot-asset="asset_canvas_apricot"]')
 await expect(apricotButton).toBeVisible()
 await apricotButton.click()
 await expect(picker).not.toBeVisible()
 await expectRealImageLoaded(preview,'S02 选中照片后的详情预览','/api/v1/files/canvas_apricot')
 await expect(buttonOf(inspector,'移除指定照片')).toBeVisible()
 await expect(inspector).toContainText('未保存修改')
 // 未保存前不写：无命令、版本与草稿均未变化
 expect(server.commands).toEqual([])
 expect(server.state.version).toBe(12)
 expect(projectIn(server).nodes.N24.draft).toBe(originalDraft)

 // 保存草稿：仅 SAVE_NODE complete:false，写入 previewAssetId 且未知字段完整保留
 await buttonOf(inspector,'保存草稿').click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N24').length,{message:'保存 S02 指定照片应发出 SAVE_NODE'}).toBe(1)
 expect(server.commands.map(item=>item.type),'保存审片照片只允许原 SAVE_NODE 草稿命令').toEqual(['SAVE_NODE'])
 const save1=server.commands[0]
 expect(save1.expectedVersion).toBe(save1.stateVersionBefore)
 expect(save1.payload).toMatchObject({projectId:PROJECT_RICH,nodeId:'N24',complete:false})
 const node24=projectIn(server).nodes.N24
 const savedAdd=JSON.parse(node24.draft) as Record<string,any>
 const expectedAdd=storyboardDocument() as Record<string,any>
 expectedAdd.shots[1].previewAssetId='asset_canvas_apricot'
 expect(savedAdd).toEqual(expectedAdd)
 expect(savedAdd.shots[1].unknownShotField).toEqual(originalBoard.shots[1].unknownShotField)
 expect(savedAdd.shots[0].cameraRig).toEqual(originalBoard.shots[0].cameraRig)
 expect(savedAdd.editorialUnknown).toEqual(originalBoard.editorialUnknown)
 expect(node24.status,'保存审片照片不得自动完成节点').toBe('DRAFT')
 expect(node24.output,'保存审片照片不得改写正式产物').toBe('')
 expect(node24.revision).toBe(1)
 expect(projectIn(server).approvals).toEqual({})
 expect(projectIn(server).visualWorkbench).toEqual(visualBefore)
 expect(projectIn(server).creativeCanvas).toBeUndefined()
 expect(server.state.assets).toEqual(assetsBefore)

 // 刷新：画布卡、分镜缩略图与镜头详情恢复同一张指定照片
 await page.reload()
 await expect(canvasOf(page)).toBeVisible()
 await fitCanvas(page)
 await expectRealImageLoaded(cardOf(page,'shot:S02'),'刷新后 S02 镜头画布卡','/api/v1/files/canvas_apricot')
 inspector=await openCard(page,'storyboard')
 const refreshedThumb=shotThumb(page,'S02')
 await expect(refreshedThumb).toBeVisible()
 await expectRealImageLoaded(refreshedThumb,'刷新后 S02 分镜缩略图','/api/v1/files/canvas_apricot')
 await buttonOf(inspector,'打开镜头 S02').click()
 const refreshedPreview=shotPreview(page,'S02')
 await expect(refreshedPreview).toBeVisible()
 await expectRealImageLoaded(refreshedPreview,'刷新后 S02 详情预览','/api/v1/files/canvas_apricot')

 // 移除指定照片：先只改草稿不写服务端
 await buttonOf(inspector,'移除指定照片').click()
 const removedPreview=shotPreview(page,'S02')
 await expect(removedPreview).toContainText('待配图')
 expect(await loadedPreviewImages(removedPreview),'移除后不得继续显示指定照片或其他图片').toEqual([])
 await expect(buttonOf(inspector,'移除指定照片')).toHaveCount(0)
 expect(server.commands.length).toBe(1)
 expect(server.state.version).toBe(13)

 // 保存草稿：删除 previewAssetId 键，恢复原稿并保留未知字段
 await buttonOf(inspector,'保存草稿').click()
 await expect.poll(()=>server.commands.filter(item=>item.type==='SAVE_NODE'&&item.ok&&item.payload.nodeId==='N24').length,{message:'保存移除指定照片应发出 SAVE_NODE'}).toBe(2)
 const save2=server.commands[1]
 expect(save2.expectedVersion).toBe(save2.stateVersionBefore)
 expect(save2.payload).toMatchObject({projectId:PROJECT_RICH,nodeId:'N24',complete:false})
 const node24After=projectIn(server).nodes.N24
 const savedRemove=JSON.parse(node24After.draft) as Record<string,any>
 expect(savedRemove).toEqual(originalBoard)
 expect(savedRemove.shots[1]).not.toHaveProperty('previewAssetId')
 expect(node24After.status).toBe('DRAFT')
 expect(node24After.output).toBe('')
 expect(node24After.revision).toBe(1)
 expect(projectIn(server).visualWorkbench).toEqual(visualBefore)
 expect(server.state.assets).toEqual(assetsBefore)

 // 再次刷新确认 S02 回到待配图
 await page.reload()
 await expect(canvasOf(page)).toBeVisible()
 await fitCanvas(page)
 inspector=await openCard(page,'shot:S02')
 const finalPreview=shotPreview(page,'S02')
 await expect(finalPreview).toContainText('待配图')
 expect(await loadedPreviewImages(finalPreview),'移除并刷新后 S02 不得显示任何图片').toEqual([])
 expect(server.commands.map(item=>`${item.type}:${item.payload.complete}`)).toEqual(['SAVE_NODE:false','SAVE_NODE:false'])
 expectCanvasServerClean(server)
})

test('镜头照片越权与读取失败：不显示错图或借用他图，选择器只列本作合法图片',async({page,baseURL})=>{
 test.setTimeout(90_000)
 const server=await installCanvasRoutes(page,baseURL)
 const dunes=STUDIO_IMAGES.find(item=>item.key==='dunes')!
 server.state.assets.push(
  {id:'asset_foreign_photo',name:'别的作品照片.png',type:'image/png',size:dunes.bytes.length,source:'本地测试插画',fileRef:'/api/v1/files/canvas_dunes',projectId:PROJECT_EMPTY,createdAt:'2026-02-14T08:00:00.000Z',sha256:dunes.sha256},
  {id:'asset_rich_audio',name:'旁白音轨.wav',type:'audio/wav',size:4096,source:'本地测试插画',fileRef:'/api/v1/files/canvas_audio',projectId:PROJECT_RICH,createdAt:'2026-02-14T08:00:00.000Z',sha256:'b2'.repeat(32)},
  {id:'asset_rich_remote',name:'外链照片.png',type:'image/png',size:4096,source:'本地测试插画',fileRef:'https://evil.example/photo.png',projectId:PROJECT_RICH,createdAt:'2026-02-14T08:00:00.000Z',sha256:'b3'.repeat(32)},
 )
 const draftWithPreview=(assetId:string)=>{
  const doc=storyboardDocument() as Record<string,any>
  doc.shots[1].previewAssetId=assetId
  return JSON.stringify(doc,null,2)
 }

 // 越权引用别的作品图片：S02 列表与详情都不得显示任何图片，只能待配图
 projectIn(server).nodes.N24.draft=draftWithPreview('asset_foreign_photo')
 await page.goto(`/projects/${PROJECT_RICH}/canvas`)
 await expect(canvasOf(page)).toBeVisible()
 await fitCanvas(page)
 let inspector=await openCard(page,'storyboard')
 let thumb=shotThumb(page,'S02')
 await expect(thumb).toContainText('待配图')
 expect(await loadedPreviewImages(thumb),'越权素材不得出现在 S02 分镜缩略图').toEqual([])
 await buttonOf(inspector,'打开镜头 S02').click()
 let preview=shotPreview(page,'S02')
 await expect(preview).toBeVisible()
 await expect(preview).toContainText('待配图')
 expect(await loadedPreviewImages(preview),'越权素材不得出现在 S02 详情预览').toEqual([])
 await expect(buttonOf(inspector,'移除指定照片')).toHaveCount(0)
 // 选择照片对话框只列出本作合法图片，不提供跨作品/音频/外链素材
 await buttonOf(inspector,'选择照片').click()
 let picker=page.getByRole('dialog',{name:'选择照片'})
 await expect(picker).toBeVisible()
 for(const forbidden of ['asset_foreign_photo','asset_rich_audio','asset_rich_remote']){
  await expect(picker.locator(`[data-shot-asset="${forbidden}"]`),`选择照片不应提供非法素材 ${forbidden}`).toHaveCount(0)
 }
 for(const allowed of ['asset_canvas_harbor','asset_canvas_apricot','asset_canvas_sage','asset_canvas_aurora']){
  await expect(picker.locator(`[data-shot-asset="${allowed}"]`),`选择照片应提供本作合法图片 ${allowed}`).toHaveCount(1)
 }
 await closeShotDialog(page,picker)

 // 非图片素材与外链素材同样不得显示成照片
 for(const invalid of ['asset_rich_audio','asset_rich_remote']){
  projectIn(server).nodes.N24.draft=draftWithPreview(invalid)
  await page.reload()
  await expect(canvasOf(page)).toBeVisible()
  await fitCanvas(page)
  inspector=await openCard(page,'shot:S02')
  preview=shotPreview(page,'S02')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('待配图')
  expect(await loadedPreviewImages(preview),`${invalid} 不得显示为已加载图片`).toEqual([])
  expect(await preview.locator('img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('src')??''))).not.toContain('https://evil.example/photo.png')
  await closeDetails(page)
 }

 // 本作合法素材但原件读取失败：不显示错图、不借用 S01 的图片，只给出可见替代提示
 projectIn(server).nodes.N24.draft=draftWithPreview('asset_canvas_sage')
 const failureSrc='/api/v1/files/canvas_sage'
 server.failImages.add(failureSrc)
 const failsBefore=server.imageFails
 await page.reload()
 await expect(canvasOf(page)).toBeVisible()
 await fitCanvas(page)
 await expectRealImageLoaded(cardOf(page,'shot:S01'),'读取失败场景下 S01 画布卡仍应显示自己的主视觉','/api/v1/files/canvas_harbor')
 inspector=await openCard(page,'shot:S02')
 preview=shotPreview(page,'S02')
 await expect(preview).toBeVisible()
 await expect.poll(()=>server.imageFails,{message:'应尝试读取 S02 指定照片并收到失败响应'}).toBeGreaterThan(failsBefore)
 await expect(preview).toContainText(/原件加载失败|原件地址不可用|无法读取|不可预览/)
 expect(await loadedPreviewImages(preview),'原件读取失败时不得显示任何已加载图片或错图').toEqual([])
 const failedSources=await preview.locator('img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('src')??''))
 expect(failedSources,'失败时不得借用 S01 的 harbor 图片').not.toContain('/api/v1/files/canvas_harbor')
 // 分镜列表缩略图同样不得显示错图
 await closeDetails(page)
 inspector=await openCard(page,'storyboard')
 thumb=shotThumb(page,'S02')
 await expect(thumb).toContainText(/待配图|无法|失败|不可预览|不可用|读取/)
 expect(await loadedPreviewImages(thumb),'原件读取失败时列表缩略图不得显示已加载错图').toEqual([])
 expect(await thumb.locator('img').evaluateAll(imgs=>imgs.map(img=>img.getAttribute('src')??''))).not.toContain('/api/v1/files/canvas_harbor')

 // 读取失败的原件在选择照片弹层中必须显示“加载失败”且禁用，正常照片仍可选；关闭不产生写入
 await closeDetails(page)
 inspector=await openCard(page,'shot:S02')
 await buttonOf(inspector,'选择照片').click()
 picker=page.getByRole('dialog',{name:'选择照片'})
 await expect(picker).toBeVisible()
 const failedOption=picker.locator('[data-shot-asset="asset_canvas_sage"]')
 await expect(failedOption).toBeVisible()
 await expect(failedOption).toContainText('加载失败')
 await expect(failedOption).toBeDisabled()
 const normalOption=picker.locator('[data-shot-asset="asset_canvas_apricot"]')
 await expect(normalOption).toBeVisible()
 await expect(normalOption).toBeEnabled()
 await expect(normalOption).not.toContainText('加载失败')
 await closeShotDialog(page,picker)
 await expect(picker).not.toBeVisible()
 expect(server.commands).toEqual([])
 expect(server.state.version).toBe(12)
 expect(projectIn(server).nodes.N24.draft).toBe(draftWithPreview('asset_canvas_sage'))
 expect(projectIn(server).creativeCanvas).toBeUndefined()
 expect(projectIn(server).approvals).toEqual({})
 expectCanvasServerClean(server)
})

test('镜头照片视口与截图：1440/390/320 无横向溢出，可选输出 shot-list/shot-detail/shot-zoom/shot-picker/shot-mobile',async({page,baseURL})=>{
 test.setTimeout(120_000)
 if(SHOT_ROOT)console.log('镜头照片截图临时目录：'+SHOT_ROOT)
 const server=await installCanvasRoutes(page,baseURL)
 const harborSrc='/api/v1/files/canvas_harbor'

 // 桌面 1440x900：列表、详情、放大画面截图
 await page.setViewportSize({width:1440,height:900})
 await page.goto(`/projects/${PROJECT_RICH}/canvas`)
 await expect(canvasOf(page)).toBeVisible()
 await fitCanvas(page)
 expectNoOverflowReport(await measureLayout(page),'1440 镜头画布')
 let inspector=await openCard(page,'storyboard')
 const thumbS01=shotThumb(page,'S01')
 await expect(thumbS01).toBeVisible()
 await thumbS01.scrollIntoViewIfNeeded()
 await expectRealImageLoaded(thumbS01,'1440 分镜 S01 缩略图',harborSrc)
 await expect(shotThumb(page,'S02')).toContainText('待配图')
 await expect(inspector.locator('.csb-list')).toBeVisible()
 await expectPrimaryVisibleInViewport(thumbS01,'1440 分镜 S01 缩略图')
 expectNoOverflowReport(await measureLayout(page),'1440 分镜列表照片')
 await expectNoPageOverflow(page,'1440 分镜列表照片')
 await captureShot(page,'shot-list')

 await buttonOf(inspector,'打开镜头 S01').click()
 let preview=shotPreview(page,'S01')
 await expect(preview).toBeVisible()
 await expectRealImageLoaded(preview,'1440 镜头 S01 详情预览',harborSrc)
 await expectPrimaryVisibleInViewport(preview,'1440 镜头 S01 详情预览')
 expectNoOverflowReport(await measureLayout(page),'1440 镜头 S01 详情')
 await expectNoPageOverflow(page,'1440 镜头 S01 详情')
 await captureShot(page,'shot-detail')

 await buttonOf(inspector,'放大画面').first().click()
 let zoom=page.getByRole('dialog',{name:'镜头画面'})
 await expect(zoom).toBeVisible()
 await expectRealImageLoaded(zoom,'1440 放大画面原图',harborSrc)
 await expectPrimaryVisibleInViewport(zoom.locator('img').first(),'1440 放大画面原图')
 await expectDialogFitsViewport(zoom,'1440 放大画面')
 await captureShot(page,'shot-zoom')
 await closeShotDialog(page,zoom)
 await closeDetails(page)

 // 1440 选择照片弹层正常态：全部合法照片加载完成且可选择，截图保留
 await fitCanvas(page)
 inspector=await openCard(page,'shot:S02')
 await expect(shotPreview(page,'S02')).toContainText('待配图')
 await buttonOf(inspector,'选择照片').click()
 let desktopPicker=page.getByRole('dialog',{name:'选择照片'})
 await expect(desktopPicker).toBeVisible()
 await expect(desktopPicker.locator('[data-shot-asset]')).toHaveCount(4)
 await expect.poll(()=>desktopPicker.locator('[data-shot-asset]:not([disabled])').count(),{message:'选择照片正常态下 4 张本作照片应全部加载完成并可选择'}).toBe(4)
 const assetGrid=desktopPicker.locator('.csh-asset-grid')
 await expect(assetGrid).toBeVisible()
 await expectPrimaryVisibleInViewport(assetGrid,'1440 选择照片网格')
 await expectDialogFitsViewport(desktopPicker,'1440 选择照片')
 await captureShot(page,'shot-picker')
 await closeShotDialog(page,desktopPicker)
 await expect(desktopPicker).not.toBeVisible()
 await closeDetails(page)

 // 390/844 与 320/720：列表、详情、放大、选择照片对话框均无横向溢出；390 输出 shot-mobile.png
 for(const viewport of [{id:'390x844',width:390,height:844},{id:'320x720',width:320,height:720}]){
  await page.setViewportSize({width:viewport.width,height:viewport.height})
  await page.goto(`/projects/${PROJECT_RICH}/canvas`)
  await expect(canvasOf(page)).toBeVisible()
  await fitCanvas(page)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 镜头画布`)

  inspector=await openCard(page,'storyboard')
  const thumb=shotThumb(page,'S01')
  await expect(thumb).toBeVisible()
  await thumb.scrollIntoViewIfNeeded()
  await expectRealImageLoaded(thumb,`${viewport.id} 分镜 S01 缩略图`,harborSrc)
  await expect(shotThumb(page,'S02')).toContainText('待配图')
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 分镜列表照片`)
  await expectNoPageOverflow(page,`${viewport.id} 分镜列表照片`)

  await buttonOf(inspector,'打开镜头 S01').click()
  preview=shotPreview(page,'S01')
  await expect(preview).toBeVisible()
  await expectRealImageLoaded(preview,`${viewport.id} 镜头 S01 详情预览`,harborSrc)
  await expectPrimaryVisibleInViewport(preview,`${viewport.id} 镜头 S01 详情预览`)
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 镜头 S01 详情`)
  await expectNoPageOverflow(page,`${viewport.id} 镜头 S01 详情`)
  if(viewport.id==='390x844'){
   await expect(inspectorOf(page)).toBeVisible()
   await expect(inspectorOf(page).locator('.inspector-body')).toBeVisible()
   await captureShot(page,'shot-mobile')
  }

  await buttonOf(inspector,'放大画面').first().click()
  zoom=page.getByRole('dialog',{name:'镜头画面'})
  await expect(zoom).toBeVisible()
  await expectRealImageLoaded(zoom,`${viewport.id} 放大画面原图`,harborSrc)
  await expectDialogFitsViewport(zoom,`${viewport.id} 放大画面`)
 await closeShotDialog(page,zoom)
 await expect(zoom).not.toBeVisible()
 await closeDetails(page)
 await fitCanvas(page)

 inspector=await openCard(page,'shot:S02')
 const pending=shotPreview(page,'S02')
  await expect(pending).toBeVisible()
  await expect(pending).toContainText('待配图')
  expectNoOverflowReport(await measureLayout(page),`${viewport.id} 镜头 S02 待配图详情`)
  await expectNoPageOverflow(page,`${viewport.id} 镜头 S02 待配图详情`)
  await buttonOf(inspector,'选择照片').click()
  const picker=page.getByRole('dialog',{name:'选择照片'})
  await expect(picker).toBeVisible()
  await expect(picker.locator('[data-shot-asset="asset_canvas_apricot"]')).toBeVisible()
  await expectDialogFitsViewport(picker,`${viewport.id} 选择照片`)
  await closeShotDialog(page,picker)
  await expect(picker).not.toBeVisible()
  await closeDetails(page)
 }

 expect(server.commands).toEqual([])
 expect(server.state.version).toBe(12)
 expectCanvasServerClean(server)
})
