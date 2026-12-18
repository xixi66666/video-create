<script setup lang="ts">
import {computed} from 'vue'
import Icon from './Icon.vue'
import type {Asset} from '../lib/domain'
import {assetMetadata,reuseBlockedReason,rightsStatusBadge,rightsStatusNames} from '../lib/asset-library'
import {PORTRAIT_VIEWS,PORTRAIT_VIEW_NAMES,isPortraitImageAsset,type PortraitView,type PortraitViews} from '../lib/character-library'

const props=withDefaults(defineProps<{assets:Asset[];views?:PortraitViews;disabled?:boolean}>(),{views:()=>({}),disabled:false})
const emit=defineEmits<{change:[view:PortraitView,assetId:string]}>()

const imageAssets=computed(()=>props.assets.filter(asset=>isPortraitImageAsset(asset)))
const rows=computed(()=>PORTRAIT_VIEWS.map(view=>{
 const assetId=typeof props.views?.[view]==='string'?props.views[view]!.trim():''
 const asset=assetId?props.assets.find(item=>item.id===assetId):undefined
 const meta=asset?assetMetadata(asset):null
 const image=!!asset&&isPortraitImageAsset(asset)
 const missing=!!assetId&&!asset
 const blocked=asset&&image?reuseBlockedReason(asset,props.assets):''
 const unavailable=!!assetId&&!imageAssets.value.some(item=>item.id===assetId)
 return {view,label:PORTRAIT_VIEW_NAMES[view],assetId,asset,meta,image,missing,blocked,unavailable}
}))

function onChange(view:PortraitView,event:Event){
 const value=(event.target as HTMLSelectElement).value
 emit('change',view,value)
}
</script>
<template>
<div class="portrait-views-editor">
 <div class="portrait-views-note">
  <Icon name="Images" :size="14"/>
  <span>支持正面、侧面、全身、表情、服装五个视图，可选填；每张只能绑定当前工作区现有图片。旧「肖像图片素材」等价于正面视图。更换任意视图会自动取消「允许肖像复用」勾选，需要重新确认；启用授权时全部视图都必须逐张已授权（APPROVED）且根授权有效。</span>
 </div>
 <div class="portrait-views-grid">
  <article v-for="row in rows" :key="row.view" class="portrait-view-card" :data-view="row.view">
   <header class="portrait-view-head">
    <b>{{row.label}}</b>
    <small>{{row.view}}</small>
   </header>
   <div class="portrait-view-preview">
    <img v-if="row.image&&row.asset" :src="row.asset.fileRef" :alt="row.label+'视图预览'" loading="lazy">
    <span v-else class="portrait-view-empty">
     <Icon :name="row.missing?'AlertCircle':'UserRoundCheck'" :size="22"/>
     <small>{{row.missing?'素材已缺失或不在当前工作区':row.assetId?'不可用或非图片素材':'未绑定'+row.label+'视图'}}</small>
    </span>
   </div>
   <label class="portrait-view-select">视图素材
    <select :value="row.assetId" :data-view="row.view" :aria-label="row.label+'视图素材'" :disabled="disabled" @change="onChange(row.view,$event)">
     <option value="">不绑定{{row.label}}视图</option>
     <option v-if="row.unavailable" :value="row.assetId">不可用或非图片素材：{{row.assetId}}</option>
     <option v-for="asset in imageAssets" :key="asset.id" :value="asset.id">{{asset.name}} · {{rightsStatusNames[assetMetadata(asset).rightsStatus]}}</option>
    </select>
   </label>
   <template v-if="row.asset&&row.meta">
    <div class="portrait-view-badges">
     <span :class="['badge',rightsStatusBadge(row.meta.rightsStatus)]">{{rightsStatusNames[row.meta.rightsStatus]}}</span>
     <span class="portrait-source-tag" :title="row.asset.source">来源：{{row.asset.source||'未填写'}}</span>
    </div>
    <p v-if="row.meta.rightsNote" class="portrait-view-rights" :title="row.meta.rightsNote">授权说明：{{row.meta.rightsNote}}</p>
    <p v-if="row.blocked" class="portrait-view-blocked" role="note"><Icon name="AlertCircle" :size="12"/>复用检查：{{row.blocked}}</p>
   </template>
  </article>
 </div>
</div>
</template>
<style scoped>
.portrait-views-editor{display:flex;flex-direction:column;gap:12px;min-width:0}
.portrait-views-note{display:flex;align-items:flex-start;gap:7px;margin:0;padding:9px 11px;border-radius:8px;background:#f6f8fc;border:1px solid #e7ebf5;color:#5b667b;font-size:10px;line-height:1.7}
.portrait-views-note svg{margin-top:2px;flex:none}
.portrait-views-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:12px;min-width:0}
.portrait-view-card{display:flex;flex-direction:column;gap:8px;border:1px solid #e6e9f0;border-radius:10px;padding:11px;background:#fbfcfe;min-width:0}
.portrait-view-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px}
.portrait-view-head b{font-size:12px;color:#2f3848}
.portrait-view-head small{font-size:9px;color:#8c93a8;font-family:Consolas,monospace}
.portrait-view-preview{width:100%;aspect-ratio:4/3;border-radius:8px;overflow:hidden;background:#f0f2f8;display:flex;align-items:center;justify-content:center;border:1px solid #e7eaf2}
.portrait-view-preview img{width:100%;height:100%;object-fit:cover;display:block}
.portrait-view-empty{display:flex;flex-direction:column;align-items:center;gap:5px;color:#8c93a8;text-align:center;padding:8px;font-size:9px;line-height:1.5;overflow-wrap:anywhere}
.portrait-view-select{display:flex;flex-direction:column;gap:4px;font-size:10px;color:#5b667b;min-width:0}
.portrait-view-select select{width:100%;min-width:0;font-size:11px;padding:6px 7px;min-height:32px}
.portrait-view-badges{display:flex;align-items:center;flex-wrap:wrap;gap:5px;min-width:0}
.portrait-source-tag{font-size:9px;line-height:1.5;color:#5f6880;background:#f1f3f8;border-radius:4px;padding:2px 5px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.portrait-view-rights,.portrait-view-blocked{margin:0;font-size:9px;line-height:1.55;overflow-wrap:anywhere}
.portrait-view-rights{color:#6f788b;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.portrait-view-blocked{display:flex;align-items:flex-start;gap:4px;color:#9a6332;background:#fff7ec;border-radius:6px;padding:5px 6px}
.portrait-view-blocked svg{margin-top:1px;flex:none}
@media(max-width:720px){.portrait-views-grid{grid-template-columns:1fr}}
@media(max-width:420px){.portrait-views-grid{grid-template-columns:1fr}}
</style>
