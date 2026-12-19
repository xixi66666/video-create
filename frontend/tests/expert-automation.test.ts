import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {initialState,applyCommand,makeProject,type Catalog} from '../src/lib/domain.ts'
import {
  DEFAULT_EXPERT_AUTOMATION,
  DEFAULT_EXPERT_AUTOMATION_MAX_RUNS,
  EXPERT_AUTOMATION_POLL_MS,
  EXPERT_AUTOMATION_STATUSES,
  MAX_EXPERT_AUTOMATION_RUNS,
  MIN_EXPERT_AUTOMATION_RUNS,
  buildExpertAutomationStatusUrl,
  buildSetExpertAutomationPayload,
  countActiveExpertAutomationItems,
  createSmartFixtureAutomation,
  fetchExpertAutomationStatus,
  isExpertAutomationEnabled,
  isLiveExpertAutomationActive,
  normalizeExpertAutomation,
  normalizeProjectExpertAutomation,
  parseCreatedExpertAutomation,
  parseExpertAutomationMaxRuns,
  parseExpertAutomationStatus,
  parseSetExpertAutomationPayload,
  requiresLiveConsent,
  resolveSetExpertAutomation,
  summarizeExpertAutomation,
  type ExpertAutomationItem,
  type ExpertAutomationStatus,
} from '../src/lib/expert-automation.ts'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const base=()=>initialState(catalog)
const projectId='sample_focus'
const manual=normalizeExpertAutomation(undefined)
const smartFixture=createSmartFixtureAutomation()
const smartLive={mode:'SMART' as const,paused:false,runMode:'LIVE' as const,maxRuns:10}
const smartLivePaused={...smartLive,paused:true}

test('自动协作缺省为手动，旧作品和异常字段不会自动启用；上限默认 10 且仅 1–49 整数',()=>{
 assert.deepEqual(manual,{mode:'MANUAL',paused:false,runMode:'FIXTURE',maxRuns:10})
 assert.equal(DEFAULT_EXPERT_AUTOMATION_MAX_RUNS,10)
 assert.equal(MIN_EXPERT_AUTOMATION_RUNS,1)
 assert.equal(MAX_EXPERT_AUTOMATION_RUNS,49)
 const oldProject={id:'legacy',title:'旧作品'}
 assert.deepEqual(normalizeProjectExpertAutomation(oldProject),manual)
 assert.equal(isExpertAutomationEnabled(undefined),false)
 assert.equal(isExpertAutomationEnabled(oldProject),false)
 assert.equal(isExpertAutomationEnabled({mode:'smart',runMode:'LIVE'}),false)
 const normalized=normalizeExpertAutomation({mode:'SMART',paused:false,runMode:'LIVE',maxRuns:12})
 assert.deepEqual(normalized,{mode:'SMART',paused:false,runMode:'LIVE',maxRuns:12})
 assert.equal(normalizeProjectExpertAutomation({expertAutomation:normalized}).mode,'SMART')
 assert.deepEqual(normalizeExpertAutomation({mode:'MANUAL',paused:true,runMode:'LIVE',maxRuns:5}),{mode:'MANUAL',paused:true,runMode:'LIVE',maxRuns:5})
 for(const invalidConfig of [
  {mode:'SMART',maxRuns:0},
  {mode:'SMART',paused:false,runMode:'LIVE'},
  {mode:'SMART',paused:'no',runMode:'FIXTURE',maxRuns:10},
  {mode:'SMART',paused:false,runMode:'BAD',maxRuns:10},
  {mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:'10'},
  {mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:50},
  {mode:'AUTO',paused:false,runMode:'FIXTURE',maxRuns:10},
  {mode:'SMART'},
 ]){
  assert.deepEqual(normalizeExpertAutomation(invalidConfig),manual)
  assert.equal(isExpertAutomationEnabled(invalidConfig),false)
 }
 for(const value of [0,50,-1,1.5,NaN,Infinity,'','x',true,null,{},'1.5']){
  assert.throws(()=>parseExpertAutomationMaxRuns(value),/1–49/)
 }
 for(const [input,expected] of [[1,1],[49,49],['1',1],['49',49],[' 12 ',12]] as const)assert.equal(parseExpertAutomationMaxRuns(input),expected)
})

test('新建作品只能显式选择 SMART FIXTURE，缺省保持手动',()=>{
 assert.equal(parseCreatedExpertAutomation(undefined),undefined)
 assert.equal(parseCreatedExpertAutomation(null),undefined)
 assert.deepEqual(parseCreatedExpertAutomation({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10}),smartFixture)
 assert.deepEqual(parseCreatedExpertAutomation({mode:'SMART',runMode:'FIXTURE'}),smartFixture)
 assert.deepEqual(parseCreatedExpertAutomation({mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:3}),{mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:3})
 for(const invalid of [
  {mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10},
  {mode:'SMART',paused:true,runMode:'FIXTURE',maxRuns:10},
  {mode:'MANUAL',paused:false,runMode:'FIXTURE',maxRuns:10},
  {mode:'SMART',runMode:'FIXTURE',maxRuns:0},
  {mode:'SMART',runMode:'FIXTURE',extra:true},
  'SMART',
 ])assert.throws(()=>parseCreatedExpertAutomation(invalid),/SMART FIXTURE|1–49|未知字段/)
 const created=makeProject({id:'p_manual',title:'旧方式作品'},catalog.nodes)
 assert.equal(created.expertAutomation,undefined)
 const auto=makeProject({id:'p_auto',title:'自动协作作品',expertAutomation:{mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10}},catalog.nodes)
 assert.deepEqual(auto.expertAutomation,smartFixture)
 assert.equal(Object.keys(auto.nodes).length,49)
 assert.throws(()=>makeProject({id:'p_bad',title:'非法创建',expertAutomation:{mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10}},catalog.nodes),/SMART FIXTURE/)
})

test('LIVE 启用/恢复与有效 LIVE 提额须显式同意；降额、暂停与切手动无需确认',()=>{
 assert.equal(requiresLiveConsent(undefined,smartFixture),false)
 assert.equal(requiresLiveConsent(undefined,smartLive),true)
 assert.equal(requiresLiveConsent(manual,smartLive),true)
 assert.equal(requiresLiveConsent(manual,smartLivePaused),false)
 assert.equal(requiresLiveConsent(smartLivePaused,smartLive),true)
 assert.equal(requiresLiveConsent(smartLive,smartLive),false)
 assert.equal(requiresLiveConsent(smartLive,{...smartLive,maxRuns:20}),true)
 assert.equal(requiresLiveConsent(smartLive,{...smartLive,maxRuns:5}),false)
 assert.equal(requiresLiveConsent(smartLive,{...smartLive,maxRuns:9}),false)
 assert.equal(requiresLiveConsent(smartLivePaused,{...smartLive,paused:true,maxRuns:20}),false)
 assert.equal(requiresLiveConsent(smartLive,{...smartLive,paused:true}),false)
 assert.equal(requiresLiveConsent(smartLive,{mode:'MANUAL',paused:false,runMode:'LIVE',maxRuns:10}),false)
 assert.equal(isLiveExpertAutomationActive(smartLive),true)
 assert.equal(isLiveExpertAutomationActive(smartLivePaused),false)
 assert.equal(isLiveExpertAutomationActive(smartFixture),false)

 assert.deepEqual(buildSetExpertAutomationPayload(projectId,undefined,smartFixture),{
  projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10,
 })
 assert.throws(()=>buildSetExpertAutomationPayload(projectId,undefined,smartLive),/显式确认/)
 assert.deepEqual(buildSetExpertAutomationPayload(projectId,undefined,smartLive,true),{
  projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10,confirmLive:true,
 })
 assert.throws(()=>buildSetExpertAutomationPayload(projectId,smartLivePaused,smartLive),/显式确认/)
 assert.deepEqual(buildSetExpertAutomationPayload(projectId,smartLivePaused,smartLive,true),{
  projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10,confirmLive:true,
 })
 const pause=buildSetExpertAutomationPayload(projectId,smartLive,smartLivePaused,false)
 assert.deepEqual(pause,{projectId,mode:'SMART',paused:true,runMode:'LIVE',maxRuns:10})
 assert.equal('confirmLive' in pause,false)
 assert.throws(()=>buildSetExpertAutomationPayload(projectId,smartLive,{...smartLive,maxRuns:20}),/显式确认/)
 assert.deepEqual(buildSetExpertAutomationPayload(projectId,smartLive,{...smartLive,maxRuns:20},true),{
  projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:20,confirmLive:true,
 })
 const lower=buildSetExpertAutomationPayload(projectId,smartLive,{...smartLive,maxRuns:5},true)
 assert.deepEqual(lower,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:5})
 assert.equal('confirmLive' in lower,false)
 assert.deepEqual(buildSetExpertAutomationPayload(projectId,smartLive,{mode:'MANUAL',paused:false,runMode:'LIVE',maxRuns:10}),{
  projectId,mode:'MANUAL',paused:false,runMode:'LIVE',maxRuns:10,
 })
 assert.throws(()=>buildSetExpertAutomationPayload('',undefined,smartFixture),/作品编号无效/)
 assert.throws(()=>buildSetExpertAutomationPayload('bad id',undefined,smartFixture),/作品编号无效/)
 assert.throws(()=>buildSetExpertAutomationPayload(projectId,undefined,{...smartFixture,runMode:'BAD'}),/运行模式/)
 assert.throws(()=>buildSetExpertAutomationPayload(projectId,undefined,{...smartFixture,paused:'yes'}),/暂停状态/)
})

test('命令载荷严格校验字段，禁止伪造 confirmLive 或借缺省值静默开启',()=>{
 assert.deepEqual(parseSetExpertAutomationPayload({projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10}),{
  projectId,config:smartFixture,confirmLive:false,
 })
 assert.deepEqual(parseSetExpertAutomationPayload({projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:12,confirmLive:true}),{
  projectId,config:{mode:'SMART',paused:false,runMode:'LIVE',maxRuns:12},confirmLive:true,
 })
 for(const invalid of [
  {projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10,confirmLive:false},
  {projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10,confirmLive:'true'},
  {projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10,extra:true},
  {projectId,mode:'SMART',runMode:'FIXTURE',maxRuns:10},
  {projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:50},
  {projectId:'',mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10},
 ])assert.throws(()=>parseSetExpertAutomationPayload(invalid),/无效|仅接受 true|未知字段|须为|编号/)
 assert.deepEqual(resolveSetExpertAutomation(undefined,{projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:8}),{
  projectId,config:{mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:8},
 })
 assert.throws(()=>resolveSetExpertAutomation(undefined,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:8}),/显式确认/)
 assert.throws(()=>resolveSetExpertAutomation(smartLivePaused,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:8}),/显式确认/)
 assert.equal(resolveSetExpertAutomation(smartLivePaused,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:8,confirmLive:true}).config.paused,false)
 assert.throws(()=>resolveSetExpertAutomation(smartLive,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:20}),/显式确认/)
 assert.equal(resolveSetExpertAutomation(smartLive,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:20,confirmLive:true}).config.maxRuns,20)
 assert.equal(resolveSetExpertAutomation(smartLive,{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:5}).config.maxRuns,5)
})

test('自动化状态响应严格校验 used、节点、角色、会诊列表和合法状态',()=>{
 const valid={
  used:2,
  items:[
   {nodeId:'N23',role:'WRITER',consultationRoles:['FACT_CHECK','WRITER'],status:'RUNNING',runId:'run_1'},
   {nodeId:'N24',role:'ART_CONTINUITY',consultationRoles:[],status:'FAILED',reason:'需要人工核对'},
   {nodeId:'N25',role:'DIRECTOR',consultationRoles:[],status:'MANUAL'},
  ],
 }
 const parsed=parseExpertAutomationStatus(valid)
 assert.deepEqual(parsed,valid)
 assert.deepEqual(EXPERT_AUTOMATION_STATUSES,[
  'READY','BLOCKED','PAUSED','QUEUED','RUNNING','WAITING_ACCEPTANCE','FAILED','STALE','DONE','MANUAL',
 ])
 for(const status of EXPERT_AUTOMATION_STATUSES){
  assert.equal(parseExpertAutomationStatus({used:0,items:[{nodeId:'N23',role:'WRITER',consultationRoles:[],status}]}).items[0].status,status)
 }
 for(const invalid of [
  null,
  [],
  {used:-1,items:[]},
  {used:1.2,items:[]},
  {used:'1',items:[]},
  {used:1,items:{}},
  {used:1,items:[null]},
  {used:1,items:[{role:'WRITER',consultationRoles:[],status:'READY'}]},
  {used:1,items:[{nodeId:'N23',consultationRoles:[],status:'READY'}]},
  {used:1,items:[{nodeId:'N23',role:'WRITER',consultationRoles:'FACT_CHECK',status:'READY'}]},
  {used:1,items:[{nodeId:'N23',role:'WRITER',consultationRoles:[1],status:'READY'}]},
  {used:1,items:[{nodeId:'N23',role:'WRITER',consultationRoles:[],status:'SUCCESS'}]},
  {used:1,items:[{nodeId:'N23',role:'WRITER',consultationRoles:[],status:'READY',runId:12}]},
  {used:1,items:[{nodeId:'N23',role:'WRITER',consultationRoles:[],status:'READY',reason:false}]},
 ])assert.throws(()=>parseExpertAutomationStatus(invalid),/状态|used|status|runId|reason|数组|nodeId|role|字符串|无效/)
})

test('运行状态汇总区分手动、暂停、读取失败、活动优先与人工处理项',()=>{
 const item=(status:ExpertAutomationItem['status']):ExpertAutomationItem=>({nodeId:'N23',role:'WRITER',consultationRoles:[],status})
 assert.deepEqual(summarizeExpertAutomation(manual),{status:'MANUAL',label:'手动模式',tone:'neutral'})
 assert.deepEqual(summarizeExpertAutomation(smartFixture),{status:'LOADING',label:'读取运行状态…',tone:'neutral'})
 assert.equal(summarizeExpertAutomation(smartFixture,null,{loading:false}).label,'等待读取状态')
 assert.deepEqual(summarizeExpertAutomation(smartFixture,null,{error:'服务不可用'}),{status:'UNAVAILABLE',label:'状态暂不可用',tone:'danger'})
 assert.deepEqual(summarizeExpertAutomation(smartFixture,{used:0,items:[]}),{status:'READY',label:'待运行',tone:'info'})
 assert.equal(summarizeExpertAutomation(smartLivePaused,{used:1,items:[item('RUNNING')]}).label,'已暂停')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('DONE'),item('RUNNING')]}).status,'RUNNING')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('DONE'),item('WAITING_ACCEPTANCE')]}).status,'WAITING_ACCEPTANCE')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('FAILED')]}).tone,'danger')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('STALE')]}).label,'有过期项')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('PAUSED')]}).status,'PAUSED')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('DONE')]}).status,'DONE')
 assert.equal(summarizeExpertAutomation(smartFixture,{used:1,items:[item('MANUAL')]}).status,'MANUAL')
 assert.equal(countActiveExpertAutomationItems([item('QUEUED'),item('RUNNING'),item('WAITING_ACCEPTANCE'),item('FAILED'),item('DONE')]),3)
})

test('状态接口只构造约定 URL，并显式处理 HTTP、非 JSON、缺 data 与网络失败',async()=>{
 assert.equal(buildExpertAutomationStatusUrl(projectId),'/api/v1/agent-runs/automation?projectId=sample_focus')
 assert.equal(buildExpertAutomationStatusUrl('proj_a/b'),'/api/v1/agent-runs/automation?projectId=proj_a%2Fb')
 assert.throws(()=>buildExpertAutomationStatusUrl(' '),/作品编号无效/)
 let calls:unknown[]=[]
 const data:ExpertAutomationStatus={used:1,items:[{nodeId:'N23',role:'WRITER',consultationRoles:['FACT_CHECK'],status:'RUNNING',runId:'run_1'}]}
 const fetcher=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  calls.push({input:String(input),init})
  return new Response(JSON.stringify({code:'OK',message:'ok',data,requestId:'req_1'}),{status:200,headers:{'Content-Type':'application/json'}})
 }) as typeof fetch
 assert.deepEqual(await fetchExpertAutomationStatus(projectId,{fetcher}),data)
 assert.equal(calls.length,1)
 const call=calls[0] as {input:string;init:RequestInit}
 assert.equal(call.input,'/api/v1/agent-runs/automation?projectId=sample_focus')
 assert.equal(call.init.method,'GET')
 assert.equal(call.init.cache,'no-store')
 assert.ok(call.init.signal instanceof AbortSignal)

 const failing=(status:number,body:unknown)=>(async()=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}})) as unknown as typeof fetch
 await assert.rejects(()=>fetchExpertAutomationStatus(projectId,{fetcher:failing(503,{message:'服务暂时不可用'})}),/服务暂时不可用/)
 await assert.rejects(()=>fetchExpertAutomationStatus(projectId,{fetcher:failing(500,{})}),/HTTP 500/)
 await assert.rejects(()=>fetchExpertAutomationStatus(projectId,{fetcher:failing(200,{code:'OK'})}),/缺少 data/)
 await assert.rejects(()=>fetchExpertAutomationStatus(projectId,{fetcher:failing(200,{data:{used:-1,items:[]}})}),/used/)
 const invalidJson=(async()=>new Response('not-json',{status:200})) as unknown as typeof fetch
 await assert.rejects(()=>fetchExpertAutomationStatus(projectId,{fetcher:invalidJson}),/不是有效 JSON/)
 const offline=(async()=>{throw new TypeError('failed')}) as unknown as typeof fetch
 await assert.rejects(()=>fetchExpertAutomationStatus(projectId,{fetcher:offline}),/无法连接工作区服务/)
 await assert.rejects(()=>fetchExpertAutomationStatus(' ',{fetcher}),/作品编号无效/)
})

test('领域命令只在显式同意下启用/恢复 LIVE，并保留旧作品、节点与审批不变',()=>{
 const initial=base()
 const before=JSON.parse(JSON.stringify(initial.projects[0]))
 const enabled=applyCommand(initial,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:12}},catalog)
 assert.deepEqual(enabled.projects[0].expertAutomation,{mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:12})
 assert.equal(enabled.version,initial.version+1)
 assert.deepEqual(enabled.projects[0].nodes,before.nodes)
 assert.deepEqual(enabled.projects[0].approvals,before.approvals)
 assert.equal(initial.projects[0].expertAutomation,undefined)

 assert.throws(()=>applyCommand(initial,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10}},catalog),/显式确认/)
 const live=applyCommand(initial,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10,confirmLive:true}},catalog)
 assert.deepEqual(live.projects[0].expertAutomation,smartLive)
 const paused=applyCommand(live,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:true,runMode:'LIVE',maxRuns:10}},catalog)
 assert.deepEqual(paused.projects[0].expertAutomation,smartLivePaused)
 assert.throws(()=>applyCommand(paused,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10}},catalog),/显式确认/)
 const resumed=applyCommand(paused,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10,confirmLive:true}},catalog)
 assert.deepEqual(resumed.projects[0].expertAutomation,smartLive)
 assert.throws(()=>applyCommand(live,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:20}},catalog),/显式确认/)
 const adjusted=applyCommand(live,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:20,confirmLive:true}},catalog)
 assert.deepEqual(adjusted.projects[0].expertAutomation,{...smartLive,maxRuns:20})
 const lowered=applyCommand(live,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'LIVE',maxRuns:5}},catalog)
 assert.deepEqual(lowered.projects[0].expertAutomation,{...smartLive,maxRuns:5})
 const manualBack=applyCommand(live,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'MANUAL',paused:false,runMode:'LIVE',maxRuns:10}},catalog)
 assert.deepEqual(manualBack.projects[0].expertAutomation,{mode:'MANUAL',paused:false,runMode:'LIVE',maxRuns:10})
 assert.throws(()=>applyCommand(initial,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10,confirmLive:false}},catalog),/仅接受 true/)
 assert.throws(()=>applyCommand(initial,{type:'SET_EXPERT_AUTOMATION',payload:{projectId,mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10,other:1}},catalog),/未知字段/)
 assert.throws(()=>applyCommand(initial,{type:'SET_EXPERT_AUTOMATION',payload:{projectId:'missing_project',mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10}},catalog),/作品不存在/)
 assert.equal(initial.projects[0].expertAutomation,undefined)
})

test('领域创建作品支持可选 SMART FIXTURE，非法 LIVE 不会落库；旧作品迁移不自动启用',()=>{
 const initial=base()
 const created=applyCommand(initial,{type:'CREATE_PROJECT',payload:{id:'p_smart',title:'自动协作新作',expertAutomation:{mode:'SMART',paused:false,runMode:'FIXTURE',maxRuns:10}}},catalog)
 const project=created.projects.find(p=>p.id==='p_smart')!
 assert.deepEqual(project.expertAutomation,smartFixture)
 assert.equal(initial.projects.some(p=>p.id==='p_smart'),false)
 const manualCreated=applyCommand(initial,{type:'CREATE_PROJECT',payload:{id:'p_plain',title:'手动新作'}},catalog)
 assert.equal(manualCreated.projects.find(p=>p.id==='p_plain')!.expertAutomation,undefined)
 assert.throws(()=>applyCommand(initial,{type:'CREATE_PROJECT',payload:{id:'p_live',title:'非法真实模型',expertAutomation:{mode:'SMART',paused:false,runMode:'LIVE',maxRuns:10}}},catalog),/SMART FIXTURE/)
 const old=base()
 for(const project of old.projects)assert.equal(normalizeProjectExpertAutomation(project).mode,'MANUAL')
 assert.equal(EXPERT_AUTOMATION_POLL_MS>=1000,true)
})

test('前端接入保持自动状态 testid、仅启用时轮询、显式 LIVE 同意与创建勾选默认关闭',()=>{
 const panel=fs.readFileSync(new URL('../src/components/ExpertAutomationPanel.vue',import.meta.url),'utf8')
 const workspace=fs.readFileSync(new URL('../src/pages/Workspace.vue',import.meta.url),'utf8')
 const create=fs.readFileSync(new URL('../src/components/NewProject.vue',import.meta.url),'utf8')
 assert.ok(panel.includes('data-testid="expert-automation"'))
 assert.ok(panel.includes('data-testid="expert-automation-toggle"'))
 assert.ok(panel.includes('data-testid="expert-automation-status"'))
 assert.ok(panel.includes('const expanded=ref(false)')&&panel.includes('v-if="!isSample"'))
 assert.ok(workspace.includes("import ExpertAutomationPanel from '../components/ExpertAutomationPanel.vue'"))
 assert.ok(workspace.includes('<ExpertAutomationPanel v-if="!project.sample" :project="project"/>'))
 assert.ok(panel.includes('if(enabled.value)void refreshStatus()'))
 assert.ok(panel.includes('seq!==statusSeq')&&panel.includes('props.project.id!==projectId'))
 assert.ok(panel.includes('暂停自动调度')&&panel.includes('恢复自动调度')&&panel.includes('切换手动')&&panel.includes('保存设置')&&panel.includes('配置自动协作'))
 assert.ok(panel.includes('作品当前不是进行中，不能启用或恢复'))
 assert.ok(panel.includes('不会取消已提交或运行中的任务'))
 assert.ok(panel.includes('不自动采纳、完成或拍板'))
 assert.ok(panel.includes('查看专家团队')&&panel.includes('查看候选/返工'))
 assert.ok(panel.includes("type:'SET_EXPERT_AUTOMATION'"))
 assert.ok(create.includes('autoSmart:false'))
 assert.ok(create.includes('data-testid="new-project-expert-automation-checkbox"'))
 assert.ok(create.includes('SMART FIXTURE'))
 assert.ok(create.includes('createSmartFixtureAutomation()'))
 assert.ok(create.includes('buildSetExpertAutomationPayload(id,undefined,automation,false)'))
 assert.ok(create.includes('store.command({type:\'CREATE_PROJECT\',payload}'))
})
