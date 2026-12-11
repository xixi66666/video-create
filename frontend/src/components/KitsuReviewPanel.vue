<script setup lang="ts">
import {computed,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {productionApi,type KitsuPreviewAnnotation,type KitsuProject,type KitsuReadbackComment,type KitsuShot,type KitsuStatus,type KitsuTask,type ReviewRecord,type ToolBinding,type ToolReadiness} from '../lib/production-api'
const props=defineProps<{projectId:string;nodeId:string;kind:'CANDIDATE'|'ASSET';sourceId:string;label?:string;compact?:boolean;localShotId?:string}>()
const store=useWorkbench()
const open=ref(false),ready=ref<ToolReadiness>(),binding=ref<ToolBinding>({}),reviews=ref<ReviewRecord[]>([])
const projects=ref<KitsuProject[]>([]),shots=ref<KitsuShot[]>([]),tasks=ref<KitsuTask[]>([]),statuses=ref<KitsuStatus[]>([])
const kitsuProjectId=ref(''),shotId=ref(''),taskId=ref(''),statusId=ref('')
const busy=ref(false),error=ref(''),notice=ref('')
const kitsu=computed(()=>ready.value?.kitsu)
const shotEpisodeId=computed(()=>shots.value.find(item=>item.id===shotId.value)?.episode_id??'')
const bound=computed(()=>{
 const value=binding.value.kitsu
 if(!value)return
 const local=props.localShotId??''
 const found=value.bindings?.find(item=>(item.localShotId??'')===local)
 return found??(local?undefined:value)
})
const related=computed(()=>reviews.value.filter(row=>row.sourceId===props.sourceId&&row.kind===props.kind))
const uiLink=computed(()=>{
 const base=kitsu.value?.uiBase,value=bound.value
 if(!base||!value||!kitsu.value?.online)return ''
 return `${base.replace(/\/+$/,'')}/productions/${encodeURIComponent(value.projectId)}/shots/${encodeURIComponent(value.shotId)}`
})
const retryable=(state:string)=>['UPLOAD_INTERRUPTED','UNKNOWN','COMMENTED','PENDING','FAILED'].includes(state)
const retryLabel=(row:ReviewRecord)=>row.state==='UNKNOWN'?'核对原送审并续传':'续传原预览'
const comments=(value?:KitsuReadbackComment[])=>Array.isArray(value)?value:[]
const annotations=(value?:KitsuPreviewAnnotation[])=>Array.isArray(value)?value:[]
const commentText=(comment:KitsuReadbackComment)=>comment.text||comment.comment||'（无文本）'
const annotationText=(annotation:KitsuPreviewAnnotation)=>{
 const text=annotation.note??annotation.text??annotation.label
 if(typeof text==='string'&&text.trim())return text
 return annotation.id?`标注 ${annotation.id}`:'标注'
}
async function load(){
 try{
  ready.value=await productionApi.readiness()
  binding.value=await productionApi.bindings(props.projectId)
  const data=await productionApi.kitsuReviews(props.projectId)
  reviews.value=data.reviews??[]
  kitsuProjectId.value=bound.value?.projectId??''
  shotId.value=bound.value?.shotId??''
  taskId.value=bound.value?.taskId??''
  statusId.value=bound.value?.taskStatusId??''
  if(open.value&&kitsu.value?.online){if(!projects.value.length)projects.value=await productionApi.kitsuProjects();statuses.value=await productionApi.kitsuStatuses()}
 }catch(e){error.value=(e as Error).message}
}
async function chooseProject(){
 shots.value=[];tasks.value=[];shotId.value='';taskId.value=''
 if(!kitsuProjectId.value)return
 try{shots.value=await productionApi.kitsuShots(kitsuProjectId.value)}catch(e){error.value=(e as Error).message}
}
async function chooseShot(){
 tasks.value=[];taskId.value=''
 if(!kitsuProjectId.value||!shotId.value)return
 try{tasks.value=await productionApi.kitsuTasks(kitsuProjectId.value,shotId.value)}catch(e){error.value=(e as Error).message}
}
async function bind(){
 if(!kitsuProjectId.value||!shotId.value||!taskId.value)return
 busy.value=true;error.value=''
 try{
  await productionApi.kitsuBind({projectId:props.projectId,kitsuProjectId:kitsuProjectId.value,shotId:shotId.value,taskId:taskId.value,taskStatusId:statusId.value,localShotId:props.localShotId||'',episodeId:shotEpisodeId.value,expectedVersion:store.state.version})
  binding.value=await productionApi.bindings(props.projectId)
  await store.init()
  notice.value='已绑定 Kitsu 项目、镜头与审片任务。'
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function reveal(){
 open.value=true
 await load()
 if(kitsu.value?.online&&!projects.value.length){
  try{projects.value=await productionApi.kitsuProjects();statuses.value=await productionApi.kitsuStatuses()}catch(e){error.value=(e as Error).message}
 }
}
async function send(){
 if(!bound.value)return
 busy.value=true;error.value='';notice.value=''
 try{
  const result=await productionApi.kitsuSend({projectId:props.projectId,nodeId:props.nodeId,kind:props.kind,sourceId:props.sourceId,localShotId:props.localShotId||'',shotId:bound.value.shotId,taskStatusId:statusId.value||bound.value.taskStatusId,expectedVersion:store.state.version})
  notice.value=result.reused?'同一内容与镜号已存在，复用原审片版本。':'已送审到 Kitsu，等待原版播放、批注与状态回传。'
  const data=await productionApi.kitsuReviews(props.projectId)
  reviews.value=data.reviews??[]
  await store.init()
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function retry(row:ReviewRecord){
 busy.value=true;error.value=''
 const reconcile=row.state==='UNKNOWN'
 try{await productionApi.kitsuRetry({projectId:props.projectId,reviewId:row.id});await load();notice.value=reconcile?'已按原送审记录核对并续传 Kitsu 预览。':'已续传原 Kitsu 预览。'}
 catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
async function refresh(){
 busy.value=true;error.value=''
 try{
  const data=await productionApi.kitsuRefresh({projectId:props.projectId})
  const latest=await productionApi.kitsuReviews(props.projectId)
  reviews.value=latest.reviews??[]
  notice.value=`已读取 ${data.reviews.length} 条审片回传记录；采纳、返工或完成仍由操作者决定。`
 }catch(e){error.value=(e as Error).message}finally{busy.value=false}
}
</script>
<template>
 <span class="kitsu-send-wrap">
  <button class="btn" :class="compact?'compact':''" type="button" @click="reveal">{{label||'Kitsu 送审'}}</button>
  <div v-if="open" class="kitsu-dialog" role="dialog" aria-label="Kitsu 送审">
   <div class="kitsu-card">
    <div class="kitsu-head"><b>Kitsu / Zou 原版审片</b><button class="text-link" type="button" @click="open=false">关闭</button></div>
    <p class="tool-help">{{kitsu?.message}} 期望 Kitsu {{ready?.kitsuExpectedVersion}} / Zou {{ready?.zouExpectedVersion}}<template v-if="kitsu?.zouVersion">，上游报告 Zou {{kitsu.zouVersion}}</template>。</p>
    <p v-if="kitsu?.configured" class="tool-help">送审是内部动作，不向外部公开平台发送通知。上传内容必须为本作品已持久化原件。</p>
    <template v-if="kitsu?.online">
     <div class="kitsu-grid">
      <label>Kitsu 项目<select v-model="kitsuProjectId" :disabled="busy" @change="chooseProject"><option value="">选择项目</option><option v-for="item in projects" :key="item.id" :value="item.id">{{item.name}}</option></select></label>
      <label>镜头<select v-model="shotId" :disabled="busy||!kitsuProjectId" @change="chooseShot"><option value="">选择镜头</option><option v-for="item in shots" :key="item.id" :value="item.id">{{item.name}}</option></select></label>
      <label>审片任务<select v-model="taskId" :disabled="busy||!shotId"><option value="">选择任务</option><option v-for="item in tasks" :key="item.id" :value="item.id">{{item.name||item.id}} · {{item.task_status_id||''}}</option></select></label>
      <label>送审状态<select v-model="statusId" :disabled="busy"><option value="">使用绑定状态</option><option v-for="item in statuses" :key="item.id" :value="item.id">{{item.name}}</option></select></label>
     </div>
     <p class="tool-help" v-if="bound">当前绑定：项目 {{bound.projectId}} / 镜头 {{bound.shotId}} / 任务 {{bound.taskId}}。<a v-if="uiLink" :href="uiLink" target="_blank" rel="noopener">打开 Kitsu 原版镜头</a></p>
     <div class="kitsu-actions">
      <button class="btn" :disabled="busy||!kitsuProjectId||!shotId||!taskId" @click="bind">保存绑定</button>
      <button class="btn primary" :disabled="busy||!bound||!(statusId||bound.taskStatusId)" @click="send">显式送审当前原件</button>
      <button class="btn" :disabled="busy||!related.length" @click="refresh">读取评论与状态</button>
     </div>
     <p v-if="notice" class="tool-notice">{{notice}}</p>
     <p v-if="error" class="tool-error" role="alert">{{error}}</p>
     <div v-if="related.length" class="kitsu-reviews">
      <article v-for="row in related" :key="row.id">
       <b>{{row.state}}{{row.previewStatus?' · '+row.previewStatus:''}}</b>
       <span>SHA-256 {{row.assetSha256.slice(0,12)}}… · 镜号 {{row.shotId}}</span>
       <p v-if="row.error">{{row.error}}</p>
       <button v-if="retryable(row.state)" class="text-link" :disabled="busy" @click="retry(row)">{{retryLabel(row)}}</button>
       <template v-if="row.readback">
        <p v-if="row.readback.error" class="tool-error">{{row.readback.error}}</p>
        <p v-if="row.readback.task">任务状态 {{row.readback.task?.task_status_id||'未返回'}}</p>
        <div class="kitsu-readback" data-testid="kitsu-readback">
         <p data-testid="kitsu-preview-revision">当前预览版本 {{row.readback.previewRevision!==undefined?row.readback.previewRevision:'未返回'}}</p>
         <div data-testid="kitsu-current-comments">
          <b>当前版本评论 {{comments(row.readback.versionComments).length}}</b>
          <p v-for="comment in comments(row.readback.versionComments)" :key="comment.id">{{commentText(comment)}} · {{comment.created_at||''}}</p>
          <p v-if="!comments(row.readback.versionComments).length">当前版本暂无评论。</p>
         </div>
         <details v-if="comments(row.readback.otherVersionComments).length" data-testid="kitsu-other-version-comments">
          <summary>其他版本评论 {{comments(row.readback.otherVersionComments).length}}（不混入当前版本）</summary>
          <p v-for="comment in comments(row.readback.otherVersionComments)" :key="comment.id">{{commentText(comment)}} · {{comment.created_at||''}}</p>
         </details>
         <div data-testid="kitsu-general-comments">
          <b>任务通用评论 {{comments(row.readback.generalComments).length}}</b>
          <p v-for="comment in comments(row.readback.generalComments)" :key="comment.id">{{commentText(comment)}} · {{comment.created_at||''}}</p>
          <p v-if="!comments(row.readback.generalComments).length">暂无任务通用评论。</p>
         </div>
         <div data-testid="kitsu-annotations">
          <b>当前版本标注 {{annotations(row.readback.annotations).length}}</b>
          <p v-for="annotation in annotations(row.readback.annotations)" :key="annotation.id">{{annotationText(annotation)}}</p>
          <p v-if="!annotations(row.readback.annotations).length">当前版本暂无标注。</p>
         </div>
         <details v-if="comments(row.readback.comments).length" data-testid="kitsu-legacy-comments">
          <summary>旧记录评论 {{comments(row.readback.comments).length}}</summary>
          <p v-for="comment in comments(row.readback.comments)" :key="comment.id">{{commentText(comment)}} · {{comment.created_at||''}}</p>
         </details>
        </div>
       </template>
      </article>
     </div>
    </template>
    <p v-else class="tool-help">Kitsu/Zou 未连接；送审入口保留，但不会伪造成功。</p>
    <p v-if="error" class="tool-error" role="alert">{{error}}</p>
   </div>
  </div>
 </span>
</template>
<style scoped>
.kitsu-send-wrap{display:inline-block}.btn.compact{padding:6px 10px;font-size:12px}.kitsu-dialog{position:fixed;inset:0;z-index:80;background:rgba(18,22,32,.36);display:flex;align-items:center;justify-content:center;padding:18px}.kitsu-card{width:min(760px,100%);max-height:86vh;overflow:auto;background:#fff;border-radius:12px;padding:18px;box-shadow:0 18px 60px rgba(0,0,0,.24)}.kitsu-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.kitsu-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:12px 0}.kitsu-grid label{display:grid;gap:6px;font-size:12px}.kitsu-actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.tool-help{font-size:12px;line-height:1.7;color:#555d6c}.tool-notice{font-size:12px;color:#256b4b}.tool-error{font-size:12px;color:#8b402d}.kitsu-reviews article{border-top:1px solid var(--line);padding:10px 0;font-size:12px;line-height:1.7}.kitsu-reviews span{display:block;color:#555d6c;overflow-wrap:anywhere}.kitsu-reviews p{margin:4px 0}
</style>
