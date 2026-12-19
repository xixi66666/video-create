<script setup lang="ts">
import {computed,nextTick,ref} from 'vue'
import Icon from './Icon.vue'
import FlowCanvas from './FlowCanvas.vue'
import {TEMPLATE_OPTIONS,componentMap} from '../lib/flow-editor'
import type {WorkflowComponent,WorkflowDefinition} from '../lib/workflows'

const props=defineProps<{flow:WorkflowDefinition;components:WorkflowComponent[]}>()
const selected=ref<string|null>(null)
const canvasRef=ref<InstanceType<typeof FlowCanvas>|null>(null)
const byComponent=computed(()=>componentMap(props.components))
const kindNames:Record<string,string>={INPUT:'输入材料',PROGRAM:'专业计算',REVIEW:'人工审核',NODE:'制作节点'}
const templateName=computed(()=>TEMPLATE_OPTIONS.find(t=>t.id===props.flow.baseTemplate)?.name??props.flow.baseTemplate)
const stepName=(id:string)=>props.flow.steps.find(s=>s.id===id)?.name??id
const sortedSteps=computed(()=>[...props.flow.steps].sort((a,b)=>a.y-b.y||a.x-b.x))
const counts=computed(()=>{
 const result:Record<string,number>={INPUT:0,PROGRAM:0,REVIEW:0,EDIT:0}
 for(const step of props.flow.steps){const kind=byComponent.value[step.componentId]?.kind;if(kind==='NODE')result.EDIT++;else if(kind)result[kind]++}
 return result
})
function selectFromCanvas(id:string|null){selected.value=id}
function locateStep(id:string){
 if(!id){selected.value=null;return}
 selected.value=id
 nextTick(()=>canvasRef.value?.focusStep(id))
}
function toggleStep(id:string){
 if(selected.value===id){selected.value=null;return}
 locateStep(id)
}
</script>
<template>
 <div class="flow-preview">
  <div class="preview-meta">
   <div class="preview-badges"><span class="badge neutral">v{{flow.version}}</span><span class="badge neutral">{{flow.id.startsWith('wf_')?'我的流程':'预设流程'}}</span><span class="badge neutral">{{templateName}}</span></div>
   <p v-if="flow.description">{{flow.description}}</p>
   <div class="preview-counts"><span>{{flow.steps.length}} 个步骤</span><span>输入 {{counts.INPUT}}</span><span>计算 {{counts.PROGRAM}}</span><span>审核 {{counts.REVIEW}}</span><span>制作节点 {{counts.NODE}}</span></div>
   <label class="preview-locate"><span>定位步骤</span>
    <select :value="selected??''" aria-label="选择要放大定位的步骤" @change="locateStep(($event.target as HTMLSelectElement).value)">
     <option value="">选择步骤放大查看…</option>
     <option v-for="step in sortedSteps" :key="step.id" :value="step.id">{{step.name}}</option>
    </select>
   </label>
  </div>
  <div class="preview-grid">
   <FlowCanvas ref="canvasRef" :components="components" :steps="flow.steps" :selected-id="selected" readonly :height="460" @select="selectFromCanvas"/>
   <div class="preview-steps">
    <h3>步骤清单</h3>
    <div class="preview-step-list">
     <button v-for="step in sortedSteps" :key="step.id" type="button" class="preview-step" :class="{selected:selected===step.id}" :aria-pressed="selected===step.id" @click="toggleStep(step.id)">
      <span class="preview-step-top"><b>{{step.name}}</b><code>{{byComponent[step.componentId]?.nodeId}}</code></span>
      <small>{{kindNames[byComponent[step.componentId]?.kind??'NODE']}} · {{byComponent[step.componentId]?.name}}</small>
      <small v-if="step.dependsOn.length" class="preview-deps"><Icon name="Route" :size="12"/>依赖：{{step.dependsOn.map(stepName).join('、')}}</small>
      <small v-else class="preview-deps">无上游依赖</small>
      <small v-if="step.condition&&step.condition!=='ALWAYS'" class="preview-cond">{{step.condition==='DOUYIN'?'仅抖音':'仅小红书'}} · {{step.source||'未填写理由'}}</small>
      <small v-if="step.prompt" class="preview-prompt">提示：{{step.prompt }}</small>
      <small v-if="step.agentRole||step.modelId" class="preview-override">覆盖：{{step.agentRole||'继承角色'}} / {{step.modelId||'继承模型'}}</small>
     </button>
    </div>
   </div>
  </div>
 </div>
</template>
<style scoped>
.flow-preview{display:flex;flex-direction:column;gap:12px;min-width:0;font-size:14px;color:#18213D}
.preview-meta{display:flex;flex-direction:column;gap:8px;min-width:0}
.preview-badges{display:flex;gap:6px;flex-wrap:wrap}
.preview-badges .badge{padding:3px 9px;border-radius:999px;background:#F1F4FA;color:#55627C;font-size:12px;font-weight:600;line-height:1.45}
.preview-meta p{margin:0;font-size:13px;line-height:1.6;color:#596781;overflow-wrap:anywhere}
.preview-counts{display:flex;gap:6px;flex-wrap:wrap;font-size:12px;color:#4A5670}
.preview-counts span{padding:3px 9px;border:1px solid #E6EAF3;border-radius:999px;background:#F8F9FC;line-height:1.45;white-space:nowrap}
.preview-locate{display:flex;align-items:center;gap:9px;min-width:0;font-size:12px;font-weight:600;color:#3F4B63}
.preview-locate span{flex-shrink:0}
.preview-locate select{flex:1;min-width:0;min-height:38px;padding:6px 28px 6px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#18213D;font-size:13px;font-weight:500}
.preview-locate select:focus{outline:none;border-color:#5146E5;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.preview-grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(200px,.75fr);gap:14px;min-width:0}
.preview-steps{display:flex;flex-direction:column;min-width:0;padding:13px;border:1px solid #DFE5F0;border-radius:14px;background:#fff}
.preview-steps h3{margin:0 0 9px;font-size:13px;font-weight:650;color:#3F4B63}
.preview-step-list{display:flex;flex-direction:column;gap:7px;max-height:430px;overflow:auto;padding:1px 2px 2px 1px;scrollbar-width:thin}
.preview-step{display:flex;flex-direction:column;gap:4px;min-height:48px;padding:10px 11px;border:1px solid #E4E9F2;border-radius:10px;background:#FCFCFE;color:#18213D;text-align:left;cursor:pointer;transition:border-color .15s,background .15s,box-shadow .15s}
.preview-step:hover{border-color:#BDB7F2;background:#F8F7FF}
.preview-step.selected{border-color:#5146E5;background:#EEEDFF;box-shadow:0 0 0 1px #5146E5 inset}
.preview-step:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.preview-step-top{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.preview-step b{min-width:0;font-size:13px;font-weight:600;line-height:1.4;color:#18213D;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.preview-step code{flex-shrink:0;padding:1px 6px;border-radius:5px;background:#EEF1F8;color:#55627C;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600}
.preview-step small{font-size:12px;line-height:1.5;color:#6B7890;overflow-wrap:anywhere}
.preview-deps{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.preview-deps svg{flex:none}
.preview-cond{color:#8A5A12!important}
.preview-prompt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#7C89A3!important}
.preview-override{color:#4F46B8!important}
@media(max-width:860px){
  .preview-grid{grid-template-columns:minmax(0,1fr)}
  .preview-step-list{max-height:260px}
  .preview-locate{align-items:stretch;flex-direction:column;gap:5px}
  .preview-locate select{width:100%;min-height:44px;font-size:16px}
  .preview-step{min-height:52px}
}
@media(prefers-reduced-motion:reduce){
  .preview-step{transition:none}
}
</style>
