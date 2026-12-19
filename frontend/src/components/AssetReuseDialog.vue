<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import {assetMetadata,buildReuseAssetPayload,reuseBlockedReason,reuseDuplicateTarget,reuseTargetProjects,rightsStatusNames,type ReuseAssetPayload} from '../lib/asset-library'
import type {Asset} from '../lib/domain'

const props=withDefaults(defineProps<{open:boolean;asset:Asset|null;projects:{id:string;title:string;sample:boolean;status?:'ACTIVE'|'PAUSED'|'ABANDONED'}[];assets?:Asset[];saving?:boolean;error?:string;blockedReason?:string}>(),{assets:()=>[],saving:false,error:'',blockedReason:''})
const emit=defineEmits<{close:[];confirm:[payload:ReuseAssetPayload]}>()
const targetId=ref(''),localError=ref('')
const meta=computed(()=>props.asset?assetMetadata(props.asset):null)
const blocked=computed(()=>props.blockedReason||(props.asset?reuseBlockedReason(props.asset,props.assets):''))
const options=computed(()=>reuseTargetProjects(props.projects,props.asset))
const duplicate=(projectId:string)=>!!props.asset&&reuseDuplicateTarget(props.asset,projectId,props.assets)
const selectedDuplicate=computed(()=>!!targetId.value&&duplicate(targetId.value))
const allDuplicates=computed(()=>options.value.length>0&&options.value.every(project=>duplicate(project.id)))

watch([()=>props.open,()=>props.asset?.id],([open])=>{if(!open)return;targetId.value='';localError.value=''})

function close(){if(!props.saving)emit('close')}
function submit(){
 if(props.saving)return
 if(blocked.value){localError.value=blocked.value;return}
 if(selectedDuplicate.value){localError.value='目标作品已包含该原件素材，无需重复复用。';return}
 if(!props.asset)return
 try{const payload=buildReuseAssetPayload(props.asset.id,targetId.value);localError.value='';emit('confirm',payload)}
 catch(error){localError.value=error instanceof Error?error.message:'请选择要复用的目标作品'}
}
</script>
<template>
<Dialog :open="open" title="跨作品复用素材" @close="close">
 <form class="form-stack asset-reuse-form" @submit.prevent="submit">
  <div v-if="asset" class="reuse-asset">
   <span class="reuse-asset-icon" aria-hidden="true"><Icon name="ArrowUpRight" :size="17"/></span>
   <div>
    <b>{{asset.name}}</b>
    <small class="muted">来源：{{asset.source}} · 授权状态：{{rightsStatusNames[meta?.rightsStatus??'PENDING']}}<template v-if="asset.originAssetId"> · 根素材 {{asset.originAssetId}}</template></small>
   </div>
  </div>
  <p v-if="blocked" class="asset-form-error" role="alert"><Icon name="AlertCircle" :size="15"/><span>{{blocked}}</span></p>
  <template v-else>
   <label v-if="options.length" class="reuse-target">复用到作品<select v-model="targetId" aria-label="复用目标作品"><option value="">请选择目标作品</option><option v-for="project in options" :key="project.id" :value="project.id" :disabled="duplicate(project.id)">{{project.title}}{{duplicate(project.id)?'（已有该原件）':''}}</option></select><small>只列出进行中、非示例且不同于来源作品的作品。</small></label>
   <div v-else class="reuse-empty"><p>还没有其他进行中的正式作品可供复用。可以先新建作品，再回到素材库复用。</p><RouterLink to="/projects" class="btn" @click="close">前往我的作品</RouterLink></div>
   <div v-if="allDuplicates" class="reuse-empty"><p>所有可选作品都已包含该原件素材，无需重复复用。</p></div>
   <div class="reuse-hint-block"><p class="reuse-hint">复用在目标作品中创建独立素材记录：生成新素材 ID，与原素材共享同一原件引用（fileRef），并保留根来源与当前元数据快照；不会复制文件，也不会修改原素材。源素材之后撤回授权（限制使用）会阻止新的复用。</p></div>
   <p v-if="localError||error" class="asset-form-error" role="alert"><Icon name="AlertCircle" :size="15"/><span>{{localError||error}}</span></p>
  </template>
  <div class="dialog-actions asset-reuse-actions"><button type="button" class="btn" :disabled="saving" @click="close"><Icon name="X" :size="14"/>取消</button><button v-if="options.length&&!blocked" type="submit" class="btn primary" :disabled="saving||selectedDuplicate"><Icon name="ArrowUpRight" :size="14"/>{{saving?'复用中…':'确认复用'}}</button></div>
 </form>
</Dialog>
</template>
<style scoped>
.asset-reuse-form{--r-ink:var(--ink,#18213D);--r-muted:var(--muted,#596781);--r-line:var(--line,#DFE5F0);--r-accent:var(--accent,#5146E5);--r-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;gap:16px;min-width:0;color:var(--r-ink)}
.reuse-asset{display:flex;align-items:flex-start;gap:11px;min-width:0;padding:12px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.reuse-asset-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:10px;background:var(--r-soft);color:var(--r-accent)}
.reuse-asset>div{display:flex;flex-direction:column;gap:4px;min-width:0}
.reuse-asset b{font-size:15px;font-weight:650;line-height:1.45;color:var(--r-ink);overflow-wrap:anywhere}
.reuse-asset small{font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.reuse-target{display:flex;flex-direction:column;gap:7px;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.reuse-target select{display:block;width:100%;min-width:0;max-width:100%;min-height:42px;margin:0;padding:9px 12px;border:1px solid var(--r-line);border-radius:10px;background:#fff;color:var(--r-ink);font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.reuse-target select:focus-visible{outline:none;border-color:var(--r-accent);box-shadow:0 0 0 3px rgba(81,70,229,.15)}
.reuse-target small{font-size:12px;font-weight:400;line-height:1.7;color:var(--r-muted);overflow-wrap:anywhere}
.reuse-hint-block{padding:12px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.reuse-hint{margin:0;font-size:12.5px;line-height:1.75;color:#5A667C;overflow-wrap:anywhere}
.reuse-empty{display:flex;flex-direction:column;align-items:flex-start;gap:10px;padding:14px;border:1px dashed #CFD6E6;border-radius:12px;background:#FAFBFE;min-width:0}
.reuse-empty p{margin:0;font-size:13px;line-height:1.7;color:var(--r-muted);overflow-wrap:anywhere}
.asset-form-error{display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border:1px solid #F4D4CB;border-radius:10px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.asset-form-error svg{margin-top:2px;flex:none}
.asset-reuse-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;padding-top:2px}
.asset-reuse-form .btn{display:inline-flex;flex:0 1 auto;align-items:center;justify-content:center;gap:6px;min-height:42px;padding:0 16px;border:1px solid var(--r-line);border-radius:10px;background:#fff;color:#34405A;font:inherit;font-size:14px;font-weight:600;line-height:1.3;text-decoration:none;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.asset-reuse-form .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.asset-reuse-form .btn.primary{border-color:var(--r-accent);background:var(--r-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.asset-reuse-form .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.asset-reuse-form .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.asset-reuse-form .btn:focus-visible{outline:2px solid var(--r-accent);outline-offset:2px}
@media(max-width:640px){
 .reuse-target select{font-size:16px;min-height:44px}
 .asset-reuse-actions{flex-direction:column-reverse;align-items:stretch}
 .asset-reuse-actions .btn{width:100%;min-height:44px}
}
@media(prefers-reduced-motion:reduce){
 .reuse-target select,.asset-reuse-form .btn{transition:none}
}
</style>
