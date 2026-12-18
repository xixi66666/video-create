<script setup lang="ts">
import {computed,nextTick,onMounted,onUnmounted,reactive,ref} from 'vue'
import {onBeforeRouteLeave,useRouter} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import Dialog from './Dialog.vue'
import Icon from './Icon.vue'
import FlowPalette from './FlowPalette.vue'
import FlowCanvas from './FlowCanvas.vue'
import FlowInspector from './FlowInspector.vue'
import {TEMPLATE_OPTIONS,addDependency,addStep,cloneFlow,cloneDraft,componentMap,removeDependency,removeStep,updateStep,moveStepTo,type FlowPoint} from '../lib/flow-editor'
import {validateWorkflow} from '../lib/workflows'
import type {WorkflowComponent,WorkflowDefinition,WorkflowStep} from '../lib/workflows'

const props=defineProps<{initial:WorkflowDefinition;components:WorkflowComponent[];models:{id:string;name:string}[];agents:{id:string;name:string}[];nodeDefaultAgents?:Record<string,string>;saving?:boolean}>()
const emit=defineEmits<{save:[flow:WorkflowDefinition];cancel:[];dirty:[dirty:boolean]}>()
const store=useWorkbench()
const router=useRouter()
const flow=reactive<WorkflowDefinition>(cloneFlow(props.initial))
const original=ref(JSON.stringify(props.initial))
const selectedId=ref<string|null>(null)
const canvas=ref<InstanceType<typeof FlowCanvas>|null>(null)
const errors=ref<string[]>([])
const removeTarget=ref<WorkflowStep|null>(null)
const leaveOpen=ref(false)
let allowLeave=false
let pendingRoute:string|null=null
const byComponent=computed(()=>componentMap(props.components))
const templateName=computed(()=>TEMPLATE_OPTIONS.find(t=>t.id===flow.baseTemplate)?.name??flow.baseTemplate)
const selectedStep=computed(()=>flow.steps.find(s=>s.id===selectedId.value)??null)
const selectedComponent=computed(()=>selectedStep.value?byComponent.value[selectedStep.value.componentId]:undefined)
const dirty=computed(()=>JSON.stringify(flow)!==original.value)
const nextVersion=computed(()=>flow.version===0?1:flow.version+1)
const isNew=computed(()=>flow.version===0)
const usedIds=computed(()=>flow.steps.map(s=>s.componentId))
function mark(){if(dirty.value)emit('dirty',true);errors.value=[]}
function applyPatch(patch:Partial<WorkflowStep>){if(!selectedStep.value||props.saving)return;const next=updateStep(flow.steps,selectedStep.value.id,patch);flow.steps.splice(0,flow.steps.length,...next);mark()}
function handleMove(id:string,x:number,y:number){if(props.saving)return;const next=moveStepTo(flow.steps,id,x,y);flow.steps.splice(0,flow.steps.length,...next);mark()}
function handleDrop(componentId:string,x:number,y:number){if(props.saving)return;const component=byComponent.value[componentId];if(!component)return;if(flow.steps.length>=60){store.toast('一个流程最多 60 个步骤','error');return}const result=addStep(flow as WorkflowDefinition,props.components,component,{x,y} as FlowPoint);flow.steps.splice(0,flow.steps.length,...result.flow.steps);selectedId.value=result.step.id;mark();store.toast(`已添加步骤「${result.step.name}」`);nextTick(()=>canvas.value?.revealStep(result.step.id))}
function addComponent(componentId:string){if(props.saving)return;const component=byComponent.value[componentId];if(!component)return;if(canvas.value?.addAtCenter)canvas.value.addAtCenter(componentId);else handleDrop(componentId,120,120)}
function locateStep(id:string){if(props.saving)return;if(!id){selectedId.value=null;return}selectedId.value=id;nextTick(()=>canvas.value?.focusStep(id))}
function handleConnect(from:string,to:string){if(props.saving)return;const result=addDependency(flow.steps,props.components,from,to);if(!result.ok){store.toast(result.error??'无法添加这条依赖','error');return}flow.steps.splice(0,flow.steps.length,...result.steps);mark();const fromStep=flow.steps.find(s=>s.id===from),toStep=flow.steps.find(s=>s.id===to);store.toast(`已添加依赖：${fromStep?.name} → ${toStep?.name}`)}
function connectUpstream(from:string){if(selectedStep.value)handleConnect(from,selectedStep.value.id)}
function handleDisconnect(from:string,to:string){if(props.saving)return;const next=removeDependency(flow.steps,from,to);flow.steps.splice(0,flow.steps.length,...next);mark();store.toast('已移除依赖')}
function askRemove(){if(selectedStep.value&&!props.saving)removeTarget.value=selectedStep.value}
function confirmRemove(){if(!removeTarget.value||props.saving)return;const name=removeTarget.value.name;const next=removeStep(flow.steps,removeTarget.value.id);flow.steps.splice(0,flow.steps.length,...next);removeTarget.value=null;selectedId.value=null;mark();store.toast(`已移除步骤「${name}」，相关依赖已清理`)}
function collectErrors(){const candidate={...cloneDraft(flow),version:flow.version===0?1:flow.version};return validateWorkflow(candidate)}
function save(){if(props.saving)return;const found=collectErrors();errors.value=found;if(found.length){store.toast('流程还有问题需要修正，请按提示调整','error');return}emit('save',cloneDraft(flow))}
function requestLeave(){if(props.saving)return;pendingRoute=null;if(!dirty.value){allowLeave=true;emit('cancel');return}leaveOpen.value=true}
function closeLeavePrompt(){leaveOpen.value=false;pendingRoute=null}
function confirmLeave(){if(props.saving)return;leaveOpen.value=false;const target=pendingRoute;pendingRoute=null;allowLeave=true;emit('cancel');if(target)router.push(target)}
function beforeUnload(e:BeforeUnloadEvent){if(!dirty.value)return;e.preventDefault();e.returnValue=''}
onBeforeRouteLeave(to=>{if(allowLeave||!dirty.value)return true;pendingRoute=to.fullPath;leaveOpen.value=true;return false})
onMounted(()=>{window.addEventListener('beforeunload',beforeUnload)})
onUnmounted(()=>{window.removeEventListener('beforeunload',beforeUnload)})
</script>
<template>
 <div class="flow-editor">
  <header class="flow-editor-head">
   <div class="editor-head-top">
    <div class="editor-head-left">
     <button type="button" class="btn editor-back" :disabled="saving" @click="requestLeave"><Icon name="ArrowLeft" :size="14"/>返回工作流中心</button>
     <span class="badge neutral editor-version">{{isNew?'新流程':`从 v${flow.version} 另存`}} → v{{nextVersion}}</span>
    </div>
    <div class="editor-head-right">
     <span class="editor-save-state" :class="{dirty}">{{saving?'保存中…':dirty?'有未保存的更改':'已保存'}}</span>
     <button type="button" class="btn" :disabled="saving" @click="requestLeave">取消</button>
     <button type="button" class="btn primary" :disabled="saving" @click="save"><Icon name="Save" :size="15"/>{{saving?'保存中…':'保存版本'}}</button>
    </div>
   </div>
   <label class="flow-name-field"><span>流程名称<span class="required">*</span></span><input v-model="flow.name" :disabled="saving" maxlength="80" placeholder="给这套工作流起个名字" :aria-invalid="flow.name.trim().length===0" @input="mark"></label>
  </header>
  <div class="editor-meta-row">
   <label class="editor-template">路线模板
    <select v-model="flow.baseTemplate" :disabled="saving" @change="mark"><option v-for="t in TEMPLATE_OPTIONS" :key="t.id" :value="t.id">{{t.name}}</option></select>
   </label>
   <label class="editor-description">流程说明<input v-model="flow.description" :disabled="saving" maxlength="500" placeholder="这套流程适合什么作品、怎么使用（可选）" @input="mark"></label>
   <span class="editor-meta-note">{{templateName}} · {{flow.steps.length}} / 60 步</span>
  </div>
  <div v-if="errors.length" class="editor-errors" role="alert">
   <div class="editor-errors-head"><Icon name="AlertCircle" :size="16"/><b>保存前需要修正以下问题（{{errors.length}}）</b><button type="button" class="icon-btn" aria-label="收起问题列表" @click="errors=[]"><Icon name="X" :size="14"/></button></div>
   <ul><li v-for="e in errors" :key="e">{{e}}</li></ul>
  </div>
  <div class="editor-grid">
   <FlowPalette :components="components" :used-component-ids="usedIds" :disabled="saving" @add="addComponent"/>
   <div class="editor-canvas-col">
    <div v-if="flow.steps.length" class="canvas-quickbar">
     <label>定位步骤
      <select :value="selectedId??''" :disabled="saving" @change="locateStep(($event.target as HTMLSelectElement).value)">
       <option value="">选择步骤放大定位…</option>
       <option v-for="step in flow.steps" :key="step.id" :value="step.id">{{step.name}}</option>
      </select>
     </label>
     <span class="quickbar-hint">选中步骤后会放大到可读大小</span>
    </div>
    <FlowCanvas ref="canvas" :components="components" :steps="flow.steps" :selected-id="selectedId" :height="620" :disabled="saving" @select="selectedId=$event" @move="handleMove" @drop="handleDrop" @connect="handleConnect" @disconnect="handleDisconnect" @delete="askRemove"/>
    <p class="editor-shortcuts">拖动步骤或使用方向键调整位置；点击连线或右侧列表管理依赖。</p>
   </div>
   <FlowInspector :step="selectedStep" :component="selectedComponent" :flow="flow" :components="components" :steps="flow.steps" :models="models" :agents="agents" :node-default-agents="nodeDefaultAgents" :disabled="saving" @update="applyPatch" @remove="askRemove" @connect="connectUpstream" @disconnect="from=>selectedStep&&handleDisconnect(from,selectedStep.id)" @clear="selectedId=null"/>
  </div>
  <Dialog :open="!!removeTarget" title="移除这个步骤？" @close="removeTarget=null">
   <p>「{{removeTarget?.name}}」将从当前草稿移除，指向它的上游依赖会一并清理。保存前不会写入版本历史。</p>
   <div class="dialog-actions"><button type="button" class="btn" @click="removeTarget=null">保留步骤</button><button type="button" class="btn primary" :disabled="saving" @click="confirmRemove">移除步骤</button></div>
  </Dialog>
  <Dialog :open="leaveOpen" title="还有未保存的更改" @close="closeLeavePrompt">
   <p>当前草稿尚未保存为版本。离开后本次修改会丢失，已保存的历史版本不受影响。</p>
   <div class="dialog-actions"><button type="button" class="btn" @click="closeLeavePrompt">继续编辑</button><button type="button" class="btn danger-text" :disabled="saving" @click="confirmLeave">放弃更改并离开</button></div>
  </Dialog>
 </div>
</template>
<style scoped>
.flow-editor{display:flex;flex-direction:column;gap:12px;width:100%;max-width:none;margin:0;padding:0;min-width:0}
.flow-editor-head{display:flex;flex-direction:column;gap:11px;min-width:0}
.editor-head-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;min-width:0}
.editor-head-left{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.editor-back{min-height:38px;font-size:12px}
.editor-version{flex-shrink:0}
.editor-head-right{display:flex;align-items:center;gap:8px;flex-shrink:0;flex-wrap:wrap}
.editor-save-state{font-size:11px;color:#7f8699;margin-right:2px}
.editor-save-state.dirty{color:#9a7438}
.editor-head-right .btn{min-height:38px;font-size:12px;padding:8px 14px}
.editor-head-right .btn.primary{min-width:116px}
.flow-name-field{display:flex;flex-direction:column;gap:6px;font-size:11px;color:#6d7489;width:100%;min-width:0}
.flow-name-field input{width:100%;font-size:16px;font-weight:600;color:#232838;min-height:42px;padding:8px 12px;border-radius:9px}
.editor-meta-row{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap;background:#fff;border:1px solid var(--line);border-radius:10px;padding:12px 14px;min-width:0}
.editor-template{font-size:11px;color:#737a8e;display:flex;align-items:center;gap:8px;white-space:nowrap}
.editor-template select{font-size:12px;min-height:36px;padding:6px 24px 6px 9px;border-radius:7px;width:auto}
.editor-description{font-size:11px;color:#737a8e;display:flex;align-items:center;gap:8px;flex:1;min-width:220px}
.editor-description input{font-size:12px;min-height:36px;padding:6px 9px;border-radius:7px;min-width:0}
.editor-meta-note{font-size:11px;color:#8d94a8;margin-left:auto;white-space:nowrap}
.editor-errors{background:#fdf6f4;border:1px solid #ecd8d3;border-radius:10px;padding:11px 14px;color:#8c4f46}
.editor-errors-head{display:flex;align-items:center;gap:7px;font-size:12px}
.editor-errors-head .icon-btn{margin-left:auto;width:26px;height:26px}
.editor-errors ul{margin:7px 0 0;padding-left:20px;font-size:11px;line-height:1.8;max-height:120px;overflow:auto}
.editor-grid{position:relative;display:grid;grid-template-columns:224px minmax(0,1fr) 300px;gap:12px;align-items:start;min-width:0}
.editor-canvas-col{grid-column:2 / 3;grid-row:1 / 2;min-width:0;display:flex;flex-direction:column;gap:8px}
.editor-grid :deep(.flow-palette){position:absolute;inset:0;grid-column:1 / 2;grid-row:1 / 2;height:auto;min-height:0}
.editor-grid :deep(.flow-inspector){position:absolute;inset:0;grid-column:3 / 4;grid-row:1 / 2;height:auto;min-height:0}
.canvas-quickbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:#fff;border:1px solid var(--line);border-radius:10px;padding:8px 11px;min-width:0}
.canvas-quickbar label{display:flex;align-items:center;gap:8px;font-size:11px;color:#656d85;font-weight:550;flex:1;min-width:0}
.canvas-quickbar select{flex:1;min-width:0;font-size:12px;min-height:34px;padding:5px 9px;border-radius:7px}
.quickbar-hint{font-size:11px;color:#8a90a2;white-space:nowrap}
.editor-shortcuts{font-size:11px;color:#8a90a2;line-height:1.7;margin:0;padding:0 4px}
.flow-editor :deep(.btn.danger-text){color:#a85b55;border-color:#ead8d5}
@media(max-width:1240px){.editor-grid{grid-template-columns:200px minmax(0,1fr) 270px}}
@media(max-width:1020px){
 .editor-grid{grid-template-columns:1fr}
 .editor-canvas-col{grid-column:auto;grid-row:auto}
 .editor-grid :deep(.flow-palette),.editor-grid :deep(.flow-inspector){position:static;inset:auto;grid-column:auto;grid-row:auto;height:auto}
 .editor-grid>:nth-child(1){order:1}
 .editor-grid>:nth-child(2){order:2}
 .editor-grid>:nth-child(3){order:3}
 .editor-meta-note{margin-left:0;white-space:normal}
}
@media(max-width:700px){
 .flow-editor{gap:11px}
 .editor-head-top{align-items:flex-start;gap:10px}
 .editor-head-left{width:100%;justify-content:space-between}
 .editor-head-right{width:100%;justify-content:flex-end}
 .editor-save-state{margin-right:auto}
 .editor-head-right .btn{min-height:42px;font-size:13px;padding:8px 15px;flex:1}
 .editor-head-right .btn.primary{min-width:0;flex:1.3}
 .editor-back{min-height:42px;font-size:12px}
 .flow-name-field{font-size:12px}
 .flow-name-field input{font-size:16px;min-height:46px;padding:9px 12px}
 .editor-meta-row{padding:11px 12px;gap:11px;align-items:stretch}
 .editor-template{width:100%}
 .editor-template select{flex:1;min-height:40px;font-size:13px}
 .editor-description{min-width:0;width:100%;align-items:flex-start;flex-direction:column;gap:6px;font-size:12px}
 .editor-description input{width:100%;min-height:40px;font-size:13px}
 .editor-meta-note{font-size:11px}
 .canvas-quickbar{padding:9px 10px;gap:7px}
 .canvas-quickbar label{width:100%;flex-direction:column;align-items:stretch;gap:6px;font-size:12px}
 .canvas-quickbar select{width:100%;min-height:42px;font-size:13px}
 .quickbar-hint{font-size:11px;white-space:normal}
 .editor-shortcuts{font-size:11px}
 .editor-errors-head{font-size:12px}
 .editor-errors ul{font-size:11px}
}
</style>
