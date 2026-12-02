<script setup lang="ts">
import {computed,onBeforeUnmount,ref,watch} from 'vue'
import {useWorkbench} from '../stores/workbench'
import {measureMedia,supportsQuality,type MediaQualityReport} from '../lib/media-quality'
import {initialLines,lineDifference,speechText,type ReviewLine,type ReviewRecord,type ReviewTimeline} from '../lib/media-review'
import MediaQualityEvidence from './MediaQualityEvidence.vue'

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
  <h3>原件质检</h3>
  <p v-if="!assets.length">待送审原件。请先把本次使用的文件加入作品素材。</p>
  <label v-else>选择送审原件<select v-model="assetId" :disabled="busy"><option value="">待选择原件</option><option v-for="item in assets" :key="item.id" :value="item.id">{{item.name}}</option></select></label>
  <p v-if="error" role="alert">{{error}}</p>
  <template v-if="asset">
   <p role="status">{{report?(report.scanComplete?'技术测量完成':'技术测量部分覆盖'):'待技术测量'}}<span v-if="signing"> · {{receipt?labels[receipt.status]:'待人工复核'}}</span></p>
   <label v-if="nodeId==='N36'&&references.length">并排对照相邻镜头或角色参考<select v-model="referenceId"><option value="">选择参考画面</option><option v-for="item in references" :value="item.id" :key="item.id">{{item.name}}</option></select></label>
   <div class="review-pair"><figure><figcaption>{{asset.name}}</figcaption>
    <video v-if="asset.type.startsWith('video/')" ref="player" :key="asset.id" :src="asset.fileRef" controls preload="metadata" aria-label="质检视频原件" @timeupdate="timeUpdate"/>
    <audio v-else-if="asset.type.startsWith('audio/')" ref="player" :key="asset.id" :src="asset.fileRef" controls preload="metadata" aria-label="质检音轨原件" @timeupdate="timeUpdate"/>
    <img v-else :src="asset.fileRef" :alt="asset.name">
   </figure><figure v-if="reference"><figcaption>{{reference.name}} · 参考</figcaption><img v-if="reference.type.startsWith('image/')" :src="reference.fileRef" :alt="reference.name"><video v-else :src="reference.fileRef" controls preload="metadata"/></figure></div>
   <div class="actions"><button class="btn" :disabled="busy" @click="inspect">{{busy?'处理中…':'测量原件'}}</button><RouterLink class="text-link" :to="{path:'/runs',query:{projectId,node:nodeId,mediaAssetId:asset.id,referenceAssetId:referenceId||undefined}}">带原件启动专家协作</RouterLink></div>
   <MediaQualityEvidence v-if="report" :report="report" :seekable="!asset.type.startsWith('image/')" @seek="play"/>
   <template v-if="nodeId==='N37'&&timeline">
    <h4>逐镜采用表</h4>
    <p>{{timeline.sourceNode==='N32'?'精剪 N32 实际采用':timeline.sourceNode==='N31'?'粗剪 N31 采用，精剪尚未交接':'缺少工作台剪辑交接，需对照外部剪辑记录'}}</p>
    <details v-for="shot in timeline.shots" :key="shot.id"><summary>{{shot.shotId}} {{shot.title}} · {{shot.motionIntent==='STILL'?'有意静止':'动态画面'}}{{shot.gaps?.length?' · 有缺口':''}}</summary>
      <p v-for="p in shot.segments" :key="p.id"><button class="btn" @click="play(p.targetStartMs/1000,p.targetEndMs/1000)">{{p.targetStartMs/1000}}–{{p.targetEndMs/1000}} 秒</button> {{p.trackId}} · {{projectAssets.find(a=>a.id===p.assetId)?.name??p.assetId}} · {{p.sourceInMs!==undefined&&p.sourceOutMs!==undefined?'源 '+p.sourceInMs/1000+'–'+p.sourceOutMs/1000+' 秒':'静态原图'}} · {{p.active?p.reason:'采用已撤销'}}</p>
      <p v-for="gap in shot.gaps" :key="gap.startMs"><button class="btn" @click="play(gap.startMs/1000,gap.endMs/1000)">回看缺口 {{gap.startMs/1000}}–{{gap.endMs/1000}} 秒</button></p>
    </details>
   </template>
   <fieldset v-if="report&&signing" :disabled="busy||receipt?.status==='STALE'"><legend>人工复核记录</legend>
    <template v-if="nodeId==='N28'">
     <p><span v-if="report.speechEngine">{{report.speechEngine}} · </span>{{report.speechStatus==='TRANSCRIBED'?'以下为本机普通话识别初稿，请对照原稿复听。':report.speechStatus==='NO_SPEECH'?'本机未识别到台词，请试听并填写实听转写。':'本机转写不可用，请试听并填写实听转写。'}}</p>
     <p v-if="asset.expectedScript">配音原稿 · {{asset.expectedScript}}</p>
     <button v-for="seg in report.speechSegments" class="btn" :key="seg.startSeconds" @click="play(seg.startSeconds,seg.endSeconds)">听 {{seconds(seg.startSeconds)}} 秒 · {{seg.text}}</button>
    </template>
    <label v-if="nodeId==='N37'"><input type="checkbox" v-model="noMouth">全片无可见对白（在记录中说明）</label>
    <template v-if="nodeId==='N28'||nodeId==='N37'">
     <div class="review-line" v-for="(row,i) in lines" :key="i">
      <div class="actions"><label>起点（秒）<input type="number" min="0" step=".001" v-model.number="row.startSeconds" @input="row.checked=false"></label><label>终点（秒）<input type="number" min="0" step=".001" v-model.number="row.endSeconds" @input="row.checked=false"></label><button class="btn" @click="play(row.startSeconds,row.endSeconds)">回放本句</button></div>
      <p v-if="row.endSeconds<=row.startSeconds">本句尚无可靠识别时标，请回听后填写起止。</p><label>原稿台词<input v-model="row.expected" @input="row.checked=false"></label><template v-if="nodeId==='N28'"><label>实际听到的台词<input v-model="row.heard" @input="row.checked=false"></label><p>{{lineDifference(row,report.speechVariants)}} <button v-if="suspectCue(row)" class="btn" @click="playSuspect(row)">回听疑似错词「{{suspectCue(row)?.text}}」</button></p></template>
      <label><input type="checkbox" v-model="row.checked">{{nodeId==='N28'?'已试听发音、语气并核对文字':'已对照最终音轨检查开口、收口和句中同步'}}</label>
      <button class="btn" @click="lines.splice(i,1)">移除本句</button>
     </div><button class="btn" @click="addLine">从播放位置添加一句</button>
    </template>
    <label v-if="nodeId==='N37'&&!timeline?.sourceNode"><input type="checkbox" v-model="externalCut">已对照外部逐镜剪辑记录</label>
    <label v-if="!report.scanComplete"><input type="checkbox" v-model="tail">已人工复核未扫描部分并在记录中注明范围</label>
    <label>复核位置和结果<textarea v-model="note" rows="2" maxlength="4000" :placeholder="nodeId==='N36'?'记录构图、字幕遮挡和跨镜连续性':'记录时间点、发现的问题或不适用的原因'"/></label>
    <label><input type="checkbox" v-model="checked">已完整{{nodeId==='N28'?'试听原件并核对全部台词':'查看原件并核对上述项目'}}</label>
    <div class="actions"><button class="btn" @click="save('PENDING')">保存待核记录</button><button class="btn" @click="save('REWORK')">退回返工</button><button class="btn primary" @click="save('CONFIRMED')">人工确认本原件</button></div>
   </fieldset>
  </template>
 </section>
</template>

<style scoped>
.quality-panel{border-top:1px solid var(--line);margin:20px 0;padding-top:16px;font-size:13px}.quality-panel label{display:block;margin:8px 0}.quality-panel select,.quality-panel textarea,.review-line input:not([type=checkbox]){display:block;width:100%;padding:6px}.quality-panel figure{margin:0;min-width:0}.quality-panel audio,.quality-panel video,.quality-panel img{width:100%;max-height:320px;object-fit:contain;margin:8px 0}.review-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:12px}.actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center}.quality-panel fieldset,.review-line{border:1px solid var(--line);padding:10px;margin:12px 0}.actions input[type=number]{max-width:9em}.quality-panel details{margin:8px 0}
</style>
