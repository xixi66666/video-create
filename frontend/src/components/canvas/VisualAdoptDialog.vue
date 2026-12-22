<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import type {VisualCandidate,VisualNeed,VisualPlacement} from '../../lib/visual-candidates'
import {
 CONFIRM_REQUIRED,initialAdoptForm,msFromSeconds,placementLocation,referenceRoleNames,referenceRoles,replacementPlacements,secondsFromMs,validateAdoptInput,
 type AdoptFormValues,
} from '../../lib/canvas-visual'
import VisualOverlay from './VisualOverlay.vue'
import VisualMedia from './VisualMedia.vue'

const props=defineProps<{
 candidate:VisualCandidate
 need?:VisualNeed
 placements:VisualPlacement[]
 src:string
 name:string
 knownDurationMs?:number
 initialReplaceId?:string
 candidateNames:Record<string,string>
 saving:boolean
 error:string
}>()
const emit=defineEmits<{close:[];confirm:[form:AdoptFormValues]}>()

const form=reactive<AdoptFormValues>(initialAdoptForm({candidate:props.candidate,need:props.need,placements:props.placements,replaceId:props.initialReplaceId,durationMs:props.knownDurationMs}))
const previewMs=ref(0),mediaFailed=ref(false)
const mediaBlocked=computed(()=>!props.src||mediaFailed.value)
const isVideo=computed(()=>props.candidate.mediaKind==='VIDEO')
const isTimeline=computed(()=>isVideo.value&&form.purpose==='TIMELINE')
const durationFixed=computed(()=>typeof props.candidate.durationMs==='number'&&Number.isSafeInteger(props.candidate.durationMs)&&props.candidate.durationMs>0)
const replacements=computed(()=>replacementPlacements(props.placements,props.candidate,form.purpose))
const issues=computed(()=>validateAdoptInput({candidate:props.candidate,need:props.need,placements:props.placements,form}))
const fieldIssues=computed(()=>issues.value.filter(message=>message!==CONFIRM_REQUIRED))
const canSubmit=computed(()=>form.confirmed&&!fieldIssues.value.length&&!props.saving&&!mediaBlocked.value)
const confirmText=computed(()=>isTimeline.value
 ?'我确认将此动态视频片段按原速用于成片，并已核对入点、出点、成片区间与轨道。'
 :'我确认将此候选仅作为参考素材采用，不会当作成片镜头。')

const clipSeconds=computed(()=>{
 if(!isVideo.value)return ''
 const start=msFromSeconds(form.sourceIn),end=msFromSeconds(form.sourceOut)
 return start!==null&&end!==null&&end>start?String(secondsFromMs(end-start)):''
})
const previewStartMs=computed(()=>isVideo.value?msFromSeconds(form.sourceIn)??undefined:undefined)
const previewEndMs=computed(()=>{
 const start=msFromSeconds(form.sourceIn),end=msFromSeconds(form.sourceOut)
 return isVideo.value&&start!==null&&end!==null&&end>start?end:undefined
})
const durationHint=computed(()=>{
 if(durationFixed.value)return '时长读取自候选记录。'
 if(props.knownDurationMs||previewMs.value)return '已读取到候选时长；如与原件不符，可按原件修正。'
 return '未读取到素材时长，请核对原件后填写。'
})

watch(()=>form.purpose,()=>{
 form.confirmed=false
 if(form.replacesId&&!replacements.value.some(item=>item.id===form.replacesId))form.replacesId=''
})
watch(()=>form.replacesId,()=>{form.confirmed=false})
watch([()=>form.sourceIn,()=>form.sourceOut,()=>form.targetStart],()=>{
 if(!isVideo.value)return
 const sourceIn=msFromSeconds(form.sourceIn),sourceOut=msFromSeconds(form.sourceOut),start=msFromSeconds(form.targetStart)
 if(sourceIn===null||sourceOut===null||start===null||sourceOut<=sourceIn)return
 form.targetEnd=secondsFromMs(start+(sourceOut-sourceIn))
})

function onMediaError(){mediaFailed.value=true}
watch(()=>props.src,()=>{mediaFailed.value=false})

function onMetadata(ms:number){
 previewMs.value=ms
 if(durationFixed.value||!(form.sourceDuration===0||form.sourceDuration===''||form.sourceDuration===null||form.sourceDuration===undefined))return
 form.sourceDuration=secondsFromMs(ms)
 const sourceOut=msFromSeconds(form.sourceOut)
 if(sourceOut!==null&&sourceOut>ms)form.sourceOut=secondsFromMs(ms)
}
function applyReplacement(){
 form.confirmed=false
 if(!form.replacesId)return
 const next=initialAdoptForm({candidate:props.candidate,need:props.need,placements:props.placements,replaceId:form.replacesId,durationMs:props.knownDurationMs})
 form.purpose=next.purpose
 form.referenceRole=next.referenceRole
 form.trackId=next.trackId
 form.sourceDuration=next.sourceDuration
 form.sourceIn=next.sourceIn
 form.sourceOut=next.sourceOut
 form.targetStart=next.targetStart
 form.targetEnd=next.targetEnd
}
function requestClose(){if(!props.saving)emit('close')}
function submit(){
 if(!canSubmit.value)return
 emit('confirm',{...form})
}
</script>

<template>
 <VisualOverlay title="确认采用" eyebrow="采用只记录方案，不渲染成片，也不会完成制作步骤" size="wide" @close="requestClose">
  <div class="adopt-layout">
   <div class="adopt-preview">
    <div class="adopt-stage">
     <VisualMedia :src="props.src" :kind="props.candidate.mediaKind" :label="`${props.name} 采用预览`" fit="contain" :start-ms="previewStartMs" :end-ms="previewEndMs" @metadata="onMetadata" @error="onMediaError"/>
    </div>
    <p class="adopt-name">{{props.name}}</p>
    <p class="adopt-meta">{{isVideo?'动态视频':'静态图片'}} · seed {{props.candidate.seed||'未记录'}} · ¥{{(props.candidate.costCents/100).toFixed(2)}}</p>
    <p v-if="!isVideo" class="adopt-alert info" role="note">静态图片只能作为参考素材，不能作为成片片段采用。</p>
   </div>
   <form class="adopt-form" novalidate @submit.prevent="submit">
    <label class="adopt-field">采用用途
     <select v-model="form.purpose" :disabled="!isVideo||props.saving" aria-label="采用用途">
      <option v-if="isVideo" value="TIMELINE">用于成片的一段画面</option>
      <option value="REFERENCE">参考图 / 参考片段</option>
     </select>
     <small>{{isVideo?'动态视频可按原速用于成片，也可仅作为参考。':'静态图片仅可作为参考素材。'}}</small>
    </label>
    <template v-if="isVideo">
     <div class="adopt-grid three">
      <label class="adopt-field">素材总时长（秒）
       <input v-model.number="form.sourceDuration" type="number" min="0.001" step="0.001" required :readonly="durationFixed" :disabled="props.saving" aria-label="素材总时长（秒）">
      </label>
      <label class="adopt-field">素材入点（秒）
       <input v-model.number="form.sourceIn" type="number" min="0" step="0.001" required :disabled="props.saving" aria-label="素材入点（秒）">
      </label>
      <label class="adopt-field">素材出点（秒）
       <input v-model.number="form.sourceOut" type="number" min="0.001" step="0.001" required :disabled="props.saving" aria-label="素材出点（秒）">
      </label>
     </div>
     <p class="adopt-hint">{{durationHint}}</p>
    </template>
    <template v-if="isTimeline">
     <div class="adopt-grid three">
      <label class="adopt-field">成片起点（秒）
       <input v-model.number="form.targetStart" type="number" min="0" step="0.001" required :disabled="props.saving" aria-label="成片起点（秒）">
      </label>
      <label class="adopt-field">成片终点（秒）
       <input :value="form.targetEnd" type="number" min="0.001" step="0.001" required readonly aria-label="成片终点（秒）">
      </label>
      <label class="adopt-field">画面轨道
       <input v-model="form.trackId" required pattern="[A-Za-z0-9_-]+" maxlength="100" placeholder="V1" :disabled="props.saving" aria-label="画面轨道">
      </label>
     </div>
     <p class="adopt-hint">视频按原速采用：成片时长等于素材片段时长{{clipSeconds?`（${clipSeconds} 秒）`:''}}，同一画面轨道不可重叠。</p>
    </template>
    <label v-else class="adopt-field">参考用途
     <select v-model="form.referenceRole" :disabled="props.saving" aria-label="参考用途">
      <option v-for="role in referenceRoles" :key="role" :value="role">{{referenceRoleNames[role]}}</option>
     </select>
    </label>
    <label v-if="replacements.length" class="adopt-field">替换现有采用（可选）
     <select v-model="form.replacesId" :disabled="props.saving" aria-label="替换现有采用" @change="applyReplacement">
      <option value="">不替换，新增一条采用</option>
      <option v-for="item in replacements" :key="item.id" :value="item.id">{{placementLocation(item)}} · {{props.candidateNames[item.candidateId]??item.candidateId}}</option>
     </select>
    </label>
    <label class="adopt-field">采用原因
     <textarea v-model="form.reason" required maxlength="2000" rows="3" :disabled="props.saving" placeholder="写明为什么选它，例如：表情与分镜一致，用于第 12–15 秒"></textarea>
    </label>
    <label class="adopt-confirm">
     <input v-model="form.confirmed" type="checkbox" :disabled="props.saving">
     <span>{{confirmText}}</span>
    </label>
    <p v-if="mediaBlocked" class="adopt-alert error" role="alert">原件不可预览或加载失败，不能采用。</p>
    <p v-if="props.error" class="adopt-alert error" role="alert">{{props.error}}</p>
    <p v-if="fieldIssues.length" class="adopt-alert warn" role="status">{{fieldIssues[0]}}</p>
    <p v-if="!form.confirmed&&!fieldIssues.length" class="adopt-hint">勾选确认后可提交；提交后只记录采用方案，历史记录和原件保留。</p>
    <div class="adopt-actions">
     <button type="button" class="adopt-btn" :disabled="props.saving" @click="requestClose">取消</button>
     <button type="submit" class="adopt-btn primary" :disabled="!canSubmit">{{props.saving?'保存中…':'确认采用'}}</button>
    </div>
   </form>
  </div>
 </VisualOverlay>
</template>

<style scoped>
.adopt-layout{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:18px;align-items:start;min-width:0;color:#f4f5f7}
.adopt-layout *,.adopt-layout *::before,.adopt-layout *::after{box-sizing:border-box}
.adopt-preview{display:flex;flex-direction:column;gap:6px;min-width:0}
.adopt-stage{width:100%;aspect-ratio:16/10;max-height:46vh;overflow:hidden;border:1px solid #33363f;border-radius:12px;background:#0b0d12}
.adopt-name{margin:4px 0 0;font-size:14px;font-weight:650;line-height:1.45;color:#f4f5f7;overflow-wrap:anywhere}
.adopt-meta{margin:0;font-size:12px;line-height:1.55;color:#a4a9b6;overflow-wrap:anywhere}
.adopt-form{display:flex;flex-direction:column;gap:11px;min-width:0}
.adopt-grid{display:grid;gap:10px;min-width:0}
.adopt-grid.three{grid-template-columns:repeat(3,minmax(0,1fr))}
.adopt-field{display:grid;gap:5px;min-width:0;font-size:12px;font-weight:600;line-height:1.45;color:#d7dbe5}
.adopt-field small{font-size:11px;font-weight:400;line-height:1.5;color:#a4a9b6;overflow-wrap:anywhere}
.adopt-field input,.adopt-field select,.adopt-field textarea{width:100%;min-width:0;max-width:100%;min-height:38px;padding:8px 10px;border:1px solid #33363f;border-radius:9px;background:#121419;color:#f4f5f7;font:inherit;font-size:13px;line-height:1.5;outline:none;box-shadow:none;transition:border-color .15s}
.adopt-field select{padding-right:28px}
.adopt-field textarea{resize:vertical;min-height:78px;line-height:1.6}
.adopt-field input:hover:not(:disabled),.adopt-field select:hover:not(:disabled),.adopt-field textarea:hover:not(:disabled){border-color:#454a56}
.adopt-field input:focus-visible,.adopt-field select:focus-visible,.adopt-field textarea:focus-visible{outline:2px solid #62e6d1;outline-offset:1px;border-color:#62e6d1;box-shadow:none}
.adopt-field input[readonly]{color:#a4a9b6;background:#171a20}
.adopt-field input:disabled,.adopt-field select:disabled,.adopt-field textarea:disabled{border-color:#2b2e37;background:#171a20;color:#8b91a0;box-shadow:none;opacity:.78;cursor:not-allowed}
.adopt-field input::placeholder,.adopt-field textarea::placeholder{color:#7c8290}
.adopt-confirm{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:9px 10px;border:1px solid #33363f;border-radius:10px;background:#121419;font-size:12px;line-height:1.55;color:#e6e8ee;cursor:pointer}
.adopt-confirm input[type=checkbox]{flex:none;width:16px;height:16px;min-height:16px;margin:2px 0 0;padding:0;accent-color:#62e6d1}
.adopt-confirm input:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.adopt-confirm span{min-width:0;overflow-wrap:anywhere}
.adopt-hint{margin:0;font-size:11px;line-height:1.55;color:#a4a9b6;overflow-wrap:anywhere}
.adopt-alert{margin:0;padding:8px 10px;border:1px solid #3b3f4a;border-radius:9px;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.adopt-alert.error{border-color:rgba(255,120,110,.45);background:rgba(255,90,80,.1);color:#ffb4ab}
.adopt-alert.warn{border-color:rgba(240,190,100,.4);background:rgba(240,190,100,.08);color:#f4d191}
.adopt-alert.info{border-color:rgba(98,230,209,.32);background:rgba(98,230,209,.08);color:#b9f5eb}
.adopt-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:2px}
.adopt-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;padding:0 14px;border:1px solid #3a3e49;border-radius:10px;background:#232730;color:#f4f5f7;font:inherit;font-size:13px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s}
.adopt-btn:hover:not(:disabled){background:#2c313c;border-color:#4a4f5d}
.adopt-btn.primary{border-color:#62e6d1;background:#62e6d1;color:#0c1b18}
.adopt-btn.primary:hover:not(:disabled){background:#7cead9;border-color:#7cead9}
.adopt-btn:focus-visible{outline:2px solid #62e6d1;outline-offset:2px}
.adopt-btn:disabled{opacity:.45;cursor:not-allowed}
@media(max-width:760px){
 .adopt-layout{grid-template-columns:minmax(0,1fr);gap:14px}
 .adopt-stage{max-height:34vh}
}
@media(max-width:480px){
 .adopt-grid.three{grid-template-columns:minmax(0,1fr)}
 .adopt-btn{flex:1 1 130px;min-height:42px}
 .adopt-field input,.adopt-field select,.adopt-field textarea{font-size:16px}
}
@media(prefers-reduced-motion:reduce){.adopt-field input,.adopt-field select,.adopt-field textarea,.adopt-btn{transition:none}}
</style>
