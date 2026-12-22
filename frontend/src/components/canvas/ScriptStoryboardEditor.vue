<script setup lang="ts">
import {computed,reactive,ref} from 'vue'
import {AlertCircle,ArrowDown,ArrowRight,ArrowUp,CheckCircle2,Image as ImageIcon,Plus} from 'lucide-vue-next'
import {useWorkbench} from '../../stores/workbench'
import type {Project} from '../../lib/domain'
import {isValidShotId,parseStoryboard,readText,shotLabel,shotTiming,totalDurationMs,type SpokenLine,type StoryboardShot} from '../../lib/storyboard'
import {buildShotPreviews,isSafeMediaRef,type ShotPreview} from '../../lib/creative-canvas'
import AnimaticFrame from './AnimaticFrame.vue'
import {addStoryboardShot,formatMsToSeconds,moveStoryboardShot,newStoryboardDocument,serializeJsonDocument,shotPreviewTimeLabel,storyboardIssues,videoCoverSrc,type StoryboardChange} from '../../lib/canvas-script'

const props=defineProps<{text:string;project:Project;hints?:readonly SpokenLine[]}>()
const emit=defineEmits<{(e:'update:text',value:string):void;(e:'select',id:string):void}>()
const store=useWorkbench()
const parsed=computed(()=>parseStoryboard(props.text))
const doc=computed(()=>parsed.value.document??null)
const structured=computed(()=>!!doc.value)
const empty=computed(()=>!!parsed.value.empty)
const shots=computed(()=>doc.value?.shots??[])
const timings=computed(()=>shotTiming(shots.value))
const total=computed(()=>totalDurationMs(shots.value))
const issues=computed(()=>doc.value?storyboardIssues(doc.value,props.hints??[]):[])
const assets=computed(()=>store.state.assets)
// 始终基于当前编辑区解析出的 shots 取预览；旧稿回退 output 后与画布卡片看到同一份分镜。
const previewMap=computed(()=>buildShotPreviews(props.project,assets.value,shots.value,doc.value?.animaticRef))
const failedThumbs=reactive(new Set<string>())
const editingRaw=ref(false)
const notice=ref('')
const friendly=computed(()=>structured.value&&!editingRaw.value)
const rawHeadLabel=computed(()=>{
 if(structured.value)return `完整编辑器 · ${shots.value.length} 镜`
 if(empty.value)return '空稿（JSON）'
 return '原文修正'
})

function inputValue(event:Event){return (event.target as HTMLTextAreaElement).value}
function emitText(value:string){
 notice.value=''
 emit('update:text',value)
}
function setRaw(event:Event){
 emitText(inputValue(event))
}
function beginRaw(){
 editingRaw.value=true
 notice.value=''
}
function backToList(){
 editingRaw.value=false
 notice.value=''
}
function timingLabel(index:number){
 const timing=timings.value[index]
 if(!timing)return ''
 return timing.valid?`${formatMsToSeconds(timing.startMs)}–${formatMsToSeconds(timing.endMs)} 秒`:'时长无效'
}
function shotExcerpt(shot:StoryboardShot){
 const framing=readText(shot,'framing').trim(),action=readText(shot,'action').trim()
 const parts=[framing,action].filter(Boolean)
 if(parts.length)return parts.join(' · ')
 const source=readText(shot,'source').trim()
 return source?`素材来源：${source}`:'尚未填写动作与景别'
}
function jumpIssue(shot:StoryboardShot,index:number){
 const id=readText(shot,'id')
 if(!id.trim())return '缺少镜号，暂不能打开镜头卡片'
 if(!isValidShotId(id))return '镜号格式无效，请到完整编辑器修正后再打开'
 if(shots.value.some((other,position)=>position!==index&&readText(other,'id')===id))return '镜号重复，请先到完整编辑器修正'
 return ''
}
function openShot(shot:StoryboardShot){
 const id=readText(shot,'id')
 if(!id||!isValidShotId(id))return
 emit('select','shot:'+id)
}
function coverOf(shot:StoryboardShot):ShotPreview|undefined{
 const id=readText(shot,'id')
 return id?previewMap.value.get(id)?.[0]:undefined
}
function thumbSrc(shot:StoryboardShot):string{
 const cover=coverOf(shot)
 return cover&&isSafeMediaRef(cover.src)?cover.src:''
}
function thumbVideoSrc(shot:StoryboardShot):string{
 const src=thumbSrc(shot)
 return src?videoCoverSrc(src):''
}
function thumbFailed(shot:StoryboardShot):boolean{
 const src=thumbSrc(shot)
 return !!src&&failedThumbs.has(src)
}
function markThumbFailed(event:Event){
 const src=(event.currentTarget as HTMLElement|null)?.getAttribute('data-media-src')??''
 if(src)failedThumbs.add(src)
}
function addShot(){
 const base=doc.value??newStoryboardDocument()
 const change=addStoryboardShot(base)
 emitText(serializeJsonDocument(change.document))
 editingRaw.value=false
 notice.value=`已新增镜头 ${change.id}（草稿未保存）；打开镜头填写动作、景别、时长与对白后，点击「保存草稿」。`
}
function move(index:number,delta:number){
 const current=doc.value
 if(!current)return
 const change:StoryboardChange|undefined=moveStoryboardShot(current,index,delta)
 if(!change)return
 emitText(serializeJsonDocument(change.document))
 notice.value=delta<0?`镜头已上移（草稿未保存），累计时间按新顺序重算。`:`镜头已下移（草稿未保存），累计时间按新顺序重算。`
}
</script>

<template>
 <div class="csb">
  <template v-if="friendly&&doc">
   <div class="csb-toolbar">
    <span class="csb-meta">{{shots.length}} 镜 · 总时长 {{formatMsToSeconds(total)}} 秒</span>
    <button type="button" class="csb-btn csb-btn--ghost" @click="beginRaw">完整编辑器</button>
   </div>

   <div v-if="!shots.length" class="csb-empty">
    <p>分镜稿目前没有镜头，可以直接新增第一镜。</p>
    <div class="csb-empty-actions">
     <button type="button" class="csb-btn csb-btn--primary" @click="addShot"><Plus :size="14"/>新增镜头</button>
    </div>
   </div>
   <template v-else>
    <button type="button" class="csb-btn csb-btn--primary csb-add" @click="addShot"><Plus :size="14"/>新增镜头</button>
    <ol class="csb-list">
     <li v-for="(shot,index) in shots" :key="index" class="csb-shot">
      <div class="csb-shot-row">
       <div class="csb-thumb" :data-shot-thumb="readText(shot,'id')">
        <template v-if="coverOf(shot)&&thumbSrc(shot)&&!thumbFailed(shot)">
         <AnimaticFrame v-if="coverOf(shot)?.frameMs!=null" :src="thumbSrc(shot)" :frame-ms="coverOf(shot)?.frameMs??0" :alt="coverOf(shot)?.alt??''"/>
         <video v-else-if="coverOf(shot)?.kind==='video'" :src="thumbVideoSrc(shot)" :data-media-src="thumbSrc(shot)" muted playsinline preload="metadata" @error="markThumbFailed"></video>
         <img v-else :src="thumbSrc(shot)" :data-media-src="thumbSrc(shot)" :alt="coverOf(shot)?.alt??''" @error="markThumbFailed">
         <span v-if="coverOf(shot)?.frameMs!=null" class="csb-thumb-kind">预演帧</span>
         <span v-else-if="coverOf(shot)?.kind==='video'" class="csb-thumb-kind">视频</span>
        </template>
        <span v-else-if="coverOf(shot)&&thumbSrc(shot)" class="csb-thumb-state csb-thumb-state--error"><AlertCircle :size="13"/><span>加载失败</span></span>
        <span v-else-if="coverOf(shot)" class="csb-thumb-state csb-thumb-state--error"><AlertCircle :size="13"/><span>不可用</span></span>
        <span v-else class="csb-thumb-state"><ImageIcon :size="16"/><span>待配图</span></span>
       </div>
       <div class="csb-shot-body">
        <div class="csb-shot-top">
         <span class="csb-shot-label">{{shotLabel(shot,index)}}</span>
         <span class="csb-shot-time" :class="{invalid:!timings[index]?.valid}">{{timingLabel(index)}}</span>
        </div>
        <p class="csb-shot-excerpt">{{shotExcerpt(shot)}}</p>
        <p v-if="coverOf(shot)?.frameMs!=null" class="csb-shot-frame">预演帧 · 时点 {{shotPreviewTimeLabel(coverOf(shot)?.frameMs)}}</p>
        <p v-if="jumpIssue(shot,index)" class="csb-shot-warn">{{jumpIssue(shot,index)}}</p>
       </div>
      </div>
      <div class="csb-shot-actions">
       <button type="button" class="csb-icon-btn" :disabled="index===0" :aria-label="`上移镜头 ${shotLabel(shot,index)}`" title="上移镜头" @click="move(index,-1)"><ArrowUp :size="14"/></button>
       <button type="button" class="csb-icon-btn" :disabled="index===shots.length-1" :aria-label="`下移镜头 ${shotLabel(shot,index)}`" title="下移镜头" @click="move(index,1)"><ArrowDown :size="14"/></button>
       <button type="button" class="csb-open-btn" :disabled="!!jumpIssue(shot,index)" :aria-label="`打开镜头 ${shotLabel(shot,index)}`" @click="openShot(shot)">打开<ArrowRight :size="13"/></button>
      </div>
     </li>
    </ol>
   </template>

   <p v-if="issues.length" class="csb-issues" role="status">
    <span class="csb-issues-title">完成 N24 前待补齐（草稿可先保存）</span>
    <span v-for="(issue,index) in issues.slice(0,5)" :key="index" class="csb-issue">· {{issue}}</span>
    <span v-if="issues.length>5" class="csb-issue csb-issue--more">另有 {{issues.length-5}} 项，可在完整编辑器核对。</span>
   </p>
   <p v-else class="csb-ok"><CheckCircle2 :size="13"/>本地校验通过；保存草稿不会自动完成节点或拍板。</p>
   <p class="csb-footnote">未展示的顶层字段、镜头制作规格与表演字段原样保留；新增和排序只改编辑区，保存草稿后生效。</p>
  </template>

  <template v-else-if="empty&&!editingRaw">
   <div class="csb-empty">
    <p>当前 N24 分镜稿为空，可直接创建第一镜，或先展开 JSON 原文。</p>
    <div class="csb-empty-actions">
     <button type="button" class="csb-btn csb-btn--primary" @click="addShot"><Plus :size="14"/>新增镜头</button>
     <button type="button" class="csb-btn csb-btn--ghost" @click="beginRaw">完整编辑器</button>
    </div>
   </div>
  </template>

  <template v-else>
   <div v-if="!structured&&!empty" class="csb-alert csb-alert--error" role="alert">
    <AlertCircle :size="15"/>
    <div>
     <p>{{parsed.error}}</p>
     <p class="csb-alert-hint">原文未被改写；修正为包含 shots 数组的 JSON 后可返回镜头列表。</p>
    </div>
   </div>
   <div class="csb-raw-head">
    <span class="csb-meta">{{rawHeadLabel}}</span>
    <button v-if="structured" type="button" class="csb-btn csb-btn--ghost" @click="backToList">返回镜头列表</button>
   </div>
   <label class="csb-field csb-field--raw" for="canvas-storyboard-source-raw">分镜原文（JSON）</label>
   <textarea id="canvas-storyboard-source-raw" class="csb-textarea csb-textarea--code" :value="text" rows="14" placeholder="粘贴或编辑 N24 分镜 JSON（包含 shots 数组）…" spellcheck="false" autocomplete="off" @input="setRaw"/>
   <template v-if="empty">
    <p class="csb-note">原文为空；可直接新增第一镜，随后继续在镜头列表或完整编辑器中修改。</p>
    <button type="button" class="csb-btn csb-btn--primary" @click="addShot"><Plus :size="14"/>新增镜头</button>
   </template>
   <p v-else-if="structured" class="csb-note">完整编辑器只改变编辑区文本；未知字段与关联编号随 JSON 一并保留，保存草稿后生效。</p>
   <p v-else class="csb-note">可在上方直接修正 JSON，或清空原文后使用「新增镜头」从空稿开始；系统不会自动覆盖无效原文。</p>
  </template>

  <p v-if="notice" class="csb-notice" role="status">{{notice}}</p>
 </div>
</template>

<style scoped>
.csb{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;color:var(--cs-ink,#f4f5f7);font-size:13px}
.csb-toolbar,.csb-raw-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.csb-meta{font-size:12px;color:var(--cs-muted,#a4a9b6);font-variant-numeric:tabular-nums}
.csb-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 11px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s}
.csb-btn:hover:not(:disabled){background:#262a33;border-color:#454a56}
.csb-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:2px}
.csb-btn:disabled{opacity:.45;cursor:not-allowed}
.csb-btn--ghost{background:transparent}
.csb-btn--primary{border-color:transparent;background:var(--cs-mint,#62e6d1);color:var(--cs-mint-ink,#07231f);font-weight:700}
.csb-btn--primary:hover:not(:disabled){background:var(--cs-mint-strong,#7feee0);border-color:transparent}
.csb-add{width:100%;min-height:38px}
.csb-list{display:flex;flex-direction:column;gap:8px;margin:0;padding:0;list-style:none;min-width:0}
.csb-shot{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px 11px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:12px;background:rgba(255,255,255,.025);transition:border-color .15s,background .15s}
.csb-shot:hover{border-color:var(--cs-line,#33363f);background:rgba(255,255,255,.04)}
.csb-shot-row{display:flex;align-items:flex-start;gap:10px;min-width:0}
.csb-thumb{position:relative;flex:none;display:flex;align-items:center;justify-content:center;width:76px;height:54px;overflow:hidden;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:9px;background:#0b0d12;color:var(--cs-dim,#7f8594)}
.csb-thumb img,.csb-thumb video{display:block;width:100%;height:100%;object-fit:cover;background:#0b0d12}
.csb-thumb :deep(img[data-animatic-ms]){display:block;width:100%;height:100%;object-fit:contain;background:#0b0d12}
.csb-thumb-kind{position:absolute;left:4px;bottom:4px;z-index:1;padding:1px 5px;border-radius:5px;background:rgba(7,10,14,.78);color:var(--cs-ink,#f4f5f7);font-size:9.5px;font-weight:600;line-height:1.4;pointer-events:none}
.csb-thumb-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;width:100%;height:100%;padding:3px;text-align:center;font-size:10px;line-height:1.25;color:var(--cs-dim,#7f8594)}
.csb-thumb-state svg{flex:none}
.csb-thumb-state--error{color:var(--cs-danger,#ff9c8f)}
.csb-shot-body{display:flex;flex:1;flex-direction:column;gap:4px;min-width:0}
.csb-shot-top{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:2px 8px;min-width:0}
.csb-shot-label{min-width:0;font-size:13px;font-weight:650;color:var(--cs-ink,#f4f5f7);overflow-wrap:anywhere}
.csb-shot-time{flex:none;font-size:11px;color:var(--cs-muted,#a4a9b6);font-variant-numeric:tabular-nums;white-space:nowrap}
.csb-shot-time.invalid{color:var(--cs-danger,#ff9c8f)}
.csb-shot-frame{margin:0;font-size:11px;line-height:1.45;color:var(--cs-mint,#62e6d1);overflow-wrap:anywhere}
.csb-shot-excerpt{margin:0;font-size:12px;line-height:1.55;color:var(--cs-muted,#a4a9b6);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.csb-shot-warn{margin:0;font-size:11.5px;line-height:1.5;color:var(--cs-warn,#f3c77a)}
.csb-shot-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;min-width:0}
.csb-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--cs-muted,#a4a9b6);cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.csb-icon-btn:hover:not(:disabled){background:#262a33;color:var(--cs-ink,#f4f5f7);border-color:var(--cs-line,#33363f)}
.csb-icon-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.csb-icon-btn:disabled{opacity:.32;cursor:not-allowed}
.csb-open-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:30px;padding:0 10px;margin-left:2px;border:1px solid rgba(98,230,209,.32);border-radius:8px;background:rgba(98,230,209,.08);color:var(--cs-mint,#62e6d1);font:inherit;font-size:11.5px;font-weight:650;cursor:pointer;transition:background .15s,border-color .15s}
.csb-open-btn:hover:not(:disabled){background:rgba(98,230,209,.16);border-color:rgba(98,230,209,.55)}
.csb-open-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.csb-open-btn:disabled{opacity:.38;cursor:not-allowed}
.csb-empty{display:flex;flex-direction:column;gap:10px;padding:16px;border:1px dashed var(--cs-line,#33363f);border-radius:12px;background:rgba(255,255,255,.02);color:var(--cs-muted,#a4a9b6)}
.csb-empty p{margin:0;font-size:12.5px;line-height:1.6}
.csb-empty-actions{display:flex;flex-wrap:wrap;gap:8px}
.csb-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.csb-field--raw{font-size:12px;font-weight:600;color:var(--cs-muted,#a4a9b6);margin-bottom:-6px}
.csb-textarea{width:100%;min-width:0;padding:8px 10px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-input,#121419);color:var(--cs-ink,#f4f5f7);font:inherit;line-height:1.5;resize:vertical;box-shadow:none;transition:border-color .15s,box-shadow .15s}
.csb-textarea::placeholder{color:#6f7583}
.csb-textarea:hover{border-color:#454a56}
.csb-textarea:focus{outline:none;border-color:var(--cs-mint,#62e6d1);box-shadow:0 0 0 3px rgba(98,230,209,.16)}
.csb-textarea--code{font-family:ui-monospace,'SFMono-Regular','Cascadia Mono','Microsoft YaHei',monospace;font-size:12.5px;line-height:1.65;tab-size:2}
.csb-alert{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:9px 11px;border:1px solid var(--cs-danger-line,rgba(255,140,125,.36));border-radius:10px;background:var(--cs-danger-bg,rgba(255,120,105,.1));color:var(--cs-danger,#ff9c8f);font-size:12px;line-height:1.6}
.csb-alert>svg{flex:none;margin-top:2px}
.csb-alert p{margin:0;overflow-wrap:anywhere}
.csb-alert-hint{margin-top:3px!important;color:var(--cs-muted,#a4a9b6);font-size:11.5px}
.csb-note{margin:0;font-size:11.5px;line-height:1.6;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.csb-issues{display:flex;flex-direction:column;gap:3px;margin:0;padding:9px 11px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:10px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
.csb-issues-title{font-weight:650}
.csb-issue--more{color:var(--cs-muted,#a4a9b6)}
.csb-ok{display:flex;align-items:center;gap:6px;margin:0;font-size:11.5px;line-height:1.5;color:var(--cs-mint,#62e6d1)}
.csb-ok svg{flex:none}
.csb-footnote{margin:0;font-size:11px;line-height:1.5;color:var(--cs-dim,#7f8594)}
.csb-notice{margin:0;padding:7px 10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-muted,#a4a9b6);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
@media(max-width:520px){
 .csb-textarea{font-size:16px}
 .csb-textarea--code{font-size:13px}
}
@media(prefers-reduced-motion:reduce){
 .csb-btn,.csb-shot,.csb-open-btn,.csb-icon-btn,.csb-textarea{transition:none}
}
</style>
