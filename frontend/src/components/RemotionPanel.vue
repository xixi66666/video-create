<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,reactive,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import Icon from './Icon.vue'
import {
  buildRemotionPayload,defaultRemotionParams,newRemotionJobId,remotionApi,RemotionApiError,validRemotionFileRef,
  type RemotionJob,type RemotionNodeId,type RemotionParamValues,type RemotionPayload,type RemotionReadiness,type RemotionTemplate,
} from '../lib/remotion'

const props=defineProps<{projectId:string;nodeId:string}>()
const store=useWorkbench()
const readiness=ref<RemotionReadiness>()
const jobs=ref<RemotionJob[]>([])
const selectedTemplateId=ref('')
const params=reactive<Record<string, any>>({})
const busy=ref(false),loading=ref(false),error=ref(''),notice=ref('')
const clientErrors=ref<string[]>([])
const pending=ref<RemotionPayload>()
let epoch=0,disposed=false,timer:ReturnType<typeof setInterval>|undefined,polling=false,syncingAsset=false

const nodeId=computed<RemotionNodeId>(()=>props.nodeId==='N33'?'N33':'N34')
const templates=computed(()=>readiness.value?.templates??[])
const selectedTemplate=computed<RemotionTemplate|undefined>(()=>templates.value.find(t=>t.id===selectedTemplateId.value)??templates.value[0])
const activeJob=computed(()=>jobs.value.some(job=>['QUEUED','RUNNING'].includes(job.state)))
const stateNames:Record<string,string>={QUEUED:'排队中',RUNNING:'渲染中',SUCCEEDED:'渲染完成',FAILED:'渲染失败',INTERRUPTED:'已中断'}
const heading=computed(()=>nodeId.value==='N33'?'Remotion · 字幕与文字动画模板':'Remotion · 说明画面模板')

function resetParams(template:RemotionTemplate|undefined){
 for(const key of Object.keys(params))delete params[key]
 Object.assign(params,defaultRemotionParams(template))
}
function selectTemplate(){
 const template=selectedTemplate.value
 if(!template)return
 selectedTemplateId.value=template.id
 resetParams(template)
}
function templateMeta(template:RemotionTemplate|undefined){
 if(!template)return ''
 const seconds=(template.durationInFrames/template.fps).toFixed(1)
 return `${template.width}×${template.height} · ${template.fps}fps · ${seconds}s · v${template.revision}`
}
function safeHref(ref:string|undefined){return validRemotionFileRef(ref)?ref:''}

async function refreshReadiness(){
 if(store.connection!=='server')return
 const current=epoch
 try{
  const result=await remotionApi.readiness()
  if(disposed||current!==epoch)return
  readiness.value=result
  if(!result.templates.some(t=>t.id===selectedTemplateId.value)){
   selectedTemplateId.value=result.templates[0]?.id??''
   resetParams(result.templates[0])
  }
 }catch(e){
  if(!disposed&&current===epoch)error.value=e instanceof Error?e.message:'无法读取 Remotion 就绪状态'
 }
}
async function refreshJobs(){
 if(store.connection!=='server'||polling)return
 const current=epoch,projectId=props.projectId
 polling=true
 try{
  const list=await remotionApi.jobs(projectId)
  if(disposed||current!==epoch||projectId!==props.projectId)return
  jobs.value=list.filter(job=>job.projectId===projectId)
  const collected=jobs.value.some(job=>job.state==='SUCCEEDED'&&job.result?.assetId&&!store.state.assets.some(asset=>asset.id===job.result?.assetId))
  if(collected&&!syncingAsset){
   syncingAsset=true
   try{await store.init()}finally{syncingAsset=false}
  }
 }catch(e){
  if(!disposed&&current===epoch&&!readiness.value)error.value=e instanceof Error?e.message:'Remotion 任务加载失败'
 }finally{polling=false}
}
async function refreshAll(manual=false){
 if(disposed||store.connection!=='server')return
 if(manual)loading.value=true
 try{await Promise.all([refreshReadiness(),refreshJobs()])}finally{loading.value=false}
}

async function submitPayload(payload:RemotionPayload){
 if(busy.value)return
 busy.value=true;error.value='';clientErrors.value=[]
 pending.value=payload
 try{
  const job=await remotionApi.create(payload)
  pending.value=undefined
  notice.value='Remotion 渲染任务已受理。完成后成片会保存到作品素材，不会自动完成节点或通过 N37。'
  jobs.value=[job,...jobs.value.filter(item=>item.id!==job.id)]
  await refreshJobs()
  store.toast('Remotion 渲染任务已受理')
 }catch(e){
  if(e instanceof RemotionApiError&&e.status<500&&e.status!==408){
   pending.value=undefined
   error.value=e.message
   if(e.status===409)await store.init()
  }else{
   error.value='未收到受理结果。可使用同一任务编号重试提交，避免重复任务。'
  }
 }finally{busy.value=false}
}
async function submit(){
 const template=selectedTemplate.value
 const id=pending.value?.id??newRemotionJobId()
 const built=buildRemotionPayload(template,params,{id,projectId:props.projectId,nodeId:nodeId.value,expectedVersion:store.state.version})
 if(!built.ok||!built.payload){clientErrors.value=built.errors;return}
 await submitPayload(built.payload)
}
async function retryPending(){
 if(!pending.value||busy.value)return
 await submitPayload(pending.value)
}
async function retryJob(job:RemotionJob){
 if(busy.value||!job.request)return
 const template=templates.value.find(t=>t.id===job.request?.templateId)
 if(!template){error.value='原模板已停用或版本变化，请重新选择模板后渲染';return}
 const values:RemotionParamValues={...defaultRemotionParams(template),...job.request.params}
 const built=buildRemotionPayload(template,values,{id:newRemotionJobId(),projectId:props.projectId,nodeId:job.request.nodeId,expectedVersion:store.state.version})
 if(!built.ok||!built.payload){clientErrors.value=built.errors;return}
 await submitPayload(built.payload)
}
function jobTemplateName(job:RemotionJob){
 return job.template?.name??job.request?.templateId??'模板'
}

watch(()=>[props.projectId,props.nodeId],()=>{
 epoch++
 readiness.value=undefined;jobs.value=[];selectedTemplateId.value=''
 resetParams(undefined);pending.value=undefined;error.value='';notice.value='';clientErrors.value=[]
 if(store.connection==='server')void refreshAll(true)
},{immediate:true})
watch(()=>store.connection,value=>{if(value==='server')void refreshAll(true)})
watch(templates,list=>{
 if(!list.length)return
 if(!list.some(t=>t.id===selectedTemplateId.value)){
  selectedTemplateId.value=list[0].id
  resetParams(list[0])
 }
})
onMounted(()=>{
 timer=setInterval(()=>{if(!document.hidden&&store.connection==='server')void refreshJobs()},3000)
})
onBeforeUnmount(()=>{
 disposed=true;epoch++
 if(timer)clearInterval(timer)
})
</script>

<template>
 <section class="remotion-panel" aria-label="Remotion 模板渲染">
  <div class="rm-heading">
   <div class="rm-title">
    <span class="rm-icon" aria-hidden="true"><Icon name="PanelsTopLeft" :size="16"/></span>
    <div>
     <h3>{{heading}}</h3>
     <p>选择已登记模板并填写参数，渲染为竖屏 MP4 素材；加入作品素材后由你在 N31/N32 时间线采用。不会自动完成节点或通过 N37。</p>
    </div>
   </div>
   <button class="btn" type="button" :disabled="loading||busy" @click="refreshAll(true)"><Icon name="RotateCcw" :size="14"/>{{loading?'刷新中…':'刷新模板与任务'}}</button>
  </div>
  <p v-if="store.connection!=='server'" class="rm-note">请连接远端数据库后端后使用 Remotion 模板渲染；本面板不会改写浏览器本地存储。</p>
  <template v-else>
   <p v-if="error" class="rm-error" role="alert">{{error}}</p>
   <p v-if="notice" class="rm-note rm-notice">{{notice}}</p>

   <div v-if="readiness" class="rm-status">
    <div class="rm-status-head">
     <b>Remotion</b>
     <span :class="['badge',readiness.available?'success':readiness.enabled?'warning':'neutral']"><i aria-hidden="true"/>{{readiness.available?'本机可用':readiness.enabled?'未就绪':'未配置'}}</span>
    </div>
    <p>{{readiness.message}}</p>
    <small v-if="readiness.available">模板 {{templates.length}} 个<template v-if="readiness.remotionVersion"> · Remotion {{readiness.remotionVersion}}</template><template v-if="readiness.nodeVersion"> · Node {{readiness.nodeVersion}}</template></small>
    <small v-if="readiness.missing?.length">缺少白名单模板：{{readiness.missing.join('、')}}</small>
   </div>

   <template v-if="readiness?.available&&templates.length">
    <div class="rm-template-row">
     <label>模板
      <select v-model="selectedTemplateId" aria-label="Remotion 模板" @change="selectTemplate">
       <option v-for="template in templates" :key="template.id" :value="template.id">{{template.name}}（v{{template.revision}}）</option>
      </select>
     </label>
     <p v-if="selectedTemplate" class="rm-note">{{selectedTemplate.description}}<br><small>{{templateMeta(selectedTemplate)}}</small></p>
    </div>

    <form v-if="selectedTemplate" class="rm-form" @submit.prevent="submit">
     <fieldset class="rm-fieldset">
      <legend>模板参数</legend>
      <div class="rm-grid">
       <label v-for="param in selectedTemplate.params" :key="param.key" :class="{wide:param.multiline}">
        {{param.label}}<span v-if="param.required" aria-hidden="true"> *</span>
        <textarea v-if="param.type==='text'&&param.multiline" v-model="params[param.key]" rows="3" :maxlength="param.maxLength" :aria-label="param.label"/>
        <input v-else-if="param.type==='text'" v-model="params[param.key]" type="text" :maxlength="param.maxLength" :aria-label="param.label">
        <input v-else-if="param.type==='number'" v-model.number="params[param.key]" type="number" :min="param.min" :max="param.max" step="any" :aria-label="param.label">
        <select v-else-if="param.type==='enum'" v-model="params[param.key]" :aria-label="param.label">
         <option v-for="option in param.options??[]" :key="option" :value="option">{{option}}</option>
        </select>
        <span v-else class="rm-check"><input v-model="params[param.key]" type="checkbox" :aria-label="param.label"><span>启用</span></span>
       </label>
      </div>
      <p class="rm-note">模板 {{selectedTemplate.id}} v{{selectedTemplate.revision}} 由服务端固定；输出 {{selectedTemplate.width}}×{{selectedTemplate.height}} MP4，参数与版本会记录到素材来源。</p>
     </fieldset>
     <ul v-if="clientErrors.length" class="rm-errors" role="alert">
      <li v-for="(item,index) in clientErrors" :key="index">{{item}}</li>
     </ul>
     <div class="rm-actions">
      <button class="btn primary" type="submit" :disabled="busy||!selectedTemplate"><Icon name="Play" :size="15"/>{{busy?'提交中…':pending?'重试提交新任务':'渲染模板'}}</button>
      <button v-if="pending" class="btn" type="button" :disabled="busy" @click="retryPending">按原任务编号重试提交</button>
      <span v-if="pending" class="rm-note">待确认任务编号：<code>{{pending.id}}</code></span>
     </div>
    </form>
   </template>
   <p v-else-if="readiness&&!readiness.available" class="rm-note">Remotion 未就绪时不会创建任务；请按上方原因补齐本机 Node、模板工程依赖、模板清单与 FFprobe 后刷新。</p>

   <div class="rm-jobs" aria-live="polite">
    <div class="rm-section-head"><h4>本作品 Remotion 渲染记录</h4><span v-if="jobs.length" class="rm-count">{{jobs.length}} 条</span></div>
    <p v-if="!jobs.length" class="rm-note">还没有模板渲染任务。渲染成功后成片会出现在作品素材中，可到 N31/N32 时间线采用。</p>
    <article v-for="job in jobs" :key="job.id" class="rm-job">
     <div class="rm-job-head">
      <div class="rm-job-title"><b>{{stateNames[job.state]??job.state}}</b><span :class="['badge',job.state==='SUCCEEDED'?'success':job.state==='FAILED'||job.state==='INTERRUPTED'?'warning':'neutral']">{{job.id}}</span></div>
      <small>{{new Date(job.createdAt).toLocaleString('zh-CN')}}</small>
     </div>
     <p>{{job.message}}</p>
     <p class="rm-note">{{job.nodeId}} · {{jobTemplateName(job)}}<template v-if="job.template"> v{{job.template.revision}} · {{job.template.width}}×{{job.template.height}} · {{job.template.fps}}fps</template></p>
     <template v-if="job.state==='SUCCEEDED'&&job.result">
      <video v-if="safeHref(job.result.fileRef)" :src="safeHref(job.result.fileRef)" controls preload="metadata" aria-label="Remotion 渲染结果"></video>
      <p class="rm-note">{{job.result.width}}×{{job.result.height}} · {{job.result.fps}}fps · {{(job.result.durationMs/1000).toFixed(2)}}s · {{job.result.sha256.slice(0,16)}}…</p>
      <p class="rm-note">已加入作品素材（{{job.result.assetId}}）。请人工核对文字、版式与动态效果；系统不会自动完成节点或通过 N37。</p>
      <div class="rm-actions"><a v-if="safeHref(job.result.fileRef)" class="text-link" :href="safeHref(job.result.fileRef)" target="_blank" rel="noopener"><Icon name="ExternalLink" :size="13"/>打开成片原件</a></div>
     </template>
     <div v-if="['FAILED','INTERRUPTED'].includes(job.state)" class="rm-actions">
      <button class="btn" type="button" :disabled="busy||activeJob" @click="retryJob(job)"><Icon name="RotateCcw" :size="14"/>用相同参数重新提交（新任务编号）</button>
     </div>
    </article>
   </div>
  </template>
 </section>
</template>

<style scoped>
.remotion-panel{min-width:0;margin:14px 0 0;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);color:var(--ink,#18213D);font-size:14px}
.remotion-panel *{box-sizing:border-box}
.rm-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px 16px;flex-wrap:wrap;min-width:0}
.rm-title{display:flex;align-items:flex-start;gap:10px;flex:1 1 300px;min-width:0}
.rm-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.rm-title>div{min-width:0}
.rm-heading h3{margin:0 0 2px;font-size:17px;font-weight:650;line-height:1.35;color:var(--ink,#18213D)}
.rm-heading p,.rm-note,.rm-job p{margin:6px 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere;word-break:break-word}
.rm-notice{padding:9px 11px;border:1px solid #CFEBE0;border-radius:9px;background:#F1FAF6;color:#1F6F58!important}
.rm-error{margin:10px 0;padding:9px 11px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.remotion-panel .badge{display:inline-flex;align-items:center;gap:4px;flex:none;max-width:100%;padding:3px 8px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:normal;overflow-wrap:anywhere}
.remotion-panel .badge i{display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}
.remotion-panel .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.remotion-panel .badge.warning{background:#FFF4E5;color:#8A5A14}
.remotion-panel .badge.neutral{background:#F1F3F9;color:#4A536A}
.rm-status{margin:12px 0;padding:10px 12px;border:1px solid #E6EAF3;border-radius:12px;background:#FAFBFE}
.rm-status-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.rm-status b{font-size:13px;font-weight:650;color:#2B3350}
.rm-status p,.rm-status small{display:block;margin:4px 0 0;font-size:12px;line-height:1.55;color:var(--muted,#596781);overflow-wrap:anywhere}
.rm-template-row{display:grid;grid-template-columns:minmax(180px,260px) minmax(0,1fr);gap:12px 16px;align-items:start;margin:12px 0}
.rm-template-row label,.rm-grid label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:12px;font-weight:600;line-height:1.5;color:#6B7387}
.remotion-panel select,.remotion-panel input[type=text],.remotion-panel input[type=number],.remotion-panel textarea{width:100%;min-width:0;min-height:38px;padding:8px 10px;border:1px solid #DCE1EC;border-radius:9px;background:#fff;color:var(--ink,#18213D);font:inherit;font-size:13px;font-weight:500;line-height:1.4}
.remotion-panel textarea{resize:vertical}
.rm-fieldset{margin:0;padding:14px 16px;border:1px solid #E6EAF3;border-radius:12px;min-width:0}
.rm-fieldset legend{padding:0 6px;font-size:13px;font-weight:650;color:#2B3350}
.rm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:12px 14px}
.rm-grid label.wide{grid-column:1/-1}
.rm-check{display:flex!important;flex-direction:row!important;align-items:center;gap:8px;min-height:38px}
.rm-check input{width:16px;height:16px}
.rm-errors{margin:10px 0 0;padding:9px 12px 9px 28px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.6}
.rm-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:12px 0 0}
.rm-jobs{margin-top:18px;padding-top:14px;border-top:1px solid #EEF1F6}
.rm-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.rm-section-head h4{margin:0;font-size:14px;font-weight:650;color:#2B3350}
.rm-count{font-size:12px;color:#6B7387}
.rm-job{padding:12px 0;border-bottom:1px solid #EEF1F6}
.rm-job:last-child{border-bottom:0}
.rm-job-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}
.rm-job-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.rm-job-title b{font-size:13px;font-weight:650;color:#2B3350}
.rm-job-head small{font-size:12px;color:#6B7387}
.rm-job video{display:block;width:100%;max-width:280px;max-height:480px;margin:8px 0;border-radius:10px;background:#0E1230}
@media (max-width:640px){.remotion-panel{padding:14px 12px}.rm-template-row{grid-template-columns:minmax(0,1fr)}.rm-fieldset{padding:12px}}
</style>
