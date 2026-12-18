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
  <div v-if="asset" class="asset-edit-head"><b>{{asset.name}}</b><small class="muted">来源：{{asset.source}}<template v-if="asset.originAssetId"> · 根素材 {{asset.originAssetId}}</template></small></div>
  <label>标签<input v-model="tagsText" placeholder="用逗号分隔，例如：封面、古风、可复用" aria-label="素材标签" maxlength="400"><small>用逗号、顿号或分号分隔；最多 {{MAX_ASSET_TAGS}} 个，已识别 {{parsedCount}} 个，重复和空白会自动去除。</small></label>
  <label>授权状态<select v-model="rightsStatus" aria-label="授权状态"><option v-for="status in RIGHTS_STATUSES" :key="status" :value="status">{{rightsStatusNames[status]}}</option></select><small>{{rightsStatusDescriptions[rightsStatus]}}</small></label>
  <label>授权用途说明<span v-if="rightsStatus==='APPROVED'" class="required">*</span><textarea v-model="rightsNote" rows="4" :maxlength="MAX_ASSET_RIGHTS_NOTE" placeholder="例如：仅用于本工作区跨作品复用，已核对来源与使用范围" aria-label="授权用途说明"/><small>选择「已授权」时必填。这里只代表允许在本工作区内跨作品复用素材原件，不等于声音克隆，也不等于对外发布授权。</small></label>
  <p v-if="localError||error" class="asset-form-error" role="alert">{{localError||error}}</p>
  <div class="dialog-actions"><button type="button" class="btn" :disabled="saving" @click="close"><Icon name="X" :size="14"/>取消</button><button type="submit" class="btn primary" :disabled="saving"><Icon name="Save" :size="14"/>{{saving?'保存中…':'保存修改'}}</button></div>
 </form>
</Dialog>
</template>
<style scoped>
.asset-edit-head{display:flex;flex-direction:column;gap:6px;min-width:0}
.asset-edit-head b{font-size:13px;overflow-wrap:anywhere}
.asset-edit-head small{font-size:10px;line-height:1.7;overflow-wrap:anywhere}
.asset-form-error{margin:0;padding:10px 12px;border-radius:7px;background:#fff2ed;color:#a04428;font-size:11px;line-height:1.7}
@media(max-width:700px){.asset-metadata-form .dialog-actions{flex-wrap:wrap}.asset-metadata-form .dialog-actions .btn{flex:1}}
</style>
