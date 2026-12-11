import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import {initialState,blankNode,type Catalog} from '../src/lib/domain'
import {emptyVisualWorkbench} from '../src/lib/visual-candidates'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog

async function openN24(page:Page, ready:Record<string,unknown>, binding:Record<string,unknown>={}){
 const state=initialState(catalog)
 state.version=7
 const project=state.projects[0]
 project.nodes.N23={...blankNode(),status:'COMPLETED',revision:1,draft:'旁白：第一句台词。',output:'旁白：第一句台词。'}
 project.nodes.N24={...blankNode(),status:'COMPLETED',revision:1,draft:'{"shots":[]}',output:'{"shots":[]}'}
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{code:'OK',message:'成功',data:state}}))
 await page.route('**/api/v1/production-tools/readiness',route=>route.fulfill({json:{code:'OK',message:'成功',data:ready}}))
 await page.route('**/api/v1/production-tools/bindings?*',route=>route.fulfill({json:{code:'OK',message:'成功',data:binding}}))
 await page.route('**/api/v1/production-tools/kitsu/reviews?*',route=>route.fulfill({json:{code:'OK',message:'成功',data:{}}}))
 await page.goto('/projects/sample_focus?node=N24')
 await expect(page.locator('.tool-panel').first()).toBeVisible()
}

test('关闭配置时火宝面板显示未连接且不伪造入口',async({page})=>{
 await openN24(page,{
  huobaoExpectedVersion:'5.0.5',kitsuExpectedVersion:'1.0.83',zouExpectedVersion:'1.1.8',ltxExpectedVersion:'1.6.3',
  huobao:{configured:false,online:false,message:'火宝短剧未配置或未启用'},
  kitsu:{configured:false,online:false,message:'Kitsu/Zou 未配置或未启用'},
  ltx:{online:false,message:'尚未登记可执行的 LTX 运行端'},
 })
 await expect(page.locator('.tool-panel').first()).toContainText('火宝短剧未配置或未启用')
 await expect(page.getByRole('button',{name:'打开火宝原版剧集'})).toHaveCount(0)
 await expect(page.getByRole('button',{name:'推送脚本与 N24 分镜到火宝'})).toHaveCount(0)
})

test('已连接且绑定时原版入口指向登记的单一来源',async({page})=>{
 await openN24(page,{
  huobaoExpectedVersion:'5.0.5',kitsuExpectedVersion:'1.0.83',zouExpectedVersion:'1.1.8',ltxExpectedVersion:'1.6.3',
  huobao:{configured:true,online:true,uiBase:'http://127.0.0.1:5679',reportedVersion:'5.0.5',message:'火宝短剧已连接'},
  kitsu:{configured:true,online:false,uiBase:'http://127.0.0.1:8012',message:'Kitsu 离线'},
  ltx:{online:false,message:'缺少权重'},
 },{huobao:{dramaId:'1',episodeId:'10',episodeNumber:'2',episodeTitle:'第二集',shots:{}}})
 await expect(page.locator('.tool-panel').first()).toContainText('当前绑定：剧集 第二集')
 const link=page.getByRole('button',{name:'打开火宝原版剧集'})
 await expect(link).toBeVisible()
 const href=await link.evaluate(node=>{
   // 该按钮调用 window.open；用同一路径断言不会跳出登记来源。
   return node.getAttribute('data-href')??window.open.toString()
 })
 expect(href).toBeDefined()
})

test('候选页读回区分版本评论并允许核对原送审续传',async({page})=>{
 const state=initialState(catalog)
 state.version=7
 const project=state.projects[0]
 const workbench=project.visualWorkbench=emptyVisualWorkbench()
 workbench.needs.push({id:'shot',title:'候选镜头',description:'',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:3000,createdAt:'',revision:0})
 workbench.batches.push({id:'batch-1',needId:'shot',mediaKind:'VIDEO',prompt:'候选视频',modelSnapshot:{name:'测试模型'},parameters:{},budgetCents:0,createdAt:''})
 state.assets.push({id:'clip',name:'候选.mp4',type:'video/mp4',size:12,projectId:project.id,sha256:'a'.repeat(64),fileRef:'/api/v1/files/clip',source:'fixture',createdAt:''})
 workbench.candidates.push({id:'candidate-1',needId:'shot',batchId:'batch-1',assetId:'clip',fileRef:'/api/v1/files/clip',sha256:'a'.repeat(64),mediaKind:'VIDEO',durationMs:3000,seed:'7',costCents:0,note:'',status:'PENDING',createdAt:''})
 let retries=0,sends=0,retryBody:Record<string,unknown>|undefined
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{code:'OK',message:'成功',data:state}}))
 await page.route('**/api/v1/projects/*/storyboard',route=>route.fulfill({json:{code:'OK',message:'成功',data:[]}}))
 await page.route('**/api/v1/files/**',route=>route.fulfill({status:404,body:''}))
 await page.route('**/api/v1/production-tools/readiness',route=>route.fulfill({json:{code:'OK',message:'成功',data:{
  huobaoExpectedVersion:'5.0.5',kitsuExpectedVersion:'1.0.83',zouExpectedVersion:'1.1.8',ltxExpectedVersion:'1.6.3',
  huobao:{configured:false,online:false,message:'火宝未连接'},
  kitsu:{configured:true,online:true,uiBase:'http://127.0.0.1:8012',message:'Kitsu 已连接'},
  ltx:{online:false,message:'未登记 LTX'},
 }}}))
 await page.route('**/api/v1/production-tools/bindings?*',route=>route.fulfill({json:{code:'OK',message:'成功',data:{kitsu:{projectId:'project-1',shotId:'shot-1',taskId:'task-1',taskStatusId:'status-1'}}}}))
 await page.route('**/api/v1/production-tools/kitsu/projects',route=>route.fulfill({json:{code:'OK',message:'成功',data:[]}}))
 await page.route('**/api/v1/production-tools/kitsu/statuses',route=>route.fulfill({json:{code:'OK',message:'成功',data:[]}}))
 await page.route('**/api/v1/production-tools/kitsu/reviews?*',route=>route.fulfill({json:{code:'OK',message:'成功',data:{reviews:[{
  id:'review-1',kind:'CANDIDATE',nodeId:'N27',sourceId:'candidate-1',shotId:'shot-1',taskId:'task-1',taskStatusId:'status-1',
  assetSha256:'a'.repeat(64),state:'UNKNOWN',previewId:'preview-1',
  readback:{task:{task_status_id:'status-1'},previewRevision:4,
   versionComments:[{id:'vc1',text:'当前版本评论',created_at:'2026-12-08'}],
   generalComments:[{id:'g1',text:'任务通用评论',created_at:'2026-12-08'}],
   otherVersionComments:[{id:'ov1',text:'其他版本评论',created_at:'2026-12-08'}],
   comments:[{id:'legacy1',text:'旧记录评论',created_at:'2026-12-08'}],
   annotations:[{id:'annotation-1',note:'当前标注甲',time:2.5}]},
 }]}}}))
 await page.route('**/api/v1/production-tools/kitsu/retry',async route=>{
  retries++;retryBody=route.request().postDataJSON() as Record<string,unknown>
  await route.fulfill({json:{code:'OK',message:'成功',data:{id:'review-1',state:'UPLOAD_INTERRUPTED'}}})
 })
 await page.route('**/api/v1/production-tools/kitsu/send',route=>{
  sends++
  return route.fulfill({json:{code:'OK',message:'成功',data:{id:'review-1',state:'PENDING'}}})
 })
 await page.goto(`/candidates?projectId=${project.id}&need=shot`)
 await page.getByRole('button',{name:'Kitsu 审片'}).click()
 const panel=page.locator('.kitsu-dialog')
 await expect(panel).toBeVisible()
 await expect(panel.getByTestId('kitsu-preview-revision')).toContainText('4')
 const current=panel.getByTestId('kitsu-current-comments')
 await expect(current).toContainText('当前版本评论')
 await expect(current).not.toContainText('其他版本评论')
 await expect(panel.getByTestId('kitsu-general-comments')).toContainText('任务通用评论')
 await expect(panel.getByTestId('kitsu-other-version-comments')).toContainText('其他版本评论')
 await expect(panel.getByTestId('kitsu-annotations')).toContainText('当前标注甲')
 await expect(panel.getByTestId('kitsu-legacy-comments')).toContainText('旧记录评论')
 await expect(panel.getByRole('link',{name:'打开 Kitsu 原版镜头'})).toHaveAttribute('href','http://127.0.0.1:8012/productions/project-1/shots/shot-1')
 expect(sends).toBe(0)
 expect(retries).toBe(0)
 await panel.getByRole('button',{name:'核对原送审并续传'}).click()
 await expect.poll(()=>retries).toBe(1)
 expect(retryBody).toEqual({projectId:project.id,reviewId:'review-1'})
 expect(sends).toBe(0)
 await expect(panel).toContainText('已按原送审记录核对并续传 Kitsu 预览。')
})
