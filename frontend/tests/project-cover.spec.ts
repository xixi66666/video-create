import {test,expect,type Locator,type Page,type Route} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import {initialState,makeProject,type Asset,type Catalog,type Project,type WorkspaceState} from '../src/lib/domain'
import {coverWebmBytes} from './support/cover-media'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const SHOT_ROOT=(process.env.PROJECT_COVER_SHOT_DIR??'').trim()
const VALID_FILE_REF=/^\/api\/v1\/files\/[a-zA-Z0-9_-]+$/
const BASE_COVERS=['blue','sage','apricot','aurora','dunes','harbor'] as const
const REAL_PREFIX='封面作品 '

interface CoverFile{status?:number;contentType:string;body:Buffer}
interface MockControl{
 state:WorkspaceState
 fileGets:string[]
 unexpected:string[]
 writes:string[]
 external:string[]
}

function ok(data:unknown){return {status:200,contentType:'application/json',body:JSON.stringify({data})}}

function crc32(data:Buffer){
 let crc=0xffffffff
 for(const byte of data){
  crc^=byte
  for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)
 }
 return (crc^0xffffffff)>>>0
}

function makePng(width:number,height:number,rgb:[number,number,number]):Buffer{
 const signature=Buffer.from([137,80,78,71,13,10,26,10])
 const ihdr=Buffer.alloc(13)
 ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4)
 ihdr[8]=8;ihdr[9]=2;ihdr[10]=0;ihdr[11]=0;ihdr[12]=0
 const stride=width*3+1
 const raw=Buffer.alloc(stride*height)
 for(let y=0;y<height;y++){
  raw[y*stride]=0
  for(let x=0;x<width;x++){
   const offset=y*stride+1+x*3
   raw[offset]=rgb[0];raw[offset+1]=rgb[1];raw[offset+2]=rgb[2]
  }
 }
 const chunk=(type:string,data:Buffer)=>{
  const length=Buffer.alloc(4);length.writeUInt32BE(data.length,0)
  const typeBytes=Buffer.from(type,'ascii')
  const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(Buffer.concat([typeBytes,data])),0)
  return Buffer.concat([length,typeBytes,data,crc])
 }
 return Buffer.concat([signature,chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])
}

function makeProjectFixture(index:number,createdAt=`2026-01-01T00:00:${String(index).padStart(2,'0')}Z`):Project{
 const project=makeProject({
  id:`proj_cover_${String(index).padStart(2,'0')}`,
  title:`${REAL_PREFIX}${String(index).padStart(2,'0')}`,
  brief:`第 ${index} 条只读封面验收作品`,
  poster:'blue',
  sample:false,
  platforms:['DOUYIN','XIAOHONGSHU'],
 },catalog.nodes)
 project.createdAt=createdAt
 return project
}

function makeRealProjects(count=12):Project[]{
 const projects=Array.from({length:count},(_,index)=>makeProjectFixture(index+1))
 return projects.reverse()
}

function makeWorkspace(projects:Project[],assets:Asset[]=[]):WorkspaceState{
 const base=initialState(catalog)
 return {...base,projects:[...projects,...base.projects],assets}
}

function makeAsset(id:string,projectId:string,fileRef:string,type:string,createdAt:string):Asset{
 return {
  id,
  projectId,
  name:`${id}.${type.startsWith('video/')?'webm':'png'}`,
  type,
  size:1024,
  source:'只读封面验收素材',
  fileRef,
  createdAt,
 }
}

async function installMock(page:Page,baseURL:string|undefined,state:WorkspaceState,files:Record<string,CoverFile>):Promise<MockControl>{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const control:MockControl={state,fileGets:[],unexpected:[],writes:[],external:[]}
 await page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  control.external.push(route.request().url())
  await route.abort('blockedbyclient')
 })
 await page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url())
  if(url.origin!==origin){
   control.external.push(request.url())
   await route.abort('blockedbyclient')
   return
  }
  if(request.method()==='GET'&&url.pathname==='/api/v1/workspace'){
   await route.fulfill(ok(control.state))
   return
  }
  if(request.method()==='GET'&&url.pathname.startsWith('/api/v1/files/')){
   control.fileGets.push(url.pathname)
   const fixture=files[url.pathname]
   if(fixture){
    await route.fulfill({status:fixture.status??200,contentType:fixture.contentType,body:fixture.body})
    return
   }
   await route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({message:'隔离用例未登记该文件'})})
   return
  }
  if(request.method()!=='GET')control.writes.push(`${request.method()} ${url.pathname}`)
  control.unexpected.push(`${request.method()} ${url.pathname}`)
  await route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({message:'隔离用例禁止访问该接口'})})
 })
 return control
}

async function openCoverPage(page:Page,routePath='/'){
 await page.goto(routePath)
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
}

function projectCard(page:Page,title:string):Locator{
 const escaped=title.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
 return page.locator('.project-card').filter({has:page.locator('h3',{hasText:new RegExp(`^${escaped}$`)})})
}

async function collectCoverSignatures(cards:Locator){
 return await cards.evaluateAll(items=>items.map(card=>{
  const poster=card.querySelector('.poster')
  const img=card.querySelector('img.poster-art') as HTMLImageElement|null
  const imgStyle=img?getComputedStyle(img):null
  const posterStyle=poster?getComputedStyle(poster):null
  const filter=imgStyle&&imgStyle.filter!=='none'?imgStyle.filter:(posterStyle?.filter??'none')
  const hueMatch=filter.match(/hue-rotate\((-?[\d.]+)deg\)/i)
  const hue=hueMatch?Number(hueMatch[1]):0
  const mirrored=(transform:string,element:Element|null)=>{
   if(!element)return false
   const inline=(element as HTMLElement).style?.transform??''
   if(/scaleX\(\s*-1\s*\)/i.test(inline))return true
   const scale=element?getComputedStyle(element).getPropertyValue('scale').trim():''
   if(scale){
    const first=Number(scale.split(/\s+/)[0])
    if(Number.isFinite(first)&&first<0)return true
   }
   const matrix=transform.match(/matrix(3d)?\(([^)]+)\)/i)
   if(matrix){
    const values=matrix[2].split(',').map(Number)
    if(values.length&&Number.isFinite(values[0])&&values[0]<0)return true
   }
   return false
  }
  const imgTransform=imgStyle?.transform??'none'
  const posterTransform=posterStyle?.transform??'none'
  return {
   title:(card.querySelector('h3')?.textContent??'').replace(/\s+/g,' ').trim(),
   kind:poster?.getAttribute('data-cover-kind')??'',
   src:img?.getAttribute('src')??'',
   filter,
   hue,
   mirror:mirrored(imgTransform,img)||mirrored(posterTransform,poster),
  }
 }))
}

type CoverSignature=Awaited<ReturnType<typeof collectCoverSignatures>>[number]
function coverKey(signature:Pick<CoverSignature,'src'|'filter'|'mirror'>){
 return `${signature.src}|${signature.filter}|${signature.mirror}`
}

async function waitForKind(card:Locator,kind:'default'|'image'|'video'){
 await expect.poll(async()=>await card.locator('.poster').getAttribute('data-cover-kind'),{timeout:15000}).toBe(kind)
}

async function ensureCardsLoaded(cards:Locator){
 const count=await cards.count()
 for(let i=0;i<count;i++)await cards.nth(i).scrollIntoViewIfNeeded()
 await expect.poll(async()=>await cards.evaluateAll(items=>items.every(card=>{
  const img=card.querySelector('img.poster-art') as HTMLImageElement|null
  return !!img&&img.complete&&img.naturalWidth>0
 })),{timeout:15000}).toBe(true)
}

async function sampleCoverPixel(card:Locator){
 return await card.locator('img.poster-art').evaluate((element:Element)=>{
  const img=element as HTMLImageElement
  if(!img.complete||!img.naturalWidth||!img.naturalHeight)return null
  const canvas=document.createElement('canvas')
  canvas.width=img.naturalWidth;canvas.height=img.naturalHeight
  const context=canvas.getContext('2d')
  if(!context)return null
  context.drawImage(img,0,0)
  const data=context.getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data
  return {r:data[0],g:data[1],b:data[2],a:data[3],width:canvas.width,height:canvas.height}
 })
}

function expectRedFrame(pixel:{r:number;g:number;b:number;a:number}|null){
 expect(pixel,'应能采样到视频首帧静态图').not.toBeNull()
 if(!pixel)return
 expect(pixel.a).toBeGreaterThan(200)
 expect(pixel.r,'首帧应偏红而不是第二帧蓝色').toBeGreaterThan(150)
 expect(pixel.r).toBeGreaterThan(pixel.g+60)
 expect(pixel.r).toBeGreaterThan(pixel.b+60)
}

function expectGreenFrame(pixel:{r:number;g:number;b:number;a:number}|null){
 expect(pixel,'应能采样到视频首帧静态图').not.toBeNull()
 if(!pixel)return
 expect(pixel.a).toBeGreaterThan(200)
 expect(pixel.g,'首帧应偏绿而不是第二帧蓝色').toBeGreaterThan(120)
 expect(pixel.g).toBeGreaterThan(pixel.r+40)
 expect(pixel.g).toBeGreaterThan(pixel.b+30)
}

async function maybeShot(page:Page,name:string){
 if(!SHOT_ROOT)return
 fs.mkdirSync(SHOT_ROOT,{recursive:true})
 await page.screenshot({path:path.join(SHOT_ROOT,name),fullPage:true,animations:'disabled'})
}

test.beforeEach(()=>test.setTimeout(120000))

test('无素材全蓝作品自动分配12款封面且首页、作品页、刷新、筛选与新增后一致',async({page,baseURL})=>{
 const realProjects=makeRealProjects(12)
 const control=await installMock(page,baseURL,makeWorkspace(realProjects),{})
 await openCoverPage(page)
 const homeCards=page.locator('.projects-section .project-card')
 await expect(homeCards).toHaveCount(3)
 await ensureCardsLoaded(homeCards)
 const homeSignatures=await collectCoverSignatures(homeCards)
 expect(homeSignatures,'首页展示最新3个非示例作品').toHaveLength(3)
 expect(new Set(homeSignatures.map(coverKey)).size,'首页3个无素材作品应显示不同默认封面').toBe(3)
 await maybeShot(page,'home-default-no-assets.png')

 await page.goto('/projects')
 await expect(page.locator('.projects-page')).toBeVisible()
 const allCards=page.locator('.projects-page .project-grid .project-card')
 await expect(allCards).toHaveCount(15)
 await ensureCardsLoaded(allCards)
 for(const [title,poster] of [['把时间，留给重要的事','sage'],['普通人的 AI 使用手册','blue'],['一个人的工作室','apricot']] as const){
  const signature=(await collectCoverSignatures(projectCard(page,title)))[0]
  expect(signature.kind,'无素材示例应保持默认封面').toBe('default')
  expect(signature.src,`示例《${title}》应保留原图`).toBe(`/studio/${poster}.svg`)
  expect(signature.hue).toBe(0)
  expect(signature.mirror).toBe(false)
 }
 const allSignatures=await collectCoverSignatures(allCards)
 const realSignatures=allSignatures.filter(item=>item.title.startsWith(REAL_PREFIX))
 expect(realSignatures,'作品页应有12个非示例作品').toHaveLength(12)
 expect(realSignatures.every(item=>item.kind==='default'),'全部无素材时应显示预分配默认封面').toBe(true)
 const realKeys=realSignatures.map(coverKey)
 expect(new Set(realKeys).size,'12个作品应至少呈现12款不同视觉').toBe(12)
 expect(new Set(realSignatures.map(item=>item.src)).size,'默认封面应轮转6款基础横图').toBe(6)
 expect([...new Set(realSignatures.map(item=>item.src))].sort()).toEqual([...BASE_COVERS].map(name=>`/studio/${name}.svg`).sort())
 const byTitle=new Map(realSignatures.map(item=>[item.title,item]))
 for(let index=1;index<=6;index++){
  const title=`${REAL_PREFIX}${String(index).padStart(2,'0')}`
  expect(byTitle.get(title)?.src,`第 ${index} 个作品应按旧到新轮分 ${BASE_COVERS[index-1]}`).toBe(`/studio/${BASE_COVERS[index-1]}.svg`)
 }
 const secondRound=realSignatures.filter(item=>{
  const index=Number(item.title.slice(REAL_PREFIX.length))
  return index>=7
 })
 expect(secondRound).toHaveLength(6)
 expect(secondRound.some(item=>item.hue!==0),'第二轮起应出现色相变化').toBe(true)
 expect(secondRound.some(item=>item.mirror),'第二轮起应出现水平镜像变体').toBe(true)
 for(const signature of homeSignatures){
  const full=byTitle.get(signature.title)
  expect(full,`首页作品 ${signature.title} 应出现在作品页`).toBeTruthy()
  expect(coverKey(full!),`首页与作品页默认封面应一致：${signature.title}`).toBe(coverKey(signature))
 }

 await page.getByRole('button',{name:'我的创作',exact:true}).click()
 await expect(allCards).toHaveCount(12)
 await ensureCardsLoaded(allCards)
 const filteredSignatures=await collectCoverSignatures(allCards)
 expect(new Map(filteredSignatures.map(item=>[item.title,coverKey(item)]))).toEqual(new Map(realSignatures.map(item=>[item.title,coverKey(item)])))

 const search=page.getByRole('textbox',{name:'搜索作品'})
 await search.fill('封面作品 1')
 await expect(allCards).toHaveCount(3)
 await ensureCardsLoaded(allCards)
 const searchedSignatures=await collectCoverSignatures(allCards)
 expect(searchedSignatures).toHaveLength(3)
 for(const signature of searchedSignatures){
  expect(coverKey(byTitle.get(signature.title)!),`搜索筛选后的默认封面应保持一致：${signature.title}`).toBe(coverKey(signature))
 }
 await search.fill('')
 await expect(allCards).toHaveCount(12)

 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(allCards).toHaveCount(15)
 await ensureCardsLoaded(allCards)
 const reloadedSignatures=(await collectCoverSignatures(allCards)).filter(item=>item.title.startsWith(REAL_PREFIX))
 expect(new Map(reloadedSignatures.map(item=>[item.title,coverKey(item)]))).toEqual(new Map(realSignatures.map(item=>[item.title,coverKey(item)])))

 const newest=makeProjectFixture(13,'2026-01-02T00:00:00Z')
 control.state={...control.state,projects:[newest,...control.state.projects]}
 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(allCards).toHaveCount(16)
 await ensureCardsLoaded(allCards)
 const afterAddSignatures=(await collectCoverSignatures(allCards)).filter(item=>item.title.startsWith(REAL_PREFIX))
 expect(afterAddSignatures).toHaveLength(13)
 const afterAddByTitle=new Map(afterAddSignatures.map(item=>[item.title,coverKey(item)]))
 for(const signature of realSignatures){
  expect(afterAddByTitle.get(signature.title),`最前面新增作品后已有默认封面应保持一致：${signature.title}`).toBe(coverKey(signature))
 }
 expect(afterAddByTitle.get(newest.title),'新增作品应获得默认封面').toBeTruthy()

 await page.goto('/')
 const homeAfterAdd=page.locator('.projects-section .project-card')
 await expect(homeAfterAdd).toHaveCount(3)
 await ensureCardsLoaded(homeAfterAdd)
 const homeAfterSignatures=await collectCoverSignatures(homeAfterAdd)
 expect(homeAfterSignatures[0].title).toBe(newest.title)
 expect(coverKey(homeAfterSignatures[0])).toBe(afterAddByTitle.get(newest.title))
 for(const signature of homeAfterSignatures.slice(1)){
  expect(coverKey(signature),`新增后首页已有作品默认封面应保持一致：${signature.title}`).toBe(coverKey(byTitle.get(signature.title)!))
 }
 expect(control.fileGets).toEqual([])
 expect(control.unexpected).toEqual([])
 expect(control.writes).toEqual([])
 expect(control.external).toEqual([])
})

test('作品图片优先、坏图坏视频回退、其它作品隔离、视频首帧静态图与混合封面截图',async({page,baseURL})=>{
 const realProjects=makeRealProjects(12)
 const baseState=makeWorkspace(realProjects)
 const videoRed:CoverFile={contentType:'video/webm',body:coverWebmBytes('red')}
 const videoGreen:CoverFile={contentType:'video/webm',body:coverWebmBytes('green')}
 const redPng=makePng(64,36,[217,48,37])
 const bluePng=makePng(64,36,[37,99,235])
 const greenPng=makePng(64,36,[31,157,85])
 const brokenImage={contentType:'image/png',body:Buffer.from('not-a-valid-png')}
 const brokenVideo={contentType:'video/webm',body:Buffer.from('not-a-valid-webm')}
 const files:Record<string,CoverFile>={
  '/api/v1/files/file_p12_img_new':{contentType:'image/png',body:redPng},
  '/api/v1/files/file_p12_img_old':{contentType:'image/png',body:bluePng},
  '/api/v1/files/file_p12_video':videoRed,
  '/api/v1/files/file_p11_bad_image':brokenImage,
  '/api/v1/files/file_video_p11_good':videoRed,
  '/api/v1/files/file_p10_bad_image':brokenImage,
  '/api/v1/files/file_p10_bad_video':brokenVideo,
  '/api/v1/files/file_p9_bad_video':brokenVideo,
  '/api/v1/files/file_video_p9_good':videoGreen,
  '/api/v1/files/file_p7_bad_image':brokenImage,
  '/api/v1/files/file_p7_good_image':{contentType:'image/png',body:greenPng},
 }
 const assets:Asset[]=[
  makeAsset('asset_p12_img_old','proj_cover_12','/api/v1/files/file_p12_img_old','image/png','2026-01-05T10:00:00Z'),
  makeAsset('asset_p12_img_new','proj_cover_12','/api/v1/files/file_p12_img_new','image/png','2026-01-05T10:05:00Z'),
  makeAsset('asset_p12_video','proj_cover_12','/api/v1/files/file_p12_video','video/webm','2026-01-05T10:10:00Z'),
  makeAsset('asset_p11_bad_image','proj_cover_11','/api/v1/files/file_p11_bad_image','image/png','2026-01-05T11:05:00Z'),
  makeAsset('asset_p11_video','proj_cover_11','/api/v1/files/file_video_p11_good','video/webm','2026-01-05T11:00:00Z'),
  makeAsset('asset_p10_bad_image','proj_cover_10','/api/v1/files/file_p10_bad_image','image/png','2026-01-05T12:05:00Z'),
  makeAsset('asset_p10_bad_video','proj_cover_10','/api/v1/files/file_p10_bad_video','video/webm','2026-01-05T12:10:00Z'),
  makeAsset('asset_p9_bad_video','proj_cover_09','/api/v1/files/file_p9_bad_video','video/webm','2026-01-05T13:10:00Z'),
  makeAsset('asset_p9_good_video','proj_cover_09','/api/v1/files/file_video_p9_good','video/webm','2026-01-05T13:00:00Z'),
  makeAsset('asset_other_project_image','proj_other','/api/v1/files/file_other_project_image','image/png','2026-01-06T00:00:00Z'),
  makeAsset('asset_other_project_video','proj_other','/api/v1/files/file_other_project_video','video/webm','2026-01-06T00:05:00Z'),
  makeAsset('asset_p8_external','proj_cover_08','https://cdn.example.invalid/p8.png','image/png','2026-01-06T01:00:00Z'),
  makeAsset('asset_p8_protocol_relative','proj_cover_08','//cdn.example.invalid/p8.png','image/png','2026-01-06T01:01:00Z'),
  makeAsset('asset_p8_javascript','proj_cover_08','javascript:alert(1)','image/png','2026-01-06T01:02:00Z'),
  makeAsset('asset_p8_traversal','proj_cover_08','/api/v1/files/../secret','image/png','2026-01-06T01:03:00Z'),
  makeAsset('asset_p8_bad_name','proj_cover_08','/api/v1/files/bad.name','image/png','2026-01-06T01:04:00Z'),
  makeAsset('asset_p8_empty_ref','proj_cover_08','/api/v1/files/','image/png','2026-01-06T01:05:00Z'),
  makeAsset('asset_p8_wrong_prefix','proj_cover_08','/api/v1/assets/not-a-file','image/png','2026-01-06T01:06:00Z'),
  makeAsset('asset_p7_bad_image','proj_cover_07','/api/v1/files/file_p7_bad_image','image/png','2026-01-07T00:05:00Z'),
  makeAsset('asset_p7_good_image','proj_cover_07','/api/v1/files/file_p7_good_image','image/png','2026-01-07T00:00:00Z'),
 ]
 const allowedFileGets=new Set(assets.filter(asset=>asset.projectId.startsWith('proj_cover_')&&VALID_FILE_REF.test(asset.fileRef)).map(asset=>asset.fileRef))
 const control=await installMock(page,baseURL,baseState,files)

 // 无素材基线：记录预分配默认封面。
 await openCoverPage(page)
 const homeCards=page.locator('.projects-section .project-card')
 await expect(homeCards).toHaveCount(3)
 await ensureCardsLoaded(homeCards)
 const baselineHomeSignatures=await collectCoverSignatures(homeCards)
 await page.goto('/projects')
 await expect(page.locator('.projects-page')).toBeVisible()
 const allCards=page.locator('.projects-page .project-grid .project-card')
 await expect(allCards).toHaveCount(15)
 await ensureCardsLoaded(allCards)
 const baselineAllSignatures=(await collectCoverSignatures(allCards)).filter(item=>item.title.startsWith(REAL_PREFIX))
 expect(baselineAllSignatures).toHaveLength(12)
 const baselineByTitle=new Map(baselineAllSignatures.map(item=>[item.title,item]))
 expect(control.fileGets).toEqual([])

 // 加入本作品图片/视频、坏素材、其它作品与外链素材后刷新。
 control.state={...baseState,assets}
 await page.reload()
 await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
 await expect(allCards).toHaveCount(15)

 const card12=projectCard(page,`${REAL_PREFIX}12`)
 const card11=projectCard(page,`${REAL_PREFIX}11`)
 const card10=projectCard(page,`${REAL_PREFIX}10`)
 const card9=projectCard(page,`${REAL_PREFIX}09`)
 const card8=projectCard(page,`${REAL_PREFIX}08`)
 const card7=projectCard(page,`${REAL_PREFIX}07`)
 // 视频候选只在卡片进入视口后懒加载；请求断言前先滚动到各目标卡片。
 for(const target of [card12,card11,card10,card9,card8,card7])await target.scrollIntoViewIfNeeded()
 for(const pathExpected of ['/api/v1/files/file_p12_img_new','/api/v1/files/file_p11_bad_image','/api/v1/files/file_video_p11_good','/api/v1/files/file_p10_bad_image','/api/v1/files/file_p10_bad_video','/api/v1/files/file_p9_bad_video','/api/v1/files/file_video_p9_good','/api/v1/files/file_p7_bad_image','/api/v1/files/file_p7_good_image']){
  await expect.poll(()=>control.fileGets.includes(pathExpected),{timeout:15000,message:`应尝试读取封面素材 ${pathExpected}`}).toBe(true)
 }
 await waitForKind(card12,'image')
 await waitForKind(card11,'video')
 await waitForKind(card10,'default')
 await waitForKind(card9,'video')
 await waitForKind(card8,'default')
 await waitForKind(card7,'image')
 await ensureCardsLoaded(allCards)

 // 本作品图片优先于视频，且图片按 createdAt 新到旧。
 const sig12=(await collectCoverSignatures(card12))[0]
 expect(sig12).toMatchObject({kind:'image',src:'/api/v1/files/file_p12_img_new'})
 // 坏图跳到下一项：坏图之后选择本作品视频。
 const sig11=(await collectCoverSignatures(card11))[0]
 expect(sig11.kind).toBe('video')
 expect(sig11.src).toMatch(/^(data:image\/|blob:)/)
 await ensureCardsLoaded(card11)
 expectRedFrame(await sampleCoverPixel(card11))
 // 坏图与坏视频全部失败后回退预分配默认封面，且与无素材基线一致。
 const sig10=(await collectCoverSignatures(card10))[0]
 expect(sig10.kind).toBe('default')
 expect(coverKey(sig10),'坏图坏视频回退默认封面应与预分配一致').toBe(coverKey(baselineByTitle.get(`${REAL_PREFIX}10`)!))
 // 坏视频跳到下一段有效视频，首帧为绿色静态图。
 const sig9=(await collectCoverSignatures(card9))[0]
 expect(sig9.kind).toBe('video')
 expect(sig9.src).toMatch(/^(data:image\/|blob:)/)
 await ensureCardsLoaded(card9)
 expectGreenFrame(await sampleCoverPixel(card9))
 // 其它作品素材与非法 fileRef 不参与、不请求；回退预分配默认封面。
 const sig8=(await collectCoverSignatures(card8))[0]
 expect(sig8.kind).toBe('default')
 expect(coverKey(sig8),'非法/其它作品素材回退默认封面应与预分配一致').toBe(coverKey(baselineByTitle.get(`${REAL_PREFIX}08`)!))
 // 坏图跳到下一张有效图片。
 const sig7=(await collectCoverSignatures(card7))[0]
 expect(sig7).toMatchObject({kind:'image',src:'/api/v1/files/file_p7_good_image'})
 // 其余无素材作品默认封面与基线一致，示例仍保留原图。
 const afterAllSignatures=await collectCoverSignatures(allCards)
 const afterByTitle=new Map(afterAllSignatures.map(item=>[item.title,item]))
 for(const index of [1,2,3,4,5,6]){
  const title=`${REAL_PREFIX}${String(index).padStart(2,'0')}`
  expect(afterByTitle.get(title)?.kind).toBe('default')
  expect(coverKey(afterByTitle.get(title)!),`素材可用性不应改变预分配默认封面：${title}`).toBe(coverKey(baselineByTitle.get(title)!))
 }
 for(const [title,poster] of [['把时间，留给重要的事','sage'],['普通人的 AI 使用手册','blue'],['一个人的工作室','apricot']] as const){
  const signature=afterByTitle.get(title)!
  expect(signature.kind,'示例无素材保留默认封面').toBe('default')
  expect(signature.src).toBe(`/studio/${poster}.svg`)
  expect(signature.hue).toBe(0)
  expect(signature.mirror).toBe(false)
 }
 for(const requested of control.fileGets){
  expect(allowedFileGets.has(requested),`不得读取其它作品或非法素材：${requested}`).toBe(true)
 }
 for(const forbidden of ['/api/v1/files/file_other_project_image','/api/v1/files/file_other_project_video','/api/v1/files/secret']){
  expect(control.fileGets).not.toContain(forbidden)
 }

 // 首页混合封面：图片、视频静态首帧、默认封面各一，并输出可选截图。
 await page.goto('/')
 const mixedHomeCards=page.locator('.projects-section .project-card')
 await expect(mixedHomeCards).toHaveCount(3)
 const homeCard12=projectCard(page,`${REAL_PREFIX}12`)
 const homeCard11=projectCard(page,`${REAL_PREFIX}11`)
 const homeCard10=projectCard(page,`${REAL_PREFIX}10`)
 for(const target of [homeCard12,homeCard11,homeCard10])await target.scrollIntoViewIfNeeded()
 await waitForKind(homeCard12,'image')
 await waitForKind(homeCard11,'video')
 await waitForKind(homeCard10,'default')
 await expect.poll(()=>control.fileGets.filter(item=>item==='/api/v1/files/file_p10_bad_video').length).toBeGreaterThanOrEqual(1)
 await ensureCardsLoaded(mixedHomeCards)
 const mixedSignatures=await collectCoverSignatures(mixedHomeCards)
 expect(mixedSignatures.map(item=>item.kind)).toEqual(['image','video','default'])
 expect(mixedSignatures[0].src).toBe('/api/v1/files/file_p12_img_new')
 expect(mixedSignatures[1].src).toMatch(/^(data:image\/|blob:)/)
 expect(mixedSignatures[2].kind).toBe('default')
 expect(coverKey(mixedSignatures[2])).toBe(coverKey(baselineByTitle.get(`${REAL_PREFIX}10`)!))
 const baselineHome10=baselineHomeSignatures.find(item=>item.title===`${REAL_PREFIX}10`)
 expect(baselineHome10,'首页基线应包含第10个作品').toBeTruthy()
 expect(coverKey(mixedSignatures[2])).toBe(coverKey(baselineHome10!))
 expectRedFrame(await sampleCoverPixel(homeCard11))
 await maybeShot(page,'home-mixed-image-video-default.png')
 expect(control.fileGets.every(item=>allowedFileGets.has(item))).toBe(true)
 expect(control.unexpected).toEqual([])
 expect(control.writes).toEqual([])
 expect(control.external).toEqual([])
})
