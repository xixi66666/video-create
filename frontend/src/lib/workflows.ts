import catalogData from '../data/catalog.json' with {type:'json'}
import libraryData from '../data/workflow-library.json' with {type:'json'}
import type {Project,WorkspaceState} from './domain.ts'

export type WorkflowComponentKind='INPUT'|'PROGRAM'|'REVIEW'|'NODE'
export type WorkflowCondition='ALWAYS'|'DOUYIN'|'XIAOHONGSHU'
export type WorkflowBaseTemplate='SCREENCAST'|'REAL_PERSON'|'AI_STORY'
export type WorkflowStepStatus='READY'|'BLOCKED'|'COMPLETED'|'SKIPPED'|'NEEDS_REVALIDATION'

export interface WorkflowComponent {
  id:string
  name:string
  category:string
  description:string
  kind:WorkflowComponentKind
  nodeId:string
  output:string
  version:1
}

export interface WorkflowStep {
  id:string
  componentId:string
  name:string
  x:number
  y:number
  dependsOn:string[]
  condition?:WorkflowCondition
  prompt?:string
  source?:string
  agentRole?:string
  modelId?:string
  period?:number
}

export interface WorkflowDefinition {
  id:string
  name:string
  description:string
  version:number
  baseTemplate:WorkflowBaseTemplate
  steps:WorkflowStep[]
}

export interface WorkflowResult {
  status:'COMPLETED'|'SKIPPED'|'NEEDS_REVALIDATION'
  revision:number
  text:string
  updatedAt:string
  dependencies:Record<string,number>
  reason?:string
}

const catalog=catalogData as {nodes:{id:string;agentRole:string}[];agents:{id:string}[]}
const validNodeIds=new Set(catalog.nodes.map(n=>n.id))
const nodeRoles=new Map(catalog.nodes.map(n=>[n.id,n.agentRole]))
const validAgentIds=new Set(catalog.agents.map(a=>a.id))
const library=libraryData as {schemaVersion:number;components:WorkflowComponent[];presets:WorkflowDefinition[]}
export const workflowComponents:WorkflowComponent[]=library.components
export const workflowPresets:WorkflowDefinition[]=library.presets

const componentMap=new Map(workflowComponents.map(c=>[c.id,c]))
const presetIds=new Set(workflowPresets.map(p=>p.id))
const baseTemplates=new Set<WorkflowBaseTemplate>(['SCREENCAST','REAL_PERSON','AI_STORY'])
const conditions=new Set<WorkflowCondition>(['ALWAYS','DOUYIN','XIAOHONGSHU'])
const safeId=/^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const modelIdPattern=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/
const forbiddenKeys=new Set(['__proto__','constructor','prototype'])
const financeIds=['market.input','market.indicators','market.chart']
const mediaRoles=new Set(['TTS_QA','VISUAL_QA','VIDEO_QA'])
const flowKeys=new Set(['id','name','description','version','baseTemplate','steps'])
const stepKeys=new Set(['id','componentId','name','x','y','dependsOn','condition','prompt','source','agentRole','modelId','period'])
const sensitiveValue=/(?:api[_-]?key|access[_-]?token|secret|password|passwd|authorization|bearer|credential|密码|口令|密钥|令牌|凭据)\s*[:=：]|\bsk-[A-Za-z0-9_-]{10,}\b|\bBearer\s+\S+|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b|:\/\/[^/\s@]+:[^/\s@]+@|-----BEGIN [A-Z ]*PRIVATE KEY-----/i
const looksLikeCredential=(value:string)=>sensitiveValue.test(value)

function anchorNumber(nodeId:string){return Number(String(nodeId).replace(/^N/,''))}
function normalizedCondition(step:WorkflowStep):WorkflowCondition{return step.condition??'ALWAYS'}

function isRelevantCondition(step:WorkflowStep,project:Project){
  const condition=normalizedCondition(step)
  return condition==='ALWAYS'||project.platforms.includes(condition)
}

function isRecordedSkip(step:WorkflowStep,result:WorkflowResult|undefined,project:Project):boolean{
  if(!result||result.status!=='SKIPPED')return false
  const condition=normalizedCondition(step)
  return condition!=='ALWAYS'&&!isRelevantCondition(step,project)&&typeof result.reason==='string'&&result.reason.trim().length>0
}

/** 纯领域校验：与 Java 写入合同保持一致，不读写存储。 */
export function validateWorkflow(flow:WorkflowDefinition):string[]{
  const errors:string[]=[]
  const add=(message:string)=>{if(!errors.includes(message))errors.push(message)}
  const raw=flow as unknown as Record<string,any>
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return ['工作流定义无效']
  for(const key of Object.keys(raw))if(!flowKeys.has(key))add('工作流定义包含未知字段：'+key)

  if(typeof raw.id!=='string'||!safeId.test(raw.id)||forbiddenKeys.has(raw.id))add('工作流 ID 须为字母开头的安全标识')
  else if(!presetIds.has(raw.id)&&!raw.id.startsWith('wf_'))add('自建工作流 ID 必须以 wf_ 开头')
  if(typeof raw.name!=='string'||!raw.name.trim()||raw.name.length>80)add('工作流名称长度须为 1..80')
  if(typeof raw.name==='string'&&looksLikeCredential(raw.name))add('工作流名称包含疑似凭据')
  if(typeof raw.description!=='string'||raw.description.length>500)add('工作流描述不能超过 500 字')
  if(typeof raw.description==='string'&&looksLikeCredential(raw.description))add('工作流描述包含疑似凭据')
  if(!Number.isInteger(raw.version)||raw.version<0)add('工作流版本不能为负数')
  if(presetIds.has(raw.id)&&raw.version!==1)add('预设工作流初版版本必须为 1')
  if(!baseTemplates.has(raw.baseTemplate))add('制作路线模板不存在')
  if(!Array.isArray(raw.steps)){add('工作流步骤必须为数组');return errors}
  if(raw.steps.length<1||raw.steps.length>60)add('工作流步骤数量须为 1..60')

  const steps=raw.steps as Record<string,any>[]
  const stepIds=new Set<string>()
  const nodeAnchors=new Set<string>()
  for(const step of steps){
    if(!step||typeof step!=='object'||Array.isArray(step)){add('工作流步骤格式无效');continue}
    const label=typeof step.id==='string'?step.id:'未命名步骤'
    for(const key of Object.keys(step))if(!stepKeys.has(key))add(label+'：步骤包含未知字段：'+key)
    if(typeof step.id!=='string'||!safeId.test(step.id)||forbiddenKeys.has(step.id))add('步骤 ID 须为字母开头的安全标识：'+label)
    else if(stepIds.has(step.id))add('步骤 ID 重复：'+step.id)
    else stepIds.add(step.id)
    if(typeof step.name!=='string'||!step.name.trim()||step.name.length>80)add(label+'：名称长度须为 1..80')
    if(typeof step.name==='string'&&looksLikeCredential(step.name))add(label+'：名称包含疑似凭据')
    if(typeof step.componentId!=='string'||!componentMap.has(step.componentId))add(label+'：组件不存在')
    const component=typeof step.componentId==='string'?componentMap.get(step.componentId):undefined
    if(component?.kind==='NODE'){
      if(nodeAnchors.has(component.nodeId))add(label+'：同一工作流不能重复引用 NODE 锚点 '+component.nodeId)
      nodeAnchors.add(component.nodeId)
    }
    if(typeof step.x!=='number'||!Number.isFinite(step.x)||step.x<0||step.x>10000)add(label+'：x 坐标须在 0..10000')
    if(typeof step.y!=='number'||!Number.isFinite(step.y)||step.y<0||step.y>10000)add(label+'：y 坐标须在 0..10000')
    if(!Array.isArray(step.dependsOn))add(label+'：dependsOn 必须为数组')
    else if(new Set(step.dependsOn).size!==step.dependsOn.length)add(label+'：依赖边不允许重复')
    else if(step.dependsOn.length>59)add(label+'：依赖数量过多')
    if(step.condition!==undefined){
      if(!conditions.has(step.condition))add(label+'：平台条件无效')
      if(component?.kind==='NODE')add(label+'：固定 NODE 不能设置条件')
    }
    if(step.prompt!==undefined&&(typeof step.prompt!=='string'||step.prompt.length>2000))add(label+'：制作要求不能超过 2000 字')
    if(typeof step.prompt==='string'&&looksLikeCredential(step.prompt))add(label+'：制作要求包含疑似凭据')
    if(step.source!==undefined&&(typeof step.source!=='string'||step.source.length>300))add(label+'：来源说明不能超过 300 字')
    if(typeof step.source==='string'&&looksLikeCredential(step.source))add(label+'：来源说明包含疑似凭据')
    if(step.period!==undefined){
      if(step.componentId!=='market.indicators')add(label+'：period 仅财经指标组件可用')
      if(!Number.isInteger(step.period)||step.period<2||step.period>60)add(label+'：period 须为 2..60 的整数')
    }
    const role=step.agentRole,mId=step.modelId
    if(component?.kind==='NODE'){
      if(role!==undefined&&role!==''&&(typeof role!=='string'||!validAgentIds.has(role)))add(label+'：角色不存在')
      else if(typeof role==='string'&&role!==''&&component){
        if(component.nodeId==='N17'&&role!=='FACT_CHECK')add(label+'：N17 实际验证必须由 FACT_CHECK 角色执行')
        const original=nodeRoles.get(component.nodeId)
        if(original&&mediaRoles.has(original)&&role!==original)add(label+'：媒体质检节点不能更换角色')
      }
      if(mId!==undefined&&mId!==''&&(typeof mId!=='string'||!modelIdPattern.test(mId)))add(label+'：模型引用格式无效')
    }else{
      if(role!==undefined&&role!=='')add(label+'：只有 NODE 可以覆盖角色')
      if(mId!==undefined&&mId!=='')add(label+'：只有 NODE 可以覆盖模型')
    }
  }

  const stepMap=new Map<string,Record<string,any>>()
  for(const step of steps)if(step&&typeof step.id==='string')stepMap.set(step.id,step)
  if(stepMap.size!==steps.length&&errors.length===0)add('步骤 ID 无效或重复')

  for(const step of steps){
    if(!step||typeof step.id!=='string'||!Array.isArray(step.dependsOn))continue
    const label=step.id
    const component=componentMap.get(step.componentId)
    const anchor=component?anchorNumber(component.nodeId):NaN
    for(const depId of step.dependsOn){
      if(typeof depId!=='string'||forbiddenKeys.has(depId)){add(label+'：依赖 ID 无效');continue}
      if(depId===step.id){add(label+'：不允许自环');continue}
      const dep=stepMap.get(depId)
      if(!dep){add(label+'：依赖步骤不存在 '+depId);continue}
      const depComponent=componentMap.get(dep.componentId)
      if(!depComponent||!Number.isFinite(anchor))continue
      const depAnchor=anchorNumber(depComponent.nodeId)
      if(depAnchor>anchor)add(label+'：不能从后锚点 '+depComponent.nodeId+' 指向早锚点 '+component!.nodeId)
      if(depComponent.kind==='NODE'&&depAnchor>=anchor)add(label+'：NODE 出边只能指向更晚锚点')
    }
  }

  // 三色 DFS 判环。
  const stateMap=new Map<string,number>()
  const hasCycle=(id:string):boolean=>{
    const mark=stateMap.get(id)??0
    if(mark===1)return true
    if(mark===2)return false
    stateMap.set(id,1)
    const step=stepMap.get(id)
    const deps=Array.isArray(step?.dependsOn)?step.dependsOn:[]
    for(const dep of deps)if(typeof dep==='string'&&stepMap.has(dep)&&hasCycle(dep))return true
    stateMap.set(id,2)
    return false
  }
  if([...stepMap.keys()].some(id=>hasCycle(id)))add('工作流依赖图存在环')

  for(const step of steps){
    if(!step||typeof step.id!=='string')continue
    if(step.componentId==='market.indicators'){
      const deps=Array.isArray(step.dependsOn)?step.dependsOn:[]
      const direct=deps.map((id:string)=>stepMap.get(id)).filter(Boolean)
      if(direct.length!==1||direct[0]!.componentId!=='market.input')add(step.id+'：指标必须恰有一个直接依赖 market.input')
    }
    if(step.componentId==='market.chart'){
      const deps=Array.isArray(step.dependsOn)?step.dependsOn:[]
      const direct=deps.map((id:string)=>stepMap.get(id)).filter(Boolean)
      if(direct.length!==1||direct[0]!.componentId!=='market.indicators')add(step.id+'：图表必须恰有一个直接依赖 market.indicators')
    }
  }
  const financeSteps=steps.filter(s=>s&&financeIds.includes(s.componentId))
  if(financeSteps.length>1){
    const first=normalizedCondition(financeSteps[0] as WorkflowStep)
    if(financeSteps.some(s=>normalizedCondition(s as WorkflowStep)!==first))add('市场输入、指标与图表条件必须相同')
  }
  return errors
}

export function latestWorkflows(state:WorkspaceState):WorkflowDefinition[]{
  const custom=new Map<string,WorkflowDefinition>()
  for(const flow of state.workflows??[]){
    if(!flow||typeof flow.id!=='string'||presetIds.has(flow.id))continue
    const current=custom.get(flow.id)
    if(!current||Number(flow.version)>Number(current.version))custom.set(flow.id,flow)
  }
  return [...workflowPresets,...custom.values()]
}

function findProjectStep(project:Project,stepId:string){
  return project.workflow?.steps?.find(item=>item.id===stepId)
}

function dependencyState(project:Project,step:WorkflowStep,statusOf:(step:WorkflowStep)=>WorkflowStepStatus):'OK'|'INVALID'|'PENDING'{
  for(const depId of step.dependsOn??[]){
    const dep=findProjectStep(project,depId)
    if(!dep)return 'PENDING'
    const status=statusOf(dep)
    if(status==='NEEDS_REVALIDATION')return 'INVALID'
    if(status!=='COMPLETED'&&status!=='SKIPPED')return 'PENDING'
  }
  return 'OK'
}

function revisionValue(value:unknown):number{
  return typeof value==='number'&&Number.isInteger(value)?value:0
}

function upstreamRevision(project:Project,stepId:string):number{
  const dep=findProjectStep(project,stepId)
  if(!dep)return 0
  const component=componentMap.get(dep.componentId)
  if(component?.kind==='NODE')return revisionValue(project.nodes?.[component.nodeId]?.revision)
  return revisionValue(project.workflowResults?.[stepId]?.revision)
}

// 与 Java WorkflowEngine.nodeWorkflowUpstream 对齐：显式图依赖 + 同锚点非 NODE 材料。
function nodeWorkflowUpstream(project:Project,nodeId:string):Map<string,number>{
  const versions=new Map<string,number>()
  const steps=project.workflow?.steps??[]
  for(const step of steps){
    const component=componentMap.get(step.componentId)
    if(!component||component.nodeId!==nodeId)continue
    if(component.kind==='NODE'){
      for(const depId of step.dependsOn??[]){
        if(!versions.has(depId))versions.set(depId,upstreamRevision(project,depId))
      }
    }else if(!versions.has(step.id)){
      versions.set(step.id,upstreamRevision(project,step.id))
    }
  }
  return versions
}

function dependencyStepSatisfied(project:Project,stepId:string):boolean{
  const dep=findProjectStep(project,stepId)
  if(!dep)return false
  const component=componentMap.get(dep.componentId)
  if(!component)return false
  if(component.kind==='NODE'){
    const status=project.nodes?.[component.nodeId]?.status
    return status==='COMPLETED'||status==='SKIPPED'
  }
  const result=project.workflowResults?.[stepId]
  if(!result)return false
  if(result.status==='COMPLETED')return true
  return isRecordedSkip(dep,result,project)
}

function nodeWorkflowDependenciesValid(project:Project,nodeId:string,stored:unknown):boolean{
  if(!stored||typeof stored!=='object'||Array.isArray(stored))return false
  const expected=nodeWorkflowUpstream(project,nodeId)
  const record=stored as Record<string,unknown>
  if(Object.keys(record).length!==expected.size)return false
  for(const [stepId,revision] of expected){
    if(!Object.prototype.hasOwnProperty.call(record,stepId))return false
    const value=record[stepId]
    if(typeof value!=='number'||!Number.isInteger(value)||value!==revision)return false
    if(!dependencyStepSatisfied(project,stepId))return false
  }
  return true
}

function revisionsMatch(project:Project,step:WorkflowStep,result:WorkflowResult):boolean{
  const deps=step.dependsOn??[]
  if(!result.dependencies||typeof result.dependencies!=='object'||Array.isArray(result.dependencies))return false
  const expected=new Map<string,number>()
  for(const depId of deps){
    const dep=findProjectStep(project,depId)
    let revision=0
    if(dep){
      const component=componentMap.get(dep.componentId)
      if(component?.kind==='NODE')revision=Number(project.nodes?.[component.nodeId]?.revision??0)
      else revision=Number(project.workflowResults?.[depId]?.revision??0)
    }
    expected.set(depId,revision)
  }
  // 与 Java WorkflowEngine.dependencyVersions 对齐：版本集合不能多也不能少。
  const stored=result.dependencies
  if(Object.keys(stored).length!==expected.size)return false
  for(const [depId,revision] of expected){
    if(!Object.prototype.hasOwnProperty.call(stored,depId))return false
    const value=stored[depId]
    if(typeof value!=='number'||!Number.isInteger(value)||value!==revision)return false
  }
  return true
}

export function stepStatus(project:Project,step:WorkflowStep):WorkflowStepStatus{
  const memo=new Map<string,WorkflowStepStatus>()
  const visiting=new Set<string>()
  const solve=(current:WorkflowStep):WorkflowStepStatus=>{
    const cached=memo.get(current.id)
    if(cached)return cached
    if(visiting.has(current.id))return 'BLOCKED'
    visiting.add(current.id)
    const component=componentMap.get(current.componentId)
    let status:WorkflowStepStatus='BLOCKED'
    if(component){
      if(component.kind==='NODE'){
        const node=project.nodes?.[component.nodeId]
        const nodeStatus=node?.status
        const hasSnapshot=nodeStatus==='COMPLETED'&&node?.workflowDependencies!==undefined
        if(hasSnapshot&&!nodeWorkflowDependenciesValid(project,component.nodeId,node!.workflowDependencies))status='NEEDS_REVALIDATION'
        else{
          const preSteps=(project.workflow?.steps??[]).filter(item=>{
            const def=componentMap.get(item.componentId)
            return def&&def.kind!=='NODE'&&def.nodeId===component.nodeId
          })
          let ready=true
          for(const pre of preSteps){
            if(pre.id===current.id)continue
            const preStatus=solve(pre)
            if(preStatus!=='COMPLETED'&&preStatus!=='SKIPPED'){ready=false;break}
          }
          if(ready){
            for(const depId of current.dependsOn??[]){
              const dep=findProjectStep(project,depId)
              if(!dep){ready=false;break}
              const depStatus=solve(dep)
              if(depStatus!=='COMPLETED'&&depStatus!=='SKIPPED'){ready=false;break}
            }
          }
          if(!ready)status=hasSnapshot?'NEEDS_REVALIDATION':'BLOCKED'
          else if(nodeStatus==='COMPLETED')status='COMPLETED'
          else if(nodeStatus==='SKIPPED')status='SKIPPED'
          else if(nodeStatus==='NEEDS_REVALIDATION')status='NEEDS_REVALIDATION'
          else status='READY'
        }
      }else{
        const result=project.workflowResults?.[current.id]
        if(result?.status==='NEEDS_REVALIDATION')status='NEEDS_REVALIDATION'
        else if(result&&isRecordedSkip(current,result,project))status='SKIPPED'
        else if(result?.status==='COMPLETED'){
          const deps=dependencyState(project,current,solve)
          status=deps==='OK'&&revisionsMatch(project,current,result)?'COMPLETED':'NEEDS_REVALIDATION'
        }else{
          const deps=dependencyState(project,current,solve)
          if(deps!=='OK')status='BLOCKED'
          else if(!isRelevantCondition(current,project))status='BLOCKED'
          else status='READY'
        }
      }
    }
    visiting.delete(current.id)
    memo.set(current.id,status)
    return status
  }
  return solve(step)
}

export function workflowBlockers(project:Project,nodeId:string):string[]{
  if(!project.workflow)return []
  const steps=project.workflow.steps??[]
  const relevant=steps.filter(step=>componentMap.get(step.componentId)?.nodeId===nodeId)
  if(!relevant.length)return []
  const reasons:string[]=[]
  const add=(message:string)=>{if(!reasons.includes(message))reasons.push(message)}
  for(const pre of relevant){
    const component=componentMap.get(pre.componentId)
    if(!component||component.kind==='NODE')continue
    const status=stepStatus(project,pre)
    if(status==='COMPLETED'||status==='SKIPPED')continue
    const condition=normalizedCondition(pre)
    if(condition!=='ALWAYS'&&!isRelevantCondition(pre,project)){
      const result=project.workflowResults?.[pre.id]
      if(!(result?.status==='SKIPPED'&&result.reason?.trim()))add(`工作流步骤「${pre.name}」在平台条件 ${condition} 下不适用，请记录不适用理由`)
      else add(`工作流步骤「${pre.name}」的不适用记录无效`)
    }else if(status==='NEEDS_REVALIDATION')add(`工作流步骤「${pre.name}」需重新验证`)
    else if(status==='BLOCKED')add(`工作流步骤「${pre.name}」尚未满足前提`)
    else add(`工作流步骤「${pre.name}」尚未完成`)
  }
  for(const nodeStep of relevant){
    const component=componentMap.get(nodeStep.componentId)
    if(component?.kind!=='NODE')continue
    for(const depId of nodeStep.dependsOn??[]){
      const dep=steps.find(step=>step.id===depId)
      if(!dep){add(`工作流节点步骤「${nodeStep.name}」依赖不存在：${depId}`);continue}
      const depComponent=componentMap.get(dep.componentId)
      if(depComponent&&depComponent.kind!=='NODE'&&depComponent.nodeId===nodeId)continue
      const status=stepStatus(project,dep)
      if(status!=='COMPLETED'&&status!=='SKIPPED')add(`工作流节点步骤「${nodeStep.name}」等待依赖「${dep.name}」`)
    }
  }
  return reasons
}
