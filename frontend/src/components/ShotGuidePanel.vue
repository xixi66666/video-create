<script setup lang="ts">
import {computed,reactive,ref} from 'vue'
import type {Asset} from '../lib/domain'
import type {VisualCandidate} from '../lib/visual-candidates'
import {audioOverrunWarning,formatFrameTime,formatSeconds,frameOptionLabels,guideKindNames,guidesConflict,secondsToFrames,framesToSeconds,tailClipLabel,tailClipOptions,tailGuideEndFrame,validateGuideDraft,validateGuideDrafts,H3_FPS,type GuideDraft,type TailClipFrames} from '../lib/shot-guide'
import {moveItem} from '../lib/local-reference'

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
  <p class="guide-warning">引导只指定时间轴参考，不等于口型通过；生成后请在 24fps 下按 3 帧（约 125ms）核对开口与收口，并对照最终选定的原声轨。</p>
  <p v-if="error" class="guide-error" role="alert">{{error}}</p>
  <p v-for="message in allErrors" :key="message" class="guide-error" role="alert">{{message}}</p>

  <div v-if="guides.length" class="guide-list">
   <article v-for="(guide,index) in guides" :key="`${guide.kind}-${guide.candidateId??guide.assetId}-${index}`" class="guide-row" :data-guide-index="index">
    <div class="guide-row-head">
     <b>第 {{index+1}} 条 · {{guideKindNames[guide.kind]}}</b>
     <div class="guide-actions">
      <button class="btn" type="button" :disabled="index===0" :aria-label="`上移引导 ${index+1}`" @click="moveGuide(index,-1)">↑</button>
      <button class="btn" type="button" :disabled="index===guides.length-1" :aria-label="`下移引导 ${index+1}`" @click="moveGuide(index,1)">↓</button>
      <button class="btn" type="button" :aria-label="`移除引导 ${index+1}`" @click="removeGuide(index)">移除</button>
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
  <p v-else class="guide-hint">尚未设置时间轴引导。</p>

  <div class="guide-add">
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
   <button class="btn" type="button" :disabled="!!addError||guides.length>=9" @click="addGuide">添加引导</button>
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
.guide-panel{border:1px solid #dfe3ec;border-radius:10px;padding:12px;margin:4px 0;min-width:0}
.guide-panel legend{font-size:13px;font-weight:600;padding:0 4px}
.guide-hint,.guide-warning,.guide-meta,.guide-error{font-size:11px;line-height:1.65;color:#606a7a;margin:5px 0}
.guide-warning{color:#8a5a14}.guide-error{color:#a23d34;background:#fff0ee;padding:7px 9px;border-radius:7px}
.guide-list{display:grid;gap:10px;margin:10px 0}
.guide-row{border:1px solid #e8eaf1;border-radius:8px;padding:9px;min-width:0}
.guide-row-head{display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px}
.guide-actions{display:flex;gap:4px}.guide-actions .btn{font-size:11px;padding:4px 7px}
.guide-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-top:8px}
.guide-panel label{display:grid;gap:4px;font-size:11px;font-weight:600;min-width:0}
.guide-panel select,.guide-panel input{border:1px solid #d7dbe5;border-radius:7px;padding:7px 8px;font:inherit;background:#fff;color:#293245;min-width:0;max-width:100%}
.guide-row audio,.guide-audio-preview audio{max-width:100%;height:34px;margin-top:6px}
.guide-add{display:flex;gap:8px;align-items:end;flex-wrap:wrap;border-top:1px solid #eceef3;padding-top:10px;margin-top:10px}
.guide-add label{min-width:120px;flex:1}.guide-audio-preview{margin-top:8px}
@media(max-width:700px){.guide-add label{min-width:110px}.guide-row audio{width:100%}}
</style>
