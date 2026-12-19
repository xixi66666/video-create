<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import Icon from './Icon.vue'
import {CONDITION_OPTIONS,TEMPLATE_OPTIONS,STEP_NAME_MAX,STEP_PROMPT_MAX,STEP_SOURCE_MAX,agentRoleOptions,isRestrictedAgentRole,modelReferenceState,roleReferenceState} from '../lib/flow-editor'
import type {WorkflowComponent,WorkflowDefinition,WorkflowStep} from '../lib/workflows'

const props=defineProps<{step:WorkflowStep|null;component?:WorkflowComponent;flow:WorkflowDefinition;components:WorkflowComponent[];steps:WorkflowStep[];models:{id:string;name:string}[];agents:{id:string;name:string}[];nodeDefaultAgents?:Record<string,string>;readonly?:boolean;disabled?:boolean}>()
const emit=defineEmits<{update:[patch:Partial<WorkflowStep>];remove:[];connect:[fromId:string];disconnect:[fromId:string];clear:[]}>()
const upstreamPick=ref('')
watch(()=>props.step?.id,()=>{upstreamPick.value=''})
const locked=computed(()=>!!props.readonly||!!props.disabled)
const kindNames:Record<string,string>={INPUT:'输入材料',PROGRAM:'专业计算',REVIEW:'人工审核',NODE:'制作节点'}
const isNode=computed(()=>props.component?.kind==='NODE')
const stepName=computed({
 get:()=>props.step?.name??'',
 set:value=>{if(props.step)emit('update',{name:value.slice(0,STEP_NAME_MAX)})},
})
const isIndicator=computed(()=>props.component?.id==='market.indicators')
const originalRole=computed(()=>props.component?props.nodeDefaultAgents?.[props.component.nodeId]:undefined)
const roleOptions=computed(()=>props.component?agentRoleOptions(props.component.nodeId,originalRole.value,props.agents):[])
const roleRestricted=computed(()=>!!props.component&&isRestrictedAgentRole(props.component.nodeId,originalRole.value))
const originalRoleName=computed(()=>{const found=props.agents.find(a=>a.id===originalRole.value);return found?`${found.name}（${found.id}）`:originalRole.value??'默认角色'})
const roleState=computed(()=>roleReferenceState(props.step?.agentRole,roleOptions.value))
const modelState=computed(()=>modelReferenceState(props.step?.modelId,props.models))
const upstreamCandidates=computed(()=>props.steps.filter(s=>s.id!==props.step?.id&&!props.step?.dependsOn.includes(s.id)))
const sameAnchorSteps=computed(()=>props.step&&props.component?props.steps.filter(s=>s.id!==props.step!.id&&(props.components.find(c=>c.id===s.componentId)?.nodeId===props.component!.nodeId)):[])
const dependencyLabel=(id:string)=>{const s=props.steps.find(x=>x.id===id);return s?s.name+'（'+(props.components.find(c=>c.id===s.componentId)?.nodeId??'')+'）':id}
function addUpstream(){if(!upstreamPick.value||!props.step||locked.value)return;emit('connect',upstreamPick.value);upstreamPick.value=''}
function templateName(id:string){return TEMPLATE_OPTIONS.find(t=>t.id===id)?.name??id}
function workflowDescription(flow:WorkflowDefinition){return flow.description||'还没有流程说明。'}
function setOptional(key:'prompt'|'source'|'modelId'|'agentRole',value:string){if(!props.step||locked.value)return;emit('update',{[key]:value.trim()?value:undefined} as Partial<WorkflowStep>)}
function setPeriod(raw:string){if(!props.step||locked.value)return;if(!raw.trim()){emit('update',{period:undefined});return}const value=Number(raw);if(!Number.isFinite(value))return;emit('update',{period:Math.min(60,Math.max(2,Math.round(value)))})}
</script>
<template>
 <aside class="flow-inspector" aria-label="步骤属性">
  <template v-if="step&&component">
   <div class="inspector-head">
    <div><small>步骤属性</small><h2>{{step.name||'未命名步骤'}}</h2></div>
    <button type="button" class="icon-btn" aria-label="取消选中" @click="emit('clear')"><Icon name="X" :size="16"/></button>
   </div>
   <div class="inspector-tags"><span class="kind-tag" :class="component.kind.toLowerCase()">{{kindNames[component.kind]}}</span><code>{{component.nodeId}}</code><code v-if="step.id">{{step.id}}</code></div>
   <p class="inspector-component">{{component.name}}：{{component.description}}</p>
   <div class="inspector-anchor">对应制作节点：<b>{{component.nodeId}}</b></div>

   <div class="inspector-body">
    <label class="inspector-field">名称<span class="field-count">{{stepName.length}}/{{STEP_NAME_MAX}}</span><input :value="stepName" :disabled="locked" maxlength="80" placeholder="步骤名称" @input="stepName=($event.target as HTMLInputElement).value"></label>

    <label class="inspector-field" v-if="!isNode">适用条件
     <select :value="step.condition??'ALWAYS'" :disabled="locked" @change="emit('update',{condition:($event.target as HTMLSelectElement).value as WorkflowStep['condition']})">
      <option v-for="c in CONDITION_OPTIONS" :key="c.id" :value="c.id">{{c.name}}</option>
     </select>
     <small>不适用时可在来源说明写明原因；不影响制作节点与人工拍板。</small>
    </label>
    <div v-else class="inspector-fixed-note"><Icon name="ShieldCheck" :size="14"/><span>制作节点不设平台条件，仍由工作台对应节点和人工拍板完成。</span></div>

    <label class="inspector-field">数据来源 / 说明<span class="field-count">{{(step.source??'').length}}/{{STEP_SOURCE_MAX}}</span>
     <textarea :value="step.source??''" :disabled="locked" rows="3" maxlength="300" placeholder="数据来源、依据或补充说明。不要填写密钥或账号。" @input="setOptional('source',($event.target as HTMLTextAreaElement).value)"></textarea>
    </label>

    <label class="inspector-field" v-if="isIndicator">计算周期（交易日）
     <input type="number" :value="step.period??''" :disabled="locked" min="2" max="60" step="1" placeholder="默认 5" @change="setPeriod(($event.target as HTMLInputElement).value)">
     <small>2 至 60，留空使用默认 5 个交易日。</small>
    </label>

    <label class="inspector-field">制作提示<span class="field-count">{{(step.prompt??'').length}}/{{STEP_PROMPT_MAX}}</span>
     <textarea :value="step.prompt??''" :disabled="locked" rows="4" maxlength="2000" placeholder="给这一步的制作要求、风格或核对重点（可选）。" @input="setOptional('prompt',($event.target as HTMLTextAreaElement).value)"></textarea>
    </label>

    <template v-if="isNode">
     <label class="inspector-field">覆盖专家（可选）
      <select :value="step.agentRole??''" :class="{invalid:roleState.invalid}" :disabled="locked" @change="setOptional('agentRole',($event.target as HTMLSelectElement).value)">
       <option value="">继承节点默认角色</option>
       <option v-if="roleState.invalid" :value="roleState.value">{{roleState.label}}（原值无效）</option>
       <option v-for="a in roleOptions" :key="a.id" :value="a.id">{{a.name}}</option>
      </select>
      <small v-if="roleState.invalid" class="ref-warning">{{roleState.label}}，无法直接保存。可改为继承或清除此引用。</small>
      <small v-else-if="roleRestricted" class="ref-hint">此节点仅可继承默认角色或使用 {{originalRoleName}}。</small>
      <button v-if="roleState.invalid&&!locked" type="button" class="ref-clear" @click.stop.prevent="setOptional('agentRole','')">清除角色引用</button>
     </label>
     <label class="inspector-field">覆盖模型（可选）
      <select :value="step.modelId??''" :class="{invalid:modelState.invalid}" :disabled="locked" @change="setOptional('modelId',($event.target as HTMLSelectElement).value)">
       <option value="">继承作品与全局配置</option>
       <option v-if="modelState.invalid" :value="modelState.value">{{modelState.label}}（原值无效）</option>
       <option v-for="m in models" :key="m.id" :value="m.id">{{m.name}} · {{m.id}}</option>
      </select>
      <small v-if="modelState.invalid" class="ref-warning">{{modelState.label}}，模型档案不存在或已不支持语言能力。可改选其他模型或清除此引用。</small>
      <small v-else>只列出支持语言能力的已登记模型，不改全局配置。{{models.length?'':'当前没有可用模型，保持继承。'}}</small>
      <button v-if="modelState.invalid&&!locked" type="button" class="ref-clear" @click.stop.prevent="setOptional('modelId','')">清除模型引用</button>
     </label>
    </template>

    <section class="inspector-section">
     <h3><Icon name="Route" :size="14"/>输入依赖检查</h3>
     <small class="section-help">上游完成后，本步骤才可推进；同一制作节点的其他步骤需全部完成或不适用。</small>
     <div v-if="step.dependsOn.length" class="dep-list">
      <div v-for="dep in step.dependsOn" :key="dep" class="dep-row"><span><Icon name="ArrowRight" :size="12"/>{{dependencyLabel(dep)}}</span><button v-if="!locked" type="button" class="icon-btn small-btn" :aria-label="`移除对 ${dependencyLabel(dep)} 的依赖`" @click="emit('disconnect',dep)"><Icon name="X" :size="13"/></button></div>
     </div>
     <p v-else class="dep-empty">尚未设置上游依赖，可作为并行分支起点。</p>
     <div v-if="!locked" class="dep-add">
      <select v-model="upstreamPick" aria-label="选择上游步骤"><option value="">选择上游步骤…</option><option v-for="s in upstreamCandidates" :key="s.id" :value="s.id">{{s.name}}（{{components.find(c=>c.id===s.componentId)?.nodeId??''}}）</option></select>
      <button type="button" class="btn" :disabled="!upstreamPick" @click="addUpstream"><Icon name="Plus" :size="13"/>添加依赖</button>
     </div>
     <div v-if="sameAnchorSteps.length" class="same-anchor">
      <span>同一制作节点的其他步骤</span>
      <small v-for="s in sameAnchorSteps" :key="s.id">{{components.find(c=>c.id===s.componentId)?.kind==='REVIEW'?'审核':'材料'}} · {{s.name}}</small>
     </div>
     <p v-if="component.kind==='REVIEW'" class="review-note"><Icon name="UserRoundCheck" :size="13"/>人工审核步骤需填写审核意见并确认，才可记为完成。</p>
     <p v-if="component.kind==='PROGRAM'" class="review-note"><Icon name="Braces" :size="13"/>专业计算由工作台按直接上游数据计算，请核对输出。</p>
    </section>

    <section class="inspector-section">
     <h3><Icon name="Braces" :size="14"/>输出</h3>
     <p class="output-text">{{component.output}}</p>
     <p class="output-text muted">{{component.kind==='NODE'?'在工作台对应节点完成并签收。':'完成后记录到作品步骤产物，供下游使用。'}}</p>
    </section>
   </div>

   <div class="inspector-foot" v-if="!readonly">
    <button type="button" class="btn danger-text full" :disabled="locked" @click="emit('remove')"><Icon name="Trash2" :size="14"/>移除步骤</button>
   </div>
  </template>
  <div v-else class="inspector-empty">
   <span class="inspector-empty-icon"><Icon name="Route" :size="24"/></span>
   <h2>{{flow.name||'未命名流程'}}</h2>
   <p>{{workflowDescription(flow)}}</p>
   <dl class="flow-facts">
    <div><dt>版本</dt><dd>v{{flow.version===0?1:flow.version}}</dd></div>
    <div><dt>路线模板</dt><dd>{{templateName(flow.baseTemplate)}}</dd></div>
    <div><dt>步骤数</dt><dd>{{steps.length}} / 60</dd></div>
   </dl>
   <div class="inspector-tips">
    <b>操作提示</b>
    <ul>
     <li>从左侧点击或拖入组件添加步骤。</li>
     <li>拖动步骤，或选中后用方向键调整位置（Shift 加速）。</li>
     <li>点击步骤右侧连接点，再点下游左侧连接点建立依赖；也可在属性中修改。</li>
    </ul>
   </div>
  </div>
 </aside>
</template>
<style scoped>
.flow-inspector{display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;border:1px solid #DFE5F0;border-radius:14px;background:#fff;overflow:hidden;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.inspector-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:15px 15px 8px}
.inspector-head>div{min-width:0}
.inspector-head small{display:block;margin-bottom:2px;font-size:12px;font-weight:600;letter-spacing:.03em;color:#7C89A3}
.inspector-head h2{margin:0;font-size:16px;font-weight:650;line-height:1.35;color:#18213D;overflow-wrap:anywhere}
.inspector-head .icon-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;padding:0;border:1px solid #E1E6F0;border-radius:9px;background:#fff;color:#596781;cursor:pointer}
.inspector-head .icon-btn:hover{border-color:#C3CBE0;background:#F5F7FC;color:#18213D}
.inspector-head .icon-btn:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.inspector-tags{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:0 15px 9px}
.inspector-tags code{padding:2px 6px;border-radius:6px;background:#F1F4FA;color:#55627C;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:600;overflow-wrap:anywhere}
.kind-tag{padding:2px 7px;border-radius:6px;background:#EEF1F8;color:#4E5C79;font-size:12px;font-weight:600;line-height:1.45}
.kind-tag.input{background:#E3F4ED;color:#08775D}
.kind-tag.program{background:#EEEDFF;color:#463CD4}
.kind-tag.review{background:#FDF1DF;color:#8A5A12}
.kind-tag.node{background:#E7EBF4;color:#2F3C58}
.inspector-component{margin:0;padding:0 15px;font-size:12.5px;line-height:1.65;color:#596781;overflow-wrap:anywhere}
.inspector-anchor{margin:10px 15px 0;padding:8px 10px;border:1px solid #E8ECF4;border-radius:10px;background:#F8F9FC;font-size:12px;line-height:1.5;color:#596781;overflow-wrap:anywhere}
.inspector-anchor b{color:#18213D;font-weight:650}
.inspector-body{flex:1;min-height:0;min-width:0;overflow:auto;padding:14px 15px 4px;scrollbar-width:thin}
.inspector-field{position:relative;display:block;min-width:0;margin:0 0 14px;font-size:12px;font-weight:600;line-height:1.5;color:#3F4B63}
.inspector-field input,.inspector-field select,.inspector-field textarea{width:100%;max-width:100%;min-width:0;min-height:40px;margin-top:6px;padding:8px 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#18213D;font-size:13px;font-weight:400;transition:border-color .15s,box-shadow .15s}
.inspector-field textarea{resize:vertical;line-height:1.65}
.inspector-field input:focus,.inspector-field select:focus,.inspector-field textarea:focus{outline:none;border-color:#5146E5;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.inspector-field input:disabled,.inspector-field select:disabled,.inspector-field textarea:disabled{background:#F5F6FA;color:#7C89A3}
.inspector-field>small{display:block;margin-top:5px;font-size:12px;font-weight:400;line-height:1.55;color:#6B7890}
.field-count{float:right;font-size:12px;font-weight:500;color:#8491A8;font-variant-numeric:tabular-nums}
.inspector-fixed-note{display:flex;align-items:flex-start;gap:7px;margin:0 0 14px;padding:9px 10px;border:1px solid #E8ECF4;border-radius:10px;background:#F8F9FC;font-size:12px;line-height:1.55;color:#596781}
.inspector-fixed-note svg{flex:none;margin-top:2px;color:#5146E5}
.inspector-section{margin:0 0 14px;padding-top:13px;border-top:1px solid #E7EBF3}
.inspector-section h3{display:flex;align-items:center;gap:6px;margin:0;font-size:13px;font-weight:650;color:#18213D}
.inspector-section h3 svg{color:#5146E5}
.section-help{display:block;margin-top:5px;font-size:12px;line-height:1.55;color:#6B7890}
.dep-list{display:flex;flex-direction:column;gap:6px;margin-top:9px}
.dep-row{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;padding:5px 5px 5px 9px;border:1px solid #E6EAF3;border-radius:9px;background:#F8F9FC;font-size:12.5px;color:#3F4B63}
.dep-row>span{display:flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dep-row>span svg{flex:none;color:#8491A8}
.small-btn{display:inline-flex;align-items:center;justify-content:center;flex:none;width:28px;height:28px;padding:0;border:0;border-radius:7px;background:transparent;color:#7C89A3;cursor:pointer}
.small-btn:hover{background:#FDECEA;color:#A23D34}
.small-btn:focus-visible{outline:2px solid #5146E5;outline-offset:1px}
.dep-empty{margin:8px 0 0;font-size:12px;line-height:1.55;color:#6B7890}
.dep-add{display:flex;gap:7px;min-width:0;margin-top:10px}
.dep-add select{flex:1;min-width:0;min-height:36px;padding:6px 26px 6px 9px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#18213D;font-size:12px}
.dep-add .btn{flex-shrink:0;min-height:36px;padding:0 10px;border:1px solid #D9DEEB;border-radius:9px;background:#fff;color:#2B3350;font-size:12px;font-weight:600;white-space:nowrap}
.dep-add .btn:hover:not(:disabled){border-color:#BDB7F2;background:#F7F6FF;color:#5146E5}
.same-anchor{display:flex;flex-direction:column;gap:4px;margin-top:11px;padding:9px 10px;border:1px solid #E8ECF4;border-radius:9px;background:#F8F9FC;font-size:12px;line-height:1.55;color:#596781;overflow-wrap:anywhere}
.same-anchor span{font-weight:600;color:#3F4B63}
.review-note{display:flex;align-items:flex-start;gap:5px;margin:10px 0 0;font-size:12px;line-height:1.6;color:#6B7890}
.review-note svg{flex:none;margin-top:2px;color:#7C89A3}
.inspector-field select.invalid{border-color:#DFA395;background:#FFF9F7;color:#8A4F43}
.inspector-field .ref-warning{color:#9A4A3A!important}
.inspector-field .ref-hint{color:#6B7890!important}
.ref-clear{align-self:flex-start;min-height:34px;margin-top:7px;padding:5px 10px;border:1px solid #EBD4CE;border-radius:8px;background:#fff;color:#8A4A3A;font-size:12px;font-weight:600;cursor:pointer}
.ref-clear:hover:not(:disabled){border-color:#DDB2A6;background:#FFF7F5}
.ref-clear:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.output-text{margin:7px 0 0;font-size:12.5px;line-height:1.65;color:#3F4B63;overflow-wrap:anywhere}
.output-text.muted{font-size:12px;color:#6B7890}
.inspector-foot{padding:11px 15px 13px;border-top:1px solid #E7EBF3;background:#FBFCFE}
.inspector-foot .danger-text{width:100%;min-height:40px;border:1px solid #EBD4CE;border-radius:10px;background:#fff;color:#A23D34;font-size:12.5px;font-weight:600}
.inspector-foot .danger-text:hover:not(:disabled){background:#FFF7F5;border-color:#DDB2A6}
.inspector-empty{padding:22px 17px;overflow:auto}
.inspector-empty-icon{display:inline-flex;align-items:center;justify-content:center;width:46px;height:46px;margin-bottom:12px;border-radius:12px;background:#EEEDFF;color:#5146E5}
.inspector-empty h2{margin:0 0 7px;font-size:17px;font-weight:650;line-height:1.35;color:#18213D;overflow-wrap:anywhere}
.inspector-empty>p{margin:0 0 14px;font-size:12.5px;line-height:1.65;color:#596781;overflow-wrap:anywhere}
.flow-facts{display:flex;flex-direction:column;gap:7px;margin:0 0 14px;padding:11px 0;border-top:1px solid #E7EBF3;border-bottom:1px solid #E7EBF3}
.flow-facts>div{display:flex;justify-content:space-between;gap:10px;font-size:12.5px}
.flow-facts dt{color:#6B7890}
.flow-facts dd{margin:0;text-align:right;color:#18213D;font-weight:600;overflow-wrap:anywhere}
.inspector-tips b{font-size:12.5px;font-weight:650;color:#3F4B63}
.inspector-tips ul{margin:7px 0 0;padding-left:18px;font-size:12px;line-height:1.7;color:#596781}
@media(max-width:1020px){
  .flow-inspector{height:auto;max-height:none}
  .inspector-body{overflow:visible}
}
@media(max-width:700px){
  .inspector-head{padding:14px 13px 8px}
  .inspector-tags,.inspector-component{padding-left:13px;padding-right:13px}
  .inspector-anchor{margin-left:13px;margin-right:13px}
  .inspector-body{padding:13px 13px 4px}
  .inspector-field input,.inspector-field select,.inspector-field textarea{min-height:44px;font-size:14px}
  .inspector-field>small{font-size:12px}
  .ref-clear{min-height:40px;padding:7px 12px}
  .dep-add{flex-direction:column}
  .dep-add select{width:100%;min-height:42px;font-size:13px}
  .dep-add .btn{width:100%;min-height:42px;font-size:13px}
  .dep-row{min-height:40px}
  .small-btn{width:32px;height:32px}
  .inspector-foot{padding:11px 13px 13px}
  .inspector-foot .danger-text{min-height:44px;font-size:13px}
  .inspector-empty{padding:18px 14px}
}
</style>
