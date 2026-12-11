<script setup lang="ts">
import {computed,onMounted,onBeforeUnmount,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {uid,blockingReasons} from '../lib/domain'
import type {VisualNeed,VisualBatch} from '../lib/visual-candidates'
import {usesMediaApi,usesCloudMediaApi,usesLtx,visualApi,VisualApiError,type VisualReadiness} from '../lib/visual-api'
const props=defineProps<{projectId:string;need:VisualNeed;batches:VisualBatch[]}>()
const store=useWorkbench()
const ready=ref<VisualReadiness>({online:false,message:'正在检查执行端'})
const jobs=ref<Job[]>([]),batchId=ref(''),count=ref(4),maxCost=ref(0),seed=ref('')
const busy=ref(false),error=ref(''),confirmed=ref(false)
interface Job {id:string;needId:string;batchId:string;state:string;error?:string;seed?:number;supportsCancel?:boolean}
interface Submission {id:string;projectId:string;batchId:string;count:number;maxCostCents:number;expectedVersion:number;seedStart?:number;authorizeProviderCall?:true}
const pending=ref<Submission>()
const labels:Record<string,string>={QUEUED:'排队中',SUBMITTING:'正在提交',SUBMITTED:'已受理',RUNNING:'生成中',UNKNOWN:'受理情况未知',COLLECTION_FAILED:'原件回收失败',CANCEL_REQUESTED:'等待取消确认',CANCELLED:'已取消',FAILED:'失败',SUCCEEDED:'候选已入库'}
const relevant=computed(()=>jobs.value.filter(j=>j.needId===props.need.id)),project=computed(()=>store.state.projects.find(p=>p.id===props.projectId)),reasons=computed(()=>{const node=store.catalog.nodes.find(n=>n.id===props.need.productionNodeId);return project.value&&node?blockingReasons(project.value,node,store.catalog):['请先将需求归类到主体内容或辅助画面']})
const batch=computed(()=>props.batches.find(value=>value.id===batchId.value))
const remote=computed(()=>usesMediaApi(batch.value))
const cloud=computed(()=>usesCloudMediaApi(batch.value))
const ltx=computed(()=>usesLtx(batch.value))
const profile=computed(()=>{
 const model=batch.value?.modelSnapshot
 if(!model||!remote.value)return
 return ready.value.profiles?.find(item=>item.id===model.id&&item.protocol===model.protocol&&item.remoteModelId===model.remoteModelId)
})
const requiredCents=computed(()=>(profile.value?.maxCentsPerSecond??0)*Number(batch.value?.parameters.durationSeconds??0))
const supportsSeed=computed(()=>remote.value?profile.value?.supportsSeed:ready.value.supportsSeed)
const canGenerate=computed(()=>!!batch.value&&ready.value.online&&!reasons.value.length&&!!props.need.productionNodeId&&
 (remote.value?!!profile.value&&confirmed.value:ready.value.profiles===undefined))
let timer:ReturnType<typeof setInterval>,polling=false,disposed=false
watch(()=>props.batches[0]?.id,()=>{if(!pending.value)batchId.value=props.batches[0]?.id??''})
watch([batchId,requiredCents],()=>{if(!pending.value){confirmed.value=false;maxCost.value=requiredCents.value/100}})
async function refresh(){
 if(polling||disposed)return
 if(store.connection!=='server'){
  ready.value={online:false,message:'生成任务需要后端服务，可先手工导入候选'}
  return
 }
 polling=true
 try{
  const [status,list]=await Promise.all([
   visualApi<VisualReadiness>('/readiness'),visualApi<Job[]>('?projectId='+encodeURIComponent(props.projectId)),
  ])
  if(disposed)return
  const changed=list.some(job=>job.state==='SUCCEEDED'&&jobs.value.find(old=>old.id===job.id)?.state!=='SUCCEEDED')
  ready.value=status
  jobs.value=list
  const pendingId=pending.value?.id
  if(pendingId&&list.some(job=>job.id===pendingId+'_0')){
   pending.value=undefined
   confirmed.value=false
   error.value=''
  }
  if(changed)await store.init()
 }catch(e){
  if(!disposed)ready.value={online:false,message:(e as Error).message}
 }finally{polling=false}
}
async function generate(){
 if(busy.value||(!pending.value&&!canGenerate.value))return
 busy.value=true
 error.value=''
 const request=pending.value??{
  id:uid('draw'),projectId:props.projectId,batchId:batchId.value,count:remote.value?1:count.value,
  maxCostCents:Math.round(maxCost.value*100),expectedVersion:store.state.version,
  ...(supportsSeed.value&&seed.value!==''?{seedStart:Number(seed.value)}:{}),
  ...(remote.value?{authorizeProviderCall:true as const}:{}),
 }
 pending.value=request
 try{
  await visualApi('',request)
  pending.value=undefined
  confirmed.value=false
  store.toast('生成任务已排队。结果会进入候选区，等待你筛选。')
  await refresh()
 }catch(e){
  if(e instanceof VisualApiError&&e.status<500){
   pending.value=undefined
   error.value=e.message
   if(e.status===409)await store.init()
  }else if(pending.value?.id===request.id){
   error.value='未收到受理结果。可核对这次提交，继续使用原任务编号。'
  }
 }finally{busy.value=false}
}
async function control(job:Job,action:string){
 busy.value=true
 error.value=''
 try{await visualApi('/'+job.id+'/control',{action});await refresh()}
 catch(e){error.value=(e as Error).message}
 finally{busy.value=false}
}
onMounted(()=>{batchId.value=props.batches[0]?.id??'';void refresh();timer=setInterval(()=>{if(!document.hidden)void refresh()},5000)})
onBeforeUnmount(()=>{disposed=true;clearInterval(timer)})
</script>
<template>
 <section class="generation-panel" aria-label="生成与重抽">
  <div class="generation-heading"><h3>生成候选</h3><span class="badge neutral">{{ready.online?'执行端可用':'执行端暂不可用'}}</span></div>
  <p>{{ready.message}}。</p>
  <form class="generation-form" @submit.prevent="generate">
   <label>本次生成批次
    <select v-model="batchId" required :disabled="busy||!!pending" aria-label="本次生成批次">
     <option value="">先建立候选批次</option>
     <option v-for="value in batches" :key="value.id" :value="value.id">{{value.mediaKind==='IMAGE'?'图片':'视频'}} · {{value.modelSnapshot.name}}</option>
    </select>
   </label>
   <label v-if="!remote">候选数量<input v-model.number="count" type="number" min="1" max="8" required :disabled="busy||!!pending"></label>
   <label>每条费用预留（元）<input v-model.number="maxCost" type="number" :min="requiredCents/100" step="0.01" required :disabled="busy||!!pending"></label>
   <label v-if="supportsSeed">{{remote?'随机种子（可选）':'起始 seed（可选）'}}<input v-model="seed" type="number" min="0" max="2147483639" :disabled="busy||!!pending"></label>
   <label v-if="remote&&profile" class="generation-confirm">
    <input v-model="confirmed" type="checkbox" :disabled="busy||!!pending">
    {{ltx?'我确认在已登记的本机/自托管 LTX 运行端执行 1 条视频，并人工检查动态画面。':'我同意将提示词及所选首帧发送至云端生成 1 条视频，供应商可能扣费。'}}
   </label>
   <button class="btn primary" :disabled="busy||(!pending&&!canGenerate)">{{pending&&!busy?'核对这次提交':cloud?'提交云端生成':ltx?'提交自托管 LTX':'生成候选'}}</button>
  </form>
  <p v-if="cloud&&profile">每条至少预留 ¥{{(requiredCents/100).toFixed(2)}}，实际扣费以供应商账单为准。提交后可查询进度。</p>
  <p v-else-if="ltx&&profile">本机/自托管 LTX 任务不产生云端费用；需运行端已通过权重、版本与可执行性检查。</p>
  <p v-else-if="remote&&ready.online" class="generation-message">此批次的模型暂不可用，请核对配置或新建批次。</p>
  <p v-else-if="!remote&&ready.profiles?.length" class="generation-message">远程或自托管生成需要在新批次中选择已登记的模型。</p>
  <p v-if="reasons.length" class="generation-message">{{reasons[0]}}</p>
  <p v-if="error" role="alert" class="generation-message">{{error}}</p>
  <details v-if="relevant.length" open>
   <summary>本画面的生成任务 · {{relevant.length}}</summary>
   <ol class="generation-jobs">
    <li v-for="job in relevant" :key="job.id">
     <div><b>{{labels[job.state]??job.state}}</b><small>{{job.id}}{{job.seed!==undefined?' · seed '+job.seed:''}}</small><p v-if="job.error">{{job.error}}</p></div>
     <button v-if="['UNKNOWN','COLLECTION_FAILED','SUBMITTING'].includes(job.state)" class="btn" :disabled="busy" @click="control(job,'RECOVER')">查询原任务</button>
     <button v-if="job.supportsCancel!==false&&!['SUCCEEDED','FAILED','CANCELLED','CANCEL_REQUESTED'].includes(job.state)" class="text-link" :disabled="busy" @click="control(job,'CANCEL')">取消</button>
    </li>
   </ol>
  </details>
 </section>
</template>
<style scoped>
.generation-panel{margin:22px 0;padding:18px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}.generation-heading{display:flex;gap:16px;align-items:center;justify-content:space-between}.generation-heading h3{margin:0;font-size:17px}.generation-panel p{font-size:13px;line-height:1.7;color:#555d6c;margin:10px 0}.generation-form{display:flex;flex-wrap:wrap;gap:12px;align-items:end;margin:16px 0}.generation-form label{display:grid;gap:7px;font-size:12px;flex:1 1 120px;min-width:0}.generation-form label:first-child{flex-basis:200px}.generation-form select,.generation-form input{width:100%;min-width:0}.generation-message{color:#8b402d!important}.generation-jobs{list-style:none;padding:0;margin:12px 0}.generation-jobs li{display:flex;align-items:center;gap:12px;padding:12px 0;border-bottom:1px solid var(--line);font-size:13px}.generation-jobs li>div{flex:1;min-width:0}.generation-jobs small{display:block;font-size:11px;color:#555d6c;overflow-wrap:anywhere;margin-top:5px}.generation-jobs li p{margin-bottom:0}.generation-panel summary{cursor:pointer;font-size:13px}@media(max-width:700px){.generation-jobs li{flex-wrap:wrap}.generation-heading{align-items:start}.generation-form .btn{width:100%}}
</style>
<style scoped>
.generation-form .generation-confirm{display:flex;flex-basis:100%;align-items:center;gap:8px;line-height:1.6}
.generation-form .generation-confirm input{width:auto;flex:none}
</style>
