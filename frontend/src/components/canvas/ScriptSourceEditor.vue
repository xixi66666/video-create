<script setup lang="ts">
import {computed,ref} from 'vue'
import {AlertCircle,ArrowDown,ArrowUp,CheckCircle2,Plus,Trash2,X} from 'lucide-vue-next'
import {readText} from '../../lib/storyboard'
import {
 addScriptSegment,
 addSegmentDialogueLine,
 moveScriptSegment,
 newScriptDocument,
 parseScriptDraft,
 removeScriptSegment,
 removeSegmentDialogueLine,
 scriptDocumentIssues,
 segmentDialogue,
 segmentDialogueInvalid,
 serializeJsonDocument,
 updateScriptRoot,
 updateScriptSegment,
 type ScriptSegmentDialogue,
} from '../../lib/canvas-script'

const props=defineProps<{text:string}>()
const emit=defineEmits<{(e:'update:text',value:string):void}>()
const draft=computed(()=>parseScriptDraft(props.text))
const doc=computed(()=>draft.value.mode==='structured'?draft.value.document:null)
const segments=computed(()=>doc.value?.segments??[])
const issues=computed(()=>doc.value?scriptDocumentIssues(doc.value):[])
const editingRaw=ref(false)
const confirmReplace=ref(false)
const notice=ref('')
const friendly=computed(()=>draft.value.mode==='structured'&&!editingRaw.value)
const rawValue=computed(()=>{
 if(typeof doc.value?.estimatedDurationMs==='number'&&Number.isFinite(doc.value.estimatedDurationMs))return String(doc.value.estimatedDurationMs)
 if(doc.value&&doc.value.estimatedDurationMs!==undefined&&doc.value.estimatedDurationMs!==null)return String(doc.value.estimatedDurationMs)
 return ''
})
const rawHeadLabel=computed(()=>{
 if(draft.value.mode==='structured')return `完整编辑器 · ${segments.value.length} 段`
 if(draft.value.mode==='invalid')return '原文修正'
 if(draft.value.mode==='plain')return '纯文本稿'
 return '空稿'
})
const rawPlaceholder=computed(()=>draft.value.mode==='structured'?'在此编辑完整的 N22 JSON；未知字段与关联编号原样保留。':'直接写下完整脚本，或粘贴包含 segments 的 JSON 分段稿…')

function inputValue(event:Event){return (event.target as HTMLInputElement|HTMLTextAreaElement).value}
function emitText(value:string){
 notice.value=''
 emit('update:text',value)
}
function setRaw(event:Event){
 emitText(inputValue(event))
}
function structure(){return serializeJsonDocument(newScriptDocument())}
function startStructured(){
 emitText(structure())
 editingRaw.value=false
 confirmReplace.value=false
 notice.value='已新建分段稿（草稿未保存），可继续编辑后点击「保存草稿」。'
}
function beginRaw(){
 editingRaw.value=true
 confirmReplace.value=false
 notice.value=''
}
function backToFriendly(){
 editingRaw.value=false
 notice.value=''
}
function setSegmentText(index:number,key:'id'|'action'|'transition',value:string){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument(updateScriptSegment(current,index,segment=>{segment[key]=value})))
}
function setDialogueText(segmentIndex:number,lineIndex:number,key:'speaker'|'text',value:string){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument(updateScriptSegment(current,segmentIndex,segment=>{
  const rows=segment.dialogue as ScriptSegmentDialogue[]
  const row=rows[lineIndex]
  if(row)row[key]=value
 })))
}
function addSegment(){
 const current=doc.value
 if(!current)return
 const next=addScriptSegment(current)
 emitText(serializeJsonDocument(next))
 notice.value=`已新增第 ${next.segments.length} 段（草稿未保存）。`
}
function removeSegment(index:number){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument(removeScriptSegment(current,index)))
 notice.value=`已从编辑区移除第 ${index+1} 段（草稿未保存）。`
}
function moveSegment(index:number,delta:number){
 const current=doc.value
 if(!current)return
 const next=moveScriptSegment(current,index,delta)
 if(next===current)return
 emitText(serializeJsonDocument(next))
 notice.value=delta<0?`第 ${index+1} 段已上移（草稿未保存）。`:`第 ${index+1} 段已下移（草稿未保存）。`
}
function addDialogue(segmentIndex:number){
 const current=doc.value
 if(!current)return
 const segment=current.segments[segmentIndex]
 if(!segment||segmentDialogueInvalid(segment))return
 emitText(serializeJsonDocument(addSegmentDialogueLine(current,segmentIndex)))
}
function removeDialogue(segmentIndex:number,lineIndex:number){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument(removeSegmentDialogueLine(current,segmentIndex,lineIndex)))
}
function setEstimatedDuration(event:Event){
 const current=doc.value
 if(!current)return
 const raw=inputValue(event).trim()
 const value=raw===''?0:Number(raw)
 if(!Number.isFinite(value))return
 emitText(serializeJsonDocument(updateScriptRoot(current,{estimatedDurationMs:value})))
}
function setNoDialogueReason(event:Event){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument(updateScriptRoot(current,{noDialogueReason:inputValue(event)})))
}
</script>

<template>
 <div class="cse">
  <template v-if="friendly&&doc">
   <div class="cse-toolbar">
    <span class="cse-meta">{{segments.length}} 段 · 分段稿</span>
    <button type="button" class="cse-btn cse-btn--ghost" @click="beginRaw">完整编辑器</button>
   </div>

   <div class="cse-root-grid">
    <label class="cse-field">
     <span>预计时长（毫秒）</span>
     <input type="number" min="1" step="1" inputmode="numeric" :value="rawValue" placeholder="正整数毫秒" @input="setEstimatedDuration">
    </label>
    <label class="cse-field">
     <span>无对白原因</span>
     <input :value="readText(doc,'noDialogueReason')" maxlength="2000" placeholder="全片无对白时填写原因" @input="setNoDialogueReason">
    </label>
   </div>

   <div v-if="!segments.length" class="cse-empty">
    <p>当前分段稿还没有段落。</p>
    <button type="button" class="cse-btn cse-btn--primary" @click="addSegment"><Plus :size="14"/>新增段落</button>
   </div>
   <div v-else class="cse-segments">
    <article v-for="(segment,index) in segments" :key="index" class="cse-card">
     <header class="cse-card-head">
      <span class="cse-card-index">第 {{index+1}} 段</span>
      <div class="cse-icon-actions">
       <button type="button" class="cse-icon-btn" :disabled="index===0" :aria-label="`上移第 ${index+1} 段`" title="上移段落" @click="moveSegment(index,-1)"><ArrowUp :size="14"/></button>
       <button type="button" class="cse-icon-btn" :disabled="index===segments.length-1" :aria-label="`下移第 ${index+1} 段`" title="下移段落" @click="moveSegment(index,1)"><ArrowDown :size="14"/></button>
       <button type="button" class="cse-icon-btn cse-icon-btn--danger" :aria-label="`移除第 ${index+1} 段`" title="移除段落" @click="removeSegment(index)"><Trash2 :size="14"/></button>
      </div>
     </header>
     <label class="cse-field">
      <span>段落编号</span>
      <input :value="readText(segment,'id')" maxlength="100" spellcheck="false" autocomplete="off" @input="setSegmentText(index,'id',inputValue($event))">
     </label>
     <label class="cse-field">
      <span>段落动作</span>
      <textarea :value="readText(segment,'action')" rows="2" @input="setSegmentText(index,'action',inputValue($event))"/>
     </label>
     <label class="cse-field">
      <span>转场</span>
      <input :value="readText(segment,'transition')" @input="setSegmentText(index,'transition',inputValue($event))">
     </label>
     <div class="cse-sub">
      <div class="cse-sub-head">
       <span class="cse-sub-title">台词</span>
       <button v-if="!segmentDialogueInvalid(segment)" type="button" class="cse-link" @click="addDialogue(index)"><Plus :size="13"/>添加台词</button>
      </div>
      <p v-if="segmentDialogueInvalid(segment)" class="cse-inline-warn">本段 dialogue 不是有效的对象数组，请用「完整编辑器」修正；分段表单不会覆盖原值。</p>
      <template v-else>
       <div v-for="(line,lineIndex) in segmentDialogue(segment)" :key="lineIndex" class="cse-dialogue">
        <div class="cse-dialogue-head">
         <span>第 {{lineIndex+1}} 句</span>
         <button type="button" class="cse-icon-btn cse-icon-btn--danger cse-icon-btn--sm" :aria-label="`移除第 ${index+1} 段第 ${lineIndex+1} 句台词`" title="移除这句台词" @click="removeDialogue(index,lineIndex)"><X :size="13"/></button>
        </div>
        <label class="cse-field">
         <span>说话人</span>
         <input :value="readText(line,'speaker')" maxlength="100" @input="setDialogueText(index,lineIndex,'speaker',inputValue($event))">
        </label>
        <label class="cse-field">
         <span>台词</span>
         <input :value="readText(line,'text')" @input="setDialogueText(index,lineIndex,'text',inputValue($event))">
        </label>
       </div>
       <p v-if="!segmentDialogue(segment).length" class="cse-empty-line">本段暂无台词条目，静默段可留空。</p>
      </template>
     </div>
    </article>
    <button type="button" class="cse-btn cse-btn--add" @click="addSegment"><Plus :size="14"/>新增段落</button>
   </div>

   <p v-if="issues.length" class="cse-issues" role="status">
    <span class="cse-issues-title">完成 N22 前待补齐（草稿可先保存）</span>
    <span v-for="(issue,index) in issues.slice(0,4)" :key="index" class="cse-issue">· {{issue}}</span>
    <span v-if="issues.length>4" class="cse-issue cse-issue--more">另有 {{issues.length-4}} 项，可在完整编辑器核对。</span>
   </p>
   <p v-else class="cse-ok"><CheckCircle2 :size="13"/>本地校验通过；保存草稿不会自动完成节点或拍板。</p>
   <p class="cse-footnote">未展示的顶层与段落字段、关联编号原样保留。</p>
  </template>

  <template v-else>
   <div v-if="draft.mode==='invalid'" class="cse-alert cse-alert--error" role="alert">
    <AlertCircle :size="15"/>
    <div>
     <p>{{draft.error}}</p>
     <p class="cse-alert-hint">原文未被改写，修正后可继续保存草稿。</p>
    </div>
   </div>
   <div class="cse-raw-head">
    <span class="cse-meta">{{rawHeadLabel}}</span>
    <div class="cse-raw-actions">
     <button v-if="draft.mode==='structured'" type="button" class="cse-btn cse-btn--ghost" @click="backToFriendly">返回分段编辑</button>
     <button v-else-if="draft.mode==='plain'&&!confirmReplace" type="button" class="cse-btn cse-btn--ghost" @click="confirmReplace=true">改用分段稿</button>
     <button v-else-if="draft.mode==='empty'" type="button" class="cse-btn cse-btn--ghost" @click="startStructured">新建分段稿</button>
    </div>
   </div>
   <div v-if="confirmReplace&&draft.mode==='plain'" class="cse-confirm" role="alert">
    <p>将用空白分段稿替换编辑区中的纯文本；只有点击「保存草稿」才会写入作品草稿。</p>
    <div class="cse-confirm-actions">
     <button type="button" class="cse-btn cse-btn--primary" @click="startStructured">确认改用分段稿</button>
     <button type="button" class="cse-btn cse-btn--ghost" @click="confirmReplace=false">取消</button>
    </div>
   </div>
   <label class="cse-field cse-field--raw" for="canvas-script-source-raw">剧本原文</label>
   <textarea id="canvas-script-source-raw" class="cse-textarea cse-textarea--code" :value="text" rows="12" :placeholder="rawPlaceholder" spellcheck="false" autocomplete="off" @input="setRaw"/>
   <p v-if="draft.mode==='plain'" class="cse-note">纯文本稿可直接保存为草稿；正式完成 N22 需整理为包含 segments、claims、sourceRefs、estimatedDurationMs 的分段 JSON。</p>
   <p v-else-if="draft.mode==='empty'" class="cse-note">空稿可直接输入纯文本，或新建结构化分段稿；确认改动后再点击「保存草稿」。</p>
   <p v-else-if="draft.mode==='structured'" class="cse-note">完整编辑器只改变编辑区文本；未知字段与关联编号会随 JSON 一并保留，保存草稿后生效。</p>
  </template>

  <p v-if="notice" class="cse-notice" role="status">{{notice}}</p>
 </div>
</template>

<style scoped>
.cse{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;color:var(--cs-ink,#f4f5f7);font-size:13px}
.cse-toolbar,.cse-raw-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.cse-raw-actions{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.cse-meta{font-size:12px;color:var(--cs-muted,#a4a9b6);font-variant-numeric:tabular-nums}
.cse-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 11px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s}
.cse-btn:hover:not(:disabled){background:#262a33;border-color:#454a56}
.cse-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:2px}
.cse-btn:disabled{opacity:.45;cursor:not-allowed}
.cse-btn--ghost{background:transparent}
.cse-btn--primary{border-color:transparent;background:var(--cs-mint,#62e6d1);color:var(--cs-mint-ink,#07231f);font-weight:700}
.cse-btn--primary:hover:not(:disabled){background:var(--cs-mint-strong,#7feee0);border-color:transparent}
.cse-btn--add{width:100%;border-style:dashed;background:transparent;color:var(--cs-muted,#a4a9b6);min-height:38px}
.cse-btn--add:hover:not(:disabled){color:var(--cs-mint,#62e6d1);border-color:rgba(98,230,209,.45);background:rgba(98,230,209,.06)}
.cse-root-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.cse-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.cse-field>span{font-size:11.5px;font-weight:600;line-height:1.4;color:var(--cs-muted,#a4a9b6)}
.cse-field--raw{font-size:12px;font-weight:600;color:var(--cs-muted,#a4a9b6);margin-bottom:-6px}
.cse input,.cse textarea,.cse select{width:100%;min-width:0;min-height:36px;padding:7px 10px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-input,#121419);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:13px;line-height:1.5;box-shadow:none;transition:border-color .15s,box-shadow .15s}
.cse textarea{resize:vertical;line-height:1.6}
.cse input::placeholder,.cse textarea::placeholder{color:#6f7583}
.cse input:hover,.cse textarea:hover,.cse select:hover{border-color:#454a56}
.cse input:focus,.cse textarea:focus,.cse select:focus{outline:none;border-color:var(--cs-mint,#62e6d1);box-shadow:0 0 0 3px rgba(98,230,209,.16)}
.cse-textarea--code{font-family:ui-monospace,'SFMono-Regular','Cascadia Mono','Microsoft YaHei',monospace;font-size:12.5px;line-height:1.65;tab-size:2}
.cse-segments{display:flex;flex-direction:column;gap:10px;min-width:0}
.cse-card{display:flex;flex-direction:column;gap:10px;min-width:0;padding:11px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:12px;background:rgba(255,255,255,.025)}
.cse-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.cse-card-index{font-size:12px;font-weight:650;color:var(--cs-purple,#b49bff);font-variant-numeric:tabular-nums}
.cse-icon-actions{display:flex;align-items:center;gap:4px}
.cse-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--cs-muted,#a4a9b6);cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.cse-icon-btn:hover:not(:disabled){background:#262a33;color:var(--cs-ink,#f4f5f7);border-color:var(--cs-line,#33363f)}
.cse-icon-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.cse-icon-btn:disabled{opacity:.32;cursor:not-allowed}
.cse-icon-btn--danger:hover:not(:disabled){background:rgba(255,120,105,.12);color:var(--cs-danger,#ff9c8f);border-color:rgba(255,140,125,.3)}
.cse-icon-btn--sm{width:26px;height:26px}
.cse-sub{display:flex;flex-direction:column;gap:7px;min-width:0;padding-top:9px;border-top:1px dashed var(--cs-line-soft,#2a2d36)}
.cse-sub-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.cse-sub-title{font-size:11.5px;font-weight:650;color:var(--cs-muted,#a4a9b6)}
.cse-link{display:inline-flex;align-items:center;gap:4px;min-height:28px;padding:2px 6px;border:0;border-radius:7px;background:transparent;color:var(--cs-mint,#62e6d1);font:inherit;font-size:11.5px;font-weight:600;cursor:pointer}
.cse-link:hover{background:rgba(98,230,209,.1)}
.cse-link:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.cse-dialogue{display:flex;flex-direction:column;gap:7px;min-width:0;padding:8px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:10px;background:rgba(0,0,0,.16)}
.cse-dialogue-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;color:var(--cs-dim,#7f8594)}
.cse-empty-line{margin:0;font-size:12px;color:var(--cs-dim,#7f8594);line-height:1.55}
.cse-inline-warn{margin:0;padding:7px 9px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:8px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:12px;line-height:1.55}
.cse-alert{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:9px 11px;border:1px solid var(--cs-danger-line,rgba(255,140,125,.36));border-radius:10px;background:var(--cs-danger-bg,rgba(255,120,105,.1));color:var(--cs-danger,#ff9c8f);font-size:12px;line-height:1.6}
.cse-alert>svg{flex:none;margin-top:2px}
.cse-alert p{margin:0;overflow-wrap:anywhere}
.cse-alert-hint{margin-top:3px!important;color:var(--cs-muted,#a4a9b6);font-size:11.5px}
.cse-confirm{display:flex;flex-direction:column;gap:8px;padding:10px 11px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:10px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:12px;line-height:1.6}
.cse-confirm p{margin:0}
.cse-confirm-actions{display:flex;flex-wrap:wrap;gap:7px}
.cse-empty{display:flex;flex-direction:column;align-items:flex-start;gap:9px;padding:14px;border:1px dashed var(--cs-line,#33363f);border-radius:12px;color:var(--cs-muted,#a4a9b6)}
.cse-empty p{margin:0;font-size:12.5px}
.cse-note{margin:0;font-size:11.5px;line-height:1.6;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.cse-issues{display:flex;flex-direction:column;gap:3px;margin:0;padding:9px 11px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:10px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
.cse-issues-title{font-weight:650}
.cse-issue--more{color:var(--cs-muted,#a4a9b6)}
.cse-ok{display:flex;align-items:center;gap:6px;margin:0;font-size:11.5px;line-height:1.5;color:var(--cs-mint,#62e6d1)}
.cse-ok svg{flex:none}
.cse-footnote{margin:0;font-size:11px;color:var(--cs-dim,#7f8594)}
.cse-notice{margin:0;padding:7px 10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-muted,#a4a9b6);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
@media(max-width:360px){
 .cse-root-grid{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:520px){
 .cse input,.cse textarea,.cse select{font-size:16px;min-height:40px}
 .cse-textarea--code{font-size:13px}
}
@media(prefers-reduced-motion:reduce){
 .cse-btn,.cse input,.cse textarea,.cse select,.cse-icon-btn{transition:none}
}
</style>
