<script setup lang="ts">
import {computed,reactive,ref} from 'vue'
import type {Asset} from '../lib/domain'
import type {VisualCandidate} from '../lib/visual-candidates'
import {audioOverrunWarning,formatFrameTime,formatSeconds,frameOptionLabels,guideKindNames,guidesConflict,secondsToFrames,framesToSeconds,tailClipLabel,tailClipOptions,tailGuideEndFrame,validateGuideDraft,validateGuideDrafts,H3_FPS,type GuideDraft,type TailClipFrames} from '../lib/shot-guide'
import {moveItem} from '../lib/local-reference'
import Icon from './Icon.vue'

const props=defineProps<{
 candidates:VisualCandidate[]
 images:VisualCandidate[]
 videos:VisualCandidate[]
 audioAssets:Asset[]
 audioUrls:Record<string,string>
 candidateNames:Record<string,string>
 fps?:number
 maxDurationMs?:number
 targetFrames?:number
 frameOptions?:number[]
}>()
const guides=defineModel<GuideDraft[]>('guides',{required:true})

const fps=computed(()=>props.fps??H3_FPS)
const audioAssetIds=computed(()=>new Set(props.audioAssets.map(asset=>asset.id)))
const addKind=ref<'IMAGE'|'TAIL'|'AUDIO'>('IMAGE')
const addCandidateId=ref(''),addAssetId=ref('')
const addFrame=ref<number|''>(0),addSeconds=ref<number|''>(0)
const addClipFrames=ref<TailClipFrames>(22)
const error=ref('')
const audioDurations=reactive<Record<string,number>>({})

const addDraft=computed<GuideDraft>(()=>({
 kind:addKind.value,
 frameIndex:typeof addFrame.value==='number'?addFrame.value:Number.NaN,
 ...(addKind.value==='AUDIO'?{assetId:addAssetId.value}:{candidateId:addCandidateId.value}),
 ...(addKind.value==='TAIL'?{clipFrames:addClipFrames.value}:{}),
}))
const addError=computed(()=>{
 const base=validateGuideDraft(addDraft.value,{candidates:props.candidates,audioAssetIds:audioAssetIds.value,fps:fps.value,maxFrames:props.targetFrames})
 if(base)return base
 if(guides.value.some(guide=>guidesConflict(guide,addDraft.value)))return '同一轨道同一帧或时间帧区间不能重复引导'
 return ''
})
const allErrors=computed(()=>validateGuideDrafts(guides.value,{candidates:props.candidates,audioAssetIds:audioAssetIds.value,fps:fps.value,maxFrames:props.targetFrames}))

const assetName=(assetId:string)=>props.audioAssets.find(asset=>asset.id===assetId)?.name??assetId
const audioUrl=(assetId:string)=>props.audioUrls[assetId]??props.audioAssets.find(asset=>asset.id===assetId)?.fileRef??''
const frameOptionsText=computed(()=>frameOptionLabels(props.frameOptions,fps.value).join('、'))
const candidateOptions=(kind:string)=>kind==='TAIL'?props.videos:props.images

function setAddFrame(event:Event){
 const value=Number((event.target as HTMLInputElement).value)
 addFrame.value=Number.isFinite(value)?value:''
 if(Number.isFinite(value)&&value>=0)addSeconds.value=Number(framesToSeconds(value,fps.value).toFixed(3))
}
function setAddSeconds(event:Event){
 const value=Number((event.target as HTMLInputElement).value)
 addSeconds.value=Number.isFinite(value)?value:''
 if(Number.isFinite(value)&&value>=0)addFrame.value=secondsToFrames(value,fps.value)
}
function onAudioMeta(assetId:string,event:Event){
 const element=event.target as HTMLAudioElement
 if(Number.isFinite(element.duration)&&element.duration>0)audioDurations[assetId]=Math.round(element.duration*1000)
}
function audioWarnings(assetId:string,startFrame:number){
 const duration=audioDurations[assetId]
 if(!duration)return []
 return audioOverrunWarning({audioDurationMs:duration,startFrame,maxDurationMs:props.maxDurationMs,clipFrames:props.targetFrames,fps:fps.value})
}
function resetAddPosition(){addFrame.value=0;addSeconds.value=0}
function addGuide(){
 error.value=''
 if(addError.value){error.value=addError.value;return}
 const draft=addDraft.value
 guides.value=[...guides.value,{...draft,frameIndex:Math.trunc(draft.frameIndex)}]
 addCandidateId.value='';addAssetId.value='';resetAddPosition()
}
function updateGuide(index:number,patch:Partial<GuideDraft>){
 guides.value=guides.value.map((guide,position)=>position===index?{...guide,...patch}:guide)
}
function editFrame(index:number,event:Event){
 const value=Number((event.target as HTMLInputElement).value)
 updateGuide(index,{frameIndex:Number.isFinite(value)?Math.max(0,Math.trunc(value)):0})
}
function editSeconds(index:number,event:Event){
 const value=Number((event.target as HTMLInputElement).value)
 updateGuide(index,{frameIndex:Number.isFinite(value)&&value>=0?secondsToFrames(value,fps.value):0})
}
function removeGuide(index:number){guides.value=guides.value.filter((_,position)=>position!==index)}
function moveGuide(index:number,delta:number){guides.value=moveItem(guides.value,index,delta)}
function guideTrackName(guide:GuideDraft){
 return guide.kind==='AUDIO'?assetName(guide.assetId??''):props.candidateNames[guide.candidateId??'']??guide.candidateId??'未选择'
}
</script>

<template>
 <fieldset class="guide-panel">
  <legend>时间轴引导（{{fps}}fps）</legend>
  <p class="guide-hint">定帧 IMAGE 指向图片候选；上镜 TAIL 只取视频候选末尾真实连续帧，禁止定格或末帧补时；音频 AUDIO 指向配音工作台已选定的 MiMo 原轨。仅 guides 时提示词无需标签。</p>
  <p v-if="frameOptionsText" class="guide-hint">模板帧档位：{{frameOptionsText}}<template v-if="targetFrames">；当前片段覆盖档位 {{targetFrames}} 帧（{{formatSeconds(framesToSeconds(targetFrames,fps))}} 秒），引导帧位与尾段区间按此档位校验越界</template>。</p>
  <p class="guide-warning"><Icon name="Info" :size="13"/>引导只指定时间轴参考，不等于口型通过；生成后请在 24fps 下按 3 帧（约 125ms）核对开口与收口，并对照最终选定的原声轨。</p>
  <p v-if="error" class="guide-error" role="alert">{{error}}</p>
  <p v-for="message in allErrors" :key="message" class="guide-error" role="alert">{{message}}</p>

  <div v-if="guides.length" class="guide-list">
   <article v-for="(guide,index) in guides" :key="`${guide.kind}-${guide.candidateId??guide.assetId}-${index}`" class="guide-row" :data-guide-index="index">
    <div class="guide-row-head">
     <b>第 {{index+1}} 条 · {{guideKindNames[guide.kind]}}</b>
     <div class="guide-actions">
      <button class="icon-action" type="button" :disabled="index===0" :aria-label="`上移引导 ${index+1}`" @click="moveGuide(index,-1)"><Icon name="ArrowUp" :size="14"/></button>
      <button class="icon-action" type="button" :disabled="index===guides.length-1" :aria-label="`下移引导 ${index+1}`" @click="moveGuide(index,1)"><span class="flip" aria-hidden="true"><Icon name="ArrowUp" :size="14"/></span></button>
      <button class="btn subtle danger" type="button" :aria-label="`移除引导 ${index+1}`" @click="removeGuide(index)"><Icon name="Trash2" :size="13"/><span>移除</span></button>
     </div>
    </div>
    <div class="guide-fields">
     <label>{{guide.kind==='AUDIO'?'MiMo 音轨':'候选素材'}}
      <select v-if="guide.kind==='AUDIO'" :value="guide.assetId??''" :aria-label="`第 ${index+1} 条引导音轨`" @change="updateGuide(index,{assetId:($event.target as HTMLSelectElement).value})">
       <option v-for="asset in audioAssets" :key="asset.id" :value="asset.id">{{asset.name}}</option>
      </select>
      <select v-else :value="guide.candidateId??''" :aria-label="`第 ${index+1} 条引导候选`" @change="updateGuide(index,{candidateId:($event.target as HTMLSelectElement).value})">
       <option v-for="candidate in candidateOptions(guide.kind)" :key="candidate.id" :value="candidate.id">{{candidateNames[candidate.id]??candidate.id}}{{candidate.durationMs?` · ${formatSeconds(candidate.durationMs/1000)} 秒`:''}}</option>
      </select>
     </label>
     <label>起始帧<input type="number" min="0" step="1" :value="guide.frameIndex" :aria-label="`第 ${index+1} 条引导帧`" @input="editFrame(index,$event)"></label>
     <label>起始秒<input type="number" min="0" step="0.001" :value="Number(framesToSeconds(guide.frameIndex,fps).toFixed(3))" :aria-label="`第 ${index+1} 条引导秒`" @input="editSeconds(index,$event)"></label>
     <label v-if="guide.kind==='TAIL'">尾段帧数
      <select :value="guide.clipFrames??5" :aria-label="`第 ${index+1} 条尾段帧数`" @change="updateGuide(index,{clipFrames:Number(($event.target as HTMLSelectElement).value) as TailClipFrames})">
       <option v-for="frames in tailClipOptions" :key="frames" :value="frames">{{tailClipLabel(frames,fps)}}</option>
      </select>
     </label>
    </div>
    <p v-if="guide.kind==='TAIL'" class="guide-meta">上镜尾段：{{guideTrackName(guide)}} 从{{formatFrameTime(tailGuideEndFrame(guide),fps)}}前推连续 {{tailClipLabel((guide.clipFrames??5) as TailClipFrames,fps)}}；实际截取视频末尾真实帧。</p>
    <template v-if="guide.kind==='AUDIO'">
     <audio :src="audioUrl(guide.assetId??'')" controls preload="metadata" :aria-label="`第 ${index+1} 条引导音轨试听`" @loadedmetadata="onAudioMeta(guide.assetId??'',$event)"/>
     <p v-if="audioDurations[guide.assetId??'']" class="guide-meta">实测音频时长 {{formatSeconds(audioDurations[guide.assetId??'']/1000)}} 秒</p>
     <p v-for="warning in audioWarnings(guide.assetId??'',guide.frameIndex)" :key="warning" class="guide-warning">{{warning}}</p>
    </template>
    <p v-else class="guide-meta">时间点：{{formatFrameTime(guide.frameIndex,fps)}}</p>
   </article>
  </div>
  <p v-else class="guide-empty">尚未设置时间轴引导。</p>

  <div class="guide-add">
   <div class="guide-add-title"><Icon name="Plus" :size="14"/>添加引导</div>
   <div class="guide-add-fields">
    <label>引导类型
     <select v-model="addKind" aria-label="新增引导类型">
      <option value="IMAGE">定帧 IMAGE</option>
      <option value="TAIL">上镜尾段 TAIL</option>
      <option value="AUDIO">音频 AUDIO</option>
     </select>
    </label>
    <label v-if="addKind==='AUDIO'">MiMo 音轨
     <select v-model="addAssetId" aria-label="新增引导音轨"><option value="">选择已入库配音</option><option v-for="asset in audioAssets" :key="asset.id" :value="asset.id">{{asset.name}}</option></select>
    </label>
    <label v-else>{{addKind==='TAIL'?'视频候选':'图片候选'}}
     <select v-model="addCandidateId" aria-label="新增引导候选"><option value="">选择本作品候选</option><option v-for="candidate in candidateOptions(addKind)" :key="candidate.id" :value="candidate.id">{{candidateNames[candidate.id]??candidate.id}}{{candidate.durationMs?` · ${formatSeconds(candidate.durationMs/1000)} 秒`:''}}</option></select>
    </label>
    <label>起始帧<input type="number" min="0" step="1" :value="addFrame" aria-label="新增引导起始帧" @input="setAddFrame"></label>
    <label>起始秒<input type="number" min="0" step="0.001" :value="addSeconds" aria-label="新增引导起始秒" @input="setAddSeconds"></label>
    <label v-if="addKind==='TAIL'">尾段帧数
     <select v-model="addClipFrames" aria-label="新增尾段帧数"><option v-for="frames in tailClipOptions" :key="frames" :value="frames">{{tailClipLabel(frames,fps)}}</option></select>
    </label>
    <button class="btn primary" type="button" :disabled="!!addError||guides.length>=9" @click="addGuide"><Icon name="Plus" :size="14"/>添加引导</button>
   </div>
  </div>
  <div v-if="addKind==='AUDIO'&&addAssetId" class="guide-audio-preview">
   <audio :src="audioUrl(addAssetId)" controls preload="metadata" aria-label="新增引导音轨试听" @loadedmetadata="onAudioMeta(addAssetId,$event)"/>
   <p v-if="audioDurations[addAssetId]" class="guide-meta">实测音频时长 {{formatSeconds(audioDurations[addAssetId]/1000)}} 秒</p>
   <p v-for="warning in audioWarnings(addAssetId,typeof addFrame==='number'?addFrame:0)" :key="warning" class="guide-warning">{{warning}}</p>
  </div>
  <p v-if="addKind==='TAIL'" class="guide-hint">尾段档位：{{tailClipOptions.map(frames=>tailClipLabel(frames,fps)).join('、')}}；仅截取视频末尾连续真实画面。</p>
  <p v-if="addError&&(addCandidateId||addAssetId)" class="guide-error">{{addError}}</p>
  <p v-if="addKind==='AUDIO'&&!audioAssets.length" class="guide-hint">暂无可选音轨：请先在配音工作台生成并「加入作品素材」。</p>
 </fieldset>
</template>

<style scoped>
.guide-panel{min-width:0;margin:4px 0;padding:12px 14px 14px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:var(--surface,#fff);color:var(--ink,#18213D);font-size:13px}
.guide-panel *{box-sizing:border-box}
.guide-panel legend{padding:0 6px;font-size:13px;font-weight:650;color:var(--ink,#18213D)}
.guide-hint,.guide-warning,.guide-meta,.guide-error{margin:5px 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.guide-warning{display:flex;align-items:flex-start;gap:6px;color:#7A4E12}
.guide-warning svg{flex:none;margin-top:2px}
.guide-error+.guide-error{margin-top:4px}
.guide-error{padding:8px 10px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A}
.guide-list{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:10px 0;min-width:0}
.guide-row{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0;padding:10px 12px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE}
.guide-row-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.guide-row-head b{font-size:13px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.guide-actions{display:flex;align-items:center;gap:4px;flex:none}
.guide-panel .icon-action{display:inline-grid;place-items:center;width:34px;height:34px;padding:0;border:1px solid #DCE1EC;border-radius:9px;background:#fff;color:#4A5360;cursor:pointer;transition:background .15s,border-color .15s}
.guide-panel .icon-action:hover:not(:disabled){background:#F1F3F9;border-color:#C7CDDE}
.guide-panel .icon-action:disabled{opacity:.42;cursor:not-allowed}
.guide-panel .icon-action:focus-visible,.guide-panel .btn:focus-visible,.guide-panel select:focus-visible,.guide-panel input:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.guide-panel .flip{display:inline-flex;transform:rotate(180deg)}
.guide-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,132px),1fr));gap:8px;min-width:0}
.guide-panel label{display:grid;gap:4px;min-width:0;font-size:12px;font-weight:600;line-height:1.4;color:#2B3350}
.guide-panel select,.guide-panel input{width:100%;min-width:0;max-width:100%;min-height:38px;margin:0;padding:7px 9px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#1E2540;font:inherit;font-size:13px;line-height:1.4;box-sizing:border-box}
.guide-panel select{padding-right:26px}
.guide-panel select:focus,.guide-panel input:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.guide-row audio,.guide-audio-preview audio{display:block;width:100%;max-width:100%;height:36px}
.guide-empty{margin:10px 0;padding:10px 12px;border:1px dashed #D8DEEB;border-radius:10px;background:#FAFBFE;font-size:12px;color:var(--muted,#596781)}
.guide-add{margin-top:10px;padding-top:10px;border-top:1px solid #EEF1F7;min-width:0}
.guide-add-title{display:inline-flex;align-items:center;gap:5px;margin-bottom:8px;font-size:12px;font-weight:600;color:#4A5360}
.guide-add-title svg{color:var(--accent,#5146E5)}
.guide-add-fields{display:flex;flex-wrap:wrap;align-items:end;gap:8px 10px;min-width:0}
.guide-add-fields label{flex:1 1 128px}
.guide-add-fields .btn{flex:none}
.guide-audio-preview{margin-top:8px;padding:8px 10px;border:1px solid #E3E7F1;border-radius:10px;background:#FAFBFE;min-width:0}
.guide-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;margin:0;padding:0 13px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.guide-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.guide-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.guide-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.guide-panel .btn.subtle{min-height:34px;padding:0 9px;background:#fff;border-color:#E3E7F1;color:#4A5360;font-weight:500}
.guide-panel .btn.subtle.danger{color:#A23D34}
.guide-panel .btn.subtle.danger:hover:not(:disabled){background:#FFF3EF;border-color:#F2CFC6}
.guide-panel .btn:disabled{opacity:.48;cursor:not-allowed}
@media(max-width:700px){
 .guide-panel{padding:10px 12px 12px}
 .guide-add-fields label{flex-basis:100%}
 .guide-add-fields .btn{width:100%}
 .guide-panel select,.guide-panel input{min-height:40px;font-size:14px}
 .guide-panel .btn,.guide-panel .btn.subtle{min-height:40px}
 .guide-panel .icon-action{width:38px;height:38px}
 .guide-fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,130px),1fr))}
}
@media(max-width:420px){
 .guide-fields{grid-template-columns:minmax(0,1fr)}
 .guide-actions{width:100%;justify-content:flex-end}
}
@media(prefers-reduced-motion:reduce){.guide-panel .btn,.guide-panel .icon-action{transition:none}}
</style>
