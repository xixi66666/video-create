<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue'
import {useRouter} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import {uid} from '../lib/domain'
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

const props=defineProps<{open:boolean;workflowId?:string;workflowVersion?:number}>()
const emit=defineEmits<{close:[]}>()
const store=useWorkbench(),router=useRouter()
const form=reactive({title:'',brief:'',template:'SCREENCAST',budget:100,platforms:['DOUYIN','XIAOHONGSHU']})
const selectionKey=ref(''),propError=ref('')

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
  if(props.workflowId)applyWorkflowProps()
}
watch(()=>props.open,open=>{if(open)resetOnOpen()},{immediate:true})
watch([()=>props.workflowId,()=>props.workflowVersion],()=>{if(props.open)applyWorkflowProps()})
function changeSelection(value:string){
  selectionKey.value=value
  propError.value=''
}
async function submit(){
  if(propError.value){store.toast(propError.value,'error');return}
  if(selectionKey.value&&!selectedFlow.value){store.toast('所选工作流版本不可用，请重新选择或刷新页面','error');return}
  if(!Number.isFinite(form.budget)||form.budget<0||form.budget>1000000){store.toast('预算必须是 0 到 1000000 之间的有效金额','error');return}
  if(!form.platforms.length){store.toast('至少选择一个有效发布平台','error');return}
  const id=uid('project')
  const flow=selectedFlow.value
  const payload=buildCreateProjectPayload({id,...form,platforms:[...form.platforms]},flow)
  const notice=flow?`新作品已创建，已固定套用工作流「${flow.name}」v${flow.version}`:'新作品已创建，制作节点已准备好'
  if(await store.command({type:'CREATE_PROJECT',payload},notice)){
    emit('close');router.push('/projects/'+id);resetForm()
  }
}
</script>
<template>
 <Dialog :open="open" title="从一个好想法开始" @close="emit('close')">
  <p class="muted form-intro">先写下你想表达的内容，细节可以在制作中逐步补全。</p>
  <form @submit.prevent="submit" class="form-stack">
   <label>作品名称<span class="required">*</span><input v-model="form.title" required maxlength="100" placeholder="例如：普通人的 AI 使用手册" autofocus></label>
   <label>最初的想法<textarea v-model="form.brief" rows="3" placeholder="想讲给谁听？希望观众看完后得到什么？"/></label>
   <label>工作流（可选）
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
   <p v-if="propError" role="alert" class="workflow-pick-error"><Icon name="AlertCircle" :size="15"/>{{propError}}</p>
   <section v-else-if="selectedFlow" class="workflow-pick-preview" aria-label="所选工作流详情">
    <div class="workflow-pick-head">
     <b>{{selectedFlow.name}}</b>
     <span class="badge neutral">v{{selectedFlow.version}}</span>
     <span class="badge success">{{selectedMeta?.preset?'预设':'自建'}}</span>
    </div>
    <p>{{selectedFlow.description}}</p>
    <small>{{selectedFlow.steps.length}} 个步骤 · 制作路线：{{baseTemplateNames[selectedFlow.baseTemplate]}}。专业步骤按依赖图准备，固定节点仍在原工作台完成与拍板。</small>
   </section>
   <label>制作路线
    <select :value="effectiveTemplate" :disabled="!!selectedFlow" @change="form.template=($event.target as HTMLSelectElement).value">
     <option v-for="t in store.catalog.templates" :key="t.id" :value="t.id">{{t.name}}</option>
    </select>
    <small v-if="selectedFlow">由所选工作流指定，创建后不可更改制作路线。</small>
   </label>
   <div class="form-row">
    <label>项目预算（元）<input type="number" v-model.number="form.budget" min="0" max="1000000" step="0.01"></label>
    <fieldset class="platform-field"><legend>发布平台</legend>
     <label class="checkbox-label"><input type="checkbox" value="DOUYIN" v-model="form.platforms">抖音</label>
     <label class="checkbox-label"><input type="checkbox" value="XIAOHONGSHU" v-model="form.platforms">小红书</label>
    </fieldset>
   </div>
   <div class="form-hint"><Icon name="ShieldCheck" :size="16"/>创建项目不会调用模型、扣费或发布内容。</div>
   <button class="btn primary full" :disabled="store.saving||!!propError"><Icon name="Plus"/>创建作品</button>
  </form>
 </Dialog>
</template>
<style scoped>
.workflow-pick-error{display:flex;align-items:flex-start;gap:7px;padding:10px 12px;border:1px solid #efd3c7;border-radius:8px;background:#fdf3ef;color:#8b402d;font-size:12px;line-height:1.6;margin:0}
.workflow-pick-error svg{margin-top:2px}
.workflow-pick-preview{padding:12px 14px;border:1px solid #dfe3ec;border-radius:10px;background:#f7f8fc;font-size:12px;line-height:1.7;color:#33405a;display:grid;gap:6px}
.workflow-pick-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px}
.workflow-pick-preview p{margin:0;color:#45506a}
.workflow-pick-preview small{font-size:11px;color:#6a7285;line-height:1.6}
</style>
