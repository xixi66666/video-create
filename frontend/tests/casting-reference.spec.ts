import {test,expect} from '@playwright/test'
import {createHash} from 'node:crypto'
import {api,useIsolatedBackend} from './support/isolated-backend'
useIsolatedBackend()

function sha256(text:string){return createHash('sha256').update(text,'utf8').digest('hex')}

test('N27 FIXTURE 使用已复核 N23 七字段角色需求完成主责交付与独立评审',async({request})=>{
 test.setTimeout(60000)
 const ready=(await(await request.get(api+'/api/v1/agent-runs/readiness')).json()).data
 expect(ready.online).toBe(true)
 expect(ready.liveModelsEnabled).toBe(false)

 const marker=`cast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2,7)}`
 const projectId=`p_${marker}`
 let state=(await(await request.get(api+'/api/v1/workspace')).json()).data
 async function save(type:string,payload:Record<string,unknown>){
  const response=await request.post(api+'/api/v1/commands',{data:{type,payload:{projectId,...payload},expectedVersion:state.version}})
  expect(response.ok(),await response.text()).toBe(true)
  state=(await response.json()).data
  return state
 }
 const catalog=(await(await request.get(api+'/api/v1/catalog')).json()).data
 async function approve(gateId:string){
  const project=state.projects.find((item:any)=>item.id===projectId)
  const gate=catalog.gates.find((item:any)=>item.id===gateId)
  const fingerprint=`${project.id}|${project.platforms.join(',')}|${gate.watches.map((id:string)=>{
   const node=project.nodes[id]
   return `${id}@${node.revision}:${node.status}${node.visualInputRevision?'~v'+node.visualInputRevision:''}`
  }).join('|')}`
  await save('APPROVE_GATE',{gateId,fingerprint})
 }

 await save('CREATE_PROJECT',{id:projectId,title:'N27 选角参考跨服务隔离验收',brief:'隔离测试数据，不调用付费模型或真实生成',template:'SCREENCAST'})
 for(const nodeId of ['N02','N03','N04','N05','N06','N07'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 await approve('G01')
 for(const nodeId of ['N08','N09'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 for(const nodeId of ['N10','N11','N12','N13','N14'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})
 await approve('G02')
 for(const nodeId of ['N15','N16','N17','N18','N19','N20','N21'])await save('SAVE_NODE',{nodeId,text:`隔离验收人工产物 ${nodeId}`,complete:true})

 const n22=JSON.stringify({
  segments:[{id:'S01',action:'甲推门进门后转身。',transition:'动作落稳后切至下一镜。',dialogue:[{speaker:'甲',text:'你好。'},{speaker:'乙',text:'再说一遍。'}]}],
  claims:[],sourceRefs:['隔离验收原创'],estimatedDurationMs:2400
 })
 const n23Fields={
  spokenScript:'第1集：隔离测试\n甲：你好。\n乙：再说一遍。',
  pronunciationGuide:[],
  timingEstimate:4,
  previewRefs:[],
  characterNeeds:[
   {speaker:'甲',ageGroup:'青年',voiceTraits:['清亮'],faceShape:'圆脸',appearance:'青色长衫',evidence:'你好',uncertainties:['语气待定']},
   {speaker:'乙',ageGroup:'',voiceTraits:[],faceShape:'',appearance:'',evidence:'再说一遍',uncertainties:[]}
  ]
 }
 const n23=JSON.stringify(n23Fields)
 const n24=JSON.stringify({
  shots:[{id:'S01',action:'甲推门进门后转身。',framing:'中景',source:'动态视频素材',transition:'动作落稳后切至下一镜。',durationMs:2400,prompt:'甲推门进门后转身，镜头保持中景。',dialogue:[{line:1,speaker:'甲',text:'你好。'},{line:2,speaker:'乙',text:'再说一遍。'}]}],
  assetNeeds:[],styleGuideRef:'隔离验收青灰色调',animaticRef:'不适用：隔离验收未预演',hardShotTest:'不适用：隔离验收未试做'
 })
 async function completeScript(nodeId:string,text:string){
  await save('SAVE_NODE',{nodeId,text,complete:false})
  await save('SAVE_NODE',{nodeId,text,complete:true,scriptReviewed:true})
 }
 await completeScript('N22',n22)
 await completeScript('N23',n23)
 await completeScript('N24',n24)
 await approve('G03')
 await save('SKIP_NODE',{nodeId:'N25',reason:'隔离选角联调无需现场机位准备，改用纯动态生成镜头。'})
 const n26=JSON.stringify({
  scenario:'隔离验收：核对脚本与分镜对白在时间线中的顺序。',
  dataRefs:['隔离验收原创脚本'],
  privacyCheck:'仅使用隔离测试虚拟人物与原创内容，无隐私信息。',
  readiness:'隔离测试准备就绪，不执行真实演示录制或发布。'
 })
 await save('SAVE_NODE',{nodeId:'N26',text:n26,complete:true})

 const prepared=state.projects.find((item:any)=>item.id===projectId)
 expect(prepared.nodes.N23.status).toBe('COMPLETED')
 expect(prepared.nodes.N23.draft).toBe(n23)
 expect(prepared.nodes.N23.output).toBe(n23)
 expect(prepared.nodes.N23.scriptReview?.textSha256).toBe(sha256(n23))
 expect(prepared.nodes.N24.status).toBe('COMPLETED')
 expect(prepared.nodes.N25.status).toBe('SKIPPED')
 expect(prepared.nodes.N26.status).toBe('COMPLETED')

 const runId='run_'+crypto.randomUUID()
 const created=await request.post(api+'/api/v1/agent-runs',{data:{id:runId,projectId,nodeId:'N27',mode:'FIXTURE'}})
 expect(created.ok(),await created.text()).toBe(true)
 const createdRun=(await created.json()).data
 expect(createdRun.id).toBe(runId)
 expect(createdRun.mode).toBe('FIXTURE')
 expect(createdRun.executionMode).toBe('PLAN_ONLY')

 let detail:any
 await expect.poll(async()=>{
  const response=await request.get(api+'/api/v1/agent-runs/'+runId)
  expect(response.ok(),await response.text()).toBe(true)
  detail=(await response.json()).data
  return detail.runtime?.status
 },{timeout:45000,intervals:[250,500,1000]}).toBe('WAITING_ACCEPTANCE')
 expect(detail.state).toBe('SUBMITTED')
 expect(detail.nodeId).toBe('N27')
 expect(detail.runtime.status).toBe('WAITING_ACCEPTANCE')

 const artifacts=detail.runtime.artifacts??[]
 const candidates=artifacts.filter((artifact:any)=>artifact.kind==='CANDIDATE')
 const reviews=artifacts.filter((artifact:any)=>artifact.kind==='REVIEW')
 expect(candidates.length).toBeGreaterThan(0)
 expect(reviews.length).toBeGreaterThan(0)
 const candidate=candidates[candidates.length-1]
 expect(candidate.content.fixture).toBe(true)
 expect(candidate.content.executionMode).toBe('PLAN_ONLY')
 const review=reviews[reviews.length-1]
 expect(review.content.fixture).toBe(true)
 expect(review.content.verdict).toBe('PASS')
 expect(review.content.candidateHash).toBe(candidate.content.sha256)
 const events=detail.events??[]
 expect(events.some((event:any)=>event.kind==='CANDIDATE_CREATED'&&event.role==='CAPTURE')).toBe(true)
 expect(events.some((event:any)=>event.kind==='REVIEW_FINISHED'&&event.role==='REVIEWER')).toBe(true)

 const publicInput=detail.input??detail.runtime?.input??detail.runtime?.taskInput??detail.runtime?.payload?.input??detail.payload?.input
 if(publicInput&&typeof publicInput==='object'&&!Array.isArray(publicInput)){
  const reference=(publicInput as Record<string,any>).castingReference
  expect(reference).toBeTruthy()
  expect(Object.keys(reference).sort()).toEqual(['characterNeeds','nodeId','sourceSha256','spokenScript'])
  expect(reference.nodeId).toBe('N23')
  expect(reference.sourceSha256).toBe(sha256(n23))
  expect(reference.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
  expect(reference.spokenScript).toBe(n23Fields.spokenScript)
  expect(reference.characterNeeds).toEqual(n23Fields.characterNeeds)
  for(const item of reference.characterNeeds)expect(Object.keys(item).sort()).toEqual(['ageGroup','appearance','evidence','faceShape','speaker','uncertainties','voiceTraits'])
  expect(reference).not.toHaveProperty('draft')
  expect(reference).not.toHaveProperty('output')
  expect(reference).not.toHaveProperty('scriptReview')
  expect(reference).not.toHaveProperty('agentDraftReview')
  expect(JSON.stringify(reference)).not.toContain('pronunciationGuide')
 }
})
