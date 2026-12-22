<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import {useRouter} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import {uid} from '../lib/domain'
import {
  buildSetExpertAutomationPayload,
  createSmartFixtureAutomation,
  normalizeProjectExpertAutomation,
} from '../lib/expert-automation'
import {
  baseTemplateNames,
  buildCreateProjectPayload,
  resolveWorkflowKey,
  resolveWorkflowSelection,
  workflowOptionKey,
  workflowOptions,
  type WorkflowOption,
} from '../lib/project-flow'
import Dialog from './Dialog.vue'
import Icon from './Icon.vue'

const props=defineProps<{open:boolean;workflowId?:string;workflowVersion?:number;initialBrief?:string}>()
const emit=defineEmits<{close:[]}>()
const store=useWorkbench(),router=useRouter()
const form=reactive({title:'',brief:'',template:'SCREENCAST',budget:100,platforms:['DOUYIN','XIAOHONGSHU'],autoSmart:false})
const selectionKey=ref(''),propError=ref(''),submitting=ref(false)

const options=computed(()=>{
  const list=workflowOptions(store.state)
  const selected=resolveWorkflowKey(store.state,selectionKey.value)
  if(selected&&!list.some(item=>item.key===workflowOptionKey(selected.id,selected.version))){
    list.push({
      key:workflowOptionKey(selected.id,selected.version),
      id:selected.id,
      name:selected.name,
      description:selected.description,
      version:selected.version,
      baseTemplate:selected.baseTemplate,
      preset:false,
      stepCount:selected.steps.length,
    })
  }
  return list
})
const presetOptions=computed(()=>options.value.filter(item=>item.preset))
const customOptions=computed(()=>options.value.filter(item=>!item.preset))
const selectedFlow=computed(()=>resolveWorkflowKey(store.state,selectionKey.value))
const selectedMeta=computed<WorkflowOption|undefined>(()=>options.value.find(item=>item.key===selectionKey.value))
const effectiveTemplate=computed(()=>selectedFlow.value?.baseTemplate??form.template)

function resetForm(){
  form.title=''
  form.brief=''
  form.template='SCREENCAST'
  form.budget=100
  form.platforms=['DOUYIN','XIAOHONGSHU']
  form.autoSmart=false
  selectionKey.value=''
  propError.value=''
}
function applyWorkflowProps(){
  const resolved=resolveWorkflowSelection(store.state,props.workflowId,props.workflowVersion)
  selectionKey.value=resolved.key
  propError.value=resolved.error??''
}
function resetOnOpen(){
  resetForm()
  if(props.initialBrief)form.brief=props.initialBrief
  if(props.workflowId)applyWorkflowProps()
}
watch(()=>props.open,open=>{if(open)resetOnOpen()},{immediate:true})
watch([()=>props.workflowId,()=>props.workflowVersion],()=>{if(props.open)applyWorkflowProps()})
function changeSelection(value:string){
  selectionKey.value=value
  propError.value=''
}
async function submit(){
  if(submitting.value)return
  if(propError.value){store.toast(propError.value,'error');return}
  if(selectionKey.value&&!selectedFlow.value){store.toast('所选工作流版本不可用，请重新选择或刷新页面','error');return}
  if(!Number.isFinite(form.budget)||form.budget<0||form.budget>1000000){store.toast('预算必须是 0 到 1000000 之间的有效金额','error');return}
  if(!form.platforms.length){store.toast('至少选择一个有效发布平台','error');return}
  const id=uid('project')
  const flow=selectedFlow.value
  const {autoSmart,...baseForm}=form
  const payload=buildCreateProjectPayload({id,...baseForm,platforms:[...form.platforms]},flow)
  const automation=createSmartFixtureAutomation()
  if(autoSmart)payload.expertAutomation=automation
  const notice=flow?`新作品已创建，已固定套用工作流「${flow.name}」v${flow.version}`:'新作品已创建，制作节点已准备好'
  submitting.value=true
  try{
    if(!await store.command({type:'CREATE_PROJECT',payload},autoSmart?'':notice))return
    if(autoSmart){
      const saved=store.state.projects.find(project=>project.id===id)
      const applied=normalizeProjectExpertAutomation(saved)
      let enabled=applied.mode==='SMART'&&applied.runMode==='FIXTURE'&&!applied.paused&&applied.maxRuns===automation.maxRuns
      if(!enabled){
        try{
          const automationPayload=buildSetExpertAutomationPayload(id,undefined,automation,false)
          enabled=await store.command({type:'SET_EXPERT_AUTOMATION',payload:automationPayload},'')
        }catch{
          enabled=false
        }
      }
      if(enabled)store.toast('新作品已创建，专家团队自动协作已启用（SMART · FIXTURE，仅测试模型）')
      else store.toast('作品已创建，但专家团队 SMART FIXTURE 未启用；请在作品页手动开启或重试','error')
    }
    emit('close')
    await router.push('/projects/'+id)
    resetForm()
  }finally{submitting.value=false}
}
</script>
<template>
 <Dialog :open="open" title="从一个好想法开始" @close="emit('close')">
  <p class="form-intro">先写下你想表达的内容，细节可以在制作中逐步补全。</p>
  <form @submit.prevent="submit" class="form-stack new-project-form">
   <label class="field-label">作品名称<span class="required">*</span>
    <input v-model="form.title" class="field-title" required maxlength="100" placeholder="例如：普通人的 AI 使用手册" autofocus>
   </label>
   <label class="field-label">最初的想法
    <textarea v-model="form.brief" rows="3" placeholder="想讲给谁听？希望观众看完后得到什么？"/>
   </label>
   <label class="field-label">工作流（可选）
    <select :value="selectionKey" aria-describedby="workflow-pick-hint" @change="changeSelection(($event.target as HTMLSelectElement).value)">
     <option value="">不选择 · 按原制作路线</option>
     <optgroup label="预设工作流">
      <option v-for="item in presetOptions" :key="item.key" :value="item.key">{{item.name}} · v{{item.version}}</option>
     </optgroup>
     <optgroup v-if="customOptions.length" label="我的工作流">
      <option v-for="item in customOptions" :key="item.key" :value="item.key">{{item.name}} · v{{item.version}}</option>
     </optgroup>
    </select>
    <small id="workflow-pick-hint">留空走原制作路线；选择后作品会固定保存该工作流名称、定义与版次快照，后续工作流更新不会改写旧作品。</small>
   </label>
   <p v-if="propError" role="alert" class="workflow-pick-error"><Icon name="AlertCircle" :size="15"/><span>{{propError}}</span></p>
   <section v-else-if="selectedFlow" class="workflow-pick-preview" aria-label="所选工作流详情">
    <div class="workflow-pick-head">
     <b>{{selectedFlow.name}}</b>
     <span class="badge neutral">v{{selectedFlow.version}}</span>
     <span class="badge success">{{selectedMeta?.preset?'预设':'自建'}}</span>
    </div>
    <p>{{selectedFlow.description}}</p>
    <small>{{selectedFlow.steps.length}} 个步骤 · 制作路线：{{baseTemplateNames[selectedFlow.baseTemplate]}}。专业步骤按依赖图准备，固定节点仍在原工作台完成与拍板。</small>
   </section>
   <label class="field-label">制作路线
    <select :value="effectiveTemplate" :disabled="!!selectedFlow" @change="form.template=($event.target as HTMLSelectElement).value">
     <option v-for="t in store.catalog.templates" :key="t.id" :value="t.id">{{t.name}}</option>
    </select>
    <small v-if="selectedFlow">由所选工作流指定，创建后不可更改制作路线。</small>
   </label>
   <section class="new-project-automation" aria-labelledby="new-project-automation-title" data-testid="new-project-expert-automation">
    <label class="automation-opt-in">
     <input v-model="form.autoSmart" type="checkbox" data-testid="new-project-expert-automation-checkbox">
     <span class="automation-copy">
      <b id="new-project-automation-title">启用专家团队自动协作（SMART FIXTURE，仅测试模型）</b>
      <small>默认关闭。勾选后创建作品即启用自动调度：只用测试模型为符合条件的节点准备候选或方案，不调用付费模型、不自动采纳、完成或拍板；默认累计自动运行上限 10 次，可在作品页暂停、调整或切换手动。</small>
     </span>
    </label>
   </section>
   <div class="form-row">
    <label class="field-label">项目预算（元）<input type="number" v-model.number="form.budget" min="0" max="1000000" step="0.01"></label>
    <fieldset class="platform-field"><legend>发布平台</legend>
     <div class="platform-options">
      <label class="checkbox-label"><input type="checkbox" value="DOUYIN" v-model="form.platforms">抖音</label>
      <label class="checkbox-label"><input type="checkbox" value="XIAOHONGSHU" v-model="form.platforms">小红书</label>
     </div>
    </fieldset>
   </div>
   <div class="form-hint"><Icon name="ShieldCheck" :size="16"/><span>{{form.autoSmart?'创建项目不会调用付费模型、扣费或发布内容；勾选的自动协作仅使用测试模型并按规则准备候选或方案，仍需人工采纳。':'创建项目不会调用模型、扣费或发布内容。'}}</span></div>
   <button class="btn primary full" :disabled="store.saving||submitting||!!propError"><Icon name="Plus" :size="16"/>创建作品</button>
  </form>
 </Dialog>
</template>
<style scoped>
.new-project-form{display:flex;flex-direction:column;gap:14px;min-width:0}
.form-intro{margin:0 0 14px;font-size:14px;line-height:1.6;color:#596781}
.new-project-form .field-label{display:flex;flex-direction:column;gap:6px;margin:0;min-width:0;font-size:13px;font-weight:600;line-height:1.5;color:#18213D}
.new-project-form .required{margin-left:2px;color:#C2412D}
.new-project-form input:not([type=checkbox]),.new-project-form textarea,.new-project-form select{display:block;width:100%;min-width:0;min-height:42px;margin:0;padding:9px 12px;border:1px solid #DCE1EC;border-radius:10px;background:#FAFBFD;color:#18213D;font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-shadow:none;transition:border-color .15s ease,box-shadow .15s ease,background .15s ease}
.new-project-form input.field-title{font-size:15px;font-weight:500}
.new-project-form textarea{min-height:86px;line-height:1.65;resize:vertical}
.new-project-form select{padding-right:30px;cursor:pointer}
.new-project-form input:not([type=checkbox]):hover,.new-project-form textarea:hover,.new-project-form select:hover:not(:disabled){border-color:#C7CDDE}
.new-project-form input:not([type=checkbox]):focus,.new-project-form textarea:focus,.new-project-form select:focus{outline:none;border-color:#5146E5;background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.new-project-form select:disabled{background:#F1F3F8;color:#6B7387;cursor:not-allowed;opacity:1}
.new-project-form input::placeholder,.new-project-form textarea::placeholder{color:#8A93A8}
.new-project-form label>small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.6;color:#6B7387}

.new-project-form .form-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start}
.new-project-form .platform-field{min-width:0;margin:0;padding:0;border:0}
.new-project-form .platform-field legend{margin:0 0 6px;padding:0;font-size:13px;font-weight:600;line-height:1.5;color:#18213D}
.new-project-form .platform-options{display:flex;align-items:center;flex-wrap:wrap;gap:0 16px;min-height:42px}
.new-project-form .checkbox-label{display:inline-flex!important;align-items:center;gap:7px;margin:0!important;min-height:42px;font-size:14px;font-weight:500;line-height:1.4;color:#2B3350;cursor:pointer}
.new-project-form .checkbox-label input[type=checkbox]{flex:none;width:17px;height:17px;min-height:17px;margin:0;padding:0;accent-color:#5146E5;cursor:pointer}
.new-project-form .checkbox-label input[type=checkbox]:focus{outline:none;box-shadow:none}
.new-project-form .checkbox-label input[type=checkbox]:focus-visible{outline:2px solid #5146E5;outline-offset:2px}

.new-project-form .workflow-pick-preview{display:grid;gap:6px;min-width:0;padding:12px 14px;border:1px solid #DDDCFA;border-radius:12px;background:#F5F5FF;font-size:13px;line-height:1.65;color:#3A4560}
.new-project-form .workflow-pick-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:14px;line-height:1.5}
.new-project-form .workflow-pick-head b{font-weight:650;color:#18213D;overflow-wrap:anywhere}
.new-project-form .workflow-pick-preview .badge{font-size:12px;font-weight:600;line-height:1.4;padding:2px 8px;border-radius:999px}
.new-project-form .workflow-pick-preview .badge.neutral{background:#E7E6FF;color:#4036C4}
.new-project-form .workflow-pick-preview .badge.success{background:#E2F4EC;color:#08775D}
.new-project-form .workflow-pick-preview p{margin:0;font-size:13px;line-height:1.65;color:#4B5875;overflow-wrap:anywhere}
.new-project-form .workflow-pick-preview small{font-size:12px;line-height:1.6;color:#6B7387}
.new-project-form .workflow-pick-error{display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border:1px solid #F5DAD2;border-radius:10px;background:#FFF3EF;color:#9A3A2A;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.new-project-form .workflow-pick-error svg{flex:none;margin-top:2px}

.new-project-automation{min-width:0;border:1px solid #DDE2EE;border-radius:12px;background:#F8F9FC;transition:border-color .15s,background .15s,box-shadow .15s}
.new-project-automation:has(input:checked){border-color:#C5BFF6;background:#F5F4FF;box-shadow:0 2px 10px rgba(81,70,229,.06)}
.new-project-form .automation-opt-in{display:flex!important;flex-direction:row!important;align-items:flex-start;gap:9px;min-width:0;margin:0!important;padding:11px 12px;font-size:13px;font-weight:400;line-height:1.6;color:#3D4962;cursor:pointer}
.new-project-form .automation-opt-in input[type=checkbox]{flex:none;width:18px;height:18px;min-height:18px;margin:1px 0 0!important;padding:0;border-radius:4px;accent-color:#5146E5;cursor:pointer;box-sizing:border-box}
.new-project-form .automation-opt-in input[type=checkbox]:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.automation-copy{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.automation-copy b{font-size:13.5px;font-weight:650;line-height:1.45;color:#18213D;overflow-wrap:anywhere}
.automation-copy small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.65;color:#67738A;overflow-wrap:anywhere}
.new-project-form .form-hint{display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border-radius:10px;background:#F5F6FB;font-size:13px;line-height:1.55;color:#596781}
.new-project-form .form-hint svg{flex:none;margin-top:2px;color:#5146E5}
.new-project-form .btn.full{display:inline-flex;align-items:center;justify-content:center;gap:7px;width:100%;min-height:46px;margin-top:2px;padding:0 18px;border:1px solid #5146E5;border-radius:12px;background:#5146E5;color:#fff;font-size:15px;font-weight:600;line-height:1.2;box-shadow:0 6px 16px rgba(81,70,229,.24);transition:background .15s ease,border-color .15s ease,box-shadow .15s ease}
.new-project-form .btn.full:hover:not(:disabled){background:#4338D1;border-color:#4338D1;transform:none}
.new-project-form .btn.full:disabled{box-shadow:none;opacity:.5}
.new-project-form .btn.full:focus-visible{outline:2px solid #5146E5;outline-offset:2px}

@media(max-width:560px){
 .new-project-form .form-row{grid-template-columns:minmax(0,1fr);gap:12px}
 .new-project-form input:not([type=checkbox]),.new-project-form textarea,.new-project-form select{min-height:44px;font-size:16px}
 .new-project-form input.field-title{font-size:16px}
 .new-project-form .platform-options,.new-project-form .checkbox-label{min-height:44px}
 .new-project-form .btn.full{min-height:48px;font-size:16px}
 .new-project-form .automation-opt-in{padding:12px}
 .new-project-form .automation-opt-in input[type=checkbox]{width:20px;height:20px;min-height:20px}
 .automation-copy b{font-size:14px}
 .automation-copy small{font-size:12.5px}
}
@media(prefers-reduced-motion:reduce){
 .new-project-form input,.new-project-form textarea,.new-project-form select,.new-project-form .btn.full,.new-project-automation{transition:none}
}
</style>
