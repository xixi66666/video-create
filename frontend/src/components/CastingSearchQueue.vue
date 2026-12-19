<script setup lang="ts">
import {computed,onBeforeUnmount,reactive,ref,watch} from 'vue'
import Icon from './Icon.vue'
import {speechVoiceRequest,type CharacterSearchCandidate} from '../lib/character-library'
import {
 MAX_CASTING_SEARCH_BATCH,
 buildCastingSearchQueue,
 castingSearchRequest,
 runCastingSearchBatch,
 toggleCastingBatchGap,
 toggleCastingGapSpeaker,
 type CastingBatchGap,
 type CastingSearch,
 type CastingSearchBatchFailure,
 type CastingSearchBatchResult,
 type CastingSearchGap,
 type CastingSearchStopReason,
 type CastingSearchUsePayload,
} from '../lib/casting-search'

const props=defineProps<{planKey:string;searches:CastingSearch[]}>()
const emit=defineEmits<{use:[payload:CastingSearchUsePayload]}>()

const queue=computed(()=>buildCastingSearchQueue(props.searches))
const queueSignature=computed(()=>queue.value.gaps.map(gap=>`${gap.key}|${gap.issue}|${gap.speakers.join(',')}`).join('\n'))
const selectedKeys=ref<string[]>([])
const selectWarning=ref('')
const roleDrafts=reactive<Record<string,string[]>>({})
const consent=ref(false)
const running=ref(false)
const results=ref<CastingSearchBatchResult[]>([])
const failures=ref<CastingSearchBatchFailure[]>([])
const stopReason=ref<CastingSearchStopReason>('')
const stopMessage=ref('')
let alive=true
let runToken=0

const selectedGaps=computed<CastingSearchGap[]>(()=>{
 const byKey=new Map(queue.value.gaps.map(gap=>[gap.key,gap]))
 return selectedKeys.value.map(key=>byKey.get(key)).filter((gap):gap is CastingSearchGap=>!!gap&&!gap.issue)
})
const missingRoles=computed(()=>selectedGaps.value.filter(gap=>gapRoles(gap).length===0))
const batchGaps=computed<CastingBatchGap[]>(()=>selectedGaps.value.map(gap=>({key:gap.key,kind:gap.kind,query:gap.query,speakers:gapRoles(gap)})))
const allKnownSpeakers=computed(()=>[...new Set(queue.value.gaps.flatMap(gap=>gap.speakers))])
const batchPreview=computed(()=>selectedGaps.value.map(gap=>{
 let request:ReturnType<typeof castingSearchRequest>|null=null
 try{request=castingSearchRequest(gap.query,gap.kind,true)}catch{request=null}
 return {gap,roles:gapRoles(gap),request}
}))
const batchReady=computed(()=>batchGaps.value.length>0&&batchGaps.value.length<=MAX_CASTING_SEARCH_BATCH&&missingRoles.value.length===0)
const canRun=computed(()=>consent.value&&batchReady.value&&!running.value)
const validGapCount=computed(()=>queue.value.gaps.filter(gap=>!gap.issue).length)

function gapRoles(gap:CastingSearchGap):string[]{
 const draft=roleDrafts[gap.key]
 if(!draft)return [...gap.speakers]
 const allowed=new Set(gap.speakers)
 return draft.filter(name=>allowed.has(name))
}
function isGapSelected(key:string){return selectedKeys.value.includes(key)}
function clearBatchNotice(){stopReason.value='';stopMessage.value=''}

function resetPlanState(){
 runToken++
 running.value=false
 consent.value=false
 selectedKeys.value=[]
 selectWarning.value=''
 clearBatchNotice()
 results.value=[]
 failures.value=[]
 for(const key of Object.keys(roleDrafts))delete roleDrafts[key]
}

watch(()=>props.planKey,()=>{resetPlanState()})
watch(queueSignature,()=>{resetPlanState()})

function toggleGap(gap:CastingSearchGap){
 if(running.value||gap.issue)return
 const next=toggleCastingBatchGap(selectedKeys.value,gap.key)
 selectedKeys.value=next.selected
 selectWarning.value=next.warning
 consent.value=false
 clearBatchNotice()
}
function toggleRole(gap:CastingSearchGap,speaker:string){
 if(running.value||gap.issue)return
 roleDrafts[gap.key]=toggleCastingGapSpeaker(gapRoles(gap),speaker,gap.speakers)
 consent.value=false
 clearBatchNotice()
}
function selectFirstBatch(){
 if(running.value)return
 selectedKeys.value=queue.value.gaps.filter(gap=>!gap.issue).slice(0,MAX_CASTING_SEARCH_BATCH).map(gap=>gap.key)
 selectWarning.value=''
 consent.value=false
 clearBatchNotice()
 for(const key of Object.keys(roleDrafts))delete roleDrafts[key]
}
function clearSelection(){
 if(running.value)return
 selectedKeys.value=[]
 selectWarning.value=''
 consent.value=false
 clearBatchNotice()
}

async function runBatch(){
 if(running.value||!canRun.value)return
 const planKey=props.planKey
 const gaps=batchGaps.value.map(item=>({...item,speakers:[...item.speakers]}))
 if(!gaps.length||gaps.length>MAX_CASTING_SEARCH_BATCH)return
 const token=++runToken
 running.value=true
 consent.value=false
 results.value=[]
 failures.value=[]
 clearBatchNotice()
 try{
  const outcome=await runCastingSearchBatch({
   gaps,
   confirmed:true,
   knownSpeakers:allKnownSpeakers.value,
   isActive:()=>alive&&token===runToken&&props.planKey===planKey,
   send:request=>speechVoiceRequest(request),
  })
  if(!alive||token!==runToken||props.planKey!==planKey)return
  results.value=outcome.results
  failures.value=outcome.failures
  if(!outcome.ok){
   stopReason.value=outcome.stopReason
   stopMessage.value=outcome.error
   return
  }
  if(outcome.stopReason==='rate-limit'){
   stopReason.value='rate-limit'
   stopMessage.value=`已因限流立即停止后续查询${outcome.pendingKeys.length?`，剩余 ${outcome.pendingKeys.length} 个查询未发送`:''}；不会自动重试。`
  }
 }finally{
  if(alive&&token===runToken&&props.planKey===planKey)running.value=false
 }
}

function emitUse(result:CastingSearchBatchResult,speaker:string,candidate:CharacterSearchCandidate){
 emit('use',{speaker,kind:result.kind,query:result.query,candidate})
}

onBeforeUnmount(()=>{alive=false;runToken++})
</script>
<template>
<section class="casting-search-queue" aria-labelledby="casting-search-queue-heading">
 <header class="csq-head">
  <div>
   <h3 id="casting-search-queue-heading"><Icon name="Search" :size="16"/>AI 素材搜索队列</h3>
   <p>按计划缺口查找授权库缺少的角色素材；缺口已按类型与检索词去重，可选择具体角色。声音使用可信研究服务，肖像使用 Wikimedia Commons；只有你在下方逐批明确勾选确认后才会串行调用现有 <code>character_search</code>，单次最多 {{ MAX_CASTING_SEARCH_BATCH }} 个不同查询，限流立即停止、失败可见且不会自动重试。本队列不自动下载、授权或入库。</p>
  </div>
  <span class="csq-tag">{{ queue.gaps.length }} 个去重缺口 · 本批上限 {{ MAX_CASTING_SEARCH_BATCH }}</span>
 </header>

 <ul v-if="queue.warnings.length" class="csq-warnings" role="status">
  <li v-for="(warning,index) in queue.warnings" :key="index">{{ warning }}</li>
 </ul>
 <p v-if="!queue.gaps.length" class="csq-empty">当前计划没有需要外部搜索的缺口。</p>

 <template v-else>
  <div class="csq-toolbar">
   <button type="button" class="btn" :disabled="running || !validGapCount" @click="selectFirstBatch">选择前 {{ MAX_CASTING_SEARCH_BATCH }} 个有效查询</button>
   <button type="button" class="btn" :disabled="running || !selectedKeys.length" @click="clearSelection">清空本批选择</button>
   <span class="csq-muted">已选 {{ selectedKeys.length }} / {{ MAX_CASTING_SEARCH_BATCH }} 个不同查询；勾选仅用于组批，仍需下方明确确认才会发送。</span>
  </div>
  <p v-if="selectWarning" class="csq-alert" role="alert">{{ selectWarning }}</p>

  <ul class="csq-gap-list">
   <li v-for="gap in queue.gaps" :key="gap.key" :class="['csq-gap',{selected:isGapSelected(gap.key),invalid:!!gap.issue}]">
    <div class="csq-gap-main">
     <label class="csq-check csq-gap-check">
      <input type="checkbox" :checked="isGapSelected(gap.key)" :disabled="running || !!gap.issue" :aria-label="'加入本批：' + gap.query" @change="toggleGap(gap)">
      <span class="csq-gap-title">
       <span :class="['csq-kind',gap.kind]">{{ gap.kind==='voice'?'声音缺口':'肖像缺口' }}</span>
       <b>{{ gap.query }}</b>
      </span>
     </label>
     <p class="csq-gap-meta">
      <span>检索来源：{{ gap.provider==='commons'?'Wikimedia Commons 免费公开图片':'可信研究服务（默认）' }}</span>
      <span>可选择具体角色：</span>
     </p>
     <div class="csq-role-list">
      <label v-for="speaker in gap.speakers" :key="speaker" class="csq-check csq-role">
       <input type="checkbox" :checked="gapRoles(gap).includes(speaker)" :disabled="running || !!gap.issue" :aria-label="'角色：' + speaker" @change="toggleRole(gap,speaker)">
       <span>{{ speaker }}</span>
      </label>
     </div>
     <p v-if="gap.issue" class="csq-alert" role="alert">{{ gap.issue }}（该缺口不会外发）</p>
    </div>
   </li>
  </ul>

  <div class="csq-preview-box">
   <h4><Icon name="ShieldCheck" :size="15"/>本批外发内容预览</h4>
   <p v-if="!selectedKeys.length" class="csq-muted">尚未选择本批查询。请先勾选最多 {{ MAX_CASTING_SEARCH_BATCH }} 个缺口，再勾选下方确认。</p>
   <template v-else>
    <p v-if="missingRoles.length" class="csq-alert" role="alert">{{ missingRoles.map(gap=>'「'+gap.query+'」').join('、') }} 未选择具体角色，请至少勾选一个角色。</p>
    <div v-for="item in batchPreview" :key="item.gap.key" class="csq-preview-item">
     <p class="csq-preview-target">对应角色：{{ item.roles.length?item.roles.join('、'):'未选择' }} · 提交到 POST /api/v1/speech/voice</p>
     <pre v-if="item.request">{{ JSON.stringify(item.request,null,2) }}</pre>
    </div>
    <label class="csq-check csq-consent">
     <input v-model="consent" type="checkbox" :disabled="running || !batchReady">
     <span>我确认由我主动发起本批外部素材搜索（共 {{ batchGaps.length }} 个不同查询），并同意按顺序逐个提交上述检索词；不自动重试。</span>
    </label>
    <div class="csq-actions">
     <button type="button" class="btn primary" :disabled="!canRun" @click="runBatch"><Icon name="Search" :size="14"/>{{ running?'本批搜索中…':'确认搜索本批（' + batchGaps.length + ' 个查询）' }}</button>
     <span class="csq-muted">未勾选确认不会发送；单次最多 {{ MAX_CASTING_SEARCH_BATCH }} 个不同查询。</span>
    </div>
   </template>
  </div>

  <p v-if="running" class="csq-status" role="status">正在按顺序逐个请求现有 character_search；如遇限流会立即停止后续查询，不会自动重试。</p>
  <p v-if="stopMessage" :class="['csq-alert','csq-stop',{limited:stopReason==='rate-limit'}]" role="alert">{{ stopMessage }}</p>

  <section v-if="failures.length" class="csq-failures" aria-label="搜索失败">
   <h4><Icon name="AlertCircle" :size="15"/>搜索失败（不会自动重试）</h4>
   <ul>
    <li v-for="(failure,index) in failures" :key="failure.key + '|' + index">
     <b>{{ failure.kind==='portrait'?'肖像':'声音' }} · {{ failure.query }}</b>
     <span v-if="failure.speakers.length">（{{ failure.speakers.join('、') }}）</span>
     <span class="csq-failure-message">{{ failure.message }}</span>
     <span v-if="failure.rateLimited" class="csq-badge danger">限流</span>
    </li>
   </ul>
  </section>

  <section v-if="results.length" class="csq-results" aria-label="搜索结果">
   <h4><Icon name="FolderSearch" :size="15"/>本批候选结果</h4>
   <article v-for="result in results" :key="result.key" class="csq-result-group">
    <header>
     <div>
      <span :class="['csq-kind',result.kind]">{{ result.kind==='voice'?'声音':'肖像' }}</span>
      <b>{{ result.query }}</b>
      <small>对应角色：{{ result.speakers.join('、') }}</small>
     </div>
     <span class="csq-muted">{{ result.candidates.length }} 个合规候选</span>
    </header>
    <p v-if="result.note" class="csq-note"><Icon name="Info" :size="14"/><span>{{ result.note }}</span></p>
    <p v-if="result.hiddenCandidates" class="csq-muted">已隐藏 {{ result.hiddenCandidates }} 个链接不安全或许可不合规的候选，不会交给选角。</p>
    <p v-if="!result.candidates.length" class="csq-muted">没有返回合规候选；未自动重试或改用其他来源。</p>
    <ul v-else class="csq-candidate-list">
     <li v-for="(candidate,index) in result.candidates" :key="candidate.safeUrl || index" class="csq-candidate">
      <div class="csq-candidate-main">
       <b>{{ candidate.title }}</b>
       <p v-if="candidate.snippet">{{ candidate.snippet }}</p>
       <div class="csq-candidate-meta">
        <span class="csq-badge success">许可：{{ candidate.license || '未注明（需人工核实）' }}</span>
        <span v-if="candidate.author" class="csq-author">署名：{{ candidate.author }}</span>
        <span v-if="candidate.pageId" class="csq-muted">Commons #{{ candidate.pageId }}</span>
       </div>
       <a :href="candidate.safeUrl" target="_blank" rel="noopener noreferrer" class="text-link"><Icon name="ExternalLink" :size="13"/>打开来源网页</a>
       <code class="csq-source-url">{{ candidate.safeUrl }}</code>
      </div>
      <div class="csq-use-actions">
       <button v-for="speaker in result.speakers" :key="speaker" type="button" class="btn" @click="emitUse(result,speaker,candidate)"><Icon name="UserRoundCheck" :size="14"/>交给「{{ speaker }}」</button>
      </div>
     </li>
    </ul>
   </article>
   <p class="csq-muted">点击「交给」只会把候选信息交给选角流程；本队列不会下载图片或音视频，也不会自动入库、授权或提交生成。</p>
  </section>
 </template>
</section>
</template>
<style scoped>
.casting-search-queue{background:#fff;border:1px solid #e4e7ef;border-radius:14px;padding:20px;min-width:0}
.csq-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.csq-head h3{display:flex;align-items:center;gap:8px;margin:0;font-size:15px;font-weight:600;color:#2c352b}
.csq-head p{margin:7px 0 0;font-size:11px;line-height:1.8;color:#667084;max-width:86ch}
.csq-head code{font-family:Consolas,monospace;font-size:10px;background:#f2f4f8;border-radius:4px;padding:1px 4px;color:#3f4a63}
.csq-tag{font-size:11px;color:#605390;background:#f1eef9;border-radius:20px;padding:4px 9px;white-space:nowrap}
.csq-warnings{margin:12px 0 0;padding:10px 12px 10px 26px;border-radius:8px;background:#fff7e8;color:#825b22;font-size:11px;line-height:1.7}
.csq-empty{margin:14px 0 0;padding:14px;border:1px dashed #d9deea;border-radius:10px;background:#fafbfd;font-size:12px;color:#4d566b}
.csq-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:16px}
.csq-muted{font-size:11px;line-height:1.7;color:#7b8496}
.csq-gap-list{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:10px}
.csq-gap{border:1px solid #e6e9f1;border-radius:10px;padding:12px 14px;background:#fff;min-width:0}
.csq-gap.selected{border-color:#cfd9ee;background:#f8faff}
.csq-gap.invalid{background:#fffaf5;border-color:#f0dfd0}
.csq-gap-main{display:flex;flex-direction:column;gap:7px;min-width:0}
.csq-check{display:flex;align-items:flex-start;gap:8px;font-size:11px;line-height:1.7;color:#4f586c;font-weight:400;min-width:0}
.csq-check input{margin-top:3px;flex:none}
.csq-gap-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.csq-gap-title b{font-size:12px;line-height:1.6;color:#2d3546;overflow-wrap:anywhere}
.csq-kind{font-size:10px;border-radius:20px;padding:2px 8px;white-space:nowrap;border:1px solid #dce6f6;background:#eef3fb;color:#3f5f8a}
.csq-kind.portrait{border-color:#e5dccf;background:#f9f4ec;color:#7b6234}
.csq-gap-meta{margin:0;display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11px;line-height:1.7;color:#687285}
.csq-role-list{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.csq-role{border:1px solid #e7eaf2;border-radius:20px;padding:2px 10px;background:#fafbfd}
.csq-role span{font-size:11px;color:#3f485b}
.csq-preview-box{margin-top:14px;border:1px solid #e1e5f3;background:#f6f8fe;border-radius:10px;padding:14px;display:flex;flex-direction:column;gap:10px;min-width:0}
.csq-preview-box h4{display:flex;align-items:center;gap:7px;margin:0;font-size:13px;color:#3e4664}
.csq-preview-item{display:flex;flex-direction:column;gap:6px;min-width:0}
.csq-preview-target{margin:0;font-size:11px;line-height:1.7;color:#5e6880;overflow-wrap:anywhere}
.csq-preview-item pre{margin:0;padding:10px 12px;border-radius:8px;background:#fff;border:1px solid #e7eaf5;font-size:10px;line-height:1.7;color:#414a63;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.csq-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.csq-status{margin:12px 0 0;font-size:11px;line-height:1.7;color:#5c657a}
.csq-alert{margin:0;padding:10px 12px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.csq-alert.csq-stop{margin-top:12px}
.csq-alert.csq-stop.limited{font-weight:600}
.csq-failures,.csq-results{margin-top:14px;border-top:1px solid #edf0f5;padding-top:12px;min-width:0}
.csq-failures h4,.csq-results h4{display:flex;align-items:center;gap:7px;margin:0 0 8px;font-size:13px;color:#30384c}
.csq-failures ul{margin:0;padding-left:17px;display:grid;gap:6px}
.csq-failures li{font-size:11px;line-height:1.7;color:#8a4428;overflow-wrap:anywhere}
.csq-failure-message{margin-left:6px}
.csq-badge{display:inline-block;font-size:10px;line-height:1.5;border-radius:20px;padding:2px 8px;white-space:nowrap}
.csq-badge.success{background:#edf5ef;color:#356b56;border:1px solid #d5e8db}
.csq-badge.danger{background:#fff2ed;color:#a04428;border:1px solid #f0d9d0;margin-left:6px}
.csq-result-group{border:1px solid #e6e9f1;border-radius:10px;padding:12px 14px;background:#fff;display:flex;flex-direction:column;gap:8px;margin-bottom:10px;min-width:0}
.csq-result-group header{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.csq-result-group header>div{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.csq-result-group header b{font-size:12px;color:#2d3546;overflow-wrap:anywhere}
.csq-result-group header small{font-size:10px;color:#687285;overflow-wrap:anywhere}
.csq-note{display:flex;align-items:flex-start;gap:7px;margin:0;padding:9px 11px;border-radius:8px;background:#f4f5fb;color:#5f6880;font-size:11px;line-height:1.7;overflow-wrap:anywhere}
.csq-note svg{margin-top:2px;flex:none}
.csq-candidate-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.csq-candidate{border:1px solid #e7eaf2;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:9px;min-width:0;background:#fff}
.csq-candidate-main{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.csq-candidate-main>b{font-size:12px;line-height:1.6;color:#2d3546;overflow-wrap:anywhere}
.csq-candidate-main p{margin:0;font-size:11px;line-height:1.7;color:#667084;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.csq-candidate-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.csq-author{font-size:10px;line-height:1.5;color:#5f6880;overflow-wrap:anywhere}
.csq-source-url{display:block;font-family:Consolas,monospace;font-size:9px;line-height:1.6;color:#6b746e;background:#f5f6fa;border-radius:5px;padding:4px 6px;overflow-wrap:anywhere}
.csq-use-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.csq-use-actions .btn{display:inline-flex;align-items:center;gap:6px;min-height:32px;padding:6px 10px;font-size:11px}
@media(max-width:760px){
 .casting-search-queue{padding:16px}
 .csq-toolbar{align-items:stretch;flex-direction:column}
 .csq-toolbar .btn{width:100%}
 .csq-candidate-list{grid-template-columns:1fr}
 .csq-actions .btn{flex:1 1 auto}
 .csq-use-actions .btn{flex:1 1 auto;justify-content:center}
}
</style>
