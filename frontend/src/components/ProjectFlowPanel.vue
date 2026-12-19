<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,reactive,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {blockingReasons,projectActive,stages,statusNames,type Project} from '../lib/domain'
import {stepStatus,workflowPresets} from '../lib/workflows'
import {
  baseTemplateNames,
  componentKindNames,
  componentStatusLabel,
  conditionApplies,
  conditionNames,
  conditionSkipPending,
  dependencyRows,
  downstreamSteps,
  findFlowStep,
  formatFlowTime,
  isNodeStep,
  nodeWorkflowOverride,
  pickInitialStepId,
  resultDependencyVersions,
  resultIsOld,
  stepHistory,
  stepAnchor,
  stepBlockers,
  stepComponent,
  stepCondition,
  stepResult,
  stepStatusLabel,
  workflowStatusNames,
  workflowSummary,
  type DependencyRow,
  type NodeWorkflowOverride,
} from '../lib/project-flow'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import WorkflowMarket from './WorkflowMarket.vue'

const props=defineProps<{project:Project}>()
const emit=defineEmits<{openNode:[id:string];'dirty-change':[dirty:boolean]}>()
const store=useWorkbench()

const flow=computed(()=>props.project.workflow)
const preset=computed(()=>!!flow.value&&workflowPresets.some(item=>item.id===flow.value!.id))
const active=computed(()=>projectActive(props.project))
const summary=computed(()=>workflowSummary(props.project))
const selectedStepId=ref('')
const collapsed=ref(false)
const rootRef=ref<HTMLElement|null>(null)

function resetSelection(){
  selectedStepId.value=pickInitialStepId(props.project)
}
watch([()=>props.project.id,()=>flow.value?.id,()=>flow.value?.version],resetSelection,{immediate:true})

const steps=computed(()=>{
  const list=flow.value?.steps??[]
  return list.map((step,index)=>{
    const component=stepComponent(step)
    return {
      step,
      index:index+1,
      component,
      status:stepStatus(props.project,step),
      isNode:component?.kind==='NODE',
      anchor:component?.nodeId??'',
      condition:stepCondition(step),
    }
  })
})
const selectedStep=computed(()=>findFlowStep(flow.value,selectedStepId.value)??flow.value?.steps?.[0])
const selectedComponent=computed(()=>selectedStep.value?stepComponent(selectedStep.value):undefined)
const selectedStatus=computed(()=>selectedStep.value?stepStatus(props.project,selectedStep.value):'BLOCKED')
const selectedBlockers=computed(()=>selectedStep.value?stepBlockers(props.project,selectedStep.value):[])
const selectedDeps=computed(()=>selectedStep.value?dependencyRows(props.project,selectedStep.value):[])
const selectedDownstream=computed(()=>selectedStep.value?downstreamSteps(flow.value,selectedStep.value.id):[])
const selectedResult=computed(()=>selectedStep.value?stepResult(props.project,selectedStep.value):undefined)
const selectedAnchorState=computed(()=>{
  const anchor=selectedStep.value?stepAnchor(selectedStep.value):''
  return anchor?props.project.nodes?.[anchor]:undefined
})
const selectedAnchorDef=computed(()=>{
  const anchor=selectedStep.value?stepAnchor(selectedStep.value):''
  return store.catalog.nodes.find(node=>node.id===anchor)
})
const selectedConditionPending=computed(()=>!!selectedStep.value&&conditionSkipPending(props.project,selectedStep.value))
const selectedConditionApplies=computed(()=>!!selectedStep.value&&conditionApplies(selectedStep.value,props.project.platforms))
const selectedResultOld=computed(()=>!!selectedStep.value&&resultIsOld(props.project,selectedStep.value))
const selectedIsNode=computed(()=>!!selectedStep.value&&isNodeStep(selectedStep.value))
const selectedHistory=computed(()=>selectedStep.value?stepHistory(props.project,selectedStep.value):[])
const currentResultDeps=computed(()=>selectedStep.value&&selectedResult.value?resultDependencyVersions(props.project,selectedStep.value,selectedResult.value):[])
const originalNodeBlockers=computed(()=>{
 if(!selectedIsNode.value||!selectedAnchorDef.value||!selectedStep.value)return []
 return blockingReasons(props.project,selectedAnchorDef.value,store.catalog).filter(reason=>!selectedBlockers.value.includes(reason))
})

const nextStep=computed(()=>summary.value.nextStep)
const nextComponent=computed(()=>nextStep.value?stepComponent(nextStep.value):undefined)
const nextStatus=computed(()=>nextStep.value?stepStatus(props.project,nextStep.value):'BLOCKED')

const drafts=reactive<Record<string,string>>({})
const editModes=reactive<Record<string,boolean>>({})
const confirmed=ref(false)
const marketDirty=ref(false)
const dirtyConfirmOpen=ref(false)
let dirtyConfirmResolve:((proceed:boolean)=>void)|undefined
// 专业文本草稿以项目 ID 隔离，只属于当前作品，切换作品时清理旧作品暂存。
function draftKey(stepId:string){return `${props.project.id}::${stepId}`}
const currentDraft=computed({
  get(){
    const step=selectedStep.value
    if(!step)return ''
    const key=draftKey(step.id)
    return drafts[key] ?? props.project.workflowResults?.[step.id]?.text ?? ''
  },
  set(value){
    const step=selectedStep.value
    if(step)drafts[draftKey(step.id)]=value
  },
})
const hasCurrentDraft=computed(()=>!!selectedStep.value&&drafts[draftKey(selectedStep.value.id)]!==undefined)
const hasUnsavedDraft=computed(()=>{
  const steps=flow.value?.steps??[]
  return steps.some(step=>{
    const key=draftKey(step.id)
    if(drafts[key]===undefined)return false
    return drafts[key]!==(props.project.workflowResults?.[step.id]?.text??'')
  })
})
const anyUnsavedDraft=computed(()=>hasUnsavedDraft.value||marketDirty.value)
watch(anyUnsavedDraft,value=>emit('dirty-change',value),{immediate:true})
watch(()=>props.project.id,(_id,previous)=>{
  if(previous){
    for(const key of Object.keys(drafts))if(key.startsWith(previous+'::'))delete drafts[key]
    for(const key of Object.keys(editModes))if(key.startsWith(previous+'::'))delete editModes[key]
  }
  collapsed.value=false
  confirmed.value=false
  marketDirty.value=false
  if(dirtyConfirmResolve){const resolve=dirtyConfirmResolve;dirtyConfirmResolve=undefined;dirtyConfirmOpen.value=false;resolve(false)}
})
onBeforeUnmount(()=>{
  if(dirtyConfirmResolve){const resolve=dirtyConfirmResolve;dirtyConfirmResolve=undefined;dirtyConfirmOpen.value=false;resolve(false)}
  emit('dirty-change',false)
})
watch(selectedStepId,()=>{confirmed.value=false;marketDirty.value=false})
watch(selectedConditionPending,pending=>{if(pending&&selectedComponent.value?.id==='market.input')marketDirty.value=false})
watch(currentDraft,()=>{confirmed.value=false})

const isMarketInput=computed(()=>selectedComponent.value?.id==='market.input')
const isMarketIndicators=computed(()=>selectedComponent.value?.id==='market.indicators')
const isMarketChart=computed(()=>selectedComponent.value?.id==='market.chart')
const isMarketProgram=computed(()=>isMarketIndicators.value||isMarketChart.value)
const isTextProfessional=computed(()=>!!selectedComponent.value&&(
  (selectedComponent.value.kind==='INPUT'&&!isMarketInput.value)||selectedComponent.value.kind==='REVIEW'
))
const editing=computed(()=>!!selectedStep.value&&editModes[draftKey(selectedStep.value.id)]===true)
const showTextEditor=computed(()=>{
  if(!selectedStep.value||!isTextProfessional.value||selectedConditionPending.value)return false
  if(selectedStatus.value==='SKIPPED')return false
  if(selectedStatus.value==='COMPLETED')return editing.value
  return true
})
const programLabel=computed(()=>isMarketIndicators.value?'计算指标':isMarketChart.value?'生成动态图表':'运行计算')
const dependenciesReady=computed(()=>selectedDeps.value.every(row=>row.status==='COMPLETED'||row.status==='SKIPPED'))
const actionBlocked=computed(()=>!active.value||store.saving||selectedConditionPending.value||selectedStatus.value==='SKIPPED'||selectedStatus.value==='BLOCKED'||!dependenciesReady.value)
const programBlocked=computed(()=>actionBlocked.value)
const textBlocked=computed(()=>actionBlocked.value)
const canRecordChart=computed(()=>isMarketChart.value&&selectedStatus.value==='COMPLETED'&&active.value&&!selectedResultOld.value&&dependenciesReady.value)
const chartRecordNote=computed(()=>{
  if(!isMarketChart.value||canRecordChart.value)return ''
  if(!active.value)return '作品当前不可写，仅可预览或重播图表，暂不能录制加入作品素材。'
  if(selectedStatus.value!=='COMPLETED')return '当前图表结果尚未完成或已失效，仅可预览或重播；请先点击“生成动态图表”生成有效结果后再录制入库。'
  if(selectedResultOld.value||!dependenciesReady.value)return '当前图表结果已过期，仅可预览或重播；请重新生成并验证后再录制入库。'
  return ''
})
const downstreamNames=computed(()=>selectedDownstream.value.map(step=>step.name).join('、'))
const emptyOverride:NodeWorkflowOverride={role:undefined,modelId:undefined,roleOverridden:false,modelOverridden:false}
const override=computed<NodeWorkflowOverride>(()=>selectedStep.value&&selectedIsNode.value?nodeWorkflowOverride(props.project,selectedAnchorDef.value?.id??stepAnchor(selectedStep.value)):emptyOverride)
const effectiveRoleId=computed(()=>override.value.role||selectedAnchorDef.value?.agentRole||'')
const roleName=computed(()=>store.catalog.agents.find(agent=>agent.id===effectiveRoleId.value)?.name??effectiveRoleId.value)
const overrideModelName=computed(()=>{
  const id=override.value.modelId
  if(!id)return ''
  const model=store.state.models.find(item=>item.id===id)
  return model?`${model.name}（${id}）`:id
})
const overrideModelMissing=computed(()=>!!override.value.modelId&&!store.state.models.some(item=>item.id===override.value!.modelId))
const savedText=computed(()=>selectedResult.value?.text??'')
const componentId=computed(()=>selectedComponent.value?.id??'')

const nodeGroups=computed(()=>Object.entries(stages).map(([id,name])=>({
  id,
  name,
  nodes:store.catalog.nodes.filter(node=>node.stage===id),
})).filter(group=>group.nodes.length))

function onMarketDirty(value:boolean){marketDirty.value=!!value}
function resolveDirtyConfirm(proceed:boolean){
  const resolve=dirtyConfirmResolve
  dirtyConfirmResolve=undefined
  dirtyConfirmOpen.value=false
  if(proceed)marketDirty.value=false
  resolve?.(proceed)
}
function confirmDiscardMarketInput():Promise<boolean>{
  if(dirtyConfirmResolve)return Promise.resolve(false)
  dirtyConfirmOpen.value=true
  return new Promise<boolean>(resolve=>{dirtyConfirmResolve=resolve})
}
async function selectStepById(id:string){
  if(!findFlowStep(flow.value,id)||id===selectedStepId.value)return
  if(marketDirty.value){
    const proceed=await confirmDiscardMarketInput()
    if(!proceed)return
  }
  selectedStepId.value=id
}
function openNode(id:string){
  if(!id)return
  collapsed.value=true
  emit('openNode',id)
}
function expandFlow(){
  collapsed.value=false
  nextTick(()=>{
    if(typeof window!=='undefined'){
      const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false
      rootRef.value?.scrollIntoView({behavior:reduced?'auto':'smooth',block:'start'})
    }
  })
}
function collapseFlow(){collapsed.value=true}
function dependencyRecordedLabel(row:DependencyRow){
  if(row.recordedRevision===undefined)return '未记录前置版本'
  return `结果记录 v${row.recordedRevision} · 当前 v${row.currentRevision}`
}
function startEdit(){
  const step=selectedStep.value
  if(!step)return
  const key=draftKey(step.id)
  if(drafts[key]===undefined)drafts[key]=props.project.workflowResults?.[step.id]?.text??''
  editModes[key]=true
  confirmed.value=false
}
function cancelEdit(){
  const step=selectedStep.value
  if(!step)return
  const key=draftKey(step.id)
  delete drafts[key]
  delete editModes[key]
  confirmed.value=false
}
async function runStep(options:{text?:string;confirmed?:boolean}={}){
  const step=selectedStep.value
  if(!step)return false
  const key=draftKey(step.id)
  const payload:Record<string,unknown>={projectId:props.project.id,stepId:step.id}
  if(options.text!==undefined)payload.text=options.text
  if(options.confirmed===true)payload.confirmed=true
  const label=selectedComponent.value?.kind==='PROGRAM'
    ? (isMarketIndicators.value?'指标计算完成':isMarketChart.value?'图表已生成':'计算完成')
    : selectedStatus.value==='SKIPPED'?'已记录':'工作流结果已保存'
  const ok=await store.command({type:'RUN_WORKFLOW_STEP',payload},label)
  if(ok){
    delete drafts[key]
    delete editModes[key]
    confirmed.value=false
  }
  return ok
}
async function submitMarketInput(text:string,done?:(ok:boolean)=>void){
  let ok=false
  try{ok=(await runStep({text}))===true}catch{ok=false}
  try{done?.(ok)}catch{/* 回调异常不影响本次保存结果 */}
  return ok
}
function submitText(){
  if(!selectedStep.value)return
  const text=currentDraft.value
  if(!text.trim()){store.toast('请填写步骤内容','error');return}
  if(selectedComponent.value?.kind==='REVIEW'&&!confirmed.value){store.toast('请先勾选确认说明','error');return}
  void runStep(selectedComponent.value?.kind==='REVIEW'?{text,confirmed:true}:{text})
}
function recordSkip(){void runStep()}
function runProgram(){void runStep()}
</script>

<template>
 <section v-if="flow" ref="rootRef" :class="['project-flow',{collapsed}]" aria-label="专业制作路径">
  <header class="flow-head">
   <div class="flow-head-main">
    <span class="flow-kicker"><Icon name="Route" :size="15"/>专业制作路径</span>
    <div class="flow-title">
     <h2>{{flow.name}}</h2>
     <span class="badge neutral">v{{flow.version}}</span>
     <span class="badge success">{{preset?'预设工作流':'自建工作流'}}</span>
     <span class="badge neutral">{{baseTemplateNames[flow.baseTemplate]}}</span>
     <span v-if="anyUnsavedDraft" class="badge warning">有未保存草稿</span>
     <span v-if="collapsed" class="badge neutral">{{summary.professionalDone}} / {{summary.professionalTotal}} 专业材料</span>
    </div>
    <p v-if="!collapsed" class="flow-desc">{{flow.description}}</p>
    <p v-else class="flow-desc flow-compact-next"><template v-if="nextStep">下一步：{{nextStep.name}}（{{stepStatusLabel(nextStep,nextStatus)}}）</template><template v-else>当前没有可执行的下一步专业步骤，可展开查看各步骤状态。</template></p>
   </div>
   <div class="flow-head-actions">
    <div v-if="!collapsed" class="flow-head-stats">
     <div class="flow-stat"><b>{{summary.professionalDone}} / {{summary.professionalTotal}}</b><span>专业材料完成</span></div>
     <div v-if="summary.invalid" class="flow-stat warning"><b>{{summary.invalid}}</b><span>项需重新验证</span></div>
     <div v-else class="flow-stat"><b>{{summary.pending}}</b><span>项待处理</span></div>
    </div>
    <button v-if="!collapsed" type="button" class="btn" @click="collapseFlow">收起并查看工作区</button>
    <button v-else type="button" class="btn primary" @click="expandFlow">展开专业流程</button>
   </div>
  </header>

  <div v-show="!collapsed" class="flow-expanded">
  <div v-if="nextStep" class="flow-next">
   <span class="flow-next-label">下一步建议</span>
   <span v-if="nextComponent" class="badge neutral">{{componentKindNames[nextComponent.kind]}}</span>
   <b>{{nextStep.name}}</b>
   <span class="muted small">{{nextComponent?.name}} · 对应节点 {{stepAnchor(nextStep)}}</span>
   <span :class="['flow-status',nextStatus]">{{stepStatusLabel(nextStep,nextStatus)}}</span>
   <button type="button" class="text-link" @click="selectStepById(nextStep.id)">定位并处理<Icon name="ArrowRight" :size="13"/></button>
  </div>

  <div class="flow-body">
   <nav class="flow-list" aria-label="工作流步骤">
    <button v-for="item in steps" :key="item.step.id" type="button" :class="['flow-step',{selected:selectedStep?.id===item.step.id}]" :aria-current="selectedStep?.id===item.step.id?'step':undefined" @click="selectStepById(item.step.id)">
     <span class="flow-step-index">{{item.index}}</span>
     <span class="flow-step-main">
      <span class="flow-step-name">{{item.step.name}}</span>
      <small>
       <template v-if="item.component">{{componentKindNames[item.component.kind]}} · {{item.component.name}}</template>
       · {{item.anchor}}
      </small>
      <small v-if="item.condition!=='ALWAYS'" class="flow-condition">{{conditionNames[item.condition]}}</small>
     </span>
     <span :class="['flow-status',item.status]">{{stepStatusLabel(item.step,item.status)}}</span>
    </button>
   </nav>

   <section v-if="selectedStep" class="flow-detail" aria-label="步骤详情">
    <header class="flow-detail-head">
     <div>
      <div class="flow-detail-tags">
       <span v-if="selectedComponent" class="badge neutral">{{componentKindNames[selectedComponent.kind]}}</span>
       <span :class="['flow-status',selectedStatus]">{{stepStatusLabel(selectedStep,selectedStatus)}}</span>
       <span v-if="selectedStep.condition&&selectedStep.condition!=='ALWAYS'" class="badge neutral">{{conditionNames[selectedStep.condition]}}</span>
       <span v-if="selectedResultOld" class="badge warning">旧结果 · 已失效</span>
      </div>
      <h3>{{selectedStep.name}}</h3>
      <p class="muted small">{{selectedComponent?.name}} · 对应节点 {{stepAnchor(selectedStep)}}</p>
     </div>
     <div class="flow-detail-jump">
      <button type="button" class="btn" @click="openNode(stepAnchor(selectedStep))"><Icon name="ArrowUpRight" :size="15"/>前往节点 {{stepAnchor(selectedStep)}} 工作台</button>
     </div>
    </header>

    <p v-if="selectedComponent" class="flow-component-desc">{{selectedComponent.description}}</p>
    <p v-if="selectedStep.prompt" class="flow-prompt"><b>制作要求</b>{{selectedStep.prompt}}</p>
    <p v-if="selectedStep.source" class="flow-source"><b>来源说明</b>{{selectedStep.source}}</p>

    <dl class="flow-config">
     <div><dt>平台条件</dt><dd>{{conditionNames[stepCondition(selectedStep)]}}<template v-if="!selectedConditionApplies"> · 当前作品平台不适用</template></dd></div>
     <div v-if="isMarketIndicators"><dt>指标周期</dt><dd>MA({{selectedStep.period??5}})</dd></div>
     <template v-if="selectedIsNode">
      <div>
       <dt>执行角色</dt>
       <dd>{{roleName}}<span v-if="override.roleOverridden" class="badge warning">工作流覆盖默认角色</span></dd>
      </div>
      <div>
       <dt>模型配置</dt>
       <dd v-if="override.modelId">{{overrideModelName}}<span class="badge warning">工作流指定模型</span><span v-if="overrideModelMissing" class="flow-inline-warn">模型档案中不存在，启动协作会被拒绝</span></dd>
       <dd v-else>继承节点、作品、角色与全局模型配置</dd>
      </div>
     </template>
    </dl>

    <div v-if="selectedBlockers.length" class="flow-blockers" role="status">
     <b><Icon name="AlertCircle" :size="15"/>{{selectedIsNode?'工作流前置与提醒':'阻塞与提醒'}}</b>
     <ul><li v-for="message in selectedBlockers" :key="message">{{message}}</li></ul>
    </div>
    <div v-if="selectedIsNode&&originalNodeBlockers.length" class="flow-blockers flow-original-blockers" role="status">
     <b><Icon name="Info" :size="15"/>原制作节点前提与阶段拍板</b>
     <ul><li v-for="message in originalNodeBlockers" :key="message">{{message}}</li></ul>
    </div>
    <p v-if="selectedIsNode" class="flow-node-note"><Icon name="Info" :size="14"/><span>图上的固定节点状态只表示工作流专业材料与额外前置步骤是否就绪（如“可前往工作台”），不替代原有 49 个制作节点；节点完成、自身依赖与阶段拍板仍须在原工作台和审批中按原流程处理。</span></p>
    <p v-if="!active" class="flow-blockers" role="alert">作品当前不是进行中，恢复后才能运行专业步骤或发起协作。</p>

    <div class="flow-columns">
     <div>
      <h4>前置步骤与版本</h4>
      <p v-if="!selectedDeps.length" class="muted small">无前置步骤，可独立推进。</p>
      <ul v-else class="flow-deps">
       <li v-for="row in selectedDeps" :key="row.id">
        <button type="button" class="flow-dep-link" :disabled="!findFlowStep(flow,row.id)" @click="selectStepById(row.id)">
         {{row.name}} <small v-if="row.anchor">{{row.anchor}}</small>
        </button>
        <span :class="['flow-status',row.status]">{{componentStatusLabel(row.kind,row.status)}}</span>
        <small class="flow-dep-version">{{dependencyRecordedLabel(row)}}<span v-if="row.changed" class="badge warning">前置步骤已变更</span></small>
       </li>
      </ul>
     </div>
     <div>
      <h4>后续步骤</h4>
      <p v-if="!selectedDownstream.length" class="muted small">没有后续步骤。</p>
      <ul v-else class="flow-deps">
       <li v-for="step in selectedDownstream" :key="step.id">
        <button type="button" class="flow-dep-link" @click="selectStepById(step.id)">{{step.name}}</button>
        <span :class="['flow-status',stepStatus(project,step)]">{{stepStatusLabel(step,stepStatus(project,step))}}</span>
       </li>
      </ul>
      <p v-if="selectedDownstream.length&&(selectedStatus==='COMPLETED'||editing||!selectedIsNode)" class="flow-invalidate-note">若重新提交产生新版本，后续步骤将失效并需重新验证：{{downstreamNames}}</p>
     </div>
    </div>

    <div v-if="selectedResult&&!selectedIsNode" class="flow-result">
     <div class="flow-result-head">
      <b>已保存结果</b>
      <span class="muted small">第 {{selectedResult.revision}} 版 · {{formatFlowTime(selectedResult.updatedAt)}}</span>
      <span v-if="selectedResult.status==='NEEDS_REVALIDATION'" class="badge warning">需重新验证</span>
      <span v-else-if="selectedResult.status==='SKIPPED'" class="badge neutral">不适用</span>
      <span v-else class="badge success">已完成</span>
     </div>
     <p v-if="selectedResult.reason" class="muted small">原因：{{selectedResult.reason}}</p>
     <p v-if="currentResultDeps.length" class="flow-result-deps"><span class="muted small">依赖版本：</span><span v-for="dep in currentResultDeps" :key="dep.id" :class="['flow-dep-chip',{changed:dep.changed}]">{{dep.name}} v{{dep.recordedRevision??'未记录'}}<template v-if="dep.changed"> · 当前 v{{dep.currentRevision}}</template></span></p>
     <details :open="!componentId.startsWith('market.')" class="flow-result-raw">
      <summary>{{selectedResultOld?'查看旧结果文本':'查看已保存文本'}}</summary>
      <pre>{{selectedResult.text}}</pre>
     </details>
    </div>
    <div v-else-if="selectedIsNode&&selectedAnchorState" class="flow-result">
     <div class="flow-result-head">
      <b>固定节点状态</b>
      <span class="muted small">第 {{selectedAnchorState.revision}} 版<template v-if="selectedAnchorState.updatedAt"> · {{formatFlowTime(selectedAnchorState.updatedAt)}}</template></span>
      <span :class="['badge',selectedAnchorState.status==='COMPLETED'?'success':selectedAnchorState.status==='NEEDS_REVALIDATION'?'warning':'neutral']">{{statusNames[selectedAnchorState.status]}}</span>
      <span v-if="selectedAnchorState.draft!==selectedAnchorState.output" class="badge warning">有未采用草稿</span>
     </div>
     <p class="muted small">固定节点仍在原工作台完成，保留原校验、拍板与签收；专业步骤不会替代或直接完成它。</p>
     <details class="flow-result-raw"><summary>查看节点产物</summary><pre>{{selectedAnchorState.output||'（尚无已完成产物）'}}</pre></details>
    </div>

    <details v-if="selectedHistory.length" class="flow-history">
     <summary><Icon name="Clock3" :size="15"/>历史记录（{{selectedHistory.length}} 版 · 仅查看，不代表当前结果）</summary>
     <p class="flow-history-note">历史产物按版本由旧至新归档，仅供追溯；历史版本不能作为当前步骤提交，也不提供恢复为当前结果的入口。重新提交只会更新当前结果，不会改变历史记录。</p>
     <ol class="flow-history-list">
      <li v-for="entry in selectedHistory" :key="entry.revision+'|'+entry.result.updatedAt">
       <div class="flow-history-head">
        <b>第 {{entry.revision}} 版</b>
        <span class="badge neutral">{{entry.result.status==='COMPLETED'?'已完成':entry.result.status==='SKIPPED'?'不适用':'需重新验证'}}</span>
        <span class="badge warning">历史 · 非当前</span>
        <span class="muted small">{{formatFlowTime(entry.result.updatedAt)}}</span>
       </div>
       <p v-if="entry.result.reason" class="muted small">原因：{{entry.result.reason}}</p>
       <p v-if="entry.dependencies.length" class="flow-result-deps"><span class="muted small">当时依赖版本：</span><span v-for="dep in entry.dependencies" :key="dep.id" :class="['flow-dep-chip',{changed:dep.changed}]">{{dep.name}} v{{dep.recordedRevision??'未记录'}}<template v-if="dep.changed"> · 当前 v{{dep.currentRevision}}</template></span></p>
       <details class="flow-history-raw"><summary>查看第 {{entry.revision}} 版历史文本</summary><pre>{{entry.result.text||'（无文本）'}}</pre></details>
      </li>
     </ol>
    </details>

    <div class="flow-actions">
     <template v-if="selectedConditionPending">
      <p class="muted small">该步骤在当前发布平台下不适用，请记录不适用理由后继续。</p>
      <button type="button" class="btn primary" :disabled="!active||store.saving" @click="recordSkip"><Icon name="Check" :size="15"/>记录不适用</button>
     </template>

     <template v-else-if="selectedStatus==='SKIPPED'">
      <p class="muted small">该步骤按平台条件不适用<template v-if="selectedResult?.reason">：{{selectedResult.reason}}</template>。平台条件变化后会自动提示重新验证。</p>
     </template>

     <template v-else-if="selectedIsNode">
      <p class="muted small">完成此固定节点会走原有工作台流程，节点完成、自身依赖与审批不由工作流图替代；协作运行遵守依赖与专业材料阻塞<template v-if="selectedBlockers.length">，当前仍有上方阻塞</template>。</p>
      <div class="flow-action-row">
       <button type="button" class="btn primary" @click="openNode(stepAnchor(selectedStep))"><Icon name="ArrowUpRight" :size="15"/>前往节点 {{stepAnchor(selectedStep)}} 工作台</button>
       <RouterLink class="btn" to="/approvals"><Icon name="CheckCheck" :size="15"/>待拍板事项</RouterLink>
       <RouterLink v-if="stepAnchor(selectedStep)==='N28'" class="btn" :to="{path:'/voice',query:{projectId:project.id}}"><Icon name="AudioLines" :size="15"/>配音工作台</RouterLink>
       <RouterLink v-if="stepAnchor(selectedStep)==='N27'" class="btn" :to="{path:'/candidates',query:{projectId:project.id,node:'N27'}}"><Icon name="Film" :size="15"/>画面抽卡</RouterLink>
       <RouterLink class="btn" :class="{disabled:!active||selectedBlockers.length>0}" :to="{path:'/runs',query:{projectId:project.id,node:stepAnchor(selectedStep)}}" :aria-disabled="!active||selectedBlockers.length>0" @click="(!active||selectedBlockers.length>0)&&$event.preventDefault()"><Icon name="Play" :size="15"/>启动节点协作</RouterLink>
      </div>
     </template>

     <template v-else-if="isMarketInput">
      <p class="muted small">导入真实来源行情或明确标注虚构的样本，保存后即可计算指标与生成动态图表。行情只在本机解析校验，保存后写入当前作品的远端工作区结果，不访问外部行情服务。</p>
      <WorkflowMarket :key="'input:'+project.id+':'+selectedStep.id" :component-id="componentId" :text="savedText" :busy="store.saving" :disabled="actionBlocked" :source="selectedStep.source" :project-id="project.id" @submit="submitMarketInput" @dirty-change="onMarketDirty"/>
     </template>

     <template v-else-if="isMarketProgram">
      <div class="flow-action-row">
       <button type="button" class="btn primary" :disabled="programBlocked" @click="runProgram"><Icon name="Play" :size="15"/>{{programLabel}}</button>
       <span class="muted small"><template v-if="selectedStatus==='COMPLETED'">已生成结果；重新运行仅当结果变化时生成新版本，并使后续步骤失效。</template><template v-else-if="selectedStatus==='NEEDS_REVALIDATION'">旧结果已失效，请重新运行。</template><template v-else>由服务端依据前置步骤结果计算，不能手工伪造。</template></span>
      </div>
      <p v-if="chartRecordNote" class="flow-invalidate-note">{{chartRecordNote}}</p>
      <WorkflowMarket :key="'program:'+project.id+':'+selectedStep.id" :component-id="componentId" :text="savedText" :busy="store.saving" :disabled="!active" :source="selectedStep.source" :project-id="canRecordChart?project.id:''"/>
     </template>

     <template v-else-if="selectedComponent?.kind==='PROGRAM'">
      <p class="muted small">该专业计算组件尚未接入服务端执行器，暂不能运行。</p>
      <button type="button" class="btn" disabled>暂不可执行</button>
     </template>

     <template v-else-if="isTextProfessional">
      <template v-if="selectedComponent?.kind==='REVIEW'&&selectedStatus==='COMPLETED'&&!editing">
       <p class="muted small">人工确认已完成。修改内容并重新审核后，如产生新版本将使后续步骤失效。</p>
       <button type="button" class="btn" :disabled="!active" @click="startEdit"><Icon name="Pencil" :size="15"/>重新审核</button>
      </template>
      <template v-else-if="selectedStatus==='COMPLETED'&&!editing">
       <p class="muted small">专业材料已完成。可修改内容后重新提交；如产生新版本，后续步骤会重新验证。</p>
       <button type="button" class="btn" :disabled="!active" @click="startEdit"><Icon name="Pencil" :size="15"/>修改材料</button>
      </template>
      <template v-else-if="showTextEditor">
       <label class="flow-editor-label" :for="'flow-editor-'+selectedStep.id">
        {{selectedComponent?.kind==='REVIEW'?'人工确认说明':'步骤内容'}}
        <small v-if="selectedResult&&selectedResult.text">已载入第 {{selectedResult.revision}} 版内容，可在原内容上修改，不会自动丢弃。</small>
       </label>
       <textarea :id="'flow-editor-'+selectedStep.id" v-model="currentDraft" class="flow-editor" rows="8" :disabled="!active||store.saving" :placeholder="selectedComponent?.kind==='REVIEW'?'写下已核对的关键结论、来源与适用范围，并确认无误。':'整理本步骤材料；不写入密钥或私密资料。'"/>
       <label v-if="selectedComponent?.kind==='REVIEW'" class="flow-confirm">
        <input v-model="confirmed" type="checkbox" :disabled="!active||store.saving">
        <span>我已核对以上内容与来源，并确认该人工审核结论。</span>
       </label>
       <p v-if="selectedStatus==='NEEDS_REVALIDATION'" class="flow-invalidate-note">前置步骤或平台条件已变化，提交后如产生新版本，会重新验证后续步骤。</p>
       <div class="flow-action-row">
        <button type="button" class="btn primary" :disabled="textBlocked||!currentDraft.trim()||(selectedComponent?.kind==='REVIEW'&&!confirmed)" @click="submitText"><Icon name="Save" :size="15"/>{{selectedComponent?.kind==='REVIEW'?'提交人工确认':'保存并提交'}}</button>
        <button v-if="selectedStatus==='COMPLETED'&&editing" type="button" class="btn" :disabled="store.saving" @click="cancelEdit">取消修改</button>
        <button v-if="selectedStatus!=='COMPLETED'&&hasCurrentDraft" type="button" class="btn" :disabled="store.saving" @click="cancelEdit">清除本地草稿</button>
       </div>
      </template>
     </template>
    </div>
   </section>
  </div>

  <details class="flow-all-nodes">
   <summary><Icon name="Workflow" :size="15"/>查看完整 {{store.catalog.nodes.length }} 个制作节点并跳转</summary>
   <div class="flow-node-groups">
    <section v-for="group in nodeGroups" :key="group.id">
     <h4>{{group.name}}</h4>
     <div class="flow-node-grid">
      <button v-for="node in group.nodes" :key="node.id" type="button" :class="['flow-node',project.nodes[node.id]?.status??'NOT_STARTED']" @click="openNode(node.id)">
       <code>{{node.id}}</code>
       <span>{{node.name}}</span>
       <small>{{statusNames[project.nodes[node.id]?.status??'NOT_STARTED']}}</small>
      </button>
     </div>
    </section>
   </div>
  </details>
  </div>
  <Dialog :open="dirtyConfirmOpen" title="行情输入尚未保存" @close="resolveDirtyConfirm(false)">
   <p class="flow-confirm-copy">当前行情有未保存的修改。切换步骤会丢弃这些修改；选择“继续编辑”可保留当前内容。</p>
   <div class="dialog-actions">
    <button type="button" class="btn" @click="resolveDirtyConfirm(false)">继续编辑</button>
    <button type="button" class="btn danger-text" @click="resolveDirtyConfirm(true)">放弃修改并切换</button>
   </div>
  </Dialog>
 </section>
</template>

<style scoped>
.project-flow{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;--soft:#EEEDFF;--green:#08775D;display:grid;gap:14px;min-width:0;margin:0 0 16px;padding:18px 20px;border:1px solid var(--line);border-radius:14px;background:#fff;color:var(--ink);font-size:14px;box-shadow:0 1px 2px rgba(24,33,61,.04)}

.project-flow .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;padding:0 13px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:12.5px;font-weight:600;line-height:1.2;text-align:center;text-decoration:none;white-space:normal;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.project-flow .btn:hover:not(:disabled){border-color:#C3CBE0;background:#F5F7FC}
.project-flow .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.project-flow .btn.primary{border-color:var(--accent);background:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.project-flow .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.project-flow .btn.primary:disabled{box-shadow:none}
.project-flow .btn.disabled{opacity:.48;pointer-events:none}

.project-flow .badge{display:inline-flex;align-items:center;padding:3px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.project-flow .badge.neutral{background:#EEF1F7;color:#55627C}
.project-flow .badge.success{background:#E3F4ED;color:var(--green)}
.project-flow .badge.warning{background:#FDF1DF;color:#8A5A12}

.flow-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px 18px;flex-wrap:wrap;min-width:0}
.flow-head-main{flex:1;min-width:0}
.flow-kicker{display:inline-flex;align-items:center;gap:6px;margin-bottom:8px;padding:4px 9px;border-radius:999px;background:var(--soft);color:#4F46B8;font-size:12px;font-weight:650;line-height:1.3}
.flow-title{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0}
.flow-title h2{margin:0;font-size:17px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:var(--ink);overflow-wrap:anywhere}
.flow-title .badge{font-size:12px;line-height:1.4}
.flow-desc{margin:7px 0 0;max-width:78ch;font-size:13px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere}
.flow-head-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px 12px;flex-wrap:wrap}
.flow-head-stats{display:flex;gap:8px;flex-wrap:wrap}
.flow-stat{display:grid;gap:2px;min-width:104px;padding:8px 12px;border:1px solid #E4E9F2;border-radius:11px;background:#F8F9FC}
.flow-stat b{font-size:18px;font-weight:700;line-height:1.2;color:var(--ink);font-variant-numeric:tabular-nums}
.flow-stat span{font-size:12px;line-height:1.4;color:var(--muted)}
.flow-stat.warning{border-color:#F0DFC2;background:#FFFAF2}
.flow-stat.warning b{color:#946200}

.flow-expanded{display:grid;gap:14px;min-width:0}
.flow-next{display:flex;align-items:center;gap:8px 9px;flex-wrap:wrap;min-width:0;padding:11px 14px;border:1px solid #D5D1F5;border-left:3px solid var(--accent);border-radius:12px;background:#F7F6FF;font-size:13px;line-height:1.5}
.flow-next-label{flex:none;font-size:12px;font-weight:650;color:var(--accent)}
.flow-next b{font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.flow-next .muted{font-size:12px;color:var(--muted)}
.flow-next .text-link{display:inline-flex;align-items:center;gap:4px;min-height:32px;margin-left:auto;padding:4px 10px;border:1px solid #D5D1F5;border-radius:9px;background:#fff;color:var(--accent);font-size:12px;font-weight:650;cursor:pointer}
.flow-next .text-link:hover{border-color:#B9B3F0;background:#FBFAFF}

.flow-body{display:grid;grid-template-columns:minmax(228px,286px) minmax(0,1fr);gap:14px;align-items:start;min-width:0}
.flow-list{display:grid;gap:4px;min-width:0;max-height:640px;overflow:auto;padding:6px;border:1px solid #E4E9F2;border-radius:12px;background:#F8F9FC;scrollbar-width:thin}
.flow-step{display:flex;align-items:flex-start;gap:9px;width:100%;min-width:0;padding:9px 10px;border:1px solid transparent;border-radius:10px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .12s,border-color .12s}
.flow-step:hover{background:#F0F2FA}
.flow-step.selected{border-color:#C5C0F4;background:#EEEDFF}
.flow-step:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.flow-step-index{display:inline-flex;align-items:center;justify-content:center;flex:none;width:22px;height:22px;border-radius:7px;background:#E7ECF5;color:#55627C;font-size:12px;font-weight:650;font-variant-numeric:tabular-nums}
.flow-step.selected .flow-step-index{background:var(--accent);color:#fff}
.flow-step-main{display:grid;flex:1;gap:3px;min-width:0}
.flow-step-name{font-size:13px;font-weight:600;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.flow-step-main small{font-size:12px;line-height:1.45;color:#6B7890;overflow-wrap:anywhere}
.flow-condition{color:#6A4BA0!important}
.flow-status{display:inline-flex;align-items:center;flex:none;padding:2px 7px;border-radius:999px;background:#EEF1F7;color:#596781;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.flow-status.READY{background:#EEEDFF;color:#4F46B8}
.flow-status.COMPLETED{background:#E3F4ED;color:var(--green)}
.flow-status.SKIPPED{background:#EEF1F7;color:#596781}
.flow-status.NEEDS_REVALIDATION{background:#FDF1DF;color:#8A5A12}
.flow-status.BLOCKED{background:#FBE9E6;color:#A23D34}

.flow-detail{display:grid;gap:12px;min-width:0;padding:16px;border:1px solid #E4E9F2;border-radius:12px;background:#fff}
.flow-detail-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 12px;flex-wrap:wrap}
.flow-detail-head>div:first-child{min-width:0}
.flow-detail-tags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px}
.flow-detail-tags .badge{font-size:12px}
.flow-detail-head h3{margin:0;font-size:17px;font-weight:650;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.flow-detail-head p{margin:4px 0 0;font-size:12px;overflow-wrap:anywhere}
.flow-detail-jump{flex:none}
.flow-detail-jump .btn{min-height:40px;padding:0 14px;border-color:var(--accent);background:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2);white-space:nowrap}
.flow-detail-jump .btn:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.flow-component-desc{margin:0;font-size:13px;line-height:1.65;color:#44516B;overflow-wrap:anywhere}
.flow-prompt,.flow-source{margin:0;padding:10px 12px;border:1px solid #E8ECF4;border-radius:10px;background:#F8F9FC;color:#3D4962;font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.flow-prompt b,.flow-source b{display:block;margin-bottom:3px;font-size:12px;font-weight:650;color:#6B7890}
.flow-config{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin:0}
.flow-config>div{min-width:0;padding:9px 11px;border:1px solid #E8ECF4;border-radius:10px;background:#F8F9FC}
.flow-config dt{margin-bottom:3px;font-size:12px;color:#6B7890}
.flow-config dd{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0;font-size:12.5px;line-height:1.55;color:var(--ink);overflow-wrap:anywhere}
.flow-config dd .badge{font-size:12px}
.flow-inline-warn{font-size:12px;color:#A23D34}
.flow-blockers{margin:0;padding:10px 12px;border:1px solid #F0DFC2;border-radius:10px;background:#FFFAF2;color:#7A5312;font-size:12.5px;line-height:1.6}
.flow-blockers b{display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:12px;font-weight:650}
.flow-blockers ul{margin:0;padding-left:18px}
.flow-blockers li{overflow-wrap:anywhere}
.flow-original-blockers{border-color:#E4E9F2;background:#F8F9FC;color:#4A5670}
.flow-node-note{display:flex;align-items:flex-start;gap:7px;margin:0;padding:9px 11px;border:1px solid #E4E9F2;border-radius:10px;background:#F8F9FC;color:#4A5670;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.flow-node-note svg{flex:none;margin-top:2px;color:#7C89A3}
.flow-columns{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.flow-columns h4{margin:0 0 7px;font-size:12.5px;font-weight:650;color:#3F4B63}
.flow-deps{display:grid;gap:6px;margin:0;padding:0;list-style:none}
.flow-deps li{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;padding:7px 9px;border:1px solid #E8ECF4;border-radius:9px;background:#F8F9FC}
.flow-deps li>.muted{font-size:12px}
.flow-dep-link{padding:0;border:0;background:none;color:#223052;font:inherit;font-size:12.5px;font-weight:600;line-height:1.45;text-align:left;overflow-wrap:anywhere;cursor:pointer}
.flow-dep-link:hover:not(:disabled){color:var(--accent);text-decoration:underline}
.flow-dep-link:disabled{opacity:1;cursor:default}
.flow-dep-link small{font-size:12px;font-weight:500;color:#6B7890}
.flow-dep-version{display:inline-flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:12px;line-height:1.45;color:#6B7890}
.flow-invalidate-note{margin:7px 0 0;padding:7px 9px;border-radius:8px;background:#FDF6E8;color:#8A5A12;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.flow-result{display:grid;gap:7px;min-width:0;padding:11px 12px;border:1px solid #E4E9F2;border-radius:10px;background:#F8F9FC}
.flow-result-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:12.5px}
.flow-result-head b{font-weight:650;color:var(--ink)}
.flow-result-head .small{font-size:12px}
.flow-result p{margin:0;overflow-wrap:anywhere}
.flow-result-raw summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--accent);min-height:28px;display:inline-flex;align-items:center}
.flow-result-raw pre{margin:8px 0 0;padding:10px;max-height:240px;overflow:auto;border:1px solid #E4E9F2;border-radius:9px;background:#fff;color:#2B3854;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.flow-result-deps{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0}
.flow-dep-chip{display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;background:#EBEFF6;color:#44516B;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.flow-dep-chip.changed{background:#FDF1DF;color:#8A5A12}
.flow-history{min-width:0;padding:10px 12px;border:1px solid #E4E9F2;border-radius:10px;background:#F8F9FC}
.flow-history summary{display:flex;align-items:center;gap:6px;min-height:30px;font-size:12.5px;font-weight:650;color:var(--accent);cursor:pointer}
.flow-history-note{margin:8px 0 0;padding:7px 9px;border-radius:8px;background:#FDF6E8;color:#7A5A20;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.flow-history-list{display:grid;gap:8px;margin:10px 0 0;padding:0;list-style:none}
.flow-history-list>li{display:grid;gap:5px;min-width:0;padding:9px 10px;border:1px solid #E4E9F2;border-radius:9px;background:#fff}
.flow-history-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px}
.flow-history-head b{font-weight:650}
.flow-history-raw summary{display:inline-flex;align-items:center;min-height:26px;font-size:12px;font-weight:600;color:var(--accent);cursor:pointer}
.flow-history-raw pre{margin:6px 0 0;padding:9px;max-height:200px;overflow:auto;border:1px solid #E4E9F2;border-radius:8px;background:#FBFCFE;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}

.flow-actions{display:grid;gap:10px;min-width:0}
.flow-actions p{margin:0;font-size:12.5px;line-height:1.6}
.flow-action-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flow-action-row>.small{flex:1 1 220px;font-size:12px;line-height:1.55}
.flow-editor-label{display:grid;gap:4px;font-size:12.5px;font-weight:650;color:#3F4B63}
.flow-editor-label small{font-size:12px;font-weight:400;line-height:1.55;color:#6B7890}
.flow-editor{box-sizing:border-box;width:100%;min-width:0;padding:10px 11px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:var(--ink);font-size:13px;line-height:1.7;resize:vertical}
.flow-editor:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.flow-confirm{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:1.55;color:#3F4B63;cursor:pointer}
.flow-confirm input{flex:none;width:16px;height:16px;min-height:16px;margin-top:2px}

.flow-all-nodes{padding-top:13px;border-top:1px solid #E7EBF3}
.flow-all-nodes summary{display:flex;align-items:center;gap:6px;min-height:32px;font-size:13px;font-weight:650;color:var(--accent);cursor:pointer}
.flow-node-groups{display:grid;gap:12px;margin-top:12px}
.flow-node-groups h4{margin:0 0 6px;font-size:12px;font-weight:600;color:#6B7890}
.flow-node-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:6px}
.flow-node{display:flex;align-items:center;gap:6px;min-width:0;padding:8px 9px;border:1px solid #E4E9F2;border-radius:9px;background:#FBFCFE;color:#2B3854;font:inherit;font-size:12px;line-height:1.4;text-align:left;cursor:pointer;transition:border-color .12s,background .12s}
.flow-node:hover{border-color:#BDB7F2;background:#F7F6FF}
.flow-node:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.flow-node code{flex:none;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;color:#6B7890}
.flow-node span{flex:1 1 72px;min-width:0;font-weight:500;line-height:1.4;overflow-wrap:anywhere}
.flow-node small{flex:none;font-size:12px;color:#6B7890}
.flow-node.COMPLETED{border-color:#CBE7DD;background:#F2FAF7}
.flow-node.COMPLETED small{color:var(--green)}
.flow-node.NEEDS_REVALIDATION{border-color:#F0DFC2;background:#FFFAF2}
.flow-node.NEEDS_REVALIDATION small{color:#8A5A12}

.flow-confirm-copy{margin:0 0 14px;font-size:13.5px;line-height:1.7;color:#3D4962}

.project-flow.collapsed{position:sticky;top:72px;z-index:9;gap:0;padding:11px 16px;border-color:#D2D6EF;background:#fff;box-shadow:0 10px 28px -20px rgba(24,33,61,.55)}
.project-flow.collapsed .flow-head{align-items:center;gap:10px 12px}
.project-flow.collapsed .flow-kicker{margin-bottom:3px}
.project-flow.collapsed .flow-title h2{font-size:15px}
.flow-compact-next{margin:3px 0 0;font-size:12px;line-height:1.5;color:#4A5670}

@media(max-width:980px){
  .flow-body{grid-template-columns:minmax(0,1fr)}
  .flow-list{max-height:280px}
  .flow-columns{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:700px){
  .project-flow{padding:14px;gap:12px}
  .project-flow.collapsed{padding:10px 12px}
  .flow-head-actions{width:100%;justify-content:flex-start}
  .flow-head-actions>.btn{flex:1 1 auto;min-height:42px}
  .flow-head-stats{width:100%}
  .flow-stat{flex:1 1 96px;min-width:0;padding:8px 10px}
  .flow-title h2{font-size:16px}
  .flow-desc{font-size:12.5px}
  .flow-next{padding:10px 12px}
  .flow-next .text-link{margin-left:0}
  .flow-detail{padding:12px}
  .flow-detail-head h3{font-size:16px}
  .flow-detail-jump,.flow-detail-jump .btn{width:100%;min-height:42px}
  .flow-action-row .btn{flex:1 1 auto;min-height:42px}
  .flow-action-row>.small{flex-basis:100%}
  .flow-editor{font-size:14px;min-height:120px}
  .flow-node-grid{grid-template-columns:minmax(0,1fr)}
  .flow-node{min-height:40px;font-size:12.5px}
  .flow-columns h4{font-size:13px}
  .flow-result-raw summary,.flow-history summary,.flow-all-nodes summary{min-height:38px}
}
@media(prefers-reduced-motion:reduce){
  .project-flow .btn,.flow-step,.flow-node{transition:none}
}
</style>
