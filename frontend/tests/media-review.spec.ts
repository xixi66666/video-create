import {test,expect} from '@playwright/test'
import {api,useIsolatedBackend} from './support/isolated-backend'
import {deflateSync} from 'node:zlib'
useIsolatedBackend()

function png(white:boolean){
  const chunk=(kind:string,data:Buffer)=>{
    const tag=Buffer.from(kind),size=Buffer.alloc(4),checksum=Buffer.alloc(4)
    size.writeUInt32BE(data.length)
    let crc=0xffffffff
    for(const b of Buffer.concat([tag,data])){crc^=b;for(let i=0;i<8;i++)crc=crc>>>1^(crc&1?0xedb88320:0)}
    checksum.writeUInt32BE((~crc)>>>0);return Buffer.concat([size,tag,data,checksum])
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(32);header.writeUInt32BE(24,4);header[8]=8
  const pixels=Buffer.concat(Array.from({length:24},()=>Buffer.concat([Buffer.from([0]),Buffer.alloc(32,white?255:0)])))
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))])
}
test('静帧、参考对照、返工和人工签收在刷新后可追溯',async({page,request})=>{
 const projectId='qa_'+Date.now()
 let state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 async function save(type:string,payload:Record<string,unknown>){
   const r=await request.post(api+'/api/v1/commands',{data:{type,payload:{projectId,...payload},expectedVersion:state.version}})
   expect(r.ok(),await r.text()).toBe(true);state=(await r.json()).data
 }
 await save('CREATE_PROJECT',{id:projectId,title:'质检对照'})
 for(const [id,white] of [['black',false],['white',true]] as const){
   const bytes=png(white)
   const file=(await(await request.post(api+'/api/v1/files',{multipart:{file:{name:id+'.png',mimeType:'image/png',buffer:bytes}}})).json()).data
   await save('ADD_ASSET',{asset:{id,projectId,name:id+'.png',type:'image/png',size:bytes.length,fileRef:file.fileRef,sha256:file.sha256,createdAt:'',source:'test'}})
 }
 await page.goto('/projects/'+projectId+'?node=N36')
 const panel=page.getByRole('region',{name:'原件质检'})
 await panel.getByLabel('选择送审原件').selectOption('black')
 await panel.getByRole('button',{name:'测量原件'}).click()
 await expect(panel).toContainText('疑似全黑')
 await panel.getByLabel('并排对照').selectOption('white');await expect(panel.locator('img')).toHaveCount(2)
 await panel.getByLabel('复核位置和结果').fill('开场为全黑，应换为角色画面')
 await panel.getByRole('button',{name:'退回返工'}).click()
 await expect(panel.getByRole('status')).toContainText('已退回返工')
 await page.reload();await panel.getByLabel('选择送审原件').selectOption('black')
 await expect(panel.getByLabel('复核位置和结果')).toHaveValue('开场为全黑，应换为角色画面')
 await panel.getByLabel('选择送审原件').selectOption('white')
 await panel.getByRole('button',{name:'测量原件'}).click();await expect(panel).toContainText('疑似全白')
 await panel.getByLabel('复核位置和结果').fill('片尾有意白场，已对照镜头用途。')
 await panel.getByText('已完整查看原件并核对上述项目').click()
 await panel.getByRole('button',{name:'人工确认本原件'}).click()
 await expect(panel.getByRole('status')).toContainText('人工已确认')
})

test('母版逐镜对照能区分真实缺口和有意静止，静态图不覆盖动态时间线',async({page,request})=>{
 const marker=`mr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`
 const projectId='motion_qa_'+marker
 const masterId=`master_${marker}`,clipId=`clip_${marker}`,stillId=`still_${marker}`
 let state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 async function save(type:string,payload:Record<string,unknown>){
   const r=await request.post(api+'/api/v1/commands',{data:{type,payload:{projectId,...payload},expectedVersion:state.version}})
   expect(r.ok(),await r.text()).toBe(true);state=(await r.json()).data
 }
 const catalog=(await(await request.get(api+'/api/v1/catalog')).json()).data
 async function approve(gateId:string){
   const project=state.projects.find((item:any)=>item.id===projectId)
   const gate=catalog.gates.find((item:any)=>item.id===gateId)
   const fingerprint=`${project.id}|${project.platforms.join(',')}|${gate.watches.map((id:string)=>{const node=project.nodes[id];return `${id}@${node.revision}:${node.status}${node.visualInputRevision?'~v'+node.visualInputRevision:''}`}).join('|')}`
   await save('APPROVE_GATE',{gateId,fingerprint})
 }
 await save('CREATE_PROJECT',{id:projectId,title:'静态与动态时间线对照'})
 for(const nodeId of ['N02','N03','N04','N05','N06','N07'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 await approve('G01')
 for(const nodeId of ['N08','N09'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 for(const nodeId of ['N10','N11','N12','N13','N14'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 await approve('G02')
 for(const nodeId of ['N15','N16','N17','N18','N19','N20','N21'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 const script=JSON.stringify({segments:[{id:'S01',action:'人物推开木门走进屋内。',transition:'动作落稳后切至下一镜。',dialogue:[]},{id:'S02',action:'片尾停在窗边留白。',transition:'留白后结束。',dialogue:[]}],claims:[],sourceRefs:['隔离验收原创分镜'],estimatedDurationMs:900,noDialogueReason:'隔离母版验收镜头，全片无可见对白。'})
 const spoken=JSON.stringify({spokenScript:'',pronunciationGuide:[],timingEstimate:1,previewRefs:[],noDialogueReason:'隔离母版验收无对白。'})
 const storyboard=JSON.stringify({shots:[{id:'S01',action:'人物推开木门走进屋内。',framing:'中景',source:'动态视频素材',transition:'动作落稳后切至下一镜。',durationMs:600,prompt:'人物推开木门走进屋内，镜头保持中景。',dialogue:[]},{id:'S02',action:'片尾停在窗边留白。',framing:'远景',source:'动态视频素材',transition:'留白后结束。',durationMs:300,prompt:'窗边留白的动态镜头。',dialogue:[]}],assetNeeds:[],styleGuideRef:'隔离验收青灰色调',animaticRef:'不适用：单镜头隔离验收未预演',hardShotTest:'不适用：单镜头隔离验收未试做'})
 async function completeScript(nodeId:string,text:string){
   await save('SAVE_NODE',{nodeId,text,complete:false})
   await save('SAVE_NODE',{nodeId,text,complete:true,scriptReviewed:true})
 }
 await completeScript('N22',script)
 await completeScript('N23',spoken)
 await completeScript('N24',storyboard)
 const fs=await import('node:fs')
 const master=fs.readFileSync(new URL('./fixtures/blue.webm',import.meta.url))
 const clip=fs.readFileSync(new URL('./fixtures/green.webm',import.meta.url))
 for(const [id,mime,bytes,name] of [[masterId,'video/webm',master,`master-${marker}.webm`],[clipId,'video/webm',clip,`clip-${marker}.webm`],[stillId,'image/png',png(true),`still-${marker}.png`]] as const){
   const file=(await(await request.post(api+'/api/v1/files',{multipart:{file:{name,mimeType:mime,buffer:bytes}}})).json()).data
   await save('ADD_ASSET',{asset:{id,projectId,name,type:mime,size:bytes.length,fileRef:file.fileRef,sha256:file.sha256,createdAt:'',source:'test'}})
 }
 await save('CREATE_VISUAL_NEED',{id:'need-main',title:'主体动态',shotId:'S01',productionNodeId:'N27',desiredStartMs:0,desiredEndMs:600,motionIntent:'ACTION'})
 await save('CREATE_VISUAL_NEED',{id:'need-still',title:'片尾留白',shotId:'S02',productionNodeId:'N27',desiredStartMs:600,desiredEndMs:900,motionIntent:'STILL'})
 await save('CREATE_VISUAL_BATCH',{id:'batch-main',needId:'need-main',mediaKind:'VIDEO',prompt:'前段动态动作',externalModel:'fixture',budgetCents:0,parameters:{}})
 await save('CREATE_VISUAL_BATCH',{id:'batch-main-image',needId:'need-main',mediaKind:'IMAGE',prompt:'静态补位负例',externalModel:'fixture',budgetCents:0,parameters:{}})
 await save('CREATE_VISUAL_BATCH',{id:'batch-still-video',needId:'need-still',mediaKind:'VIDEO',prompt:'留白动态镜头',externalModel:'fixture',budgetCents:0,parameters:{}})
 await save('IMPORT_VISUAL_CANDIDATE',{id:'cand-clip',batchId:'batch-main',assetId:clipId,durationMs:600,costCents:0})
 await save('IMPORT_VISUAL_CANDIDATE',{id:'cand-still',batchId:'batch-main-image',assetId:stillId,costCents:0})
 await save('IMPORT_VISUAL_CANDIDATE',{id:'cand-still-video',batchId:'batch-still-video',assetId:clipId,durationMs:600,costCents:0})
 await save('ADOPT_VISUAL_CANDIDATE',{id:'place-main-a',candidateId:'cand-clip',purpose:'TIMELINE',sourceInMs:0,sourceOutMs:300,targetStartMs:0,targetEndMs:300,trackId:'V1',reason:'动态视频覆盖前段'})
 await save('ADOPT_VISUAL_CANDIDATE',{id:'place-still-negative',candidateId:'cand-still',purpose:'TIMELINE',targetStartMs:300,targetEndMs:600,trackId:'V1',reason:'负例：静态图不能覆盖动态镜头缺口'})
 await save('ADOPT_VISUAL_CANDIDATE',{id:'place-still-shot',candidateId:'cand-still-video',purpose:'TIMELINE',sourceInMs:0,sourceOutMs:300,targetStartMs:600,targetEndMs:900,trackId:'V1',reason:'有意静止镜头交接'})
 await save('USE_VISUAL_PLAN',{nodeId:'N32',placementIds:['place-main-a','place-still-negative','place-still-shot']})
 const initialTimeline=(await(await request.get(api+'/api/v1/media-quality/timeline?projectId='+projectId)).json()).data
 const initialMain=initialTimeline.shots.find((shot:any)=>shot.id==='need-main')
 expect(initialMain.gaps).toEqual([{startMs:300,endMs:600}])
 expect(initialMain.segments.some((segment:any)=>segment.mediaKind==='VIDEO')).toBe(true)
 expect(initialMain.segments.some((segment:any)=>segment.mediaKind==='IMAGE')).toBe(true)
 const initialStill=initialTimeline.shots.find((shot:any)=>shot.id==='need-still')
 expect(initialStill.motionIntent).toBe('STILL')
 expect(initialStill.gaps).toEqual([])
 await page.goto('/projects/'+projectId+'?node=N37')
 const panel=page.getByRole('region',{name:'原件质检'})
 await panel.getByLabel('选择送审原件').selectOption(masterId)
 await expect(panel).toContainText('精剪 N32 实际采用')
 await expect(panel).toContainText('有缺口')
 const mainDetails=panel.locator('details').filter({hasText:'S01'})
 await expect(mainDetails.locator('summary')).toContainText('动态画面 · 有缺口')
 await mainDetails.locator('summary').click()
 await expect(mainDetails).toContainText('静态原图')
 const stillDetails=panel.locator('details').filter({hasText:'S02'})
 await expect(stillDetails.locator('summary')).toContainText('有意静止')
 await expect(stillDetails.locator('summary')).not.toContainText('有缺口')
 await panel.getByRole('button',{name:'测量原件'}).click()
 await expect(panel.getByText('人工复核记录',{exact:true})).toBeVisible()
 await panel.getByText('全片无可见对白').click()
 await panel.getByLabel('复核位置和结果').fill('S01 动态镜头仍有真实缺口，S02 为有意静止。')
 await panel.getByText('已完整查看原件并核对上述项目').click()
 await panel.getByRole('button',{name:'人工确认本原件'}).click()
 await expect(page.getByText('采用表仍有画面缺口，请返回剪辑更新交接')).toBeVisible()
 state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 await save('ADOPT_VISUAL_CANDIDATE',{id:'place-main-b',candidateId:'cand-clip',purpose:'TIMELINE',sourceInMs:300,sourceOutMs:600,targetStartMs:300,targetEndMs:600,trackId:'V1',reason:'用动态视频补齐真实缺口',replacesId:'place-still-negative'})
 await save('USE_VISUAL_PLAN',{nodeId:'N32',placementIds:['place-main-a','place-main-b','place-still-shot']})
 const filledTimeline=(await(await request.get(api+'/api/v1/media-quality/timeline?projectId='+projectId)).json()).data
 const filledMain=filledTimeline.shots.find((shot:any)=>shot.id==='need-main')
 expect(filledMain.gaps).toEqual([])
 expect(filledMain.segments.every((segment:any)=>segment.mediaKind==='VIDEO')).toBe(true)
 await page.reload();await panel.getByLabel('选择送审原件').selectOption(masterId)
 await expect(panel).toContainText('精剪 N32 实际采用')
 await expect(panel.locator('details').filter({hasText:'S02'}).locator('summary')).toContainText('有意静止')
 await expect(panel.locator('details').filter({hasText:'S01'}).locator('summary')).not.toContainText('有缺口')
 await expect(panel.getByRole('status')).toContainText('制作依据已变')
 await expect(panel).not.toContainText('有缺口')
})
