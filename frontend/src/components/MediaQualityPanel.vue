<script setup lang="ts">
import {computed,onBeforeUnmount,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {measureMedia,supportsQuality,type MediaQualityReport} from '../lib/media-quality'
import {initialLines,lineDifference,speechText,type ReviewLine,type ReviewRecord,type ReviewTimeline} from '../lib/media-review'
import MediaQualityEvidence from './MediaQualityEvidence.vue'
import Icon from './Icon.vue'

const props=defineProps<{projectId:string;nodeId:string}>()
const emit=defineEmits<{select:[id:string];ready:[ok:boolean]}>()
const store=useWorkbench()
const project=computed(()=>store.state.projects.find(p=>p.id===props.projectId))
const node=computed(()=>project.value?.nodes[props.nodeId])
const signing=computed(()=>['N28','N36','N37'].includes(props.nodeId))
const projectAssets=computed(()=>store.state.assets.filter(a=>a.projectId===props.projectId&&/^\/api\/v1\/files\/[A-Za-z0-9_-]+$/.test(a.fileRef)))
const assets=computed(()=>projectAssets.value.filter(a=>supportsQuality(props.nodeId,a.type)))
const assetId=ref(node.value?.acceptedMediaAssetId??'')
const asset=computed(()=>assets.value.find(a=>a.id===assetId.value))
const references=computed(()=>projectAssets.value.filter(a=>a.id!==assetId.value&&supportsQuality('N36',a.type)))
const referenceId=ref(''),reference=computed(()=>references.value.find(a=>a.id===referenceId.value))
const busy=ref(false),error=ref(''),technical=ref<MediaQualityReport>(),timeline=ref<ReviewTimeline>()
const receipt=computed(()=>node.value?.mediaReviews?.[assetId.value])
const report=computed(()=>signing.value?receipt.value?.report:technical.value)
const player=ref<HTMLMediaElement>(),stopAt=ref<number>(),note=ref(''),lines=ref<ReviewLine[]>([])
const checked=ref(false),tail=ref(false),noMouth=ref(false),externalCut=ref(false)
const labels={PENDING:'待人工复核',REWORK:'已退回返工',CONFIRMED:'人工已确认',STALE:'制作依据已变，请重新测量'}
let disposed=false,planRequest=0
onBeforeUnmount(()=>{disposed=true;player.value?.pause()})
watch([assetId,()=>receipt.value?.measuredAt,()=>receipt.value?.reviewedAt],()=>{
 emit('select',assetId.value)
 technical.value=undefined;stopAt.value=undefined;error.value=''
 const r=receipt.value
 referenceId.value=r?.referenceAssetId??'';note.value=r?.note??'';checked.value=!!r?.checked
 noMouth.value=!!r?.noVisibleDialogue;tail.value=!!r?.tailReviewed;externalCut.value=!!r?.externalCutReviewed
 lines.value=r?.lines?.map(row=>({...row}))??(props.nodeId==='N28'&&r?initialLines(r.report,asset.value?.expectedScript??''):[])
},{immediate:true})

watch([()=>props.projectId,()=>props.nodeId,()=>store.state.version],async()=>{
 if(props.nodeId!=='N37')return
 const generation=++planRequest
 try {
  const response=await fetch('/api/v1/media-quality/timeline?'+new URLSearchParams({projectId:props.projectId}))
  const json=await response.json()
  if(disposed||generation!==planRequest)return
  if(!response.ok)throw new Error(json.message??'剪辑采用表加载失败')
  timeline.value=json.data
 }catch(e){if(!disposed&&generation===planRequest){timeline.value=undefined;error.value=String(e)}}
},{immediate:true})

const signedForm=computed(()=>{
 const r=receipt.value
 return !!r&&r.status==='CONFIRMED'&&r.note===note.value&&r.referenceAssetId===referenceId.value&&r.noVisibleDialogue===noMouth.value&&r.externalCutReviewed===externalCut.value&&r.tailReviewed===tail.value&&r.checked===checked.value&&JSON.stringify(r.lines)===JSON.stringify(lines.value)
})
watch(signedForm,ok=>emit('ready',ok),{immediate:true})

async function inspect(){
 if(!asset.value)return
 const id=assetId.value
 busy.value=true;error.value=''
 try{
  if(signing.value) {
   const params=new URLSearchParams({projectId:props.projectId,nodeId:props.nodeId,assetId:id,expectedVersion:String(store.state.version)})
   const response=await fetch('/api/v1/media-quality/measure?'+params,{method:'POST',signal:AbortSignal.timeout(245000)})
   const json=await response.json()
   if(!response.ok)throw new Error(json.message??'测量失败')
   if(!await store.init())throw new Error('已保存测量，请刷新作品读取质检记录')
  } else {
   const result=await measureMedia(props.projectId,id)
   if(!disposed&&assetId.value===id)technical.value=result
  }
 }catch(e){if(!disposed)error.value=e instanceof Error?e.message:String(e)}
 finally{busy.value=false}
}
async function play(start:number,end?:number){
 const media=player.value
 if(!media)return
 stopAt.value=end;media.currentTime=start
 try{await media.play()}catch{error.value='请在播放器上点击播放'}
}
function timeUpdate(){if(player.value&&stopAt.value!==undefined&&player.value.currentTime>=stopAt.value){player.value.pause();stopAt.value=undefined}}
function addLine(){const start=Math.min(player.value?.currentTime??0,Math.max(0,(report.value?.durationSeconds??0)-0.001));lines.value.push({startSeconds:Number(start.toFixed(3)),endSeconds:Math.min(start+2,report.value?.durationSeconds??start+2),expected:'',heard:'',checked:false})}
async function save(status:ReviewRecord['status']){
 if(!report.value)return
 busy.value=true
 try{
  await store.command({type:'SAVE_MEDIA_REVIEW',payload:{projectId:props.projectId,nodeId:props.nodeId,assetId:assetId.value,sha256:report.value.sha256,status,note:note.value,
   referenceAssetId:referenceId.value,lines:lines.value,checked:checked.value,tailReviewed:tail.value,noVisibleDialogue:noMouth.value,externalCutReviewed:externalCut.value}},labels[status])
 }finally{busy.value=false}
}
function suspectCue(row:ReviewLine){
 const clean=(value:string)=>speechText(value,report.value?.speechVariants)
 const expected=Array.from(clean(row.expected)),heard=Array.from(clean(row.heard))
 let i=0
 while(i<expected.length&&i<heard.length&&expected[i]===heard[i])i++
 if(i===expected.length&&i===heard.length)return
 const words=(report.value?.speechWords??[]).filter(w=>w.startSeconds<row.endSeconds&&w.endSeconds>row.startSeconds)
 if(clean(words.map(w=>w.text).join(''))!==clean(row.heard))return
 let offset=0
 for(const word of words){offset+=Array.from(clean(word.text)).length;if(offset>i)return word}
 return words.at(-1)
}
function playSuspect(row:ReviewLine){const cue=suspectCue(row);if(cue)play(Math.max(0,cue.startSeconds-.18),cue.endSeconds+.18)}
const seconds=(n:number)=>Number(n.toFixed(3))
</script>

<template>
 <section v-if="store.connection==='server'" class="quality-panel" aria-label="原件质检">
  <div class="quality-head">
   <div class="quality-title"><span class="quality-icon" aria-hidden="true"><Icon name="ShieldCheck" :size="16"/></span><h3>原件质检</h3></div>
   <p v-if="asset" class="quality-status" role="status"><span :class="['badge',receipt?.status==='CONFIRMED'?'success':receipt?.status==='REWORK'?'warning':receipt?.status==='STALE'?'warning':'neutral']">{{report?(report.scanComplete?'技术测量完成':'技术测量部分覆盖'):'待技术测量'}}</span><span v-if="signing" :class="['badge',receipt?.status==='CONFIRMED'?'success':receipt?.status==='REWORK'?'warning':receipt?.status==='STALE'?'warning':'neutral']">{{receipt?labels[receipt.status]:'待人工复核'}}</span></p>
  </div>
  <p v-if="!assets.length" class="quality-empty">待送审原件。请先把本次使用的文件加入作品素材。</p>
  <label v-else class="quality-picker">选择送审原件<select v-model="assetId" :disabled="busy"><option value="">待选择原件</option><option v-for="item in assets" :key="item.id" :value="item.id">{{item.name}}</option></select></label>
  <p v-if="error" class="quality-error" role="alert">{{error}}</p>
  <template v-if="asset">
   <label v-if="nodeId==='N36'&&references.length" class="quality-picker">并排对照相邻镜头或角色参考<select v-model="referenceId"><option value="">选择参考画面</option><option v-for="item in references" :value="item.id" :key="item.id">{{item.name}}</option></select></label>
   <div class="review-pair">
    <figure>
     <figcaption>{{asset.name}}</figcaption>
     <video v-if="asset.type.startsWith('video/')" ref="player" :key="asset.id" :src="asset.fileRef" controls preload="metadata" aria-label="质检视频原件" @timeupdate="timeUpdate"/>
     <audio v-else-if="asset.type.startsWith('audio/')" ref="player" :key="asset.id" :src="asset.fileRef" controls preload="metadata" aria-label="质检音轨原件" @timeupdate="timeUpdate"/>
     <img v-else :src="asset.fileRef" :alt="asset.name">
    </figure>
    <figure v-if="reference">
     <figcaption>{{reference.name}} · 参考</figcaption>
     <img v-if="reference.type.startsWith('image/')" :src="reference.fileRef" :alt="reference.name">
     <video v-else :src="reference.fileRef" controls preload="metadata"/>
    </figure>
   </div>
   <div class="actions">
    <button class="btn" :disabled="busy" @click="inspect"><Icon name="Play" :size="14"/>{{busy?'处理中…':'测量原件'}}</button>
    <RouterLink class="text-link" :to="{path:'/runs',query:{projectId,node:nodeId,mediaAssetId:asset.id,referenceAssetId:referenceId||undefined}}"><Icon name="ArrowUpRight" :size="13"/>带原件启动专家协作</RouterLink>
   </div>
   <MediaQualityEvidence v-if="report" :report="report" :seekable="!asset.type.startsWith('image/')" @seek="play"/>
   <template v-if="nodeId==='N37'&&timeline">
    <div class="quality-timeline">
     <div class="quality-subhead"><h4>逐镜采用表</h4><span class="quality-timeline-source">{{timeline.sourceNode==='N32'?'精剪 N32 实际采用':timeline.sourceNode==='N31'?'粗剪 N31 采用，精剪尚未交接':'缺少工作台剪辑交接，需对照外部剪辑记录'}}</span></div>
     <details v-for="shot in timeline.shots" :key="shot.id" class="quality-shot">
      <summary>{{shot.shotId}} {{shot.title}} · {{shot.motionIntent==='STILL'?'有意静止':'动态画面'}}{{shot.gaps?.length?' · 有缺口':''}}</summary>
      <div class="quality-shot-body">
       <p v-for="p in shot.segments" :key="p.id"><button class="btn" type="button" @click="play(p.targetStartMs/1000,p.targetEndMs/1000)">{{p.targetStartMs/1000}}–{{p.targetEndMs/1000}} 秒</button> {{p.trackId}} · {{projectAssets.find(a=>a.id===p.assetId)?.name??p.assetId}} · {{p.sourceInMs!==undefined&&p.sourceOutMs!==undefined?'源 '+p.sourceInMs/1000+'–'+p.sourceOutMs/1000+' 秒':'静态原图'}} · {{p.active?p.reason:'采用已撤销'}}</p>
       <p v-for="gap in shot.gaps" :key="gap.startMs"><button class="btn" type="button" @click="play(gap.startMs/1000,gap.endMs/1000)">回看缺口 {{gap.startMs/1000}}–{{gap.endMs/1000}} 秒</button></p>
      </div>
     </details>
    </div>
   </template>
   <fieldset v-if="report&&signing" class="quality-review" :disabled="busy||receipt?.status==='STALE'">
    <legend>人工复核记录</legend>
    <template v-if="nodeId==='N28'">
     <p class="quality-note"><span v-if="report.speechEngine">{{report.speechEngine}} · </span>{{report.speechStatus==='TRANSCRIBED'?'以下为本机普通话识别初稿，请对照原稿复听。':report.speechStatus==='NO_SPEECH'?'本机未识别到台词，请试听并填写实听转写。':'本机转写不可用，请试听并填写实听转写。'}}</p>
     <p v-if="asset.expectedScript" class="quality-script">配音原稿 · {{asset.expectedScript}}</p>
     <div class="quality-speech-segments">
      <button v-for="seg in report.speechSegments" class="btn" type="button" :key="seg.startSeconds" @click="play(seg.startSeconds,seg.endSeconds)"><Icon name="Play" :size="13"/>听 {{seconds(seg.startSeconds)}} 秒 · {{seg.text}}</button>
     </div>
    </template>
    <label v-if="nodeId==='N37'" class="check-line"><input type="checkbox" v-model="noMouth"><span>全片无可见对白（在记录中说明）</span></label>
    <template v-if="nodeId==='N28'||nodeId==='N37'">
     <div class="review-line" v-for="(row,i) in lines" :key="i">
      <div class="actions">
       <label>起点（秒）<input type="number" min="0" step=".001" v-model.number="row.startSeconds" @input="row.checked=false"></label>
       <label>终点（秒）<input type="number" min="0" step=".001" v-model.number="row.endSeconds" @input="row.checked=false"></label>
       <button class="btn" type="button" @click="play(row.startSeconds,row.endSeconds)"><Icon name="Play" :size="13"/>回放本句</button>
      </div>
      <p v-if="row.endSeconds<=row.startSeconds" class="quality-note">本句尚无可靠识别时标，请回听后填写起止。</p>
      <label>原稿台词<input v-model="row.expected" @input="row.checked=false"></label>
      <template v-if="nodeId==='N28'">
       <label>实际听到的台词<input v-model="row.heard" @input="row.checked=false"></label>
       <p class="quality-note">{{lineDifference(row,report.speechVariants)}} <button v-if="suspectCue(row)" class="btn" type="button" @click="playSuspect(row)">回听疑似错词「{{suspectCue(row)?.text}}」</button></p>
      </template>
      <label class="check-line"><input type="checkbox" v-model="row.checked"><span>{{nodeId==='N28'?'已试听发音、语气并核对文字':'已对照最终音轨检查开口、收口和句中同步'}}</span></label>
      <div class="review-line-actions"><button class="btn subtle danger" type="button" @click="lines.splice(i,1)">移除本句</button></div>
     </div>
     <button class="btn" type="button" @click="addLine"><Icon name="Plus" :size="14"/>从播放位置添加一句</button>
    </template>
    <div class="quality-checks">
     <label v-if="nodeId==='N37'&&!timeline?.sourceNode" class="check-line"><input type="checkbox" v-model="externalCut"><span>已对照外部逐镜剪辑记录</span></label>
     <label v-if="!report.scanComplete" class="check-line"><input type="checkbox" v-model="tail"><span>已人工复核未扫描部分并在记录中注明范围</span></label>
    </div>
    <label>复核位置和结果<textarea v-model="note" rows="2" maxlength="4000" :placeholder="nodeId==='N36'?'记录构图、字幕遮挡和跨镜连续性':'记录时间点、发现的问题或不适用的原因'"></textarea></label>
    <label class="check-line"><input type="checkbox" v-model="checked"><span>已完整{{nodeId==='N28'?'试听原件并核对全部台词':'查看原件并核对上述项目'}}</span></label>
    <div class="actions quality-review-actions">
     <button class="btn" type="button" :disabled="busy" @click="save('PENDING')">保存待核记录</button>
     <button class="btn" type="button" :disabled="busy" @click="save('REWORK')">退回返工</button>
     <button class="btn primary" type="button" :disabled="busy" @click="save('CONFIRMED')"><Icon name="CheckCircle2" :size="14"/>人工确认本原件</button>
    </div>
   </fieldset>
  </template>
 </section>
</template>

<style scoped>
.quality-panel{min-width:0;margin:16px 0;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);color:var(--ink,#18213D);font-size:14px}
.quality-panel *{box-sizing:border-box}
.quality-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0;margin-bottom:10px}
.quality-title{display:flex;align-items:center;gap:8px;min-width:0}
.quality-icon{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:9px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.quality-head h3{margin:0;font-size:17px;font-weight:650;line-height:1.35;color:var(--ink,#18213D)}
.quality-status{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:0;font-size:12px;line-height:1.4;color:var(--muted,#596781)}
.quality-panel .badge{display:inline-flex;align-items:center;flex:none;max-width:100%;padding:3px 9px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:normal;overflow-wrap:anywhere}
.quality-panel .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.quality-panel .badge.warning{background:#FFF4E5;color:#8A5A14}
.quality-panel .badge.neutral{background:#F1F3F9;color:#4A536A}
.quality-empty{margin:0;padding:12px;border:1px dashed #D8DEEB;border-radius:10px;background:#FAFBFE;font-size:13px;line-height:1.6;color:var(--muted,#596781)}
.quality-picker{display:grid;gap:5px;max-width:460px;margin:8px 0;font-size:12px;font-weight:600;line-height:1.45;color:#2B3350}
.quality-panel select,.quality-panel input:not([type=checkbox]):not([type=radio]),.quality-panel textarea{width:100%;min-width:0;min-height:38px;padding:8px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#1E2540;font:inherit;font-size:13px;line-height:1.5;box-sizing:border-box}
.quality-panel select{padding-right:28px}
.quality-panel textarea{resize:vertical;min-height:70px;line-height:1.6}
.quality-panel select:focus,.quality-panel input:focus,.quality-panel textarea:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.quality-error{margin:10px 0;padding:9px 11px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.review-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:12px;min-width:0;margin-top:10px}
.review-pair figure{display:grid;gap:8px;align-content:start;min-width:0;margin:0;padding:10px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE}
.review-pair figcaption{font-size:12px;font-weight:650;line-height:1.45;color:#3A4360;overflow-wrap:anywhere}
.review-pair video,.review-pair img{display:block;width:100%;max-width:100%;max-height:320px;margin:0;object-fit:contain;border-radius:9px;background:#0F1628}
.review-pair audio{display:block;width:100%;max-width:100%;margin:0}
.actions{display:flex;align-items:end;gap:8px;flex-wrap:wrap;min-width:0}
.quality-panel .actions{margin:10px 0}
.quality-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;margin:0;padding:0 11px;border:1px solid #DCE1EC;border-radius:9px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.25;white-space:normal;text-align:left;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.quality-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.quality-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.quality-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.quality-panel .btn.subtle{background:#fff;border-color:#E3E7F1;color:#4A5360;font-weight:500}
.quality-panel .btn.subtle.danger{color:#A23D34}
.quality-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.quality-panel .btn:focus-visible,.quality-panel .text-link:focus-visible,.quality-panel summary:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.quality-panel .text-link{display:inline-flex;align-items:center;gap:5px;min-height:36px;padding:0 2px;border-radius:4px;color:var(--accent,#5146E5);font-size:13px;font-weight:500;text-decoration:none}
.quality-panel .text-link:hover{text-decoration:underline}
.quality-timeline{margin:12px 0;min-width:0}
.quality-subhead{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;min-width:0;margin-bottom:8px}
.quality-subhead h4{margin:0;font-size:14px;font-weight:650;color:var(--ink,#18213D)}
.quality-timeline-source{font-size:12px;line-height:1.5;color:var(--muted,#596781)}
.quality-shot{min-width:0;margin:8px 0;padding:8px 10px;border:1px solid #E3E7F1;border-radius:10px;background:#FAFBFE}
.quality-shot summary{display:flex;align-items:center;min-height:32px;cursor:pointer;font-size:13px;font-weight:600;line-height:1.5;color:#3A4360;overflow-wrap:anywhere}
.quality-shot-body{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;margin-top:6px;min-width:0}
.quality-shot-body p{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;margin:0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.quality-shot-body .btn{min-height:32px;padding:0 9px;font-size:12px;white-space:normal}
.quality-review{min-width:0;margin:12px 0 0;padding:12px 14px 14px;border:1px solid #E3E7F1;border-radius:12px;background:#FBFCFE}
.quality-review:disabled{opacity:.72}
.quality-review legend{padding:0 5px;font-size:13px;font-weight:650;line-height:1.4;color:#2B3350}
.quality-review>label,.review-line>label{display:grid;gap:5px;min-width:0;margin:8px 0;font-size:12px;font-weight:600;line-height:1.45;color:#2B3350}
.quality-review label.check-line{display:flex;align-items:flex-start;gap:8px;margin:8px 0;font-size:13px;font-weight:500;line-height:1.55;color:#3A4360;cursor:pointer}
.quality-review label.check-line input{flex:none;width:16px;height:16px;min-height:16px;margin:2px 0 0;padding:0;accent-color:var(--accent,#5146E5)}
.quality-review label.check-line span{min-width:0;overflow-wrap:anywhere}
.quality-review textarea{min-height:72px}
.quality-checks{display:grid;gap:2px;margin:6px 0}
.quality-checks label.check-line{margin:4px 0}
.quality-note{margin:6px 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.quality-note .btn{margin:4px 0;min-height:32px;padding:0 9px;font-size:12px}
.quality-script{margin:6px 0;padding:8px 10px;border:1px solid #E3E7F1;border-radius:9px;background:#fff;font-size:12px;line-height:1.6;color:#3A4360;overflow-wrap:anywhere}
.quality-speech-segments{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;min-width:0}
.quality-speech-segments .btn{flex:0 1 auto;max-width:100%;white-space:normal;overflow-wrap:anywhere;min-height:34px;font-weight:500}
.review-line{display:grid;grid-template-columns:minmax(0,1fr);gap:6px;min-width:0;margin:10px 0;padding:10px 12px;border:1px solid #E3E7F1;border-radius:10px;background:#fff}
.review-line .actions{align-items:end;margin:0}
.review-line .actions label{flex:1 1 110px;display:grid;gap:4px;min-width:0;margin:0;font-size:12px;font-weight:500;color:#4A5360}
.review-line .actions .btn{align-self:end;min-height:38px}
.review-line>label{margin:0}
.review-line>p{margin:0}
.review-line-actions{display:flex;justify-content:flex-end}
.quality-review-actions{align-items:center;margin-top:12px}
.quality-panel input[type=checkbox]:focus-visible,.quality-panel input[type=radio]:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
@media(max-width:700px){
 .quality-panel{padding:14px}
 .quality-review{padding:10px 12px 12px}
 .review-pair{grid-template-columns:minmax(0,1fr)}
 .quality-panel select,.quality-panel input:not([type=checkbox]):not([type=radio]),.quality-panel textarea{min-height:44px;font-size:16px}
 .quality-panel .btn{min-height:40px}
 .quality-panel .quality-review-actions .btn{flex:1 1 auto}
 .review-line .actions .btn{width:100%}
 .quality-speech-segments .btn{flex:1 1 100%}
}
@media(prefers-reduced-motion:reduce){.quality-panel .btn{transition:none}}
</style>
