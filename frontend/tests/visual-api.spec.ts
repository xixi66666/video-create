import {expect,test} from '@playwright/test'
import fs from 'node:fs'
import {fingerprint,initialState,type Catalog,type Command} from '../src/lib/domain'
import {emptyVisualWorkbench,type VisualBatch} from '../src/lib/visual-candidates'
import type {MediaApiProfile} from '../src/lib/visual-api'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const profile:MediaApiProfile={
 id:'jimeng-sp',name:'即梦视频 3.0 Pro SP',protocol:'VOLCENGINE_VISUAL_VIDEO',remoteModelId:'ti2v_v30_pro_jimeng',
 mediaKind:'VIDEO',maxCount:1,supportsSeed:true,supportsCancel:false,maxPromptChars:800,maxReferenceBytes:4700000,
 referenceRoles:['FIRST_FRAME'],durationSeconds:[5,10],aspectRatios:['16:9','9:16'],maxCentsPerSecond:100,
}

test('选择即梦批次与首帧，确认费用，受理重试沿用任务编号',async({page})=>{
 const state=initialState(catalog)
 const project=state.projects[0]
 project.sample=false
 for(const node of Object.values(project.nodes))node.status='COMPLETED'
 for(const gate of catalog.gates.filter(value=>value.blocks.includes('N27'))){
  project.approvals[gate.id]={id:gate.id,decision:'APPROVED',fingerprint:fingerprint(project,gate),at:''}
 }
 const workspace=project.visualWorkbench=emptyVisualWorkbench()
 workspace.needs.push({id:'shot',title:'人物开窗',description:'人物慢慢推开窗户',productionNodeId:'N27',revision:0,createdAt:''})
 workspace.batches.push({id:'image',needId:'shot',mediaKind:'IMAGE',prompt:'窗边人物',parameters:{},budgetCents:0,modelSnapshot:{name:'人工导入'},createdAt:''})
 workspace.candidates.push({id:'frame',needId:'shot',batchId:'image',assetId:'image',fileRef:'/api/v1/files/first',sha256:'a'.repeat(64),mediaKind:'IMAGE',seed:'',costCents:0,note:'',status:'KEPT',createdAt:''})
 state.assets.push({id:'image',projectId:project.id,name:'开场.png',type:'image/png',size:100,source:'测试',fileRef:'/api/v1/files/first',createdAt:''})
 await page.route('**/api/v1/files/first',route=>route.fulfill({body:fs.readFileSync(new URL('./fixtures/reference.png',import.meta.url)),contentType:'image/png'}))
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{data:state}}))
 await page.route('**/api/v1/comfy-runs/readiness',route=>route.fulfill({json:{data:{templates:[{id:'local-h3',name:'本机 H3'}]}}}))
 await page.route('**/storyboard',route=>route.fulfill({json:{data:[]}}))
 await page.route('**/api/v1/visual-jobs/readiness',route=>route.fulfill({json:{data:{online:true,message:'媒体 Worker 已就绪',profiles:[profile]}}}))
 let saved:Command['payload']|undefined
 await page.route('**/api/v1/commands',async route=>{
  const command=route.request().postDataJSON() as Command
  expect(command.type).toBe('CREATE_VISUAL_BATCH')
  saved=command.payload
  const batch:VisualBatch={
   ...saved as VisualBatch,generationSource:'MEDIA_API',modelSnapshot:{...saved.apiModel,provider:'MEDIA_API'},
   references:[{...saved.references[0],fileRef:'/api/v1/files/first',sha256:'a'.repeat(64)}],createdAt:'',
  }
  workspace.batches.push(batch)
  state.version++
  await route.fulfill({json:{data:state}})
 })
 const submissions:Record<string,unknown>[]=[]
 await page.route('**/api/v1/visual-jobs?projectId=*',route=>route.fulfill({
  json:{data:submissions.length<2?[]:[{id:String(submissions[1].id)+'_0',needId:'shot',batchId:saved?.id,state:'QUEUED'}]},
 }))
 await page.route('**/api/v1/visual-jobs',async route=>{
  submissions.push(route.request().postDataJSON())
  if(submissions.length===1)await route.fulfill({status:503,json:{message:'模拟响应丢失'}})
  else await route.fulfill({json:{data:[]}})
 })

 await page.goto('/candidates?projectId='+project.id)
 await page.getByRole('button',{name:'新建候选批次'}).click()
 const generation=page.getByLabel('生成方式')
 await expect(generation.getByRole('option',{name:'本机 H3'})).toHaveCount(1)
 await generation.selectOption('api:'+profile.id)
 await page.getByLabel('生成时长').selectOption({label:'10 秒'})
 await page.getByLabel('首帧参考图').selectOption('frame')
 await expect(page.getByLabel('画幅',{exact:true})).toHaveCount(0)
 await page.getByLabel('批次登记费用上限（元）').fill('12')
 await page.getByRole('button',{name:'保存批次'}).click()
 await expect(page.getByRole('dialog')).toHaveCount(0)
 expect(saved?.apiModel).toMatchObject({id:profile.id,remoteModelId:profile.remoteModelId})
 expect(saved?.parameters).toEqual({durationSeconds:10})
 expect(saved?.references).toEqual([{candidateId:'frame',role:'FIRST_FRAME'}])

 const submit=page.getByRole('button',{name:'提交云端生成'})
 await expect(submit).toBeDisabled()
 await expect(page.getByLabel('每条费用预留（元）')).toHaveValue('10')
 await page.getByRole('checkbox',{name:/我同意将提示词/}).check()
 await submit.click()
 await expect(page.getByRole('alert')).toContainText('未收到受理结果')
 await page.getByRole('button',{name:'核对这次提交'}).click()
 await expect(page.locator('.generation-jobs')).toContainText('排队中')
 expect(submissions[1]).toEqual(submissions[0])
 expect(submissions[0]).toMatchObject({count:1,maxCostCents:1000,authorizeProviderCall:true})
})
