<script setup lang="ts">
import {computed} from 'vue'
import Icon from './Icon.vue'
import PortraitViewsPreview from './PortraitViewsPreview.vue'
import type {Asset,CharacterProfile,Project} from '../lib/domain'
import {portraitAuthorizationIssues,portraitPreview,portraitViewPreviews,primaryPortraitPreview,profileAuthorizationLabel,profileCastBindings,profileVoiceLabel,safeCandidateLink,type VoiceListRole} from '../lib/character-library'

const props=defineProps<{profile:CharacterProfile;assets:Asset[];voices:VoiceListRole[];projects:Project[];serverReady:boolean;busy:boolean}>()
const emit=defineEmits<{preview:[asset:Asset];edit:[profile:CharacterProfile];revoke:[profile:CharacterProfile]}>()

const portrait=computed(()=>portraitPreview(props.profile,props.assets))
const primary=computed(()=>primaryPortraitPreview(props.profile,props.assets))
const viewItems=computed(()=>portraitViewPreviews(props.profile,props.assets))
const portraitIssues=computed(()=>portraitAuthorizationIssues(props.profile,props.assets))
const authorization=computed(()=>profileAuthorizationLabel(props.profile))
const authorized=computed(()=>props.profile.voiceAllowed||props.profile.portraitAllowed)
const portraitAuthorizedInvalid=computed(()=>props.profile.portraitAllowed===true&&portraitIssues.value.length>0)
const sourceLink=computed(()=>safeCandidateLink(props.profile.sourceUrl))
const sourceHidden=computed(()=>!!props.profile.sourceUrl&&!sourceLink.value)
const bindings=computed(()=>profileCastBindings(props.profile,props.projects))
const voiceTraits=computed(()=>Array.isArray(props.profile.voiceTraits)?props.profile.voiceTraits:[])
const tags=computed(()=>Array.isArray(props.profile.tags)?props.profile.tags:[])
const voiceLabel=computed(()=>profileVoiceLabel(props.profile,props.voices))
function openPortrait(asset?:Asset){const target=asset??primary.value?.asset;if(target&&(target.type??'').toLowerCase().startsWith('image/'))emit('preview',target)}
</script>
<template>
<article class="character-card">
 <div class="character-card-top">
  <button v-if="primary?.image&&primary.asset" type="button" class="character-portrait" :aria-label="'预览肖像：'+profile.name" @click="openPortrait()"><img :src="primary.asset.fileRef" loading="lazy" alt=""></button>
  <span v-else class="character-portrait placeholder"><Icon :name="primary?.missing||portrait.missing?'AlertCircle':'UserRoundCheck'" :size="27"/><small>{{primary?.missing||portrait.missing?'肖像素材缺失':viewItems.length?'非图片素材':'未绑定肖像'}}</small></span>
  <div class="character-card-head">
   <div class="character-title"><b>{{profile.name}}</b><span class="badge neutral">v{{profile.revision}}</span></div>
   <div class="character-badges"><span :class="['badge',authorized?'success':'neutral']">{{authorization}}</span><span v-if="portraitAuthorizedInvalid" class="badge warning">肖像授权待复查</span></div>
   <small class="muted character-demographic">{{profile.ageGroup||'年龄感未填写'}}<template v-if="profile.faceShape"> · 脸型：{{profile.faceShape}}</template></small>
  </div>
 </div>
 <p v-if="profile.appearance" class="character-appearance">{{profile.appearance}}</p>
 <div v-if="voiceTraits.length" class="character-chips"><span class="character-chip-label">声音特质</span><span v-for="trait in voiceTraits" :key="trait" class="character-chip">{{trait}}</span></div>
 <div v-if="tags.length" class="character-chips"><span class="character-chip-label">标签</span><span v-for="tag in tags" :key="tag" class="character-chip">{{tag}}</span></div>
 <dl class="character-meta">
  <div><dt>声音绑定</dt><dd>{{voiceLabel}}<span v-if="profile.voiceAllowed" class="badge success">已授权克隆</span></dd></div>
  <div><dt>肖像素材</dt><dd>{{viewItems.length?`${viewItems.length} 个视图`:(portrait.asset?portrait.asset.name:(profile.portraitAssetId?'素材缺失或不可用':'未绑定'))}}<span v-if="profile.portraitAllowed" :class="['badge',portraitAuthorizedInvalid?'warning':'success']">{{portraitAuthorizedInvalid?'授权已失效':'已授权复用'}}</span></dd></div>
  <div><dt>来源</dt><dd><a v-if="sourceLink" :href="sourceLink" target="_blank" rel="noopener noreferrer" class="text-link"><Icon name="ExternalLink" :size="12"/>打开来源</a><span v-else-if="sourceHidden" class="muted character-plain-url">来源链接含临时敏感参数、片段或不安全，已隐藏</span><span v-else class="muted">未填写</span></dd></div>
  <div v-if="profile.rightsNote"><dt>授权说明</dt><dd>{{profile.rightsNote}}</dd></div>
 </dl>
 <div class="character-card-views">
  <PortraitViewsPreview :profile="profile" :assets="assets" @preview="openPortrait"/>
 </div>
 <div v-if="bindings.length" class="character-bindings">
  <p v-for="binding in bindings" :key="binding.projectId+binding.speaker" :class="['character-binding-line',{stale:binding.stale}]">
   <Icon :name="binding.stale?'AlertCircle':'Info'" :size="12"/>
   <span>「{{binding.projectTitle}}」{{binding.speaker}} 绑定 v{{binding.profileRevision??'?'}}<template v-if="binding.stale"> · 旧版本或授权已变化，正式合成前会被拒绝，请在作品选角中更新或移除</template></span>
  </p>
 </div>
 <div class="character-card-actions">
  <button type="button" class="btn" :disabled="!primary?.image||!primary?.asset" @click="openPortrait()"><Icon name="Images" :size="13"/>预览肖像</button>
  <button type="button" class="btn" :disabled="!serverReady||busy" @click="emit('edit',profile)"><Icon name="Pencil" :size="13"/>编辑</button>
  <button v-if="authorized" type="button" class="btn" :disabled="!serverReady||busy" @click="emit('revoke',profile)"><Icon name="ShieldCheck" :size="13"/>撤销授权</button>
 </div>
</article>
</template>
<style scoped>
.character-card{display:flex;flex-direction:column;gap:10px;background:#fff;border:1px solid #e8eaef;border-radius:12px;padding:16px;min-width:0}
.character-card-top{display:flex;gap:12px;align-items:flex-start;min-width:0}
.character-portrait{width:78px;height:78px;border-radius:10px;overflow:hidden;flex:none;border:1px solid #e6e8f0;background:#f2f3f8;padding:0}
button.character-portrait{cursor:pointer}
.character-portrait img{width:100%;height:100%;object-fit:cover;display:block}
.character-portrait.placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;color:#8c93a8;text-align:center;padding:6px}
.character-portrait.placeholder small{font-size:8px;line-height:1.4;overflow-wrap:anywhere}
.character-card-head{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
.character-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.character-title b{font-size:13px;color:#252d2a;overflow-wrap:anywhere}
.character-badges{display:flex;gap:5px;flex-wrap:wrap}
.character-demographic{font-size:10px;line-height:1.6;overflow-wrap:anywhere}
.character-appearance{margin:0;font-size:11px;line-height:1.75;color:#566074;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.character-chips{display:flex;align-items:center;flex-wrap:wrap;gap:5px}
.character-chip-label{font-size:9px;color:#8a917f;margin-right:2px}
.character-chip{font-size:9px;padding:2px 6px;border-radius:4px;background:#f0f1f6;color:#61687a;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.character-meta{margin:0;display:flex;flex-direction:column;gap:6px}
.character-meta>div{display:flex;gap:8px;font-size:10px;line-height:1.65}
.character-meta dt{flex:none;width:52px;color:#8a917f}
.character-meta dd{margin:0;min-width:0;color:#4c566a;overflow-wrap:anywhere;display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.character-plain-url{font-size:9px;overflow-wrap:anywhere}
.character-card-views{padding-top:8px;border-top:1px dashed #ecebe5;min-width:0}
.character-bindings{display:flex;flex-direction:column;gap:5px;padding-top:8px;border-top:1px dashed #ecebe5}
.character-binding-line{display:flex;align-items:flex-start;gap:5px;margin:0;font-size:10px;line-height:1.65;color:#5d6880;overflow-wrap:anywhere}
.character-binding-line svg{margin-top:2px}
.character-binding-line.stale{color:#8a5a2c}
.character-card-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:6px;width:100%}
.character-card-actions .btn{flex:1 1 auto;min-height:32px;padding:7px 9px;font-size:10px;gap:5px}
@media(max-width:700px){.character-card-actions .btn{flex:1 1 30%}}
</style>
