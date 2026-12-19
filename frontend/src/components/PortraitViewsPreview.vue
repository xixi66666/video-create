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
 <p v-if="issues.length" class="portrait-preview-issue" role="alert"><Icon name="AlertCircle" :size="13"/><span>{{issues.join('；')}}</span></p>
</div>
</template>
<style scoped>
.portrait-views-preview{display:flex;flex-direction:column;gap:8px;min-width:0;max-width:100%}
.portrait-preview-strip{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px;min-width:0;max-width:100%}
.portrait-preview-item{display:flex;flex:1 1 48px;flex-direction:column;gap:4px;min-width:40px;max-width:100%;text-align:center}
.portrait-preview-thumb{display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:1/1;padding:0;overflow:hidden;border:1px solid var(--line,#DFE5F0);border-radius:10px;background:#F1F4FA;color:#7D88A0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.5)}
button.portrait-preview-thumb{cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .15s}
button.portrait-preview-thumb:hover{border-color:#B9B3F5;box-shadow:0 4px 10px rgba(81,70,229,.12)}
button.portrait-preview-thumb:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.portrait-preview-thumb img{display:block;width:100%;height:100%;object-fit:cover}
.portrait-preview-thumb.placeholder{background:#F5F7FB;border-style:dashed;color:#8D97AA}
.portrait-preview-label{font-size:12px;font-weight:600;line-height:1.35;color:#3B4760;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.portrait-preview-source{font-size:12px;line-height:1.4;color:#7B8599;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.portrait-preview-warning{display:block;font-size:12px;line-height:1.35;color:#9A3A2A;background:#FDEEE9;border-radius:6px;padding:2px 4px;overflow-wrap:anywhere}
.portrait-preview-empty{margin:0;font-size:12px;line-height:1.6}
.portrait-preview-issue{display:flex;align-items:flex-start;gap:6px;margin:0;padding:8px 10px;border:1px solid #F4D4CB;border-radius:9px;background:#FDF3EF;color:#963A29;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.portrait-preview-issue svg{margin-top:2px;flex:none}
@media(max-width:520px){
 .portrait-preview-strip{gap:6px}
 .portrait-preview-item{flex-basis:44px;min-width:36px}
}
@media(prefers-reduced-motion:reduce){
 button.portrait-preview-thumb{transition:none}
}
</style>
