<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import {RouterLink} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import CastingSearchQueue from './CastingSearchQueue.vue'
import {buildCastingPlan,prepareCastingBatch,type CastingPlanRow} from '../lib/casting-plan'
import {buildVoiceCastCommand,type SmartCastingInput} from '../lib/smart-casting'
import {safeCandidateLink,type CharacterSearchCandidate} from '../lib/character-library'

type QueueKind='voice'|'portrait'
interface QueueUse {speaker:string;kind:QueueKind;query:string;candidate:CharacterSearchCandidate}

const props=withDefaults(defineProps<{projectId:string;input:SmartCastingInput;nodeId?:string}>(),{nodeId:'N23'})
const emit=defineEmits<{use:[payload:QueueUse]}>()
const store=useWorkbench()

const plan=computed(()=>buildCastingPlan(props.input))
const selected=ref<string[]>([])
const selectedForPlanKey=ref('')
const applying=ref(false)
const selectedSet=computed(()=>new Set(selected.value))
const expertNodeId=computed(()=>store.catalog.nodes.some(node=>node.id===props.nodeId)?props.nodeId:'N23')

const statusLabels:Record<CastingPlanRow['status'],string>={
 keep:'保持现有',
 recommend:'建议应用',
 review:'需人工复核',
 missing:'缺少可用素材',
}
const actionHint=computed(()=>{
 if(store.connection!=='server')return '远端数据库未连接，不能保存作品选角；不会改用浏览器本地存储。'
 if(!selected.value.length)return '仅「建议应用」的声音档案可在此勾选批量确认；「需人工复核」「缺少可用素材」与已有选角保留的行不会自动替换，可在下方手动逐项核对、补充授权或进行来源检索。'
 return `已勾选 ${selected.value.length} 位说话人；应用时会用当前最新分析再次校验，并只提交一次 SET_VOICE_CAST。`
})

function canSelectRow(row:CastingPlanRow){
 return row.status==='recommend'&&!!row.voice&&row.voice.eligible===true
}
function toggle(speaker:string,checked:boolean){
 if(applying.value||store.saving)return
 const set=new Set(selected.value)
 if(checked)set.add(speaker);else set.delete(speaker)
 selected.value=plan.value.rows.filter(row=>set.has(row.speaker)&&canSelectRow(row)).map(row=>row.speaker)
 selectedForPlanKey.value=selected.value.length?plan.value.key:''
}
function clearSelection(){
 if(applying.value)return
 selected.value=[]
 selectedForPlanKey.value=''
}

watch(()=>[props.projectId,plan.value.key],()=>{selected.value=[];selectedForPlanKey.value=''})
watch(plan,next=>{
 const allowed=new Set(next.rows.filter(canSelectRow).map(row=>row.speaker))
 const filtered=selected.value.filter(speaker=>allowed.has(speaker))
 if(filtered.length!==selected.value.length)selected.value=filtered
 if(!selected.value.length)selectedForPlanKey.value=''
})

function onQueueUse(payload:QueueUse){
 const kind=payload?.kind
 if(kind!=='voice'&&kind!=='portrait'){store.toast('准备队列候选类型无效，未转交素材库预览','error');return}
 const candidate=payload?.candidate
 const safeUrl=candidate?safeCandidateLink(candidate.safeUrl):''
 if(!candidate||!safeUrl){store.toast('准备队列候选缺少安全来源链接，未转交素材库预览','error');return}
 const title=typeof candidate.title==='string'&&candidate.title.trim()?candidate.title.trim():'未命名来源'
 emit('use',{
  speaker:typeof payload.speaker==='string'?payload.speaker.trim():'',
  kind,
  query:typeof payload.query==='string'?payload.query.trim().slice(0,300):'',
  candidate:{...candidate,title,safeUrl,url:safeUrl},
 })
}

async function applySelection(){
 if(applying.value||store.saving)return
 if(store.connection!=='server'){store.toast('远端数据库未连接，不能保存作品选角','error');return}
 const ownerId=props.projectId
 if(!ownerId){store.toast('缺少作品编号，无法应用选角','error');return}
 const planKey=plan.value.key
 if(selectedForPlanKey.value&&selectedForPlanKey.value!==planKey){
  selected.value=[]
  selectedForPlanKey.value=''
  store.toast('当前台词、角色档案或授权已变化，请重新核对并勾选确认后再应用','error')
  return
 }
 const speakers=plan.value.rows.filter(row=>canSelectRow(row)&&selectedSet.value.has(row.speaker)).map(row=>row.speaker)
 if(!speakers.length){store.toast('请先勾选需要应用的声音档案','error');return}
 let prepared
 try{prepared=prepareCastingBatch(props.input,planKey,speakers)}
 catch(error){store.toast(error instanceof Error?error.message:'校验选角失败，请刷新后重试','error');return}
 if(!prepared.ok){store.toast(prepared.error||'当前台词、档案或授权已变化，请重新核对后再应用','error');return}
 if(!Array.isArray(prepared.cast)){store.toast('选角结果无效，未保存','error');return}
 const command=buildVoiceCastCommand(ownerId,prepared.cast)
 applying.value=true
 try{
  const saved=await store.command(command,`已合并应用 ${speakers.length} 项选角`)
  if(saved){
   if(props.projectId!==ownerId)store.toast('作品已切换，选角已保存到原作品','success')
   else if(plan.value.key===planKey){selected.value=[];selectedForPlanKey.value=''}
  }
 }finally{applying.value=false}
}
</script>

<template>
<section class="cp-panel" aria-labelledby="casting-plan-heading">
 <header class="cp-head">
  <div>
   <h3 id="casting-plan-heading"><Icon name="Sparkles" :size="16"/>整部作品 AI 素材准备</h3>
   <p>按当前台词与已复核的 N23 角色建议，逐位说话人匹配授权声音与肖像档案，标出建议、缺口与风险；可在此勾选确认声音选角，并把需要补充的来源交给准备队列和来源检索。</p>
  </div>
  <div class="cp-head-actions">
   <span class="cp-tag">说话人 {{ plan.rows.length }} 位</span>
   <RouterLink v-if="projectId" class="btn" :to="{path:'/runs',query:{projectId,node:expertNodeId}}"><Icon name="Bot" :size="14"/>交给专家（协作运行）</RouterLink>
  </div>
 </header>
 <p class="cp-note">专家入口只打开带作品与节点上下文（{{ expertNodeId }}）的协作运行页，不会自动启动；请在页内核对后由你手动操作。本面板不会自动授权、自动检索、取图、提取、合成或完成任何节点。</p>

 <div v-if="plan.warnings.length" class="cp-warnings" role="status">
  <p v-for="(warning,index) in plan.warnings" :key="index"><Icon name="AlertCircle" :size="14"/><span>{{ warning }}</span></p>
 </div>

 <p v-if="!plan.rows.length" class="cp-empty">当前台词没有可分析的说话人，或尚未读入已复核剧本；请先读取当前台词或在下方填写台词。</p>
 <div v-else class="cp-rows">
  <article v-for="row in plan.rows" :key="row.speaker" class="cp-row">
   <header class="cp-row-head">
    <label v-if="canSelectRow(row)" class="cp-check" :title="'勾选确认后应用「' + row.speaker + '」的声音档案'">
     <input type="checkbox" :checked="selectedSet.has(row.speaker)" :disabled="applying||store.saving||store.connection!=='server'" @change="toggle(row.speaker,($event.target as HTMLInputElement).checked)">
     <b>{{ row.speaker }}</b>
    </label>
    <b v-else>{{ row.speaker }}</b>
    <span :class="['cp-status',row.status]">{{ statusLabels[row.status] }}</span>
   </header>

   <div class="cp-matches">
    <section class="cp-match" aria-label="声音准备">
     <h5><Icon name="AudioLines" :size="14"/>声音</h5>
     <template v-if="row.voice">
      <p class="cp-match-title"><b>{{ row.voice.name }}</b><span :class="['cp-pill',row.voice.eligible?'ok':'bad']">{{ row.voice.eligible?'可用':'不可用' }}</span></p>
      <p class="cp-meta">档案 v{{ row.voice.profileRevision }} · {{ row.voice.roleName || '未绑定声音角色' }}<template v-if="row.voice.roleId">（{{ row.voice.roleId }}）</template><template v-if="row.voice.version"> v{{ row.voice.version }}</template> · 匹配分 {{ row.voice.score }}</p>
      <ul v-if="row.voice.blockers.length" class="cp-risks"><li v-for="(blocker,index) in row.voice.blockers" :key="index">{{ blocker }}</li></ul>
     </template>
     <p v-else class="cp-missing">{{ row.status==='keep' ? '保留已有声音选角，未关联个人档案，不会自动替换。' : '缺少可用的已授权声音档案，需要在下方素材库补充或授权。' }}</p>
    </section>

    <section class="cp-match" aria-label="肖像准备">
     <h5><Icon name="Image" :size="14"/>肖像</h5>
     <template v-if="row.portrait">
      <p class="cp-match-title"><b>{{ row.portrait.name }}</b><span :class="['cp-pill',row.portrait.eligible?'ok':'bad']">{{ row.portrait.eligible?'可用':'不可用' }}</span></p>
      <p class="cp-meta">档案 v{{ row.portrait.profileRevision }} · 肖像素材 {{ row.portrait.assetName || row.portrait.assetId || '未绑定' }} · 匹配分 {{ row.portrait.score }}</p>
      <ul v-if="row.portrait.blockers.length" class="cp-risks"><li v-for="(blocker,index) in row.portrait.blockers" :key="index">{{ blocker }}</li></ul>
     </template>
     <p v-else class="cp-missing">{{ row.status==='keep' ? '已有选角暂无可用关联肖像，需补充肖像素材或人工确认。' : '缺少可用的人物肖像档案，需要在下方素材库补充或授权。' }}</p>
    </section>
   </div>

   <div class="cp-reasons">
    <h5>原因与风险</h5>
    <ul v-if="row.reasons.length"><li v-for="(reason,index) in row.reasons" :key="index">{{ reason }}</li></ul>
    <p v-else class="cp-muted">暂无额外说明。</p>
   </div>
  </article>
 </div>

 <div v-if="plan.rows.length" class="cp-queue">
  <CastingSearchQueue :plan-key="plan.key" :searches="plan.searches" @use="onQueueUse"/>
 </div>

 <footer class="cp-actions">
  <div>
   <p class="cp-action-hint" :class="{warning:store.connection!=='server'}">{{ actionHint }}</p>
   <button v-if="selected.length" type="button" class="text-link cp-clear" :disabled="applying||store.saving" @click="clearSelection">清空勾选</button>
  </div>
  <button type="button" class="btn primary" :disabled="!selected.length||applying||store.saving||store.connection!=='server'" @click="applySelection">
   <Icon name="Check" :size="14"/>{{ applying ? '正在保存…' : '合并应用到作品选角' }}
  </button>
 </footer>
 <p class="cp-note">合并应用会保留其他说话人的原选角，仅应用已勾选且当前仍可用的声音档案，并记录档案 ID 与版本；肖像授权复用与声音选角分开确认，不会自动取图或生成。</p>
</section>
</template>

<style scoped>
.cp-panel{margin:16px 0;padding:18px;border:1px solid #e1e6f2;border-radius:12px;background:#fbfcff;min-width:0}
.cp-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}
.cp-head h3{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:15px;color:#28324a}
.cp-head p{margin:0;font-size:12px;line-height:1.75;color:#657089;max-width:80ch}
.cp-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none}
.cp-head-actions .btn{display:inline-flex;align-items:center;gap:6px;min-height:34px;padding:7px 11px;font-size:12px}
.cp-tag{font-size:11px;color:#495a82;background:#edf2fb;border:1px solid #dbe4f6;border-radius:20px;padding:4px 9px;white-space:nowrap}
.cp-note{margin:9px 0 0;font-size:11px;line-height:1.75;color:#727c90;overflow-wrap:anywhere}
.cp-warnings{display:grid;gap:6px;margin-top:12px;padding:11px 12px;border-radius:9px;background:#fff7e8;border:1px solid #f2e1c2}
.cp-warnings p{display:flex;align-items:flex-start;gap:7px;margin:0;font-size:12px;line-height:1.7;color:#825b22;overflow-wrap:anywhere}
.cp-warnings svg{margin-top:2px;flex:none}
.cp-empty{margin:14px 0 0;padding:14px;border:1px dashed #d9deea;border-radius:10px;background:#fff;font-size:12px;line-height:1.7;color:#5d677c}
.cp-queue{margin-top:14px;min-width:0}
.cp-rows{display:grid;gap:12px;margin-top:14px}
.cp-row{border:1px solid #e6eaf3;border-radius:11px;background:#fff;padding:14px;min-width:0}
.cp-row-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.cp-row-head b{font-size:14px;color:#263047;overflow-wrap:anywhere}
.cp-check{display:inline-flex;align-items:center;gap:8px;cursor:pointer;min-width:0}
.cp-check input{flex:none;width:15px;height:15px;accent-color:#6558a6}
.cp-status{flex:none;font-size:11px;border-radius:20px;padding:3px 9px;white-space:nowrap;border:1px solid #dfe4f0;background:#f3f5fa;color:#58637a}
.cp-status.recommend{background:#eef5ef;border-color:#d5e8d8;color:#356b4a}
.cp-status.review{background:#fff5e8;border-color:#f0dfc4;color:#8a5a2a}
.cp-status.missing{background:#fff0ec;border-color:#f0d3ca;color:#9c4428}
.cp-matches{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:12px}
.cp-match{border:1px solid #edf0f6;border-radius:9px;background:#fafbfd;padding:11px;min-width:0}
.cp-match h5,.cp-reasons h5{margin:0 0 7px;font-size:12px;color:#374258}
.cp-match h5{display:flex;align-items:center;gap:6px}
.cp-match-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin:0;font-size:12px;line-height:1.6;color:#2c364b;overflow-wrap:anywhere}
.cp-pill{flex:none;font-size:10px;border-radius:20px;padding:2px 7px;white-space:nowrap}
.cp-pill.ok{background:#eaf5ef;color:#356b56}
.cp-pill.bad{background:#fff0ec;color:#9c4428}
.cp-meta{margin:6px 0 0;font-size:11px;line-height:1.7;color:#6b7589;overflow-wrap:anywhere}
.cp-risks{margin:6px 0 0;padding-left:17px;display:grid;gap:3px;font-size:11px;line-height:1.7;color:#8a5a2a;overflow-wrap:anywhere}
.cp-missing{margin:0;font-size:12px;line-height:1.7;color:#8a5a2a;overflow-wrap:anywhere}
.cp-reasons{margin-top:11px;padding-top:10px;border-top:1px solid #eef1f6}
.cp-reasons ul{margin:0;padding-left:17px;display:grid;gap:4px;font-size:12px;line-height:1.7;color:#596376;overflow-wrap:anywhere}
.cp-muted{margin:0;font-size:12px;line-height:1.7;color:#788294}
.cp-actions{display:flex;align-items:flex-end;justify-content:space-between;gap:13px;flex-wrap:wrap;margin-top:14px;padding-top:13px;border-top:1px solid #e8ecf4}
.cp-actions>div{flex:1 1 280px;min-width:0}
.cp-action-hint{margin:0;font-size:12px;line-height:1.7;color:#566178;overflow-wrap:anywhere}
.cp-action-hint.warning{color:#9c4428}
.cp-clear{display:inline-block;margin-top:4px;font-size:11px}
.cp-actions .btn.primary{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:8px 14px;font-size:12px;flex:none}
@media(max-width:760px){
 .cp-panel{padding:14px}
 .cp-head-actions{width:100%}
 .cp-head-actions .btn{flex:1 1 auto;justify-content:center}
 .cp-matches{grid-template-columns:1fr}
 .cp-actions{align-items:stretch}
 .cp-actions .btn.primary{width:100%}
}
@media(max-width:420px){
 .cp-head-actions{align-items:stretch;flex-direction:column}
 .cp-tag{align-self:flex-start}
}
</style>
