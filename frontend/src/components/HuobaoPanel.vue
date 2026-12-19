<script setup lang="ts">
import {computed,onMounted,reactive,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {productionApi,ToolApiError,type ToolBinding,type ToolReadiness} from '../lib/production-api'
const props=defineProps<{projectId:string}>()
const store=useWorkbench()
const ready=ref<ToolReadiness>()
const binding=ref<ToolBinding>({})
const dramas=ref<Array<{id:number;title:string;episodes?:Array<{id:number;episode_number:number;title:string}>}>>([])
const episodes=ref<Array<{id:number;episode_number:number;title:string}>>([])
const dramaId=ref(''),episodeId=ref(''),busy=ref(false),error=ref(''),notice=ref('')
const diff=ref<Record<string,any>>(),remote=ref<Record<string,any>>(),importBatchId=ref('')
const newShots=reactive<Record<string,Record<string,string|number>>>({})
const huobao=computed(()=>ready.value?.huobao)
const bound=computed(()=>binding.value.huobao)
const rows=computed(()=>Array.isArray(diff.value?.rows)?diff.value!.rows as Array<Record<string,any>>:[])
const remoteOnly=computed(()=>rows.value.filter(row=>row.state==='REMOTE_ONLY'))
const videoBatches=computed(()=>store.state.projects.find(item=>item.id===props.projectId)?.visualWorkbench?.batches?.filter(item=>item.mediaKind==='VIDEO')??[])
const originalUrl=computed(()=>{
 const base=huobao.value?.uiBase,value=bound.value
 if(!base||!value)return ''
 const number=value.episodeNumber||value.episodeId
 return `${base.replace(/\/+$/,'')}/drama/${encodeURIComponent(value.dramaId)}/episode/${encodeURIComponent(number)}`
})
const changed=computed(()=>rows.value.filter(row=>row.state==='CHANGED'))
const readyToApply=computed(()=>!!diff.value?.applyToken&&remoteOnly.value.every(row=>{
 const value=newShots[row.remoteId]
 return value&&String(value.id??'').trim()&&String(value.action??'').trim()&&String(value.framing??'').trim()&&String(value.source??'').trim()&&String(value.transition??'').trim()&&Number(value.durationMs)>0
}))
async function load(){
 try{
  ready.value=await productionApi.readiness()
  binding.value=await productionApi.bindings(props.projectId)
  if(huobao.value?.online)dramas.value=await productionApi.huobaoDramas()
  dramaId.value=bound.value?.dramaId??''
  episodeId.value=bound.value?.episodeId??''
  if(dramaId.value)episodes.value=(dramas.value.find(item=>String(item.id)===dramaId.value)?.episodes??await productionApi.huobaoEpisodes(dramaId.value))
 }catch(e){error.value=(e as Error).message}
}
watch(dramaId,async value=>{episodes.value=[];if(!value)return;try{episodes.value=await productionApi.huobaoEpisodes(value)}catch(e){error.value=(e as Error).message}})
watch(episodeId,value=>{if(value&&!episodes.value.some(item=>String(item.id)===value))episodeId.value=''})
async function bind(){
 if(!dramaId.value||!episodeId.value)return
 busy.value=true;error.value=''
 try{
  await productionApi.huobaoBind({projectId:props.projectId,dramaId:dramaId.value,episodeId:episodeId.value,expectedVersion:store.state.version})
  binding.value=await productionApi.bindings(props.projectId)
  await store.init()
  notice.value='已绑定火宝剧本与剧集。'
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
function openOriginal(){
 const base=huobao.value?.uiBase
 if(!base||!bound.value)return
 const number=bound.value.episodeNumber||bound.value.episodeId
 window.open(`${base.replace(/\/+$/,'')}/drama/${encodeURIComponent(bound.value.dramaId)}/episode/${encodeURIComponent(number)}`,'_blank','noopener')
}
async function push(){
 busy.value=true;error.value='';notice.value=''
 try{
  const result=await productionApi.huobaoPush({projectId:props.projectId,expectedVersion:store.state.version}) as Record<string,any>
  notice.value=`已推送火宝：新建 ${result.created??0} 镜，更新 ${result.updated??0} 镜。${result.lossyDurationProjection?'存在整秒有损投影，本地毫秒已保留，请在差异中复核。':''}原版角色、场景、道具与工作流未覆盖。`
  binding.value=await productionApi.bindings(props.projectId)
  await store.init()
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function readDiff(){
 busy.value=true;error.value='';notice.value=''
 try{
  diff.value=await productionApi.huobaoDiff(props.projectId) as Record<string,any>
  for(const row of rows.value)if(row.state==='REMOTE_ONLY')newShots[row.remoteId]??={id:'',action:String(row.remoteView?.description??''),framing:String(row.remoteView?.shot_type??''),source:'',transition:'',durationMs:Number(row.remoteView?.duration??0)*1000}
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function apply(){
 if(!diff.value?.applyToken||!readyToApply.value)return
 busy.value=true;error.value='';notice.value=''
 try{
  await productionApi.huobaoApply({projectId:props.projectId,expectedVersion:store.state.version,applyToken:diff.value.applyToken,newShots})
  diff.value=undefined
  notice.value='火宝分镜已应用到 N24 草稿；请复核差异并保存/完成节点。'
  await store.init()
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function loadRemote(){
 busy.value=true;error.value=''
 try{remote.value=await productionApi.huobaoStoryboards(props.projectId) as Record<string,any>}
 catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function importVideo(row:Record<string,any>){
 busy.value=true;error.value='';notice.value=''
 try{
  const result=await productionApi.huobaoImport({projectId:props.projectId,storyboardId:String(row.id),...(importBatchId.value?{batchId:importBatchId.value}:{})}) as Record<string,any>
  notice.value=`已导入火宝原版镜头 ${row.id} 到作品素材（SHA-256 ${String(result.sha256).slice(0,12)}…）。可在抽卡页显式登记候选。`
  await store.init()
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
onMounted(load)
</script>
<template>
 <section class="tool-panel" aria-label="火宝短剧集成">
  <div class="tool-heading"><h3>火宝短剧 · 原版剧集</h3><span class="badge" :class="huobao?.online?'success':'neutral'">{{huobao?.online?'已连接':'未连接'}}</span></div>
  <p class="tool-help">{{huobao?.message}} 期望版本 v{{ready?.huobaoExpectedVersion}}<template v-if="huobao?.reportedVersion">，上游报告 {{huobao.reportedVersion}}</template>。</p>
  <p v-if="huobao?.configured" class="tool-help">工作台只通过服务器登记的单一来源调用官方 API；令牌不进入浏览器。原版创建、提示词、角色/场景管理、生成和成片导出请在原版 UI 中操作。</p>
  <div v-if="huobao?.online" class="tool-grid">
   <label>火宝剧本<select v-model="dramaId" :disabled="busy"><option value="">选择剧本</option><option v-for="item in dramas" :key="item.id" :value="String(item.id)">{{item.title}}</option></select></label>
   <label>剧集<select v-model="episodeId" :disabled="busy||!dramaId"><option value="">选择剧集</option><option v-for="item in episodes" :key="item.id" :value="String(item.id)">第 {{item.episode_number}} 集 · {{item.title}}</option></select></label>
   <button class="btn" :disabled="busy||!dramaId||!episodeId" @click="bind">保存绑定</button>
  </div>
  <p v-if="bound&&huobao?.online" class="tool-help">当前绑定：剧集 {{bound.episodeTitle||bound.episodeId}}（{{bound.episodeNumber||'编号未记录'}}）。<button class="text-link" @click="openOriginal">打开火宝原版剧集</button></p>
  <div v-if="bound" class="tool-actions">
   <button class="btn" :disabled="busy" @click="push">推送 N24 分镜到火宝</button>
   <button class="btn" :disabled="busy" @click="readDiff">读取火宝分镜差异</button>
   <button class="btn" :disabled="busy" @click="loadRemote">查看可导入的原版生成镜头</button>
  </div>
  <p v-if="notice" class="tool-notice">{{notice}}</p>
  <p v-if="error" class="tool-error" role="alert">{{error}}</p>
  <div v-if="diff" class="tool-diff">
   <h4>差异预览 · 本地 {{diff.localShotCount}} 镜 / 火宝 {{diff.remoteShotCount}} 镜</h4>
   <p class="tool-help">应用只更新映射字段并保留 dialogue、performance、productionSpec 与未知字段；浏览差异不会写回。新增镜头必须补齐必要字段，系统不臆造。</p>
   <table>
    <thead><tr><th>镜号/ID</th><th>状态</th><th>差异</th></tr></thead>
    <tbody>
     <tr v-for="row in rows" :key="row.shotId||row.remoteId">
      <td>{{row.shotId||row.remoteId}} · {{row.storyboardNumber}}</td>
      <td>{{row.state}}</td>
      <td>
       <span v-for="field in row.fields??[]" :key="field.field">{{field.field}}：{{field.local}} → {{field.remote}}；</span>
       <template v-if="row.state==='REMOTE_ONLY'">
        <div class="tool-new-shot">
         <input v-model="newShots[row.remoteId].id" placeholder="新镜头 id" maxlength="100">
         <input v-model="newShots[row.remoteId].action" placeholder="可见动作" maxlength="10000">
         <input v-model="newShots[row.remoteId].framing" placeholder="景别/构图" maxlength="10000">
         <input v-model="newShots[row.remoteId].source" placeholder="来源" maxlength="10000">
         <input v-model="newShots[row.remoteId].transition" placeholder="接点" maxlength="10000">
         <input v-model.number="newShots[row.remoteId].durationMs" type="number" min="1" placeholder="时长毫秒">
        </div>
       </template>
      </td>
     </tr>
    </tbody>
   </table>
   <button class="btn primary" :disabled="busy||!changed.length&&!remoteOnly.length||!readyToApply" @click="apply">应用到 N24 草稿</button>
  </div>
  <div v-if="remote" class="tool-diff">
   <h4>火宝生成镜头</h4>
   <p v-if="!remote.storyboards?.length" class="tool-help">绑定剧集还没有分镜。</p>
   <article v-for="row in remote.storyboards??[]" :key="row.id" class="tool-remote-row">
    <b>镜 {{row.storyboard_number}} · {{row.title||row.id}}</b>
    <span>{{row.description||'无描述'}}</span>
    <button class="text-link" :disabled="busy||!(row.video_url||row.composed_video_url)" @click="importVideo(row)">显式导入原版视频到素材</button>
   </article>
  </div>
 </section>
</template>
<style scoped>
.tool-panel{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;min-width:0;margin:14px 0 0;padding:15px 16px;border:1px solid var(--line);border-radius:14px;background:#fff;color:var(--ink);font-size:14px}

.tool-panel .badge{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;background:#EEF1F7;color:#55627C;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.tool-panel .badge.success{background:#E3F4ED;color:#08775D}
.tool-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;text-align:center;white-space:normal;cursor:pointer;transition:background .15s,border-color .15s}
.tool-panel .btn:hover:not(:disabled){border-color:#C3CBE0;background:#F5F7FC}
.tool-panel .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.tool-panel .btn.primary{border-color:var(--accent);background:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.tool-panel .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.tool-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.tool-panel .text-link{display:inline-flex;align-items:center;min-height:32px;padding:2px 4px;border:0;border-radius:6px;background:transparent;color:#4F46B8;font-size:12.5px;font-weight:600;cursor:pointer}
.tool-panel .text-link:hover:not(:disabled){text-decoration:underline}
.tool-panel .text-link:disabled{opacity:.48;cursor:not-allowed}
.tool-panel .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

.tool-heading{display:flex;align-items:center;justify-content:space-between;gap:8px 10px;flex-wrap:wrap}
.tool-heading h3{margin:0;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink);overflow-wrap:anywhere}
.tool-help{margin:6px 0 0;font-size:12.5px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere}
.tool-help .text-link{min-height:28px;margin-left:2px;font-size:12.5px}
.tool-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;align-items:end;margin:12px 0}
.tool-grid label{display:grid;gap:5px;min-width:0;font-size:12.5px;font-weight:600;line-height:1.45;color:#3F4B63}
.tool-grid select,.tool-grid input{width:100%;min-width:0;min-height:40px;padding:8px 28px 8px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13.5px;font-weight:400}
.tool-grid input{padding-right:10px}
.tool-grid select:focus,.tool-grid input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.tool-grid .btn{width:100%}
.tool-actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}
.tool-notice{margin:8px 0 0;padding:8px 10px;border:1px solid #CBE7DD;border-radius:10px;background:#F4FBF8;color:#0B6B55;font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}
.tool-error{margin:8px 0 0;padding:8px 10px;border:1px solid #F0D2CC;border-radius:10px;background:#FFF7F5;color:#A23D34;font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}

.tool-diff{min-width:0;max-width:100%;margin-top:14px;padding-top:12px;border-top:1px solid #E7EBF3;overflow-x:auto;scrollbar-width:thin}
.tool-diff h4{margin:0 0 6px;font-size:13px;font-weight:650;line-height:1.45;color:var(--ink)}
.tool-diff .tool-help{margin-bottom:8px}
.tool-diff table{width:100%;min-width:420px;border-collapse:collapse;font-size:12.5px}
.tool-diff th,.tool-diff td{padding:8px 9px;border-bottom:1px solid #E8ECF4;text-align:left;vertical-align:top;overflow-wrap:anywhere}
.tool-diff th{background:#F8F9FC;color:#596781;font-size:12px;font-weight:600;white-space:nowrap}
.tool-diff tbody tr:last-child td{border-bottom:0}
.tool-diff .btn{margin-top:10px}
.tool-new-shot{display:grid;gap:6px;min-width:0;margin-top:6px}
.tool-new-shot input{width:100%;min-width:0;min-height:38px;padding:7px 9px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:var(--ink);font-size:13px}
.tool-new-shot input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.tool-remote-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;min-width:0;padding:9px 0;border-bottom:1px solid #E8ECF4;font-size:12.5px;line-height:1.55}
.tool-remote-row b{flex:none;max-width:100%;font-size:13px;font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.tool-remote-row span{flex:1 1 180px;min-width:0;color:var(--muted);overflow-wrap:anywhere}

@media(max-width:700px){
  .tool-panel{margin-top:12px;padding:13px 12px}
  .tool-grid{grid-template-columns:minmax(0,1fr);gap:9px}
  .tool-grid select,.tool-grid input{min-height:44px;padding-top:9px;padding-bottom:9px;font-size:16px}
  .tool-grid .btn{min-height:44px}
  .tool-actions .btn{flex:1 1 calc(50% - 4px);min-height:44px;padding:0 10px}
  .tool-new-shot input{min-height:42px;font-size:15px}
  .tool-diff table{min-width:440px}
  .tool-panel .text-link{min-height:38px}
}
@media(max-width:380px){
  .tool-actions .btn{flex-basis:100%}
}
@media(prefers-reduced-motion:reduce){
  .tool-panel .btn{transition:none}
}
</style>
