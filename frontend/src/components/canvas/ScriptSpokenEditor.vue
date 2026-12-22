<script setup lang="ts">
import {computed,ref} from 'vue'
import {AlertCircle,CheckCircle2,Plus,X} from 'lucide-vue-next'
import {readText} from '../../lib/storyboard'
import {
 addSpokenToken,
 parseSpokenDraft,
 removeSpokenToken,
 serializeJsonDocument,
 spokenIssues,
 spokenTokens,
 updateSpokenToken,
 withSpokenScript,
 type SpokenToken,
} from '../../lib/canvas-script'

const props=defineProps<{text:string}>()
const emit=defineEmits<{(e:'update:text',value:string):void}>()
const draft=computed(()=>parseSpokenDraft(props.text))
const doc=computed(()=>draft.value.mode==='structured'?draft.value.document:null)
const tokens=computed(()=>draft.value.mode==='structured'?draft.value.tokens:[])
const issues=computed(()=>doc.value?spokenIssues(tokens.value,doc.value):[])
const plainTokens=computed(()=>spokenTokens(props.text))
const plainIssues=computed(()=>(draft.value.mode==='plain'||draft.value.mode==='empty')?spokenIssues(plainTokens.value):[])
const dialogueCount=computed(()=>tokens.value.filter(token=>token.kind==='dialogue').length)
const editingRaw=ref(false)
const notice=ref('')
const friendly=computed(()=>draft.value.mode==='structured'&&!editingRaw.value)
const rawHeadLabel=computed(()=>{
 if(draft.value.mode==='structured')return `完整编辑器 · ${dialogueCount.value} 句台词`
 if(draft.value.mode==='invalid')return '原文修正'
 if(draft.value.mode==='plain')return '纯文本台词稿'
 return '空稿'
})
const rawPlaceholder=computed(()=>draft.value.mode==='structured'?'在此编辑完整的 N23 JSON；spokenScript 以外的字段原样保留。':'按行写「说话人：台词正文」，可含集标题；也可以粘贴包含 spokenScript 的 JSON 稿…')
const renderedRows=computed(()=>tokens.value.map((token,index)=>({token,index})).filter(row=>row.token.kind!=='blank'))

function inputValue(event:Event){return (event.target as HTMLInputElement|HTMLTextAreaElement).value}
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
function backToFriendly(){
 editingRaw.value=false
 notice.value=''
}
function applyTokens(next:SpokenToken[]){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument(withSpokenScript(current,next)))
}
function setToken(index:number,key:'speaker'|'text',value:string){
 applyTokens(updateSpokenToken(tokens.value,index,{[key]:value}))
}
function addLine(){
 applyTokens(addSpokenToken(tokens.value))
 notice.value='已添加一句台词（草稿未保存），请填写说话人和台词正文。'
}
function removeLine(index:number){
 applyTokens(removeSpokenToken(tokens.value,index))
 notice.value=`已移除第 ${index+1} 行台词（草稿未保存）。`
}
function setNoDialogueReason(event:Event){
 const current=doc.value
 if(!current)return
 emitText(serializeJsonDocument({...current,noDialogueReason:inputValue(event)}))
}
</script>

<template>
 <div class="csp">
  <template v-if="friendly&&doc">
   <div class="csp-toolbar">
    <span class="csp-meta">{{dialogueCount}} 句台词 · 口语稿</span>
    <button type="button" class="csp-btn csp-btn--ghost" @click="beginRaw">完整编辑器</button>
   </div>

   <label class="csp-field">
    <span>无对白原因</span>
    <input :value="readText(doc,'noDialogueReason')" maxlength="2000" placeholder="全片无对白时填写原因" @input="setNoDialogueReason">
   </label>

   <div v-if="!renderedRows.length" class="csp-empty">
    <p>当前口语稿还没有台词行。</p>
    <button type="button" class="csp-btn csp-btn--primary" @click="addLine"><Plus :size="14"/>添加台词</button>
   </div>
   <template v-else>
    <div class="csp-lines">
     <template v-for="row in renderedRows" :key="row.index">
      <div v-if="row.token.kind==='dialogue'" class="csp-row">
       <div class="csp-row-head">
        <span>第 {{row.index+1}} 行</span>
        <button type="button" class="csp-icon-btn csp-icon-btn--danger" :aria-label="`移除第 ${row.index+1} 行台词`" title="移除这行台词" @click="removeLine(row.index)"><X :size="14"/></button>
       </div>
       <label class="csp-field">
        <span>说话人</span>
        <input :value="row.token.speaker??''" maxlength="100" @input="setToken(row.index,'speaker',inputValue($event))">
       </label>
       <label class="csp-field">
        <span>台词</span>
        <textarea :value="row.token.text??''" rows="2" @input="setToken(row.index,'text',inputValue($event))"/>
       </label>
      </div>
      <div v-else-if="row.token.kind==='heading'" class="csp-heading">{{row.token.raw}}</div>
      <p v-else class="csp-invalid">第 {{row.index+1}} 行不是「说话人：台词正文」，请到完整编辑器修正：{{row.token.raw}}</p>
     </template>
    </div>
    <button type="button" class="csp-btn csp-btn--add" @click="addLine"><Plus :size="14"/>添加台词</button>
   </template>

   <p v-if="issues.length" class="csp-issues" role="status">
    <span class="csp-issues-title">完成 N23 前待补齐（草稿可先保存）</span>
    <span v-for="(issue,index) in issues.slice(0,4)" :key="index" class="csp-issue">· {{issue}}</span>
    <span v-if="issues.length>4" class="csp-issue csp-issue--more">另有 {{issues.length-4}} 项，可在完整编辑器核对。</span>
   </p>
   <p v-else class="csp-ok"><CheckCircle2 :size="13"/>本地校验通过；保存草稿不会自动完成节点或拍板。</p>
   <p class="csp-footnote">发音表、试听引用、角色需求等字段原样保留，可在完整编辑器中维护。</p>
  </template>

  <template v-else>
   <div v-if="draft.mode==='invalid'" class="csp-alert csp-alert--error" role="alert">
    <AlertCircle :size="15"/>
    <div>
     <p>{{draft.error}}</p>
     <p class="csp-alert-hint">原文未被改写，修正后可继续保存草稿。</p>
    </div>
   </div>
   <div class="csp-raw-head">
    <span class="csp-meta">{{rawHeadLabel}}</span>
    <button v-if="draft.mode==='structured'" type="button" class="csp-btn csp-btn--ghost" @click="backToFriendly">返回台词编辑</button>
   </div>
   <label class="csp-field csp-field--raw" for="canvas-spoken-source-raw">台词原文</label>
   <textarea id="canvas-spoken-source-raw" class="csp-textarea csp-textarea--code" :value="text" rows="12" :placeholder="rawPlaceholder" spellcheck="false" autocomplete="off" @input="setRaw"/>
   <p v-if="draft.mode==='plain'" class="csp-note">每行写「说话人：台词正文」，可含集标题；纯文本可作为草稿保存，正式完成 N23 需使用包含 spokenScript 等字段的 JSON 稿。</p>
   <p v-else-if="draft.mode==='empty'" class="csp-note">可直接输入逐行台词，或粘贴包含 spokenScript 的 JSON 稿；确认改动后再点击「保存草稿」。</p>
   <p v-else-if="draft.mode==='structured'" class="csp-note">完整编辑器只改变编辑区文本；发音表、试听引用、角色需求等字段随 JSON 一并保留。</p>
   <p v-if="draft.mode==='plain'&&plainIssues.length" class="csp-issues" role="status">
    <span class="csp-issues-title">完成后待补齐（草稿可先保存）</span>
    <span v-for="(issue,index) in plainIssues.slice(0,4)" :key="index" class="csp-issue">· {{issue}}</span>
   </p>
  </template>

  <p v-if="notice" class="csp-notice" role="status">{{notice}}</p>
 </div>
</template>

<style scoped>
.csp{display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;color:var(--cs-ink,#f4f5f7);font-size:13px}
.csp-toolbar,.csp-raw-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.csp-meta{font-size:12px;color:var(--cs-muted,#a4a9b6);font-variant-numeric:tabular-nums}
.csp-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 11px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s}
.csp-btn:hover:not(:disabled){background:#262a33;border-color:#454a56}
.csp-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:2px}
.csp-btn:disabled{opacity:.45;cursor:not-allowed}
.csp-btn--ghost{background:transparent}
.csp-btn--primary{border-color:transparent;background:var(--cs-mint,#62e6d1);color:var(--cs-mint-ink,#07231f);font-weight:700}
.csp-btn--primary:hover:not(:disabled){background:var(--cs-mint-strong,#7feee0);border-color:transparent}
.csp-btn--add{width:100%;border-style:dashed;background:transparent;color:var(--cs-muted,#a4a9b6);min-height:38px}
.csp-btn--add:hover:not(:disabled){color:var(--cs-mint,#62e6d1);border-color:rgba(98,230,209,.45);background:rgba(98,230,209,.06)}
.csp-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.csp-field>span{font-size:11.5px;font-weight:600;line-height:1.4;color:var(--cs-muted,#a4a9b6)}
.csp-field--raw{font-size:12px;font-weight:600;color:var(--cs-muted,#a4a9b6);margin-bottom:-6px}
.csp input,.csp textarea,.csp select{width:100%;min-width:0;min-height:36px;padding:7px 10px;border:1px solid var(--cs-line,#33363f);border-radius:9px;background:var(--cs-input,#121419);color:var(--cs-ink,#f4f5f7);font:inherit;font-size:13px;line-height:1.5;box-shadow:none;transition:border-color .15s,box-shadow .15s}
.csp textarea{resize:vertical;line-height:1.6}
.csp input::placeholder,.csp textarea::placeholder{color:#6f7583}
.csp input:hover,.csp textarea:hover,.csp select:hover{border-color:#454a56}
.csp input:focus,.csp textarea:focus,.csp select:focus{outline:none;border-color:var(--cs-mint,#62e6d1);box-shadow:0 0 0 3px rgba(98,230,209,.16)}
.csp-textarea--code{font-family:ui-monospace,'SFMono-Regular','Cascadia Mono','Microsoft YaHei',monospace;font-size:12.5px;line-height:1.65;tab-size:2}
.csp-lines{display:flex;flex-direction:column;gap:8px;min-width:0}
.csp-row{display:flex;flex-direction:column;gap:8px;min-width:0;padding:10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:12px;background:rgba(255,255,255,.025)}
.csp-row-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;font-weight:600;color:var(--cs-purple,#b49bff);font-variant-numeric:tabular-nums}
.csp-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--cs-muted,#a4a9b6);cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.csp-icon-btn:hover:not(:disabled){background:#262a33;color:var(--cs-ink,#f4f5f7);border-color:var(--cs-line,#33363f)}
.csp-icon-btn:focus-visible{outline:2px solid var(--cs-mint,#62e6d1);outline-offset:1px}
.csp-icon-btn--danger:hover:not(:disabled){background:rgba(255,120,105,.12);color:var(--cs-danger,#ff9c8f);border-color:rgba(255,140,125,.3)}
.csp-heading{padding:7px 10px;border-left:2px solid rgba(180,155,255,.45);border-radius:6px;background:rgba(180,155,255,.07);color:var(--cs-purple,#b49bff);font-size:12px;font-weight:600;overflow-wrap:anywhere}
.csp-invalid{margin:0;padding:8px 10px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:9px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.csp-empty{display:flex;flex-direction:column;align-items:flex-start;gap:9px;padding:14px;border:1px dashed var(--cs-line,#33363f);border-radius:12px;color:var(--cs-muted,#a4a9b6)}
.csp-empty p{margin:0;font-size:12.5px}
.csp-alert{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:9px 11px;border:1px solid var(--cs-danger-line,rgba(255,140,125,.36));border-radius:10px;background:var(--cs-danger-bg,rgba(255,120,105,.1));color:var(--cs-danger,#ff9c8f);font-size:12px;line-height:1.6}
.csp-alert>svg{flex:none;margin-top:2px}
.csp-alert p{margin:0;overflow-wrap:anywhere}
.csp-alert-hint{margin-top:3px!important;color:var(--cs-muted,#a4a9b6);font-size:11.5px}
.csp-note{margin:0;font-size:11.5px;line-height:1.6;color:var(--cs-dim,#7f8594);overflow-wrap:anywhere}
.csp-issues{display:flex;flex-direction:column;gap:3px;margin:0;padding:9px 11px;border:1px solid var(--cs-warn-line,rgba(243,199,122,.3));border-radius:10px;background:var(--cs-warn-bg,rgba(243,199,122,.09));color:var(--cs-warn,#f3c77a);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
.csp-issues-title{font-weight:650}
.csp-issue--more{color:var(--cs-muted,#a4a9b6)}
.csp-ok{display:flex;align-items:center;gap:6px;margin:0;font-size:11.5px;line-height:1.5;color:var(--cs-mint,#62e6d1)}
.csp-ok svg{flex:none}
.csp-footnote{margin:0;font-size:11px;color:var(--cs-dim,#7f8594);line-height:1.5}
.csp-notice{margin:0;padding:7px 10px;border:1px solid var(--cs-line-soft,#2a2d36);border-radius:9px;background:var(--cs-elev,#20232b);color:var(--cs-muted,#a4a9b6);font-size:11.5px;line-height:1.55;overflow-wrap:anywhere}
@media(max-width:520px){
 .csp input,.csp textarea,.csp select{font-size:16px;min-height:40px}
 .csp-textarea--code{font-size:13px}
}
@media(prefers-reduced-motion:reduce){
 .csp-btn,.csp input,.csp textarea,.csp select,.csp-icon-btn{transition:none}
}
</style>
