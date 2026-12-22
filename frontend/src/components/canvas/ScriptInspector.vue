<script setup lang="ts">
import {computed,onBeforeUnmount,ref,watch} from 'vue'
import {AlertCircle,CheckCircle2,Info,Save} from 'lucide-vue-next'
import {useWorkbench} from '../../stores/workbench'
import {statusNames,type Project} from '../../lib/domain'
import type {CanvasItem} from '../../lib/creative-canvas'
import {draftSaveImpact,nodeEditingText,spokenHintsFromText} from '../../lib/canvas-script'
import ScriptSourceEditor from './ScriptSourceEditor.vue'
import ScriptSpokenEditor from './ScriptSpokenEditor.vue'
import ScriptStoryboardEditor from './ScriptStoryboardEditor.vue'
import ScriptShotEditor from './ScriptShotEditor.vue'

const props=defineProps<{project:Project;item:CanvasItem}>()
const emit=defineEmits<{(e:'dirty',value:boolean):void;(e:'select',id:string):void}>()
const store=useWorkbench()
const nodeId=computed(()=>props.item.kind==='script'?'N22':props.item.kind==='spoken'?'N23':props.item.kind==='storyboard'||props.item.kind==='shot'?'N24':'')
const supported=computed(()=>!!nodeId.value)
const node=computed(()=>nodeId.value?props.project.nodes[nodeId.value]:undefined)
const initialDraft=nodeEditingText(node.value)
const draftText=ref(initialDraft)
const baseDraft=ref(initialDraft)
const conflictDraft=ref<string|null>(null)
const saving=ref(false)
const saveError=ref('')
const saveNotice=ref('')
const isDirty=computed(()=>draftText.value!==baseDraft.value)
const conflict=computed(()=>conflictDraft.value!==null)
const status=computed(()=>node.value?.status??'NOT_STARTED')
const statusLabel=computed(()=>statusNames[status.value]??status.value)
const statusTone=computed(()=>status.value==='COMPLETED'?'ok':status.value==='NEEDS_REVALIDATION'?'warn':status.value==='DRAFT'?'draft':status.value==='SKIPPED'?'muted':'')
const nodeName=computed(()=>store.catalog.nodes.find(item=>item.id===nodeId.value)?.name??({N22:'写完整脚本',N23:'口语化与试读',N24:'写分镜与素材清单'} as Record<string,string>)[nodeId.value]??'')
const dialogueHints=computed(()=>spokenHintsFromText(props.project.nodes.N23?.output??''))
const completed=computed(()=>status.value==='COMPLETED')
const needsRevalidation=computed(()=>status.value==='NEEDS_REVALIDATION')
const hasOutput=computed(()=>typeof node.value?.output==='string'&&node.value.output.trim()!=='')
const draftDiffersOutput=computed(()=>{
 if(!hasOutput.value)return false
 const draft=node.value?.draft??''
 return draft.trim()!==''&&draft!==node.value?.output
})
const saveStateText=computed(()=>saving.value?'正在保存草稿…':isDirty.value?'有未保存的修改':saveError.value?'保存失败，待重试':hasOutput.value||nodeEditingText(node.value)?'草稿已保存':'尚未填写内容')

watch(isDirty,value=>emit('dirty',value),{immediate:true})
onBeforeUnmount(()=>emit('dirty',false))

function updateText(value:string){
 draftText.value=value
 saveNotice.value=''
}

function adoptServer(server:string,notice:string){
 baseDraft.value=server
 draftText.value=server
 conflictDraft.value=null
 saveError.value=''
 saveNotice.value=notice
}

// 外部（其它操作或同步）更新节点草稿时：未修改则静默同步；有未保存修改则标出冲突，避免旧内容覆盖新数据。
// 与画布卡片一致：草稿为空时展示正式产物，不因此自动写入或标脏。
watch(()=>nodeEditingText(node.value),server=>{
 if(server===baseDraft.value)return
 if(server===draftText.value){
  baseDraft.value=server
  conflictDraft.value=null
  return
 }
 if(!isDirty.value){
  adoptServer(server,'已同步最新草稿。')
  return
 }
 conflictDraft.value=server
})

function adoptLatest(){
 if(conflictDraft.value===null)return
 adoptServer(conflictDraft.value,'已载入最新草稿，本地未保存的修改已放弃。')
}

async function saveDraft(force=false){
 if(saving.value||!supported.value)return
 if(conflictDraft.value!==null&&!force){
  saveNotice.value='数据库中的草稿已更新，请先载入最新草稿，或以当前内容覆盖保存。'
  return
 }
 if(!isDirty.value){
  saveNotice.value='当前没有未保存的修改。'
  return
 }
 const projectId=props.project.id,key=nodeId.value,content=draftText.value
 const impact=draftSaveImpact(node.value?.status,node.value?.output,content)
 saving.value=true
 saveError.value=''
 saveNotice.value=''
 try{
  const ok=await store.command({type:'SAVE_NODE',payload:{projectId,nodeId:key,text:content,complete:false}},impact.toast)
  if(ok){
   if(props.project.id===projectId&&nodeId.value===key){
    baseDraft.value=content
    conflictDraft.value=null
    saveNotice.value=impact.detail
   }
  }else{
   saveError.value=store.noticeKind==='error'&&store.notice?store.notice:'草稿保存失败，请检查远端数据库连接后重试。'
  }
 }catch(error){
  saveError.value=error instanceof Error&&error.message?error.message:'草稿保存失败，请重试。'
 }finally{
  saving.value=false
 }
}

function forwardSelect(id:string){emit('select',id)}
</script>

<template>
 <section class="canvas-script-inspector" :aria-label="item.title?item.title+' 编辑':nodeName+' 编辑'">
  <header class="csi-meta">
   <span class="csi-node">{{nodeId||item.kind}}</span>
   <span class="csi-node-name">{{item.kind==='shot'?'镜头编辑':nodeName}}</span>
   <span class="csi-status" :class="statusTone">{{statusLabel}}</span>
   <span v-if="isDirty" class="csi-unsaved">未保存修改</span>
  </header>

  <div v-if="!supported" class="csi-alert csi-alert--error" role="alert">
   <AlertCircle :size="15"/>
   <p>当前卡片不在剧本侧栏的处理范围内。</p>
  </div>

  <template v-else>
   <div v-if="completed" class="csi-callout" :class="{'csi-callout--warn':isDirty}">
    <Info :size="14"/>
    <p v-if="isDirty">本节点已完成。保存这份草稿后，本节点及关联下游（含 G03 制作方案目标）会转为需复查，正式产物保留上一版。</p>
    <p v-else>本节点已完成。修改并保存草稿会触发复查；不会自动改写正式产物或拍板。</p>
   </div>
   <div v-else-if="needsRevalidation" class="csi-callout csi-callout--warn">
    <Info :size="14"/>
    <p>本节点为需复查：正式产物仍是上一版，当前编辑基于草稿。请核对后回原工作台重新确认完成。</p>
   </div>
   <div v-else-if="hasOutput&&draftDiffersOutput" class="csi-callout">
    <Info :size="14"/>
    <p>正式产物与当前草稿不同；保存草稿不会改写正式产物。</p>
   </div>
   <div v-else-if="status==='SKIPPED'" class="csi-callout">
    <Info :size="14"/>
    <p>本节点已标记为不适用；保存草稿不会改变该状态。</p>
   </div>

   <ScriptSourceEditor v-if="item.kind==='script'" :text="draftText" @update:text="updateText"/>
   <ScriptSpokenEditor v-else-if="item.kind==='spoken'" :text="draftText" @update:text="updateText"/>
   <ScriptStoryboardEditor v-else-if="item.kind==='storyboard'" :text="draftText" :project="project" :hints="dialogueHints" @update:text="updateText" @select="forwardSelect"/>
   <ScriptShotEditor v-else-if="item.kind==='shot'" :text="draftText" :project="project" :ref-id="item.refId" :hints="dialogueHints" @update:text="updateText" @select="forwardSelect"/>

   <div class="csi-footer">
    <div v-if="conflict" class="csi-alert csi-alert--warn" role="alert">
     <AlertCircle :size="15"/>
     <div class="csi-alert-body">
      <p>数据库中的草稿已更新。当前编辑基于旧版本，直接保存会覆盖新内容。</p>
      <div class="csi-alert-actions">
       <button type="button" class="csi-btn csi-btn--ghost" :disabled="saving" @click="adoptLatest">载入最新草稿</button>
       <button type="button" class="csi-btn csi-btn--warn" :disabled="saving" @click="saveDraft(true)">以当前内容覆盖保存</button>
      </div>
     </div>
    </div>
    <div v-if="saveError" class="csi-alert csi-alert--error" role="alert">
     <AlertCircle :size="15"/>
     <div class="csi-alert-body">
      <p>{{saveError}}</p>
      <p class="csi-alert-hint">修改仍保留在编辑区，可直接重试「保存草稿」。</p>
     </div>
    </div>
    <div v-if="saveNotice" class="csi-alert csi-alert--ok" role="status">
     <CheckCircle2 :size="15"/>
     <p>{{saveNotice}}</p>
    </div>
    <div class="csi-savebar">
     <span class="csi-save-state" :class="{dirty:isDirty,error:!!saveError}" role="status">{{saveStateText}}</span>
     <button type="button" class="csi-btn csi-btn--primary" :disabled="saving||!isDirty||conflict" @click="saveDraft(false)">
      <Save :size="15"/>{{saving?'保存中…':'保存草稿'}}
     </button>
    </div>
   </div>
  </template>
 </section>
</template>

<style scoped>
.canvas-script-inspector{
 --cs-panel:#1b1d23;
 --cs-input:#121419;
 --cs-elev:#20232b;
 --cs-line:#33363f;
 --cs-line-soft:#2a2d36;
 --cs-ink:#f4f5f7;
 --cs-muted:#a4a9b6;
 --cs-dim:#7f8594;
 --cs-mint:#62e6d1;
 --cs-mint-strong:#7feee0;
 --cs-mint-ink:#07231f;
 --cs-purple:#b49bff;
 --cs-danger:#ff9c8f;
 --cs-danger-bg:rgba(255,120,105,.1);
 --cs-danger-line:rgba(255,140,125,.36);
 --cs-warn:#f3c77a;
 --cs-warn-bg:rgba(243,199,122,.09);
 --cs-warn-line:rgba(243,199,122,.3);
 --cs-ok-bg:rgba(98,230,209,.09);
 --cs-ok-line:rgba(98,230,209,.28);
 display:flex;
 flex-direction:column;
 gap:12px;
 min-width:0;
 max-width:100%;
 color:var(--cs-ink);
 font-family:system-ui,-apple-system,'PingFang SC','Microsoft YaHei','Noto Sans CJK SC',sans-serif;
 font-size:13px;
 line-height:1.5;
}
.csi-meta{display:flex;align-items:center;flex-wrap:wrap;gap:7px;min-width:0}
.csi-node{display:inline-flex;align-items:center;height:22px;padding:0 7px;border:1px solid rgba(180,155,255,.35);border-radius:7px;background:rgba(180,155,255,.12);color:var(--cs-purple);font-size:11.5px;font-weight:650;letter-spacing:.02em;font-variant-numeric:tabular-nums}
.csi-node-name{min-width:0;font-size:12.5px;font-weight:600;color:var(--cs-ink);overflow-wrap:anywhere}
.csi-status{display:inline-flex;align-items:center;height:22px;padding:0 8px;border:1px solid var(--cs-line);border-radius:999px;color:var(--cs-muted);font-size:11.5px;font-weight:600;white-space:nowrap}
.csi-status.ok{border-color:rgba(98,230,209,.35);background:rgba(98,230,209,.1);color:var(--cs-mint)}
.csi-status.warn{border-color:var(--cs-warn-line);background:var(--cs-warn-bg);color:var(--cs-warn)}
.csi-status.draft{border-color:rgba(180,155,255,.35);background:rgba(180,155,255,.1);color:var(--cs-purple)}
.csi-unsaved{margin-left:auto;display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;background:rgba(243,199,122,.12);color:var(--cs-warn);font-size:11.5px;font-weight:600;white-space:nowrap}
.csi-callout,.csi-alert{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:9px 11px;border:1px solid var(--cs-line-soft);border-radius:10px;background:var(--cs-elev);color:var(--cs-muted);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.csi-callout>svg,.csi-alert>svg{flex:none;margin-top:2px}
.csi-callout p,.csi-alert p{margin:0}
.csi-callout--warn{border-color:var(--cs-warn-line);background:var(--cs-warn-bg);color:var(--cs-warn)}
.csi-alert--warn{border-color:var(--cs-warn-line);background:var(--cs-warn-bg);color:var(--cs-warn)}
.csi-alert--error{border-color:var(--cs-danger-line);background:var(--cs-danger-bg);color:var(--cs-danger)}
.csi-alert--ok{border-color:var(--cs-ok-line);background:var(--cs-ok-bg);color:var(--cs-mint)}
.csi-alert-body{display:flex;flex-direction:column;gap:7px;min-width:0;flex:1}
.csi-alert-hint{color:var(--cs-muted);font-size:11.5px}
.csi-alert-actions{display:flex;flex-wrap:wrap;gap:7px}
.csi-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 11px;border:1px solid var(--cs-line);border-radius:9px;background:var(--cs-elev);color:var(--cs-ink);font:inherit;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s,color .15s,opacity .15s}
.csi-btn:hover:not(:disabled){border-color:#454a56;background:#262a33}
.csi-btn:focus-visible{outline:2px solid var(--cs-mint);outline-offset:2px}
.csi-btn:disabled{opacity:.45;cursor:not-allowed}
.csi-btn--ghost{background:transparent;color:var(--cs-ink)}
.csi-btn--warn{border-color:var(--cs-warn-line);background:rgba(243,199,122,.14);color:var(--cs-warn)}
.csi-btn--warn:hover:not(:disabled){background:rgba(243,199,122,.2);border-color:var(--cs-warn)}
.csi-btn--primary{min-height:40px;padding:0 16px;border-color:transparent;background:var(--cs-mint);color:var(--cs-mint-ink);font-size:13px;font-weight:700}
.csi-btn--primary:hover:not(:disabled){background:var(--cs-mint-strong);border-color:transparent}
.csi-btn--primary:disabled{background:rgba(98,230,209,.35);color:rgba(7,35,31,.75);opacity:.7}
.csi-footer{position:sticky;bottom:0;z-index:3;display:flex;flex-direction:column;gap:8px;min-width:0;margin:2px -14px 0;padding:10px 14px 0;border-top:1px solid var(--cs-line-soft);background:var(--cs-panel,#1b1d23);box-shadow:0 36px 0 0 var(--cs-panel,#1b1d23)}
.csi-savebar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;min-width:0}
.csi-save-state{min-width:0;font-size:12px;line-height:1.45;color:var(--cs-muted);overflow-wrap:anywhere}
.csi-save-state.dirty{color:var(--cs-warn)}
.csi-save-state.error{color:var(--cs-danger)}
@media(max-width:380px){
 .csi-savebar .csi-btn--primary{flex:1 1 100%}
}
@media(max-width:720px){
 .csi-footer{margin-left:-12px;margin-right:-12px;padding-left:12px;padding-right:12px;box-shadow:0 40px 0 0 var(--cs-panel,#1b1d23)}
}
@media(prefers-reduced-motion:reduce){
 .csi-btn{transition:none}
}
</style>
