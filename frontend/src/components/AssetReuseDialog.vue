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
  <div v-if="asset" class="reuse-asset"><b>{{asset.name}}</b><small class="muted">来源：{{asset.source}} · 授权状态：{{rightsStatusNames[meta?.rightsStatus??'PENDING']}}<template v-if="asset.originAssetId"> · 根素材 {{asset.originAssetId}}</template></small></div>
  <p v-if="blocked" class="asset-form-error" role="alert">{{blocked}}</p>
  <template v-else>
   <label v-if="options.length">复用到作品<select v-model="targetId" aria-label="复用目标作品"><option value="">请选择目标作品</option><option v-for="project in options" :key="project.id" :value="project.id" :disabled="duplicate(project.id)">{{project.title}}{{duplicate(project.id)?'（已有该原件）':''}}</option></select><small>只列出进行中、非示例且不同于来源作品的作品。</small></label>
   <div v-else class="reuse-empty"><p>还没有其他进行中的正式作品可供复用。可以先新建作品，再回到素材库复用。</p><RouterLink to="/projects" class="btn" @click="close">前往我的作品</RouterLink></div>
   <div v-if="allDuplicates" class="reuse-empty"><p>所有可选作品都已包含该原件素材，无需重复复用。</p></div>
   <p class="reuse-hint">复用在目标作品中创建独立素材记录：生成新素材 ID，与原素材共享同一原件引用（fileRef），并保留根来源与当前元数据快照；不会复制文件，也不会修改原素材。源素材之后撤回授权（限制使用）会阻止新的复用。</p>
   <p v-if="localError||error" class="asset-form-error" role="alert">{{localError||error}}</p>
  </template>
  <div class="dialog-actions"><button type="button" class="btn" :disabled="saving" @click="close"><Icon name="X" :size="14"/>取消</button><button v-if="options.length&&!blocked" type="submit" class="btn primary" :disabled="saving||selectedDuplicate"><Icon name="ArrowUpRight" :size="14"/>{{saving?'复用中…':'确认复用'}}</button></div>
 </form>
</Dialog>
</template>
<style scoped>
.reuse-asset{display:flex;flex-direction:column;gap:6px;min-width:0}
.reuse-asset b{font-size:13px;overflow-wrap:anywhere}
.reuse-asset small{font-size:10px;line-height:1.7;overflow-wrap:anywhere}
.reuse-note,.reuse-hint{margin:0;padding:10px 12px;border-radius:7px;background:#f0f2f8;color:#606b81;font-size:11px;line-height:1.8}
.reuse-hint{background:#f8f9fb}
.reuse-empty{display:flex;flex-direction:column;gap:10px;align-items:flex-start;padding:14px;border:1px dashed #d9deea;border-radius:9px;background:#fafbfe}
.reuse-empty p{margin:0;font-size:11px;color:var(--muted);line-height:1.8}
.asset-form-error{margin:0;padding:10px 12px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7}
@media(max-width:700px){.asset-reuse-form .dialog-actions{flex-wrap:wrap}.asset-reuse-form .dialog-actions .btn{flex:1}}
</style>
