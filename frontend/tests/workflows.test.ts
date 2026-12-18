import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {initialState,makeProject,blockingReasons,type Catalog,type Project,type WorkspaceState} from '../src/lib/domain.ts'
import {workflowComponents,workflowPresets,validateWorkflow,latestWorkflows,stepStatus,workflowBlockers,type WorkflowDefinition,type WorkflowStep,type WorkflowResult} from '../src/lib/workflows.ts'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T
const preset=(id:string)=>clone(workflowPresets.find(p=>p.id===id)!)
const step=(flow:WorkflowDefinition,id:string)=>flow.steps.find(s=>s.id===id)!
const makeResult=(data:Partial<WorkflowResult>={}):WorkflowResult=>({status:'COMPLETED',revision:1,text:'已完成材料',updatedAt:'2026-12-16T00:00:00.000Z',dependencies:{},...data})
const minimal=(steps:WorkflowStep[],id='wf_test'):WorkflowDefinition=>({id,name:'测试工作流',description:'隔离验证用例',version:1,baseTemplate:'SCREENCAST',steps})
const projectWith=(flow:WorkflowDefinition,platforms=['DOUYIN','XIAOHONGSHU'])=>{
  const project=makeProject({title:'工作流测试',id:'p_wf',platforms,template:'SCREENCAST'},catalog.nodes)
  project.workflow=clone(flow)
  return project
}

test('四套预设完整、组件锚点与模板合法且通过领域校验',()=>{
  assert.deepEqual(workflowPresets.map(p=>p.id),['finance','narrative','tech','history'])
  const nodeIds=new Set(catalog.nodes.map(n=>n.id))
  const ids=new Set(workflowComponents.map(c=>c.id))
  assert.equal(ids.size,workflowComponents.length)
  for(const component of workflowComponents){
    assert.ok(nodeIds.has(component.nodeId),component.id+' 锚点不存在')
    assert.equal(component.version,1)
  }
  const component=(id:string)=>workflowComponents.find(c=>c.id===id)!
  assert.deepEqual([component('market.input').kind,component('market.input').nodeId],['INPUT','N16'])
  assert.deepEqual([component('market.indicators').kind,component('market.indicators').nodeId],['PROGRAM','N17'])
  assert.deepEqual([component('market.chart').kind,component('market.chart').nodeId],['PROGRAM','N24'])
  for(const id of ['common.source','common.review','common.role','common.art','common.test','history.crosscheck'])assert.ok(ids.has(id))
  for(const anchor of ['N12','N16','N17','N18','N22','N23','N24','N27','N28','N31','N36','N37','N41'])
    assert.ok(workflowComponents.some(c=>c.kind==='NODE'&&c.nodeId===anchor),anchor+' 缺少 NODE 组件')
  for(const flow of workflowPresets){
    assert.equal(flow.version,1)
    assert.deepEqual(validateWorkflow(flow),[],flow.id)
    assert.ok(flow.steps.length>=1&&flow.steps.length<=60)
    const nodeAnchors=flow.steps.filter(s=>component(s.componentId).kind==='NODE').map(s=>component(s.componentId).nodeId)
    assert.equal(new Set(nodeAnchors).size,nodeAnchors.length,flow.id+' 重复 NODE 锚点')
    for(let i=0;i<flow.steps.length;i++)for(let j=i+1;j<flow.steps.length;j++){
      const a=flow.steps[i],b=flow.steps[j],dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y)
      assert.ok(!(dx<210&&dy<100),flow.id+' 步骤重叠 '+a.id+'/'+b.id)
    }
  }
})

test('财经预设先导入行情再计算指标和图表，脚本与分镜可追溯',()=>{
  const flow=preset('finance')
  const input=step(flow,'fin_input'),indicators=step(flow,'fin_indicators'),chart=step(flow,'fin_chart')
  assert.equal(input.componentId,'market.input')
  assert.deepEqual(input.dependsOn,[])
  assert.equal(indicators.dependsOn.length,1)
  assert.equal(step(flow,indicators.dependsOn[0]).componentId,'market.input')
  assert.equal(chart.dependsOn.length,1)
  assert.equal(step(flow,chart.dependsOn[0]).componentId,'market.indicators')
  assert.equal(indicators.period,5)
  const conditions=new Set([input,indicators,chart].map(s=>s.condition??'ALWAYS'))
  assert.equal(conditions.size,1)
  const project=projectWith(flow,['DOUYIN'])
  assert.equal(stepStatus(project,input),'READY')
  assert.equal(stepStatus(project,indicators),'BLOCKED')
  assert.ok(Object.values(project.nodes).every(n=>n.status==='NOT_STARTED'))
  const script=step(flow,'fin_n22'),board=step(flow,'fin_n24')
  assert.ok(script.dependsOn.some(id=>step(flow,id).componentId==='market.indicators'))
  assert.ok(board.dependsOn.some(id=>step(flow,id).componentId==='market.chart'))
  project.workflowResults={fin_input:makeResult()}
  assert.equal(stepStatus(project,indicators),'READY')
  project.workflowResults.fin_indicators=makeResult({dependencies:{fin_input:1}})
  assert.equal(stepStatus(project,chart),'READY')
})

test('古风预设保留《山君》标准和其他作品参考入口',()=>{
  const flow=preset('narrative')
  const text=JSON.stringify(flow)
  assert.ok(text.includes('《山君》'))
  assert.ok(text.includes('7714615876758162715'))
  assert.ok(text.includes('其他作品'))
  assert.ok(flow.steps.some(s=>s.componentId==='reference.select'))
  assert.equal(flow.baseTemplate,'AI_STORY')
  assert.ok(flow.steps.some(s=>s.componentId==='node.n28'&&s.prompt?.includes('MiMo')))
})

test('latestWorkflows 返回四套预设与自建各最新版本，旧工作区保持兼容',()=>{
  const state=initialState(catalog)
  assert.equal(latestWorkflows(state).length,4)
  assert.equal(state.workflows,undefined)
  const v1=minimal([{id:'s1',componentId:'common.source',name:'来源',x:40,y:80,dependsOn:[]}],'wf_custom');v1.version=1
  const v2=clone(v1);v2.version=2;v2.name='自建新版'
  const other=clone(v1);other.id='wf_other';other.version=4
  const fakePreset=clone(v1);fakePreset.id='finance';fakePreset.version=9
  state.workflows=[v1,v2,other,fakePreset]
  const list=latestWorkflows(state)
  assert.deepEqual(list.map(w=>w.id),['finance','narrative','tech','history','wf_custom','wf_other'])
  assert.equal(list.find(w=>w.id==='wf_custom')?.version,2)
  assert.equal(list.find(w=>w.id==='finance')?.version,1)
  assert.equal(list.find(w=>w.id==='wf_other')?.version,4)
  assert.equal(validateWorkflow(v1).length,0)
})

test('validateWorkflow 拒绝悬空、重复、自环、环与非法锚点方向',()=>{
  const base=()=>{const f=preset('finance');f.id='wf_test';return f}
  let f=base();step(f,'fin_source').dependsOn=['ghost'];assert.ok(validateWorkflow(f).some(e=>e.includes('不存在')))
  f=base();step(f,'fin_input').dependsOn=['fin_input'];assert.ok(validateWorkflow(f).some(e=>e.includes('自环')))
  f=base();step(f,'fin_n16').dependsOn=['fin_input','fin_input'];assert.ok(validateWorkflow(f).some(e=>e.includes('重复')))
  f=base();step(f,'fin_n22').dependsOn.push('fin_chart');assert.ok(validateWorkflow(f).some(e=>e.includes('后锚点')))
  f=base();step(f,'fin_n18').dependsOn=step(f,'fin_n18').dependsOn.filter(id=>id!=='fin_review');step(f,'fin_review').dependsOn=['fin_n18']
  assert.ok(validateWorkflow(f).some(e=>e.includes('NODE 出边')))
  const cycle=minimal([
    {id:'s1',componentId:'common.source',name:'来源',x:40,y:80,dependsOn:['s2']},
    {id:'s2',componentId:'market.input',name:'行情',x:340,y:80,dependsOn:['s1']},
  ],'wf_cycle')
  assert.ok(validateWorkflow(cycle).some(e=>e.includes('环')))
  assert.deepEqual(validateWorkflow(minimal([
    {id:'only_pre',componentId:'common.source',name:'只含专业步骤',x:40,y:80,dependsOn:[]},
  ],'wf_pre')),[])
})

test('validateWorkflow 拒绝非法 NODE 条件、角色模型覆盖与重复 NODE 锚点',()=>{
  const base=()=>{const f=preset('finance');f.id='wf_test';return f}
  let f=base();step(f,'fin_n16').condition='DOUYIN';assert.ok(validateWorkflow(f).some(e=>e.includes('不能设置条件')))
  f=base();step(f,'fin_source').agentRole='WRITER';assert.ok(validateWorkflow(f).some(e=>e.includes('只有 NODE')))
  f=base();step(f,'fin_indicators').modelId='model-1';assert.ok(validateWorkflow(f).some(e=>e.includes('只有 NODE')))
  f=base();step(f,'fin_n16').agentRole='NOT_A_ROLE';assert.ok(validateWorkflow(f).some(e=>e.includes('角色不存在')))
  f=base();step(f,'fin_n16').modelId='bad id';assert.ok(validateWorkflow(f).some(e=>e.includes('模型引用')))
  f=base();step(f,'fin_n16').agentRole='WRITER';step(f,'fin_n16').modelId='model-1';assert.deepEqual(validateWorkflow(f),[])
  f=base();step(f,'fin_n17').agentRole='WRITER';assert.ok(validateWorkflow(f).some(e=>e.includes('FACT_CHECK')))
  f=base();step(f,'fin_source').prompt='密码：abc123';assert.ok(validateWorkflow(f).some(e=>e.includes('疑似凭据')))
  f=base();step(f,'fin_n16').agentRole='';step(f,'fin_n16').modelId='';assert.deepEqual(validateWorkflow(f),[])
  f=base();f.steps.push({id:'dup_n16',componentId:'node.n16',name:'重复资料',x:2740,y:180,dependsOn:[]})
  assert.ok(validateWorkflow(f).some(e=>e.includes('重复引用 NODE 锚点')))
})

test('validateWorkflow 校验名称长度、描述、坐标、步骤数、安全 ID 与版本',()=>{
  const base=()=>{const f=preset('finance');f.id='wf_test';return f}
  let f=base();step(f,'fin_source').id='1bad';assert.ok(validateWorkflow(f).some(e=>e.includes('安全标识')))
  f=base();step(f,'fin_source').id='constructor';assert.ok(validateWorkflow(f).some(e=>e.includes('安全标识')))
  f=base();f.id='custom';assert.ok(validateWorkflow(f).some(e=>e.includes('wf_')))
  f=base();f.version=-1;assert.ok(validateWorkflow(f).some(e=>e.includes('不能为负数')))
  f=base();f.version=0;assert.deepEqual(validateWorkflow(f),[])
  f=base();f.extraField='x';assert.ok(validateWorkflow(f).some(e=>e.includes('未知字段')))
  f=base();step(f,'fin_source').agentRole='WRITER';assert.ok(validateWorkflow(f).some(e=>e.includes('只有 NODE')))
  f=preset('finance');f.version=2;assert.ok(validateWorkflow(f).some(e=>e.includes('预设')))
  f=base();f.description='x'.repeat(501);assert.ok(validateWorkflow(f).some(e=>e.includes('描述')))
  f=base();step(f,'fin_source').name='';assert.ok(validateWorkflow(f).some(e=>e.includes('名称')))
  f=base();step(f,'fin_source').name='x'.repeat(81);assert.ok(validateWorkflow(f).some(e=>e.includes('名称')))
  f=base();step(f,'fin_source').prompt='x'.repeat(2001);assert.ok(validateWorkflow(f).some(e=>e.includes('制作要求')))
  f=base();step(f,'fin_source').source='x'.repeat(301);assert.ok(validateWorkflow(f).some(e=>e.includes('来源说明')))
  f=base();step(f,'fin_source').x=-1;assert.ok(validateWorkflow(f).some(e=>e.includes('x 坐标')))
  f=base();step(f,'fin_source').y=10001;assert.ok(validateWorkflow(f).some(e=>e.includes('y 坐标')))
  f=base();step(f,'fin_source').componentId='missing.component';assert.ok(validateWorkflow(f).some(e=>e.includes('组件不存在')))
  f=base();f.steps=[];assert.ok(validateWorkflow(f).some(e=>e.includes('1..60')))
  f=base();f.steps=Array.from({length:61},(_,i)=>({id:'s'+i,componentId:'common.source',name:'来源',x:40,y:i*101,dependsOn:[]}))
  assert.ok(validateWorkflow(f).some(e=>e.includes('1..60')))
})

test('validateWorkflow 强制财经指标与图表依赖、周期范围及相同条件',()=>{
  const base=()=>{const f=preset('finance');f.id='wf_test';return f}
  let f=base();step(f,'fin_indicators').dependsOn=[];assert.ok(validateWorkflow(f).some(e=>e.includes('market.input')))
  f=base();step(f,'fin_indicators').dependsOn=['fin_input','fin_source'];assert.ok(validateWorkflow(f).some(e=>e.includes('恰有一个')))
  f=base();step(f,'fin_chart').dependsOn=['fin_input'];assert.ok(validateWorkflow(f).some(e=>e.includes('market.indicators')))
  f=base();step(f,'fin_chart').condition='DOUYIN';assert.ok(validateWorkflow(f).some(e=>e.includes('条件必须相同')))
  f=base();step(f,'fin_input').period=5;assert.ok(validateWorkflow(f).some(e=>e.includes('period')))
  f=base();step(f,'fin_indicators').period=1;assert.ok(validateWorkflow(f).some(e=>e.includes('2..60')))
  f=base();step(f,'fin_indicators').period=61;assert.ok(validateWorkflow(f).some(e=>e.includes('2..60')))
  f=base();step(f,'fin_indicators').period=2.5;assert.ok(validateWorkflow(f).some(e=>e.includes('2..60')))
  f=base();step(f,'fin_indicators').period=10;assert.deepEqual(validateWorkflow(f),[])
})

test('stepStatus 支持多分支推进、条件不适用记录与上游失效传播',()=>{
  const tech=preset('tech')
  const project=projectWith(tech,['DOUYIN'])
  assert.equal(stepStatus(project,step(tech,'tech_source')),'READY')
  assert.equal(stepStatus(project,step(tech,'tech_test')),'READY')
  assert.equal(stepStatus(project,step(tech,'tech_n16')),'BLOCKED')
  assert.ok(workflowBlockers(project,'N16').some(r=>r.includes('规格与来源')))
  project.workflowResults={tech_source:makeResult()}
  assert.equal(stepStatus(project,step(tech,'tech_n16')),'READY')
  assert.deepEqual(workflowBlockers(project,'N16'),[])
  project.nodes.N16.status='COMPLETED'
  assert.equal(stepStatus(project,step(tech,'tech_n16')),'COMPLETED')
  assert.equal(stepStatus(project,step(tech,'tech_n17')),'BLOCKED')
  project.workflowResults.tech_test=makeResult()
  assert.equal(stepStatus(project,step(tech,'tech_n17')),'READY')

  const conditional=minimal([{id:'xhs',componentId:'platform.xhs.notes',name:'图文补充',x:40,y:80,dependsOn:[],condition:'XIAOHONGSHU'}],'wf_cond')
  const douyin=projectWith(conditional,['DOUYIN'])
  assert.equal(stepStatus(douyin,conditional.steps[0]),'BLOCKED')
  assert.ok(workflowBlockers(douyin,'N40').some(r=>r.includes('不适用')))
  douyin.workflowResults={xhs:makeResult({status:'SKIPPED',text:'',reason:''})}
  assert.equal(stepStatus(douyin,conditional.steps[0]),'BLOCKED')
  assert.ok(workflowBlockers(douyin,'N40').some(r=>r.includes('记录不适用理由')))
  douyin.workflowResults={xhs:makeResult({status:'SKIPPED',text:'',reason:'仅抖音作品'})}
  assert.equal(stepStatus(douyin,conditional.steps[0]),'SKIPPED')
  assert.deepEqual(workflowBlockers(douyin,'N40'),[])
  const both=projectWith(conditional,['DOUYIN','XIAOHONGSHU'])
  assert.equal(stepStatus(both,conditional.steps[0]),'READY')
  both.workflowResults={xhs:makeResult({status:'SKIPPED',text:'',reason:'误标'})}
  assert.equal(stepStatus(both,conditional.steps[0]),'READY')

  const stale=minimal([
    {id:'up',componentId:'common.source',name:'上游来源',x:40,y:80,dependsOn:[]},
    {id:'down',componentId:'common.review',name:'下游确认',x:340,y:80,dependsOn:['up']},
  ],'wf_stale')
  const p=projectWith(stale)
  p.workflowResults={up:makeResult(),down:makeResult({dependencies:{up:1}})}
  assert.equal(stepStatus(p,stale.steps[1]),'COMPLETED')
  p.workflowResults.up.revision=2
  assert.equal(stepStatus(p,stale.steps[1]),'NEEDS_REVALIDATION')
  p.workflowResults.up.revision=1;p.workflowResults.down.dependencies={}
  assert.equal(stepStatus(p,stale.steps[1]),'NEEDS_REVALIDATION')
  p.workflowResults.down.dependencies={up:1};p.workflowResults.up.status='NEEDS_REVALIDATION'
  assert.equal(stepStatus(p,stale.steps[1]),'NEEDS_REVALIDATION')
})

test('NODE 跟随锚点、允许前往工作台，并强制额外图依赖',()=>{
  const flow=minimal([
    {id:'ref',componentId:'reference.select',name:'参考选择',x:40,y:80,dependsOn:[]},
    {id:'node_n16',componentId:'node.n16',name:'N16 资料',x:340,y:80,dependsOn:['ref']},
  ],'wf_node')
  assert.deepEqual(validateWorkflow(flow),[])
  const project=projectWith(flow)
  project.nodes.N16.status='COMPLETED'
  assert.equal(stepStatus(project,flow.steps[1]),'BLOCKED')
  assert.ok(workflowBlockers(project,'N16').some(r=>r.includes('参考选择')))
  project.workflowResults={ref:makeResult()}
  assert.equal(stepStatus(project,flow.steps[1]),'COMPLETED')
  assert.deepEqual(workflowBlockers(project,'N16'),[])
  project.nodes.N16.status='NOT_STARTED'
  assert.equal(stepStatus(project,flow.steps[1]),'READY')
  project.nodes.N16.status='NEEDS_REVALIDATION'
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  delete project.workflowResults.ref
  assert.equal(stepStatus(project,flow.steps[1]),'BLOCKED')
})

test('workflowBlockers 并入 blockingReasons，无流程时保持原行为',()=>{
  const project=makeProject({title:'无流程作品',id:'p_plain'},catalog.nodes)
  const node=catalog.nodes.find(n=>n.id==='N16')!
  assert.deepEqual(workflowBlockers(project,'N16'),[])
  const before=blockingReasons(project,node,catalog)
  const flow=minimal([{id:'src',componentId:'common.source',name:'来源',x:40,y:80,dependsOn:[]}],'wf_block')
  project.workflow=clone(flow)
  const withFlow=blockingReasons(project,node,catalog)
  assert.ok(withFlow.some(r=>r.includes('工作流步骤「来源」')))
  assert.deepEqual(withFlow.filter(r=>!r.includes('工作流步骤')),before)
  project.workflowResults={src:makeResult()}
  assert.deepEqual(blockingReasons(project,node,catalog),before)
  assert.equal(validateWorkflow(flow).length,0)
})

test('NODE 上游版本取节点 revision，REVIEW 正常、过期与失效传播对齐 Java',()=>{
  const flow=minimal([
    {id:'node_n17',componentId:'node.n17',name:'N17 核查',x:40,y:80,dependsOn:[]},
    {id:'review',componentId:'common.review',name:'人工确认',x:340,y:80,dependsOn:['node_n17']},
  ],'wf_node_review')
  assert.deepEqual(validateWorkflow(flow),[])
  const project=projectWith(flow)
  project.nodes.N17.status='COMPLETED'
  project.nodes.N17.revision=3
  project.workflowResults={review:makeResult({dependencies:{node_n17:3}})}
  assert.equal(stepStatus(project,flow.steps[0]),'COMPLETED')
  assert.equal(stepStatus(project,flow.steps[1]),'COMPLETED')
  project.nodes.N17.revision=4
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N17.revision=3
  project.workflowResults.review.dependencies={node_n17:3,extra:0}
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.workflowResults.review.dependencies={node_n17:4}
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.workflowResults.review.dependencies={node_n17:3}
  assert.equal(stepStatus(project,flow.steps[1]),'COMPLETED')
  project.nodes.N17.status='NEEDS_REVALIDATION'
  assert.equal(stepStatus(project,flow.steps[0]),'NEEDS_REVALIDATION')
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')

  const finance=preset('finance')
  const finProject=projectWith(finance)
  finProject.nodes.N16.status='COMPLETED'
  finProject.nodes.N16.revision=1
  finProject.nodes.N17.status='COMPLETED'
  finProject.nodes.N17.revision=2
  finProject.workflowResults={fin_input:makeResult(),fin_source:makeResult(),fin_indicators:makeResult({dependencies:{fin_input:1}}),fin_review:makeResult({dependencies:{fin_n17:2}})}
  assert.equal(stepStatus(finProject,step(finance,'fin_review')),'COMPLETED')
  finProject.nodes.N17.revision=3
  assert.equal(stepStatus(finProject,step(finance,'fin_review')),'NEEDS_REVALIDATION')
})

test('凭据检测修复控制字符，识别虚构标记并保留正常文本回归',()=>{
  const base=()=>{const f=preset('finance');f.id='wf_test';return f}
  const cases=[
    '虚构示例 密码：abc123',
    '【虚构】api_key: sk-1234567890abcdef',
    '测试令牌：Bearer example-token',
    '虚构凭据：https://user:pass@example.invalid/path',
    '演示 Authorization: Bearer xyz',
    '示例私钥 -----BEGIN RSA PRIVATE KEY-----',
    '演示用 ghp_'+'a'.repeat(20),
    '虚构样本 AKIA'+'A'.repeat(16),
    '示例 secret=not-real',
    '测试 password: fake',
  ]
  for(const text of cases){
    const flow=base()
    step(flow,'fin_source').prompt=text
    assert.ok(validateWorkflow(flow).some(e=>e.includes('疑似凭据')),text)
  }
  let flow=base();step(flow,'fin_source').source='虚构标记 secret=fake';assert.ok(validateWorkflow(flow).some(e=>e.includes('疑似凭据')))
  flow=base();step(flow,'fin_source').name='示例密码：fake';assert.ok(validateWorkflow(flow).some(e=>e.includes('疑似凭据')))
  flow=base();flow.description='虚构 api_key: fake';assert.ok(validateWorkflow(flow).some(e=>e.includes('疑似凭据')))
  flow=base()
  flow.description='正常说明：公开来源、样本范围和风险提示，不保存密钥、账号或私密资料。'
  step(flow,'fin_source').name='来源材料'
  step(flow,'fin_source').prompt='整理公开资料与来源，记录样本局限和适用条件。'
  step(flow,'fin_source').source='公开资料与明确标注虚构的样本，不记录密码或令牌。'
  assert.deepEqual(validateWorkflow(flow),[])
})

test('validateWorkflow 防护无效输入、极端数量和保留 ID',()=>{
  for(const bad of [null,undefined,42,'flow',[],true])assert.ok(validateWorkflow(bad as any).length>0)
  const base=()=>{const f=preset('finance');f.id='wf_test';return f}
  for(const id of ['constructor','prototype','__proto__']){
    let flow=base();flow.id=id;assert.ok(validateWorkflow(flow).length>0)
    flow=base();step(flow,'fin_source').id=id;assert.ok(validateWorkflow(flow).length>0)
  }
  let flow=base();step(flow,'fin_input').dependsOn=['__proto__'];assert.ok(validateWorkflow(flow).some(e=>e.includes('依赖 ID 无效')))
  flow=base();Object.defineProperty(flow,'__proto__',{value:{polluted:true},enumerable:true,configurable:true})
  assert.ok(validateWorkflow(flow).some(e=>e.includes('未知字段')))
  flow=base();Object.defineProperty(step(flow,'fin_source'),'__proto__',{value:{},enumerable:true,configurable:true})
  assert.ok(validateWorkflow(flow).some(e=>e.includes('未知字段')))
  flow=base();step(flow,'fin_source').x=Infinity;assert.ok(validateWorkflow(flow).some(e=>e.includes('x 坐标')))
  flow=base();step(flow,'fin_source').y=NaN;assert.ok(validateWorkflow(flow).some(e=>e.includes('y 坐标')))
  flow=base();flow.version=1.5;assert.ok(validateWorkflow(flow).some(e=>e.includes('版本')))
  flow=base();step(flow,'fin_n16').dependsOn=Array.from({length:60},(_,i)=>'d'+i)
  assert.ok(validateWorkflow(flow).some(e=>e.includes('依赖数量过多')))
  flow=base();flow.steps.push(null as any,'bad' as any,3 as any)
  assert.ok(validateWorkflow(flow).some(e=>e.includes('步骤格式无效')))
  flow=base();(step(flow,'fin_source') as any).dependsOn='fin_input'
  assert.ok(validateWorkflow(flow).some(e=>e.includes('dependsOn')))
  flow=base();(step(flow,'fin_source') as any).x='40'
  assert.ok(validateWorkflow(flow).some(e=>e.includes('x 坐标')))
  const historyProject=projectWith(minimal([{id:'src',componentId:'common.source',name:'来源',x:40,y:80,dependsOn:[]}],'wf_history'))
  historyProject.workflowHistory={src:[makeResult(),makeResult({revision:2})]}
  assert.equal(historyProject.workflowHistory.src.length,2)
})

test('NODE→NODE 的 workflowDependencies 校验版本集并兼容旧版缺字段',()=>{
  const flow=minimal([
    {id:'node_n16',componentId:'node.n16',name:'N16 资料',x:40,y:80,dependsOn:[]},
    {id:'node_n24',componentId:'node.n24',name:'N24 分镜',x:340,y:80,dependsOn:['node_n16']},
  ],'wf_node_chain')
  assert.deepEqual(validateWorkflow(flow),[])
  const project=projectWith(flow)
  project.nodes.N16.status='COMPLETED';project.nodes.N16.revision=5
  project.nodes.N24.status='COMPLETED';project.nodes.N24.revision=2
  project.nodes.N24.workflowDependencies={node_n16:5}
  assert.equal(stepStatus(project,flow.steps[0]),'COMPLETED')
  assert.equal(stepStatus(project,flow.steps[1]),'COMPLETED')
  project.nodes.N16.revision=6
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N16.revision=5
  project.nodes.N24.workflowDependencies={node_n16:4}
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N24.workflowDependencies={}
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N24.workflowDependencies={node_n16:5,extra:1}
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N24.workflowDependencies={node_n16:'5' as any}
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N24.workflowDependencies={node_n16:5}
  project.nodes.N16.status='NEEDS_REVALIDATION'
  assert.equal(stepStatus(project,flow.steps[1]),'NEEDS_REVALIDATION')
  project.nodes.N16.status='COMPLETED'
  assert.equal(stepStatus(project,flow.steps[1]),'COMPLETED')
  // 旧项目缺 workflowDependencies 时保持原有完成展示，不凭空判过期。
  delete project.nodes.N24.workflowDependencies
  project.nodes.N16.revision=99
  assert.equal(stepStatus(project,flow.steps[1]),'COMPLETED')
})

test('INPUT 同锚点材料与显式依赖去重进入 NODE 版本集校验',()=>{
  const flow=minimal([
    {id:'ref',componentId:'reference.select',name:'参考选择',x:40,y:80,dependsOn:[]},
    {id:'src',componentId:'common.source',name:'来源材料',x:40,y:260,dependsOn:[]},
    {id:'node_n16',componentId:'node.n16',name:'N16 资料',x:340,y:80,dependsOn:['ref','src']},
  ],'wf_input_node')
  assert.deepEqual(validateWorkflow(flow),[])
  const project=projectWith(flow)
  project.nodes.N16.status='COMPLETED';project.nodes.N16.revision=7
  project.nodes.N16.workflowDependencies={src:3,ref:4}
  project.workflowResults={src:makeResult({revision:3}),ref:makeResult({revision:4})}
  assert.equal(stepStatus(project,flow.steps[2]),'COMPLETED')
  project.workflowResults.ref.revision=5
  assert.equal(stepStatus(project,flow.steps[2]),'NEEDS_REVALIDATION')
  project.workflowResults.ref.revision=4
  project.nodes.N16.workflowDependencies={src:3}
  assert.equal(stepStatus(project,flow.steps[2]),'NEEDS_REVALIDATION')
  project.nodes.N16.workflowDependencies={src:3,ref:4,extra:1}
  assert.equal(stepStatus(project,flow.steps[2]),'NEEDS_REVALIDATION')
  project.nodes.N16.workflowDependencies={src:2,ref:4}
  assert.equal(stepStatus(project,flow.steps[2]),'NEEDS_REVALIDATION')
  project.nodes.N16.workflowDependencies={src:3,ref:4}
  assert.equal(stepStatus(project,flow.steps[2]),'COMPLETED')
  // 上游结果过期或缺失时，已完成节点不能继续显示完成。
  project.workflowResults.ref.status='NEEDS_REVALIDATION'
  assert.equal(stepStatus(project,flow.steps[2]),'NEEDS_REVALIDATION')
  project.workflowResults.ref.status='COMPLETED'
  delete project.workflowResults.ref
  assert.equal(stepStatus(project,flow.steps[2]),'NEEDS_REVALIDATION')
  project.workflowResults.ref=makeResult({revision:4})
  assert.equal(stepStatus(project,flow.steps[2]),'COMPLETED')
  // 旧项目缺字段时即使上游 revision 变化也保持完成展示，保持兼容。
  delete project.nodes.N16.workflowDependencies
  project.nodes.N16.revision=11
  project.workflowResults.ref.revision=8
  assert.equal(stepStatus(project,flow.steps[2]),'COMPLETED')
  delete project.workflowResults.ref
  assert.equal(stepStatus(project,flow.steps[2]),'BLOCKED')
})
