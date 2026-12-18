import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import {createHash} from 'node:crypto'
import {initialState,applyCommand,blankNode,type Catalog,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
let serverState:WorkspaceState
const files=new Map<string,{bytes:Buffer;type:string}>()
let fileSeq=0

function parseUpload(contentType:string,buffer:Buffer){
 const boundary=/boundary=([^;]+)/i.exec(contentType)?.[1]?.replace(/^"|"$/g,'')
 let filename='upload.bin',type='application/octet-stream',bytes=buffer
 if(boundary){
  const marker=Buffer.from('--'+boundary)
  const headerStart=buffer.indexOf(marker)
  if(headerStart>=0){
   const headerEnd=buffer.indexOf('\r\n\r\n',headerStart)
   if(headerEnd>=0){
    const header=buffer.subarray(headerStart,headerEnd).toString('utf8')
    filename=/filename="([^"]*)"/.exec(header)?.[1]??filename
    type=/Content-Type:\s*([^\r\n]+)/i.exec(header)?.[1]?.trim()??type
    const bodyStart=headerEnd+4
    const nextBoundary=buffer.indexOf('\r\n--'+boundary,bodyStart)
    bytes=Buffer.from(buffer.subarray(bodyStart,nextBoundary>=0?nextBoundary:buffer.length))
   }
  }
 }
 return {filename,type,bytes}
}

async function mockServer(page:Page){
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{code:0,data:serverState}}))
 await page.route('**/api/v1/commands',route=>{
  try{
   const command=route.request().postDataJSON()
   serverState=applyCommand(serverState,{type:command.type,payload:command.payload},catalog)
   return route.fulfill({json:{code:0,message:'已保存',data:serverState}})
  }catch(error){
   return route.fulfill({status:400,json:{message:error instanceof Error?error.message:'操作失败'}})
  }
 })
 await page.route('**/api/v1/files',route=>{
  const request=route.request()
  if(request.method()!=='POST')return route.fallback()
  const parsed=parseUpload(request.headers()['content-type']??'',request.postDataBuffer()??Buffer.alloc(0))
  const sha256=createHash('sha256').update(parsed.bytes).digest('hex')
  const fileRef='/api/v1/files/file-'+(++fileSeq)
  files.set(fileRef,{bytes:parsed.bytes,type:parsed.type})
  return route.fulfill({json:{code:0,data:{fileRef,sha256,size:parsed.bytes.length}}})
 })
 await page.route('**/api/v1/files/**',route=>{
  const pathname=new URL(route.request().url()).pathname
  const stored=files.get(pathname)
  if(!stored)return route.fulfill({status:404,json:{message:'文件不存在'}})
  return route.fulfill({status:200,contentType:stored.type,body:stored.bytes})
 })
 await page.route('**/api/v1/projects/*/storyboard',route=>route.fulfill({json:{code:0,data:[]}}))
 await page.route('**/api/v1/comfy-runs**',route=>route.fulfill({json:{code:0,data:new URL(route.request().url()).pathname.endsWith('/readiness')?{enabled:false,online:false,templates:[],message:'隔离测试'}:[]}}))
 await page.route('**/api/v1/visual-jobs**',route=>route.fulfill({json:{code:0,data:new URL(route.request().url()).pathname.endsWith('/readiness')?{online:false,message:'隔离测试',profiles:[]}:[]}}))
}

test.beforeEach(async({page})=>{
 files.clear();fileSeq=0
 const state=initialState(catalog),p=state.projects[0]
 for(const id of Object.keys(p.nodes))p.nodes[id]=blankNode()
 p.nodes.N29={...blankNode(),status:'COMPLETED',revision:1,draft:'原封面草稿',output:'原封面'}
 p.nodes.N30={...blankNode(),status:'COMPLETED',revision:1,draft:'旧配文',output:'旧配文',dependencies:{N29:1}}
 serverState=state
 await mockServer(page)
 await page.goto('/candidates?projectId=sample_focus&node=N32')
})
async function newNeed(page:Page,range=true,consumer=false){await page.getByRole('button',{name:'新建画面需求',exact:true}).click();await page.getByLabel('画面需求名称').fill('第 12 秒的人物表情');await page.getByLabel('画面描述',{exact:true}).fill('表情自然，保持同一人物');expect(await page.getByLabel('所属制作任务',{exact:true}).locator('option').count()).toBe(2);if(range){await page.getByLabel('已确定成片中的目标时间范围').check();await page.getByLabel('目标起点（秒）').fill('12');await page.getByLabel('目标终点（秒）').fill('15')}if(consumer)await page.getByLabel('所属制作任务',{exact:true}).selectOption('N29');await page.getByRole('button',{name:'保存画面需求'}).click()}
async function newBatch(page:Page,kind:string){await page.getByRole('button',{name:'新建候选批次',exact:true}).click();await page.getByLabel('候选类型',{exact:true}).selectOption(kind);await page.getByLabel('外部模型名称与版本').fill('外部测试模型 v1');await page.getByRole('button',{name:'保存批次'}).click()}
async function upload(page:Page,kind:'VIDEO'|'IMAGE'){await page.getByRole('button',{name:'导入候选',exact:true}).click();await page.getByLabel('选择候选文件').setInputFiles(kind==='VIDEO'?[new URL('./fixtures/blue.webm',import.meta.url).pathname.slice(1),new URL('./fixtures/green.webm',import.meta.url).pathname.slice(1)]:new URL('./fixtures/reference.png',import.meta.url).pathname.slice(1));await page.getByRole('button',{name:'上传并登记候选'}).click();await expect(page.locator('.import-results')).toContainText('导入成功');await page.getByRole('button',{name:'关闭',exact:true}).last().click()}
test('制作任务内视频按片段多处采用、图片参考与方案导出',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await newNeed(page);await newBatch(page,'VIDEO');await upload(page,'VIDEO');await expect(page.locator('.video-candidate')).toHaveCount(2);await expect(page.locator('.video-candidate video')).toHaveCount(2)
 const first=page.locator('.video-candidate').filter({hasText:'blue.webm'}),second=page.locator('.video-candidate').filter({hasText:'green.webm'});await first.getByRole('button',{name:'加入对比'}).click();await second.getByRole('button',{name:'加入对比'}).click();await expect(page.locator('.compare-grid video')).toHaveCount(2)
 await first.getByRole('button',{name:'选择采用范围'}).click();await page.getByLabel('素材入点（秒）').fill('0.1');await page.getByLabel('素材出点（秒）').fill('0.3');await page.getByLabel('采用原因').fill('取表情最自然的一段');await page.getByRole('button',{name:'确认采用',exact:true}).click();await expect(page.locator('.placement-row')).toHaveCount(1)
 await first.getByRole('button',{name:'选择采用范围'}).click();await page.getByLabel('素材入点（秒）').fill('0.3');await page.getByLabel('素材出点（秒）').fill('0.5');await page.getByLabel('成片起点（秒）').fill('12.2');await page.getByLabel('采用原因').fill('同一候选用于下一小段');await page.getByRole('button',{name:'确认采用',exact:true}).click();await expect(page.locator('.placement-row')).toHaveCount(2);await expect(first).toContainText('已用 2 处')
 await newBatch(page,'IMAGE');await upload(page,'IMAGE');await expect(page.locator('.video-candidate img')).toBeVisible();await page.locator('.video-candidate').getByRole('button',{name:'选择采用范围'}).click();await page.getByLabel('参考用途',{exact:true}).selectOption('FIRST_FRAME');await page.getByLabel('采用原因').fill('首帧人物参考');await page.getByRole('button',{name:'确认采用',exact:true}).click();await expect(page.locator('.placement-row')).toHaveCount(3);await expect(page.locator('.project-plan')).toContainText('首帧参考')
 const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出采用方案'}).click();const exported=JSON.parse(fs.readFileSync((await(await download).path())!,'utf8'));expect(exported.placements).toHaveLength(3);expect(exported.placements[0].sourceInMs).toBe(100);expect(exported.placements[0].targetEndMs).toBe(12200)
 await page.reload();await expect(page.locator('.placement-row')).toHaveCount(3);expect(serverState.projects[0].nodes.N08.status).toBe('NOT_STARTED');fs.mkdirSync('ui-artifacts',{recursive:true});await page.screenshot({path:'ui-artifacts/visual-workbench-desktop.png',fullPage:true,animations:'disabled'});await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:'ui-artifacts/visual-workbench-mobile.png',fullPage:true,animations:'disabled'});expect(errors).toEqual([])
})
test('制作归属及实际下游复查；撤销和替换保留原产物',async({page})=>{
 await newNeed(page,false,true);await newBatch(page,'IMAGE');await upload(page,'IMAGE');await page.locator('.video-candidate').getByRole('button',{name:'选择采用范围'}).click();await page.getByLabel('采用原因').fill('用于封面风格参考');await page.getByRole('button',{name:'确认采用',exact:true}).click();await expect(page.locator('.placement-row')).toHaveCount(1)
 const state=serverState;expect(state.projects[0].nodes.N29.status).toBe('NEEDS_REVALIDATION');expect(state.projects[0].nodes.N30.status).toBe('NEEDS_REVALIDATION');expect(state.projects[0].nodes.N29.output).toBe('原封面');expect(state.projects[0].nodes.N29.draft).toBe('原封面草稿')
 await page.locator('.placement-row').getByRole('button',{name:'调整范围'}).click();await page.getByLabel('参考用途',{exact:true}).selectOption('STYLE');await page.getByLabel('采用原因').fill('改为风格参考');await page.getByRole('button',{name:'确认采用',exact:true}).click();await expect(page.locator('.placement-row')).toHaveCount(1);await expect(page.locator('.adoption-history')).toContainText('采用历史 · 2 条')
 await page.locator('.placement-row').getByRole('button',{name:'撤销采用'}).click();await page.getByLabel('撤销原因').fill('另选画面');await page.getByRole('button',{name:'确认撤销'}).click();await expect(page.locator('.placement-row')).toHaveCount(0);await expect(page.locator('.video-candidate')).toHaveCount(1)
})

test('抽卡入口限定制作任务，粗剪通过采用方案建立实际引用',async({page})=>{
 await page.goto('/projects/sample_focus?node=N02');await expect(page.getByRole('link',{name:'画面抽卡',exact:true})).toHaveCount(0)
 await page.goto('/projects/sample_focus?node=N27');await page.getByRole('link',{name:'画面抽卡',exact:true}).click();await newNeed(page);await newBatch(page,'VIDEO');await upload(page,'VIDEO')
 await page.locator('.video-candidate').first().getByRole('button',{name:'选择采用范围'}).click();await page.getByLabel('素材入点（秒）').fill('0.1');await page.getByLabel('素材出点（秒）').fill('0.3');await page.getByLabel('采用原因').fill('交给粗剪使用');await page.getByRole('button',{name:'确认采用',exact:true}).click()
 await page.goto('/projects/sample_focus?node=N31');await page.locator('.visual-handoff input[type=checkbox]').check();await page.getByRole('button',{name:'使用所选画面'}).click();const state=serverState;expect(state.projects[0].visualWorkbench!.uses[0].nodeId).toBe('N31');expect(state.projects[0].visualWorkbench!.uses[0].placementIds).toHaveLength(1);expect(state.projects[0].nodes.N31.status).toBe('NOT_STARTED')
})
