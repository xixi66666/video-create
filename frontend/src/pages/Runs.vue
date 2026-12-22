<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref,watch} from 'vue'
import {useRoute,useRouter} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import {blockingReasons,type NodeDefinition} from '../lib/domain'
import {agentApi,type AgentRun,type Readiness} from '../lib/agent-api'
import Icon from '../components/Icon.vue'
import MediaQualityEvidence from '../components/MediaQualityEvidence.vue'
import {mediaQualityNodes,supportsQuality} from '../lib/media-quality'
import {nodeWorkflowOverride,type NodeWorkflowOverride} from '../lib/project-flow'
import {
  liveConsultationAttempt,
  resolvePolicyConsultants,
  reviewCheckStatusLabel,
  reviewCheckStatusTone,
  reviewPolicyOf,
  reviewResultView,
  reviewSimulationLabel,
  sanitizeConsultationRoles,
  shouldClearLiveConsultation,
  type LiveConsultationAttempt,
} from '../lib/review-policy'

const store=useWorkbench(),route=useRoute(),router=useRouter()
const readiness=ref<Readiness>({online:false,liveModelsEnabled:false}),runs=ref<AgentRun[]>([]),selected=ref<AgentRun>()
const error=ref(''),busy=ref(false),deleted=ref(false),mode=ref<'FIXTURE'|'LIVE'>('FIXTURE')
const projectId=ref(String(route.query.projectId??'')),nodeId=ref(String(route.query.node??'N08'))
const consultationRoles=ref<string[]>([]),liveConsultConsent=ref(false),mediaAssetId=ref(String(route.query.mediaAssetId??''))
const modeChosen=ref(false)
const mediaAssets=computed(()=>store.state.assets.filter(a=>a.projectId===projectId.value&&supportsQuality(nodeId.value,a.type)&&a.fileRef.startsWith('/api/v1/files/')))
const sendFrames=ref(false),frameSecond=ref(0),refSecond=ref(0),refAssetId=ref(String(route.query.referenceAssetId??''))
const visualFiles=computed(()=>mediaAssets.value.filter(a=>a.type.startsWith('image/')||a.type.startsWith('video/')))
const showMedia=computed(()=>mediaQualityNodes.includes(nodeId.value)||consultationRoles.value.some(role=>['TTS_QA','VISUAL_QA','VIDEO_QA'].includes(role)))
const project=computed(()=>store.state.projects.find(p=>p.id===projectId.value)),node=computed(()=>store.catalog.nodes.find(n=>n.id===nodeId.value))
const emptyOverride:NodeWorkflowOverride={role:undefined,modelId:undefined,roleOverridden:false,modelOverridden:false}
const workflowOverride=computed<NodeWorkflowOverride>(()=>project.value&&node.value?nodeWorkflowOverride(project.value,node.value.id):emptyOverride)
const effectiveRole=computed(()=>node.value?(workflowOverride.value.role??node.value.agentRole):'')
const effectiveRoleName=computed(()=>store.catalog.agents.find(a=>a.id===effectiveRole.value)?.name??effectiveRole.value)
const workflowModelLabel=computed(()=>{const id=workflowOverride.value.modelId;if(!id)return '';return store.state.models.find(m=>m.id===id)?.name??id})
const availableConsultants=computed(()=>store.catalog.agents.filter(a=>a.id!==effectiveRole.value))
const consultantPlan=computed(()=>resolvePolicyConsultants(node.value,store.catalog,effectiveRole.value))
const recommendedConsultantIds=computed(()=>consultantPlan.value.recommended.map(item=>item.roleId))
const defaultModelName=computed(()=>{
 const id=store.state.globalBindings.$default
 const model=store.state.models.find(item=>item.id===id&&item.capabilities.includes('TEXT_REASONING'))
 return model?.name??'全局默认模型未配置'
})
const nodeStates=computed(()=>{
 const result:Record<string,string>={}
 const current=project.value
 if(!current)return result
 for(const item of store.catalog.nodes){
  const status=current.nodes[item.id]?.status??'NOT_STARTED'
  if(['COMPLETED','SKIPPED'].includes(status)){result[item.id]='已完成';continue}
  const missing=item.dependsOn.filter(id=>!['COMPLETED','SKIPPED'].includes(current.nodes[id]?.status??'NOT_STARTED'))
  if(missing.length){result[item.id]=`需先完成 ${missing.join('/')}`;continue}
  result[item.id]=blockingReasons(current,item,store.catalog).length?'暂不可执行':'可执行'
 }
 return result
})
const executableNodeId=computed(()=>{
 const current=project.value
 if(!current)return ''
 const target=store.catalog.nodes.find(item=>{
  const status=current.nodes[item.id]?.status??'NOT_STARTED'
  return !['COMPLETED','SKIPPED'].includes(status)&&!blockingReasons(current,item,store.catalog).length
 })
 return target?.id??''
})
const executableNodeName=computed(()=>store.catalog.nodes.find(item=>item.id===executableNodeId.value)?.name??'')
const missingDependencyId=computed(()=>{
 const current=project.value,item=node.value
 if(!current||!item)return ''
 return item.dependsOn.find(id=>!['COMPLETED','SKIPPED'].includes(current.nodes[id]?.status??'NOT_STARTED'))??''
})
const missingDependencyName=computed(()=>store.catalog.nodes.find(item=>item.id===missingDependencyId.value)?.name??'')
function nodeOptionText(item:NodeDefinition){return `${item.id} ${item.name}${nodeStates.value[item.id]?` · ${nodeStates.value[item.id]}`:''}`}
function onProjectChange(value:string){
 projectId.value=value
 const current=store.state.projects.find(item=>item.id===value)
 if(!current)return
 const next=store.catalog.nodes.find(item=>{
  const status=current.nodes[item.id]?.status??'NOT_STARTED'
  return !['COMPLETED','SKIPPED'].includes(status)&&!blockingReasons(current,item,store.catalog).length
 })
 if(next)nodeId.value=next.id
}
const liveConsultConsentRequired=computed(()=>mode.value==='LIVE')
const consultantsLocked=computed(()=>liveConsultConsentRequired.value&&!liveConsultConsent.value)
const liveConsultBlocked=computed(()=>liveConsultConsentRequired.value&&consultationRoles.value.length>0&&!liveConsultConsent.value)
const currentProfile=computed(()=>readiness.value.profiles?.find(p=>p.id===effectiveRole.value))
const availableTools=computed(()=>currentProfile.value?.availableTools?.[mode.value]??[])
const unavailableTools=computed(()=>(currentProfile.value?.declaredTools??[]).filter(name=>!availableTools.value.includes(name)))
const reasons=computed(()=>store.connection==='local'?['当前使用浏览器本地工作区，请先备份本地数据并刷新页面连接本机服务，再启动协作']:project.value&&node.value?blockingReasons(project.value,node.value,store.catalog):[])
const filtered=computed(()=>runs.value.filter(r=>!!r.deletedAt===deleted.value&&(!projectId.value||r.projectId===projectId.value)))
const statusNames:Record<string,string>={PENDING_SUBMISSION:'等待投递',SUBMITTED:'已投递',QUEUED:'排队中',RUNNING:'协作中',WAITING_ACCEPTANCE:'等你采纳',ACCEPT_PENDING_SYNC:'草稿已保存 · 同步中',ADOPTED:'已采纳为草稿',ACCEPTED:'已采纳',REJECT_PENDING_SYNC:'拒绝同步中',REJECTED:'已拒绝',CANCEL_PENDING_SYNC:'取消同步中',CANCEL_SYNC_FAILED:'取消结果未确认',CANCELLED:'已取消',FAILED:'执行失败',UNKNOWN:'结果未知 · 需核对',REWORK_EXHAUSTED:'返工次数已用完',SUBMISSION_FAILED:'投递失败 · 需处理',ADOPTED_SYNC_FAILED:'草稿已保存 · 检查点同步失败',REJECTED_SYNC_FAILED:'拒绝已记录 · 检查点同步失败'}
const eventNames:Record<string,string>={RUN_CREATED:'保存任务与输入快照',SUPERVISOR_STARTED:'主管安排专家',AGENT_STARTED:'独立 Agent 开始',AGENT_FINISHED:'独立 Agent 交付',MODEL_STARTED:'模型推理开始',MODEL_FINISHED:'模型推理结束',TOOL_STARTED:'调用工具',TOOL_FINISHED:'工具返回',CONSULTATION_FINISHED:'会诊意见已交接',CONSULTATION_COMPARISON_INCOMPLETE:'意见对照待人工核对',CANDIDATE_CREATED:'保存候选版本',REVIEW_FINISHED:'评审交接',HUMAN_ACCEPTANCE_REQUIRED:'等待人工采纳',ACCEPTED:'采纳完成',REJECTED:'候选已拒绝',CANCELLED:'任务已取消',EXECUTION_FAILED:'执行中止',RECOVERY_UNKNOWN:'中断后的结果待核对'}
const selectedStatus=computed(()=>selected.value?statusNames[selected.value.state.startsWith('ACCEPT')||['ADOPTED','REJECTED','REJECT_PENDING_SYNC','CANCEL_PENDING_SYNC','CANCEL_SYNC_FAILED','CANCELLED','SUBMISSION_FAILED','ADOPTED_SYNC_FAILED','REJECTED_SYNC_FAILED'].includes(selected.value.state)?selected.value.state:selected.value.runtime?.status??selected.value.state]??selected.value.state:'')
const artifacts=computed(()=>selected.value?.runtime?.artifacts??[]),candidate=computed(()=>artifacts.value.filter(a=>a.kind==='CANDIDATE').at(-1)?.content)
const selectedNode=computed(()=>store.catalog.nodes.find(n=>n.id===selected.value?.nodeId))
const selectedPolicy=computed(()=>reviewPolicyOf(selectedNode.value))
const reviewViews=computed(()=>{
  const run=selected.value
  if(!run)return []
  const policy=selectedPolicy.value
  return artifacts.value
    .filter(item=>item.kind==='REVIEW')
    .map(item=>({
      version:item.version,
      view:reviewResultView(item.content,{mode:run.mode,fixture:run.mode==='FIXTURE',policy}),
    }))
})
const canDecide=computed(()=>store.connection==='server'&&!selected.value?.deletedAt&&selected.value?.state==='SUBMITTED'&&selected.value.runtime?.status==='WAITING_ACCEPTANCE')
const simulationNotice=reviewSimulationLabel()

let timer:ReturnType<typeof setInterval>,polling=false,stopped=false
async function refresh(_manual=false){
  if(polling)return
  polling=true;let baseLoaded=false
  try{
    const [ready,list]=await Promise.all([agentApi<Readiness>('/readiness'),agentApi<AgentRun[]>()])
    if(stopped)return
    baseLoaded=true;readiness.value=ready;runs.value=list
    if(!modeChosen.value){const nextMode=ready.liveModelsEnabled?'LIVE':'FIXTURE';if(mode.value!==nextMode)mode.value=nextMode}
    const id=String(route.query.run??selected.value?.id??'')
    if(id){const detail=await agentApi<AgentRun>('/'+id);if(!stopped&&String(route.query.run??selected.value?.id??'')===id)selected.value=detail}
    error.value=''
  }catch(e){
    if(stopped)return
    const message=e instanceof Error?e.message:'连接失败'
    if(!baseLoaded)readiness.value={...readiness.value,online:false,liveModelsEnabled:false,message:'协作运行服务连接失败，请检查服务后重试。'}
    error.value=message
  }finally{polling=false}
}
async function choose(run:AgentRun){selected.value=run;await router.replace({query:{...route.query,run:run.id}});await refresh(true)}
let consultationContextVersion=0
function applyConsultationDefaults(){
  if(mode.value==='FIXTURE'){
    consultationRoles.value=sanitizeConsultationRoles(recommendedConsultantIds.value,store.catalog,effectiveRole.value)
  }else{
    consultationRoles.value=[]
  }
}
function onModeChange(value:string){modeChosen.value=true;mode.value=value==='LIVE'?'LIVE':'FIXTURE'}
function resetConsultation(){
  consultationContextVersion++
  liveConsultConsent.value=false
  applyConsultationDefaults()
}
function onLiveConsentChange(checked:boolean){
  liveConsultConsent.value=checked
  if(mode.value!=='LIVE')return
  consultationRoles.value=checked?sanitizeConsultationRoles(recommendedConsultantIds.value,store.catalog,effectiveRole.value):[]
}
function clearConsultants(){consultationRoles.value=[]}
function restoreConsultants(){
  if(mode.value==='LIVE'&&!liveConsultConsent.value)return
  consultationRoles.value=sanitizeConsultationRoles(recommendedConsultantIds.value,store.catalog,effectiveRole.value)
}
async function start(){
  if(store.connection!=='server'||!project.value||!node.value)return
  if(mode.value==='LIVE'&&consultationRoles.value.length>0&&!liveConsultConsent.value){error.value='真实模型会诊需要先显式勾选同意，本次未发送请求。';return}
  const startMode=mode.value
  const startContextVersion=consultationContextVersion
  let liveAttempt:LiveConsultationAttempt|undefined
  busy.value=true;error.value=''
  try{
    const assetId=showMedia.value&&mediaAssets.value.some(a=>a.id===mediaAssetId.value)?mediaAssetId.value:''
    const roles=startMode==='LIVE'&&!liveConsultConsent.value?[]:sanitizeConsultationRoles(consultationRoles.value,store.catalog,effectiveRole.value)
    consultationRoles.value=roles
    liveAttempt={mode:startMode,contextVersion:startContextVersion,liveConsult:liveConsultationAttempt(startMode,liveConsultConsent.value,roles)}
    const run=await agentApi<AgentRun>('',{
      id:'run_'+crypto.randomUUID(),
      projectId:project.value.id,
      nodeId:node.value.id,
      mode:startMode,
      consultationRoles:roles,
      ...(assetId?{mediaAssetId:assetId}:{}),
      ...(sendFrames.value&&assetId&&startMode==='LIVE'&&nodeId.value==='N36'?{frameSelection:[{assetId,atMs:Math.round(frameSecond.value*1000)},...(refAssetId.value?[{assetId:refAssetId.value,atMs:Math.round(refSecond.value*1000)}]:[])]}:{}),
    },assetId?AbortSignal.timeout(245000):undefined)
    await choose(run)
    store.toast(startMode==='FIXTURE'?'已创建测试运行：不会调用付费模型':'已创建真实模型运行，将按授权配置调用')
  }catch(e){error.value=(e as Error).message}finally{
    if(shouldClearLiveConsultation(liveAttempt,{mode:mode.value,contextVersion:consultationContextVersion})){
      liveConsultConsent.value=false
      consultationRoles.value=[]
    }
    busy.value=false
  }
}
async function decide(decision:string){
  if(!selected.value||!canDecide.value)return
  busy.value=true
  try{
    await agentApi('/'+selected.value.id+'/decision',{decision})
    if(decision==='ACCEPT'){const refreshed=await store.init();store.toast(refreshed?'候选已保存为草稿，请核对后再标记完成':'候选已保存，但工作区刷新失败；请检查连接后刷新页面',refreshed?'success':'error')}
    await refresh(true)
  }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function control(action:string){
  if(!selected.value)return
  busy.value=true
  try{await agentApi('/'+selected.value.id+'/control',{action});await refresh(true)}catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
function roleName(role:string){return role==='SUPERVISOR'?'主管':role==='REVIEWER'?'独立评审':store.catalog.agents.find(a=>a.id===role)?.name??'系统'}
function reviewVerdictLabel(verdict:string){return verdict==='PASS'?(mediaQualityNodes.slice(0,3).includes(selected.value?.nodeId??'')?'文字草稿通过 · 媒体验收见作品节点':'评审通过'):verdict==='REVISE'?'要求返工':'评审结论待核对'}
watch([projectId,nodeId,effectiveRole,mode],resetConsultation,{immediate:true})
watch([nodeId,projectId,mediaAssetId,mode],()=>{sendFrames.value=false;frameSecond.value=0;refSecond.value=0})
watch(nodeId,()=>{mediaAssetId.value=''})
watch(projectId,()=>{mediaAssetId.value=''})
watch(()=>route.query.run,()=>{refresh()})
onMounted(()=>{refresh(true);timer=setInterval(()=>{if(!document.hidden)refresh()},2500)})
onUnmounted(()=>{stopped=true;clearInterval(timer)})
</script>
<template>
 <div class="page-content agent-runs-page">
  <div class="page-heading">
   <div><span class="eyebrow">真实委派 · 独立评审 · 人工采纳</span><h1>看见团队如何工作</h1><p>每一版候选，都有执行记录和交接依据。</p></div>
   <button class="btn" @click="refresh(true)"><Icon name="RotateCcw" :size="15"/>刷新状态</button>
  </div>
  <div class="run-readiness">
   <span :class="['badge',readiness.online?'success':'warning']">{{readiness.online?'协作运行服务已连接':'运行服务未连接'}}</span>
   <span>LangGraph + Deep Agents</span>
   <span>真实模型：{{readiness.liveModelsEnabled?'已由操作者开启':'关闭'}}</span>
   <RouterLink class="text-link" to="/models">配置全局与专家模型<Icon name="ArrowUpRight" :size="14"/></RouterLink>
  </div>
  <div v-if="!readiness.online" class="info-strip"><Icon name="Info"/>{{readiness.message??'请使用 scripts/start-local.ps1 启动三个本机服务。'}}</div>
  <form class="run-launch" @submit.prevent="start">
   <div class="run-launch-intro">
    <h2>开始一次节点协作</h2>
    <p>{{mode==='FIXTURE'?'测试产物带有标识，只验证执行链路。':'真实调用使用固定模型快照和运行上限，费用以供应商账单为准。'}}</p>
   </div>
   <label class="run-field">作品<select :value="projectId" required @change="onProjectChange(($event.target as HTMLSelectElement).value)"><option value="">选择作品</option><option v-for="p in store.state.projects" :value="p.id" :key="p.id">{{p.title}}{{p.sample?' · 示例':''}}</option></select></label>
   <label class="run-field">节点<select v-model="nodeId"><option v-for="n in store.catalog.nodes" :key="n.id" :value="n.id">{{nodeOptionText(n)}}</option></select></label>
   <label class="run-field">运行模型
    <select aria-label="运行模型" :value="mode" :disabled="busy" @change="onModeChange(($event.target as HTMLSelectElement).value)">
     <option value="LIVE" :disabled="!readiness.liveModelsEnabled">{{readiness.liveModelsEnabled?`真实模型 · ${defaultModelName}`:'真实模型 · 服务端未开启'}}</option>
     <option value="FIXTURE">测试模型 · 不调用真实模型</option>
    </select>
    <small v-if="mode==='LIVE'">默认使用已配置的全局模型，可在模型中心调整。</small>
    <small v-else>只验证协作流程，不调用真实模型。</small>
   </label>
   <button class="btn primary run-launch-submit" :disabled="busy||!project||!readiness.online||!!reasons.length||liveConsultBlocked||(mode==='LIVE'&&!readiness.liveModelsEnabled)"><Icon name="Play" :size="15"/>{{mode==='FIXTURE'?'启动测试协作':'启动模型协作'}}</button>
   <div v-if="reasons.length" class="run-blocking" role="status">
    <span class="run-blocking-text"><Icon name="AlertCircle" :size="16"/><span>{{reasons.join('；')}}</span></span>
    <span v-if="(executableNodeId&&executableNodeId!==nodeId)||(missingDependencyId&&project)" class="run-blocking-actions">
     <button v-if="executableNodeId&&executableNodeId!==nodeId" type="button" class="btn" @click="nodeId=executableNodeId">改选 {{executableNodeId}} {{executableNodeName}}</button>
     <RouterLink v-if="missingDependencyId&&project" :to="'/projects/'+project.id+'?node='+missingDependencyId" class="btn">去处理 {{missingDependencyId}} {{missingDependencyName}}<Icon name="ArrowUpRight" :size="14"/></RouterLink>
    </span>
   </div>
   <p v-else-if="!project" class="run-launch-note">先选择作品，将自动定位当前可执行节点；其他节点会标明前置条件。</p>
   <label v-if="showMedia&&mediaAssets.length" class="run-media-field">送审原件（可选）<select v-model="mediaAssetId" :disabled="busy"><option value="">只审文字材料</option><option v-for="a in mediaAssets" :key="a.id" :value="a.id">{{a.name}}</option></select><small>本机测量绑定原件校验值。画面专家可另选实图送审，人工签收在作品节点完成。</small></label>
   <fieldset v-if="nodeId==='N36'&&mode==='LIVE'&&mediaAssetId" class="run-frame-fieldset">
    <legend>实图送审</legend>
    <label><input type="checkbox" v-model="sendFrames">将选定帧发送给已授权的视觉模型</label>
    <template v-if="sendFrames">
     <label>原件位置（秒，图片填 0）<input type="number" min="0" step=".001" v-model.number="frameSecond"></label>
     <label>对照素材<select v-model="refAssetId"><option value="">只送一帧</option><option v-for="a in visualFiles" :key="a.id" :value="a.id">{{a.name}}</option></select></label>
     <label v-if="refAssetId">对照位置（秒）<input type="number" min="0" step=".001" v-model.number="refSecond"></label>
    </template>
   </fieldset>
   <div v-if="mode==='LIVE'" class="live-consult-consent">
    <label><input type="checkbox" :checked="liveConsultConsent" :disabled="busy" @change="onLiveConsentChange(($event.target as HTMLInputElement).checked)"> 同意会诊（真实模型可能产生额外费用，仅本次有效）</label>
    <p role="status">勾选后按节点策略预选推荐会诊专家；不勾选则只运行主管、主责专家与评审。发送后或切换作品、节点、运行模型都会清空本次同意。</p>
   </div>
   <details class="run-advanced">
    <summary><span>高级选项 · 会诊专家</span><small>{{consultationRoles.length?`已选 ${consultationRoles.length} 位`:'不启用会诊'}}{{recommendedConsultantIds.length?` · 策略推荐 ${recommendedConsultantIds.length} 位`:''}}</small></summary>
    <div class="consultation-options">
     <fieldset>
      <legend>会诊专家（{{consultationRoles.length}} / 6）</legend>
      <div v-if="consultantPlan.policy" class="consultation-policy">
       <div class="consultation-policy-head">
        <span :class="['badge',consultantPlan.risk==='HIGH'?'warning':'neutral']">{{consultantPlan.riskLabel}}</span>
        <span>当前节点评审策略推荐 {{recommendedConsultantIds.length}} 位会诊专家（标准风险 1 人、高风险 2 人）；已排除工作流覆盖后的主责、重复或无效角色。</span>
       </div>
       <ul v-if="consultantPlan.rows.length" class="consultation-reasons">
        <li v-for="(item,index) in consultantPlan.rows" :key="index">
         <b>{{item.roleName}}</b>
         <span :class="['badge',item.recommended?'success':'neutral']">{{item.recommended?'推荐':'已过滤'}}</span>
         <span class="consultation-reason">{{item.reason}}</span>
         <small>{{item.detail}}</small>
        </li>
       </ul>
      </div>
      <p v-else class="consultation-legacy-note">当前节点没有 reviewPolicy（兼容历史目录或旧作品）：保留手动选择会诊专家，不自动预选。</p>
      <p v-if="mode==='LIVE'&&!liveConsultConsent" class="consultation-legacy-note">真实模型会诊需先勾选上方「同意会诊」，也可直接启动仅运行主管、主责专家与评审。</p>
      <p v-else-if="mode!=='LIVE'" class="consultation-mode-note">测试模型按节点评审策略自动预选会诊，仅验证链路，不调用付费服务；可手动增减、清空或恢复推荐。</p>
      <div class="consultant-grid">
       <div v-for="a in availableConsultants" :key="a.id" class="consultant-option">
        <label>
         <input v-model="consultationRoles" type="checkbox" :value="a.id" :disabled="busy||consultantsLocked||(consultationRoles.length>=6&&!consultationRoles.includes(a.id))">
         <span>{{a.name}}</span>
        </label>
        <em v-if="recommendedConsultantIds.includes(a.id)" class="consultant-recommended-tag">策略推荐</em>
       </div>
      </div>
      <div class="consultation-actions">
       <button type="button" class="btn" :disabled="busy||!consultationRoles.length" @click="clearConsultants">清空</button>
       <button type="button" class="btn" :disabled="busy||!recommendedConsultantIds.length||(mode==='LIVE'&&!liveConsultConsent)" :title="consultantPlan.policy?(mode==='LIVE'&&!liveConsultConsent?'真实模型请先勾选同意会诊':'恢复当前节点评审策略推荐'):'当前节点未配置评审策略'" @click="restoreConsultants">恢复推荐</button>
      </div>
     </fieldset>
     <p>可选，最多六位，按勾选顺序串行执行，各自继承角色模型。共享调用次数和时间上限，人数增加或返工可能耗尽预算并产生额外费用。<template v-if="mode==='LIVE'"> 本次请求只在点击启动按钮后发送。</template></p>
    </div>
   </details>
   <p v-if="!reasons.length&&node" class="run-launch-note">{{effectiveRoleName}}负责交付；主管、专家、评审分别运行。模型配置在任务开始时固定。<template v-if="project?.workflow"> 工作流「{{project.workflow.name}}」v{{project.workflow.version}}<template v-if="workflowOverride.role">指定角色 {{effectiveRoleName}}</template><template v-if="workflowOverride.modelId">，指定模型 {{workflowModelLabel}}（{{workflowOverride.modelId}}）</template>。</template></p>
  </form>
  <div v-if="readiness.online&&currentProfile?.availableTools" class="info-strip"><Icon name="Info"/><span>当前{{mode==='LIVE'?'真实':'测试'}}模式可用工具：{{availableTools.length?availableTools.join('、'):'当前模式未启用'}}。<template v-if="unavailableTools.length"> 已声明但当前不可用：{{unavailableTools.join('、')}}。</template>实际来源及服务仍需调用时核验。</span></div>
  <div v-if="error" role="alert" class="run-error">{{error}}</div>
  <div class="run-layout">
   <section class="run-inbox">
    <div class="section-heading"><h2>运行记录</h2><button class="text-link" @click="deleted=!deleted">{{deleted?'返回运行列表':'已删除'}}</button></div>
    <button v-for="r in filtered" :key="r.id" :class="['run-card',{selected:selected?.id===r.id}]" :aria-pressed="selected?.id===r.id" @click="choose(r)">
     <div><b>{{r.nodeId}} · {{store.catalog.nodes.find(n=>n.id===r.nodeId)?.name}}</b><span class="badge neutral">{{r.mode==='FIXTURE'?'测试模型':'真实模型'}}</span></div>
     <p>{{store.state.projects.find(p=>p.id===r.projectId)?.title}}</p>
     <small>{{new Date(r.createdAt).toLocaleString('zh-CN')}}</small>
     <span v-if="selected?.id===r.id" class="run-card-state">{{selectedStatus}}</span>
    </button>
    <div v-if="!filtered.length" class="empty-state"><Icon name="GitBranch" :size="32"/><h3>{{deleted?'没有已删除运行':'等待第一条协作记录'}}</h3><p>选择作品与可执行节点，启动一次测试。</p></div>
   </section>
   <section v-if="selected" class="run-detail">
    <p v-if="mediaQualityNodes.slice(0,3).includes(selected.nodeId)" role="status">{{selected.mediaEvidence?'已测量送审原件，人工签收记录见作品节点。':'本次没有送审原件，仅评审文字草稿。'}}</p>
    <div class="run-detail-heading">
     <div><small>{{selected.nodeId}} · {{selected.mediaEvidence&&['N28','N36','N37'].includes(selected.nodeId)?'原件质检意见（文字草稿）':selected.executionMode==='PLAN_ONLY'?'制作方案，尚未执行外部工具':'文字候选'}}</small><h2>{{selectedStatus}}</h2></div>
     <div class="heading-actions">
      <button v-if="selected.deletedAt" class="btn" @click="control('RESTORE')">恢复记录</button>
      <template v-else>
       <button v-if="['SUBMISSION_FAILED','ADOPTED_SYNC_FAILED','REJECTED_SYNC_FAILED','CANCEL_SYNC_FAILED'].includes(selected.state)" class="btn" :disabled="busy" @click="control('RETRY')">{{selected.state==='CANCEL_SYNC_FAILED'?'重试取消':'重试投递'}}</button>
       <button v-if="selected.state==='SUBMISSION_FAILED'||(['PENDING_SUBMISSION','SUBMITTED'].includes(selected.state)&&(!selected.runtime||['QUEUED','RUNNING','WAITING_ACCEPTANCE'].includes(selected.runtime.status)))" class="btn" :disabled="busy" @click="control('CANCEL')">取消运行</button>
       <button class="icon-btn danger-text" aria-label="删除运行记录" :disabled="busy||['SUBMISSION_FAILED','CANCEL_PENDING_SYNC','CANCEL_SYNC_FAILED'].includes(selected.state)" @click="control('DELETE')"><Icon name="Trash2" :size="16"/></button>
      </template>
     </div>
    </div>
    <p v-if="selected.runtimeMessage" class="run-error">{{selected.runtimeMessage}}</p>
    <p v-if="selected.runtime?.error" class="run-error">{{selected.runtime.error}}</p>
    <p v-if="selected.dispatchError" class="run-error">最近投递失败：{{selected.dispatchError}}（已尝试 {{selected.dispatchAttempts??0}} 次，可重试投递）</p>
    <p v-if="selected.state==='SUBMISSION_FAILED'" class="run-error">请求可能已经到达远端；取消需要确认远端状态。</p>
    <div class="run-contract"><span>{{selected.mode==='FIXTURE'?'测试模型 · 0 次外部模型调用':'真实模型 · 费用以供应商账单为准'}}</span><span>上限 {{selected.limits.maxModelCalls}} 次推理{{selected.limits.maxSeconds?` · ${selected.limits.maxSeconds} 秒`:''}} · {{selected.limits.maxReworks}} 次返工</span><span>输入快照 {{selected.id.slice(-8)}}</span></div>
    <p v-if="selected.consultationRoles?.length" class="run-consultants">会诊：{{selected.consultationRoles.map(roleName).join('、')}}</p>
    <details v-if="selected.mediaEvidence" class="run-model-snapshot"><summary>查看原件测量证据</summary><MediaQualityEvidence :report="selected.mediaEvidence"/></details>
    <details class="run-model-snapshot">
     <summary>查看模型配置快照</summary>
     <p v-for="(model,key) in selected.models" :key="key">{{key==='worker'?'专家':key==='supervisor'?'主管':key==='reviewer'?'评审':key.startsWith('consultant_')?'会诊 · '+roleName(key.slice(11)):key}}：{{model.name??'未配置'}}{{selected.mode==='FIXTURE'?'（本次实际使用测试模型）':''}}</p>
    </details>
    <div v-if="candidate" class="candidate-panel">
     <div class="section-heading"><h3>第 {{candidate.version}} 版候选</h3><span class="badge warning">{{candidate.fixture?'测试产物 · 请勿发布':'待核对'}}</span></div>
     <pre>{{candidate.body}}</pre>
     <details>
      <summary>结构化交付、来源与不确定性</summary>
      <pre>{{JSON.stringify(candidate.fields,null,2)}}</pre>
      <div v-if="candidate.sources?.length" class="candidate-sources"><b>来源</b><ul><li v-for="source in candidate.sources" :key="source">{{source}}</li></ul></div>
      <p v-for="u in candidate.uncertainties" :key="u">{{u}}</p>
     </details>
     <details v-if="candidate.consultations?.length">
      <summary>查看会诊意见</summary>
      <div v-for="opinion in candidate.consultations" :key="opinion.role">
       <h4>{{roleName(opinion.role)}}</h4>
       <pre>{{opinion.analysis}}</pre>
       <p v-for="source in opinion.sources" :key="source">来源：{{source}}</p>
       <p v-for="uncertainty in opinion.uncertainties" :key="uncertainty">待核实：{{uncertainty}}</p>
      </div>
     </details>
     <details v-if="candidate.consultationComparison">
      <summary>查看会诊意见对照</summary>
      <p>{{candidate.consultationComparison.summary}}</p>
      <p>{{candidate.consultationComparison.notice}}</p>
      <p v-if="candidate.consultationComparison.status!=='NEEDS_REVIEW'&&!candidate.consultationComparison.differences.length">未列出分歧；请结合原始意见核对。</p>
      <div v-for="(difference,index) in candidate.consultationComparison.differences" :key="index">
       <h4>{{difference.topic}}</h4>
       <p v-for="position in difference.positions" :key="position.role"><b>{{roleName(position.role)}}：</b>「{{position.quote}}」<small> · 原意见 {{position.opinionHash.slice(0,12)}}</small></p>
      </div>
     </details>
     <div class="candidate-review" v-for="(review,reviewIndex) in reviewViews" :key="review.version+'-'+reviewIndex">
      <div class="review-head">
       <span :class="['badge',review.view.verdict==='PASS'?'success':'warning']">第 {{review.version}} 版 {{reviewVerdictLabel(review.view.verdict)}}</span>
       <span v-if="review.view.simulated" class="badge warning">模拟结果 · 测试模型</span>
       <span v-if="!review.view.hasCheckResults" class="badge neutral">历史评审 · 无逐项检查</span>
      </div>
      <p v-if="review.view.summary" class="review-summary">{{review.view.summary}}</p>
      <ul v-if="review.view.issues.length" class="review-issues"><li v-for="issue in review.view.issues" :key="issue">{{issue}}</li></ul>
      <p v-if="review.view.simulated" class="review-sim-note">{{simulationNotice}}；本次逐项结果均为模拟，不代表真实领域质量验收。</p>
      <p v-if="review.view.message" class="review-legacy-note">{{review.view.message}}</p>
      <div v-if="review.view.checkResults.length" class="review-checks">
       <h4>逐项检查结果（{{review.view.checkResults.length}}）</h4>
       <ol class="review-check-list">
        <li v-for="item in review.view.checkResults" :key="item.index" :class="'check-'+item.status.toLowerCase()">
         <div class="review-check-head">
          <span class="review-check-index">#{{item.index}}</span>
          <span :class="['badge',reviewCheckStatusTone(item.status)]">{{reviewCheckStatusLabel(item.status)}}</span>
          <span v-if="review.view.simulated" class="badge neutral">模拟</span>
          <b v-if="item.criterion">{{item.criterion}}</b>
         </div>
         <p><b>证据：</b>{{item.evidence||'未提供证据'}}<span v-if="item.evidenceMissing" class="review-missing">（证据缺失）</span></p>
         <p v-if="item.action"><b>返工动作：</b>{{item.action}}</p>
         <p v-else-if="item.status==='REVISE'" class="review-missing">未提供返工动作，请人工核对。</p>
        </li>
       </ol>
      </div>
      <div v-if="review.view.missingChecks.length" class="review-missing-checks">
       <h4>未返回逐项结果的策略检查项（按未核验处理）</h4>
       <ul>
        <li v-for="item in review.view.missingChecks" :key="item.index"><span>#{{item.index}} {{item.criterion}}</span><span class="badge neutral">未核验</span></li>
       </ul>
      </div>
     </div>
     <div v-if="canDecide" class="candidate-actions">
      <p>采纳会写入节点草稿。核对真实事实与文件后，在作品中标记完成。</p>
      <button class="btn" :disabled="busy" @click="decide('REJECT')">拒绝候选</button>
      <button class="btn primary" :disabled="busy" @click="decide('ACCEPT')">采纳为草稿<Icon name="ArrowRight" :size="14"/></button>
     </div>
     <RouterLink :to="'/projects/'+selected.projectId+'?node='+selected.nodeId" class="text-link">打开对应作品节点<Icon name="ArrowUpRight" :size="14"/></RouterLink>
    </div>
    <div class="run-timeline">
     <h3>执行与交接记录</h3>
     <ol>
      <li v-for="e in selected.events" :key="e.seq" :class="{handoff:['AGENT_STARTED','REVIEW_FINISHED','TOOL_STARTED'].includes(e.kind)}">
       <span class="timeline-dot"/><div><b>{{eventNames[e.kind]??e.kind}}</b><small>{{roleName(e.role)}} · {{new Date(e.at).toLocaleTimeString('zh-CN')}}</small><p v-if="e.data.tool">{{e.data.tool}}{{e.data.delegate?' → '+roleName(String(e.data.delegate)):''}}</p><p v-if="e.data.verdict">{{e.data.verdict==='REVISE'?'退回专家返工':'通过，交给人工采纳'}}</p><p v-if="e.data.profileHash">专家配置已固定 · {{String(e.data.profileHash).slice(0,12)}}</p></div><code>#{{e.seq}}</code>
      </li>
     </ol>
     <p v-if="!selected.events?.length" class="muted">任务意图已保存，等待运行服务接收。</p>
    </div>
   </section>
   <section v-else class="run-detail run-empty"><Icon name="Workflow" :size="42"/><h2>每一步协作，都有迹可循</h2><p>左侧选择运行，查看主管委派、专家工具调用、评审返工和候选版本。</p><a class="text-link" href="/guides/agent-runtime.md" target="_blank" rel="noopener">查看实现与能力边界<Icon name="ArrowUpRight" :size="14"/></a></section>
  </div>
 </div>
</template>

<style scoped>
.agent-runs-page{--r-ink:var(--ink,#18213D);--r-muted:var(--muted,#596781);--r-line:var(--line,#DFE5F0);--r-accent:var(--accent,#5146E5);--r-soft:var(--soft,#EEEDFF);min-width:0;max-width:100%;padding-bottom:28px;color:var(--r-ink)}
.agent-runs-page .page-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:14px 24px;flex-wrap:wrap;min-width:0;margin-bottom:14px}
.agent-runs-page .page-heading>div{flex:1 1 320px;min-width:0}
.agent-runs-page .eyebrow{display:inline-block;margin-bottom:5px;font-size:12px;font-weight:600;line-height:1.5;letter-spacing:.05em;color:#6D66C9}
.agent-runs-page .page-heading h1{margin:0;font-size:26px;font-weight:650;line-height:1.3;letter-spacing:-.02em;color:var(--r-ink);overflow-wrap:anywhere}
.agent-runs-page .page-heading p{margin:6px 0 0;font-size:14px;line-height:1.65;color:var(--r-muted);overflow-wrap:anywhere}
.agent-runs-page .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;padding:0 15px;border:1px solid var(--r-line);border-radius:10px;background:#fff;color:#34405A;font:inherit;font-size:14px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.agent-runs-page .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.agent-runs-page .btn.primary{border-color:var(--r-accent);background:var(--r-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.agent-runs-page .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.agent-runs-page .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.agent-runs-page .btn:focus-visible{outline:2px solid var(--r-accent);outline-offset:2px}
.agent-runs-page .btn.danger-text{border-color:#F0D2C8;color:#963A29}
.agent-runs-page .btn.danger-text:hover:not(:disabled){border-color:#E4B6A8;background:#FDF3EF}
.agent-runs-page .text-link{display:inline-flex;align-items:center;gap:5px;padding:2px 0;border:0;border-radius:5px;background:transparent;color:var(--r-accent);font:inherit;font-size:13px;font-weight:600;line-height:1.5;text-decoration:none;cursor:pointer}
.agent-runs-page .text-link:hover{text-decoration:underline}
.agent-runs-page .text-link:focus-visible{outline:2px solid var(--r-accent);outline-offset:2px}
.run-readiness{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;min-width:0;margin:0 0 14px;padding:10px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#fff;color:var(--r-muted);font-size:13px;line-height:1.6}
.run-readiness .badge{flex:none;padding:3px 8px;border-radius:6px;font-size:12px;line-height:1.45}
.run-readiness .text-link{margin-left:auto}
.agent-runs-page .info-strip{display:flex;align-items:flex-start;gap:9px;flex-wrap:wrap;min-width:0;margin:0 0 14px;padding:11px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#fff;color:var(--r-muted);font-size:13px;line-height:1.65}
.agent-runs-page .info-strip>svg{width:18px;height:18px;margin-top:2px;flex:none;color:var(--r-accent)}
form.run-launch{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) auto;gap:14px;align-items:end;min-width:0;margin:0 0 14px;padding:20px 22px;border:1px solid var(--r-line);border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.run-launch-intro{grid-column:1/-1;min-width:0;margin-bottom:2px}
.run-launch h2{margin:0 0 4px;font-size:18px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--r-ink)}
.run-launch p{margin:0;color:var(--r-muted);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.run-launch label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.run-launch label>small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.65;color:var(--r-muted);overflow-wrap:anywhere}
.run-launch select,.run-launch input[type=number]{display:block;width:100%;min-width:0;max-width:100%;min-height:42px;margin:0;padding:9px 12px;border:1px solid var(--r-line);border-radius:10px;background:#fff;color:var(--r-ink);font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.run-launch select:focus-visible,.run-launch input[type=number]:focus-visible{outline:none;border-color:var(--r-accent);box-shadow:0 0 0 3px rgba(81,70,229,.15)}
.run-launch select:disabled,.run-launch input[type=number]:disabled{background:#F4F6FA;color:#8A93A7;cursor:not-allowed}
.run-launch-submit{align-self:end;min-height:42px;padding:0 17px}
.run-launch .run-media-field{grid-column:1/-1;max-width:480px}
.run-frame-fieldset{grid-column:1/-1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 12px;align-items:end;min-width:0;margin:0;padding:12px 14px;border:1px solid #F0DCC0;border-radius:11px;background:#FFF9EF}
.run-frame-fieldset legend{padding:0 6px;margin:0;font-size:13px;font-weight:650;line-height:1.45;color:#6E4B1E}
.run-frame-fieldset label{font-size:14px;font-weight:600;color:#5C4A2E}
.run-frame-fieldset label:first-of-type{grid-column:1/-1}
.run-frame-fieldset label:has(input[type=checkbox]){flex-direction:row;align-items:flex-start;gap:8px;font-weight:500;line-height:1.6}
.run-frame-fieldset input[type=checkbox]{width:17px;height:17px;min-height:17px;margin:2px 0 0;flex:none;accent-color:var(--r-accent)}
.run-blocking{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;min-width:0;margin:0;padding:11px 13px;border:1px solid #F0DCC0;border-radius:10px;background:#FFF9EF;color:#6E4B1E;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.run-blocking-text{display:flex;align-items:flex-start;gap:8px;flex:1 1 240px;min-width:0}
.run-blocking-text>svg{width:17px;height:17px;margin-top:2px;flex:none;color:#C9822D}
.run-blocking-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.run-blocking .btn{min-height:34px;padding:0 11px;border-color:#E6CFA9;background:#fff;color:#6E4B1E;font-size:13px}
.run-blocking .btn:hover:not(:disabled){border-color:#D9B981;background:#FFFDF8}
.run-launch-note{grid-column:1/-1;margin:0;color:#5B6780;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.run-advanced{grid-column:1/-1;min-width:0;margin-top:2px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.run-advanced>summary{display:flex;align-items:center;justify-content:space-between;gap:8px 14px;flex-wrap:wrap;padding:12px 14px;font-size:14px;font-weight:650;line-height:1.45;color:#33405B;cursor:pointer}
.run-advanced>summary:focus-visible{outline:2px solid var(--r-accent);outline-offset:-2px;border-radius:11px}
.run-advanced>summary small{font-size:12.5px;font-weight:500;line-height:1.5;color:#6B7790;overflow-wrap:anywhere}
.run-advanced[open]>summary{border-bottom:1px solid #E6EAF3}
.consultation-options{grid-column:1/-1;display:flex;flex-direction:column;gap:12px;min-width:0;margin-top:2px;padding:16px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.run-advanced .consultation-options{margin:0;padding:14px;border:0;border-radius:0;background:transparent}
.consultation-options fieldset{display:flex;flex-direction:column;gap:10px;min-width:0;margin:0;padding:0;border:0}
.consultation-options legend{padding:0;margin:0 0 2px;font-size:14px;font-weight:650;line-height:1.45;color:var(--r-ink)}
.consultation-policy{min-width:0;padding:12px 14px;border:1px solid var(--r-line);border-radius:11px;background:#fff}
.consultation-policy-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;line-height:1.65;color:#4F5C75}
.consultation-policy-head .badge{flex:none;padding:3px 8px;border-radius:6px;font-size:12px;line-height:1.45}
.consultation-reasons{display:grid;gap:6px;margin:9px 0 0;padding:0;list-style:none;min-width:0}
.consultation-reasons li{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;min-width:0;padding:8px 10px;border:1px solid #E8ECF4;border-radius:9px;background:#F8F9FC;color:#4D5A72;font-size:12.5px;line-height:1.6}
.consultation-reasons b{font-weight:650;color:#33405B}
.consultation-reasons .badge{flex:none;padding:2px 7px;border-radius:6px;font-size:12px;line-height:1.45}
.consultation-reason{min-width:0;overflow-wrap:anywhere}
.consultation-reasons small{font-size:12px;line-height:1.6;color:#6E7A91;overflow-wrap:anywhere}
.consultation-legacy-note,.consultation-mode-note{margin:0;padding:10px 12px;border:1px solid #E6EAF3;border-radius:10px;background:#fff;color:#586580;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.consultation-options>p{margin:0;color:#69758C;font-size:12.5px;line-height:1.7;overflow-wrap:anywhere}
.live-consult-consent{grid-column:1/-1;min-width:0;padding:12px 14px;border:1px solid #F0DCC0;border-radius:11px;background:#FFF9EF}
.live-consult-consent label{display:flex;align-items:flex-start;gap:9px;font-size:13.5px;font-weight:600;line-height:1.65;color:#6E4B1E;cursor:pointer}
.live-consult-consent input{width:17px;height:17px;min-height:17px;margin:2px 0 0;flex:none;accent-color:var(--r-accent)}
.live-consult-consent p{margin:7px 0 0;color:#7A5F34;font-size:12.5px;line-height:1.65;overflow-wrap:anywhere}
.consultant-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,190px),1fr));gap:8px;margin-top:2px;min-width:0}
.consultant-option{position:relative;display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;padding:0 9px 0 0;border:1px solid var(--r-line);border-radius:10px;background:#fff;transition:border-color .15s,background .15s,box-shadow .15s}
.consultant-option:has(input:checked){border-color:#C5BFF6;background:#F5F4FF;box-shadow:0 2px 8px rgba(81,70,229,.08)}
.consultant-option:has(input:disabled){background:#F4F6FA;opacity:.72}
.consultation-options .consultant-grid label{display:flex;flex:1;align-items:center;gap:8px;min-width:0;min-height:42px;margin:0;padding:8px 4px 8px 10px;font-size:13px;font-weight:500;line-height:1.45;color:#34405A;cursor:pointer}
.consultant-option label:has(input:disabled){cursor:not-allowed}
.consultation-options .consultant-grid input[type=checkbox]{width:17px;height:17px;min-height:17px;margin:0;flex:none;accent-color:var(--r-accent)}
.consultation-options .consultant-grid label span{min-width:0;overflow-wrap:anywhere}
.consultant-recommended-tag{flex:none;padding:2px 7px;border-radius:6px;background:#E8F6F0;color:#1F6B56;font-size:12px;font-weight:600;font-style:normal;line-height:1.45;white-space:nowrap}
.consultation-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}
.consultation-actions .btn{min-height:36px;padding:0 12px;font-size:13px}
.run-consultants{display:block;min-width:0;margin:10px 0 0;padding:9px 11px;border:1px solid #E6EAF3;border-radius:10px;background:#F8F9FC;color:#47546E;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.run-model-snapshot{margin-top:10px;padding:0 12px;border:1px solid #E6EAF3;border-radius:10px;background:#fff;color:#4F5C75;font-size:13px;line-height:1.65}
.run-model-snapshot summary{padding:10px 0;font-size:13px;font-weight:600;color:#34405A;cursor:pointer}
.run-model-snapshot summary:focus-visible{outline:2px solid var(--r-accent);outline-offset:2px;border-radius:5px}
.run-model-snapshot p{margin:0 0 8px;font-size:12.5px;line-height:1.65;color:#55627B;overflow-wrap:anywhere}
.run-model-snapshot[open]{padding-bottom:4px}
.run-error{margin:12px 0;padding:12px 14px;border:1px solid #F4D4CB;border-radius:11px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.run-layout{display:grid;grid-template-columns:minmax(0,300px) minmax(0,1fr);gap:20px;align-items:start;min-width:0}
.run-inbox{min-width:0;max-width:100%}
.run-inbox .section-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 12px}
.run-inbox .section-heading h2{margin:0;font-size:17px;font-weight:650;line-height:1.4;color:var(--r-ink)}
.run-card{display:block;width:100%;min-width:0;margin:0 0 10px;padding:14px;border:1px solid var(--r-line);border-radius:12px;background:#fff;color:var(--r-ink);text-align:left;cursor:pointer;box-sizing:border-box;box-shadow:0 1px 2px rgba(24,33,61,.03);transition:border-color .15s,background .15s,box-shadow .15s,transform .15s}
.run-card:hover{border-color:#C7C2F6;box-shadow:0 6px 16px rgba(24,33,61,.07);transform:translateY(-1px)}
.run-card:focus-visible{outline:2px solid var(--r-accent);outline-offset:2px}
.run-card.selected{border-color:#B5AEF4;background:#F6F5FF;box-shadow:0 5px 16px rgba(81,70,229,.12)}
.run-card>div{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.run-card b{min-width:0;font-size:14px;font-weight:650;line-height:1.45;color:var(--r-ink);overflow-wrap:anywhere}
.run-card .badge{flex:none;padding:2px 7px;border-radius:6px;font-size:12px;line-height:1.45}
.run-card p{margin:7px 0 4px;color:var(--r-muted);font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.run-card small{display:block;color:#7D889E;font-size:12px;line-height:1.55;font-variant-numeric:tabular-nums}
.run-card-state{display:flex;align-items:center;gap:6px;margin-top:9px;padding-top:9px;border-top:1px solid #E5E1FB;color:#433BA8;font-size:13px;font-weight:600;line-height:1.4}
.run-card-state::before{content:"";width:7px;height:7px;flex:none;border-radius:50%;background:var(--r-accent)}
.run-inbox .empty-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:210px;padding:26px 16px;border:1px dashed #CFD7E7;border-radius:12px;background:#F8F9FC;color:var(--r-muted);text-align:center}
.run-inbox .empty-state>svg{width:44px;height:44px;padding:11px;box-sizing:border-box;border-radius:12px;background:var(--r-soft);color:var(--r-accent)}
.run-inbox .empty-state h3{margin:4px 0 0;font-size:16px;font-weight:650;line-height:1.45;color:var(--r-ink)}
.run-inbox .empty-state p{margin:0;font-size:13px;line-height:1.65;color:var(--r-muted)}
.run-detail{min-width:0;max-width:100%;padding:20px 22px 24px;border:1px solid var(--r-line);border-radius:14px;background:#fff;color:var(--r-ink);box-shadow:0 1px 2px rgba(24,33,61,.04)}
.run-detail>p[role=status]{margin:0 0 12px;padding:10px 12px;border:1px solid #E6EAF3;border-radius:10px;background:#F8F9FC;color:#4F5C75;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.run-detail-heading{display:flex;align-items:center;justify-content:space-between;gap:14px 16px;flex-wrap:wrap;min-width:0;margin:0 0 14px;padding:17px 18px;border-radius:12px;background:#18213D;color:#fff}
.run-detail-heading>div:first-child{flex:1 1 220px;min-width:0}
.run-detail-heading small{display:block;font-size:12px;line-height:1.5;color:#B8C3DF;overflow-wrap:anywhere}
.run-detail-heading h2{margin:4px 0 0;font-size:24px;font-weight:650;line-height:1.3;letter-spacing:-.01em;color:#fff;overflow-wrap:anywhere}
.run-detail-heading .heading-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;min-width:0}
.run-detail-heading .btn{min-height:38px;padding:0 13px;border-color:rgba(255,255,255,.24);background:rgba(255,255,255,.08);color:#F2F5FF;font-size:13px;font-weight:600}
.run-detail-heading .btn:hover:not(:disabled){border-color:rgba(255,255,255,.4);background:rgba(255,255,255,.16)}
.run-detail-heading .btn:disabled{opacity:.42;cursor:not-allowed}
.run-detail-heading .icon-btn{display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;padding:0;border:1px solid rgba(255,255,255,.2);border-radius:10px;background:rgba(255,255,255,.07);color:#FFC4B8;cursor:pointer;transition:background .15s,border-color .15s}
.run-detail-heading .icon-btn:hover:not(:disabled){border-color:rgba(255,163,144,.6);background:rgba(163,58,41,.3);color:#fff}
.run-detail-heading .icon-btn:disabled{opacity:.42;cursor:not-allowed}
.run-detail-heading .btn:focus-visible,.run-detail-heading .icon-btn:focus-visible{outline:2px solid #B9B4FF;outline-offset:2px}
.run-contract{display:flex;flex-wrap:wrap;gap:6px 8px;margin:12px 0 0;padding:0;color:#5B6780;font-size:12px;line-height:1.6}
.run-contract span{display:inline-flex;align-items:center;max-width:100%;padding:4px 9px;border:1px solid #E6EAF3;border-radius:7px;background:#F8F9FC;overflow-wrap:anywhere}
.candidate-panel{min-width:0;margin-top:18px;padding-top:18px;border-top:1px solid var(--r-line)}
.candidate-panel .section-heading{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:0 0 12px}
.candidate-panel .section-heading h3,.candidate-panel h3{margin:0;font-size:17px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--r-ink)}
.candidate-panel .section-heading .badge{padding:3px 8px;border-radius:6px;font-size:12px;line-height:1.45}
.candidate-panel>pre{margin:0;padding:16px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC;color:#2E3B55;font-family:inherit;font-size:14px;line-height:1.85;white-space:pre-wrap;overflow-wrap:anywhere;overflow-x:auto}
.candidate-panel details{min-width:0;margin-top:10px;overflow:hidden;border:1px solid #E6EAF3;border-radius:11px;background:#fff}
.candidate-panel details summary{padding:11px 13px;background:#FAFBFE;color:#39465F;font-size:13px;font-weight:600;line-height:1.5;cursor:pointer;overflow-wrap:anywhere}
.candidate-panel details summary:focus-visible{outline:2px solid var(--r-accent);outline-offset:-2px}
.candidate-panel details[open] summary{border-bottom:1px solid #EEF1F6}
.candidate-panel details>pre{margin:0;padding:12px 13px;overflow:auto;background:#F8F9FC;color:#46536C;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}
.candidate-panel details>p{margin:10px 13px;font-size:13px;line-height:1.7;color:#55627B;overflow-wrap:anywhere}
.candidate-panel details>div:not(.candidate-sources){min-width:0;margin:10px 13px}
.candidate-panel details>div:not(.candidate-sources)>div{margin:0 0 10px;min-width:0}
.candidate-panel details h4{margin:8px 0 4px;font-size:13px;font-weight:650;line-height:1.5;color:#33405B;overflow-wrap:anywhere}
.candidate-panel details div p{margin:0 0 6px;font-size:13px;line-height:1.7;color:#55627B;overflow-wrap:anywhere}
.candidate-panel details div pre{margin:6px 0 8px;padding:10px 11px;border-radius:8px;background:#F8F9FC;color:#46536C;font-family:inherit;font-size:13px;line-height:1.7;white-space:pre-wrap;overflow-wrap:anywhere}
.candidate-panel .candidate-sources{margin:10px 13px;padding:0;font-size:13px;line-height:1.7;color:#55627B;overflow-wrap:anywhere}
.candidate-panel .candidate-sources b{color:#33405B}
.candidate-panel .candidate-sources ul{margin:5px 0 0 18px;padding:0}
.candidate-panel .candidate-sources li{margin:3px 0}
.candidate-review{min-width:0;margin:12px 0 0;padding:14px 15px;border:1px solid var(--r-line);border-radius:12px;background:#FBFCFE}
.candidate-review+.candidate-review{margin-top:10px}
.review-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.review-head .badge{flex:none;padding:3px 8px;border-radius:6px;font-size:12px;line-height:1.45}
.review-summary{margin:9px 0 0;font-size:13.5px;line-height:1.7;color:#3F4C65;overflow-wrap:anywhere}
.review-issues{margin:7px 0 0;padding-left:19px;font-size:13px;line-height:1.7;color:#85551F;overflow-wrap:anywhere}
.review-sim-note{margin:9px 0 0;padding:9px 11px;border:1px solid #F0DCC0;border-radius:9px;background:#FFF8ED;color:#85551F;font-size:12.5px;line-height:1.65;overflow-wrap:anywhere}
.review-legacy-note{margin:9px 0 0;padding:9px 11px;border:1px solid #E1E6F0;border-radius:9px;background:#F4F6FB;color:#4F5C78;font-size:12.5px;line-height:1.65;overflow-wrap:anywhere}
.review-policy-note{margin:6px 0 0;font-size:12px;line-height:1.65;color:#6E7A91}
.review-checks{margin-top:12px;min-width:0}
.review-checks h4,.review-missing-checks h4{margin:0 0 8px;font-size:14px;font-weight:650;line-height:1.45;color:#33405B}
.review-check-list{display:grid;gap:8px;margin:0;padding:0;list-style:none;min-width:0}
.review-check-list li{min-width:0;padding:11px 12px;border:1px solid #E2E7F0;border-left-width:3px;border-radius:10px;background:#fff}
.review-check-list li.check-pass{border-color:#CFE8DE;border-left-color:var(--green,#08775D);background:#F6FBF9}
.review-check-list li.check-revise{border-color:#F0DCC0;border-left-color:#C9822D;background:#FFF9F1}
.review-check-list li.check-unverified{border-color:#DCE2EE;border-left-color:#7D89A0;background:#F7F8FC}
.review-check-head{display:flex;align-items:center;gap:6px 7px;flex-wrap:wrap;min-width:0}
.review-check-index{flex:none;padding:2px 6px;border-radius:5px;background:#EEF1F7;color:#52607A;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;line-height:1.45}
.review-check-head .badge{flex:none;padding:2px 7px;border-radius:6px;font-size:12px;line-height:1.45}
.review-check-head b{min-width:0;font-size:13px;font-weight:650;line-height:1.55;color:#2F3C56;overflow-wrap:anywhere}
.review-check-list p{margin:7px 0 0;font-size:13px;line-height:1.7;color:#4F5C75;overflow-wrap:anywhere}
.review-check-list p b{font-weight:650;color:#33405B}
.review-missing{margin-left:4px;color:#8B4A1E;font-size:12px}
.review-missing-checks{min-width:0;margin-top:10px;padding:11px 12px;border:1px dashed #E6CFA9;border-radius:10px;background:#FFFBF2}
.review-missing-checks ul{display:grid;gap:6px;margin:0;padding:0;list-style:none}
.review-missing-checks li{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;color:#6E522B;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.review-missing-checks li .badge{flex:none;padding:2px 7px;border-radius:6px;font-size:12px;line-height:1.45}
.candidate-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;min-width:0;margin:16px 0 12px;padding:12px 14px;border:1px solid #E6EAF3;border-radius:11px;background:#F8F9FC}
.candidate-actions p{flex:1 1 100%;margin:0;color:#5C6880;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.candidate-actions .btn{min-height:42px;padding:0 16px}
.run-timeline{min-width:0;margin-top:20px;padding-top:18px;border-top:1px solid var(--r-line)}
.run-timeline h3{margin:0;font-size:16px;font-weight:650;line-height:1.4;color:var(--r-ink)}
.run-timeline ol{display:flex;flex-direction:column;gap:0;margin:14px 0 0;padding:0 0 0 7px;list-style:none}
.run-timeline li{position:relative;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;min-width:0;margin:0;padding:0 0 18px 22px;border-left:1px solid #E2E8F2}
.run-timeline li:last-child{padding-bottom:2px}
.timeline-dot{position:absolute;left:-5px;top:4px;width:9px;height:9px;border-radius:50%;background:#B5BFD2;box-shadow:0 0 0 3px #fff}
.run-timeline .handoff .timeline-dot{background:var(--r-accent);box-shadow:0 0 0 3px #fff,0 0 0 5px rgba(81,70,229,.14)}
.run-timeline li>div{flex:1;min-width:0}
.run-timeline b{display:block;margin:0;font-size:13.5px;font-weight:650;line-height:1.5;color:#2F3C56;overflow-wrap:anywhere}
.run-timeline small{display:block;margin-top:3px;color:#7A859C;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.run-timeline p{margin:6px 0 0;color:#4F5C75;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.run-timeline code{flex:none;padding:2px 6px;border-radius:5px;background:#F1F4F9;color:#6B7790;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.5}
.run-timeline>p{margin:12px 0 0;font-size:13px;line-height:1.65;color:var(--r-muted)}
.run-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:380px;padding:28px 20px;border:1px dashed #CFD7E7;border-radius:14px;background:#F8F9FC;color:var(--r-muted);text-align:center;box-shadow:none}
.run-empty>svg{width:54px;height:54px;padding:14px;box-sizing:border-box;border-radius:15px;background:var(--r-soft);color:var(--r-accent)}
.run-empty h2{margin:16px 0 0;font-size:20px;font-weight:650;line-height:1.4;color:var(--r-ink)}
.run-empty p{max-width:360px;margin:8px 0 0;font-size:14px;line-height:1.75;color:var(--r-muted)}
.run-empty .text-link{margin-top:16px}
@media(max-width:1100px){
 .run-layout{grid-template-columns:minmax(0,252px) minmax(0,1fr);gap:16px}
}
@media(max-width:900px){
 .run-layout{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:940px){
 form.run-launch{grid-template-columns:repeat(2,minmax(0,1fr))}
 .run-launch .run-media-field{max-width:none}
 .run-frame-fieldset{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:700px){
 .agent-runs-page .page-heading{align-items:stretch;flex-direction:column;gap:12px}
 .agent-runs-page .page-heading>.btn{width:100%;min-height:44px}
 .run-readiness{padding:10px 12px;gap:7px 10px}
 .run-readiness .text-link{width:100%;margin-left:0}
 form.run-launch{grid-template-columns:minmax(0,1fr);gap:12px;padding:16px}
 .run-launch-submit{width:100%;min-height:44px}
 .run-launch select,.run-launch input[type=number]{font-size:16px;min-height:44px}
 .run-frame-fieldset{grid-template-columns:minmax(0,1fr);padding:12px}
 .run-blocking{align-items:flex-start;flex-direction:column}
 .run-blocking-actions,.run-blocking-actions .btn{width:100%}
 .run-blocking-actions .btn{flex:1 1 auto;min-height:42px}
 .run-advanced>summary{padding:11px 12px}
 .consultation-options{padding:12px}
 .run-advanced .consultation-options{padding:12px}
 .live-consult-consent{padding:11px 12px}
 .consultant-grid{grid-template-columns:minmax(0,1fr)}
 .consultation-actions .btn{flex:1 1 auto;min-height:44px}
 .run-card{padding:13px;min-height:44px}
 .run-detail{padding:14px}
 .run-detail-heading{align-items:flex-start;padding:14px;border-radius:11px}
 .run-detail-heading h2{font-size:22px}
 .run-detail-heading .heading-actions{width:100%;justify-content:flex-start}
 .run-detail-heading .heading-actions .btn{flex:1 1 auto;min-height:44px}
 .run-detail-heading .icon-btn{width:42px;height:42px}
 .candidate-panel>pre{padding:13px}
 .candidate-review{padding:12px}
 .review-check-list li{padding:10px}
 .candidate-actions{padding:12px}
 .candidate-actions .btn{flex:1 1 100%;min-height:44px}
 .run-empty{min-height:280px;padding:24px 16px}
}
@media(max-width:420px){
 .agent-runs-page .page-heading h1{font-size:24px}
 .run-detail{padding:12px}
 .run-detail-heading{padding:12px}
 .run-detail-heading h2{font-size:20px}
 .candidate-panel>pre{padding:12px}
 .candidate-review{padding:11px}
 .review-check-list li{padding:9px}
 .candidate-actions{padding:11px 12px}
 .run-contract span{flex:1 1 100%}
 .run-timeline li{gap:8px}
 .run-timeline li>div{padding-right:2px}
 .run-timeline code{font-size:12px}
 .run-inbox .empty-state{padding:22px 12px}
 .run-empty h2{font-size:19px}
}
@media(prefers-reduced-motion:reduce){
 .agent-runs-page .btn,.run-card,.consultant-option,.run-detail-heading .icon-btn,form.run-launch select,form.run-launch input[type=number]{transition:none}
 .run-card:hover{transform:none}
}
</style>
