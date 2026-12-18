<script setup lang="ts">
import {computed} from 'vue'
import Icon from './Icon.vue'
import type {Asset,CharacterProfile} from '../lib/domain'
import {portraitAuthorizationIssues,portraitViewPreviews,portraitViewStates} from '../lib/character-library'

const props=defineProps<{profile:CharacterProfile;assets:Asset[]}>()
const emit=defineEmits<{preview:[asset:Asset]}>()

const previews=computed(()=>portraitViewPreviews(props.profile,props.assets))
const states=computed(()=>portraitViewStates(props.profile,props.assets))
const issues=computed(()=>portraitAuthorizationIssues(props.profile,props.assets))
const stateByView=computed(()=>Object.fromEntries(states.value.map(state=>[state.view,state])))

function open(asset?:Asset){if(asset)emit('preview',asset)}
</script>
<template>
<div class="portrait-views-preview">
 <div v-if="previews.length" class="portrait-preview-strip">
  <div v-for="item in previews" :key="item.view" class="portrait-preview-item">
   <button v-if="item.image&&item.asset" type="button" class="portrait-preview-thumb" :aria-label="'预览'+item.label+'视图：'+profile.name" @click="open(item.asset)">
    <img :src="item.asset.fileRef" loading="lazy" alt="">
   </button>
   <span v-else class="portrait-preview-thumb placeholder" :title="item.missing?'素材缺失':'非图片素材'"><Icon :name="item.missing?'AlertCircle':'UserRoundCheck'" :size="18"/></span>
   <span class="portrait-preview-label">{{item.label}}</span>
   <span v-if="item.asset" class="portrait-preview-source" :title="item.asset.source">来源：{{item.asset.source||'未填写'}}</span>
   <span v-if="stateByView[item.view]?.reuseBlocked&&profile.portraitAllowed" class="portrait-preview-warning" role="note">授权不可用</span>
  </div>
 </div>
 <p v-else class="portrait-preview-empty muted small">未绑定肖像视图</p>
 <p v-if="issues.length" class="portrait-preview-issue" role="alert"><Icon name="AlertCircle" :size="12"/>{{issues.join('；')}}</p>
</div>
</template>
<style scoped>
.portrait-views-preview{display:flex;flex-direction:column;gap:6px;min-width:0}
.portrait-preview-strip{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:7px;min-width:0}
.portrait-preview-item{display:flex;flex-direction:column;gap:3px;min-width:0;text-align:center}
.portrait-preview-thumb{width:100%;aspect-ratio:1/1;border-radius:7px;overflow:hidden;border:1px solid #e6e9f0;background:#f2f3f8;padding:0;display:flex;align-items:center;justify-content:center;color:#8c93a8}
button.portrait-preview-thumb{cursor:pointer}
.portrait-preview-thumb img{width:100%;height:100%;object-fit:cover;display:block}
.portrait-preview-label{font-size:9px;font-weight:600;color:#4c566a}
.portrait-preview-source{font-size:8px;line-height:1.4;color:#8a917f;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.portrait-preview-warning{font-size:8px;line-height:1.4;color:#a04428;background:#fff2ed;border-radius:4px;padding:1px 3px}
.portrait-preview-empty{margin:0}
.portrait-preview-issue{display:flex;align-items:flex-start;gap:5px;margin:0;padding:6px 8px;border-radius:6px;background:#fff2ed;color:#a04428;font-size:9px;line-height:1.6;overflow-wrap:anywhere}
.portrait-preview-issue svg{margin-top:2px;flex:none}
@media(max-width:520px){.portrait-preview-strip{grid-template-columns:repeat(3,minmax(0,1fr))}}
</style>
