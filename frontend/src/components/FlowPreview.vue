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
.flow-preview{display:flex;flex-direction:column;gap:12px;min-width:0}
.preview-meta{display:flex;flex-direction:column;gap:8px;min-width:0}
.preview-badges{display:flex;gap:6px;flex-wrap:wrap}
.preview-meta p{font-size:12px;line-height:1.75;color:#666e82;margin:0}
.preview-counts{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:#7b8297}
.preview-locate{display:flex;align-items:center;gap:9px;font-size:11px;color:#6a7190;min-width:0}
.preview-locate span{flex-shrink:0;font-weight:550}
.preview-locate select{flex:1;min-width:0;font-size:12px;min-height:36px;padding:6px 9px;border-radius:7px}
.preview-grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(190px,0.75fr);gap:14px;min-width:0}
.preview-steps{border:1px solid var(--line);border-radius:12px;padding:13px;background:#fff;min-width:0;display:flex;flex-direction:column}
.preview-steps h3{font-size:12px;font-weight:600;color:#4a5168;margin-bottom:9px}
.preview-step-list{display:flex;flex-direction:column;gap:7px;overflow:auto;max-height:430px;padding-right:2px;scrollbar-width:thin}
.preview-step{text-align:left;border:1px solid #e6e9f1;background:#fcfcfe;border-radius:8px;padding:10px 11px;display:flex;flex-direction:column;gap:4px;cursor:pointer;transition:border-color .15s,background .15s;min-height:44px}
.preview-step:hover,.preview-step.selected{border-color:#aeb5e2;background:#f5f6ff}
.preview-step-top{display:flex;justify-content:space-between;gap:6px;align-items:center}
.preview-step b{font-size:12px;font-weight:600;color:#2c3347;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.preview-step code{font-size:10px;font-family:Consolas,monospace;color:#7a81a0;background:#f0f2f8;padding:1px 5px;border-radius:3px;flex-shrink:0}
.preview-step small{font-size:11px;color:#7d8498;line-height:1.55;overflow-wrap:anywhere}
.preview-deps{display:flex;align-items:center;gap:4px}
.preview-cond{color:#8a6d3c!important}
.preview-prompt{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#9096a8!important}
.preview-override{color:#5964a8!important}
@media(max-width:860px){.preview-grid{grid-template-columns:1fr}.preview-step-list{max-height:240px}.preview-locate{align-items:flex-start;flex-direction:column;gap:5px}.preview-locate select{width:100%}}
</style>
