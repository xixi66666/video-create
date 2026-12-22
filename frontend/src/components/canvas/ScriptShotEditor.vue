<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import {useRouter} from 'vue-router'
import {AlertCircle,ArrowRight,ArrowUpRight,ChevronLeft,ChevronRight,Image as ImageIcon,Maximize2,Play,Plus,Trash2} from 'lucide-vue-next'
import {useWorkbench} from '../../stores/workbench'
import {uid,type Project} from '../../lib/domain'
import {
 MAX_DURATION_MS,
 dialogueInvalid,
 isValidDuration,
 isValidShotId,
 parseStoryboard,
 readText,
 shotDialogue,
 shotTiming,
 type SpokenLine,
 type StoryboardDialogue,
 type StoryboardShot,
} from '../../lib/storyboard'
import {buildShotPreviews,isSafeMediaRef,shotPhotoOptions,type ShotPreview} from '../../lib/creative-canvas'
import {
 addShotDialogueLine,
 clearShotPreviewAsset,
 formatMsToSeconds,
 needDraftFromShot,
 nodeEditingText,
 removeShotDialogueLine,
 serializeJsonDocument,
 setShotPreviewAsset,
 shotPreviewAssetId,
 shotPreviewOriginLabel,
 shotPreviewTimeLabel,
 updateStoryboardShot,
 videoCoverSrc,
} from '../../lib/canvas-script'
import type {VisualNeed} from '../../lib/visual-candidates'
import VisualOverlay from './VisualOverlay.vue'
import AnimaticFrame from './AnimaticFrame.vue'

const props=defineProps<{text:string;project:Project;refId:string;hints?:readonly SpokenLine[]}>()
const emit=defineEmits<{(e:'update:text',value:string):void;(e:'select',id:string):void}>()
const store=useWorkbench()
const router=useRouter()
const parsed=computed(()=>parseStoryboard(props.text))
const doc=computed(()=>parsed.value.document??null)
const shots=computed(()=>doc.value?.shots??[])
const index=computed(()=>props.refId?shots.value.findIndex(shot=>readText(shot,'id')===props.refId):-1)
const shot=computed(()=>index.value>=0?shots.value[index.value]:undefined)
const timings=computed(()=>shotTiming(shots.value))
const timing=computed(()=>index.value>=0?timings.value[index.value]:undefined)
const hints=computed(()=>props.hints??[])
const dialogueBroken=computed(()=>!!shot.value&&dialogueInvalid(shot.value))
const dialogueRows=computed(()=>shot.value&&!dialogueInvalid(shot.value)?shotDialogue(shot.value):[])
const notice=ref('')
const shotId=computed(()=>shot.value?readText(shot.value,'id'):'')

/* 审片预览：基于当前编辑区中的 shots 解析，与画布卡片使用同一份数据；不写库、不生成。 */
const previewMap=computed(()=>buildShotPreviews(props.project,store.state.assets,shots.value,doc.value?.animaticRef))
const previews=computed<ShotPreview[]>(()=>shotId.value?previewMap.value.get(shotId.value)??[]:[])
const previewIndex=ref(0)
const previewPosition=computed(()=>previews.value.length?Math.min(Math.max(previewIndex.value,0),previews.value.length-1):0)
const currentPreview=computed<ShotPreview|undefined>(()=>previews.value[previewPosition.value]??previews.value[0])
const currentSrc=computed(()=>{
 const preview=currentPreview.value
 return preview&&isSafeMediaRef(preview.src)?preview.src:''
})
const failedMedia=reactive(new Set<string>())
const retryTick=ref(0)
const failedCurrent=computed(()=>!!currentSrc.value&&failedMedia.has(currentSrc.value))
const canZoom=computed(()=>!!currentPreview.value&&!!currentSrc.value&&!failedCurrent.value)
const mediaRenderKey=computed(()=>`${currentSrc.value}:${retryTick.value}`)
const manualAssetId=computed(()=>shotPreviewAssetId(shot.value))
const pickerOpen=ref(false)
const lightboxOpen=ref(false)
const photoOptions=computed<ShotPreview[]>(()=>shotPhotoOptions(props.project,store.state.assets).filter(option=>!!option.assetId&&(option.kind==='image'||option.kind==='video')&&isSafeMediaRef(option.src)))
const manualAlt=computed(()=>{
 const id=manualAssetId.value
 if(!id)return ''
 return photoOptions.value.find(option=>option.assetId===id)?.alt??id
})
const nodeStatus=computed(()=>props.project.nodes.N24?.status??'NOT_STARTED')
const nodeCompleted=computed(()=>nodeStatus.value==='COMPLETED')
const nodeRevalidating=computed(()=>nodeStatus.value==='NEEDS_REVALIDATION')
/* 选择照片弹层内每张候选的真实加载状态：加载中不可选，失败显示明确提示并禁用；重新打开弹层会重置以重试。 */
const pickerMedia=reactive<Record<string,'loading'|'loaded'|'error'>>({})
function pickerState(assetId:string):'loading'|'loaded'|'error'{
 return pickerMedia[assetId]??'loading'
}
function resetPickerMedia(){
 for(const key of Object.keys(pickerMedia))delete pickerMedia[key]
}
function markPickerLoaded(assetId:string){
 if(pickerMedia[assetId]!=='error')pickerMedia[assetId]='loaded'
}
function markPickerError(assetId:string){
 pickerMedia[assetId]='error'
}
const lightboxEyebrow=computed(()=>{
 const preview=currentPreview.value
 if(!preview)return ''
 const base=`镜头 ${shotId.value} · 来源：${shotPreviewOriginLabel(preview.origin)}`
 return preview.frameMs!=null?`${base} · 时点 ${shotPreviewTimeLabel(preview.frameMs)}`:base
})
const currentKindText=computed(()=>currentPreview.value?.kind==='video'?'视频':'图片')
// 只有 B 的 buildShotPreviews 认可的手动照片（origin=manual）才提供移除；越权或失效引用不显示移除入口。
const hasSpecifiedPhoto=computed(()=>previews.value.some(preview=>preview.origin==='manual'))

watch(shotId,()=>{
 previewIndex.value=0
 retryTick.value=0
})
watch(()=>previews.value.length,length=>{
 if(!length)previewIndex.value=0
 else if(previewIndex.value>=length)previewIndex.value=length-1
})
watch(currentPreview,preview=>{
 if(!preview)lightboxOpen.value=false
})
watch(()=>!!shot.value,exists=>{
 if(!exists){
  pickerOpen.value=false
  lightboxOpen.value=false
 }
})

function originLabel(preview:{origin:string}){
 return shotPreviewOriginLabel(preview.origin)
}
function coverVideoSrc(src:string){return videoCoverSrc(src)}
function markFailed(src:string){
 if(src)failedMedia.add(src)
}
function markFailedEvent(event:Event){
 const src=(event.currentTarget as HTMLElement|null)?.getAttribute('data-media-src')??''
 markFailed(src)
}
function retryCurrent(){
 const src=currentSrc.value
 if(!src)return
 failedMedia.delete(src)
 retryTick.value+=1
}
function stepPreview(delta:number){
 const length=previews.value.length
 if(length<2)return
 previewIndex.value=(previewPosition.value+delta+length)%length
}
function openLightbox(){
 if(!canZoom.value)return
 lightboxOpen.value=true
}
function openPicker(){
 if(!shot.value)return
 resetPickerMedia()
 pickerOpen.value=true
}
function chooseAsset(option:ShotPreview){
 const assetId=option?.assetId??''
 if(!shot.value||!assetId||!isSafeMediaRef(option.src))return
 if(pickerState(assetId)!=='loaded')return
 if(!photoOptions.value.some(item=>item.assetId===assetId&&item.src===option.src))return
 const current=doc.value
 if(!current||index.value<0)return
 if(manualAssetId.value===assetId){
  pickerOpen.value=false
  return
 }
 const next=setShotPreviewAsset(current,index.value,assetId)
 if(next!==current){
  emitText(serializeJsonDocument(next))
  previewIndex.value=0
 }
 pickerOpen.value=false
}
function removeManualAsset(closePicker=false){
 const current=doc.value
 if(!current||index.value<0)return
 const next=clearShotPreviewAsset(current,index.value)
 if(next!==current){
  emitText(serializeJsonDocument(next))
  previewIndex.value=0
  notice.value='已移除指定照片（草稿未保存）；点击「保存草稿」后生效。'
 }
 if(closePicker)pickerOpen.value=false
}
function createNeedFromPicker(){
 pickerOpen.value=false
 if(!canCreateNeed.value){
  notice.value=hasUnsaved.value?'请先保存草稿，再创建画面需求，确保需求引用最新的镜头内容。':'当前镜号无效，请先修正后再创建画面需求。'
  return
 }
 void createNeed()
}
function goImportAssets(){
 pickerOpen.value=false
 void router.push({path:'/library',query:{projectId:props.project.id}})
}

function rangeLabel(value?:{startMs:number;endMs:number;valid:boolean}){
 if(!value)return ''
 return value.valid?`${formatMsToSeconds(value.startMs)}–${formatMsToSeconds(value.endMs)} 秒`:'时长无效'
}
function emitText(value:string){
 notice.value=''
 emit('update:text',value)
}
function updateShot(mutator:(current:StoryboardShot)=>void){
 const current=doc.value
 if(!current||index.value<0)return
 emitText(serializeJsonDocument(updateStoryboardShot(current,index.value,mutator)))
}
function setShotText(key:'action'|'framing'|'source'|'transition'|'prompt',event:Event){
 const value=(event.target as HTMLInputElement|HTMLTextAreaElement).value
 updateShot(current=>{current[key]=value})
}

/* 时长单独维护输入文本，避免清空或超大数字时强制回写；写入草稿的仍是数字。 */
function displayDuration(value:unknown):string{
 if(typeof value==='number'&&Number.isFinite(value))return String(value)
 if(typeof value==='string')return value
 return ''
}
function comparableDuration(text:string):number{
 const trimmed=text.trim()
 if(trimmed==='')return 0
 const value=Number(trimmed)
 return Number.isFinite(value)?value:NaN
}
const durationText=ref(displayDuration(shot.value?.durationMs))
watch(()=>shot.value?.durationMs,value=>{
 const current=durationText.value
 if(typeof value==='number'&&Number.isFinite(value)){
  if(current.trim()!==''&&value===comparableDuration(current))return
  if(value===0&&current.trim()==='')return
 }
 durationText.value=displayDuration(value)
},{immediate:true})
const durationNumeric=computed(()=>comparableDuration(durationText.value))
const durationValid=computed(()=>isValidDuration(durationNumeric.value))
function setDuration(event:Event){
 const input=event.target as HTMLInputElement
 const digits=input.value.replace(/[^\d]/g,'').slice(0,10)
 if(input.value!==digits)input.value=digits
 durationText.value=digits
 const value=digits===''?0:Number(digits)
 updateShot(current=>{current.durationMs=value})
}

const idIssues=computed(()=>{
 if(!shot.value)return ''
 const id=readText(shot.value,'id')
 if(!id.trim())return '本镜缺少镜号，请到分镜卡片的完整编辑器修正。'
 if(!isValidShotId(id))return '本镜镜号格式无效，请到分镜卡片的完整编辑器修正。'
 if(shots.value.some((other,position)=>position!==index.value&&readText(other,'id')===id))return '镜号与其他镜头重复，请到分镜卡片的完整编辑器修正；完成 N24 前须唯一。'
 return ''
})

function hintFor(line:StoryboardDialogue){return hints.value.find(item=>item.line===Number(line.line))}
function mismatch(line:StoryboardDialogue){
 const hint=hintFor(line)
 return !!hint&&(hint.speaker!==readText(line,'speaker')||hint.text!==readText(line,'text'))
}
function lineNumberInvalid(line:StoryboardDialogue){
 const value=Number(line.line)
 return !Number.isSafeInteger(value)||value<1
}
function setDialogueLine(lineIndex:number,event:Event){
 const raw=Number((event.target as HTMLSelectElement|HTMLInputElement).value)
 const number=Number.isFinite(raw)?Math.trunc(raw):1
 updateShot(current=>{
  const rows=current.dialogue as StoryboardDialogue[]
  const entry=rows[lineIndex]
  if(!entry)return
  entry.line=number
  const hint=hints.value.find(item=>item.line===number)
  if(hint){entry.speaker=hint.speaker;entry.text=hint.text}
 })
}
function setDialogueText(lineIndex:number,key:'speaker'|'text',event:Event){
 const value=(event.target as HTMLInputElement).value
 updateShot(current=>{
  const rows=current.dialogue as StoryboardDialogue[]
  const entry=rows[lineIndex]
  if(entry)entry[key]=value
 })
}
function addDialogue(){
 const current=doc.value
 if(!current||index.value<0)return
 const result=addShotDialogueLine(current,index.value,hints.value)
 if(!result.changed){
  notice.value='本镜 dialogue 不是有效的对象数组，请到分镜卡片的完整编辑器修正。'
  return
 }
 emitText(serializeJsonDocument(result.document))
 notice.value='已添加对白引用（草稿未保存）。'
}
function removeDialogue(lineIndex:number){
 const current=doc.value
 if(!current||index.value<0)return
 const next=removeShotDialogueLine(current,index.value,lineIndex)
 if(next===current)return
 emitText(serializeJsonDocument(next))
 notice.value='已移除该句对白引用（草稿未保存）。'
}

/* 画面抽卡：跳转到关联需求卡片，或为当前镜头创建画面需求。 */
const workbench=computed(()=>props.project.visualWorkbench)
const linkedNeeds=computed<VisualNeed[]>(()=>{
 const id=shotId.value
 if(!id||!workbench.value)return []
 return workbench.value.needs.filter(need=>need.shotId===id)
})
const needOwner=ref<'N27'|'N29'>('N27')
const creatingNeed=ref(false)
const needError=ref('')
const needNotice=ref('')
const serverDraft=computed(()=>nodeEditingText(props.project.nodes.N24))
const hasUnsaved=computed(()=>props.text!==serverDraft.value)
const shotIdValid=computed(()=>isValidShotId(shotId.value))
const canCreateNeed=computed(()=>!!shot.value&&shotIdValid.value&&!hasUnsaved.value&&!creatingNeed.value)
function ownerLabel(owner:VisualNeed['productionNodeId']){
 return owner==='N27'?'N27 主体内容':owner==='N29'?'N29 辅助画面':'未归属 N27/N29'
}
function openNeed(need:VisualNeed){emit('select','need:'+need.id)}
function openLottery(){emit('select','lottery')}
async function createNeed(){
 if(creatingNeed.value)return
 const currentShot=shot.value
 if(!currentShot)return
 if(!isValidShotId(readText(currentShot,'id'))){
  needError.value='当前镜号无效，请先修正后再创建画面需求。'
  return
 }
 if(hasUnsaved.value){
  needError.value='请先保存草稿，再创建画面需求，确保需求引用最新的镜头内容。'
  return
 }
 const id=uid('need')
 const draft=needDraftFromShot(currentShot,needOwner.value)
 creatingNeed.value=true
 needError.value=''
 needNotice.value=''
 try{
  const ok=await store.command({type:'CREATE_VISUAL_NEED',payload:{id,...draft}},'画面需求已创建')
  if(ok){
   needNotice.value='画面需求已创建。'
   emit('select','need:'+id)
  }else{
   needError.value=store.noticeKind==='error'&&store.notice?store.notice:'画面需求创建失败，请重试。'
  }
 }catch(error){
  needError.value=error instanceof Error&&error.message?error.message:'画面需求创建失败，请重试。'
 }finally{
  creatingNeed.value=false
 }
}
</script>

<template>
 <div class="csh">
  <template v-if="!doc">
   <div class="csh-alert csh-alert--error" role="alert">
    <AlertCircle :size="15"/>
    <div>
     <p>N24 分镜稿当前为空或无法解析，暂时不能编辑镜头 {{refId}}。</p>
     <p class="csh-alert-hint">{{parsed.error||'分镜稿为空，请先在分镜卡片新建镜头或修正原文。'}}</p>
    </div>
   </div>
   <button type="button" class="csh-btn csh-btn--ghost" @click="emit('select','storyboard')"><ArrowRight :size="14"/>打开分镜卡片</button>
  </template>

  <template v-else-if="!shot">
   <div class="csh-alert csh-alert--warn" role="alert">
    <AlertCircle :size="15"/>
    <div>
     <p>当前分镜稿中没有镜号「{{refId}}」，可能已被改名或移除。</p>
     <p class="csh-alert-hint">不会自动新建或改写镜头，请回到分镜列表处理。</p>
    </div>
   </div>
   <button type="button" class="csh-btn csh-btn--ghost" @click="emit('select','storyboard')"><ArrowRight :size="14"/>打开分镜列表</button>
  </template>

  <template v-else>
   <section class="csh-preview" aria-label="镜头审片画面">
    <button type="button" class="csh-preview-stage" :data-shot-preview="shotId" :disabled="!canZoom" :aria-label="currentPreview?`放大查看镜头 ${shotId} 画面`:`镜头 ${shotId} 待配图`" @click="openLightbox">
     <template v-if="currentPreview&&currentSrc&&!failedCurrent">
      <AnimaticFrame v-if="currentPreview.frameMs!=null" :src="currentSrc" :frame-ms="currentPreview.frameMs" :alt="currentPreview.alt"/>
      <img v-else-if="currentPreview.kind==='image'" :key="'p'+mediaRenderKey" :src="currentSrc" :data-media-src="currentSrc" :alt="currentPreview.alt" draggable="false" @error="markFailedEvent">
      <video v-else :key="'p'+mediaRenderKey" :src="coverVideoSrc(currentSrc)" :data-media-src="currentSrc" muted playsinline preload="metadata" :aria-label="currentPreview.alt" @error="markFailedEvent"></video>
      <span v-if="currentPreview.frameMs!=null" class="csh-preview-badge">预演帧 · {{shotPreviewTimeLabel(currentPreview.frameMs)}}</span>
      <span v-else-if="currentPreview.kind==='video'" class="csh-preview-badge"><Play :size="11"/>视频封面</span>
      <span v-if="canZoom" class="csh-preview-zoom"><Maximize2 :size="12"/>点击放大</span>
     </template>
     <span v-else-if="currentPreview&&!currentSrc" class="csh-preview-empty csh-preview-empty--error"><AlertCircle :size="20"/><b>原件地址不可用</b><span>仅展示本作品已入库的安全文件</span></span>
     <span v-else-if="currentPreview" class="csh-preview-empty csh-preview-empty--error"><AlertCircle :size="20"/><b>原件加载失败</b><span>图源暂时无法读取，可重试或重新选择照片</span></span>
     <span v-else class="csh-preview-empty"><ImageIcon :size="22"/><b>待配图</b><span>选择本作品照片，或创建画面需求后抽卡</span></span>
    </button>
    <div class="csh-preview-bar">
     <div class="csh-preview-info">
      <span class="csh-preview-origin">来源：{{currentPreview?originLabel(currentPreview):'暂无画面'}}</span>
      <span v-if="currentPreview&&currentPreview.frameMs!=null" class="csh-preview-frame">时点 {{shotPreviewTimeLabel(currentPreview.frameMs)}}</span>
      <span v-if="currentPreview" class="csh-preview-alt" :title="currentPreview.alt">{{currentPreview.alt}}</span>
      <span v-if="previews.length>1" class="csh-preview-count">{{previewPosition+1}} / {{previews.length}}</span>
     </div>
     <div class="csh-preview-controls">
      <template v-if="previews.length>1">
       <button type="button" class="csh-icon-btn" aria-label="上一幅画面" title="上一幅画面" @click="stepPreview(-1)"><ChevronLeft :size="15"/></button>
       <button type="button" class="csh-icon-btn" aria-label="下一幅画面" title="下一幅画面" @click="stepPreview(1)"><ChevronRight :size="15"/></button>
      </template>
      <button type="button" class="csh-btn csh-btn--preview" :disabled="!canZoom" @click="openLightbox"><Maximize2 :size="13"/>放大画面</button>
      <button type="button" class="csh-btn csh-btn--preview" @click="openPicker"><ImageIcon :size="13"/>选择照片</button>
      <button v-if="hasSpecifiedPhoto&&!pickerOpen" type="button" class="csh-btn csh-btn--preview csh-btn--danger" @click="removeManualAsset(false)">移除指定照片</button>
      <button v-if="currentPreview&&failedCurrent" type="button" class="csh-btn csh-btn--preview" @click="retryCurrent">重试加载</button>
     </div>
    </div>
    <p class="csh-preview-hint">仅作审片参考；点图可放大，切换画面只影响查看，不改草稿。</p>
   </section>

   <div class="csh-head">
    <div class="csh-head-main">
     <span class="csh-shot-id">镜头 {{shotId||'未编号'}}</span>
     <span class="csh-shot-pos">第 {{index+1}} / {{shots.length}} 镜</span>
    </div>
    <span class="csh-time" :class="{invalid:!timing?.valid}">{{rangeLabel(timing)}}</span>
   </div>
   <p v-if="idIssues" class="csh-inline-warn" role="status">{{idIssues}}</p>

   <div class="csh-form">
    <label class="csh-field">
     <span>镜头动作</span>
     <textarea :value="readText(shot,'action')" rows="3" placeholder="写清主体、道具或环境的可见运动与起落" @input="setShotText('action',$event)"/>
    </label>
    <label class="csh-field">
     <span>景别</span>
     <input :value="readText(shot,'framing')" placeholder="如 近景、中景、特写" @input="setShotText('framing',$event)">
    </label>
    <div class="csh-field">
     <label for="canvas-shot-duration">时长（毫秒）</label>
     <input id="canvas-shot-duration" type="text" inputmode="numeric" autocomplete="off" :value="durationText" placeholder="例如 2500" @input="setDuration">
     <small v-if="!durationValid" class="csh-warn">时长须为 1–{{MAX_DURATION_MS}} 的整数毫秒。</small>
     <small v-else class="csh-hint">约 {{formatMsToSeconds(durationNumeric)}} 秒{{timing?' · 累计 '+rangeLabel(timing):''}}</small>
    </div>
    <label class="csh-field">
     <span>素材来源</span>
     <input :value="readText(shot,'source')" placeholder="实拍、录屏、生成或导入来源" @input="setShotText('source',$event)">
    </label>
    <label class="csh-field">
     <span>接点</span>
     <textarea :value="readText(shot,'transition')" rows="2" placeholder="写清下一镜如何承接" @input="setShotText('transition',$event)"/>
    </label>
    <label class="csh-field">
     <span>提示词（可选）</span>
     <textarea :value="readText(shot,'prompt')" rows="2" @input="setShotText('prompt',$event)"/>
    </label>
   </div>

   <section class="csh-section" aria-label="镜头对白">
    <div class="csh-section-head">
     <span class="csh-section-title">对白</span>
     <span class="csh-section-meta">{{dialogueRows.length?'引用 N23 行号并核对说话人与正文':'可引用 N23 台词或手写'}}</span>
    </div>
    <p v-if="dialogueBroken" class="csh-inline-warn" role="alert">本镜 dialogue 不是有效的对象数组，结构化表单不会覆盖它；请到分镜卡片的完整编辑器修正。</p>
    <template v-else>
     <div v-for="(line,lineIndex) in dialogueRows" :key="lineIndex" class="csh-dialogue">
      <div class="csh-dialogue-head">
       <span>第 {{lineIndex+1}} 句</span>
       <button type="button" class="csh-icon-btn csh-icon-btn--danger" :aria-label="`移除对白第 ${lineIndex+1} 句`" title="移除这句对白" @click="removeDialogue(lineIndex)"><Trash2 :size="13"/></button>
      </div>
      <div class="csh-dialogue-grid">
       <label class="csh-field">
        <span>行号</span>
        <select v-if="hints.length" :value="Number(line.line)" @change="setDialogueLine(lineIndex,$event)">
         <option v-for="hint in hints" :key="hint.line" :value="hint.line">{{hint.line}} · {{hint.speaker}}</option>
         <option v-if="!hints.some(hint=>hint.line===Number(line.line))" :value="Number(line.line)">{{line.line}}（N23 无此行）</option>
        </select>
        <input v-else type="number" min="1" step="1" :value="line.line" @input="setDialogueLine(lineIndex,$event)">
       </label>
       <label class="csh-field">
        <span>说话人</span>
        <input :value="readText(line,'speaker')" maxlength="100" @input="setDialogueText(lineIndex,'speaker',$event)">
       </label>
       <label class="csh-field csh-field--full">
        <span>台词</span>
        <input :value="readText(line,'text')" @input="setDialogueText(lineIndex,'text',$event)">
       </label>
      </div>
      <p v-if="lineNumberInvalid(line)" class="csh-warn">行号须为正整数（对应 N23 台词顺序）。</p>
      <p v-if="mismatch(line)" class="csh-inline-warn" role="status">与 N23 第 {{Number(line.line)}} 句不一致：{{hintFor(line)?.speaker}}：{{hintFor(line)?.text}}</p>
     </div>
     <p v-if="!dialogueRows.length" class="csh-empty-line">本镜暂无对白引用；静默镜可留空。</p>
     <button type="button" class="csh-btn csh-btn--add" @click="addDialogue"><Plus :size="14"/>添加对白</button>
     <p class="csh-hint">{{hints.length?'行号提示来自 N23 当前已采用台词；选择行号会带入说话人和台词，可再手动修正。':'尚未读取到 N23 已采用台词；可手写行号和说话人，或先到台词卡片处理。'}}</p>
    </template>
   </section>

   <section class="csh-section" aria-label="画面抽卡与需求">
    <div class="csh-section-head">
     <span class="csh-section-title">画面抽卡</span>
     <button type="button" class="csh-link" @click="openLottery">前往画面抽卡<ArrowUpRight :size="13"/></button>
    </div>
    <div v-if="linkedNeeds.length" class="csh-needs">
     <div v-for="need in linkedNeeds" :key="need.id" class="csh-need">
      <div class="csh-need-body">
       <p class="csh-need-title">{{need.title}}</p>
       <p class="csh-need-meta">{{ownerLabel(need.productionNodeId)}}<template v-if="need.description"> · {{need.description}}</template></p>
      </div>
      <button type="button" class="csh-open-btn" :aria-label="`查看需求卡片 ${need.title}`" @click="openNeed(need)">查看需求卡片<ArrowUpRight :size="13"/></button>
     </div>
    </div>
    <p v-else class="csh-empty-line">本镜尚未关联画面需求。</p>

    <div class="csh-create">
     <label class="csh-field">
      <span>画面抽卡归属</span>
      <select v-model="needOwner" :disabled="creatingNeed">
       <option value="N27">N27 主体内容</option>
       <option value="N29">N29 辅助画面</option>
      </select>
     </label>
     <button type="button" class="csh-btn csh-btn--mint" :disabled="!canCreateNeed" @click="createNeed"><Plus :size="14"/>{{creatingNeed?'创建中…':'创建画面需求'}}</button>
     <p v-if="hasUnsaved" class="csh-hint">先保存草稿，再创建画面需求，确保需求引用最新的镜头内容。</p>
     <p v-else-if="!shotIdValid" class="csh-hint">当前镜号无效，请先到分镜卡片修正后再创建画面需求。</p>
     <p class="csh-hint">只创建画面需求并打开对应卡片，不自动建立批次、不生成候选。</p>
    </div>
    <p v-if="needError" class="csh-inline-warn" role="alert">{{needError}}</p>
    <p v-if="needNotice" class="csh-ok-line" role="status">{{needNotice}}</p>
   </section>

   <p v-if="notice" class="csh-notice" role="status">{{notice}}</p>

   <VisualOverlay v-if="pickerOpen" title="选择照片" :eyebrow="`镜头 ${shotId} · 只改当前草稿，不会自动保存`" size="wide" @close="pickerOpen=false">
    <div class="csh-picker">
     <p v-if="nodeCompleted" class="csh-inline-warn" role="status">N24 已完成：指定或移除照片后需点击「保存草稿」；保存不同内容会使本节点及关联下游转为需复查，正式产物保留上一版。</p>
     <p v-else-if="nodeRevalidating" class="csh-inline-warn" role="status">N24 处于需复查：选图只改当前草稿，保存后不会自动完成节点或改写正式产物。</p>
     <p class="csh-picker-note">选择一张照片作为镜头参考。保存草稿后生效。</p>
     <div v-if="photoOptions.length" class="csh-asset-grid">
      <button v-for="option in photoOptions" :key="option.assetId" type="button" class="csh-asset-option" :class="{selected:manualAssetId===option.assetId,unavailable:pickerState(option.assetId)==='error'}" :data-shot-asset="option.assetId" :aria-pressed="manualAssetId===option.assetId" :aria-label="`选择照片 ${option.alt}`" :disabled="pickerState(option.assetId)!=='loaded'" @click="chooseAsset(option)">
       <span class="csh-asset-thumb">
        <template v-if="pickerState(option.assetId)!=='error'">
         <video v-if="option.kind==='video'" :src="coverVideoSrc(option.src)" muted playsinline preload="auto" :aria-label="option.alt" @loadeddata="markPickerLoaded(option.assetId)" @error="markPickerError(option.assetId)"></video>
         <img v-else :src="option.src" :alt="option.alt" @load="markPickerLoaded(option.assetId)" @error="markPickerError(option.assetId)">
         <span v-if="pickerState(option.assetId)==='loading'" class="csh-asset-loading">加载中…</span>
         <span v-if="manualAssetId===option.assetId" class="csh-asset-check">已指定</span>
        </template>
        <span v-else class="csh-asset-fail"><AlertCircle :size="16"/><span>加载失败</span></span>
       </span>
       <span class="csh-asset-name" :title="option.alt">{{option.alt}}</span>
       <span class="csh-asset-meta">{{pickerState(option.assetId)==='error'?'无法选择':option.kind==='video'?'视频素材':'本作图片'}}</span>
      </button>
     </div>
     <div v-else class="csh-picker-empty">
      <ImageIcon :size="28"/>
      <p><b>本作素材中还没有可用的图片</b></p>
      <p>请先从作品素材导入图片并关联当前作品，或创建画面需求后从抽卡候选中补充。系统只展示本作品已入库的安全图片，不按文件名或序号猜图。</p>
      <div class="csh-picker-empty-actions">
       <button type="button" class="csh-btn" @click="goImportAssets">从作品素材导入</button>
       <button type="button" class="csh-btn csh-btn--mint" :disabled="creatingNeed" @click="createNeedFromPicker">创建画面需求</button>
      </div>
     </div>
     <div class="csh-picker-actions">
      <span class="csh-picker-current">{{hasSpecifiedPhoto?`已指定照片：${manualAlt}`:'尚未指定照片'}}</span>
      <button v-if="hasSpecifiedPhoto" type="button" class="csh-btn csh-btn--danger" @click="removeManualAsset(true)">移除指定照片</button>
     </div>
    </div>
   </VisualOverlay>

   <VisualOverlay v-if="lightboxOpen&&currentPreview" title="镜头画面" :eyebrow="lightboxEyebrow" size="full" @close="lightboxOpen=false">
    <div class="csh-lightbox">
     <div class="csh-lightbox-stage">
      <template v-if="canZoom">
       <AnimaticFrame v-if="currentPreview.frameMs!=null" :key="'l'+mediaRenderKey" :src="currentSrc" :frame-ms="currentPreview.frameMs" :alt="currentPreview.alt"/>
       <img v-else-if="currentPreview.kind==='image'" :key="'l'+mediaRenderKey" :src="currentSrc" :data-media-src="currentSrc" :alt="currentPreview.alt" @error="markFailedEvent">
       <video v-else :key="'l'+mediaRenderKey" :src="currentSrc" :data-media-src="currentSrc" controls playsinline preload="metadata" :aria-label="currentPreview.alt" @error="markFailedEvent"></video>
      </template>
      <div v-else class="csh-lightbox-fail" role="alert"><AlertCircle :size="22"/><p>原件加载失败或暂不可读取，无法预览这张{{currentKindText}}。</p></div>
     </div>
     <p class="csh-lightbox-caption">来源：{{originLabel(currentPreview)}}<template v-if="currentPreview.frameMs!=null"> · 时点 {{shotPreviewTimeLabel(currentPreview.frameMs)}}</template> · {{currentPreview.alt}}</p>
    </div>
   </VisualOverlay>
  </template>
 </div>
</template>

<style scoped>
.csh{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;color:var(--cs-ink,#f4f5f7);font-size:13px}
.csh-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.csh-head-main{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0}
.csh-shot-id{font-size:13.5px;font-weight:650;color:var(--cs-ink,#f4f5f7);overflow-wrap:anywhere}
.csh-shot-pos{font-size:11.5px;color:var(--cs-muted,#a4a9b6);font-variant-numeric:tabular-nums}
.csh-time{flex:none;font-size:11.5px;color:var(--cs-mint,#62e6d1);font-variant-numeric:tabular-nums;white-space:nowrap}
.csh-time.invalid{color:var(--cs-danger,#ff9c8f)}
.csh-form{display:flex;flex-direction:column;gap:10px;min-width:0}
.csh-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.csh-field>span,.csh-field>label{font-size:11.5px;font-weight:600;line-height:1.4;color:var(--cs-muted,#a4a9b6)}
.csh-field--full{grid-column:1/-1}
.csh input,.csh textarea,.csh select{width:100%;min-width:0;min-height:36px;padding:7px 10px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-input,#121419);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:13px;line-height:1.5;box-shadow:none;transition:border-color .15s,box-shadow .15s}
.csh textarea{resize:vertical;line-height:1.6}
.csh select{padding-right:28px}
.csh input::placeholder,.csh textarea::placeholder{color:#6f7583}
.csh input:hover,.csh textarea:hover,.csh select:hover{border-color:#454a56}
.csh input:focus,.csh textarea:focus,.csh select:focus{outline:none;border-color:var(--cs-mint,#62e6d1);box-shadow:0 0 0 3px rgba(98,230,209,.16)}
.csh input:disabled,.csh select:disabled{opacity:.6;cursor:not-allowed}
.csh-hint{margin:0;font-size:11.5px;line-height:1.55;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.csh-warn{margin:0;font-size:11.5px;line-height:1.5;color:var(--cs-danger,#ff9c8f)}
.csh-inline-warn{margin:0;padding:7px 9px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:8px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.csh-ok-line{margin:0;font-size:11.5px;line-height:1.5;color:var(--cs-mint,#62e6d1);overflow-wrap:anywhere}
.csh-section{display:flex;flex-direction:column;gap:9px;min-width:0;padding-top:12px;border-top:1px solid var(--cs-line-soft,#2a2d36)}
.csh-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.csh-section-title{font-size:12px;font-weight:650;color:var(--cs-ink,#f4f5f7)}
.csh-section-meta{font-size:11px;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.csh-link{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:2px 6px;border:0;border-radius:7px;background:transparent;color:var(--cs-mint,#62e6d1);font:inherit;font-size:11.5px;font-weight:600;cursor:pointer}
.csh-link:hover{background:rgba(98,230,209,.1)}
.csh-link:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.csh-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 11px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s}
.csh-btn:hover:not(:disabled){background:#262a33;border-color:#454a56}
.csh-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:2px}
.csh-btn:disabled{opacity:.42;cursor:not-allowed}
.csh-btn--ghost{background:transparent}
.csh-btn--mint{border-color:transparent;background:var(--cs-mint,#62e6d1);color:var(--cs-mint-ink,#07231f);font-weight:700;min-height:38px}
.csh-btn--mint:hover:not(:disabled){background:var(--cs-mint-strong,#7feee0);border-color:transparent}
.csh-btn--add{width:100%;border-style:dashed;background:transparent;color:var(--cs-muted,#a4a9b6);min-height:36px}
.csh-btn--add:hover:not(:disabled){color:var(--cs-mint,#62e6d1);border-color:rgba(98,230,209,.45);background:rgba(98,230,209,.06)}
.csh-dialogue{display:flex;flex-direction:column;gap:7px;min-width:0;padding:9px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:11px;background:rgba(255,255,255,.025)}
.csh-dialogue-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;color:var(--cs-purple,#b49bff);font-variant-numeric:tabular-nums}
.csh-dialogue-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;min-width:0}
.csh-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--cs-muted,#a4a9b6);cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.csh-icon-btn:hover:not(:disabled){background:#262a33;color:var(--cs-ink,#f4f5f7);border-color:var(--cs-line,#33363f)}
.csh-icon-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.csh-icon-btn--danger:hover:not(:disabled){background:rgba(255,120,105,.12);color:var(--cs-danger,#ff9c8f);border-color:rgba(255,140,125,.3)}
.csh-empty-line{margin:0;font-size:12px;line-height:1.55;color:var(--cs-dim,#7f8594)}
.csh-needs{display:flex;flex-direction:column;gap:7px;min-width:0}
.csh-need{display:flex;flex-direction:column;gap:7px;min-width:0;padding:9px 10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:11px;background:rgba(180,155,255,.05)}
.csh-need-body{display:flex;flex-direction:column;gap:3px;min-width:0}
.csh-need-title{margin:0;font-size:12.5px;font-weight:600;color:var(--cs-ink,#f4f5f7);overflow-wrap:anywhere}
.csh-need-meta{margin:0;font-size:11.5px;line-height:1.55;color:var(--cs-muted,#a4a9b6);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.csh-open-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;align-self:flex-start;min-height:30px;padding:0 10px;border:1px solid rgba(98,230,209,.32);border-radius:8px;background:rgba(98,230,209,.08);color:var(--cs-mint,#62e6d1);font:inherit;font-size:11.5px;font-weight:650;cursor:pointer;transition:background .15s,border-color .15s}
.csh-open-btn:hover:not(:disabled){background:rgba(98,230,209,.16);border-color:rgba(98,230,209,.55)}
.csh-open-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.csh-create{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:11px;background:rgba(0,0,0,.14)}
.csh-alert{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:9px 11px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:10px;background:var(--cs-elev,#20232b);color:var(--cs-muted,#a4a9b6);font-size:12px;line-height:1.6}
.csh-alert>svg{flex:none;margin-top:2px}
.csh-alert p{margin:0;overflow-wrap:anywhere}
.csh-alert--error{border-color:var(--cs-danger-line,rgba(255,140,125,.36));background:var(--cs-danger-bg,rgba(255,120,105,.1));color:var(--cs-danger,#ff9c8f)}
.csh-alert--warn{border-color:var(--cs-warn-line,rgba(243,199,122,.3));background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a)}
.csh-alert-hint{margin-top:3px!important;color:var(--cs-muted,#a4a9b6);font-size:11.5px}
.csh-notice{margin:0;padding:7px 10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-muted,#a4a9b6);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
.csh-btn--preview{min-height:32px;padding:0 9px;font-size:11.5px}
.csh-btn--danger{border-color:rgba(255,140,125,.32);background:rgba(255,120,105,.07);color:var(--cs-danger,#ff9c8f)}
.csh-btn--danger:hover:not(:disabled){background:rgba(255,120,105,.15);border-color:rgba(255,140,125,.5)}
.csh-preview{display:flex;flex-direction:column;gap:8px;min-width:0;padding:9px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:13px;background:rgba(0,0,0,.16)}
.csh-preview-stage{position:relative;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:16/9;max-height:264px;margin:0;padding:0;overflow:hidden;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:11px;background:#0b0d12;color:var(--cs-ink,#f4f5f7);font:inherit;text-align:left;cursor:zoom-in;transition:border-color .15s}
.csh-preview-stage:hover:not(:disabled){border-color:rgba(98,230,209,.45)}
.csh-preview-stage:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:2px}
.csh-preview-stage:disabled{cursor:default;opacity:1}
.csh-preview-stage img,.csh-preview-stage video{display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;background:#0b0d12}
.csh-preview-stage :deep(img[data-animatic-ms]){display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;background:#0b0d12}
.csh-preview-badge,.csh-preview-zoom{position:absolute;display:inline-flex;align-items:center;gap:4px;padding:3px 7px;border-radius:7px;background:rgba(7,10,14,.78);color:var(--cs-ink,#f4f5f7);font-size:10.5px;font-weight:600;line-height:1.4;pointer-events:none}
.csh-preview-badge{left:8px;top:8px}
.csh-preview-zoom{right:8px;bottom:8px;color:var(--cs-mint,#62e6d1)}
.csh-preview-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;max-width:100%;padding:12px;text-align:center;color:var(--cs-dim,#7f8594);font-size:11.5px;line-height:1.5}
.csh-preview-empty b{font-size:13px;font-weight:650;color:var(--cs-muted,#a4a9b6)}
.csh-preview-empty span{max-width:30ch;overflow-wrap:anywhere}
.csh-preview-empty--error,.csh-preview-empty--error b{color:var(--cs-danger,#ff9c8f)}
.csh-preview-bar{display:flex;flex-direction:column;gap:7px;min-width:0}
.csh-preview-info{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.csh-preview-origin{flex:none;display:inline-flex;align-items:center;min-height:21px;padding:1px 7px;border:1px solid rgba(98,230,209,.3);border-radius:6px;background:rgba(98,230,209,.08);color:var(--cs-mint,#62e6d1);font-size:10.5px;font-weight:650;line-height:1.4}
.csh-preview-frame{flex:none;display:inline-flex;align-items:center;min-height:21px;padding:1px 7px;border:1px solid rgba(180,155,255,.34);border-radius:6px;background:rgba(180,155,255,.1);color:var(--cs-purple,#b49bff);font-size:10.5px;font-weight:650;line-height:1.4;font-variant-numeric:tabular-nums}
.csh-preview-alt{min-width:0;flex:1 1 90px;font-size:11.5px;color:var(--cs-muted,#a4a9b6);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.csh-preview-count{flex:none;font-size:11px;color:var(--cs-dim,#7f8594);font-variant-numeric:tabular-nums}
.csh-preview-controls{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.csh-preview-controls .csh-icon-btn{width:30px;height:30px;border-color:var(--cs-line,#33363f);background:var(--cs-elev,#20232b)}
.csh-preview-hint{margin:0;font-size:11px;line-height:1.5;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.csh-picker{display:flex;flex-direction:column;gap:11px;min-width:0}
.csh-picker-note{margin:0;font-size:12px;line-height:1.6;color:var(--cs-muted,#a4a9b6);overflow-wrap:anywhere}
.csh-asset-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:9px;min-width:0}
.csh-asset-option{display:flex;flex-direction:column;align-items:stretch;gap:5px;min-width:0;padding:7px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:11px;background:var(--cs-elev,#20232b);color:var(--cs-ink,#f4f5f7);font:inherit;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.csh-asset-option:hover{border-color:rgba(98,230,209,.45);background:#262a33}
.csh-asset-option:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:2px}
.csh-asset-option.selected{border-color:var(--cs-mint,#62e6d1);background:rgba(98,230,209,.08);box-shadow:inset 0 0 0 1px rgba(98,230,209,.4)}
.csh-asset-option:disabled{cursor:not-allowed;opacity:.72}
.csh-asset-option.unavailable{opacity:1;border-color:rgba(255,140,125,.34);background:rgba(255,120,105,.05)}
.csh-asset-option.unavailable .csh-asset-name{color:var(--cs-danger,#ff9c8f)}
.csh-asset-thumb{position:relative;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:4/3;overflow:hidden;border-radius:8px;background:#0b0d12}
.csh-asset-thumb img,.csh-asset-thumb video{display:block;width:100%;height:100%;object-fit:cover}
.csh-asset-loading{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(7,10,14,.58);color:var(--cs-muted,#a4a9b6);font-size:11px}
.csh-asset-fail{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;width:100%;height:100%;padding:4px;text-align:center;background:rgba(255,120,105,.08);color:var(--cs-danger,#ff9c8f);font-size:11px;font-weight:600;line-height:1.3}
.csh-asset-check{position:absolute;left:6px;top:6px;padding:2px 6px;border-radius:6px;background:var(--cs-mint,#62e6d1);color:var(--cs-mint-ink,#07231f);font-size:10px;font-weight:700;line-height:1.4}
.csh-asset-name{min-width:0;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.csh-asset-meta{font-size:10.5px;color:var(--cs-dim,#7f8594)}
.csh-picker-empty{display:flex;flex-direction:column;align-items:center;gap:7px;min-width:0;padding:22px 14px;border:1px dashed var(--cs-line,#33363f);border-radius:12px;background:rgba(255,255,255,.02);text-align:center;color:var(--cs-muted,#a4a9b6)}
.csh-picker-empty>svg{color:var(--cs-dim,#7f8594)}
.csh-picker-empty p{margin:0;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.csh-picker-empty b{font-size:13px;color:var(--cs-ink,#f4f5f7)}
.csh-picker-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:3px}
.csh-picker-actions{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0;padding-top:10px;border-top:1px solid var(--cs-line-soft,#2a2d36)}
.csh-picker-current{min-width:0;flex:1 1 150px;font-size:11.5px;line-height:1.5;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.csh-lightbox{display:flex;flex-direction:column;gap:10px;min-width:0}
.csh-lightbox-stage{width:100%;height:min(72dvh,860px);display:flex;align-items:center;justify-content:center;overflow:hidden;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:12px;background:#07090d}
.csh-lightbox-stage img,.csh-lightbox-stage video{display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;background:#07090d}
.csh-lightbox-stage :deep(img[data-animatic-ms]){display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;background:#07090d}
.csh-lightbox-fail{display:flex;flex-direction:column;align-items:center;gap:8px;max-width:100%;padding:20px;text-align:center;color:var(--cs-danger,#ff9c8f);font-size:13px;line-height:1.6}
.csh-lightbox-fail p{margin:0;overflow-wrap:anywhere}
.csh-lightbox-caption{margin:0;font-size:12px;line-height:1.55;color:var(--cs-muted,#a4a9b6);overflow-wrap:anywhere}
@media(max-width:340px){
 .csh-dialogue-grid{grid-template-columns:minmax(0,1fr)}
 .csh-lightbox-stage{height:min(64dvh,620px)}
 .csh-picker-empty{padding:16px 10px}
}
@media(max-width:520px){
 .csh input,.csh textarea,.csh select{font-size:16px;min-height:40px}
}
@media(prefers-reduced-motion:reduce){
 .csh-btn,.csh-open-btn,.csh-icon-btn,.csh-preview-stage,.csh-asset-option,.csh input,.csh textarea,.csh select{transition:none}
}
</style>
