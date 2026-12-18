import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {initialState,makeProject,type Catalog,type Project,type WorkspaceState} from '../src/lib/domain.ts'
import {workflowPresets,type WorkflowDefinition,type WorkflowResult} from '../src/lib/workflows.ts'
import {
  actionableStepId,
  baseTemplateNames,
  buildCreateProjectPayload,
  componentKindNames,
  componentStatusLabel,
  conditionSkipPending,
  dependencyRows,
  downstreamSteps,
  effectiveRoleForNode,
  findWorkflowVersion,
  nodeWorkflowOverride,
  pickInitialStepId,
  resolveWorkflowKey,
  resolveWorkflowSelection,
  resultDependencyVersions,
  resultIsOld,
  stepBlockers,
  stepComponent,
  stepHistory,
  stepStatusLabel,
  workflowOptions,
  workflowSummary,
  workflowOptionKey,
} from '../src/lib/project-flow.ts'

const catalog=JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json',import.meta.url),'utf8')) as Catalog
const clone=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T
const preset=(id:string)=>clone(workflowPresets.find(item=>item.id===id)!)
const step=(flow:WorkflowDefinition,id:string)=>flow.steps.find(item=>item.id===id)!
const makeResult=(data:Partial<WorkflowResult>={}):WorkflowResult=>({
  status:'COMPLETED',
  revision:1,
  text:'已完成材料',
  updatedAt:'2026-12-16T00:00:00.000Z',
  dependencies:{},
  ...data,
})
function projectWith(flow:WorkflowDefinition,platforms=['DOUYIN','XIAOHONGSHU']):Project{
  const project=makeProject({title:'工作流界面测试',id:'p_flow_ui',platforms,template:'SCREENCAST'},catalog.nodes)
  project.workflow=flow
  project.workflowResults={}
  return project
}
function stateWithCustom():WorkspaceState{
  const state=initialState(catalog)
  const base=preset('finance')
  state.workflows=[
    {...clone(base),id:'wf_custom',name:'我的财经流程',version:1},
    {...clone(base),id:'wf_custom',name:'我的财经流程',version:2},
    {...clone(base),id:'wf_other',name:'另一个流程',version:1},
  ]
  return state
}

test('新建弹窗选项包含四套预设与自建最新版，并准确保留历史版次选择',()=>{
  const state=stateWithCustom()
  const options=workflowOptions(state)
  assert.deepEqual(options.filter(item=>item.preset).map(item=>item.id),['finance','narrative','tech','history'])
  const custom=options.filter(item=>!item.preset)
  assert.deepEqual(custom.map(item=>({id:item.id,version:item.version})),[
    {id:'wf_custom',version:2},
    {id:'wf_other',version:1},
  ])
  assert.equal(options.find(item=>item.id==='finance')?.stepCount,preset('finance').steps.length)
  assert.ok(options.every(item=>item.key===workflowOptionKey(item.id,item.version)))
  assert.equal(baseTemplateNames[options.find(item=>item.id==='narrative')!.baseTemplate],'AI 故事')

  const exact=resolveWorkflowSelection(state,'finance',1)
  assert.equal(exact.key,'finance@1')
  assert.equal(exact.flow?.name,'财经解读')
  assert.equal(exact.error,undefined)
  assert.equal(resolveWorkflowKey(state,exact.key)?.id,'finance')

  const historical=resolveWorkflowSelection(state,'wf_custom',1)
  assert.equal(historical.key,'wf_custom@1')
  assert.equal(historical.flow?.version,1)
  assert.equal(historical.flow?.name,'我的财经流程')

  const latest=resolveWorkflowSelection(state,'wf_custom')
  assert.equal(latest.key,'wf_custom@2')
  assert.equal(latest.flow?.version,2)

  const missingVersion=resolveWorkflowSelection(state,'finance',9)
  assert.equal(missingVersion.key,'')
  assert.equal(missingVersion.flow,undefined)
  assert.ok((missingVersion.error??'').includes('v9'))
  const missing=resolveWorkflowSelection(state,'wf_none',1)
  assert.equal(missing.key,'')
  assert.ok((missing.error??'').includes('找不到'))
  assert.equal(findWorkflowVersion(state,'never',1),undefined)
  assert.deepEqual(resolveWorkflowSelection(state),{key:''})
})

test('创建作品 payload 仅在选择工作流时附带 ID 与版本并遵循工作流模板',()=>{
  const form={id:'p_new',title:'新作品',brief:'想法',template:'REAL_PERSON',budget:100,platforms:['DOUYIN']}
  const plain=buildCreateProjectPayload(form)
  assert.deepEqual(plain,{id:'p_new',title:'新作品',brief:'想法',template:'REAL_PERSON',budget:100,platforms:['DOUYIN']})
  assert.ok(!('workflowId' in plain)&&!('workflowVersion' in plain))
  const narrative=preset('narrative')
  const withFlow=buildCreateProjectPayload(form,narrative)
  assert.equal(withFlow.template,'AI_STORY')
  assert.equal(withFlow.workflowId,'narrative')
  assert.equal(withFlow.workflowVersion,1)
  assert.notEqual(withFlow.platforms,form.platforms)
  assert.deepEqual(componentKindNames,{INPUT:'输入材料',PROGRAM:'程序计算',REVIEW:'人工确认',NODE:'固定节点'})
})

test('默认突出可操作专业步骤，并汇总专业材料进度',()=>{
  const flow=preset('finance')
  const project=projectWith(flow)
  assert.equal(pickInitialStepId(project),'fin_input')
  const summary=workflowSummary(project)
  assert.equal(summary.total,flow.steps.length)
  assert.equal(summary.professionalTotal,flow.steps.filter(item=>stepComponent(item)?.kind!=='NODE').length)
  assert.equal(summary.professionalDone,0)
  assert.equal(summary.invalid,0)
  assert.equal(summary.nextStep?.id,'fin_input')
  project.workflowResults!.fin_input=makeResult({text:'{"source":"虚构样本","symbol":"DEMO","rows":[]}'})
  const next=workflowSummary(project)
  assert.equal(next.professionalDone,1)
  assert.equal(next.actionableStepId,'fin_source')
  assert.equal(next.nextStep?.name,'补充口径与风险来源')
})

test('平台条件不适用需记录不适用理由，记录后显示为不适用',()=>{
  const flow=preset('tech')
  const project=projectWith(flow,['DOUYIN'])
  const xhs=step(flow,'tech_xhs')
  assert.equal(conditionSkipPending(project,xhs),true)
  assert.ok((stepBlockers(project,xhs)[0]??'').includes('平台条件'))
  project.workflowResults!.tech_xhs=makeResult({status:'SKIPPED',text:'',reason:'当前作品未包含平台 XIAOHONGSHU，步骤不适用'})
  assert.equal(conditionSkipPending(project,xhs),false)
  assert.equal(stepBlockers(project,xhs)[0],'当前作品未包含平台 XIAOHONGSHU，步骤不适用')
})

test('上游修订变化会标记旧结果失效并展示影响范围',()=>{
  const flow=preset('finance')
  const project=projectWith(flow)
  const input=step(flow,'fin_input'),indicators=step(flow,'fin_indicators')
  assert.ok(stepBlockers(project,indicators).some(message=>message.includes('导入行情数据')))
  project.workflowResults!.fin_input=makeResult({text:'input v1'})
  assert.equal(stepBlockers(project,indicators).length,0)
  let rows=dependencyRows(project,indicators)
  assert.equal(rows.length,1)
  assert.equal(rows[0].id,'fin_input')
  assert.equal(rows[0].currentRevision,1)
  assert.equal(rows[0].recordedRevision,undefined)
  assert.equal(rows[0].changed,false)
  project.workflowResults!.fin_indicators=makeResult({text:'indicator v1',dependencies:{fin_input:1}})
  assert.equal(resultIsOld(project,indicators),false)
  project.workflowResults!.fin_input=makeResult({revision:2,text:'input v2'})
  rows=dependencyRows(project,indicators)
  assert.equal(rows[0].currentRevision,2)
  assert.equal(rows[0].recordedRevision,1)
  assert.equal(rows[0].changed,true)
  assert.equal(resultIsOld(project,indicators),true)
  assert.ok(stepBlockers(project,indicators).some(message=>message.includes('重新验证')))
  const direct=downstreamSteps(flow,'fin_input').map(item=>item.id)
  assert.ok(direct.includes('fin_indicators')&&direct.includes('fin_n16'))
  assert.ok(!direct.includes('fin_chart'))
  const transitive=downstreamSteps(flow,'fin_input',true).map(item=>item.id)
  assert.ok(transitive.includes('fin_chart')&&transitive.includes('fin_n41'))
})

test('NODE 角色与模型覆盖读取一致且不改变未覆盖节点',()=>{
  const flow=preset('finance')
  const project=projectWith(flow)
  const nodeStep=step(flow,'fin_n16')
  const agentId=catalog.agents[0].id
  assert.ok(agentId)
  nodeStep.agentRole=agentId
  nodeStep.modelId='model_demo'
  const override=nodeWorkflowOverride(project,'N16')
  assert.equal(override.role,agentId)
  assert.equal(override.modelId,'model_demo')
  assert.equal(override.roleOverridden,true)
  assert.equal(override.modelOverridden,true)
  assert.equal(override.step?.id,nodeStep.id)
  const effective=effectiveRoleForNode(project,'N16','ORIGINAL_ROLE')
  assert.deepEqual(effective,{role:agentId,overridden:true})
  assert.deepEqual(effectiveRoleForNode(project,'N17','ORIGINAL_ROLE'),{role:'ORIGINAL_ROLE',overridden:false})
  const empty=nodeWorkflowOverride(project,'N17')
  assert.equal(empty.role,undefined)
  assert.equal(empty.modelId,undefined)
  assert.equal(empty.roleOverridden,false)
  assert.equal(empty.modelOverridden,false)
})


test('历史记录按修订由旧至新只读展示并保留当时依赖版本',()=>{
  const flow=preset('finance')
  const project=projectWith(flow)
  const input=step(flow,'fin_input'),indicators=step(flow,'fin_indicators')
  project.workflowResults!.fin_input=makeResult({revision:3,text:'当前行情 v3'})
  project.workflowResults!.fin_indicators=makeResult({revision:4,text:'当前指标 v4',dependencies:{fin_input:3}})
  project.workflowHistory={
    fin_indicators:[
      makeResult({revision:2,text:'历史指标 v2',dependencies:{fin_input:2},updatedAt:'2026-12-14T00:00:00.000Z'}),
      makeResult({revision:1,text:'历史指标 v1',dependencies:{fin_input:1},updatedAt:'2026-12-13T00:00:00.000Z',reason:'首次计算'}),
    ],
  }
  const history=stepHistory(project,indicators)
  assert.deepEqual(history.map(entry=>entry.revision),[1,2])
  assert.deepEqual(history.map(entry=>entry.result.text),['历史指标 v1','历史指标 v2'])
  assert.equal(history[0].result.reason,'首次计算')
  assert.equal(history[0].dependencies.length,1)
  assert.equal(history[0].dependencies[0].name,input.name)
  assert.equal(history[0].dependencies[0].recordedRevision,1)
  assert.equal(history[0].dependencies[0].currentRevision,3)
  assert.equal(history[0].dependencies[0].changed,true)
  assert.equal(history[1].dependencies[0].recordedRevision,2)
  // 当前结果与历史保持独立，读取历史不会改写当前产物或工作流结果。
  assert.equal(project.workflowResults!.fin_indicators.text,'当前指标 v4')
  const current=resultDependencyVersions(project,indicators,project.workflowResults!.fin_indicators)
  assert.equal(current[0].recordedRevision,3)
  assert.equal(current[0].changed,false)
  assert.deepEqual(stepHistory(project,input),[])
})

test('直接依赖 NODE 时版本取 project.nodes[component.nodeId] 并区分图上状态标签',()=>{
  const flow=preset('finance')
  const project=projectWith(flow)
  const review=step(flow,'fin_review')
  assert.ok(review.dependsOn.includes('fin_n17'))
  project.nodes.N17.revision=4
  const result=makeResult({revision:2,dependencies:{fin_n17:2}})
  project.workflowResults!.fin_review=result
  const versions=resultDependencyVersions(project,review,result)
  assert.equal(versions.length,1)
  assert.equal(versions[0].id,'fin_n17')
  assert.equal(versions[0].kind,'NODE')
  assert.equal(versions[0].anchor,'N17')
  assert.equal(versions[0].currentRevision,4)
  assert.equal(versions[0].recordedRevision,2)
  assert.equal(versions[0].changed,true)
  assert.equal(versions[0].name,step(flow,'fin_n17').name)
  // NODE 图上状态只表示工作流前置是否就绪，不把可前往工作台写成可完成。
  assert.equal(componentStatusLabel('NODE','READY'),'可前往工作台')
  assert.equal(componentStatusLabel('NODE','BLOCKED'),'工作流前置未齐')
  assert.equal(componentStatusLabel('NODE','COMPLETED'),'节点已完成')
  assert.equal(stepStatusLabel(step(flow,'fin_n16'),'READY'),'可前往工作台')
  assert.equal(stepStatusLabel(step(flow,'fin_input'),'READY'),'可执行')
})


test('NODE 额外依赖优先读取 workflowDependencies，缺失时回退原节点依赖',()=>{
  const flow=preset('finance')
  const project=projectWith(flow)
  project.nodes.N17.revision=4
  project.nodes.N18.workflowDependencies={fin_n17:5}
  project.nodes.N18.dependencies={N17:3,fin_review:1}
  let rows=dependencyRows(project,step(flow,'fin_n18'))
  let nodeRow=rows.find(row=>row.id==='fin_n17')!
  assert.equal(nodeRow.recordedRevision,5)
  assert.equal(nodeRow.currentRevision,4)
  assert.equal(nodeRow.changed,true)
  delete project.nodes.N18.workflowDependencies
  rows=dependencyRows(project,step(flow,'fin_n18'))
  nodeRow=rows.find(row=>row.id==='fin_n17')!
  assert.equal(nodeRow.recordedRevision,3)
  assert.equal(nodeRow.changed,true)
  // 专业上游仍按步骤结果版本展示；NODE 节点直接上游按 project.nodes[component.nodeId] 版本展示。
  project.workflowResults!.fin_input=makeResult({revision:2})
  project.nodes.N16.workflowDependencies={fin_input:2}
  project.nodes.N16.dependencies={fin_input:1}
  const inputRow=dependencyRows(project,step(flow,'fin_n16')).find(row=>row.id==='fin_input')!
  assert.equal(inputRow.recordedRevision,2)
  assert.equal(inputRow.currentRevision,2)
  assert.equal(inputRow.changed,false)
})

test('过期步骤仅在上游有效时可操作，全完结后不再推荐第一步',()=>{
  const flow:WorkflowDefinition={
    id:'wf_ui_test',name:'界面测试流程',description:'',version:1,baseTemplate:'SCREENCAST',steps:[
      {id:'a',componentId:'node.n16',name:'固定节点',x:0,y:0,dependsOn:[]},
      {id:'b',componentId:'common.review',name:'人工确认',x:100,y:0,dependsOn:['a']},
    ],
  }
  const project=projectWith(flow)
  project.workflowResults!.b=makeResult({revision:1,dependencies:{a:0}})
  // 固定节点尚未完成，过期的人工确认不可重新执行，下一步只推荐前往工作台处理节点。
  assert.equal(actionableStepId(project),'a')
  assert.equal(workflowSummary(project).nextStep?.id,'a')
  project.nodes.N16.status='COMPLETED'
  project.nodes.N16.revision=2
  // 上游节点有效但版本已变化，此时过期的人工确认可以重新执行。
  assert.equal(actionableStepId(project),'b')
  project.workflowResults!.b=makeResult({revision:2,dependencies:{a:2}})
  // 全部完成后不再兜底推荐第一步。
  const done=workflowSummary(project)
  assert.equal(done.actionableStepId,'')
  assert.equal(done.nextStep,undefined)
  assert.equal(pickInitialStepId(project),'')
})
