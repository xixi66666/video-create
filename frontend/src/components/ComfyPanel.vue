<script setup lang="ts">
import {computed,onMounted,onUnmounted,ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {comfyApi,ComfyApiError,type ComfyReadiness,type ComfyRun,type ComfyTemplate} from '../lib/comfy-api'
import type {VisualBatch} from '../lib/visual-candidates'
import {h3TemplateLimits,isH3Template} from '../lib/h3-template'
import {frameOptionLabels} from '../lib/shot-guide'
import Icon from './Icon.vue'

const props=defineProps<{projectId:string;reasons:string[];nodeId?:'N27'|'N29';batch?:VisualBatch}>()
const store=useWorkbench(),readiness=ref<ComfyReadiness>({online:false,enabled:false,templates:[]}),runs=ref<ComfyRun[]>([])
const templateId=ref(''),prompt=ref(''),seed=ref(42),error=ref(''),busy=ref(false),loaded=ref(false),uncertainId=ref('')
const pendingKey=()=>`creator-comfy-pending-${props.projectId}`
function rememberPending(id:string){uncertainId.value=id;try{if(id)localStorage.setItem(pendingKey(),id);else localStorage.removeItem(pendingKey())}catch{/* 存储不可用时仍阻止当前页面重复提交 */}}
const statusNames:Record<string,string>={QUEUED:'等待投递',SUBMITTING:'正在提交',RUNNING:'生成中',COLLECTING:'正在回收素材',UNKNOWN:'结果未知 · 等待对账',FAILED:'生成失败',SUCCEEDED:'候选已生成'}
const active=computed(()=>!!uncertainId.value||runs.value.some(r=>['QUEUED','SUBMITTING','RUNNING','COLLECTING','UNKNOWN'].includes(r.state)))
const selectedTemplateId=computed(()=>props.batch?String(props.batch.parameters.localComfyTemplateId):templateId.value)
const template=computed(()=>readiness.value.templates.find(t=>t.id===selectedTemplateId.value))
const templateLimits=computed(()=>h3TemplateLimits(template.value))
const templateFrameText=computed(()=>frameOptionLabels(templateLimits.value.frameOptions,templateLimits.value.fps).join('、'))
const visibleRuns=computed(()=>runs.value.filter(r=>props.batch?r.batchId===props.batch.id:!r.batchId))
const status=computed(()=>readiness.value.enabled?(readiness.value.online?'ComfyUI 已连接':readiness.value.onDemand?'ComfyUI 按需启动':'暂不可用'):'暂不可用')
const templateAvailable=(item?:ComfyTemplate)=>readiness.value.online?!!item?.ready:!!readiness.value.onDemand&&!!item?.startable
const canStart=computed(()=>store.connection==='server'&&readiness.value.enabled&&templateAvailable(template.value)&&(props.batch||prompt.value.trim())&&Number.isSafeInteger(seed.value)&&seed.value>=0&&seed.value<=2147483647&&!props.reasons.length&&!active.value&&!busy.value)
let timer:ReturnType<typeof setInterval>|undefined,polling=false,stopped=false,lastReadiness=0
async function refresh(manual=false){
 if(polling||store.connection!=='server')return
 polling=true
 try{
  const checkReady=manual||!loaded.value||Date.now()-lastReadiness>=30000
  const [ready,list]=await Promise.all([checkReady?comfyApi<ComfyReadiness>('/readiness'):Promise.resolve(readiness.value),comfyApi<ComfyRun[]>('?projectId='+encodeURIComponent(props.projectId))])
  if(stopped)return
  if(checkReady)lastReadiness=Date.now()
  const wasActive=active.value
  const current=list.filter(r=>r.projectId===props.projectId&&r.nodeId===(props.nodeId??'N27'))
  const collected=current.some(r=>r.batchId&&r.state==='SUCCEEDED'&&!store.state.assets.some(a=>a.projectId===props.projectId&&a.fileRef===r.fileRef))
  readiness.value=ready;runs.value=current;loaded.value=true
  if(collected)await store.init()
  if(uncertainId.value&&runs.value.some(r=>r.id===uncertainId.value))rememberPending('')
  if(!ready.templates.some(t=>t.id===templateId.value))templateId.value=ready.templates.find(templateAvailable)?.id??''
  if(wasActive&&!active.value&&ready.onDemand)lastReadiness=0
  if(!uncertainId.value)error.value=''
 }catch(e){if(!stopped){lastReadiness=0;readiness.value={...readiness.value,online:false};if(manual||!loaded.value||!uncertainId.value)error.value=e instanceof Error?e.message:'无法连接视频生成服务'}}finally{polling=false}
}
async function start(){
 if(!canStart.value)return
 busy.value=true;error.value='';const id='comfy_'+crypto.randomUUID();rememberPending(id)
 try{
  const run=await comfyApi<ComfyRun>('',{id,projectId:props.projectId,nodeId:props.nodeId??'N27',templateId:selectedTemplateId.value,...(props.batch?{batchId:props.batch.id}:{prompt:prompt.value.trim()}),seed:seed.value})
  runs.value=[run,...runs.value.filter(item=>item.id!==run.id)]
  await refresh(true);store.toast('视频任务已提交，完成后请检查候选素材')
 }catch(e){
  if(e instanceof ComfyApiError&&e.status<500&&e.status!==408)rememberPending('')
  await refresh()
  error.value=uncertainId.value?'提交结果未知，请刷新记录并检查后端状态；不要重复提交。':e instanceof Error?e.message:'提交失败，请检查状态'
 }
 finally{busy.value=false}
}
async function adopt(run:ComfyRun){
 if(busy.value||run.state!=='SUCCEEDED'||run.adopted)return
 busy.value=true;error.value=''
 try{await comfyApi<ComfyRun>('/'+encodeURIComponent(run.id)+'/adopt',{});await store.init();await refresh(true);store.toast('候选视频已保存到素材库，节点仍需核对后手动完成')}
 catch(e){error.value=e instanceof Error?e.message:'采纳失败，请检查当前作品与制作方案'}finally{busy.value=false}
}
function safeFileRef(ref:string|undefined){return !!ref&&/^\/api\/v1\/files\/[a-zA-Z0-9_-]+$/.test(ref)}
onMounted(()=>{try{uncertainId.value=localStorage.getItem(pendingKey())??''}catch{/* 保留当前页面的保护 */}refresh(true);timer=setInterval(()=>{if(!document.hidden)refresh()},3000)})
onUnmounted(()=>{stopped=true;if(timer)clearInterval(timer)})
</script>

<template>
 <section class="comfy-panel" aria-label="ComfyUI 视频生成">
  <div class="comfy-heading">
   <div class="comfy-title">
    <span class="comfy-icon" aria-hidden="true"><Icon name="MonitorPlay" :size="16"/></span>
    <div><h3>{{batch?'本机镜头抽卡':'本机视频生成'}}</h3><p>{{batch?'沿用当前批次的提示词和参考素材，更换种子可重抽。':'按已确认的制作方案生成候选视频，检查后再放入素材库。'}}</p></div>
   </div>
   <span :class="['badge',readiness.enabled&&readiness.online?'success':'neutral']"><i aria-hidden="true"/>{{status}}</span>
  </div>
  <p v-if="store.connection!=='server'" class="comfy-note">请连接后端和远端数据库后使用视频生成。</p>
  <template v-else>
   <p v-if="readiness.message" class="comfy-note">{{readiness.message}}</p>
   <p v-if="error" class="comfy-error" role="alert">{{error}}</p>
   <p v-if="uncertainId" class="comfy-note comfy-warn">待核对的提交编号：<code>{{uncertainId}}</code>。若记录始终未出现，请先检查后端及 ComfyUI 状态。</p>
   <form @submit.prevent="start">
    <label v-if="!batch" class="comfy-field">已配置工作流<select v-model="templateId" aria-label="视频工作流" :disabled="!readiness.enabled||!(readiness.online||readiness.onDemand)"><option value="">选择工作流</option><option v-for="item in readiness.templates" :key="item.id" :value="item.id" :disabled="!templateAvailable(item)">{{item.name}}{{templateAvailable(item)?'':' · 不可用'}}</option></select></label>
    <p v-else class="comfy-current"><span>当前工作流</span><b>{{template?.name??batch.modelSnapshot.name}}</b></p>
    <p v-if="template?.message" class="comfy-note">{{template.message}}</p>
    <p v-if="template&&isH3Template(template)" class="comfy-note comfy-capability">模板能力：图片参考 {{templateLimits.maxImageReferences}} / 视频参考 {{templateLimits.maxVideoReferences}} / 音轨参考 {{templateLimits.maxAudioReferences}}<template v-if="templateLimits.supportsGuides"> · 支持时间轴引导（{{templateLimits.fps}}fps）</template><template v-if="templateFrameText"> · 帧档位 {{templateFrameText}}</template>。上镜尾段仅取末尾真实连续帧；引导不等于口型通过，生成后请按 3 帧验收并核对原声轨。</p>
    <label v-if="!batch" class="comfy-field">画面与声音描述<textarea v-model="prompt" aria-label="视频生成描述" maxlength="2000" rows="4" placeholder="填写经确认的镜头内容和声音要求"/></label>
    <p v-else class="comfy-prompt">{{batch.prompt}}</p>
    <div class="comfy-controls">
     <label class="comfy-field">随机种子<input v-model.number="seed" aria-label="随机种子" type="number" min="0" max="2147483647" step="1" required></label>
     <button class="btn primary" type="submit" :disabled="!canStart"><Icon name="Play" :size="15"/>生成候选视频</button>
     <button type="button" class="btn" @click="refresh(true)"><Icon name="RotateCcw" :size="15"/>刷新状态</button>
    </div>
    <p v-if="reasons.length" class="comfy-note comfy-warn">{{reasons[0]}}。完成依赖并确认制作方案后可生成。</p>
    <p v-else-if="active" class="comfy-note comfy-warn">已有任务正在处理或结果待核对；请先等待对账，不要重复提交。</p>
    <p class="comfy-note">任务可能耗时数分钟。生成文件是候选，不会自动完成节点或发布。</p>
   </form>
   <div v-if="visibleRuns.length" class="comfy-runs" aria-live="polite">
    <h4>{{batch?'本批次的生成记录':'本作品的生成记录'}} <span>{{visibleRuns.length}}</span></h4>
    <article v-for="run in visibleRuns" :key="run.id" class="comfy-run">
     <div class="comfy-run-heading">
      <div><b>{{statusNames[run.state]??run.state}}{{run.seed===undefined?'':' · seed '+run.seed}}</b><small>{{new Date(run.createdAt).toLocaleString('zh-CN')}}</small></div>
      <span :class="['badge',run.state==='SUCCEEDED'?'success':run.state==='FAILED'?'warning':'neutral']">{{run.state==='SUCCEEDED'?'已完成':run.state==='FAILED'?'失败':'处理中'}}</span>
     </div>
     <p v-if="run.message">{{run.message}}</p>
     <p v-if="run.state==='UNKNOWN'" class="comfy-warn">任务可能已被接收，请等待服务对账；不要重新提交。</p>
     <template v-if="!batch&&run.state==='SUCCEEDED'&&safeFileRef(run.fileRef)">
      <video :src="run.fileRef" controls preload="metadata" aria-label="生成的视频候选"/>
      <div class="comfy-actions">
       <a class="text-link" :href="run.fileRef" target="_blank" rel="noopener"><Icon name="ExternalLink" :size="13"/>打开候选视频</a>
       <button class="btn" type="button" :disabled="busy||run.adopted" @click="adopt(run)">{{run.adopted?'已放入素材库':'采纳到素材库'}}</button>
      </div>
     </template>
    </article>
   </div>
  </template>
 </section>
</template>

<style scoped>
.comfy-panel{min-width:0;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);color:var(--ink,#18213D);font-size:14px}
.comfy-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;min-width:0}
.comfy-title{display:flex;align-items:flex-start;gap:10px;flex:1 1 260px;min-width:0}
.comfy-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.comfy-title>div{min-width:0}
.comfy-heading h3{margin:0 0 2px;font-size:16px;font-weight:650;line-height:1.35;color:var(--ink,#18213D)}
.comfy-heading p,.comfy-note,.comfy-run p{margin:0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.comfy-panel .badge{display:inline-flex;align-items:center;gap:5px;flex:none;padding:3px 9px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.comfy-panel .badge i{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor}
.comfy-panel .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.comfy-panel .badge.warning{background:#FFF4E5;color:#8A5A14}
.comfy-panel .badge.neutral{background:#F1F3F9;color:#4A536A}
.comfy-panel .comfy-note{margin:8px 0}
.comfy-panel .comfy-warn{color:#7A4E12}
.comfy-panel .comfy-error{margin:10px 0;padding:9px 11px;border:1px solid #F5DAD2;border-radius:10px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.comfy-panel code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:#4A5360;overflow-wrap:anywhere;word-break:break-word}
.comfy-panel form{display:grid;gap:10px;margin-top:12px;min-width:0}
.comfy-field{display:grid;gap:5px;min-width:0;font-size:12px;font-weight:600;line-height:1.45;color:#2B3350}
.comfy-panel select,.comfy-panel textarea,.comfy-panel input:not([type=checkbox]):not([type=radio]){width:100%;min-width:0;min-height:40px;padding:9px 11px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#1E2540;font:inherit;font-size:13px;line-height:1.5;box-sizing:border-box;resize:vertical}
.comfy-panel select:focus,.comfy-panel textarea:focus,.comfy-panel input:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.comfy-panel select:disabled,.comfy-panel textarea:disabled,.comfy-panel input:disabled{background:#F5F6FA;color:#8A92A6}
.comfy-panel textarea{min-height:92px;line-height:1.65}
.comfy-current{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;margin:0;padding:9px 11px;border:1px solid #E6EAF3;border-radius:10px;background:#FAFBFE;font-size:12px;color:var(--muted,#596781);overflow-wrap:anywhere}
.comfy-current b{color:var(--ink,#18213D);font-weight:600}
.comfy-prompt{margin:0;padding:9px 11px;border:1px solid #E6EAF3;border-radius:10px;background:#FAFBFE;font-size:13px;line-height:1.6;color:#3A4360;overflow-wrap:anywhere}
.comfy-capability{padding:9px 11px;border:1px solid #E6EAF3;border-radius:10px;background:#F8F9FD}
.comfy-controls{display:flex;align-items:end;gap:8px;flex-wrap:wrap;min-width:0}
.comfy-controls .comfy-field{flex:1 1 150px;max-width:220px}
.comfy-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;margin:0;padding:0 14px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.comfy-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.comfy-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.comfy-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.comfy-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.comfy-panel .btn:focus-visible,.comfy-panel .text-link:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.comfy-panel .text-link{display:inline-flex;align-items:center;gap:5px;min-height:36px;padding:0 2px;color:var(--accent,#5146E5);font-size:13px;font-weight:500;text-decoration:none;border-radius:4px}
.comfy-panel .text-link:hover{text-decoration:underline}
.comfy-runs{margin-top:14px;padding-top:12px;border-top:1px solid #EEF1F7;min-width:0}
.comfy-runs h4{display:flex;align-items:center;gap:7px;margin:0 0 8px;font-size:13px;font-weight:650;color:var(--ink,#18213D)}
.comfy-runs h4 span{display:inline-grid;place-items:center;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600}
.comfy-run{display:grid;gap:7px;margin-top:8px;padding:11px 12px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE;min-width:0}
.comfy-run-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:6px 10px;flex-wrap:wrap;min-width:0}
.comfy-run-heading>div{min-width:0}
.comfy-run-heading b{display:block;font-size:13px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.comfy-run-heading small{display:block;margin-top:2px;font-size:12px;color:var(--muted,#596781)}
.comfy-run video{display:block;width:100%;max-width:100%;max-height:320px;margin:2px 0;border-radius:10px;background:#0F1628}
.comfy-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
@media(max-width:640px){
 .comfy-panel{padding:14px}
 .comfy-controls{align-items:stretch;flex-direction:column;flex-wrap:nowrap}
 .comfy-controls .comfy-field{flex:0 0 auto;width:100%;max-width:none}
 .comfy-controls .btn{width:100%;min-height:44px}
 .comfy-panel select,.comfy-panel textarea,.comfy-panel input:not([type=checkbox]):not([type=radio]){min-height:44px;font-size:16px}
 .comfy-actions .btn{width:100%}
}
@media(prefers-reduced-motion:reduce){.comfy-panel .btn{transition:none}}
</style>
