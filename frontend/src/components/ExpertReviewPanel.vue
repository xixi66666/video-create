<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {templateNode} from '../lib/domain'
import {nodeWorkflowOverride} from '../lib/project-flow'
import {agentApi,type AgentRun} from '../lib/agent-api'
import {
  consultationReminder,
  consultationSuggestions,
  executionModeLabel,
  localPrecheck,
  mediaReviewSummary,
  nodeContext,
  nodeRunHistory,
  nodeRunStatus,
  precheckSummary,
  requiresManualMedia,
  reviewMode,
  runModeLabel,
  type ExpertNode,
  type PrecheckOptions,
} from '../lib/expert-review'
import {
  resolvePolicyConsultants,
  reviewCheckStatusLabel,
  reviewCheckStatusTone,
  reviewPolicyOf,
  reviewResultView,
  reviewSimulationLabel,
} from '../lib/review-policy'
import Icon from './Icon.vue'

const props=defineProps<{projectId:string;nodeId:string;draft:string}>()
const store=useWorkbench()
const project=computed(()=>store.state.projects.find(item=>item.id===props.projectId))
const definition=computed(()=>store.catalog.nodes.find(item=>item.id===props.nodeId))
const effectiveDefinition=computed<ExpertNode|undefined>(()=>{
  const current=definition.value
  if(!current)return undefined
  return (project.value?templateNode(store.catalog,project.value.template,current):current) as ExpertNode
})
const override=computed(()=>project.value?nodeWorkflowOverride(project.value,props.nodeId):{role:undefined,modelId:undefined,roleOverridden:false,modelOverridden:false})
const effectiveRoleId=computed(()=>override.value.role??definition.value?.agentRole??'')
const context=computed(()=>effectiveDefinition.value?nodeContext(effectiveDefinition.value,store.catalog,effectiveRoleId.value,!!override.value.role):undefined)
const mode=computed(()=>reviewMode(props.nodeId,effectiveDefinition.value??{}))
const nodeState=computed(()=>project.value?.nodes[props.nodeId])
const manualMedia=computed(()=>requiresManualMedia(props.nodeId))
const mediaState=computed(()=>mediaReviewSummary(nodeState.value))
const nodeAgentReview=computed(()=>nodeState.value?.agentDraftReview)

const precheck=computed(()=>{
  if(!effectiveDefinition.value)return []
  const options:PrecheckOptions={}
  if(nodeState.value)options.savedDraft=nodeState.value.draft
  const n23Output=props.nodeId==='N24'?project.value?.nodes.N23?.output:''
  if(n23Output)options.n23Script=n23Output
  return localPrecheck(effectiveDefinition.value,props.draft,options)
})
const precheckResult=computed(()=>precheckSummary(precheck.value))
const suggestions=computed(()=>effectiveDefinition.value?consultationSuggestions(effectiveDefinition.value,store.catalog,effectiveRoleId.value):[])
const consultantPlan=computed(()=>resolvePolicyConsultants(effectiveDefinition.value,store.catalog,effectiveRoleId.value))

const latestRun=ref<AgentRun|undefined>(),deletedCount=ref(0),runLoading=ref(false),runError=ref('')
let requestSeq=0,requestController:AbortController|undefined,requestTimer:ReturnType<typeof setTimeout>|undefined,disposed=false,targetKey=''

function cancelRequest(){
  requestController?.abort()
  requestController=undefined
  if(requestTimer){clearTimeout(requestTimer);requestTimer=undefined}
}

async function refreshRuns(){
  const key=props.projectId+'|'+props.nodeId
  if(key!==targetKey){
    targetKey=key
    latestRun.value=undefined;deletedCount.value=0;runError.value=''
  }
  const seq=++requestSeq
  cancelRequest()
  if(store.connection!=='server'){
    latestRun.value=undefined;deletedCount.value=0;runError.value='';runLoading.value=false
    return
  }
  runLoading.value=true;runError.value=''
  const controller=new AbortController()
  requestController=controller
  requestTimer=setTimeout(()=>controller.abort(),12000)
  try{
    const list=await agentApi<AgentRun[]>('',undefined,controller.signal)
    if(disposed||seq!==requestSeq)return
    const history=nodeRunHistory(list,props.projectId,props.nodeId)
    deletedCount.value=history.deleted.length
    const latest=history.active[0]
    if(!latest){latestRun.value=undefined;return}
    latestRun.value=latest
    try{
      const detail=await agentApi<AgentRun>('/'+latest.id,undefined,controller.signal)
      if(disposed||seq!==requestSeq)return
      if(latestRun.value?.id===latest.id)latestRun.value=detail
    }catch{
      if(disposed||seq!==requestSeq)return
      if(latestRun.value?.id!==latest.id)latestRun.value=undefined
    }
  }catch(error){
    if(disposed||seq!==requestSeq)return
    const message=error instanceof Error?error.message:''
    runError.value=controller.signal.aborted
      ?'协作记录读取超时，请稍后重试'
      :message&&!/Unexpected token|JSON|Failed to fetch|NetworkError/i.test(message)
        ?message
        :'无法读取协作记录，请检查本机协作服务后重试'
    latestRun.value=undefined;deletedCount.value=0
  }finally{
    if(seq===requestSeq&&!disposed){
      runLoading.value=false
      if(requestTimer){clearTimeout(requestTimer);requestTimer=undefined}
      if(requestController===controller)requestController=undefined
    }
  }
}

const runState=computed(()=>{
  if(store.connection!=='server')return {kind:'local',badge:'未连接服务',tone:'neutral',detail:'浏览器本地模式无法读取真实协作记录；连接本机服务后可查看。'}
  if(runError.value)return {kind:'error',badge:'无法确认',tone:'warning',detail:'协作服务暂不可用，无法确认该节点是否运行；这不代表未运行。'}
  if(latestRun.value){
    const status=nodeRunStatus(latestRun.value)
    return {kind:'run',badge:status.label,tone:status.tone,detail:'以下为协作运行服务返回的真实记录；评审结果仍需人工核对并在协作运行页采纳。'}
  }
  if(deletedCount.value>0)return {kind:'deleted',badge:'仅有已删除记录',tone:'neutral',detail:`当前有效记录中没有此节点运行；另有 ${deletedCount.value} 条已删除记录可在协作运行页查看。`}
  if(runLoading.value)return {kind:'loading',badge:'读取中…',tone:'neutral',detail:'正在读取现有协作记录。'}
  return {kind:'none',badge:'未运行',tone:'neutral',detail:'当前作品节点的最近协作记录中没有有效运行；本面板不会伪造专家审查。'}
})

const runsQuery=computed<Record<string,string>>(()=>{
  const query:Record<string,string>={projectId:props.projectId,node:props.nodeId}
  if(latestRun.value&&!latestRun.value.deletedAt)query.run=latestRun.value.id
  if(manualMedia.value&&nodeState.value?.acceptedMediaAssetId)query.mediaAssetId=nodeState.value.acceptedMediaAssetId
  return query
})
const consultationNames=computed(()=>{
  const roles=latestRun.value?.consultationRoles??[]
  return roles.map(role=>store.catalog.agents.find(agent=>agent.id===role)?.name??role).join('、')
})
const artifacts=computed(()=>latestRun.value?.runtime?.artifacts??[])
const latestReview=computed(()=>artifacts.value.filter(item=>item.kind==='REVIEW').at(-1))
const latestReviewView=computed(()=>{
  const artifact=latestReview.value
  if(!artifact||!latestRun.value)return undefined
  return reviewResultView(artifact.content,{
    mode:latestRun.value.mode,
    fixture:latestRun.value.mode==='FIXTURE',
    policy:reviewPolicyOf(effectiveDefinition.value),
  })
})
const candidateSummary=computed(()=>{
  const candidate=artifacts.value.filter(item=>item.kind==='CANDIDATE').at(-1)?.content
  const review=artifacts.value.filter(item=>item.kind==='REVIEW').at(-1)?.content
  const parts:string[]=[]
  if(candidate)parts.push(`第 ${candidate.version} 版候选${candidate.fixture?'（测试产物，仅供链路验证）':'（待人工核对）'}`)
  if(review)parts.push(`独立评审：${review.verdict==='PASS'?(manualMedia.value?'文字草稿通过，原件仍须人工核验':'通过'):'要求返工'}`)
  return parts.join('；')
})
const simulationNotice=reviewSimulationLabel()

function precheckIcon(level:string){return level==='pass'?'CheckCircle2':level==='fail'||level==='warn'?'AlertCircle':'Info'}
function formatTime(value?:string){if(!value)return '';const date=new Date(value);return Number.isNaN(date.getTime())?value:date.toLocaleString('zh-CN')}
function onFocus(){if(!document.hidden)void refreshRuns()}
function onVisibility(){if(!document.hidden)void refreshRuns()}
watch([()=>props.projectId,()=>props.nodeId,()=>store.connection],()=>{void refreshRuns()},{immediate:true})
onMounted(()=>{window.addEventListener('focus',onFocus);document.addEventListener('visibilitychange',onVisibility)})
onBeforeUnmount(()=>{disposed=true;requestSeq++;cancelRequest();window.removeEventListener('focus',onFocus);document.removeEventListener('visibilitychange',onVisibility)})
</script>

<template>
 <section v-if="definition&&context" class="expert-review" aria-labelledby="expert-review-title">
  <header class="er-head">
   <div>
    <h3 id="expert-review-title"><Icon name="Bot" :size="15"/>专家协作与节点核对</h3>
    <p class="er-disclaimer">自动汇总目录标准、本地草稿预检与真实协作状态；不自动调用付费模型，不伪造专家评审。</p>
   </div>
   <span :class="['badge',mode.kind==='MANUAL_MEDIA'?'warning':'neutral']">{{ mode.label }}</span>
  </header>

  <div class="er-context">
   <div class="er-context-item">
    <span class="er-kicker">主责角色</span>
    <b>{{ context.roleName }} <span class="er-role-id">{{ context.roleId }}</span><span v-if="context.roleOverridden" class="er-override-tag">工作流覆盖角色</span></b>
    <p>{{ context.roleResponsibility }}</p>
    <p class="er-sub">责任级别 {{ context.responsibility || '未标注' }} · {{ context.responsibilityLabel }}</p>
   </div>
   <div class="er-context-item">
    <span class="er-kicker">节点标准</span>
    <p>{{ context.standard }}</p>
   </div>
   <div class="er-context-item">
    <span class="er-kicker">检查内容</span>
    <ul class="er-checks">
     <li v-for="item in context.checkItems" :key="item.label"><b>{{ item.label }}：</b>{{ item.text }}</li>
    </ul>
    <p v-if="context.requiredFields.length" class="er-sub er-fields">交付字段：<code v-for="field in context.requiredFields" :key="field">{{ field }}</code></p>
   </div>
  </div>

  <div v-if="context.hasReviewPolicy" class="er-block er-policy" aria-labelledby="er-policy-title">
   <div class="er-block-head">
    <h4 id="er-policy-title">专业检查与返工标准</h4>
    <span :class="['badge',context.risk==='HIGH'?'warning':'neutral']">{{ context.riskLabel }}</span>
   </div>
   <p class="er-note">以下检查项来自当前节点评审策略，索引从 0 开始，与评审逐项结果 checkResults 的 index 对应；证据与返工标准只作核对依据，不代替真实评审和人工判断。</p>
   <ol class="er-policy-list">
    <li v-for="item in context.policyChecks" :key="item.index">
     <div class="er-policy-head"><span class="er-policy-index">#{{ item.index }}</span><b>{{ item.criterion }}</b></div>
     <p><span class="er-policy-tag">需要的证据</span>{{ item.evidence }}</p>
     <p><span class="er-policy-tag">返工标准</span>{{ item.repair }}</p>
    </li>
   </ol>
  </div>
  <div v-else class="er-block er-policy er-policy-legacy">
   <div class="er-block-head">
    <h4>专业检查与返工标准</h4>
    <span class="badge neutral">历史节点 · 未配置策略</span>
   </div>
   <p class="er-note">当前节点目录没有 reviewPolicy（兼容历史目录和旧作品）；不推断专业检查项，仍按上方节点验收标准、人工检查项及真实评审记录核对。</p>
  </div>

  <div class="er-block er-precheck" aria-labelledby="er-precheck-title">
   <div class="er-block-head">
    <h4 id="er-precheck-title">本地预检</h4>
    <span class="badge neutral">本地规则 · 非专家评审</span>
   </div>
   <p class="er-note">依据当前编辑区草稿自动检查，仅做本地结构与字段提示；不调用模型、不联网，也不代表专家评审、事实核验或人工媒体签收。</p>
   <p class="er-summary" :class="'summary-'+precheckResult.level" role="status">{{ precheckResult.label }}</p>
   <ul class="er-precheck-list">
    <li v-for="item in precheck" :key="item.code" :class="'level-'+item.level">
     <span class="er-check-icon"><Icon :name="precheckIcon(item.level)" :size="13"/></span>
     <div><b>{{ item.title }}</b><p v-if="item.detail">{{ item.detail }}</p></div>
    </li>
   </ul>
  </div>

  <div class="er-block er-collab">
   <div class="er-block-head">
    <h4>真实协作状态与结果入口</h4>
    <span :class="['badge',runState.tone]">{{ runState.badge }}</span>
   </div>
   <p class="er-mode-note"><b>{{ mode.label }}：</b>{{ mode.summary }}</p>
   <p v-if="manualMedia" class="er-media-note"><b>人工媒体核验：</b>{{ mediaState.label }}。{{ mediaState.detail }}{{ mode.note }}</p>
   <p class="er-note">{{ runState.detail }}</p>
   <div v-if="latestRun" class="er-run-card">
    <p><b>{{ runState.badge }}</b> · {{ runModeLabel(latestRun.mode) }} · {{ executionModeLabel(latestRun.executionMode) }}</p>
    <p class="er-sub">运行 {{ latestRun.id }} · {{ formatTime(latestRun.createdAt) }}<template v-if="consultationNames"> · 会诊：{{ consultationNames }}</template></p>
    <p v-if="candidateSummary" class="er-sub er-result">{{ candidateSummary }}</p>
    <div v-if="latestReviewView && latestReviewView.hasReview" class="er-review-result">
     <p class="er-review-title"><b>本次评审逐项结果</b><span v-if="latestReviewView.simulated" class="badge warning">模拟结果</span><span v-if="!latestReviewView.hasCheckResults" class="badge neutral">历史评审 · 无逐项检查</span></p>
     <p v-if="latestReviewView.simulated" class="er-sim-note">{{ simulationNotice }}</p>
     <p v-if="latestReviewView.message" class="er-note">{{ latestReviewView.message }}</p>
     <ul v-if="latestReviewView.checkResults.length" class="er-check-results">
      <li v-for="item in latestReviewView.checkResults" :key="item.index" :class="'status-'+item.status.toLowerCase()">
       <div class="er-check-result-head">
        <span class="er-check-index">#{{ item.index }}</span>
        <span :class="['badge',reviewCheckStatusTone(item.status)]">{{ reviewCheckStatusLabel(item.status) }}</span>
        <span v-if="latestReviewView.simulated" class="badge neutral">模拟</span>
        <b v-if="item.criterion">{{ item.criterion }}</b>
       </div>
       <p><span class="er-policy-tag">证据</span>{{ item.evidence || '未提供证据' }}<span v-if="item.evidenceMissing" class="er-missing">（证据缺失）</span></p>
       <p v-if="item.action"><span class="er-policy-tag">返工动作</span>{{ item.action }}</p>
       <p v-else-if="item.status==='REVISE'" class="er-missing">未提供返工动作，请人工核对。</p>
      </li>
     </ul>
     <div v-if="latestReviewView.missingChecks.length" class="er-missing-checks">
      <p class="er-sub">未返回逐项结果的策略检查项（按未核验处理）</p>
      <ul>
       <li v-for="item in latestReviewView.missingChecks" :key="item.index"><span>#{{ item.index }} {{ item.criterion }}</span><span class="badge neutral">未核验</span></li>
      </ul>
     </div>
    </div>
   </div>
   <p v-if="nodeAgentReview" class="er-provenance">节点草稿来源：{{ nodeAgentReview.fixture?'测试产物':'专家草稿' }}（运行 {{ nodeAgentReview.runId }}），完成前仍需人工核对并确认；该来源记录不代表当前运行仍有效。</p>
   <div v-if="runError" class="er-error" role="alert">{{ runError }}</div>
   <div class="er-actions">
    <RouterLink class="btn primary" :to="{path:'/runs',query:runsQuery}"><Icon name="Play" :size="14"/>{{ latestRun?'查看协作结果':'进入协作运行' }}</RouterLink>
    <button class="text-link" type="button" :disabled="runLoading||store.connection!=='server'" @click="refreshRuns()"><Icon name="RotateCcw" :size="13"/>{{ runLoading?'读取中…':'刷新协作状态' }}</button>
   </div>
   <p class="er-note">启动、会诊勾选、候选采纳沿用现有「协作运行」页面；本面板不自动发起运行，不调用付费模型，也不新增独立审查接口。</p>
  </div>

  <div class="er-block er-advice">
   <div class="er-block-head">
    <h4>适配本节点的会诊建议</h4>
    <span v-if="consultantPlan.policy" :class="['badge',consultantPlan.risk==='HIGH'?'warning':'neutral']">{{ consultantPlan.riskLabel }}</span>
    <span v-else class="badge neutral">历史节点 · 手动选择</span>
   </div>
   <p v-if="consultantPlan.policy" class="er-note">依据当前节点评审策略统一建议（标准风险 1 人、高风险 2 人，已排除工作流覆盖后的主责、重复和无效角色）；与协作运行页使用同一规则。</p>
   <p v-else class="er-note">当前节点没有 reviewPolicy，保留原手动选择方式，不自动预选。</p>
   <ul class="er-advice-list">
    <li v-for="item in suggestions" :key="item.roleId"><b>{{ item.roleName }}</b><span>{{ item.reason }}</span></li>
   </ul>
   <p v-if="!suggestions.length" class="er-note">当前目录没有可用的不同角色会诊建议，可与主管人工核对。</p>
   <ul v-if="consultantPlan.excluded.length" class="er-advice-excluded">
    <li v-for="(item,index) in consultantPlan.excluded" :key="index"><span>{{ item.detail }}</span><small>原因：{{ item.reason }}</small></li>
   </ul>
   <p class="er-note">{{ consultationReminder }}建议在协作运行页按需手动勾选，不会自动启动。</p>
  </div>
 </section>
</template>

<style scoped>
.expert-review{margin:20px 0;padding:16px;border:1px solid #d9dce9;border-radius:10px;background:#fbfbfe;color:#262a35;overflow-wrap:anywhere;min-width:0}
.er-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap}
.er-head h3{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;margin:0}
.er-head h3 svg{color:#5b62ae}
.er-disclaimer,.er-note,.er-sub,.er-summary,.er-mode-note,.er-media-note,.er-provenance,.er-error{font-size:11px;line-height:1.7;color:#596072}
.er-disclaimer{margin-top:5px}
.er-context{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:13px 0}
.er-context-item{min-width:0;padding:11px 12px;border:1px solid #e3e5ef;border-radius:8px;background:#fff}
.er-kicker{display:block;font-size:9px;font-weight:600;letter-spacing:.4px;color:#7178a0;margin-bottom:7px}
.er-context-item>b{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;font-weight:600;margin-bottom:5px}
.er-role-id{font-size:9px;font-weight:500;color:#7e8496;font-family:Consolas,monospace}
.er-override-tag{font-size:9px;font-weight:500;padding:2px 5px;border-radius:4px;background:#faf2e6;color:#926e38}
.er-context-item p{font-size:11px;line-height:1.7;color:#4f5565;margin:0}
.er-context-item .er-sub{margin-top:5px;color:#717788;font-size:10px}
.er-checks{margin:0;padding-left:16px;list-style:disc}
.er-checks li{font-size:11px;line-height:1.7;color:#4f5565;margin-bottom:3px}
.er-checks li:last-child{margin-bottom:0}
.er-fields code{font-family:Consolas,monospace;font-size:9px;background:#eef0f7;color:#5d6485;border-radius:3px;padding:2px 4px;margin:0 3px 3px 0;display:inline-block}
.er-block{padding-top:13px;margin-top:13px;border-top:1px solid #e6e8f0;min-width:0}
.er-block-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.er-block h4{font-size:12px;font-weight:600;margin:0}
.er-note{margin-top:6px;color:#62697a}
.er-summary{margin-top:8px;font-weight:600;color:#45505f}
.er-summary.summary-fail{color:#9a5a31}
.er-summary.summary-warn{color:#8c6b32}
.er-summary.summary-pass{color:#3f6f57}
.er-precheck-list{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:6px}
.er-precheck-list li{display:flex;align-items:flex-start;gap:7px;padding:7px 9px;border:1px solid #e4e6ef;border-radius:7px;background:#fff;min-width:0}
.er-precheck-list li.level-fail{border-color:#efd6c8;background:#fff8f3}
.er-precheck-list li.level-warn{border-color:#efe2c8;background:#fdf9f0}
.er-precheck-list li.level-pass{border-color:#dbe9df;background:#f6faf7}
.er-check-icon{display:inline-flex;margin-top:2px;color:#6b7397;flex-shrink:0}
.level-pass .er-check-icon{color:#488066}
.level-fail .er-check-icon{color:#b3683d}
.level-warn .er-check-icon{color:#a47d39}
.er-precheck-list b{display:block;font-size:11px;font-weight:550;line-height:1.6}
.er-precheck-list p{font-size:10px;line-height:1.7;color:#6b7180;margin-top:2px}
.er-mode-note{margin-top:7px;color:#4c5363}
.er-media-note{margin-top:6px;padding:8px 9px;border-radius:7px;background:#fdf7ec;color:#7c5a26}
.er-run-card{margin-top:9px;padding:10px 11px;border:1px solid #dfe2ee;border-radius:8px;background:#fff;min-width:0}
.er-run-card>p:first-child{font-size:11px;font-weight:550;line-height:1.7;color:#353b4b}
.er-result{color:#4e5670}
.er-provenance{margin-top:8px;padding:8px 9px;border-radius:7px;background:#f1f3f9;color:#545c78}
.er-error{margin-top:8px;padding:8px 9px;border-radius:7px;background:#fff2ed;color:#a04428}
.er-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}
.er-actions .btn{min-height:34px;padding:8px 12px;font-size:11px}
.er-actions .text-link{font-size:10px}
.er-advice-list{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:6px}
.er-advice-list li{display:flex;gap:8px;flex-wrap:wrap;align-items:baseline;font-size:11px;line-height:1.65;padding:7px 9px;border-radius:7px;background:#f4f5fa;min-width:0}
.er-advice-list b{font-weight:600;color:#434a86;flex:none}
.er-advice-list span{color:#5f6678;overflow-wrap:anywhere}
.er-policy-list{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:7px}
.er-policy-list li{padding:8px 10px;border:1px solid #e2e5f0;border-radius:7px;background:#fff;min-width:0}
.er-policy-head,.er-check-result-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.er-policy-head b,.er-check-result-head b{font-size:11px;font-weight:600;line-height:1.6;color:#363d52;overflow-wrap:anywhere}
.er-policy-index,.er-check-index{font-family:Consolas,monospace;font-size:9px;color:#5b62ae;background:#eef0fb;border-radius:4px;padding:2px 5px;flex:none}
.er-policy-list p,.er-check-results p{font-size:10.5px;line-height:1.7;color:#535b70;margin:5px 0 0}
.er-policy-tag{display:inline-block;font-size:9px;font-weight:600;color:#6a7191;background:#f0f2f9;border-radius:4px;padding:1px 5px;margin-right:6px}
.er-policy-legacy{border-color:#e3e5ef}
.er-review-result{margin-top:9px;padding-top:9px;border-top:1px dashed #e1e4ef;min-width:0}
.er-review-title{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0}
.er-review-title b{font-size:11px;font-weight:600;color:#3d4560}
.er-sim-note{margin-top:5px;font-size:10px;line-height:1.7;color:#8c5d2b}
.er-check-results{list-style:none;margin:7px 0 0;padding:0;display:grid;gap:6px}
.er-check-results li{padding:7px 9px;border:1px solid #e3e6f0;border-radius:7px;background:#fbfcff;min-width:0}
.er-check-results li.status-pass{border-color:#dbe9df;background:#f7fbf8}
.er-check-results li.status-revise{border-color:#efd6c8;background:#fff8f3}
.er-check-results li.status-unverified{border-color:#e3e5ef;background:#f8f9fc}
.er-missing{color:#9a5a31;font-size:10px}
.er-missing-checks{margin-top:7px;padding:7px 9px;border:1px dashed #e3d4b9;border-radius:7px;background:#fdf9f0;min-width:0}
.er-missing-checks ul{list-style:none;margin:5px 0 0;padding:0;display:grid;gap:4px}
.er-missing-checks li{display:flex;justify-content:space-between;align-items:center;gap:7px;font-size:10px;line-height:1.7;color:#6a5a3d;min-width:0}
.er-advice-excluded{list-style:none;margin:7px 0 0;padding:0;display:grid;gap:4px}
.er-advice-excluded li{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:6px;background:#f8f6f1;font-size:10px;line-height:1.6;color:#78633e;min-width:0;overflow-wrap:anywhere}
.er-advice-excluded small{font-size:9px;color:#8a7a5c}
@media(max-width:700px){.expert-review{padding:13px}.er-head{gap:8px}.er-context{grid-template-columns:1fr;gap:8px}.er-actions .btn{flex:1 1 auto}.er-actions .text-link{flex:1 1 100%;justify-content:center;min-height:30px}.er-policy-list li,.er-check-results li{padding:7px 8px}.er-missing-checks li{flex-wrap:wrap}}
</style>
