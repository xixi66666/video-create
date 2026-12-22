import {test,expect,type Locator,type Page} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {FIXED_TIMESTAMP,PROJECT_EMPTY,PROJECT_RICH,createCanvasWorkspace} from './support/canvas-fixtures'
import {coverWebmBytes} from './support/cover-media'

/**
 * 预演帧（N24.animaticRef）浏览器回归与只读实作验收。
 * 本地用例：以同目录 canvas-fixtures 的作品结构构造「无候选 + N24.animaticRef」场景，
 * 由 page.route 在内存返回真实本地 WebM（cover-media 双色短片）并阻止一切外部请求和写入。
 * 只读实作用例默认跳过，仅当环境变量 CANVAS_READONLY_PROJECT 指定作品 ID 时由总控运行；
 * 本文件不会打印工作区原文或导出原始数据，只读取目标作品并在内存中构造最小工作区。
 * 可选 CANVAS_VERIFIED_VIDEO 仅在该本机文件的大小与 SHA256 同时匹配目标预演素材时替代原件 GET 响应。
 */

const LIVE_PROJECT_ID=(process.env.CANVAS_READONLY_PROJECT??'').trim()
const SHOT_ROOT=(process.env.CANVAS_SHOT_DIR??'').trim()
const VERIFIED_VIDEO_PATH=(process.env.CANVAS_VERIFIED_VIDEO??'').trim()
const LIVE_VIDEO_GET_TIMEOUT_MS=360_000
const LIVE_FRAME_WAIT_TIMEOUT_MS=390_000
const LIVE_TEST_TIMEOUT_MS=440_000

const ANIMATIC_REF='/api/v1/files/animatic_preview'
const ANIMATIC_BYTES=coverWebmBytes('red')
const ANIMATIC_SHA=createHash('sha256').update(ANIMATIC_BYTES).digest('hex')
const CANVAS='.creative-canvas'
const INSPECTOR='.canvas-inspector'
const LIVE_BACKEND='http://127.0.0.1:8088'

const canvasOf=(page:Page)=>page.locator(CANVAS)
const inspectorOf=(page:Page)=>page.locator(INSPECTOR)
const buttonOf=(scope:Page|Locator,name:string)=>scope.getByRole('button',{name,exact:true})
const attrSelector=(name:string,value:string)=>`[${name}=${JSON.stringify(value)}]`
const cardOf=(page:Page,id:string)=>canvasOf(page).locator(attrSelector('data-canvas-id',id))
const shotThumb=(page:Page,shotId:string)=>inspectorOf(page).locator(attrSelector('data-shot-thumb',shotId))
const shotPreview=(page:Page,shotId:string)=>inspectorOf(page).locator(attrSelector('data-shot-preview',shotId))

const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value))

/* ---------- 本地预演数据：无候选、只有 N24.animaticRef 与唯一本作视频素材 ---------- */

function animaticDocument(){
 return {
  title:'灯塔守望者·预演分镜',
  animaticRef:ANIMATIC_REF,
  shots:[
   {id:'S01',action:'雨夜，灯塔光束扫过防波堤',framing:'远景',durationMs:401,source:'预演',transition:'硬切',sourceInMs:0,sourceOutMs:401,unknownShotField:{keep:'S01 未知字段'}},
   {id:'S02',action:'老周在铁梯上把钥匙交给林夏',framing:'中景',durationMs:399,source:'预演',transition:'叠化',sourceInMs:401,sourceOutMs:800},
   {id:'S03',action:'缺失时码的待配图镜头',framing:'全景',durationMs:300,source:'预演',transition:'硬切'},
   {id:'S04',action:'起止倒置的错误时码镜头',framing:'近景',durationMs:300,source:'预演',transition:'硬切',sourceInMs:600,sourceOutMs:200},
   {id:'S05',action:'负起点的错误时码镜头',framing:'中景',durationMs:300,source:'预演',transition:'硬切',sourceInMs:-100,sourceOutMs:100},
  ],
  editorialUnknown:{keep:'预演分镜顶层未知字段'},
 }
}

function makeVideoAsset(overrides:Record<string,unknown>={}){
 return {
  id:'asset_animatic_video',
  projectId:PROJECT_RICH,
  name:'灯塔守望者·预演.webm',
  type:'video/webm',
  size:ANIMATIC_BYTES.length,
  source:'本地测试预演',
  fileRef:ANIMATIC_REF,
  sha256:ANIMATIC_SHA,
  createdAt:FIXED_TIMESTAMP,
  ...overrides,
 }
}

function createAnimaticWorkspace(){
 const base=createCanvasWorkspace()
 const source=base.projects.find(project=>project.id===PROJECT_RICH)
 if(!source)throw new Error('预演测试基础工作区缺少目标作品')
 const project=clone(source)
 delete project.visualWorkbench
 project.title='灯塔守望者·预演验证'
 project.nodes.N24={
  ...project.nodes.N24,
  status:'DRAFT',
  draft:JSON.stringify(animaticDocument(),null,2),
  output:'',
  revision:1,
  updatedAt:FIXED_TIMESTAMP,
 }
 return {...base,version:12,projects:[project],assets:[makeVideoAsset()]}
}

interface AnimaticLocalServer{
 state:ReturnType<typeof createAnimaticWorkspace>
 videoRequests:number
 videoRequestPaths:string[]
 workspaceGets:number
 unexpected:string[]
 external:string[]
 mutations:string[]
 writes:string[]
}

async function installAnimaticRoutes(page:Page,baseURL:string|undefined):Promise<AnimaticLocalServer>{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const server:AnimaticLocalServer={
  state:createAnimaticWorkspace(),
  videoRequests:0,videoRequestPaths:[],workspaceGets:0,unexpected:[],external:[],mutations:[],writes:[],
 }
 page.on('request',request=>{
  const method=request.method().toUpperCase()
  if(!['GET','HEAD','OPTIONS'].includes(method))server.mutations.push(`${method} ${new URL(request.url()).pathname}`)
 })
 await page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  server.external.push(`${route.request().method()} ${route.request().url()}`)
  await route.abort('blockedbyclient')
 })
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method().toUpperCase()
  if(url.origin!==origin){
   server.external.push(`${method} ${url.pathname}`)
   await route.abort('blockedbyclient')
   return
  }
  if(method==='GET'&&url.pathname==='/api/v1/workspace'){
   server.workspaceGets+=1
   await route.fulfill({json:{code:0,message:'成功',data:clone(server.state)}})
   return
  }
  if(method==='GET'&&url.pathname===ANIMATIC_REF){
   server.videoRequests+=1
   server.videoRequestPaths.push(url.pathname)
   const bytes=ANIMATIC_BYTES,total=bytes.length,range=request.headers()['range']
   if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if(!match){await route.fulfill({status:416,headers:{'Content-Range':`bytes */${total}`}});return}
    let start=match[1]?Number(match[1]):0,end=match[2]?Number(match[2]):total-1
    if(!match[1]&&match[2]){const suffix=Number(match[2]);start=Math.max(0,total-suffix);end=total-1}
    if(end>=total)end=total-1
    if(start<0||start>end||start>=total){await route.fulfill({status:416,headers:{'Content-Range':`bytes */${total}`}});return}
    const chunk=bytes.subarray(start,end+1)
    await route.fulfill({status:206,headers:{'Content-Type':'video/webm','Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${total}`,'Content-Length':String(chunk.length)},body:chunk})
    return
   }
   await route.fulfill({status:200,headers:{'Content-Type':'video/webm','Accept-Ranges':'bytes','Content-Length':String(total)},body:bytes})
   return
  }
  if(!['GET','HEAD','OPTIONS'].includes(method))server.writes.push(`${method} ${url.pathname}`)
  server.unexpected.push(`${method} ${url.pathname}`)
  await route.fulfill({status:403,json:{code:403,message:'预演测试已阻止未登记请求'}})
 })
 return server
}

function projectIn(server:AnimaticLocalServer,id=PROJECT_RICH){
 const project=server.state.projects.find(item=>item.id===id)
 if(!project)throw new Error('预演测试状态缺少作品')
 return project
}

/* ---------- 通用交互辅助（不依赖其它测试文件的内部实现） ---------- */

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
   return getComputedStyle(card).visibility!=='hidden'&&rect.width>4&&rect.height>4&&rect.left>=bounds.left-2&&rect.right<=bounds.right+2&&rect.top>=bounds.top-2&&rect.bottom<=bounds.bottom+2
  })
 })
}

async function fitCanvas(page:Page){
 const fit=buttonOf(page,'适应画布')
 await expect(fit).toBeVisible()
 await expect(fit).toBeEnabled()
 for(let attempt=0;attempt<3;attempt++){
  await fit.click()
  await settleFrames(page)
  try{
   await expect.poll(()=>canvasFitted(page),{message:'适应画布后全部卡片应落在画布区域内',timeout:attempt===2?12000:6000}).toBe(true)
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
 await expect(inspectorOf(page)).toBeVisible()
 await settleFrames(page)
 return inspectorOf(page)
}

async function closeDetails(page:Page){
 const inspector=inspectorOf(page)
 if(!(await inspector.count()))return
 const scoped=buttonOf(inspector,'关闭详情')
 const close=(await scoped.count())?scoped.first():buttonOf(page,'关闭详情')
 await expect(close).toBeVisible()
 await close.click()
 await expect(inspector).toHaveCount(0)
}

async function waitForDefaultView(page:Page,cardId='script'){
 let last=''
 await expect.poll(async()=>{
  const current=await cardOf(page,cardId).evaluate(el=>{
   const rect=el.getBoundingClientRect()
   const pane=(el.closest('.vue-flow') as HTMLElement|null)?.getBoundingClientRect()
   if(!pane||rect.width<=0||rect.height<=0)return ''
   if(getComputedStyle(el).visibility==='hidden')return ''
   const inPane=rect.left>=pane.left-1&&rect.right<=pane.right+1&&rect.top>=pane.top-1&&rect.bottom<=pane.bottom+1
   const inViewport=rect.left>=0&&rect.right<=window.innerWidth&&rect.top>=0&&rect.bottom<=window.innerHeight
   return inPane&&inViewport?JSON.stringify({x:Math.round(rect.x),y:Math.round(rect.y),w:Math.round(rect.width),h:Math.round(rect.height)}):''
  })
  if(!current)return false
  const stable=current===last
  last=current
  return stable
 },{message:'默认视口定位完成后剧本卡应完整可见且位置稳定',timeout:8000}).toBe(true)
 await settleFrames(page)
}

async function waitForAnimaticFrame(scope:Locator,expectedMs:number,label:string,timeout?:number){
 const image=scope.locator('img[data-animatic-ms]').first()
 await expect(image,`${label} 应渲染真实预演帧 img`).toBeVisible(timeout===undefined?undefined:{timeout})
 await expect.poll(()=>image.getAttribute('data-animatic-ms'),{message:`${label} 的预演时码应为 ${expectedMs}ms`,...(timeout===undefined?{}:{timeout})}).toBe(String(expectedMs))
 await expect.poll(()=>image.evaluate(el=>{
  const img=el as HTMLImageElement
  return img.complete&&img.naturalWidth>0&&img.naturalHeight>0
 }),{message:`${label} 的预演帧图片应实际加载成功`,...(timeout===undefined?{}:{timeout})}).toBe(true)
 return image
}

function readVerifiedVideo(expectedAsset:{size?:unknown;sha256?:unknown}):Buffer{
 let bytes:Buffer
 try{bytes=fs.readFileSync(VERIFIED_VIDEO_PATH)}
 catch{throw new Error('CANVAS_VERIFIED_VIDEO 指向的本机验证视频不可读取')}
 const expectedSize=typeof expectedAsset.size==='number'?expectedAsset.size:Number(expectedAsset.size)
 const expectedSha=typeof expectedAsset.sha256==='string'?expectedAsset.sha256.trim().toLowerCase():''
 if(!Number.isSafeInteger(expectedSize)||expectedSize<=0||!/^[a-f0-9]{64}$/.test(expectedSha)){
  throw new Error('目标预演视频素材缺少可核对的大小或 SHA256，不能使用本机验证视频')
 }
 const actualSha=createHash('sha256').update(bytes).digest('hex')
 if(bytes.length!==expectedSize||actualSha!==expectedSha){
  throw new Error('CANVAS_VERIFIED_VIDEO 与目标作品预演视频素材的字节长度或 SHA256 不一致，拒绝使用')
 }
 return bytes
}

interface PixelSummary{digest:string;r:number;g:number;b:number;width:number;height:number}
async function pixelDigest(image:Locator):Promise<PixelSummary|null>{
 return await image.evaluate(el=>{
  const img=el as HTMLImageElement
  if(!img.complete||!img.naturalWidth||!img.naturalHeight)return null
  const width=16,height=9
  const canvas=document.createElement('canvas')
  canvas.width=width;canvas.height=height
  const context=canvas.getContext('2d',{willReadFrequently:true})
  if(!context)return null
  context.drawImage(img,0,0,width,height)
  const data=context.getImageData(0,0,width,height).data
  let hash=2166136261>>>0,r=0,g=0,b=0
  for(let i=0;i<data.length;i+=4){
   hash=Math.imul(hash^data[i],16777619)>>>0
   hash=Math.imul(hash^data[i+1],16777619)>>>0
   hash=Math.imul(hash^data[i+2],16777619)>>>0
   r+=data[i];g+=data[i+1];b+=data[i+2]
  }
  const count=width*height
  return {digest:hash.toString(16).padStart(8,'0'),r:Math.round(r/count),g:Math.round(g/count),b:Math.round(b/count),width:img.naturalWidth,height:img.naturalHeight}
 })
}

async function closeShotDialog(page:Page,dialog:Locator){
 const exact=buttonOf(dialog,'关闭')
 const target=(await exact.count())?exact.first():dialog.getByRole('button',{name:/关闭/}).first()
 if(await target.count())await target.click()
 else await page.keyboard.press('Escape')
 await expect(dialog).not.toBeVisible()
 await settleFrames(page)
}

async function expectPrimaryVisible(target:Locator,label:string){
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

async function captureAnimaticShot(page:Page,name:string){
 if(!SHOT_ROOT)return
 fs.mkdirSync(SHOT_ROOT,{recursive:true})
 await page.evaluate(async()=>{
  await document.fonts?.ready
  const active=document.activeElement as HTMLElement|null
  if(active&&typeof active.blur==='function')active.blur()
  await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))
 })
 await page.mouse.move(3,3)
 await page.screenshot({path:path.join(SHOT_ROOT,`${name}.png`),fullPage:false,animations:'disabled'})
}

test.beforeEach(async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'})
})

test('预演帧回退：无候选时按镜头时码显示真实帧，单次同源下载并贯穿卡片/前三格/列表/详情/放大',async({page,baseURL})=>{
 test.setTimeout(90_000)
 const pageErrors:string[]=[]
 page.on('pageerror',error=>pageErrors.push(error.message))
 const server=await installAnimaticRoutes(page,baseURL)
 await page.setViewportSize({width:1440,height:900})
 await page.goto(`/projects/${PROJECT_RICH}/canvas`)
 const canvas=canvasOf(page)
 await expect(canvas).toBeVisible()
 for(const id of ['script','spoken','storyboard','cast','lottery'])await expect(cardOf(page,id)).toBeVisible()
 await expect(canvas.locator('[data-canvas-id^="shot:"]')).toHaveCount(5)

 // 镜头卡片：S01/200ms 与 S02/600ms 使用同一视频的不同真实帧，错误时码镜头不显示预演帧
 const s01Image=await waitForAnimaticFrame(cardOf(page,'shot:S01'),200,'S01 镜头卡片')
 const s02Image=await waitForAnimaticFrame(cardOf(page,'shot:S02'),600,'S02 镜头卡片')
 const s01Src=await s01Image.getAttribute('src')
 const s02Src=await s02Image.getAttribute('src')
 expect(s01Src).toMatch(/^data:image\//)
 expect(s02Src).toMatch(/^data:image\//)
 expect(s02Src).not.toBe(s01Src)
 const s01Pixels=await pixelDigest(s01Image)
 const s02Pixels=await pixelDigest(s02Image)
 expect(s01Pixels).not.toBeNull()
 expect(s02Pixels).not.toBeNull()
 expect(s01Pixels!.digest).not.toBe(s02Pixels!.digest)
 expect(s01Pixels!.r,'200ms 应取到红帧').toBeGreaterThan(s01Pixels!.b)
 expect(s02Pixels!.b,'600ms 应取到蓝帧').toBeGreaterThan(s02Pixels!.r)
 for(const id of ['S03','S04','S05'])await expect(cardOf(page,`shot:${id}`).locator('img[data-animatic-ms]')).toHaveCount(0)

 // 分镜卡前三格：第一、二格为同一预演帧图片，第三格无时码使用占位
 const storyboardCard=cardOf(page,'storyboard')
 await expect.poll(()=>storyboardCard.locator('img[data-animatic-ms]').evaluateAll(imgs=>imgs.map(img=>({
  ms:img.getAttribute('data-animatic-ms'),src:img.getAttribute('src')??'',ok:(img as HTMLImageElement).complete&&(img as HTMLImageElement).naturalWidth>0,
 }))),{message:'分镜卡前三格应加载 S01/S02 的预演帧'}).toEqual([
  {ms:'200',src:s01Src,ok:true},
  {ms:'600',src:s02Src,ok:true},
 ])
 await expect(storyboardCard.locator('.cc-frame')).toHaveCount(3)
 await expect(storyboardCard.locator('.cc-frame').nth(2).locator('img[data-animatic-ms]')).toHaveCount(0)

 await fitCanvas(page)
 // 分镜列表：S01/S02 缩略图为同一预演帧图片，无有效时码的镜头显示待配图
 let inspector=await openCard(page,'storyboard')
 await expect(inspector.locator('[data-shot-thumb]')).toHaveCount(5)
 for(const [id,ms,src] of [['S01',200,s01Src],['S02',600,s02Src]] as const){
  const thumb=shotThumb(page,id)
  await expect(thumb).toBeVisible()
  await thumb.scrollIntoViewIfNeeded()
  const thumbImage=await waitForAnimaticFrame(thumb,ms,`${id} 分镜列表缩略图`)
  expect(await thumbImage.getAttribute('src')).toBe(src)
 }
 for(const id of ['S03','S04','S05']){
  const thumb=shotThumb(page,id)
  await expect(thumb).toContainText('待配图')
  await expect(thumb.locator('img[data-animatic-ms]')).toHaveCount(0)
 }

 // 镜头详情与放大：同一照片（同 src、同像素摘要、同时码）
 await buttonOf(inspector,'打开镜头 S01').click()
 const detail=shotPreview(page,'S01')
 await expect(detail).toBeVisible()
 const detailImage=await waitForAnimaticFrame(detail,200,'S01 镜头详情')
 expect(await detailImage.getAttribute('src')).toBe(s01Src)
 expect((await pixelDigest(detailImage))!.digest).toBe(s01Pixels!.digest)
 await buttonOf(inspector,'放大画面').first().click()
 const zoom=page.getByRole('dialog',{name:'镜头画面'})
 await expect(zoom).toBeVisible()
 const zoomImage=await waitForAnimaticFrame(zoom,200,'S01 放大画面')
 expect(await zoomImage.getAttribute('src')).toBe(s01Src)
 expect((await pixelDigest(zoomImage))!.digest).toBe(s01Pixels!.digest)
 await closeShotDialog(page,zoom)
 await expect(zoom).not.toBeVisible()
 await expect(detail).toBeVisible()
 await closeDetails(page)
 await fitCanvas(page)

 // 错误时码（缺失/倒置/负值）详情只显示待配图，不串用其他镜头或首帧
 for(const id of ['S03','S04','S05']){
  inspector=await openCard(page,`shot:${id}`)
  const preview=shotPreview(page,id)
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('待配图')
  await expect(preview.locator('img[data-animatic-ms]')).toHaveCount(0)
  const loaded=await preview.locator('img').evaluateAll(imgs=>imgs.filter(img=>{
   const el=img as HTMLImageElement
   return el.complete&&el.naturalWidth>0
  }).map(img=>img.getAttribute('src')??''))
  expect(loaded,'错误时码不得显示任何已加载图片').toEqual([])
  await closeDetails(page)
 }

 // 全程只允许一次同源预演视频下载，无写入、无外部请求、无页面错误
 expect(server.videoRequests,'同一预演视频应只同源下载一次').toBe(1)
 expect(new Set(server.videoRequestPaths).size).toBe(1)
 expect(server.workspaceGets).toBe(1)
 expect(server.writes).toEqual([])
 expect(server.mutations).toEqual([])
 expect(server.unexpected).toEqual([])
 expect(server.external).toEqual([])
 expect(pageErrors).toEqual([])
 const project=projectIn(server)
 expect(project.nodes.N24.draft).toBe(JSON.stringify(animaticDocument(),null,2))
 expect(project.nodes.N24.status).toBe('DRAFT')
 expect(project.nodes.N24.output).toBe('')
 expect(project.nodes.N24.revision).toBe(1)
 expect(project.approvals).toEqual({})
 expect(project.visualWorkbench).toBeUndefined()
 expect(server.state.version).toBe(12)
})

test('预演绑定异常：未绑定/跨作品/错误类型/歧义/非安全引用均不取帧也不串图',async({page,baseURL})=>{
 test.setTimeout(90_000)
 const pageErrors:string[]=[]
 page.on('pageerror',error=>pageErrors.push(error.message))
 const server=await installAnimaticRoutes(page,baseURL)
 const originalVideo=clone(server.state.assets[0])
 const setDraft=(mutate:(doc:Record<string,any>)=>void)=>{
  const doc=animaticDocument() as Record<string,any>
  mutate(doc)
  projectIn(server).nodes.N24.draft=JSON.stringify(doc,null,2)
 }
 const variants:[string,()=>void][]=[
  ['未绑定 animaticRef',()=>{
   setDraft(doc=>{delete doc.animaticRef})
   server.state.assets=[clone(originalVideo)]
  }],
  ['animaticRef 仅匹配别的作品的视频素材',()=>{
   setDraft(()=>{})
   server.state.assets=[{...clone(originalVideo),id:'asset_foreign_video',projectId:PROJECT_EMPTY,name:'外作预演.webm'}]
  }],
  ['animaticRef 匹配到非视频素材',()=>{
   setDraft(()=>{})
   server.state.assets=[{...clone(originalVideo),type:'image/png',name:'错误类型.png'}]
  }],
  ['animaticRef 在本作品匹配到多个视频素材',()=>{
   setDraft(()=>{})
   server.state.assets=[clone(originalVideo),{...clone(originalVideo),id:'asset_animatic_video_2'}]
  }],
  ['animaticRef 为外部不安全地址',()=>{
   setDraft(doc=>{doc.animaticRef='https://evil.example/animatic.webm'})
   server.state.assets=[{...clone(originalVideo),fileRef:'https://evil.example/animatic.webm'}]
  }],
 ]
 await page.setViewportSize({width:1440,height:900})
 let first=true
 for(const [label,setup] of variants){
  setup()
  if(first){await page.goto(`/projects/${PROJECT_RICH}/canvas`);first=false}
  else await page.reload()
  const canvas=canvasOf(page)
  await expect(canvas).toBeVisible()
  await expect(cardOf(page,'shot:S01')).toBeVisible()
  await settleFrames(page)
  await settleFrames(page)
  await expect(canvas.locator('img[data-animatic-ms]'),`${label}：镜头卡不得出现预演帧`).toHaveCount(0)
  await fitCanvas(page)
  const inspector=await openCard(page,'storyboard')
  const thumb=shotThumb(page,'S01')
  await expect(thumb).toContainText('待配图')
  await expect(inspector.locator('img[data-animatic-ms]'),`${label}：分镜列表不得出现预演帧`).toHaveCount(0)
  await buttonOf(inspector,'打开镜头 S01').click()
  const preview=shotPreview(page,'S01')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText('待配图')
  await expect(preview.locator('img[data-animatic-ms]')).toHaveCount(0)
  const loaded=await preview.locator('img').evaluateAll(imgs=>imgs.filter(img=>{
   const el=img as HTMLImageElement
   return el.complete&&el.naturalWidth>0
  }).length)
  expect(loaded,`${label}：详情不得显示任何已加载错图`).toBe(0)
  await closeDetails(page)
  expect(server.videoRequests,`${label}：不得请求预演原件`).toBe(0)
  expect(server.external,`${label}：不得请求外部网络`).toEqual([])
  expect(server.writes).toEqual([])
  expect(server.mutations).toEqual([])
  expect(server.unexpected).toEqual([])
 }
 expect(pageErrors).toEqual([])
 expect(server.state.version).toBe(12)
})

/* ---------- 只读实作验收：默认跳过，仅当显式提供 CANVAS_READONLY_PROJECT 时运行 ---------- */

interface LiveAnimaticServer{
 workspaceGets:number
 videoRequests:number
 videoUnique:Set<string>
 proxyGets:number
 unexpected:string[]
 external:string[]
 writes:string[]
 mutations:string[]
}

test('只读实作验收：真实项目按镜头时码显示预演帧、单次代理下载、无错误且不写入',async({page,request,baseURL})=>{
 // 未显式指定目标作品时跳过；本用例只由总控在提供 CANVAS_READONLY_PROJECT 时运行。
 test.skip(!LIVE_PROJECT_ID,'未设置 CANVAS_READONLY_PROJECT，跳过只读实作验收')
 test.setTimeout(LIVE_TEST_TIMEOUT_MS)
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin

 // 只通过 Playwright request 读取目标工作区；原文只在内存中使用，不打印、不落盘。
 const workspaceResponse=await request.get(`${LIVE_BACKEND}/api/v1/workspace`,{timeout:60_000})
 expect(workspaceResponse.ok(),'读取目标工作区失败').toBe(true)
 const workspaceBody=await workspaceResponse.json()
 const rawWorkspace=workspaceBody?.data
 expect(rawWorkspace&&Array.isArray(rawWorkspace.projects),'工作区数据格式不符合预期').toBe(true)
 const targetProject=rawWorkspace.projects.find((project:{id?:unknown})=>project?.id===LIVE_PROJECT_ID)
 expect(targetProject,'工作区中不存在指定作品').toBeTruthy()
 const project=clone(targetProject)
 const targetAssets=(Array.isArray(rawWorkspace.assets)?rawWorkspace.assets:[])
  .filter((asset:{projectId?:unknown})=>asset?.projectId===LIVE_PROJECT_ID)
  .map((asset:unknown)=>clone(asset))

 // 内存工作区只保留目标作品与其素材，其余集合为空。
 const state={
  version:typeof rawWorkspace.version==='number'?rawWorkspace.version:0,
  projects:[project],
  assets:targetAssets,
  voiceProjects:[],models:[],tasks:[],ideas:[],
  globalBindings:{},agentBindings:{},profile:{},ledger:[],
  characterProfiles:[],workflows:[],
 }

 let doc:Record<string,any>
 try{doc=JSON.parse(String(project?.nodes?.N24?.draft??'')) as Record<string,any>}
 catch{throw new Error('目标作品 N24 草稿无法解析')}
 const animaticRef=typeof doc.animaticRef==='string'?doc.animaticRef.trim():''
 expect(animaticRef,'目标作品应具有安全的 N24.animaticRef').toMatch(/^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/)
 const matchedAssets=targetAssets.filter((asset:{fileRef?:unknown;type?:unknown})=>asset.fileRef===animaticRef&&String(asset.type??'').toLowerCase().startsWith('video/'))
 expect(matchedAssets.length,'目标作品应唯一匹配本作预演视频素材').toBe(1)
 const matchedVideo=matchedAssets[0] as {size?:unknown;sha256?:unknown;type?:unknown}
 const verifiedVideo=VERIFIED_VIDEO_PATH?readVerifiedVideo(matchedVideo):null
 const shots=Array.isArray(doc.shots)?doc.shots:[]
 expect(shots.length,'目标作品应包含真实分镜').toBeGreaterThan(0)
 const expectedShots=shots.map((shot:Record<string,unknown>,index:number)=>{
  const id=typeof shot?.id==='string'?shot.id:''
  const start=shot?.sourceInMs,end=shot?.sourceOutMs
  expect(id,`分镜 ${index+1} 应有镜号`).toBeTruthy()
  expect(typeof start==='number'&&typeof end==='number'&&Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start,`分镜 ${index+1} 应具备有效毫秒时码`).toBe(true)
  return {id,frameMs:Math.floor(((start as number)+(end as number))/2)}
 })

 const server:LiveAnimaticServer={workspaceGets:0,videoRequests:0,videoUnique:new Set<string>(),proxyGets:0,unexpected:[],external:[],writes:[],mutations:[]}
 const pageErrors:string[]=[]
 page.on('pageerror',error=>pageErrors.push(error.message))
 page.on('request',requestEvent=>{
  const method=requestEvent.method().toUpperCase()
  if(!['GET','HEAD','OPTIONS'].includes(method))server.mutations.push(`${method} ${new URL(requestEvent.url()).pathname}`)
 })
 let cachedVideo:{bytes:Buffer;contentType:string}|null=null

 await page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  server.external.push(`${route.request().method()} ${route.request().url()}`)
  await route.abort('blockedbyclient')
 })
 await page.route('**/api/**',async route=>{
  const requestEvent=route.request(),url=new URL(requestEvent.url()),method=requestEvent.method().toUpperCase()
  if(url.origin!==origin){
   server.external.push(`${method} ${url.pathname}`)
   await route.abort('blockedbyclient')
   return
  }
  if(method==='GET'&&url.pathname==='/api/v1/workspace'){
   server.workspaceGets+=1
   await route.fulfill({json:{code:0,message:'成功',data:clone(state)}})
   return
  }
  // 仅允许对目标作品唯一绑定的安全 animaticRef 代理 GET 后端原件，且后端只访问一次，后续 Range 由缓存切片响应。
  if(method==='GET'&&url.pathname===animaticRef){
   server.videoRequests+=1
   server.videoUnique.add(url.pathname)
   if(!cachedVideo){
    if(verifiedVideo){
     cachedVideo={bytes:verifiedVideo,contentType:String(matchedVideo.type??'video/webm')}
    }else{
     const upstream=await request.get(`${LIVE_BACKEND}${animaticRef}`,{timeout:LIVE_VIDEO_GET_TIMEOUT_MS})
     if(!upstream.ok())throw new Error('预演原件代理读取失败')
     server.proxyGets+=1
     cachedVideo={bytes:Buffer.from(await upstream.body()),contentType:upstream.headers()['content-type']??'video/mp4'}
    }
   }
   const bytes=cachedVideo.bytes,total=bytes.length,range=requestEvent.headers()['range']
   if(range){
    const match=/^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if(!match){await route.fulfill({status:416,headers:{'Content-Range':`bytes */${total}`}});return}
    let start=match[1]?Number(match[1]):0,end=match[2]?Number(match[2]):total-1
    if(!match[1]&&match[2]){const suffix=Number(match[2]);start=Math.max(0,total-suffix);end=total-1}
    if(end>=total)end=total-1
    if(start<0||start>end||start>=total){await route.fulfill({status:416,headers:{'Content-Range':`bytes */${total}`}});return}
    const chunk=bytes.subarray(start,end+1)
    await route.fulfill({status:206,headers:{'Content-Type':cachedVideo.contentType,'Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${total}`,'Content-Length':String(chunk.length)},body:chunk})
    return
   }
   await route.fulfill({status:200,headers:{'Content-Type':cachedVideo.contentType,'Accept-Ranges':'bytes','Content-Length':String(total)},body:bytes})
   return
  }
  if(!['GET','HEAD','OPTIONS'].includes(method))server.writes.push(`${method} ${url.pathname}`)
  server.unexpected.push(`${method} ${url.pathname}`)
  await route.fulfill({status:403,json:{code:403,message:'只读预演验收已阻止该请求'}})
 })

 // 桌面 1440x900 首屏：真实默认视口下可见的预演帧已加载
 await page.setViewportSize({width:1440,height:900})
 await page.goto(`/projects/${encodeURIComponent(LIVE_PROJECT_ID)}/canvas`)
 const canvas=canvasOf(page)
 await expect(canvas).toBeVisible()
 await expect(cardOf(page,'script')).toBeVisible()
 await waitForDefaultView(page)
 await expect(cardOf(page,'script')).toBeInViewport({ratio:0.99999})
 await expect(canvas.locator('[data-canvas-id^="shot:"]')).toHaveCount(expectedShots.length)
 await expect.poll(async()=>canvas.evaluate(root=>Array.from(root.querySelectorAll<HTMLImageElement>('img[data-animatic-ms]')).filter(img=>{
  const rect=img.getBoundingClientRect()
  return rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight&&img.complete&&img.naturalWidth>0&&img.naturalHeight>0
 }).length),{message:'首屏视口内应显示已加载的真实预演帧',timeout:LIVE_FRAME_WAIT_TIMEOUT_MS}).toBeGreaterThan(0)
 await captureAnimaticShot(page,'animatic-first')

 // 全景：适应画布后按真实每个镜头校验卡片预演帧已加载且时码为区间中点向下取整
 await fitCanvas(page)
 await expect.poll(async()=>Promise.all(expectedShots.map(async shot=>{
  const image=cardOf(page,`shot:${shot.id}`).locator('img[data-animatic-ms]')
  if(await image.count()!==1)return false
  return await image.first().evaluate((el,frameMs)=>{
   const img=el as HTMLImageElement
   return el.getAttribute('data-animatic-ms')===String(frameMs)&&img.complete&&img.naturalWidth>0&&img.naturalHeight>0
  },shot.frameMs)
 })),{message:'每个真实镜头卡片都应加载时码正确的预演帧图片',timeout:LIVE_FRAME_WAIT_TIMEOUT_MS}).toEqual(expectedShots.map(()=>true))
 await expect(canvas.locator('[data-canvas-id^="shot:"] .animatic-frame-state.is-error')).toHaveCount(0)

 // 收集卡片预演帧的像素摘要，确认并非全部为首帧；保存摘要与 src 供跨视图同一照片核对
 const cardFrames=new Map<string,{src:string;ms:string;digest:string}>()
 for(const shot of expectedShots){
  const image=cardOf(page,`shot:${shot.id}`).locator('img[data-animatic-ms]').first()
  const summary=await pixelDigest(image)
  expect(summary,`镜头 ${shot.id} 的预演帧应可读取像素`).not.toBeNull()
  const src=await image.getAttribute('src')
  expect(src).toBeTruthy()
  cardFrames.set(shot.id,{src:src!,ms:String(shot.frameMs),digest:summary!.digest})
 }
 const distinctDigests=new Set([...cardFrames.values()].map(item=>item.digest))
 expect(distinctDigests.size,'所有镜头预演帧像素摘要不应只重复首帧').toBeGreaterThan(1)
 await captureAnimaticShot(page,'animatic-all')

 // 分镜列表：全部镜头的缩略图均可显示已加载的真实预演帧；随后打开中间某镜并放大同一照片
 const inspector=await openCard(page,'storyboard')
 await expect(inspector.locator('.csb-list')).toBeVisible()
 await expect(inspector.locator('[data-shot-thumb]')).toHaveCount(expectedShots.length)
 await expect.poll(async()=>inspector.locator('[data-shot-thumb]').evaluateAll((thumbs,expected)=>{
  if(thumbs.length!==expected.length)return false
  return expected.every((shot:{id:string;frameMs:number})=>{
   const thumb=thumbs.find(el=>el.getAttribute('data-shot-thumb')===shot.id)
   if(!thumb)return false
   const img=thumb.querySelector('img[data-animatic-ms]') as HTMLImageElement|null
   return !!img&&img.getAttribute('data-animatic-ms')===String(shot.frameMs)&&img.complete&&img.naturalWidth>0&&img.naturalHeight>0
  })
 },expectedShots),{message:'分镜列表每个镜头缩略图都应加载时码正确的预演帧',timeout:LIVE_FRAME_WAIT_TIMEOUT_MS}).toBe(true)
 const probeShot=expectedShots[Math.floor(expectedShots.length/2)]
 const probeCard=cardFrames.get(probeShot.id)!
 const probeThumb=shotThumb(page,probeShot.id)
 await probeThumb.scrollIntoViewIfNeeded()
 const probeThumbImage=await waitForAnimaticFrame(probeThumb,probeShot.frameMs,'抽查分镜缩略图',LIVE_FRAME_WAIT_TIMEOUT_MS)
 expect(await probeThumbImage.getAttribute('src')).toBe(probeCard.src)
 expect((await pixelDigest(probeThumbImage))!.digest).toBe(probeCard.digest)

 await buttonOf(inspector,`打开镜头 ${probeShot.id}`).click()
 const detail=shotPreview(page,probeShot.id)
 await expect(detail).toBeVisible()
 const detailImage=await waitForAnimaticFrame(detail,probeShot.frameMs,'抽查镜头详情',LIVE_FRAME_WAIT_TIMEOUT_MS)
 expect(await detailImage.getAttribute('src')).toBe(probeCard.src)
 expect((await pixelDigest(detailImage))!.digest).toBe(probeCard.digest)
 await expectPrimaryVisible(detail,'抽查镜头详情预览')
 await captureAnimaticShot(page,'animatic-detail')

 await buttonOf(inspector,'放大画面').first().click()
 const zoom=page.getByRole('dialog',{name:'镜头画面'})
 await expect(zoom).toBeVisible()
 const zoomImage=await waitForAnimaticFrame(zoom,probeShot.frameMs,'抽查镜头放大画面',LIVE_FRAME_WAIT_TIMEOUT_MS)
 expect(await zoomImage.getAttribute('src')).toBe(probeCard.src)
 expect((await pixelDigest(zoomImage))!.digest).toBe(probeCard.digest)
 await closeShotDialog(page,zoom)
 await expect(zoom).not.toBeVisible()
 await closeDetails(page)

 // 只读约束：仅一次后端预演代理、一次同源下载、无写入、无外部跨域、无未登记请求、无页面错误
 expect(server.proxyGets,'目标预演原件后端只允许 GET 一次（提供已验证本机视频时不得再取）').toBe(verifiedVideo?0:1)
 expect(server.videoUnique.size,'页面只允许请求目标绑定的唯一预演原件地址').toBe(1)
 expect(server.videoRequests,'同一预演视频同源只下载一次').toBe(1)
 expect(server.workspaceGets).toBe(1)
 expect(server.writes,'不得向工作台发送写命令').toEqual([])
 expect(server.mutations,'不得发送任何非只读请求').toEqual([])
 expect(server.unexpected,'不得访问未登记接口').toEqual([])
 expect(server.external,'不得发起外部或跨域请求').toEqual([])
 expect(pageErrors,'页面不应出现运行时错误').toEqual([])
})
