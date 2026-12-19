<script setup lang="ts">
import {computed,nextTick,onBeforeUnmount,ref,watch} from 'vue'
import {RouterLink} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import type {Project} from '../lib/domain'
import {
  DEFAULT_EXPERT_AUTOMATION_MAX_RUNS,
  EXPERT_AUTOMATION_POLL_MS,
  EXPERT_AUTOMATION_STATUS_LABELS,
  EXPERT_AUTOMATION_STATUS_TONES,
  MAX_EXPERT_AUTOMATION_RUNS,
  MIN_EXPERT_AUTOMATION_RUNS,
  buildSetExpertAutomationPayload,
  countActiveExpertAutomationItems,
  fetchExpertAutomationStatus,
  normalizeProjectExpertAutomation,
  parseExpertAutomationMaxRuns,
  requiresLiveConsent,
  summarizeExpertAutomation,
  type ExpertAutomationConfig,
  type ExpertAutomationItem,
  type ExpertAutomationItemStatus,
  type ExpertAutomationRunMode,
  type ExpertAutomationStatus,
} from '../lib/expert-automation'

const props=defineProps<{project:Project}>()
const store=useWorkbench()

const expanded=ref(false)
const isSample=computed(()=>props.project.sample===true)
const isActive=computed(()=>!props.project.status||props.project.status==='ACTIVE')
const effective=computed(()=>normalizeProjectExpertAutomation(props.project))
const enabled=computed(()=>!isSample.value&&effective.value.mode==='SMART')

const draftRunMode=ref<ExpertAutomationRunMode>(effective.value.runMode)
const draftMaxRuns=ref(String(effective.value.maxRuns))
const liveConsent=ref(false)
const localError=ref('')
const mutating=ref(false)
const busy=computed(()=>store.saving||mutating.value)

const remoteStatus=ref<ExpertAutomationStatus|null>(null)
const statusLoading=ref(false)
const statusError=ref('')

const parsedDraftMaxRuns=computed<number|null>(()=>{
  try{return parseExpertAutomationMaxRuns(draftMaxRuns.value)}
  catch{return null}
})
const draftLimitError=computed(()=>parsedDraftMaxRuns.value===null?`累计自动运行上限须为 ${MIN_EXPERT_AUTOMATION_RUNS}–${MAX_EXPERT_AUTOMATION_RUNS} 的整数`:'')
const draftDirty=computed(()=>draftRunMode.value!==effective.value.runMode||parsedDraftMaxRuns.value!==effective.value.maxRuns)

const enableConfig=computed<ExpertAutomationConfig|null>(()=>{
  if(effective.value.mode!=='MANUAL'||parsedDraftMaxRuns.value===null)return null
  return {mode:'SMART',paused:false,runMode:draftRunMode.value,maxRuns:parsedDraftMaxRuns.value}
})
const saveConfig=computed<ExpertAutomationConfig|null>(()=>{
  if(effective.value.mode!=='SMART'||!draftDirty.value||parsedDraftMaxRuns.value===null)return null
  return {mode:'SMART',paused:effective.value.paused,runMode:draftRunMode.value,maxRuns:parsedDraftMaxRuns.value}
})
const enableNeedsConsent=computed(()=>isActive.value&&effective.value.mode==='MANUAL'&&draftRunMode.value==='LIVE')
const saveNeedsConsent=computed(()=>isActive.value&&!!saveConfig.value&&requiresLiveConsent(effective.value,saveConfig.value))
const resumeNeedsConsent=computed(()=>isActive.value&&enabled.value&&effective.value.paused&&effective.value.runMode==='LIVE')
const liveConsentNeeded=computed(()=>enableNeedsConsent.value||saveNeedsConsent.value||resumeNeedsConsent.value)
const saveBlockedByInactive=computed(()=>!isActive.value&&!!saveConfig.value&&!saveConfig.value.paused)
const resumeBlocked=computed(()=>!isActive.value||(resumeNeedsConsent.value&&!liveConsent.value))

const overall=computed(()=>summarizeExpertAutomation(effective.value,remoteStatus.value,{loading:statusLoading.value,error:statusError.value}))
const statusDisplay=computed(()=>{
  if(effective.value.mode==='MANUAL')return {label:'手动模式',tone:'neutral' as const}
  return {label:`${effective.value.runMode==='LIVE'?'真实模型':'测试模型'} · ${overall.value.label}`,tone:overall.value.tone}
})
const activeItemCount=computed(()=>remoteStatus.value?countActiveExpertAutomationItems(remoteStatus.value.items):0)
const pendingLabel=computed(()=>remoteStatus.value?`待处理 ${activeItemCount.value} 项`:'待处理')
const capReached=computed(()=>!!remoteStatus.value&&remoteStatus.value.used>=effective.value.maxRuns)
const usageSummary=computed(()=>{
  if(!enabled.value)return `上限 ${effective.value.maxRuns} 次`
  if(remoteStatus.value)return `${remoteStatus.value.used} / ${effective.value.maxRuns} 次${capReached.value?'（已达上限）':''}`
  return statusLoading.value?'计数读取中':`— / ${effective.value.maxRuns} 次`
})
const progressPercent=computed(()=>{
  const used=remoteStatus.value?.used
  if(used===undefined||effective.value.maxRuns<=0)return 0
  return Math.min(100,Math.max(0,(used/effective.value.maxRuns)*100))
})
const displayError=computed(()=>localError.value||statusError.value)

watch(()=>props.project.id,()=>{expanded.value=false})
watch(
  [()=>props.project.id,()=>effective.value.mode,()=>effective.value.runMode,()=>effective.value.maxRuns],
  ()=>{
    draftRunMode.value=effective.value.runMode
    draftMaxRuns.value=String(effective.value.maxRuns)
    liveConsent.value=false
    localError.value=''
  },
  {immediate:true},
)
watch([()=>props.project.id,()=>effective.value.mode,()=>effective.value.paused],()=>{
  liveConsent.value=false
  localError.value=''
})
watch([draftRunMode,draftMaxRuns],()=>{
  liveConsent.value=false
  localError.value=''
})

function message(error:unknown){return error instanceof Error&&error.message?error.message:'操作失败，请重试'}
function nodeName(id:string){return store.catalog.nodes.find(node=>node.id===id)?.name??''}
function roleName(id:string){return store.catalog.agents.find(agent=>agent.id===id)?.name??id}
function roleLabel(id:string){const name=roleName(id);return name===id?id:`${name}（${id}）`}
function consultationLabel(roles:string[]){return roles.map(roleLabel).join('、')}
function statusLabel(status:ExpertAutomationItemStatus){return EXPERT_AUTOMATION_STATUS_LABELS[status]}
function statusTone(status:ExpertAutomationItemStatus){return EXPERT_AUTOMATION_STATUS_TONES[status]}
function itemLink(item:ExpertAutomationItem){
  return {path:'/runs',query:{projectId:props.project.id,node:item.nodeId,...(item.runId?{run:item.runId}:{})}}
}
function itemLinkLabel(item:ExpertAutomationItem){
  if(item.status==='FAILED'||item.status==='STALE')return '手动处理'
  if(item.status==='WAITING_ACCEPTANCE')return '核对候选'
  if(item.status==='DONE')return '查看候选记录'
  return item.runId?'查看运行':'查看节点协作'
}

let alive=true
let statusSeq=0
let timer:ReturnType<typeof setTimeout>|undefined
let controller:AbortController|null=null

function clearStatusTimer(){if(timer!==undefined){clearTimeout(timer);timer=undefined}}
function stopPolling(){
  statusSeq++
  clearStatusTimer()
  if(controller){controller.abort();controller=null}
}
function scheduleNext(projectId:string){
  clearStatusTimer()
  if(!alive||props.project.id!==projectId||!enabled.value)return
  timer=setTimeout(()=>{timer=undefined;void refreshStatus()},EXPERT_AUTOMATION_POLL_MS)
}
async function refreshStatus(){
  if(!alive||!enabled.value)return
  const projectId=props.project.id
  if(!projectId)return
  clearStatusTimer()
  if(controller)controller.abort()
  const seq=++statusSeq
  const current=new AbortController()
  controller=current
  const timeout=setTimeout(()=>current.abort(),12000)
  statusLoading.value=true
  statusError.value=''
  try{
    const status=await fetchExpertAutomationStatus(projectId,{signal:current.signal})
    if(!alive||seq!==statusSeq||props.project.id!==projectId||!enabled.value)return
    remoteStatus.value=status
  }catch(error){
    if(!alive||seq!==statusSeq||props.project.id!==projectId||!enabled.value)return
    remoteStatus.value=null
    statusError.value=(error as {name?:string}|null)?.name==='AbortError'
      ?'读取专家团队自动化状态超时，请稍后重试'
      :message(error)
  }finally{
    clearTimeout(timeout)
    if(controller===current)controller=null
    if(seq===statusSeq){
      statusLoading.value=false
      scheduleNext(projectId)
    }
  }
}

watch(
  [()=>props.project.id,()=>effective.value.mode,()=>props.project.sample],
  ()=>{
    stopPolling()
    remoteStatus.value=null
    statusError.value=''
    statusLoading.value=false
    if(enabled.value)void refreshStatus()
  },
  {immediate:true},
)
onBeforeUnmount(()=>{alive=false;stopPolling()})

async function runCommand(next:ExpertAutomationConfig,confirmLive:boolean,success:string){
  if(busy.value)return false
  localError.value=''
  if(next.mode==='SMART'&&!next.paused&&!isActive.value){
    localError.value='作品当前不是进行中，不能启用或恢复专家团队自动调度；请先恢复项目。'
    return false
  }
  if(store.connection!=='server'){
    localError.value='远端数据库未连接，不能保存专家团队自动协作配置。'
    store.toast(localError.value,'error')
    return false
  }
  let payload
  try{payload=buildSetExpertAutomationPayload(props.project.id,effective.value,next,confirmLive)}
  catch(error){localError.value=message(error);return false}
  const wasSmart=effective.value.mode==='SMART'
  mutating.value=true
  try{
    const ok=await store.command({type:'SET_EXPERT_AUTOMATION',payload},success)
    if(!ok){localError.value='保存失败，专家团队自动协作配置未变更。请查看页面提示后重试。';return false}
    liveConsent.value=false
    await nextTick()
    if(wasSmart&&enabled.value)void refreshStatus()
    return true
  }finally{mutating.value=false}
}

async function enableAutomation(){
  if(busy.value||effective.value.mode!=='MANUAL')return
  if(!isActive.value){localError.value='作品当前不是进行中，不能启用专家团队自动调度；请先恢复项目。';return}
  const next=enableConfig.value
  if(!next){localError.value=draftLimitError.value||'专家团队自动协作配置无效';return}
  if(enableNeedsConsent.value&&!liveConsent.value){localError.value='启用真实模型（LIVE）自动调度前须勾选确认费用、会诊上限与暂停边界。';return}
  await runCommand(next,liveConsent.value,next.runMode==='LIVE'
    ?'专家团队自动协作已启用（SMART · LIVE），真实模型受服务端开关与白名单约束'
    :'专家团队自动协作已启用（SMART · FIXTURE），仅使用测试模型')
}
async function saveSettings(){
  if(busy.value||effective.value.mode!=='SMART')return
  if(!draftDirty.value)return
  if(saveBlockedByInactive.value){localError.value='作品当前不是进行中，不能启用或恢复专家团队自动调度；请先恢复项目。';return}
  const next=saveConfig.value
  if(!next){localError.value=draftLimitError.value||'专家团队自动协作配置无效';return}
  if(saveNeedsConsent.value&&!liveConsent.value){localError.value='启用、恢复真实模型（LIVE）或提高运行上限前须勾选确认费用、会诊上限与暂停边界。';return}
  await runCommand(next,liveConsent.value,'专家团队自动协作配置已保存')
}
async function pauseAutomation(){
  if(busy.value||effective.value.mode!=='SMART'||effective.value.paused)return
  await runCommand({...effective.value,paused:true},false,'已暂停专家团队自动调度；不会取消已提交或运行中的任务')
}
async function resumeAutomation(){
  if(busy.value||effective.value.mode!=='SMART'||!effective.value.paused)return
  if(!isActive.value){localError.value='作品当前不是进行中，不能恢复专家团队自动调度；请先恢复项目。';return}
  if(resumeNeedsConsent.value&&!liveConsent.value){localError.value='恢复真实模型（LIVE）自动调度前须勾选确认费用、会诊上限与暂停边界。';return}
  const next={...effective.value,paused:false}
  await runCommand(next,liveConsent.value,next.runMode==='LIVE'
    ?'专家团队自动调度已恢复（SMART · LIVE），真实模型受服务端开关与白名单约束'
    :'专家团队自动调度已恢复（SMART · FIXTURE）')
}
async function switchManual(){
  if(busy.value||effective.value.mode!=='SMART')return
  await runCommand({mode:'MANUAL',paused:false,runMode:effective.value.runMode,maxRuns:effective.value.maxRuns},false,'已切换到手动模式；不会自动派发新的协作运行')
}
function handleSubmit(){
  if(effective.value.mode==='MANUAL')void enableAutomation()
  else void saveSettings()
}
</script>
<template>
<section v-if="!isSample" :class="['expert-automation',{expanded}]" data-testid="expert-automation" :data-mode="effective.mode" :data-run-mode="effective.runMode" :data-status="overall.status" :data-paused="effective.paused?'true':'false'" :aria-busy="busy" aria-labelledby="expert-automation-title">
 <div class="ea-bar">
  <div class="ea-bar-main">
   <span class="ea-icon" aria-hidden="true"><Icon name="Bot" :size="16"/></span>
   <h2 id="expert-automation-title">专家团队自动协作</h2>
   <span :class="['ea-chip','ea-status','tone-'+statusDisplay.tone]" data-testid="expert-automation-status" :data-status="overall.status">{{statusDisplay.label}}</span>
   <span class="ea-usage-inline" data-testid="expert-automation-usage">{{usageSummary}}</span>
  </div>
  <div class="ea-bar-actions">
   <template v-if="enabled">
    <button type="button" class="btn ea-bar-btn" :disabled="busy||(effective.paused&&resumeBlocked)" :title="effective.paused&&!isActive?'作品当前不是进行中，恢复项目后才能恢复自动调度':''" @click="effective.paused?resumeAutomation():pauseAutomation()"><Icon :name="effective.paused?'Play':'CirclePause'" :size="14"/>{{effective.paused?'恢复自动调度':'暂停自动调度'}}</button>
    <RouterLink :to="{path:'/runs',query:{projectId:project.id}}" class="ea-pending-link" data-testid="expert-automation-pending"><Icon name="ListTodo" :size="14"/>{{pendingLabel}}</RouterLink>
   </template>
   <button type="button" class="ea-toggle" data-testid="expert-automation-toggle" :aria-expanded="expanded" aria-controls="expert-automation-panel" @click="expanded=!expanded"><Icon name="Settings2" :size="14"/><span>配置自动协作</span><Icon name="ChevronsUpDown" :size="13"/></button>
  </div>
 </div>

 <div v-if="displayError" class="ea-error" role="alert">
  <Icon name="AlertCircle" :size="16"/>
  <span class="ea-error-copy"><template v-if="localError">{{localError}}</template><template v-if="localError&&statusError">；</template><template v-if="statusError">{{statusError}}</template></span>
  <button v-if="enabled&&statusError" type="button" class="ea-retry" :disabled="statusLoading||busy" @click="refreshStatus">重试读取</button>
 </div>

 <div v-if="expanded" id="expert-automation-panel" class="ea-body">
  <div class="ea-body-head">
   <p class="ea-sub">按节点依赖与人工拍板准备专家协作，只生成候选或方案；不自动采纳、完成或拍板。</p>
   <div class="ea-links">
    <RouterLink to="/agents" class="ea-link"><Icon name="Bot" :size="13"/>查看专家团队<Icon name="ArrowUpRight" :size="12"/></RouterLink>
    <RouterLink :to="{path:'/runs',query:{projectId:project.id}}" class="ea-link"><Icon name="ListTodo" :size="13"/>查看候选/返工<Icon name="ArrowUpRight" :size="12"/></RouterLink>
   </div>
  </div>

  <p v-if="!isActive" class="ea-inactive-note" role="status">作品当前不是进行中，不能启用或恢复专家团队自动调度；请先恢复项目。暂停与切换手动仍可用。</p>

  <div v-if="enabled" class="ea-usage-detail">
   <div class="ea-progress" role="progressbar" aria-label="自动运行累计使用量" :aria-valuemin="0" :aria-valuemax="effective.maxRuns" :aria-valuenow="remoteStatus?remoteStatus.used:0" :class="{full:capReached}"><span :style="{width:progressPercent+'%'}"/></div>
   <div class="ea-usage-meta">
    <span v-if="remoteStatus">{{capReached?'已达累计上限，不再自动派发':`剩余 ${Math.max(0,effective.maxRuns-remoteStatus.used)} 次`}}</span>
    <span v-else-if="statusLoading">正在读取运行计数…</span>
    <span v-else>运行计数待重试读取</span>
    <span v-if="effective.paused" class="ea-paused-note">暂停仅停止新派发<template v-if="activeItemCount">；仍有 {{activeItemCount}} 项已提交或待处理，不会取消</template></span>
    <span v-else-if="statusLoading" class="ea-refreshing" role="status">正在刷新…</span>
   </div>
  </div>
  <p v-else class="ea-manual-note">不自动派发新运行，也不会请求自动状态接口。启用后累计自动运行上限为 1–49 次（默认 10 次）；所有候选仍需你到协作运行页核对。</p>

  <p v-if="effective.runMode==='LIVE'||draftRunMode==='LIVE'" class="ea-live-note">真实模型（LIVE）可能产生费用并受会诊上限约束，必须通过服务端开关与白名单；暂停不会取消已提交或运行中的任务。</p>

  <form class="ea-form" @submit.prevent="handleSubmit">
   <div class="ea-fields">
    <label class="ea-field">
     <span>运行模式</span>
     <select v-model="draftRunMode" aria-label="运行模式" :disabled="busy">
      <option value="FIXTURE">测试模型（FIXTURE，不调用付费模型）</option>
      <option value="LIVE">真实模型（LIVE，可能产生费用）</option>
     </select>
    </label>
    <label class="ea-field">
     <span>累计自动运行上限</span>
     <span class="ea-limit-input">
      <input v-model="draftMaxRuns" type="number" inputmode="numeric" autocomplete="off" :min="MIN_EXPERT_AUTOMATION_RUNS" :max="MAX_EXPERT_AUTOMATION_RUNS" step="1" :aria-invalid="draftLimitError?'true':'false'" aria-describedby="ea-limit-hint" aria-label="累计自动运行上限" :disabled="busy">
      <em>1–49</em>
     </span>
     <small id="ea-limit-hint" :class="{error:!!draftLimitError}">{{draftLimitError||`默认 ${DEFAULT_EXPERT_AUTOMATION_MAX_RUNS} 次；1–49 次限额，达到上限后不再自动派发新运行`}}</small>
    </label>
   </div>

   <div v-if="liveConsentNeeded" class="ea-consent">
    <label class="ea-check">
     <input v-model="liveConsent" type="checkbox" :disabled="busy">
     <span>我确认启用、恢复真实模型（LIVE）自动调度或提高其运行上限：真实调用可能产生费用，并受本项目运行次数与会诊上限约束；服务端开关与白名单必须通过。暂停只停止新派发，不会取消已提交或运行中的任务。</span>
    </label>
   </div>

   <div class="ea-actions">
    <template v-if="effective.mode==='MANUAL'">
     <button type="submit" class="btn primary" :disabled="busy||!enableConfig||!isActive||(enableNeedsConsent&&!liveConsent)"><Icon name="Play" :size="15"/>启用自动调度</button>
    </template>
    <template v-else>
     <button type="submit" class="btn primary" :disabled="busy||!draftDirty||!saveConfig||saveBlockedByInactive||(saveNeedsConsent&&!liveConsent)"><Icon name="Save" :size="15"/>保存设置</button>
     <button type="button" class="btn" :disabled="busy" @click="switchManual"><Icon name="Settings2" :size="15"/>切换手动</button>
    </template>
    <span v-if="mutating" class="ea-saving" role="status">正在保存配置…</span>
   </div>
  </form>

  <div v-if="enabled" class="ea-items-wrap">
   <div class="ea-items-head">
    <span>专家团队节点状态</span>
    <small v-if="remoteStatus">{{remoteStatus.items.length}} 项<template v-if="activeItemCount"> · 进行/待处理 {{activeItemCount}} 项</template></small>
    <small v-else-if="statusLoading">正在读取…</small>
   </div>
   <div v-if="remoteStatus?.items.length" class="ea-items" data-testid="expert-automation-items">
    <article v-for="(item,index) in remoteStatus.items" :key="item.nodeId+':'+item.role+':'+index" class="ea-item" :data-status="item.status">
     <div class="ea-item-main">
      <span class="ea-node-id">{{item.nodeId}}</span>
      <b v-if="nodeName(item.nodeId)">{{nodeName(item.nodeId)}}</b>
      <span class="ea-role">{{roleLabel(item.role)}}</span>
      <span :class="['ea-item-status','tone-'+statusTone(item.status)]" :title="item.status">{{statusLabel(item.status)}}</span>
     </div>
     <div class="ea-item-meta">
      <span class="ea-consult">会诊 {{item.consultationRoles.length}} 位<template v-if="item.consultationRoles.length">：{{consultationLabel(item.consultationRoles)}}</template></span>
      <span v-if="item.reason" class="ea-reason">{{item.reason}}</span>
      <span v-else-if="item.status==='FAILED'||item.status==='STALE'" class="ea-reason">旧失败或过期项需到现有协作运行页手动处理，不自动重试</span>
     </div>
     <div class="ea-item-side">
      <span v-if="item.runId" class="ea-run-id" :title="item.runId">{{item.runId}}</span>
      <RouterLink :to="itemLink(item)" class="ea-item-link">{{itemLinkLabel(item)}}<Icon name="ArrowUpRight" :size="12"/></RouterLink>
     </div>
    </article>
   </div>
   <p v-else-if="!statusLoading&&!statusError" class="ea-empty">暂无自动调度项。满足依赖与人工拍板后，仅会为符合条件的工作生成候选或方案，不会自动采纳、完成或拍板。</p>
  </div>

  <p class="ea-footnote">自动调度只生成候选/方案；不自动采纳、不标记完成、不代替拍板。历史失败或过期项请到现有协作运行页人工处理；暂停不会取消已提交或运行中的任务。</p>
 </div>
</section>
</template>
<style scoped>
.expert-automation{--ea-ink:var(--ink,#18213D);--ea-muted:var(--muted,#596781);--ea-line:var(--line,#DFE5F0);--ea-accent:var(--accent,#5146E5);--ea-accent-strong:var(--accent-strong,#4338D1);--ea-soft:var(--soft,#EEEDFF);--ea-green:var(--green,#08775D);display:flex;flex-direction:column;gap:0;min-width:0;max-width:100%;margin:0 0 12px;padding:8px 12px;border:1px solid var(--ea-line);border-radius:14px;background:#fff;color:var(--ea-ink);box-shadow:0 1px 2px rgba(24,33,61,.04)}
.expert-automation.expanded{padding-bottom:12px}
.ea-bar{display:flex;align-items:center;justify-content:space-between;gap:7px 10px;flex-wrap:wrap;min-width:0;min-height:40px}
.ea-bar-main{display:flex;align-items:center;gap:7px 8px;flex-wrap:wrap;flex:1 1 300px;min-width:0}
.ea-icon{display:grid;place-items:center;width:28px;height:28px;flex:none;border-radius:8px;background:var(--ea-soft);color:var(--ea-accent)}
.ea-bar h2{margin:0;font-size:14px;font-weight:650;line-height:1.4;color:var(--ea-ink);white-space:nowrap}
.ea-chip{display:inline-flex;align-items:center;min-height:22px;padding:2px 8px;border:1px solid #E4E9F2;border-radius:999px;background:#F6F8FC;color:#58657E;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.ea-status.tone-info{border-color:#D5D1FB;background:#F5F4FF;color:#423BA3}
.ea-status.tone-warning{border-color:#F0DCC0;background:#FFF8ED;color:#85551F}
.ea-status.tone-danger{border-color:#F4D4CB;background:#FDF3EF;color:#963A29}
.ea-status.tone-success{border-color:#C9E6DB;background:#F1FAF6;color:#24624E}
.ea-status.tone-neutral{border-color:#E4E9F2;background:#F6F8FC;color:#58657E}
.ea-usage-inline{font-size:12px;font-weight:500;line-height:1.5;color:#68748B;white-space:nowrap;font-variant-numeric:tabular-nums}
.ea-bar-actions{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;flex:none;min-width:0}
.expert-automation .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:0 1 auto;min-height:36px;padding:0 12px;border:1px solid var(--ea-line);border-radius:10px;background:#fff;color:#35415C;font:inherit;font-size:13px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.expert-automation .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.expert-automation .btn.primary{border-color:var(--ea-accent);background:var(--ea-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.expert-automation .btn.primary:hover:not(:disabled){border-color:var(--ea-accent-strong);background:var(--ea-accent-strong)}
.expert-automation .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.expert-automation .btn:focus-visible{outline:2px solid var(--ea-accent);outline-offset:2px}
.ea-bar-btn{min-height:34px!important;padding:0 10px!important;font-size:12.5px!important}
.ea-pending-link{display:inline-flex;align-items:center;gap:4px;min-height:34px;padding:0 4px;border-radius:7px;color:var(--ea-accent);font-size:12.5px;font-weight:600;line-height:1.4;text-decoration:none;white-space:nowrap}
.ea-pending-link:hover{color:var(--ea-accent-strong);text-decoration:underline;text-underline-offset:2px}
.ea-pending-link:focus-visible{outline:2px solid var(--ea-accent);outline-offset:2px}
.ea-toggle{display:inline-flex;align-items:center;justify-content:center;gap:5px;flex:none;min-height:36px;padding:0 11px;border:1px solid #CFCAF8;border-radius:10px;background:var(--ea-soft);color:#3B30C7;font:inherit;font-size:12.5px;font-weight:650;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.ea-toggle:hover{border-color:#B5AEF4;background:#E7E5FF;box-shadow:0 3px 9px rgba(81,70,229,.12)}
.ea-toggle:focus-visible{outline:2px solid var(--ea-accent);outline-offset:2px}
.ea-toggle svg:last-child{transition:transform .18s ease}
.expert-automation.expanded .ea-toggle{border-color:var(--ea-accent);background:#fff}
.expert-automation.expanded .ea-toggle svg:last-child{transform:rotate(180deg)}
.ea-body{display:flex;flex-direction:column;gap:9px;min-width:0;margin-top:8px;padding-top:9px;border-top:1px solid #EEF1F6}
.ea-body-head{display:flex;align-items:flex-start;justify-content:space-between;gap:7px 12px;flex-wrap:wrap;min-width:0}
.ea-sub{margin:0;flex:1 1 300px;min-width:0;font-size:12.5px;line-height:1.6;color:var(--ea-muted);overflow-wrap:anywhere}
.ea-links{display:flex;align-items:center;gap:4px 10px;flex-wrap:wrap;flex:none}
.ea-link{display:inline-flex;align-items:center;gap:4px;min-height:32px;padding:2px 0;color:var(--ea-accent);font-size:12px;font-weight:600;line-height:1.4;text-decoration:none;white-space:nowrap}
.ea-link:hover{color:var(--ea-accent-strong);text-decoration:underline;text-underline-offset:2px}
.ea-link:focus-visible{outline:2px solid var(--ea-accent);outline-offset:2px;border-radius:5px}
.ea-inactive-note{margin:0;padding:8px 10px;border:1px solid #F0DCC0;border-radius:9px;background:#FFF9EF;color:#7A5312;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.ea-usage-detail{display:flex;flex-direction:column;gap:5px;min-width:0}
.ea-progress{display:block;width:100%;height:6px;border-radius:999px;background:#E8ECF5;overflow:hidden}
.ea-progress>span{display:block;width:0;height:100%;border-radius:999px;background:var(--ea-accent);transition:width .25s ease}
.ea-progress.full>span{background:#C9822D}
.ea-usage-meta{display:flex;align-items:baseline;gap:4px 10px;flex-wrap:wrap;min-width:0;font-size:12px;line-height:1.55;color:#66738A}
.ea-paused-note{color:#85551F;overflow-wrap:anywhere}
.ea-refreshing{color:#66738A}
.ea-manual-note{margin:0;padding:8px 10px;border:1px solid #E8ECF4;border-radius:9px;background:#FAFBFE;color:#5E6A82;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.ea-live-note{margin:0;padding:8px 10px;border:1px solid #F0DCC0;border-radius:9px;background:#FFF9EF;color:#7A5312;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.ea-form{display:flex;flex-direction:column;gap:8px;min-width:0;margin:0}
.ea-fields{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:8px 10px;align-items:start;min-width:0}
.ea-field{display:flex;flex-direction:column;gap:5px;min-width:0;margin:0;font-size:12.5px;font-weight:600;line-height:1.45;color:#3C4962}
.ea-field>span:first-child{display:block}
.ea-field select,.ea-field input{display:block;width:100%;min-width:0;max-width:100%;min-height:38px;margin:0;padding:8px 10px;border:1px solid var(--ea-line);border-radius:10px;background:#fff;color:var(--ea-ink);font:inherit;font-size:13px;font-weight:500;line-height:1.45;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.ea-field select{padding-right:28px;cursor:pointer}
.ea-field select:focus-visible,.ea-field input:focus-visible{outline:none;border-color:var(--ea-accent);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.ea-field select:disabled,.ea-field input:disabled{background:#F4F6FA;color:#8792A7;cursor:not-allowed}
.ea-field input[aria-invalid='true']{border-color:#D69284;background:#FFF9F7}
.ea-field input[type=number]{appearance:textfield;-moz-appearance:textfield}
.ea-field input[type=number]::-webkit-outer-spin-button,.ea-field input[type=number]::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
.ea-limit-input{display:flex;align-items:center;gap:6px;min-width:0}
.ea-limit-input em{flex:none;padding:2px 6px;border-radius:6px;background:#F0F3F8;color:#6C7790;font-size:12px;font-style:normal;font-weight:600;line-height:1.5;white-space:nowrap}
.ea-field small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.55;color:#6B778E;overflow-wrap:anywhere}
.ea-field small.error{color:#963A29}
.ea-consent{padding:8px 10px;border:1px solid #F0DCC0;border-radius:9px;background:#FFF9EF;min-width:0}
.ea-check{display:flex;align-items:flex-start;gap:8px;min-width:0;margin:0;font-size:12.5px;font-weight:500;line-height:1.65;color:#6E4B1E;cursor:pointer}
.ea-check input{width:17px;height:17px;min-height:17px;margin:1px 0 0;flex:none;accent-color:var(--ea-accent);box-sizing:border-box}
.ea-check span{min-width:0;overflow-wrap:anywhere}
.ea-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.ea-saving{font-size:12px;line-height:1.5;color:#66738A}
.ea-error{display:flex;align-items:flex-start;gap:7px;flex-wrap:wrap;min-width:0;margin-top:7px;padding:8px 10px;border:1px solid #F4D4CB;border-radius:9px;background:#FDF3EF;color:#963A29;font-size:12.5px;line-height:1.65}
.ea-error>svg{margin-top:2px;flex:none}
.ea-error-copy{flex:1 1 220px;min-width:0;overflow-wrap:anywhere}
.ea-retry{flex:none;min-height:30px;padding:2px 0;border:0;border-radius:5px;background:transparent;color:#963A29;font:inherit;font-size:12px;font-weight:650;line-height:1.4;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.ea-retry:disabled{opacity:.48;cursor:not-allowed}
.ea-retry:focus-visible{outline:2px solid var(--ea-accent);outline-offset:2px}
.ea-items-wrap{display:flex;flex-direction:column;gap:7px;min-width:0;padding-top:8px;border-top:1px solid #EEF1F6}
.ea-items-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12.5px;font-weight:600;line-height:1.5;color:#4B5872}
.ea-items-head small{font-size:12px;font-weight:400;color:#6F7C93}
.ea-items{display:flex;flex-direction:column;gap:6px;min-width:0;max-height:206px;overflow:auto;padding:0 2px 2px 0;scrollbar-width:thin}
.ea-item{display:flex;align-items:flex-start;justify-content:space-between;gap:5px 10px;flex-wrap:wrap;min-width:0;padding:8px 10px;border:1px solid #E8ECF4;border-radius:10px;background:#FAFBFE}
.ea-item-main{display:flex;align-items:center;gap:5px 7px;flex-wrap:wrap;flex:1 1 220px;min-width:0}
.ea-node-id{flex:none;padding:2px 6px;border-radius:6px;background:var(--ea-soft);color:#423BA3;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:700;line-height:1.45}
.ea-item-main b{min-width:0;font-size:13px;font-weight:600;line-height:1.45;color:var(--ea-ink);overflow-wrap:anywhere}
.ea-role{min-width:0;font-size:12px;line-height:1.5;color:#637089;overflow-wrap:anywhere}
.ea-item-status{flex:none;padding:2px 8px;border:1px solid #E4E9F2;border-radius:999px;background:#F4F6FA;color:#58657E;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.ea-item-status.tone-info{border-color:#D5D1FB;background:#F5F4FF;color:#423BA3}
.ea-item-status.tone-warning{border-color:#F0DCC0;background:#FFF8ED;color:#85551F}
.ea-item-status.tone-danger{border-color:#F4D4CB;background:#FDF3EF;color:#963A29}
.ea-item-status.tone-success{border-color:#C9E6DB;background:#F1FAF6;color:#24624E}
.ea-item-status.tone-neutral{border-color:#E4E9F2;background:#F4F6FA;color:#58657E}
.ea-item-meta{display:flex;flex:1 1 100%;flex-direction:column;gap:2px;min-width:0;font-size:12px;line-height:1.55;color:#66738A;overflow-wrap:anywhere}
.ea-consult{min-width:0;overflow-wrap:anywhere}
.ea-reason{color:#7C5A22;overflow-wrap:anywhere}
.ea-item-side{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap;margin-left:auto;min-width:0}
.ea-run-id{max-width:150px;overflow:hidden;color:#7B869C;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.45;text-overflow:ellipsis;white-space:nowrap}
.ea-item-link{display:inline-flex;align-items:center;gap:4px;min-height:30px;padding:2px 0;color:var(--ea-accent);font-size:12px;font-weight:600;line-height:1.4;text-decoration:none;white-space:nowrap}
.ea-item-link:hover{color:var(--ea-accent-strong);text-decoration:underline;text-underline-offset:2px}
.ea-item-link:focus-visible{outline:2px solid var(--ea-accent);outline-offset:2px;border-radius:5px}
.ea-empty{margin:0;padding:9px 10px;border:1px dashed #CFD7E7;border-radius:10px;background:#FAFBFE;color:#5E6A82;font-size:12.5px;line-height:1.65;overflow-wrap:anywhere}
.ea-footnote{margin:0;padding-top:7px;border-top:1px solid #EEF1F6;color:#68758C;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
@media(max-width:700px){
 .expert-automation{padding:8px 10px}
 .ea-bar-main{flex-basis:100%}
 .ea-bar-actions{width:100%;justify-content:flex-start}
 .ea-bar h2{font-size:13.5px}
 .ea-bar .btn,.ea-toggle,.ea-pending-link,.ea-link{min-height:40px}
 .ea-fields{grid-template-columns:minmax(0,1fr)}
 .ea-field select,.ea-field input{min-height:44px;font-size:16px}
 .ea-actions .btn{flex:1 1 auto;min-height:42px}
 .ea-actions .btn.primary{flex:1 1 100%}
 .ea-items{max-height:250px}
 .ea-check{min-height:40px}
 .ea-item-link{min-height:38px}
}
@media(max-width:420px){
 .ea-icon{width:26px;height:26px}
 .ea-bar-actions{gap:6px}
 .ea-toggle{flex:1 1 auto}
 .ea-pending-link{flex:1 1 auto;justify-content:center}
 .ea-bar-btn{flex:1 1 auto}
 .ea-actions .btn{flex:1 1 100%;min-height:44px}
 .ea-item{padding:8px}
 .ea-item-side{width:100%;justify-content:space-between}
}
@media(prefers-reduced-motion:reduce){
 .ea-progress>span,.expert-automation .btn,.ea-field select,.ea-field input,.ea-toggle,.ea-toggle svg:last-child{transition:none}
}
</style>
