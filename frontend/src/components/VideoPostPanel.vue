<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,reactive,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import {
 buildVideoPostPayload,emptyVideoPostForm,newVideoPostJobId,validFileRef,videoPostApi,VideoPostApiError,
 type VideoPostAudioAsset,type VideoPostForm,type VideoPostJob,type VideoPostPayload,type VideoPostPlan,type VideoPostReadiness,
} from '../lib/video-post'

const props=defineProps<{projectId:string}>()
const store=useWorkbench()
const readiness=ref<VideoPostReadiness>()
const plan=ref<VideoPostPlan>()
const jobs=ref<VideoPostJob[]>([])
const form=reactive<VideoPostForm>(emptyVideoPostForm())
const busy=ref(false),loading=ref(false),error=ref(''),notice=ref('')
const pending=ref<{id:string;payload:VideoPostPayload}>()
const clientErrors=ref<string[]>([])
let epoch=0,disposed=false,timer:ReturnType<typeof setInterval>|undefined,planTimer:ReturnType<typeof setTimeout>|undefined
let polling=false,syncingAsset=false

const project=computed(()=>store.state.projects.find(p=>p.id===props.projectId))
const activeJob=computed(()=>jobs.value.some(j=>['QUEUED','RUNNING'].includes(j.state)))
const toolRows=computed(()=>readiness.value?[readiness.value.ffmpeg,readiness.value.ffprobe,readiness.value.video2x,readiness.value.facefusion]:[])
const video2xReady=computed(()=>!!readiness.value?.video2x.enabled&&!!readiness.value.video2x.available)
const realesrganReady=computed(()=>!!readiness.value?.video2x.enabled&&(readiness.value.video2x.realesrgan?.available??video2xReady.value))
const rifeReady=computed(()=>!!readiness.value?.video2x.enabled&&(readiness.value.video2x.rife?.available??video2xReady.value))
const facefusionReady=computed(()=>!!readiness.value?.facefusion.enabled&&!!readiness.value.facefusion.available)
const totalDurationMs=computed(()=>plan.value?.timeline.totalDurationMs??0)
const segments=computed(()=>plan.value?.timeline.segments??[])
const audioOptions=computed(()=>plan.value?.audioAssets??[])
const projectAudioOptions=computed(()=>audioOptions.value.filter(asset=>asset.mimoHint||form.tracks.some(t=>t.assetId===asset.id)))
const faceAllowed=computed(()=>segments.value.length===1&&form.audioMode==='MIMO'&&form.tracks.length===1&&form.tracks[0].targetStartMs===0)
const stateNames:Record<string,string>={QUEUED:'排队中',RUNNING:'合成中',SUCCEEDED:'合成完成',FAILED:'合成失败',INTERRUPTED:'已中断'}
const statusNames:Record<string,string>={SILENT:'无对白 · 无音轨',MIMO:'使用选定 MiMo 对白'}

function resetForm(){
 Object.assign(form,emptyVideoPostForm())
 clientErrors.value=[];notice.value='';error.value=''
}

function addAudio(asset:VideoPostAudioAsset){
 if(form.tracks.some(t=>t.assetId===asset.id))return
 form.tracks.push({assetId:asset.id,targetStartMs:0})
}
function removeAudio(index:number){form.tracks.splice(index,1)}
function audioOption(assetId:string){return audioOptions.value.find(a=>a.id===assetId)}
function audioEnd(track:{assetId:string;targetStartMs:number}){
 const option=audioOption(track.assetId)
 if(!option?.durationMs)return undefined
 return track.targetStartMs+option.durationMs
}
function audioOverrun(track:{assetId:string;targetStartMs:number}){
 const end=audioEnd(track)
 return end!==undefined&&end>totalDurationMs.value
}
function fmtMs(value:number|undefined){return value===undefined?'-':`${(value/1000).toFixed(2)}s (${value}ms)`}
function safeHref(ref:string|undefined){return validFileRef(ref)?ref:''}
function assetName(assetId:string){return store.state.assets.find(a=>a.id===assetId&&a.projectId===props.projectId)?.name??assetId}

async function refreshReadiness(){
 if(store.connection!=='server')return
 const current=epoch
 try{
  const result=await videoPostApi.readiness()
  if(disposed||current!==epoch)return
  readiness.value=result
 }catch(e){
  if(!disposed&&current===epoch)error.value=e instanceof Error?e.message:'无法读取本机工具状态'
 }
}
async function refreshPlan(showError=false){
 if(store.connection!=='server'){plan.value=undefined;return}
 const current=epoch,projectId=props.projectId
 if(showError)loading.value=true
 try{
  const result=await videoPostApi.plan(projectId)
  if(disposed||current!==epoch||projectId!==props.projectId)return
  plan.value=result
  if(result.workspaceVersion!==store.state.version&&!busy.value){/* 保留本地版本，提交时由服务端 CAS 校验 */}
 }catch(e){
  if(!disposed&&current===epoch)error.value=e instanceof Error?e.message:'剪辑采用表加载失败'
 }finally{if(!disposed&&current===epoch&&showError)loading.value=false}
}
async function refreshJobs(){
 if(store.connection!=='server'||polling)return
 const current=epoch,projectId=props.projectId
 polling=true
 try{
  const list=await videoPostApi.jobs(projectId)
  if(disposed||current!==epoch||projectId!==props.projectId)return
  jobs.value=list.filter(job=>job.projectId===projectId)
  const collected=jobs.value.some(job=>job.state==='SUCCEEDED'&&job.result?.assetId&&!store.state.assets.some(asset=>asset.id===job.result?.assetId))
  if(collected&&!syncingAsset){
   syncingAsset=true
   try{await store.init()}finally{syncingAsset=false}
  }
 }catch(e){
  if(!disposed&&current===epoch&&!plan.value)error.value=e instanceof Error?e.message:'合成任务加载失败'
 }finally{polling=false}
}
async function refreshAll(manual=false){
 if(disposed||store.connection!=='server')return
 await Promise.all([refreshReadiness(),refreshPlan(manual),refreshJobs()])
}

async function submitPayload(payload:VideoPostPayload){
 if(busy.value)return
 busy.value=true;error.value='';clientErrors.value=[]
 pending.value={id:payload.id,payload}
 try{
  const job=await videoPostApi.create(payload)
  pending.value=undefined
  notice.value='合成任务已受理。完成后成片会保存到作品素材，不会自动通过 N37 或发布。'
  jobs.value=[job,...jobs.value.filter(item=>item.id!==job.id)]
  await refreshJobs()
  store.toast('视频合成任务已受理')
 }catch(e){
  if(e instanceof VideoPostApiError&&e.status<500&&e.status!==408){
   pending.value=undefined
   error.value=e.message
   if(e.status===409)await store.init()
  }else{
   error.value='未收到受理结果。可使用同一任务编号重试提交，避免重复任务。'
  }
 }finally{busy.value=false}
}
async function submit(){
 const id=pending.value?.id??newVideoPostJobId()
 const built=buildVideoPostPayload(form,plan.value,readiness.value,{id,projectId:props.projectId,expectedVersion:store.state.version})
 if(!built.ok||!built.payload){
  clientErrors.value=built.errors
  if(pending.value?.id===id&&pending.value.payload.id===id&&!built.ok){
   // 保留原请求编号，仅在表单未变化时按原 payload 重试
   clientErrors.value=built.errors
  }
  return
 }
 await submitPayload(built.payload)
}
async function retryPending(){
 if(!pending.value||busy.value)return
 await submitPayload(pending.value.payload)
}
async function retryJob(job:VideoPostJob){
 if(busy.value||!job.request)return
 const payload:VideoPostPayload={
  id:newVideoPostJobId(),projectId:props.projectId,expectedVersion:store.state.version,
  motionConfirmed:job.request.motionConfirmed,orientation:job.request.orientation,fps:job.request.fps,
  enhance:{...job.request.enhance},audio:{mode:job.request.audio.mode,silentReason:job.request.audio.silentReason,
   tracks:job.request.audio.tracks.map(t=>({...t}))},
 }
 await submitPayload(payload)
}
function jobSummary(job:VideoPostJob){
 const request=job.request
 if(!request)return ''
 const parts=[request.orientation==='PORTRAIT'?'竖屏':'横屏',`${request.fps}fps`,statusNames[request.audio.mode]??request.audio.mode]
 if(request.enhance.facefusion)parts.push('FaceFusion 口型修正（需实测）')
 if(request.enhance.realesrgan)parts.push('Real-ESRGAN 4x')
 if(request.enhance.rife)parts.push('RIFE 48fps')
 return parts.join(' · ')
}

watch(()=>props.projectId,()=>{
 epoch++
 clearTimeout(planTimer)
 plan.value=undefined;jobs.value=[];readiness.value=undefined
 resetForm();pending.value=undefined
 if(store.connection==='server')void refreshAll(true)
},{immediate:true})
watch(()=>store.connection,(value)=>{if(value==='server')void refreshAll(true)})
watch(()=>store.state.version,()=>{
 if(disposed||store.connection!=='server')return
 clearTimeout(planTimer)
 planTimer=setTimeout(()=>{if(!activeJob.value&&!busy.value)void refreshPlan()},900)
})
onMounted(()=>{
 timer=setInterval(()=>{
  if(!document.hidden&&store.connection==='server'){void refreshJobs()}
 },3000)
})
onBeforeUnmount(()=>{
 disposed=true;epoch++
 if(timer)clearInterval(timer)
 clearTimeout(planTimer)
})
</script>

<template>
 <section class="video-post-panel" aria-label="视频后期剪辑合成">
  <div class="vp-heading">
   <div class="vp-title">
    <span class="vp-icon" aria-hidden="true"><Icon name="Scissors" :size="16"/></span>
    <div><h3>视频后期 · 实际剪辑合成</h3><p>按 N32 优先 N31 的实际 V1 动态采用裁切拼接，只混入选定的作品 MiMo 原轨，不复用镜头自带声音。</p></div>
   </div>
   <button class="btn" type="button" :disabled="loading||busy" @click="refreshAll(true)"><Icon name="RotateCcw" :size="14"/>{{loading?'刷新中…':'刷新采用表与工具'}}</button>
  </div>
  <p v-if="store.connection!=='server'" class="vp-note">请连接远端数据库后端后使用实际剪辑合成；本面板不会改写浏览器本地存储。</p>
  <template v-else>
   <p v-if="error" class="vp-error" role="alert">{{error}}</p>
   <p v-if="notice" class="vp-note vp-notice">{{notice}}</p>

   <div class="vp-tools" aria-label="本机工具状态">
    <article v-for="tool in toolRows" :key="tool.name" :class="['vp-tool',{ready:tool.available}]">
     <div class="vp-tool-head"><b>{{tool.name}}</b><span :class="['badge',tool.available?'success':'neutral']"><i aria-hidden="true"/>{{tool.enabled?(tool.available?'可用':'不可用'):'已关闭'}}</span></div>
     <p>{{tool.message}}</p>
     <small v-if="tool.selectedModel">白名单选用：{{tool.selectedModel}}</small>
     <small v-if="tool.note">{{tool.note}}</small>
    </article>
   </div>
   <p v-if="readiness" class="vp-note">默认 24fps；基础输出：竖屏 360×640、横屏 768×432。选配 Real-ESRGAN 4x 后缩放至 1080×1920 / 1920×1080；RIFE 补帧输出 48fps。缺工具、工具关闭或输出异常都会明确失败，不会静默替代或伪成功。FaceFusion 仅限单人已审核片段，需本机实测。</p>

   <div class="vp-timeline">
    <div class="vp-section-head"><h4>已交接动态 V1 采用</h4><span v-if="plan&&segments.length" class="vp-head-count">{{segments.length}} 段</span></div>
    <template v-if="plan">
     <p class="vp-timeline-summary" role="status">
      <span :class="['badge',plan.timeline.valid?'success':'neutral']">{{plan.timeline.valid?'时间线校验通过':'时间线未通过'}}</span>
      <span>{{plan.timeline.sourceNode?`交接节点 ${plan.timeline.sourceNode}（N32 优先）`:'尚无 N32 / N31 交接'}} · 总时长 {{fmtMs(plan.timeline.totalDurationMs)}} · {{segments.length}} 段</span>
     </p>
     <ul v-if="plan.timeline.errors.length" class="vp-errors" role="alert">
      <li v-for="(item,index) in plan.timeline.errors" :key="index">{{item}}</li>
     </ul>
     <div v-if="segments.length" class="vp-table-wrap">
      <table class="vp-table">
       <thead><tr><th>镜头</th><th>目标区间</th><th>源区间</th><th>实测长度</th><th>原件</th></tr></thead>
       <tbody>
        <tr v-for="segment in segments" :key="segment.placementId||segment.assetId+segment.targetStartMs">
         <td>{{segment.shotId||segment.title||'-'}}</td>
         <td>{{fmtMs(segment.targetStartMs)}} → {{fmtMs(segment.targetEndMs)}}</td>
         <td>{{fmtMs(segment.sourceInMs)}} → {{fmtMs(segment.sourceOutMs)}}</td>
         <td>{{fmtMs(segment.measuredDurationMs)}} · {{segment.width}}×{{segment.height}} · {{segment.fps}}fps</td>
         <td>{{assetName(segment.assetId)}}<br><code>{{segment.sha256.slice(0,12)}}…</code></td>
        </tr>
       </tbody>
      </table>
     </div>
     <p v-else class="vp-note">请在 N31 或 N32 交接完整的动态 V1 画面采用；图片、静帧补时、缺口、重叠、失效素材和长度不足都会被拒绝。</p>
    </template>
    <p v-else class="vp-note">正在加载当前作品的剪辑采用表…</p>
   </div>

   <form class="vp-form" @submit.prevent="submit">
    <fieldset class="vp-fieldset">
     <legend>画面与动态确认</legend>
     <div class="vp-grid">
      <label>画面方向
       <select v-model="form.orientation" aria-label="画面方向">
        <option value="PORTRAIT">竖屏 360×640（超分后 1080×1920）</option>
        <option value="LANDSCAPE">横屏 768×432（超分后 1920×1080）</option>
       </select>
      </label>
      <label class="vp-check"><input type="checkbox" v-model="form.motionConfirmed"><span>我已逐段确认真实动态：主体、道具或环境存在可见运动，不使用静态图、定格帧或静帧补时</span></label>
     </div>
    </fieldset>

    <fieldset class="vp-fieldset">
     <legend>配音选择（禁止混入 H3 镜头原声）</legend>
     <div class="vp-audio-modes">
      <label><input type="radio" value="MIMO" v-model="form.audioMode"><span>有声 · 使用作品已选 MiMo 音轨</span></label>
      <label><input type="radio" value="SILENT" v-model="form.audioMode"><span>无声 · 全片零对白（输出不含音轨）</span></label>
     </div>
     <template v-if="form.audioMode==='SILENT'">
      <label>零对白显式原因
       <textarea v-model="form.silentReason" rows="2" maxlength="500" placeholder="必填，例如：本片为无对白纯画面镜头，无台词音轨"></textarea></label>
      <p class="vp-note">无声成片会明确移除音轨并记录原因；不会保留或混入 H3 原声。</p>
     </template>
     <template v-else>
      <p v-if="!projectAudioOptions.length" class="vp-note">当前作品没有可选的 MiMo 配音音轨。请先在配音工作台生成并加入作品素材，或选择无声模式并填写原因。</p>
      <div v-else class="vp-audio-list">
       <label v-for="asset in projectAudioOptions" :key="asset.id" :class="['vp-audio-option',{disabled:!asset.mimoHint||!!asset.durationError||asset.durationMs===undefined}]">
        <input type="checkbox" :checked="form.tracks.some(t=>t.assetId===asset.id)" :disabled="!asset.mimoHint||!!asset.durationError||asset.durationMs===undefined||form.facefusion&&form.tracks.length>=1&&!form.tracks.some(t=>t.assetId===asset.id)" @change="addAudio(asset)">
        <span><b>{{asset.name}}</b> · {{asset.mimoHint?'MiMo 配音音轨':'非 MiMo 原轨（不可用）'}}<br><small>{{asset.source}} · {{asset.durationMs!==undefined?'实测 '+fmtMs(asset.durationMs):asset.durationError||'未测得时长'}} · <code>{{asset.sha256.slice(0,12)}}…</code></small></span>
       </label>
      </div>
      <div v-if="form.tracks.length" class="vp-selected-tracks">
       <h5>已选音轨（逐句多轨按毫秒定位，整条使用且不得裁掉台词）</h5>
       <div v-for="(track,index) in form.tracks" :key="track.assetId" class="vp-track">
        <b>{{audioOption(track.assetId)?.name??track.assetId}}</b>
        <label>目标起点（毫秒）<input type="number" v-model.number="track.targetStartMs" min="0" :max="totalDurationMs" step="1" aria-label="音轨目标起点毫秒"></label>
        <span>实测时长 {{fmtMs(audioOption(track.assetId)?.durationMs)}} · 结束于 {{audioEnd(track)===undefined?'-':fmtMs(audioEnd(track))}}</span>
        <span v-if="audioOverrun(track)" class="vp-inline-error">超出成片时长会裁掉台词，请调整定位或延长镜头</span>
        <button type="button" class="btn subtle danger" @click="removeAudio(index)"><Icon name="Trash2" :size="13"/>移除</button>
       </div>
      </div>
      <p v-if="form.facefusion&&!faceAllowed" class="vp-note">FaceFusion 仅允许一个动态片段搭配一条从 0ms 开始的 MiMo 对白音轨；当前设置不满足。</p>
     </template>
    </fieldset>

    <fieldset class="vp-fieldset">
     <legend>选配增强（按“口型修正 → 超分 → 补帧 → 混回原对白”顺序执行）</legend>
     <div class="vp-enhance">
      <label><input type="checkbox" v-model="form.realesrgan" :disabled="!realesrganReady"><span>Video2X Real-ESRGAN 4x 超分并缩放至 {{form.orientation==='PORTRAIT'?'1080×1920':'1920×1080'}}<template v-if="readiness?.video2x.realesrgan?.selectedModel"> · {{readiness.video2x.realesrgan.selectedModel}}</template></span></label>
      <label><input type="checkbox" v-model="form.rife" :disabled="!rifeReady"><span>Video2X RIFE 补帧至 48fps<template v-if="readiness?.video2x.rife?.selectedModel"> · {{readiness.video2x.rife.selectedModel}}</template></span></label>
      <label><input type="checkbox" v-model="form.facefusion" :disabled="!facefusionReady"><span>FaceFusion EDTalk DirectML 口型修正（单人已审核片段，需实测）<template v-if="readiness?.facefusion.selectedModel"> · {{readiness.facefusion.selectedModel}}</template></span></label>
      <label v-if="form.facefusion"><input type="checkbox" v-model="form.facefusionConfirmed"><span>已确认当前仅一个单人已审核片段，并知悉口型效果需实测验收</span></label>
     </div>
     <p v-if="readiness&&(!readiness.video2x.available||!readiness.facefusion.available)" class="vp-note">{{readiness.video2x.message}}；{{readiness.facefusion.message}}</p>
    </fieldset>

    <ul v-if="clientErrors.length" class="vp-errors" role="alert">
     <li v-for="(item,index) in clientErrors" :key="index">{{item}}</li>
    </ul>
    <div class="vp-actions">
     <button class="btn primary" type="submit" :disabled="busy||!plan?.timeline.valid"><Icon name="Play" :size="15"/>{{busy?'提交中…':pending?'重试提交新任务':'开始剪辑合成'}}</button>
     <button v-if="pending" class="btn" type="button" :disabled="busy" @click="retryPending">按原任务编号重试提交</button>
     <span v-if="pending" class="vp-note">待确认任务编号：<code>{{pending.id}}</code></span>
    </div>
    <p class="vp-note">任务在后台执行并限时、单并发；失败或中断会保留原因。成片保存为作品新素材并记录来源与参数，不会自动完成 N37、不会发布。</p>
   </form>

   <div class="vp-jobs" aria-live="polite">
    <div class="vp-section-head"><h4>本作品合成记录</h4><span v-if="jobs.length" class="vp-head-count">{{jobs.length}} 条</span></div>
    <p v-if="!jobs.length" class="vp-note">还没有合成任务。提交后可刷新页面查看历史状态与成片。</p>
    <article v-for="job in jobs" :key="job.id" class="vp-job">
     <div class="vp-job-head">
      <div class="vp-job-title"><b>{{stateNames[job.state]??job.state}}</b><span :class="['badge',job.state==='SUCCEEDED'?'success':job.state==='FAILED'||job.state==='INTERRUPTED'?'warning':'neutral']">{{job.id}}</span></div>
      <small>{{new Date(job.createdAt).toLocaleString('zh-CN')}}</small>
     </div>
     <p>{{job.message}}</p>
     <p v-if="job.request" class="vp-note">{{jobSummary(job)}}<template v-if="job.request.audio.mode==='SILENT'"> · 原因：{{job.request.audio.silentReason}}</template></p>
     <p v-if="job.request?.audio?.mode==='MIMO'" class="vp-note">MiMo 音轨：<span v-for="track in job.request.audio.tracks" :key="track.assetId+track.targetStartMs">{{assetName(track.assetId)}} @ {{track.targetStartMs}}ms（{{track.sha256.slice(0,12)}}…） </span></p>
     <template v-if="job.state==='SUCCEEDED'&&job.result">
      <video v-if="safeHref(job.result.fileRef)" :src="safeHref(job.result.fileRef)" controls preload="metadata" aria-label="合成成片"></video>
      <p class="vp-note">{{job.result.width}}×{{job.result.height}} · {{job.result.fps}}fps · {{fmtMs(job.result.durationMs)}} · {{job.result.hasAudio?'含 MiMo 音轨':'无音轨'}} · {{job.result.sha256.slice(0,16)}}…</p>
      <p class="vp-note">已加入作品素材（{{job.result.assetId}}）。请人工核对画面运动、口型和台词；系统不会自动通过 N37 或发布。</p>
      <div class="vp-actions"><a v-if="safeHref(job.result.fileRef)" class="text-link" :href="safeHref(job.result.fileRef)" target="_blank" rel="noopener"><Icon name="ExternalLink" :size="13"/>打开成片原件</a></div>
     </template>
     <div v-if="['FAILED','INTERRUPTED'].includes(job.state)" class="vp-actions">
      <button class="btn" type="button" :disabled="busy" @click="retryJob(job)"><Icon name="RotateCcw" :size="14"/>用相同参数重新提交（新任务编号）</button>
     </div>
     <p v-if="job.state==='SUCCEEDED'&&!job.result&&job.fileRef" class="vp-note">成片已生成，请刷新作品后核对。</p>
    </article>
   </div>
  </template>
 </section>
</template>

<style scoped>
.video-post-panel{min-width:0;margin:0;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);color:var(--ink,#18213D);font-size:14px}
.video-post-panel *{box-sizing:border-box}
.vp-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px 16px;flex-wrap:wrap;min-width:0}
.vp-title{display:flex;align-items:flex-start;gap:10px;flex:1 1 300px;min-width:0}
.vp-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.vp-title>div{min-width:0}
.vp-heading h3{margin:0 0 2px;font-size:17px;font-weight:650;line-height:1.35;color:var(--ink,#18213D)}
.vp-heading p,.vp-note,.vp-job p{margin:6px 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere;word-break:break-word}
.vp-notice{padding:9px 11px;border:1px solid #CFEBE0;border-radius:9px;background:#F1FAF6;color:#1F6F58!important}
.vp-error{margin:10px 0;padding:9px 11px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.video-post-panel .badge{display:inline-flex;align-items:center;gap:4px;flex:none;max-width:100%;padding:3px 8px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:normal;overflow-wrap:anywhere}
.video-post-panel .badge i{display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}
.video-post-panel .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.video-post-panel .badge.warning{background:#FFF4E5;color:#8A5A14}
.video-post-panel .badge.neutral{background:#F1F3F9;color:#4A536A}
.vp-tools{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:10px;margin:12px 0}
.vp-tool{display:grid;gap:4px;min-width:0;padding:10px 12px;border:1px solid #E6EAF3;border-radius:12px;background:#FAFBFE}
.vp-tool-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.vp-tool b{font-size:13px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.vp-tool p,.vp-tool small{display:block;margin:0;font-size:12px;line-height:1.55;color:var(--muted,#596781);overflow-wrap:anywhere}
.vp-tool small{margin-top:2px}
.vp-tool.ready{border-color:#CFE7DC;background:#F6FBF9}

.vp-timeline{margin-top:14px;padding-top:14px;border-top:1px solid #EEF1F7;min-width:0}
.vp-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.vp-section-head h4{margin:0;font-size:14px;font-weight:650;color:var(--ink,#18213D)}
.vp-head-count{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:#F1F3F9;color:#4A5360;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.vp-timeline-summary{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;margin:8px 0;font-size:13px;line-height:1.55;color:#3A4360}
.vp-table-wrap{overflow-x:auto;margin:10px 0;border:1px solid #E3E7F1;border-radius:10px;min-width:0}
.vp-table{width:100%;min-width:0;border-collapse:collapse;font-size:12px;background:#fff;table-layout:auto}
.vp-table th,.vp-table td{padding:8px 10px;border-bottom:1px solid #EEF1F7;text-align:left;vertical-align:top;overflow-wrap:anywhere;word-break:break-word}
.vp-table th{padding:8px 10px;background:#F8F9FD;font-weight:600;color:#59657D;white-space:normal}
.vp-table tbody tr:last-child td{border-bottom:0}
.vp-table code,.vp-audio-option code,.vp-note code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;padding:1px 4px;border-radius:4px;background:#EEF1F8;color:#4A5360;overflow-wrap:anywhere;word-break:break-word}

.vp-form{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-top:14px;min-width:0;max-width:100%}
.vp-fieldset{min-width:0;margin:0;padding:12px;border:1px solid #E3E7F1;border-radius:12px;background:#FBFCFE}
.vp-fieldset legend{padding:0 5px;font-size:12px;font-weight:650;line-height:1.4;color:#3A4360}
.vp-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:10px;align-items:end;min-width:0}
.video-post-panel label{display:grid;gap:5px;min-width:0;font-size:12px;font-weight:600;line-height:1.45;color:#2B3350}
.vp-form select,.vp-form textarea,.vp-form input[type=number]{width:100%;min-width:0;min-height:38px;padding:8px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#1E2540;font:inherit;font-size:13px;line-height:1.45}
.vp-form textarea{resize:vertical;line-height:1.6;min-height:70px}
.vp-form select{padding-right:28px}
.vp-form select:focus,.vp-form textarea:focus,.vp-form input:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.vp-form select:disabled,.vp-form input:disabled{background:#F1F3F8;color:#8A92A6}
.vp-check,.vp-audio-modes label,.vp-audio-option,.vp-enhance label{display:flex!important;flex-direction:row;align-items:flex-start;gap:8px;font-size:13px!important;font-weight:500!important;line-height:1.55;color:#3A4360!important;min-width:0}
.vp-check input,.vp-audio-modes input,.vp-audio-option input,.vp-enhance input{flex:none;width:16px;height:16px;min-height:16px;margin:2px 0 0;padding:0;accent-color:var(--accent,#5146E5)}
.vp-check span,.vp-audio-modes span,.vp-audio-option span,.vp-enhance span{min-width:0;overflow-wrap:anywhere}
.vp-audio-modes{display:flex;gap:8px 16px;flex-wrap:wrap;margin-bottom:8px;min-width:0}
.vp-audio-list{display:grid;gap:6px;margin:8px 0;min-width:0}
.vp-audio-option{padding:9px 10px;border:1px solid #E6EAF3;border-radius:10px;background:#fff;cursor:pointer}
.vp-audio-option.disabled{opacity:.62;cursor:not-allowed}
.vp-audio-option small{color:var(--muted,#596781);font-weight:400;font-size:12px;line-height:1.5}
.vp-selected-tracks{display:grid;gap:8px;margin-top:10px;min-width:0}
.vp-selected-tracks h5{margin:0;font-size:12px;font-weight:650;line-height:1.45;color:#3A4360}
.vp-track{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;min-width:0;padding:9px 10px;border:1px solid #E3E7F1;border-radius:10px;background:#fff;font-size:12px;line-height:1.5;color:#4A5360}
.vp-track>b{font-size:13px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.vp-track label{display:flex!important;flex-direction:row;align-items:center;gap:6px;font-weight:500!important;white-space:nowrap}
.vp-track input{width:8.5em!important;min-height:34px;padding:6px 8px}
.vp-inline-error{flex:1 1 100%;color:#A23D34;font-size:12px;font-weight:600;line-height:1.5}
.vp-enhance{display:grid;gap:8px;min-width:0}
.vp-enhance label{color:#3A4360!important}
.vp-enhance input:disabled{opacity:.55}
.vp-errors{margin:0;padding:10px 12px 10px 28px;border:1px solid #F5DAD2;border-radius:10px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.6;min-width:0;overflow-wrap:anywhere}
.vp-actions{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0}
.video-post-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;margin:0;padding:0 13px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.video-post-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.video-post-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.video-post-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.video-post-panel .btn.subtle{min-height:34px;padding:0 9px;background:#fff;border-color:#E3E7F1;color:#4A5360;font-weight:500;font-size:12px}
.video-post-panel .btn.subtle:hover:not(:disabled){background:#F5F6FB}
.video-post-panel .btn.subtle.danger{color:#A23D34}
.video-post-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.video-post-panel .btn:focus-visible,.video-post-panel .text-link:focus-visible,.video-post-panel summary:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.video-post-panel .text-link{display:inline-flex;align-items:center;gap:5px;min-height:36px;padding:0 2px;border-radius:4px;color:var(--accent,#5146E5);font-size:13px;font-weight:500;text-decoration:none}
.video-post-panel .text-link:hover{text-decoration:underline}

.vp-jobs{margin-top:16px;padding-top:14px;border-top:1px solid #EEF1F7;min-width:0}
.vp-job{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;margin-top:10px;padding:12px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE;min-width:0}
.vp-job-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px 10px;flex-wrap:wrap;min-width:0}
.vp-job-title{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.vp-job-head b{font-size:14px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.vp-job-head small{font-size:12px;color:var(--muted,#596781)}
.vp-job video{display:block;width:100%;max-width:100%;max-height:360px;margin:8px 0;border-radius:10px;background:#0F1628}
.vp-job>p{margin:0}

.vp-form input[type=checkbox]:focus-visible,.vp-form input[type=radio]:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
@media(max-width:700px){
 .video-post-panel{padding:14px}
 .vp-heading>.btn{width:100%;min-height:42px}
 .vp-table{font-size:11px}
 .vp-table th,.vp-table td{padding:6px 6px}
 .vp-track{align-items:stretch;flex-direction:column;flex-wrap:nowrap}
 .vp-track label{justify-content:space-between;white-space:normal}
 .vp-track input{width:100%!important;min-height:38px}
 .vp-track .btn{align-self:flex-start}
}
@media(max-width:640px){
 .video-post-panel select,.video-post-panel textarea,.video-post-panel input[type=number]{min-height:44px;font-size:16px}
 .video-post-panel .btn{min-height:42px}
 .video-post-panel .vp-actions .btn{flex:1 1 auto}
 .vp-audio-modes{flex-direction:column;flex-wrap:nowrap;gap:6px}
 .vp-tool{padding:10px}
}
@media(prefers-reduced-motion:reduce){.video-post-panel .btn{transition:none}}
</style>
