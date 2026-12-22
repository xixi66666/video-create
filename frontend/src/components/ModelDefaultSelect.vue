<script setup lang="ts">
import {computed} from 'vue'
import {useWorkbench} from '../stores/workbench'
const props=withDefaults(defineProps<{scope:'GLOBAL'|'PROJECT'|'NODE'|'AGENT';label:string;projectId?:string;nodeId?:string;agentId?:string}>(),{projectId:'',nodeId:'',agentId:''})
const store=useWorkbench()
// TTS 模型单独在模型中心的 TTS 页签绑定，不作为大模型默认候选。
const models=computed(()=>store.state.models.filter(model=>!model.capabilities.includes('TTS')))
const value=computed(()=>{
 const project=store.state.projects.find(p=>p.id===props.projectId)
 const map=props.scope==='GLOBAL'?store.state.globalBindings:props.scope==='AGENT'?store.state.agentBindings[props.agentId]:props.scope==='PROJECT'?project?.bindings:project?.nodeBindings[props.nodeId]
 return map?.$default??''
})
function select(event:Event){store.command({type:'SET_DEFAULT_MODEL',payload:{scope:props.scope,projectId:props.projectId,nodeId:props.nodeId,agentId:props.agentId,modelId:(event.target as HTMLSelectElement).value}},props.scope==='GLOBAL'?'全局默认模型已保存，未覆盖的部分自动继承':'局部默认模型已保存')}
</script>
<template>
<label class="default-model-field">
 <span class="default-model-label">{{label}}</span>
 <span class="default-model-control">
   <select :aria-label="label" :value="value" :disabled="store.saving||!store.ready" @change="select">
    <option value="">{{scope==='GLOBAL'?'暂不设置全局模型':'继承上级模型'}}</option>
    <option v-for="model in models" :key="model.id" :value="model.id">{{model.name}}</option>
   </select>
  </span>
  <small v-if="!models.length">请先在模型中心登记模型。</small>
</label>
</template>
<style scoped>
.default-model-field{display:flex;flex-direction:column;gap:7px;min-width:0;max-width:100%;font-size:13px;font-weight:600;line-height:1.45;color:var(--ink,#18213D)}
.default-model-label{display:block;min-width:0;overflow-wrap:anywhere}
.default-model-control{position:relative;display:block;min-width:0;max-width:100%}
.default-model-control::after{content:"";position:absolute;right:13px;top:50%;width:7px;height:7px;margin-top:-5px;border-right:1.6px solid #7A859C;border-bottom:1.6px solid #7A859C;transform:rotate(45deg);pointer-events:none}
.default-model-field select{display:block;width:100%;min-width:0;max-width:100%;min-height:42px;margin:0;padding:9px 34px 9px 12px;border:1px solid var(--line,#DFE5F0);border-radius:10px;background:#fff;color:var(--ink,#18213D);font:inherit;font-size:14px;font-weight:500;line-height:1.5;box-shadow:0 1px 2px rgba(24,33,61,.03);appearance:none;-webkit-appearance:none;transition:border-color .15s,box-shadow .15s,background .15s}
.default-model-field select:hover:not(:disabled){border-color:#C4CCE0}
.default-model-field select:focus-visible{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.16)}
.default-model-field select:disabled{background:#F4F6FA;color:#8A93A7;cursor:not-allowed}
.default-model-field small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.65;color:var(--muted,#596781)}
@media(max-width:640px){
 .default-model-field select{min-height:44px;font-size:16px}
}
@media(prefers-reduced-motion:reduce){
 .default-model-field select{transition:none}
}
</style>
