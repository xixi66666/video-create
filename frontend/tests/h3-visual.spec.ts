import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import {initialState,applyCommand,type Catalog,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4xQAAAAASUVORK5CYII=','base64')

function fixture(){
 let state=initialState(catalog)
 const project=state.projects.find(item=>item.id==='sample_focus')!
 const run=(type:string,payload:Record<string,unknown>)=>{
  state=applyCommand(state,{type,payload:{projectId:project.id,...payload}},catalog)
  return state.projects.find(item=>item.id===project.id)!
 }
 const addAsset=(asset:Record<string,unknown>)=>run('ADD_ASSET',{asset:{projectId:project.id,size:100,createdAt:new Date().toISOString(),source:'fixture',...asset}})
 addAsset({id:'a0',name:'正面.png',type:'image/png',sha256:'1'.repeat(64),fileRef:'/api/v1/files/a0'})
 addAsset({id:'a1',name:'侧面.png',type:'image/png',sha256:'2'.repeat(64),fileRef:'/api/v1/files/a1'})
 addAsset({id:'a2',name:'场景.png',type:'image/png',sha256:'3'.repeat(64),fileRef:'/api/v1/files/a2'})
 addAsset({id:'v0',name:'动作.mp4',type:'video/mp4',sha256:'4'.repeat(64),fileRef:'/api/v1/files/v0'})
 addAsset({id:'m0',name:'林晚台词.wav',type:'audio/wav',sha256:'6'.repeat(64),fileRef:'/api/v1/files/m0',source:'MiMo 配音 run1/line1',expectedScript:'你好'})
 run('CREATE_VISUAL_NEED',{id:'n1',title:'主体镜头',description:'主角回头',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:5000})
 run('CREATE_VISUAL_BATCH',{id:'bi1',needId:'n1',mediaKind:'IMAGE',prompt:'角色设定',externalModel:'image fixture',budgetCents:0})
 run('IMPORT_VISUAL_CANDIDATE',{id:'c1',batchId:'bi1',assetId:'a0',costCents:0})
 run('IMPORT_VISUAL_CANDIDATE',{id:'c2',batchId:'bi1',assetId:'a1',costCents:0})
 run('IMPORT_VISUAL_CANDIDATE',{id:'c3',batchId:'bi1',assetId:'a2',costCents:0})
 run('CREATE_VISUAL_BATCH',{id:'bv1',needId:'n1',mediaKind:'VIDEO',prompt:'动作参考',externalModel:'video fixture',budgetCents:0})
 run('IMPORT_VISUAL_CANDIDATE',{id:'vid1',batchId:'bv1',assetId:'v0',durationMs:5000,costCents:0})
 run('CREATE_VISUAL_BATCH',{id:'oldlocal',needId:'n1',mediaKind:'VIDEO',prompt:'旧批次提示词',externalModel:'本机 H3',parameters:{localComfyTemplateId:'local-h3',dialogueAudioAssetId:'m0'},budgetCents:0,references:[{candidateId:'c1',role:'CHARACTER'}]})
 run('IMPORT_VISUAL_CANDIDATE',{id:'oldc',batchId:'oldlocal',assetId:'v0',durationMs:5000,costCents:0})
 const workbench=state.projects.find(item=>item.id===project.id)!.visualWorkbench!
 const old=workbench.batches.find(item=>item.id==='oldlocal')!
 delete old.videoReferences;delete old.audioReferences;delete old.guides
 return state
}

async function mock(page:Page,holder:{state:WorkspaceState}){
 await page.route('**/api/**',route=>route.fulfill({status:404,json:{message:'测试未登记接口'}}))
 await page.route('**/api/v1/files/**',route=>route.fulfill({status:200,contentType:'image/png',body:png}))
 await page.route('**/api/v1/projects/*/storyboard',route=>route.fulfill({json:{code:0,data:[]}}))
 await page.route('**/api/v1/workspace',route=>route.fulfill({json:{code:0,data:holder.state}}))
 await page.route('**/api/v1/commands',route=>{
  try{
   const body=route.request().postDataJSON()
   holder.state=applyCommand(holder.state,{type:body.type,payload:body.payload},catalog)
   return route.fulfill({json:{code:0,message:'已保存',data:holder.state}})
  }catch(error){return route.fulfill({status:400,json:{message:error instanceof Error?error.message:'操作失败'}})}
 })
 await page.route('**/api/v1/comfy-runs**',route=>{
  if(new URL(route.request().url()).pathname.endsWith('/readiness'))return route.fulfill({json:{code:0,data:{enabled:true,online:true,templates:[{id:'local-h3',name:'本机 H3',ready:true,supportsImageReference:true,supportsAudioReference:true,maxImageReferences:9,maxVideoReferences:3,maxAudioReferences:3,supportsGuides:true,fps:24,frameOptions:[124,175,226,277]}]}}})
  return route.fulfill({json:{code:0,data:[]}})
 })
 await page.route('**/api/v1/visual-jobs**',route=>route.fulfill({json:{code:0,data:new URL(route.request().url()).pathname.endsWith('/readiness')?{online:false,message:'隔离测试',profiles:[]}:[]}}))
}

test('作品级角色建档、H3参考与引导表单、切换模板与作品不串值',async({page})=>{
 const holder={state:fixture()}
 await mock(page,holder)
 const tech:string[]=[]
 page.on('pageerror',error=>tech.push(error.message))
 await page.goto('/candidates?projectId=sample_focus')
 const hub=page.locator('section[aria-label="作品级画面制作"]')
 await expect(hub).toBeVisible()
 await expect(hub).not.toContainText('作品角色库')
 await hub.getByRole('button',{name:'展开作品角色与后期工具'}).click()
 await expect(hub).toContainText('作品角色库')
 
 await hub.getByRole('button',{name:'新建角色'}).click()
 await hub.getByLabel('角色名称').fill('林晚')
 await hub.getByLabel('角色描述').fill('黑色长发，青蓝色外衣')
 await hub.getByLabel('正面视图图片').selectOption('c1')
 await hub.getByRole('button',{name:'保存角色'}).click()
 await expect(hub.locator('[data-character-id]')).toHaveCount(1)
 await expect(hub.locator('[data-character-id]')).toContainText('林晚')
 expect(await page.evaluate(()=>1)).toBe(1)
 const savedCharacter=holder.state.projects.find(item=>item.id==='sample_focus')!.visualWorkbench!.characters![0]
 expect(savedCharacter.views.front).toBe('c1')
 expect(savedCharacter.name).toBe('林晚')

 const candidate=page.locator('.video-candidate').filter({hasText:'本机 H3'}).first()
 await candidate.locator('summary').click()
 await expect(candidate.locator('.h3-batch-summary')).toContainText('冻结参考图')
 await expect(candidate.locator('.h3-batch-summary')).toContainText('历史单台词音轨')
 await candidate.getByRole('button',{name:'沿用设置建立下一批'}).click()
 const dialog=page.locator('dialog[open]')
 await expect(dialog).toBeVisible()
 await expect(dialog.getByLabel('提示词',{exact:true})).toHaveValue('旧批次提示词')
 await expect(dialog.locator('[data-image-ref]')).toHaveCount(1)
 await expect(dialog.getByLabel('历史单台词音轨')).toHaveValue('m0')
 await dialog.getByLabel('关闭').click()
 await expect(dialog).toBeHidden()

 await page.getByRole('button',{name:'新建候选批次',exact:true}).click()
 const fresh=page.locator('dialog[open]')
 await fresh.getByLabel('生成方式').selectOption('local-h3')
 await expect(fresh.locator('section[aria-label="图片参考"]')).toBeVisible()
 await expect(fresh.locator('[data-image-ref]')).toHaveCount(0)
 await fresh.getByLabel('新增图片用途').selectOption('CHARACTER')
 await fresh.getByLabel('选择角色').selectOption({label:'林晚'})
 await fresh.getByLabel('选择角色视图').selectOption('front')
 await fresh.getByRole('button',{name:'添加图片参考'}).click()
 await expect(fresh.locator('[data-image-ref]')).toHaveCount(1)
 await expect(fresh.locator('[data-image-ref]')).toContainText('角色库：林晚 · 正面')
 await fresh.getByLabel('新增图片用途').selectOption('GENERAL')
 await fresh.getByLabel('新增图片候选').selectOption('c3')
 await fresh.getByRole('button',{name:'添加图片参考'}).click()
 await expect(fresh.locator('[data-image-ref]')).toHaveCount(2)
 await fresh.getByLabel('新增视频候选').selectOption('vid1')
 await fresh.getByRole('button',{name:'添加视频参考'}).click()
 await fresh.getByLabel('新增音轨候选').selectOption('m0')
 await fresh.getByRole('button',{name:'添加音轨参考'}).click()
 await fresh.getByLabel('新增引导类型').selectOption('TAIL')
 await fresh.getByLabel('新增引导候选').selectOption('vid1')
 await fresh.getByLabel('新增引导起始帧').fill('100')
 await fresh.getByRole('button',{name:'添加引导'}).click()
 await expect(fresh.locator('[data-guide-index]')).toHaveCount(1)
 await expect(fresh.locator('[data-guide-index]')).toContainText('上镜尾段')
 await fresh.getByLabel('新增引导类型').selectOption('AUDIO')
 await fresh.getByLabel('新增引导音轨').selectOption('m0')
 await fresh.getByLabel('新增引导起始帧').fill('12')
 await fresh.getByRole('button',{name:'添加引导'}).click()
 await expect(fresh.locator('[data-guide-index]')).toHaveCount(2)
 await fresh.getByRole('button',{name:'写入 / 更新标签与人物特征'}).click()
 const prompt=await fresh.getByLabel('提示词',{exact:true}).inputValue()
 expect(prompt).toContain('<Picture 1> 角色「林晚」（正面）：黑色长发，青蓝色外衣')
 expect(prompt).toContain('<Picture 2>')
 expect(prompt).toContain('<Video 1>')
 expect(prompt).toContain('<Audio 1>')
 await expect(fresh.getByText('已包含全部必需标签')).toBeVisible()

 await fresh.getByLabel('生成方式').selectOption('')
 await expect(fresh.locator('[data-image-ref]')).toHaveCount(0)
 await fresh.getByLabel('生成方式').selectOption('local-h3')
 await expect(fresh.locator('[data-image-ref]')).toHaveCount(0)
 await expect(fresh.locator('[data-guide-index]')).toHaveCount(0)
 expect(await fresh.getByLabel('提示词',{exact:true}).inputValue()).not.toContain('<Picture 1>')

 await fresh.getByLabel('新增图片候选').selectOption('c3')
 await fresh.getByRole('button',{name:'添加图片参考'}).click()
 await fresh.getByLabel('新增引导类型').selectOption('TAIL')
 await fresh.getByLabel('新增引导候选').selectOption('vid1')
 await fresh.getByLabel('新增引导起始帧').fill('50')
 await fresh.getByRole('button',{name:'添加引导'}).click()
 await fresh.getByRole('button',{name:'写入 / 更新标签与人物特征'}).click()
 await fresh.getByRole('button',{name:'保存批次'}).click()
 await expect(fresh).toBeHidden()
 const savedBatch=holder.state.projects.find(item=>item.id==='sample_focus')!.visualWorkbench!.batches.at(-1)!
 expect(savedBatch.parameters.localComfyTemplateId).toBe('local-h3')
 expect(savedBatch.references).toHaveLength(1)
 expect(savedBatch.references![0]).toMatchObject({candidateId:'c3',role:'GENERAL',fileRef:'/api/v1/files/a2',sha256:'3'.repeat(64)})
 expect(savedBatch.guides).toHaveLength(1)
 expect(savedBatch.guides![0]).toMatchObject({kind:'TAIL',candidateId:'vid1',frameIndex:50,clipFrames:22,fileRef:'/api/v1/files/v0'})
 expect(savedBatch.prompt).toContain('<Picture 1>')
 expect(savedBatch.prompt).toContain('上镜尾段')

 await page.getByRole('button',{name:'新建候选批次',exact:true}).click()
 const switching=page.locator('dialog[open]')
 await switching.getByLabel('生成方式').selectOption('local-h3')
 await switching.getByLabel('新增图片候选').selectOption('c3')
 await switching.getByRole('button',{name:'添加图片参考'}).click()
 await expect(switching.locator('[data-image-ref]')).toHaveCount(1)
 await page.getByLabel('作品',{exact:true}).selectOption('sample_ai',{force:true})
 await expect(switching).toBeHidden()
 await expect(page.locator('section[aria-label="作品级画面制作"] [data-character-id]')).toHaveCount(0)
 await page.getByLabel('作品',{exact:true}).selectOption('sample_focus')
 await expect(page.locator('section[aria-label="作品级画面制作"] [data-character-id]')).toHaveCount(0)
 await page.locator('section[aria-label="作品级画面制作"]').getByRole('button',{name:'展开作品角色与后期工具'}).click()
 await expect(page.locator('section[aria-label="作品级画面制作"] [data-character-id]')).toHaveCount(1)
 await page.getByRole('button',{name:'新建候选批次',exact:true}).click()
 const afterSwitch=page.locator('dialog[open]')
 await afterSwitch.getByLabel('生成方式').selectOption('local-h3')
 await expect(afterSwitch.locator('[data-image-ref]')).toHaveCount(0)
 await expect(afterSwitch.getByLabel('提示词',{exact:true})).toHaveValue('主角回头')
 await afterSwitch.getByLabel('关闭').click()
 expect(tech).toEqual([])

 await page.setViewportSize({width:390,height:844})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

