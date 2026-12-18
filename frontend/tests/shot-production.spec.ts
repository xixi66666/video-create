import {test,expect,type Page} from '@playwright/test'
import fs from 'node:fs'
import {initialState,applyCommand,type Catalog,type WorkspaceState} from '../src/lib/domain'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4xQAAAAASUVORK5CYII=','base64')

interface MockOptions {
  videoPostJobBodies?: Record<string,unknown>[]
  videoPostJobs?: Record<string,unknown>[]
}

function fixture(){
 let state=initialState(catalog)
 const project=state.projects.find(item=>item.id==='sample_focus')!
 const run=(type:string,payload:Record<string,unknown>)=>{
  state=applyCommand(state,{type,payload:{projectId:project.id,...payload}},catalog)
  return state.projects.find(item=>item.id===project.id)!
 }
 const addAsset=(asset:Record<string,unknown>)=>run('ADD_ASSET',{asset:{projectId:project.id,size:100,createdAt:new Date().toISOString(),source:'fixture',...asset}})
 addAsset({id:'a_front',name:'林晚正面.png',type:'image/png',sha256:'1'.repeat(64),fileRef:'/api/v1/files/a_front'})
 addAsset({id:'a_side',name:'林晚侧面.png',type:'image/png',sha256:'2'.repeat(64),fileRef:'/api/v1/files/a_side'})
 addAsset({id:'a_style',name:'古风场景.png',type:'image/png',sha256:'3'.repeat(64),fileRef:'/api/v1/files/a_style'})
 addAsset({id:'v0',name:'动作参考.mp4',type:'video/mp4',sha256:'4'.repeat(64),fileRef:'/api/v1/files/v0'})
 addAsset({id:'v_old',name:'旧镜头.mp4',type:'video/mp4',sha256:'5'.repeat(64),fileRef:'/api/v1/files/v_old'})
 addAsset({id:'m0',name:'林晚台词.wav',type:'audio/wav',sha256:'6'.repeat(64),fileRef:'/api/v1/files/m0',source:'MiMo 配音 run1/combined.wav',expectedScript:'师父。'})
 addAsset({id:'a_other',name:'环境音.wav',type:'audio/wav',sha256:'7'.repeat(64),fileRef:'/api/v1/files/a_other',source:'人工上传'})
 run('CREATE_VISUAL_NEED',{id:'n1',title:'洞底认师',description:'主体镜头',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:2500,motionIntent:'ACTION'})
 run('CREATE_VISUAL_BATCH',{id:'bi1',needId:'n1',mediaKind:'IMAGE',prompt:'角色设定',externalModel:'image fixture',budgetCents:0,parameters:{}})
 run('IMPORT_VISUAL_CANDIDATE',{id:'c_front',batchId:'bi1',assetId:'a_front',costCents:0})
 run('IMPORT_VISUAL_CANDIDATE',{id:'c_side',batchId:'bi1',assetId:'a_side',costCents:0})
 run('IMPORT_VISUAL_CANDIDATE',{id:'c_style',batchId:'bi1',assetId:'a_style',costCents:0})
 run('CREATE_VISUAL_BATCH',{id:'bv1',needId:'n1',mediaKind:'VIDEO',prompt:'动作参考',externalModel:'video fixture',budgetCents:0,parameters:{}})
 run('IMPORT_VISUAL_CANDIDATE',{id:'vid1',batchId:'bv1',assetId:'v0',durationMs:3000,costCents:0})
 run('CREATE_VISUAL_BATCH',{id:'oldlocal',needId:'n1',mediaKind:'VIDEO',prompt:'旧批次提示词',externalModel:'本机 H3',parameters:{localComfyTemplateId:'local-h3',dialogueAudioAssetId:'m0'},budgetCents:0,references:[{candidateId:'c_front',role:'CHARACTER'}]})
 run('IMPORT_VISUAL_CANDIDATE',{id:'oldc',batchId:'oldlocal',assetId:'v_old',durationMs:3000,costCents:0})
 const workbench=state.projects.find(item=>item.id===project.id)!.visualWorkbench!
 const old=workbench.batches.find(item=>item.id==='oldlocal')!
 delete old.videoReferences;delete old.audioReferences;delete old.guides
 return state
}

async function mockWorkspace(page:Page,holder:{state:WorkspaceState},options:MockOptions={}){
 const jobs:Record<string,unknown>[]=options.videoPostJobs??[]
 const jobBodies=options.videoPostJobBodies??[]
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
  if(new URL(route.request().url()).pathname.endsWith('/readiness'))return route.fulfill({json:{code:0,data:{enabled:true,online:true,templates:[{id:'local-h3',name:'本机 H3',ready:true,supportsImageReference:true,supportsAudioReference:true,supportsVideoReference:true,maxImageReferences:9,maxVideoReferences:3,maxAudioReferences:3,supportsGuides:true,fps:24,frameOptions:[124,175,226,277]}]}}})
  return route.fulfill({json:{code:0,data:[]}})
 })
 await page.route('**/api/v1/visual-jobs**',route=>route.fulfill({json:{code:0,data:new URL(route.request().url()).pathname.endsWith('/readiness')?{online:false,message:'隔离测试',profiles:[]}:[]}}))
 await page.route('**/api/v1/video-post/readiness',route=>route.fulfill({json:{code:0,data:{
  ffmpeg:{name:'FFmpeg',enabled:true,available:true,message:'FFmpeg 可用',version:'8.1.1'},
  ffprobe:{name:'FFprobe',enabled:true,available:true,message:'FFprobe 可用',version:'8.1.1'},
  video2x:{name:'Video2X',enabled:false,available:false,message:'model.local 的 videoPost.video2x 未启用，选配增强默认关闭',realesrgan:{name:'Real-ESRGAN',available:false,message:'未启用'},rife:{name:'RIFE',available:false,message:'未启用'}},
  facefusion:{name:'FaceFusion',enabled:false,available:false,message:'model.local 的 videoPost.facefusion 未启用，选配增强默认关闭'},
  defaultFps:24,maxOutputBytes:52428800,maxConcurrent:1,renderTimeoutSeconds:1800,toolTimeoutSeconds:900,rules:{},
 }}}))
 await page.route('**/api/v1/video-post/plan**',route=>route.fulfill({json:{code:0,data:{
  timeline:{sourceNode:'N32',totalDurationMs:3000,valid:true,errors:[],segments:[{
   placementId:'p1',shotId:'S01',title:'洞底认师',assetId:'v0',fileRef:'/api/v1/files/v0',sha256:'4'.repeat(64),
   targetStartMs:0,targetEndMs:3000,sourceInMs:0,sourceOutMs:3000,measuredDurationMs:3000,width:384,height:640,fps:24,sourceHasAudio:true,
  }]},
  audioAssets:[
   {id:'m0',name:'林晚台词.wav',source:'MiMo 配音 run1/combined.wav',type:'audio/wav',sha256:'6'.repeat(64),size:1000,durationMs:1500,mimoHint:true},
   {id:'a_other',name:'环境音.wav',source:'人工上传',type:'audio/wav',sha256:'7'.repeat(64),size:1000,durationMs:800,mimoHint:false},
  ],
  defaults:{orientation:'PORTRAIT',fps:24,audioMode:'MIMO'},workspaceVersion:holder.state.version,
 }}}))
 await page.route('**/api/v1/video-post/jobs**',route=>{
  const request=route.request()
  if(request.method()==='GET')return route.fulfill({json:{code:0,data:jobs}})
  const body=request.postDataJSON() as Record<string,unknown>
  jobBodies.push(body)
  const job={
   id:body.id,projectId:body.projectId,state:'QUEUED',message:'已受理，等待本机合成',createdAt:new Date().toISOString(),
   request:{projectId:body.projectId,motionConfirmed:body.motionConfirmed,orientation:body.orientation,fps:body.fps,enhance:body.enhance,audio:body.audio},
  }
  jobs.unshift(job)
  return route.fulfill({json:{code:0,data:job}})
 })
 await page.route('**/api/v1/visual-effects/readiness',route=>route.fulfill({json:{code:0,data:{
  online:false,message:'本机 ComfyUI 未启动或不可达',fps:24,frameOptions:[124,175,226,277],maxMediaBytes:52428800,
  items:[
   {id:'flux-klein',name:'FLUX.2 Klein 定妆/多图编辑',kind:'FLUX_KLEIN',workflow:'effects-flux-klein.json',enabled:false,configured:false,ready:false,message:'未找到或未启用 visualEffects.fluxKlein 配置',missingNodes:[],missingWeights:[],invalidParams:[]},
   {id:'sam3-h3-inpaint',name:'SAM3 + H3 Fun ControlNet 局部重绘',kind:'TRACK_REDRAW',workflow:'effects-sam3-h3-inpaint.json',enabled:false,configured:false,ready:false,message:'未找到或未启用 visualEffects.sam3 / h3FunControl 配置',missingNodes:[],missingWeights:[],invalidParams:[]},
  ],
 }}}))
 await page.route('**/api/v1/visual-effects/jobs**',route=>route.fulfill({json:{code:0,data:[]}}))
}

test('角色建档跨批次复用、H3多参考音轨引导与旧批次兼容',async({page})=>{
 const holder={state:fixture()}
 await mockWorkspace(page,holder)
 const tech:string[]=[]
 page.on('pageerror',error=>tech.push(error.message))
 await page.goto('/candidates?projectId=sample_focus')
 const hub=page.locator('section[aria-label="作品级画面制作"]')
 await expect(hub).toBeVisible()
 await hub.getByRole('button',{name:'展开作品角色与后期工具'}).click()
 await expect(hub).toContainText('作品角色库')

 // 角色建档：正面与侧面使用不同候选，保存后冻结版本 0。
 await hub.getByRole('button',{name:'新建角色'}).click()
 await hub.getByLabel('角色名称').fill('林晚')
 await hub.getByLabel('角色描述').fill('黑色长发，青蓝色外衣')
 await hub.getByLabel('正面视图图片').selectOption('c_front')
 await hub.getByLabel('侧面视图图片').selectOption('c_side')
 await hub.getByRole('button',{name:'保存角色'}).click()
 await expect(hub.locator('[data-character-id]')).toHaveCount(1)
 await expect(hub.locator('[data-character-id]')).toContainText('林晚')
 const firstCharacter=holder.state.projects.find(item=>item.id==='sample_focus')!.visualWorkbench!.characters![0]
 expect(firstCharacter.views).toEqual({front:'c_front',side:'c_side'})
 expect(firstCharacter.revision).toBe(0)

 // 新批次：角色库视图、风格图、视频参考、音轨参考与三类时间引导。
 await page.getByRole('button',{name:'新建候选批次',exact:true}).click()
 const dialog=page.locator('dialog[open]')
 await dialog.getByLabel('生成方式').selectOption('local-h3')
 await dialog.getByLabel('新增图片用途').selectOption('CHARACTER')
 await dialog.getByLabel('选择角色').selectOption({label:'林晚'})
 await dialog.getByLabel('选择角色视图').selectOption('front')
 await dialog.getByRole('button',{name:'添加图片参考'}).click()
 await expect(dialog.locator('[data-image-ref]')).toHaveCount(1)
 await expect(dialog.locator('[data-image-ref]')).toContainText('角色库：林晚 · 正面')
 await dialog.getByLabel('新增图片用途').selectOption('STYLE')
 await dialog.getByLabel('新增图片候选').selectOption('c_style')
 await dialog.getByRole('button',{name:'添加图片参考'}).click()
 await expect(dialog.locator('[data-image-ref]')).toHaveCount(2)
 await dialog.getByLabel('新增视频候选').selectOption('vid1')
 await dialog.getByRole('button',{name:'添加视频参考'}).click()
 await dialog.getByLabel('新增音轨候选').selectOption('m0')
 await dialog.getByRole('button',{name:'添加音轨参考'}).click()

 await dialog.getByLabel('新增引导类型').selectOption('IMAGE')
 await dialog.getByLabel('新增引导候选').selectOption('c_style')
 await dialog.getByLabel('新增引导起始帧').fill('0')
 await dialog.getByRole('button',{name:'添加引导'}).click()
 await dialog.getByLabel('新增引导类型').selectOption('TAIL')
 await dialog.getByLabel('新增引导候选').selectOption('vid1')
 await dialog.getByLabel('新增引导起始帧').fill('24')
 await dialog.getByLabel('新增尾段帧数').selectOption('22')
 await dialog.getByRole('button',{name:'添加引导'}).click()
 await dialog.getByLabel('新增引导类型').selectOption('AUDIO')
 await dialog.getByLabel('新增引导音轨').selectOption('m0')
 await dialog.getByLabel('新增引导起始帧').fill('12')
 await dialog.getByRole('button',{name:'添加引导'}).click()
 await expect(dialog.locator('[data-guide-index]')).toHaveCount(3)
 await expect(dialog.locator('[data-guide-index]').nth(2)).toContainText('音频 AUDIO')
 await expect(dialog.locator('[data-guide-index]').nth(2)).toContainText('林晚台词.wav')
 await expect(dialog.getByLabel('第 3 条引导帧')).toHaveValue('12')
 await dialog.getByRole('button',{name:'写入 / 更新标签与人物特征'}).click()
 const prompt=await dialog.getByLabel('提示词',{exact:true}).inputValue()
 expect(prompt).toContain('<Picture 1> 角色「林晚」（正面）：黑色长发，青蓝色外衣')
 expect(prompt).toContain('<Picture 2>')
 expect(prompt).toContain('<Video 1>')
 expect(prompt).toContain('<Audio 1>')
 await expect(dialog.getByText('已包含全部必需标签')).toBeVisible()
 await dialog.getByRole('button',{name:'保存批次'}).click()
 await expect(dialog).toBeHidden()

 const firstBatch=holder.state.projects.find(item=>item.id==='sample_focus')!.visualWorkbench!.batches.at(-1)!
 expect(firstBatch.parameters.localComfyTemplateId).toBe('local-h3')
 expect(firstBatch.references![0]).toMatchObject({candidateId:'c_front',role:'CHARACTER',characterId:firstCharacter.id,view:'front'})
 expect(firstBatch.references![0].characterSnapshot).toMatchObject({id:firstCharacter.id,name:'林晚',description:'黑色长发，青蓝色外衣',revision:0})
 expect(firstBatch.videoReferences![0]).toMatchObject({candidateId:'vid1',fileRef:'/api/v1/files/v0',sha256:'4'.repeat(64)})
 expect(firstBatch.audioReferences![0]).toMatchObject({assetId:'m0',fileRef:'/api/v1/files/m0',sha256:'6'.repeat(64)})
 expect(firstBatch.guides).toHaveLength(3)
 expect(firstBatch.guides![0]).toMatchObject({kind:'IMAGE',candidateId:'c_style',frameIndex:0,sha256:'3'.repeat(64)})
 expect(firstBatch.guides![1]).toMatchObject({kind:'TAIL',candidateId:'vid1',frameIndex:24,clipFrames:22,sha256:'4'.repeat(64)})
 expect(firstBatch.guides![2]).toMatchObject({kind:'AUDIO',assetId:'m0',frameIndex:12,fileRef:'/api/v1/files/m0',sha256:'6'.repeat(64)})

 // 编辑角色后版本递增，旧批次快照不变；第二个批次复用同一角色并冻结新版本。
 await hub.locator('[data-character-id]').getByRole('button',{name:'编辑'}).click()
 await hub.getByLabel('角色描述').fill('黑色长发，青蓝色外衣，腰间玉佩')
 await hub.getByRole('button',{name:'保存角色'}).click()
 const updatedCharacter=holder.state.projects.find(item=>item.id==='sample_focus')!.visualWorkbench!.characters![0]
 expect(updatedCharacter.revision).toBe(1)
 expect(updatedCharacter.views.front).toBe('c_front')

 await page.getByRole('button',{name:'新建候选批次',exact:true}).click()
 const second=page.locator('dialog[open]')
 await second.getByLabel('生成方式').selectOption('local-h3')
 await second.getByLabel('新增图片用途').selectOption('CHARACTER')
 await second.getByLabel('选择角色').selectOption({label:'林晚'})
 await second.getByLabel('选择角色视图').selectOption('front')
 await second.getByRole('button',{name:'添加图片参考'}).click()
 await second.getByRole('button',{name:'写入 / 更新标签与人物特征'}).click()
 await second.getByRole('button',{name:'保存批次'}).click()
 await expect(second).toBeHidden()
 const wb=holder.state.projects.find(item=>item.id==='sample_focus')!.visualWorkbench!
 const secondBatch=wb.batches.at(-1)!
 expect(secondBatch.id).not.toBe(firstBatch.id)
 expect(secondBatch.references![0]).toMatchObject({candidateId:'c_front',characterId:firstCharacter.id,view:'front'})
 expect(secondBatch.references![0].characterSnapshot).toMatchObject({id:firstCharacter.id,revision:1})
 const storedFirst=wb.batches.find(item=>item.id===firstBatch.id)!
 expect(storedFirst.references![0].characterSnapshot).toMatchObject({revision:0,name:'林晚'})
 expect(storedFirst.guides![2]).toMatchObject({kind:'AUDIO',assetId:'m0',frameIndex:12})

 // 旧批次没有扩展数组时仍保留历史单台词音轨摘要。
 await page.getByLabel('批次',{exact:true}).selectOption('')
 const legacyCandidate=page.locator('.video-candidate').filter({hasText:'旧镜头.mp4'})
 await legacyCandidate.locator('summary').click()
 await expect(legacyCandidate.locator('.h3-batch-summary')).toContainText('冻结参考图')
 await expect(legacyCandidate.locator('.h3-batch-summary')).toContainText('历史单台词音轨')
 await expect(legacyCandidate.locator('.h3-batch-summary')).not.toContainText('冻结时间轴引导')

 expect(tech).toEqual([])
 await page.setViewportSize({width:390,height:844})
 await expect(hub).toBeVisible()
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})

test('视频后期/视觉特效入口、MiMo音轨衔接、静默原因与缺能力明确失败',async({page})=>{
 const holder={state:fixture()}
 const jobBodies:Record<string,unknown>[]=[]
 await mockWorkspace(page,holder,{videoPostJobBodies:jobBodies})
 const tech:string[]=[]
 page.on('pageerror',error=>tech.push(error.message))
 await page.goto('/candidates?projectId=sample_focus')
 const hub=page.locator('section[aria-label="作品级画面制作"]')
 await expect(hub).toBeVisible()
 await hub.getByRole('button',{name:'展开作品角色与后期工具'}).click()

 const post=page.locator('.video-post-panel')
 await expect(post).toBeVisible()
 await expect(post).toContainText('视频后期 · 实际剪辑合成')
 await expect(post).toContainText('时间线校验通过')
 await expect(post).toContainText('交接节点 N32')
 await expect(post).toContainText('1 段')
 await expect(post.locator('.vp-tools')).toContainText('FFmpeg')
 await expect(post.locator('.vp-tools')).toContainText('Video2X')
 await expect(post.locator('.vp-tool').filter({hasText:'Video2X'})).toContainText('已关闭')
 await expect(post.locator('.vp-tool').filter({hasText:'FaceFusion'})).toContainText('已关闭')
 expect(await post.locator('.vp-enhance input[type=checkbox]').count()).toBe(3)
 for(const box of await post.locator('.vp-enhance input[type=checkbox]').all())await expect(box).toBeDisabled()
 await expect(post.getByText(/未启用/).first()).toBeVisible()

 const submit=post.getByRole('button',{name:'开始剪辑合成'})
 await submit.click()
 await expect(post.locator('.vp-errors')).toContainText('请先人工确认所选动态 V1 镜头均有可见运动')
 await expect(post.locator('.vp-errors')).toContainText('请选择至少一条作品 MiMo 音轨')
 expect(jobBodies).toHaveLength(0)

 await post.locator('.vp-check input').check()
 await post.getByLabel('无声 · 全片零对白（输出不含音轨）').check()
 await submit.click()
 await expect(post.locator('.vp-errors')).toContainText('零对白无声合成必须填写明确原因')
 expect(jobBodies).toHaveLength(0)

 await post.getByLabel('有声 · 使用作品已选 MiMo 音轨').check()
 const mimoOption=post.locator('.vp-audio-option').filter({hasText:'林晚台词.wav'})
 await expect(mimoOption).toContainText('MiMo 配音音轨')
 await expect(mimoOption).toContainText('实测 1.50s (1500ms)')
 await mimoOption.locator('input[type=checkbox]').check()
 const track=post.locator('.vp-track')
 await expect(track).toHaveCount(1)
 await expect(track).toContainText('林晚台词.wav')
 const startInput=post.getByLabel('音轨目标起点毫秒')
 await startInput.fill('1600')
 await expect(post.locator('.vp-inline-error')).toContainText('超出成片时长会裁掉台词')
 await submit.click()
 await expect(post.locator('.vp-errors')).toContainText('会超出成片结束时间并裁掉台词')
 expect(jobBodies).toHaveLength(0)

 await startInput.fill('200')
 await expect(post.locator('.vp-inline-error')).toHaveCount(0)
 await submit.click()
 await expect.poll(()=>jobBodies.length).toBe(1)
 const body=jobBodies[0]
 expect(String(body.id)).toMatch(/^vpost_[0-9a-f-]{36}$/)
 expect(body).toMatchObject({projectId:'sample_focus',motionConfirmed:true,orientation:'PORTRAIT',fps:24})
 expect(body).toMatchObject({enhance:{realesrgan:false,rife:false,facefusion:false,facefusionConfirmed:false}})
 expect(body).toMatchObject({audio:{mode:'MIMO',silentReason:'',tracks:[{assetId:'m0',sha256:'6'.repeat(64),targetStartMs:200}]}})
 await expect(post).toContainText('合成任务已受理')
 await expect(post.locator('.vp-job')).toContainText('排队中')

 const effects=page.locator('.visual-effects-panel, .vfx-panel').first()
 await expect(effects).toBeVisible()
 await expect(effects).toContainText('视觉特效')
 await expect(effects).toContainText('本机 ComfyUI 不可用')
 await expect(effects).toContainText('FLUX.2 Klein 定妆')
 await expect(effects.locator('.vfx-capability').filter({hasText:'FLUX.2 Klein'})).toContainText('不可用')
 await expect(effects.getByRole('button',{name:'生成定妆图'})).toBeDisabled()
 await effects.getByRole('button',{name:'SAM3 + H3 局部重绘'}).click()
 await expect(effects.getByRole('button',{name:'开始局部重绘'})).toBeDisabled()
 await expect(effects).toContainText('未找到或未启用 visualEffects.sam3')

 expect(tech).toEqual([])
 await page.setViewportSize({width:390,height:844})
 await expect(post).toBeVisible()
 await expect(effects).toBeVisible()
 const offenders=await page.evaluate(()=>Array.from(document.querySelectorAll('*')).map(el=>{const r=el.getBoundingClientRect();return {tag:el.tagName,cls:el.className?.toString().slice(0,80),id:el.id,right:Math.round(r.right),width:Math.round(r.width)}}).filter(x=>x.right>innerWidth+1).slice(0,20))
 expect(offenders,JSON.stringify(offenders)).toEqual([])
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
})
