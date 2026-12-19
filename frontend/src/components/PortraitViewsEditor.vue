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
  <Icon name="Images" :size="15"/>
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
    <p v-if="row.blocked" class="portrait-view-blocked" role="note"><Icon name="AlertCircle" :size="13"/><span>复用检查：{{row.blocked}}</span></p>
   </template>
  </article>
 </div>
</div>
</template>
<style scoped>
.portrait-views-editor{display:flex;flex-direction:column;gap:14px;min-width:0;max-width:100%}
.portrait-views-note{display:flex;align-items:flex-start;gap:8px;margin:0;padding:10px 12px;border:1px solid #E6EAF3;border-radius:10px;background:#F7F8FC;color:#5A667C;font-size:12px;line-height:1.7;overflow-wrap:anywhere}
.portrait-views-note svg{margin-top:2px;flex:none;color:var(--accent,#5146E5)}
.portrait-views-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;min-width:0}
.portrait-view-card{display:flex;flex-direction:column;gap:10px;min-width:0;padding:12px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:#FBFCFE;transition:border-color .15s,box-shadow .15s}
.portrait-view-card:focus-within{border-color:#C6C1F6;box-shadow:0 0 0 3px rgba(81,70,229,.08)}
.portrait-view-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.portrait-view-head b{font-size:14px;font-weight:650;line-height:1.4;color:var(--ink,#18213D)}
.portrait-view-head small{padding:2px 7px;border-radius:6px;background:#EEF1F7;color:#6C778E;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.45;white-space:nowrap}
.portrait-view-preview{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:16/10;max-height:172px;overflow:hidden;border:1px solid #E5E9F2;border-radius:10px;background:#EFF2F8}
.portrait-view-preview img{display:block;width:100%;height:100%;object-fit:cover}
.portrait-view-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:10px;color:#7F899E;text-align:center;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.portrait-view-empty small{font-size:12px}
.portrait-view-select{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:14px;font-weight:600;line-height:1.45;color:#3A4560}
.portrait-view-select select{display:block;width:100%;min-width:0;max-width:100%;min-height:40px;margin:0;padding:8px 30px 8px 11px;border:1px solid var(--line,#DFE5F0);border-radius:10px;background:#fff;color:var(--ink,#18213D);font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.portrait-view-select select:focus-visible{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.portrait-view-select select:disabled{background:#F4F6FA;color:#8A93A7;cursor:not-allowed}
.portrait-view-badges{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.portrait-view-badges .badge{font-size:12px;line-height:1.45;padding:3px 8px;border-radius:6px}
.portrait-source-tag{min-width:0;max-width:100%;padding:3px 8px;border-radius:6px;background:#EEF1F7;color:#5C6880;font-size:12px;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.portrait-view-rights,.portrait-view-blocked{margin:0;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.portrait-view-rights{color:#69758C;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.portrait-view-blocked{display:flex;align-items:flex-start;gap:6px;padding:8px 10px;border:1px solid #F0DCC0;border-radius:8px;background:#FFF8ED;color:#85551F}
.portrait-view-blocked svg{margin-top:2px;flex:none}
@media(max-width:720px){
 .portrait-views-grid{grid-template-columns:minmax(0,1fr)}
 .portrait-view-preview{max-height:none}
}
@media(max-width:640px){
 .portrait-views-grid{gap:10px}
 .portrait-view-select select{font-size:16px;min-height:44px}
}
@media(prefers-reduced-motion:reduce){
 .portrait-view-card,.portrait-view-select select{transition:none}
}
</style>
