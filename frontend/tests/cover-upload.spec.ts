import {test,expect,type APIRequestContext,type Locator,type Page} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'
import {coverWebmBytes} from './support/cover-media'

// 真实上传与 ADD_ASSET 只在隔离后端下运行，不接触正式数据库或服务。
useIsolatedBackend()
test.beforeEach(()=>test.setTimeout(120000))

const VALID_FILE_REF=/^\/api\/v1\/files\/[a-zA-Z0-9_-]+$/
const marker=()=>`${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`

async function fetchWorkspace(request:APIRequestContext){
 const response=await request.get(api+'/api/v1/workspace')
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}

async function postCommand(request:APIRequestContext,state:any,type:string,payload:Record<string,unknown>){
 const response=await request.post(api+'/api/v1/commands',{data:{type,payload,expectedVersion:state.version}})
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 return JSON.parse(text).data
}

async function uploadFile(request:APIRequestContext,name:string,mimeType:string,buffer:Buffer){
 const response=await request.post(api+'/api/v1/files',{multipart:{file:{name,mimeType,buffer}}})
 const text=await response.text()
 expect(response.ok(),text).toBe(true)
 const data=JSON.parse(text).data
 expect(data.fileRef).toMatch(VALID_FILE_REF)
 return data
}

function escapeRegExp(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}

function projectCard(page:Page,title:string){
 return page.locator('.project-card').filter({has:page.locator('h3',{hasText:new RegExp(`^${escapeRegExp(title)}$`)})})
}

async function waitCoverKind(card:Locator,kind:'default'|'image'|'video'){
 await expect.poll(async()=>await card.locator('.poster').getAttribute('data-cover-kind'),{timeout:25000}).toBe(kind)
}

async function waitCoverLoaded(card:Locator){
 await expect.poll(async()=>await card.locator('img.poster-art').evaluate((element:Element)=>{
  const image=element as HTMLImageElement
  return image.complete&&image.naturalWidth>0&&image.naturalHeight>0
 }),{timeout:15000}).toBe(true)
}

async function coverPixel(card:Locator){
 return await card.locator('img.poster-art').evaluate((element:Element)=>{
  const image=element as HTMLImageElement
  if(!image.complete||!image.naturalWidth||!image.naturalHeight)return null
  const canvas=document.createElement('canvas')
  canvas.width=image.naturalWidth;canvas.height=image.naturalHeight
  const context=canvas.getContext('2d')
  if(!context)return null
  context.drawImage(image,0,0)
  const data=context.getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data
  return {r:data[0],g:data[1],b:data[2],a:data[3]}
 })
}

async function generateGreenPng(page:Page){
 const base64=await page.evaluate(()=>{
  const canvas=document.createElement('canvas')
  canvas.width=96;canvas.height=54
  const context=canvas.getContext('2d')
  if(!context)throw new Error('无法创建 PNG canvas 上下文')
  context.fillStyle='#1f9d55'
  context.fillRect(0,0,canvas.width,canvas.height)
  const dataUrl=canvas.toDataURL('image/png')
  return dataUrl.slice(dataUrl.indexOf(',')+1)
 })
 return {mimeType:'image/png',bytes:Buffer.from(base64,'base64')}
}

test('默认封面、真实上传 WebM 视频首帧与 PNG 图片优先后首页和作品页一致',async({page,request})=>{
 const suffix=marker()
 const projectId=`cover_${suffix}`
 const title=`封面上传验收 ${suffix}`
 let state=await fetchWorkspace(request)
 state=await postCommand(request,state,'CREATE_PROJECT',{id:projectId,title})
 const created=state.projects.find((item:any)=>item.id===projectId)
 expect(created,'测试实例应新建非示例作品').toBeTruthy()
 expect(created.sample).toBe(false)

 await page.goto('/')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.locator('.app-shell.is-home')).toBeVisible()
 const card=projectCard(page,title)
 await card.scrollIntoViewIfNeeded()
 await expect(card).toBeVisible()
 await waitCoverKind(card,'default')
 await waitCoverLoaded(card)
 const defaultSrc=await card.locator('img.poster-art').getAttribute('src')
 expect(defaultSrc,'无素材新作品应显示默认封面图').toMatch(/^\/studio\/(blue|sage|apricot|aurora|dunes|harbor)\.svg$/)
 expect(defaultSrc).not.toMatch(/^\/api\/v1\/files\//)

 const videoBytes=coverWebmBytes('red')
 const media={png:await generateGreenPng(page)}
 expect(videoBytes.length).toBeGreaterThan(200)
 expect(media.png.bytes.length).toBeGreaterThan(100)

 // 真实上传 WebM 并登记为同作品素材，刷新首页验证视频静态首帧颜色为红色。
 const videoUpload=await uploadFile(request,`cover-${suffix}.webm`,'video/webm',videoBytes)
 const videoAsset={
  id:`asset_video_${suffix}`,projectId,name:`cover-${suffix}.webm`,type:'video/webm',size:videoBytes.length,
  source:'隔离封面验收',fileRef:videoUpload.fileRef,sha256:videoUpload.sha256,createdAt:new Date().toISOString(),
 }
 state=await postCommand(request,state,'ADD_ASSET',{asset:videoAsset})
 expect(state.assets.some((item:any)=>item.id===videoAsset.id&&item.projectId===projectId)).toBe(true)

 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await card.scrollIntoViewIfNeeded()
 await waitCoverKind(card,'video')
 await waitCoverLoaded(card)
 const videoPosterSrc=await card.locator('img.poster-art').getAttribute('src')
 expect(videoPosterSrc,'视频封面应展示抓取后的静态帧').toMatch(/^(data:image\/|blob:)/)
 const videoPixel=await coverPixel(card)
 expect(videoPixel,'应能采样视频首帧静态图').not.toBeNull()
 expect(videoPixel!.a).toBeGreaterThan(200)
 expect(videoPixel!.r,'视频首帧应来自第一帧红色而非第二帧蓝色').toBeGreaterThan(150)
 expect(videoPixel!.r).toBeGreaterThan(videoPixel!.g+60)
 expect(videoPixel!.r).toBeGreaterThan(videoPixel!.b+60)

 // 再给同一作品真实上传 PNG 并 ADD_ASSET，刷新首页验证图片优先于视频。
 const pngUpload=await uploadFile(request,`cover-${suffix}.png`,media.png.mimeType,media.png.bytes)
 const pngAsset={
  id:`asset_image_${suffix}`,projectId,name:`cover-${suffix}.png`,type:'image/png',size:media.png.bytes.length,
  source:'隔离封面验收',fileRef:pngUpload.fileRef,sha256:pngUpload.sha256,createdAt:new Date(Date.now()+1000).toISOString(),
 }
 state=await postCommand(request,state,'ADD_ASSET',{asset:pngAsset})
 expect(state.assets.some((item:any)=>item.id===pngAsset.id&&item.projectId===projectId)).toBe(true)

 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await card.scrollIntoViewIfNeeded()
 await waitCoverKind(card,'image')
 await waitCoverLoaded(card)
 expect(await card.locator('img.poster-art').getAttribute('src'),'图片封面应优先于同作品视频').toBe(pngUpload.fileRef)
 const imagePixel=await coverPixel(card)
 expect(imagePixel,'应能采样图片封面').not.toBeNull()
 expect(imagePixel!.g,'图片封面应显示上传的绿色 PNG').toBeGreaterThan(120)
 expect(imagePixel!.g).toBeGreaterThan(imagePixel!.r+40)
 expect(imagePixel!.g).toBeGreaterThan(imagePixel!.b+30)

 // /projects 使用同一 ProjectCard 与封面结果。
 await page.goto('/projects')
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(page.getByRole('heading',{name:'我的作品.',exact:true})).toBeVisible()
 const projectsCard=projectCard(page,title)
 await projectsCard.scrollIntoViewIfNeeded()
 await expect(projectsCard).toBeVisible()
 await waitCoverKind(projectsCard,'image')
 await waitCoverLoaded(projectsCard)
 expect(await projectsCard.locator('img.poster-art').getAttribute('src')).toBe(pngUpload.fileRef)
 const projectsPixel=await coverPixel(projectsCard)
 expect(projectsPixel).not.toBeNull()
 expect(projectsPixel!.g).toBeGreaterThan(120)
 expect(projectsPixel!.g).toBeGreaterThan(projectsPixel!.r+40)
 expect(projectsPixel!.g).toBeGreaterThan(projectsPixel!.b+30)
})
