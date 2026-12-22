import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import {useIsolatedBackend} from './support/isolated-backend'

/**
 * 全站多路由回归：仅在隔离后端下运行（未隔离自动跳过）。
 * 只做只读访问：同源 GET 放行；写操作与非只读配音动作在浏览器层直接拦截；
 * 外部网络请求全部中止，不调用付费模型、TTS 合成或真实服务。
 * 可选截图：设置环境变量 STUDIO_SITE_SHOT_DIR 指向临时目录后，输出各页整页截图。
 */

useIsolatedBackend()

const SHOT_ROOT=(process.env.STUDIO_SITE_SHOT_DIR??process.env.STUDIO_SHOT_DIR??'').trim()
let shotDirReady=false
const shots:string[]=[]

interface RouteCase{
 name:string
 path:string
 probes:string[]
 counts?:{selector:string;min:number}[]
}

const ROUTES:RouteCase[]=[
 {name:'首页',path:'/',probes:['.app-shell.is-home','.dashboard.page-content','.projects-section','.project-grid','.journey'],counts:[{selector:'.project-grid .project-card',min:3}]},
 {name:'我的作品',path:'/projects',probes:['.projects-page','.project-grid','.new-project-tile'],counts:[{selector:'.project-grid .project-card',min:3}]},
 {name:'作品详情',path:'/projects/sample_ai',probes:['.workspace-page','.workspace-heading','.node-sidebar','.node-editor','.node-inspector'],counts:[{selector:'.node-item',min:49}]},
 {name:'工作流中心',path:'/flows',probes:['.flows-page','.flow-card-grid'],counts:[{selector:'.flow-card-item',min:4}]},
 {name:'模型中心',path:'/models',probes:['.model-summary-strip','.bindings-section','.binding-grid'],counts:[{selector:'.binding-grid > label',min:20}]},
 {name:'协作运行',path:'/runs',probes:['.agent-runs-page','.run-readiness','.run-launch','.run-layout']},
 {name:'画面抽卡',path:'/candidates',probes:['.video-workbench','.wb-heading','.wb-context']},
 {name:'配音工作台',path:'/voice',probes:['.voice-page','.voice-heading','.voice-layout','.voice-audition-shell','[data-testid="voice-audition"]','.voice-library']},
 {name:'灵感收件箱',path:'/ideas',probes:['.idea-composer','.idea-list']},
 {name:'制作流程',path:'/workflow',probes:['.workflow-context','.workflow-stage'],counts:[{selector:'.workflow-row',min:49}]},
 {name:'素材与资产',path:'/library',probes:['.asset-library','.asset-toolbar']},
 {name:'Agent 团队',path:'/agents',probes:['.agent-runtime-explainer','.agent-unit','.agent-card'],counts:[{selector:'.agent-card',min:22}]},
 {name:'工具与环境',path:'/tools',probes:['.tools-grid','.tool-card'],counts:[{selector:'.tool-card',min:6}]},
 {name:'任务中心',path:'/tasks',probes:['.task-list']},
 {name:'待我确认',path:'/approvals',probes:['.approval-list']},
 {name:'经营与复盘',path:'/business',probes:['.business-summary','.ledger-form','.ledger-list']},
 {name:'创作档案',path:'/creator-profile',probes:['.profile-form'],counts:[{selector:'.profile-form textarea',min:6}]},
 {name:'工作区设置',path:'/settings',probes:['.settings-panel'],counts:[{selector:'.settings-panel',min:1}]},
]

const EXPECTED_NAV_PATHS=['/','/projects','/ideas','/workflow','/flows','/library','/voice','/models','/agents','/runs','/tools','/tasks','/approvals','/business','/settings']

// 移动页头留白回归：这些路由均渲染可见的 .page-heading，标题文案块曾因 flex:1 1 320px 在纵向布局下被撑高约 230px。
const HEADING_GAP_ROUTES=[
 {name:'首页',path:'/'},
 {name:'我的作品',path:'/projects'},
 {name:'工作流中心',path:'/flows'},
 {name:'模型中心',path:'/models'},
 {name:'协作运行',path:'/runs'},
 {name:'灵感收件箱',path:'/ideas'},
 {name:'制作流程',path:'/workflow'},
 {name:'素材与资产',path:'/library'},
 {name:'Agent 团队',path:'/agents'},
 {name:'工具与环境',path:'/tools'},
 {name:'任务中心',path:'/tasks'},
 {name:'待我确认',path:'/approvals'},
 {name:'经营与复盘',path:'/business'},
 {name:'创作档案',path:'/creator-profile'},
 {name:'工作区设置',path:'/settings'},
]
// 正常标题块内末行文字到容器底部不应有超过一个操作行高度的空白；修复前实测约 200px 以上。
const MAX_HEADING_TAIL_GAP=32

interface GuardRecord{blockedWrites:string[];blockedExternal:string[]}

function installServiceGuard(page:Page,baseURL:string|undefined):GuardRecord{
 const origin=new URL(baseURL??'http://127.0.0.1:15178').origin
 const record:GuardRecord={blockedWrites:[],blockedExternal:[]}
 // 外部请求：一律中止，避免任何外部素材、付费接口或真实服务被触碰。
 void page.route(url=>['http:','https:'].includes(url.protocol)&&url.origin!==origin,async route=>{
  record.blockedExternal.push(`${route.request().method()} ${route.request().url()}`)
  await route.abort('blockedbyclient')
 })
 // 同源 API：只读 GET 与只读配音查询放行，其余写操作/真实合成动作一律拦截。
 void page.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),method=request.method().toUpperCase()
  if(method==='GET'||method==='HEAD'||method==='OPTIONS'){await route.continue();return}
  if(method==='POST'&&url.pathname==='/api/v1/speech/voice'){
   let action=''
   try{action=String(request.postDataJSON()?.action??'')}catch{/* 非 JSON 请求按危险动作处理 */}
   if(action==='list'||action==='dub_list'){await route.continue();return}
  }
  record.blockedWrites.push(`${method} ${url.pathname}`)
  await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({message:'全站只读回归已拦截写操作或真实服务调用'})})
 })
 return record
}

async function waitWorkspaceReady(page:Page,timeout=12000){
 await page.waitForFunction(()=>document.querySelector('.workspace-note')?.textContent?.includes('远端存储已连接'),undefined,{timeout})
}

async function firstHeadingInfo(page:Page){
 return await page.evaluate(()=>{
  const heading=document.querySelector('main h1') as HTMLElement|null
  if(!heading)return {exists:false,visible:false,top:-1,text:'',fontSize:0}
  const style=getComputedStyle(heading),rect=heading.getBoundingClientRect()
  const visible=style.display!=='none'&&style.visibility!=='hidden'&&rect.width>0&&rect.height>0
  return {exists:true,visible,top:rect.top,left:rect.left,width:rect.width,height:rect.height,text:(heading.textContent??'').replace(/\s+/g,' ').trim(),fontSize:parseFloat(style.fontSize)}
 })
}

interface OverflowElement{tag:string;cls:string;id:string;left:number;right:number;width:number;text:string}
interface OverflowReport{viewportWidth:number;scrollWidth:number;bodyScrollWidth:number;overflow:number;offenders:OverflowElement[]}

async function collectOverflow(page:Page):Promise<OverflowReport>{
 return await page.evaluate(()=>{
  const vw=window.innerWidth,doc=document.documentElement
  const offenders:{tag:string;cls:string;id:string;left:number;right:number;width:number;text:string}[]=[]
  function clippedOrFixed(el:Element){
   let parent=el.parentElement
   while(parent&&parent!==document.body&&parent!==doc){
    const cs=getComputedStyle(parent)
    if(cs.overflowX!=='visible')return true
    if(cs.position==='fixed')return true
    parent=parent.parentElement
   }
   const own=getComputedStyle(el)
   return own.position==='fixed'
  }
  for(const el of Array.from(document.querySelectorAll('body *'))){
   const style=getComputedStyle(el)
   if(style.display==='none'||style.visibility==='hidden'||style.opacity==='0')continue
   const rect=el.getBoundingClientRect()
   if(rect.width<=0||rect.height<=0)continue
   if(rect.right<=vw+1&&rect.left>=-1)continue
   if(clippedOrFixed(el))continue
   offenders.push({
    tag:el.tagName.toLowerCase(),
    cls:(typeof (el as HTMLElement).className==='string'?(el as HTMLElement).className:'').replace(/\s+/g,' ').trim().slice(0,80),
    id:el.id??'',
    left:Math.round(rect.left*10)/10,
    right:Math.round(rect.right*10)/10,
    width:Math.round(rect.width*10)/10,
    text:(el.textContent??'').replace(/\s+/g,' ').trim().slice(0,32),
   })
  }
  offenders.sort((a,b)=>(b.right-vw)-(a.right-vw))
  return {viewportWidth:vw,scrollWidth:doc.scrollWidth,bodyScrollWidth:document.body.scrollWidth,overflow:doc.scrollWidth-vw,offenders:offenders.slice(0,15)}
 })
}

function overflowFailure(route:RouteCase,viewport:{id:string;width:number;height:number},report:OverflowReport){
 const lines=report.offenders.length
  ?report.offenders.map(item=>`  - <${item.tag}${item.id?` id="${item.id}"`:''}${item.cls?` class="${item.cls}"`:''}> left=${item.left} right=${item.right} width=${item.width}${item.text?` text="${item.text}"`:''}`)
  :['  - 未定位到未裁剪的越界元素，请检查 html/body 或固定定位层']
 return `路由 ${route.path}（${route.name}）在 ${viewport.id}（${viewport.width}×${viewport.height}）出现整页横向溢出：scrollWidth=${report.scrollWidth}, innerWidth=${report.viewportWidth}, bodyScrollWidth=${report.bodyScrollWidth}\n${lines.join('\n')}`
}

function routeSlug(routePath:string){
 if(routePath==='/')return 'home'
 return routePath.replace(/^\//,'').replace(/[^a-z0-9]+/gi,'_').replace(/_+$/,'').toLowerCase()
}

const LIGHT_ROOT_TOKENS={bg:'#F4F6FA',ink:'#18213D',surface:'#fff',muted:'#596781',line:'#DFE5F0',accent:'#5146E5',soft:'#EEEDFF',green:'#08775D',radius:'14px'}

function parseCssColor(value:string){
 const match=value.match(/rgba?\(([^)]+)\)/i)
 if(!match)return null
 const parts=match[1].split(/[\s,/]+/).filter(Boolean).map(Number)
 if(parts.length<3||parts.slice(0,3).some(Number.isNaN))return null
 return {r:parts[0],g:parts[1],b:parts[2],a:parts.length>3?parts[3]:1}
}
function relativeLuminance(value:string){
 const color=parseCssColor(value)
 if(!color)return -1
 const channel=(raw:number)=>{
  const normalized=raw/255
  return normalized<=0.03928?normalized/12.92:Math.pow((normalized+0.055)/1.055,2.4)
 }
 return 0.2126*channel(color.r)+0.7152*channel(color.g)+0.0722*channel(color.b)
}
function contrastRatio(foreground:string,background:string){
 const fg=relativeLuminance(foreground),bg=relativeLuminance(background)
 if(fg<0||bg<0)return 0
 return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05)
}

async function collectThemeSnapshot(page:Page){
 return await page.evaluate(()=>{
  const parse=(value:string)=>{
   const match=value.match(/rgba?\(([^)]+)\)/i)
   if(!match)return null
   const parts=match[1].split(/[\s,/]+/).filter(Boolean).map(Number)
   if(parts.length<3||parts.slice(0,3).some(Number.isNaN))return null
   return {r:parts[0],g:parts[1],b:parts[2],a:parts.length>3?parts[3]:1}
  }
  const composite=(top:{r:number;g:number;b:number;a:number},bottom:{r:number;g:number;b:number;a:number})=>{
   const alpha=top.a+bottom.a*(1-top.a)
   const mix=(foreground:number,background:number)=>alpha===0?0:(foreground*top.a+background*bottom.a*(1-top.a))/alpha
   return {r:mix(top.r,bottom.r),g:mix(top.g,bottom.g),b:mix(top.b,bottom.b),a:alpha}
  }
  const effectiveBackground=(element:Element|null)=>{
   if(!element)return 'rgba(0, 0, 0, 0)'
   const chain:Element[]=[]
   for(let node:Element|null=element;node;node=node.parentElement)chain.unshift(node)
   let result={r:255,g:255,b:255,a:1}
   for(const node of chain){
    const color=parse(getComputedStyle(node).backgroundColor)
    if(!color||color.a===0)continue
    result=composite(color,result)
   }
   return `rgb(${Math.round(result.r)}, ${Math.round(result.g)}, ${Math.round(result.b)})`
  }
  const rootStyle=getComputedStyle(document.documentElement)
  const shell=document.querySelector('.app-shell')
  const content=document.querySelector('main .page-content')
  const sidebar=document.querySelector('.sidebar')
  const topbar=document.querySelector('.topbar')
  const headingEl=document.querySelector('.page-heading h1')??document.querySelector('main h1')
  const bodyStyle=getComputedStyle(document.body)
  const navLinks=Array.from(document.querySelectorAll('#app-sidebar nav[aria-label="主导航"] a.nav-item, #app-sidebar .sidebar-bottom a.nav-item')) as HTMLElement[]
  const primaryButton=Array.from(document.querySelectorAll('.dashboard button.btn.primary')).find(el=>(el.textContent??'').includes('新建作品')) as HTMLElement|undefined
  const primaryStyle=primaryButton?getComputedStyle(primaryButton):null
  return {
   tokens:{bg:rootStyle.getPropertyValue('--bg').trim(),ink:rootStyle.getPropertyValue('--ink').trim(),surface:rootStyle.getPropertyValue('--surface').trim(),muted:rootStyle.getPropertyValue('--muted').trim(),line:rootStyle.getPropertyValue('--line').trim(),accent:rootStyle.getPropertyValue('--accent').trim(),soft:rootStyle.getPropertyValue('--soft').trim(),green:rootStyle.getPropertyValue('--green').trim(),radius:rootStyle.getPropertyValue('--radius').trim()},
   shellIsHome:shell?.classList.contains('is-home')??false,
   contentClasses:(content as HTMLElement|null)?.className??'',
   contentBg:effectiveBackground(content),
   sidebarBg:effectiveBackground(sidebar),
   topbarBg:effectiveBackground(topbar),
   headingColor:headingEl?getComputedStyle(headingEl).color:'',
   headingFontSize:headingEl?parseFloat(getComputedStyle(headingEl).fontSize):0,
   bodyFontSize:parseFloat(bodyStyle.fontSize),
   nav:navLinks.map(el=>{
    const style=getComputedStyle(el)
    return {
     name:(el.textContent??'').replace(/\s+/g,' ').trim(),
     active:el.classList.contains('active'),
     color:style.color,
     bg:effectiveBackground(el),
    }
   }),
   primary:primaryButton&&primaryStyle?{color:primaryStyle.color,bg:effectiveBackground(primaryButton),backgroundImage:primaryStyle.backgroundImage}:null,
  }
 })
}

async function captureRoute(page:Page,viewportId:string,route:RouteCase){
 if(!SHOT_ROOT)return
 if(!shotDirReady){fs.mkdirSync(SHOT_ROOT,{recursive:true});shotDirReady=true;console.log('全站截图临时目录：'+SHOT_ROOT)}
 const file=path.join(SHOT_ROOT,`${viewportId}-${routeSlug(route.path)}.png`)
 await page.screenshot({path:file,fullPage:true,animations:'disabled',caret:'hide'})
 shots.push(file)
}

interface RouteCheckResult{route:string;name:string;h1:string;h1Top:number;scrollWidth:number;innerWidth:number;offenders:number;issues:string[]}

async function auditRoute(page:Page,viewport:{id:string;width:number;height:number},route:RouteCase,pageErrors:string[]):Promise<RouteCheckResult>{
 const issues:string[]=[]
 pageErrors.length=0
 try{
  await page.goto(route.path,{waitUntil:'domcontentloaded'})
  try{await waitWorkspaceReady(page)}catch{issues.push(`工作区未连接或页面未就绪（${route.path}）`)}
  // 真实主内容：所有声明的主内容容器可见。
  for(const selector of route.probes){
   try{await page.locator(selector).first().waitFor({state:'visible',timeout:5000})}
   catch{issues.push(`主内容未可见：${selector} 在 ${route.path} 未出现或不可见`)}
  }
  for(const item of route.counts??[]){
   try{await page.waitForFunction(({selector,min})=>document.querySelectorAll(selector).length>=min,{selector:item.selector,min:item.min},{timeout:4000})}
   catch{
    const actual=await page.locator(item.selector).count()
    issues.push(`主内容数量不足：${item.selector} 在 ${route.path} 期望至少 ${item.min} 个，实际 ${actual} 个`)
   }
  }
  const heading=await firstHeadingInfo(page)
  if(!heading.exists||!heading.visible)issues.push(`缺少可见的主标题 h1：${route.path}`)
  else if(heading.top<0||heading.top>viewport.height-24)issues.push(`主标题 h1 未出现在首屏：${route.path} top=${Math.round(heading.top)}`)
  await page.waitForTimeout(120)
  const overflow=await collectOverflow(page)
  if(overflow.scrollWidth>overflow.viewportWidth+1)issues.push(overflowFailure(route,viewport,overflow))
  if(pageErrors.length)issues.push(`页面脚本错误：${pageErrors.join(' | ')}`)
  // 有环境变量指定目录时，无论是否发现问题都保留截图，便于总控定位审美与溢出问题。
  await captureRoute(page,viewport.id,route)
  return {route:route.path,name:route.name,h1:heading.text,h1Top:Math.round(heading.top),scrollWidth:overflow.scrollWidth,innerWidth:overflow.viewportWidth,offenders:overflow.offenders.length,issues}
 }catch(error){
  const message=error instanceof Error?error.message.split('\n')[0]:String(error)
  issues.push(`路由检查中断：${message}`)
  return {route:route.path,name:route.name,h1:'',h1Top:-1,scrollWidth:-1,innerWidth:viewport.width,offenders:-1,issues}
 }
}

function issueReport(viewport:{id:string;width:number;height:number},results:RouteCheckResult[],guard:GuardRecord){
 const failed=results.filter(item=>item.issues.length)
 const lines=[`${viewport.id} 共检查 ${results.length} 条路由，${failed.length} 条存在问题`]
 for(const item of failed)lines.push(`- ${item.route}（${item.name}）：\n  ${item.issues.join('\n  ')}`)
 if(guard.blockedWrites.length)lines.push(`- 被拦截的写入/真实服务调用：${guard.blockedWrites.join('、')}`)
 if(guard.blockedExternal.length)lines.push(`- 被中止的外部请求：${guard.blockedExternal.join('、')}`)
 return lines.join('\n')
}

async function auditAllRoutes(page:Page,viewport:{id:string;width:number;height:number},baseURL:string|undefined){
 test.setTimeout(240_000)
 const pageErrors:string[]=[]
 page.on('pageerror',error=>pageErrors.push(error.message))
 const guard=installServiceGuard(page,baseURL)
 const results:RouteCheckResult[]=[]
 for(const route of ROUTES)results.push(await auditRoute(page,viewport,route,pageErrors))
 await test.info().attach(`studio-site-${viewport.id}-report.json`,{body:JSON.stringify({viewport,results,guard,shots},null,2),contentType:'application/json'})
 const failures=results.filter(item=>item.issues.length)
 expect(guard.blockedWrites,'只读巡检不得触发写操作、付费模型或真实 TTS 合成').toEqual([])
 expect(guard.blockedExternal,'页面不得发起外部网络请求').toEqual([])
 expect(failures,issueReport(viewport,results,guard)).toEqual([])
}

interface HeadingGapSpot{
 headingClass:string
 found:boolean
 titleClass:string
 titleHeight:number
 titleBottom:number
 lastTag:string
 lastClass:string
 lastText:string
 lastBottom:number
 tailPx:number
}

async function measurePageHeadingGaps(page:Page):Promise<HeadingGapSpot[]>{
 return await page.evaluate(()=>{
  const round=(value:number)=>Math.round(value*10)/10
  const isVisible=(el:Element)=>{
   const cs=getComputedStyle(el),rect=el.getBoundingClientRect()
   return cs.display!=='none'&&cs.visibility!=='hidden'&&rect.width>0&&rect.height>0
  }
  const classText=(el:Element)=>typeof el.className==='string'?el.className:''
  const headings=Array.from(document.querySelectorAll('.page-heading')).filter(isVisible)
  return headings.map(heading=>{
   const children=Array.from(heading.children)
   const titleBlock=children.find(el=>el.tagName==='DIV'&&el.querySelector('h1'))??children.find(el=>el.querySelector('h1'))??null
   const base:HeadingGapSpot={
    headingClass:classText(heading),
    found:false,
    titleClass:titleBlock?classText(titleBlock):'',
    titleHeight:0,
    titleBottom:0,
    lastTag:'',
    lastClass:'',
    lastText:'',
    lastBottom:0,
    tailPx:0,
   }
   if(!titleBlock)return base
   const titleRect=titleBlock.getBoundingClientRect()
   base.titleHeight=round(titleRect.height)
   base.titleBottom=round(titleRect.bottom)
   // 只取标题文案块里的标题与摘要，动作按钮/操作行不参与，避免把正常操作行间距误判为空白。
   const candidates=Array.from(titleBlock.querySelectorAll('h1, p, .page-eyebrow')).filter(el=>{
    if(el.closest('button, a, .btn, .heading-actions, .actions'))return false
    if(!isVisible(el))return false
    return (el.textContent??'').trim().length>0
   })
   if(!candidates.length)return base
   let last=candidates[0],lastBottom=last.getBoundingClientRect().bottom
   for(const el of candidates){
    const bottom=el.getBoundingClientRect().bottom
    if(bottom>lastBottom+0.5){last=el;lastBottom=bottom}
   }
   return {
    ...base,
    found:true,
    lastTag:last.tagName.toLowerCase(),
    lastClass:classText(last),
    lastText:(last.textContent??'').replace(/\s+/g,' ').trim().slice(0,28),
    lastBottom:round(lastBottom),
    tailPx:round(titleRect.bottom-lastBottom),
   }
  })
 })
}

interface HeadingGapRecord{route:string;name:string;spots:HeadingGapSpot[];problems:string[]}

async function auditHeadingGaps(page:Page,viewport:{id:string;width:number;height:number},baseURL:string|undefined){
 test.setTimeout(240_000)
 const guard=installServiceGuard(page,baseURL)
 const records:HeadingGapRecord[]=[]
 for(const route of HEADING_GAP_ROUTES){
  const problems:string[]=[]
  let spots:HeadingGapSpot[]=[]
  try{
   await page.goto(route.path,{waitUntil:'domcontentloaded'})
   await waitWorkspaceReady(page)
   await page.locator('.page-heading').first().waitFor({state:'visible',timeout:5000})
   await page.waitForTimeout(80)
   spots=await measurePageHeadingGaps(page)
   if(!spots.length)problems.push('未找到可见的 .page-heading 标题区')
   for(const spot of spots){
    if(!spot.found){problems.push('.page-heading 缺少标题文案块或可见的标题/摘要');continue}
    if(spot.tailPx>MAX_HEADING_TAIL_GAP){
     problems.push(`标题文案块底部比末个可见标题/摘要多出 ${spot.tailPx}px（容差 ${MAX_HEADING_TAIL_GAP}px）：标题块 class="${spot.titleClass}" 高度 ${spot.titleHeight}px，末个可见元素为 <${spot.lastTag}${spot.lastClass?` class="${spot.lastClass}"`:''}>“${spot.lastText}”，疑似 flex-basis:320px 在移动端纵向布局下撑高标题块`)
    }
   }
  }catch(error){
   problems.push(`页头留白测量失败：${error instanceof Error?error.message.split('\n')[0]:String(error)}`)
  }
  records.push({route:route.path,name:route.name,spots,problems})
 }
 await test.info().attach(`studio-site-heading-gap-${viewport.id}.json`,{body:JSON.stringify({viewport,records,guard},null,2),contentType:'application/json'})
 const failed=records.filter(item=>item.problems.length)
 const lines=[`${viewport.id} 页头留白回归：检查 ${records.length} 条路由，${failed.length} 条路由存在异常`]
 for(const item of failed)lines.push(`- ${item.route}（${item.name}）：\n  ${item.problems.join('\n  ')}`)
 expect(guard.blockedWrites,'只读巡检不得触发写操作或真实服务调用').toEqual([])
 expect(guard.blockedExternal,'页面不得发起外部网络请求').toEqual([])
 expect(failed,lines.join('\n')).toEqual([])
}

interface NavLink{name:string;href:string}
async function collectNavLinks(page:Page):Promise<NavLink[]>{
 return await page.$$eval('#app-sidebar nav[aria-label="主导航"] a.nav-item, #app-sidebar .sidebar-bottom a.nav-item',els=>els.map(el=>({
  href:el.getAttribute('href')??'',
  name:(el.textContent??'').replace(/\s+/g,' ').trim(),
 })))
}

async function openMobileSidebar(page:Page){
 const sidebar=page.locator('#app-sidebar')
 if(await sidebar.evaluate(el=>el.classList.contains('expanded')))return
 await page.getByRole('button',{name:'打开菜单'}).click()
 await expect(sidebar).toHaveClass(/expanded/)
 await expect.poll(async()=>{
  const box=await sidebar.boundingBox()
  return box?Math.round(box.x):-999
 }).toBeGreaterThanOrEqual(-1)
}

async function expectActiveHeading(page:Page){
 await expect(page.locator('main h1').first()).toBeVisible()
}

async function clickNavLink(page:Page,link:NavLink){
 const target=page.locator(`#app-sidebar a.nav-item[href="${link.href}"]`)
 await target.click()
 await expect.poll(()=>new URL(page.url()).pathname).toBe(link.href)
 await expect(target).toHaveClass(/active/)
 await expect(target).toHaveAttribute('aria-current','page')
 await expectActiveHeading(page)
}

function announceShotDir(){
 if(!SHOT_ROOT)return
 if(!shotDirReady){fs.mkdirSync(SHOT_ROOT,{recursive:true});shotDirReady=true}
 console.log('全站截图临时目录：'+SHOT_ROOT)
}

test.beforeEach(async({page})=>{
 // 尊重减少动态：关闭过渡和 GSAP 入场动画，截图稳定且不依赖运动。
 await page.emulateMedia({reducedMotion:'reduce'})
})

test.describe('桌面 1366×850',()=>{
 test.use({viewport:{width:1366,height:850}})
 const viewport={id:'desktop-1366',width:1366,height:850}

 test('共享外壳：根浅色变量、暗色首页导航对比度、浅色内页、键盘焦点与主操作',async({page,baseURL})=>{
  const guard=installServiceGuard(page,baseURL)
  await page.goto('/',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  await expect(page.locator('.app-shell')).toHaveClass(/\bis-home\b/)
  await expect(page.locator('.dashboard.page-content')).toBeVisible()
  const heading=page.locator('.page-heading h1')
  await expect(heading).toBeVisible()
  await expect(heading).toHaveText('今天想创作什么？')
  const home=await collectThemeSnapshot(page)
  expect(home.tokens,'根浅色 token 约定保持').toEqual(LIGHT_ROOT_TOKENS)
  expect(home.shellIsHome).toBe(true)
  expect(home.contentClasses.split(/\s+/)).toEqual(expect.arrayContaining(['dashboard','page-content']))
  expect(home.contentBg,'首页应使用协议深色底 #121214').toBe('rgb(18, 18, 20)')
  const sidebarLuminance=relativeLuminance(home.sidebarBg)
  expect(sidebarLuminance,'首页导航背景应为可解析实色').toBeGreaterThanOrEqual(0)
  expect(sidebarLuminance,'首页导航背景应为深色').toBeLessThan(0.1)
  const homeTopbarLuminance=relativeLuminance(home.topbarBg)
  expect(homeTopbarLuminance,'首页顶栏背景应为可解析实色').toBeGreaterThanOrEqual(0)
  expect(homeTopbarLuminance,'首页顶栏应融入暗色首页').toBeLessThan(0.2)
  expect(home.bodyFontSize).toBeGreaterThanOrEqual(14)
  expect(home.headingFontSize).toBeGreaterThanOrEqual(24)
  expect(relativeLuminance(home.headingColor),'首页主标题应为浅色文字').toBeGreaterThan(0.5)
  expect(contrastRatio(home.headingColor,home.contentBg),'首页主标题与深色背景对比度应充分').toBeGreaterThanOrEqual(7)
  expect(home.nav.length).toBeGreaterThanOrEqual(EXPECTED_NAV_PATHS.length)
  for(const item of home.nav){
   expect(item.name,'导航项需要有可访问名称').not.toBe('')
   expect(contrastRatio(item.color,item.bg),`首页导航项「${item.name}」文字与背景对比度不足`).toBeGreaterThanOrEqual(4.5)
  }
  expect(home.nav.some(item=>item.active&&item.name.includes('创作工作台')),'首页应高亮当前导航项').toBe(true)
  const homePrimary=page.getByRole('button',{name:'新建作品',exact:true}).and(page.locator('.dashboard .btn.primary'))
  await expect(homePrimary).toBeVisible()
  await expect(homePrimary).toHaveClass(/\bprimary\b/)
  expect(home.primary,'首页主操作应为 .btn.primary').not.toBeNull()
  if(home.primary){
   expect(parseCssColor(home.primary.color),'首页主操作文字颜色应可解析').not.toBeNull()
   if(home.primary.backgroundImage==='none'){
    expect(contrastRatio(home.primary.color,home.primary.bg),'首页主操作文字与按钮背景对比度应充分').toBeGreaterThanOrEqual(4.5)
   }
  }
  // 键盘焦点：Tab 首先到达跳到主内容链接，再到达品牌链接，轮廓清晰可见。
  await page.evaluate(()=>{(document.activeElement as HTMLElement|null)?.blur()})
  await page.keyboard.press('Tab')
  const firstFocus=await page.evaluate(()=>{
   const el=document.activeElement as HTMLElement|null
   if(!el)return null
   const cs=getComputedStyle(el)
   return {cls:el.className,outlineStyle:cs.outlineStyle,outlineWidth:parseFloat(cs.outlineWidth),outlineColor:cs.outlineColor}
  })
  expect(firstFocus?.cls).toContain('skip-link')
  expect(firstFocus?.outlineStyle).toBe('solid')
  expect(firstFocus?.outlineWidth??0).toBeGreaterThanOrEqual(2)
  await page.keyboard.press('Tab')
  const secondFocus=await page.evaluate(()=>{
   const el=document.activeElement as HTMLElement|null
   if(!el)return null
   const cs=getComputedStyle(el)
   return {cls:el.className,outlineStyle:cs.outlineStyle,outlineWidth:parseFloat(cs.outlineWidth)}
  })
  expect(secondFocus?.cls).toContain('brand')
  expect(secondFocus?.outlineStyle).toBe('solid')
  expect(secondFocus?.outlineWidth??0).toBeGreaterThanOrEqual(2)
  // 减少动态：过渡被压缩。
  const transitionMs=await page.evaluate(()=>{
   const el=document.querySelector('.project-card') as HTMLElement|null
   if(!el)return 0
   const value=getComputedStyle(el).transitionDuration.split(',')[0].trim()
   return value.endsWith('ms')?parseFloat(value):parseFloat(value)*1000
  })
  expect(transitionMs).toBeLessThanOrEqual(1)
  // 内页保持浅色：不套用首页暗色外壳，根浅色变量、浅色页面底、浅色顶栏与深色标题保持。
  await page.goto('/projects',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  await expect(page.locator('.projects-page')).toBeVisible()
  await expect(page.locator('.app-shell')).not.toHaveClass(/\bis-home\b/)
  const inner=await collectThemeSnapshot(page)
  expect(inner.tokens,'内页根浅色 token 约定保持').toEqual(LIGHT_ROOT_TOKENS)
  expect(inner.shellIsHome).toBe(false)
  expect(inner.contentClasses).toContain('projects-page')
  const innerLuminance=relativeLuminance(inner.contentBg)
  expect(innerLuminance,'内页背景应为可解析实色').toBeGreaterThanOrEqual(0)
  expect(innerLuminance,'内页背景保持浅色').toBeGreaterThan(0.8)
  const innerTopbarLuminance=relativeLuminance(inner.topbarBg)
  expect(innerTopbarLuminance,'内页顶栏背景应为可解析实色').toBeGreaterThanOrEqual(0)
  expect(innerTopbarLuminance,'内页顶栏保持浅色').toBeGreaterThan(0.8)
  expect(relativeLuminance(inner.headingColor),'内页主标题应为深色文字').toBeLessThan(0.2)
  expect(contrastRatio(inner.headingColor,inner.contentBg),'内页主标题与浅色背景对比度应充分').toBeGreaterThanOrEqual(7)
  expect(guard.blockedWrites).toEqual([])
  expect(guard.blockedExternal).toEqual([])
 })

 test('侧栏导航逐项可达，画面抽卡与创作档案入口可用',async({page,baseURL})=>{
  test.setTimeout(180_000)
  const guard=installServiceGuard(page,baseURL)
  await page.goto('/',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  const links=await collectNavLinks(page)
  expect(links.map(item=>item.href)).toEqual(expect.arrayContaining(EXPECTED_NAV_PATHS))
  for(const link of links)expect(link.name,'侧栏链接需要有可访问名称').not.toBe('')
  for(const link of links)await clickNavLink(page,link)
  // 创作档案：通过侧栏工作空间切换按钮到达。
  await page.locator('.workspace-switch').click()
  await expect.poll(()=>new URL(page.url()).pathname).toBe('/creator-profile')
  await expect(page.locator('.profile-form')).toBeVisible()
  // 画面抽卡：从作品 N27 的快捷入口到达。
  await page.goto('/projects/sample_ai?node=N27',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  const candidatesLink=page.locator('.workspace-heading .heading-actions').getByRole('link',{name:'画面抽卡',exact:true})
  await expect(candidatesLink).toBeVisible()
  await candidatesLink.click()
  await expect.poll(()=>new URL(page.url()).pathname).toBe('/candidates')
  await expect(page.locator('.video-workbench')).toBeVisible()
  expect(guard.blockedWrites).toEqual([])
  expect(guard.blockedExternal).toEqual([])
 })

 test('全部路由主内容可见且无整页横向溢出',async({page,baseURL})=>{
  await auditAllRoutes(page,viewport,baseURL)
 })
})

test.describe('移动 390×844',()=>{
 test.use({viewport:{width:390,height:844}})
 const viewport={id:'mobile-390',width:390,height:844}

 test('移动 390：抽屉导航逐项可达、触控尺寸与关闭方式',async({page,baseURL})=>{
  test.setTimeout(240_000)
  announceShotDir()
  const guard=installServiceGuard(page,baseURL)
  await page.goto('/',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  const menuButton=page.getByRole('button',{name:'打开菜单'})
  await expect(menuButton).toBeVisible()
  const box=await menuButton.boundingBox()
  expect(box?.width??0).toBeGreaterThanOrEqual(40)
  expect(box?.height??0).toBeGreaterThanOrEqual(40)
  await openMobileSidebar(page)
  // 触控目标：抽屉导航项高度不小于 44px，且不超出视口宽度。
  const navMetrics=await page.$$eval('#app-sidebar a.nav-item',els=>els.map(el=>{
   const rect=el.getBoundingClientRect()
   return {height:rect.height,left:rect.left,right:rect.right}
  }))
  expect(navMetrics.length).toBeGreaterThanOrEqual(EXPECTED_NAV_PATHS.length)
  for(const metric of navMetrics){
   expect(metric.height).toBeGreaterThanOrEqual(44)
   expect(metric.left).toBeGreaterThanOrEqual(-1)
   expect(metric.right).toBeLessThanOrEqual(390)
  }
  // Esc 关闭抽屉并把焦点还给打开按钮。
  await page.keyboard.press('Escape')
  await expect(page.locator('#app-sidebar')).not.toHaveClass(/expanded/)
  await expect.poll(()=>page.evaluate(()=>document.activeElement?.getAttribute('aria-label')??'')).toBe('打开菜单')
  // 抽屉关闭按钮同样可关闭。
  await openMobileSidebar(page)
  await page.locator('#app-sidebar button[aria-label="关闭菜单"]').click()
  await expect(page.locator('#app-sidebar')).not.toHaveClass(/expanded/)
  const links=await collectNavLinks(page)
  expect(links.map(item=>item.href)).toEqual(expect.arrayContaining(EXPECTED_NAV_PATHS))
  for(const link of links){
   await openMobileSidebar(page)
   await page.locator(`#app-sidebar a.nav-item[href="${link.href}"]`).click()
   await expect.poll(()=>new URL(page.url()).pathname).toBe(link.href)
   await expect(page.locator('#app-sidebar')).not.toHaveClass(/expanded/)
   await expectActiveHeading(page)
  }
  // 工作空间切换可到创作档案。
  await openMobileSidebar(page)
  await page.locator('.workspace-switch').click()
  await expect.poll(()=>new URL(page.url()).pathname).toBe('/creator-profile')
  await expect(page.locator('.profile-form')).toBeVisible()
  expect(guard.blockedWrites).toEqual([])
  expect(guard.blockedExternal).toEqual([])
 })

 test('移动 390：全部路由主内容可见且无整页横向溢出',async({page,baseURL})=>{
  await auditAllRoutes(page,viewport,baseURL)
 })

 test('移动 390：页头标题块末行与容器底部无多余留白（flex-basis 320px 回归）',async({page,baseURL})=>{
  await auditHeadingGaps(page,viewport,baseURL)
 })
})

test.describe('窄屏 320×720',()=>{
 test.use({viewport:{width:320,height:720}})
 const viewport={id:'mobile-320',width:320,height:720}

 test('窄屏 320：抽屉导航可达、长中文与 ID 不撑破页面',async({page,baseURL})=>{
  test.setTimeout(240_000)
  announceShotDir()
  const guard=installServiceGuard(page,baseURL)
  await page.goto('/',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  const menuButton=page.getByRole('button',{name:'打开菜单'})
  const box=await menuButton.boundingBox()
  expect(box?.width??0).toBeGreaterThanOrEqual(40)
  expect(box?.height??0).toBeGreaterThanOrEqual(40)
  await openMobileSidebar(page)
  const sidebarBox=await page.locator('#app-sidebar').boundingBox()
  expect(sidebarBox?.x??-1).toBeGreaterThanOrEqual(-1)
  expect((sidebarBox?.x??0)+(sidebarBox?.width??0)).toBeLessThanOrEqual(321)
  const links=await collectNavLinks(page)
  expect(links.map(item=>item.href)).toEqual(expect.arrayContaining(EXPECTED_NAV_PATHS))
  for(const link of links){
   await openMobileSidebar(page)
   await page.locator(`#app-sidebar a.nav-item[href="${link.href}"]`).click()
   await expect.poll(()=>new URL(page.url()).pathname).toBe(link.href)
   await expect(page.locator('#app-sidebar')).not.toHaveClass(/expanded/)
   await expectActiveHeading(page)
   const overflow=await collectOverflow(page)
   expect(overflow.scrollWidth,overflowFailure({name:link.name,path:link.href,probes:[]},viewport,overflow)).toBeLessThanOrEqual(viewport.width+1)
  }
  // 作品详情页长标题与长 ID 不撑破整页。
  await page.goto('/projects/sample_ai?node=N28',{waitUntil:'domcontentloaded'})
  await waitWorkspaceReady(page)
  const workspaceOverflow=await collectOverflow(page)
  expect(workspaceOverflow.scrollWidth,overflowFailure({name:'作品详情',path:'/projects/sample_ai?node=N28',probes:[]},viewport,workspaceOverflow)).toBeLessThanOrEqual(viewport.width+1)
  expect(guard.blockedWrites).toEqual([])
  expect(guard.blockedExternal).toEqual([])
 })

 test('窄屏 320：全部路由主内容可见且无整页横向溢出',async({page,baseURL})=>{
  await auditAllRoutes(page,viewport,baseURL)
 })

 test('窄屏 320：页头标题块末行与容器底部无多余留白（flex-basis 320px 回归）',async({page,baseURL})=>{
  await auditHeadingGaps(page,viewport,baseURL)
 })
})
