<script setup lang="ts">
import {computed,ref,watch} from 'vue'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import {assetMetadata,MAX_ASSET_RIGHTS_NOTE,MAX_ASSET_TAGS,parseTags,RIGHTS_STATUSES,rightsStatusDescriptions,rightsStatusNames,validateAssetMetadataDraft,type AssetMetadataPayload,type RightsStatus} from '../lib/asset-library'
import type {Asset} from '../lib/domain'

const props=withDefaults(defineProps<{open:boolean;asset:Asset|null;saving?:boolean;error?:string}>(),{saving:false,error:''})
const emit=defineEmits<{close:[];save:[payload:AssetMetadataPayload]}>()
const tagsText=ref(''),rightsStatus=ref<RightsStatus>('PENDING'),rightsNote=ref(''),localError=ref('')
const meta=computed(()=>props.asset?assetMetadata(props.asset):null)
const parsedCount=computed(()=>parseTags(tagsText.value).length)

watch([()=>props.open,()=>props.asset?.id],([open])=>{
 if(!open)return
 const value=meta.value??{tags:[],rightsStatus:'PENDING' as RightsStatus,rightsNote:''}
 tagsText.value=value.tags.join('，');rightsStatus.value=value.rightsStatus;rightsNote.value=value.rightsNote;localError.value=''
})

function close(){if(!props.saving)emit('close')}
function submit(){
 if(!props.asset||props.saving)return
 const result=validateAssetMetadataDraft(props.asset.id,{tagsText:tagsText.value,rightsStatus:rightsStatus.value,rightsNote:rightsNote.value})
 if(!result.ok){localError.value=result.error;return}
 localError.value='';emit('save',result.value)
}
</script>
<template>
<Dialog :open="open" title="编辑素材信息" @close="close">
 <form class="form-stack asset-metadata-form" @submit.prevent="submit">
  <div v-if="asset" class="asset-edit-head">
   <span class="asset-edit-icon" aria-hidden="true"><Icon name="SlidersHorizontal" :size="17"/></span>
   <div>
    <b>{{asset.name}}</b>
    <small class="muted">来源：{{asset.source}}<template v-if="asset.originAssetId"> · 根素材 {{asset.originAssetId}}</template></small>
   </div>
  </div>
  <div class="asset-form-row">
   <label>标签<input v-model="tagsText" placeholder="用逗号分隔，例如：封面、古风、可复用" aria-label="素材标签" maxlength="400"><small>用逗号、顿号或分号分隔；最多 {{MAX_ASSET_TAGS}} 个，已识别 {{parsedCount}} 个，重复和空白会自动去除。</small></label>
   <label>授权状态<select v-model="rightsStatus" aria-label="授权状态"><option v-for="status in RIGHTS_STATUSES" :key="status" :value="status">{{rightsStatusNames[status]}}</option></select><small>{{rightsStatusDescriptions[rightsStatus]}}</small></label>
  </div>
  <label>授权用途说明<span v-if="rightsStatus==='APPROVED'" class="required">*</span><textarea v-model="rightsNote" rows="4" :maxlength="MAX_ASSET_RIGHTS_NOTE" placeholder="例如：仅用于本工作区跨作品复用，已核对来源与使用范围" aria-label="授权用途说明"/><small>选择「已授权」时必填。这里只代表允许在本工作区内跨作品复用素材原件，不等于声音克隆，也不等于对外发布授权。</small></label>
  <p v-if="localError||error" class="asset-form-error" role="alert"><Icon name="AlertCircle" :size="15"/><span>{{localError||error}}</span></p>
  <div class="dialog-actions asset-form-actions"><button type="button" class="btn" :disabled="saving" @click="close"><Icon name="X" :size="14"/>取消</button><button type="submit" class="btn primary" :disabled="saving"><Icon name="Save" :size="14"/>{{saving?'保存中…':'保存修改'}}</button></div>
 </form>
</Dialog>
</template>
<style scoped>
.asset-metadata-form{--a-ink:var(--ink,#18213D);--a-muted:var(--muted,#596781);--a-line:var(--line,#DFE5F0);--a-accent:var(--accent,#5146E5);--a-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;gap:16px;min-width:0;color:var(--a-ink)}
.asset-edit-head{display:flex;align-items:flex-start;gap:11px;min-width:0;padding:12px 14px;border:1px solid #E6EAF3;border-radius:12px;background:#F8F9FC}
.asset-edit-icon{display:grid;place-items:center;width:34px;height:34px;flex:none;border-radius:10px;background:var(--a-soft);color:var(--a-accent)}
.asset-edit-head>div{display:flex;flex-direction:column;gap:4px;min-width:0}
.asset-edit-head b{font-size:15px;font-weight:650;line-height:1.45;color:var(--a-ink);overflow-wrap:anywhere}
.asset-edit-head small{font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.asset-form-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(170px,.62fr);gap:14px;align-items:start;min-width:0}
.asset-metadata-form label{display:flex;flex-direction:column;gap:7px;min-width:0;margin:0;font-size:14px;font-weight:600;line-height:1.45;color:#33405B}
.asset-metadata-form label>small{display:block;margin:0;font-size:12px;font-weight:400;line-height:1.7;color:var(--a-muted);overflow-wrap:anywhere}
.asset-metadata-form input,.asset-metadata-form select,.asset-metadata-form textarea{display:block;width:100%;min-width:0;max-width:100%;margin:0;padding:9px 12px;border:1px solid var(--a-line);border-radius:10px;background:#fff;color:var(--a-ink);font:inherit;font-size:14px;font-weight:400;line-height:1.55;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.asset-metadata-form input,.asset-metadata-form select{min-height:42px}
.asset-metadata-form textarea{min-height:112px;resize:vertical}
.asset-metadata-form input::placeholder,.asset-metadata-form textarea::placeholder{color:#8B94A7}
.asset-metadata-form input:focus-visible,.asset-metadata-form select:focus-visible,.asset-metadata-form textarea:focus-visible{outline:none;border-color:var(--a-accent);box-shadow:0 0 0 3px rgba(81,70,229,.15)}
.asset-metadata-form input:disabled,.asset-metadata-form select:disabled,.asset-metadata-form textarea:disabled{background:#F4F6FA;color:#8A93A7}
.asset-metadata-form .required{margin-left:3px;color:#B23E2B;font-weight:700}
.asset-form-error{display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border:1px solid #F4D4CB;border-radius:10px;background:#FDF3EF;color:#963A29;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.asset-form-error svg{margin-top:2px;flex:none}
.asset-form-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap;padding-top:2px}
.asset-metadata-form .btn{display:inline-flex;flex:0 1 auto;align-items:center;justify-content:center;gap:6px;min-height:42px;padding:0 16px;border:1px solid var(--a-line);border-radius:10px;background:#fff;color:#34405A;font:inherit;font-size:14px;font-weight:600;line-height:1.3;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s,box-shadow .15s}
.asset-metadata-form .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.asset-metadata-form .btn.primary{border-color:var(--a-accent);background:var(--a-accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.18)}
.asset-metadata-form .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.asset-metadata-form .btn:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
.asset-metadata-form .btn:focus-visible{outline:2px solid var(--a-accent);outline-offset:2px}
@media(max-width:640px){
 .asset-form-row{grid-template-columns:minmax(0,1fr)}
 .asset-metadata-form input,.asset-metadata-form select,.asset-metadata-form textarea{font-size:16px;min-height:44px}
 .asset-metadata-form textarea{min-height:120px}
 .asset-form-actions{flex-direction:column-reverse;align-items:stretch}
 .asset-form-actions .btn{width:100%;min-height:44px}
}
@media(prefers-reduced-motion:reduce){
 .asset-metadata-form input,.asset-metadata-form select,.asset-metadata-form textarea,.asset-metadata-form .btn{transition:none}
}
</style>
