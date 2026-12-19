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
  <button v-if="primary?.image&&primary.asset" type="button" class="character-portrait" :aria-label="'预览肖像：'+profile.name" @click="openPortrait()">
   <img :src="primary.asset.fileRef" loading="lazy" alt="">
   <span class="character-portrait-zoom" aria-hidden="true"><Icon name="Images" :size="13"/></span>
  </button>
  <span v-else class="character-portrait placeholder"><Icon :name="primary?.missing||portrait.missing?'AlertCircle':'UserRoundCheck'" :size="27"/><small>{{primary?.missing||portrait.missing?'肖像素材缺失':viewItems.length?'非图片素材':'未绑定肖像'}}</small></span>
  <div class="character-card-head">
   <div class="character-title"><b>{{profile.name}}</b><span class="badge neutral">v{{profile.revision}}</span></div>
   <div class="character-badges"><span :class="['badge',authorized?'success':'neutral']">{{authorization}}</span><span v-if="portraitAuthorizedInvalid" class="badge warning">肖像授权待复查</span></div>
   <small class="muted character-demographic">{{profile.ageGroup||'年龄感未填写'}}<template v-if="profile.faceShape"> · 脸型：{{profile.faceShape}}</template></small>
  </div>
 </div>
 <div v-if="profile.appearance" class="character-appearance-block"><span class="character-block-label">外观</span><p class="character-appearance">{{profile.appearance}}</p></div>
 <div v-if="voiceTraits.length||tags.length" class="character-chip-groups">
  <div v-if="voiceTraits.length" class="character-chips"><span class="character-chip-label">声音特质</span><span v-for="trait in voiceTraits" :key="trait" class="character-chip">{{trait}}</span></div>
  <div v-if="tags.length" class="character-chips"><span class="character-chip-label">标签</span><span v-for="tag in tags" :key="tag" class="character-chip">{{tag}}</span></div>
 </div>
 <div v-if="viewItems.length" class="character-card-views">
  <PortraitViewsPreview :profile="profile" :assets="assets" @preview="openPortrait"/>
 </div>
 <dl class="character-meta">
  <div><dt>声音绑定</dt><dd>{{voiceLabel}}<span v-if="profile.voiceAllowed" class="badge success">已授权克隆</span></dd></div>
  <div><dt>肖像素材</dt><dd>{{viewItems.length?`${viewItems.length} 个视图`:(portrait.asset?portrait.asset.name:(profile.portraitAssetId?'素材缺失或不可用':'未绑定'))}}<span v-if="profile.portraitAllowed" :class="['badge',portraitAuthorizedInvalid?'warning':'success']">{{portraitAuthorizedInvalid?'授权已失效':'已授权复用'}}</span></dd></div>
  <div><dt>来源</dt><dd><a v-if="sourceLink" :href="sourceLink" target="_blank" rel="noopener noreferrer" class="text-link"><Icon name="ExternalLink" :size="12"/>打开来源</a><span v-else-if="sourceHidden" class="muted character-plain-url">来源链接含临时敏感参数、片段或不安全，已隐藏</span><span v-else class="muted">未填写</span></dd></div>
  <div v-if="profile.rightsNote"><dt>授权说明</dt><dd>{{profile.rightsNote}}</dd></div>
 </dl>
 <div v-if="bindings.length" class="character-bindings">
  <p v-for="binding in bindings" :key="binding.projectId+binding.speaker" :class="['character-binding-line',{stale:binding.stale}]">
   <Icon :name="binding.stale?'AlertCircle':'Info'" :size="13"/>
   <span>「{{binding.projectTitle}}」{{binding.speaker}} 绑定 v{{binding.profileRevision??'?'}}<template v-if="binding.stale"> · 旧版本或授权已变化，正式合成前会被拒绝，请在作品选角中更新或移除</template></span>
  </p>
 </div>
 <div class="character-card-actions">
  <button type="button" class="btn" :disabled="!primary?.image||!primary?.asset" @click="openPortrait()"><Icon name="Images" :size="13"/>预览肖像</button>
  <button type="button" class="btn" :disabled="!serverReady||busy" @click="emit('edit',profile)"><Icon name="Pencil" :size="13"/>编辑</button>
  <button v-if="authorized" type="button" class="btn character-revoke-action" :disabled="!serverReady||busy" @click="emit('revoke',profile)"><Icon name="ShieldCheck" :size="13"/>撤销授权</button>
 </div>
</article>
</template>
<style scoped>
.character-card{--c-ink:var(--ink,#18213D);--c-muted:var(--muted,#596781);--c-line:var(--line,#DFE5F0);--c-accent:var(--accent,#5146E5);--c-soft:var(--soft,#EEEDFF);display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;padding:16px;border:1px solid var(--c-line);border-radius:14px;background:var(--surface,#fff);color:var(--c-ink);box-shadow:0 1px 2px rgba(24,33,61,.04);transition:border-color .16s,box-shadow .16s}
.character-card:hover{border-color:#D1D9EA;box-shadow:0 6px 18px rgba(24,33,61,.06)}
.character-card-top{display:flex;align-items:flex-start;gap:12px;min-width:0}
.character-portrait{position:relative;display:flex;align-items:center;justify-content:center;width:88px;height:88px;flex:none;padding:0;overflow:hidden;border:1px solid #E4E9F2;border-radius:13px;background:#EFF2F8;color:#7F8AA0;box-sizing:border-box}
button.character-portrait{cursor:pointer;transition:border-color .15s,box-shadow .15s}
button.character-portrait:hover{border-color:#B9B3F5;box-shadow:0 4px 12px rgba(81,70,229,.12)}
button.character-portrait:focus-visible{outline:2px solid var(--c-accent);outline-offset:2px}
.character-portrait img{display:block;width:100%;height:100%;object-fit:cover}
.character-portrait.placeholder{flex-direction:column;gap:5px;padding:8px;border-style:dashed;background:#F5F7FB;text-align:center}
.character-portrait.placeholder small{font-size:12px;line-height:1.4;overflow-wrap:anywhere}
.character-portrait-zoom{position:absolute;right:6px;bottom:6px;display:grid;place-items:center;width:24px;height:24px;border-radius:7px;background:rgba(24,33,61,.78);color:#fff;pointer-events:none}
.character-card-head{display:flex;flex:1;flex-direction:column;gap:6px;min-width:0}
.character-title{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.character-title b{min-width:0;font-size:16px;font-weight:650;line-height:1.4;letter-spacing:-.01em;color:var(--c-ink);overflow-wrap:anywhere}
.character-title .badge{flex:none;font-size:12px;line-height:1.45;padding:2px 7px;border-radius:6px;background:#EEF1F7;color:#5F6B83}
.character-badges{display:flex;gap:6px;flex-wrap:wrap;min-width:0}
.character-badges .badge{font-size:12px;line-height:1.45;padding:3px 8px;border-radius:6px}
.character-demographic{font-size:13px;line-height:1.6;color:#68748B;overflow-wrap:anywhere}
.character-appearance-block{display:flex;align-items:flex-start;gap:8px;min-width:0;padding:10px 12px;border:1px solid #E9EDF5;border-radius:10px;background:#F8F9FC}
.character-block-label{flex:none;font-size:12px;font-weight:600;line-height:1.7;color:#7A859B}
.character-appearance{margin:0;min-width:0;font-size:13px;line-height:1.7;color:#4F5C74;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.character-chip-groups{display:flex;flex-direction:column;gap:7px;min-width:0}
.character-chips{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.character-chip-label{flex:none;margin-right:2px;font-size:12px;line-height:1.5;color:#7A859B}
.character-chip{max-width:100%;padding:3px 8px;border-radius:6px;background:#F0F2F7;color:#55617A;font-size:12px;line-height:1.45;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.character-card-views{min-width:0;padding:10px;border:1px solid #E9EDF5;border-radius:11px;background:#F8F9FC}
.character-meta{display:flex;flex-direction:column;gap:0;margin:0;min-width:0;border-top:1px solid #EEF1F6}
.character-meta>div{display:flex;align-items:flex-start;gap:10px;min-width:0;padding:8px 0;border-bottom:1px solid #F1F3F8}
.character-meta>div:last-child{border-bottom:0;padding-bottom:0}
.character-meta dt{flex:none;width:58px;font-size:12px;font-weight:600;line-height:1.7;color:#7A859B}
.character-meta dd{display:flex;flex:1;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;margin:0;font-size:13px;line-height:1.65;color:#45516A;overflow-wrap:anywhere}
.character-meta dd .badge{font-size:12px;line-height:1.45;padding:2px 7px;border-radius:6px}
.character-meta .text-link{display:inline-flex;align-items:center;gap:4px;color:var(--c-accent);font-size:13px;font-weight:600;text-decoration:none}
.character-meta .text-link:hover{text-decoration:underline}
.character-plain-url{font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.character-bindings{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px 12px;border:1px solid #F0DCC0;border-radius:10px;background:#FFF9EF}
.character-binding-line{display:flex;align-items:flex-start;gap:6px;margin:0;font-size:12px;line-height:1.65;color:#6F552A;overflow-wrap:anywhere}
.character-binding-line svg{margin-top:2px;flex:none}
.character-binding-line.stale{color:#8B4A1E}
.character-card-actions{display:flex;gap:8px;flex-wrap:wrap;width:100%;margin-top:auto;padding-top:2px}
.character-card-actions .btn{display:inline-flex;flex:1 1 auto;align-items:center;justify-content:center;gap:5px;min-height:40px;padding:0 10px;border:1px solid var(--c-line);border-radius:10px;background:#fff;color:#35415C;font:inherit;font-size:13px;font-weight:600;line-height:1.3;white-space:nowrap;cursor:pointer;box-sizing:border-box;transition:background .15s,border-color .15s}
.character-card-actions .btn:hover:not(:disabled){border-color:#C5CCDE;background:#F5F7FB}
.character-card-actions .btn:focus-visible{outline:2px solid var(--c-accent);outline-offset:2px}
.character-card-actions .btn:disabled{opacity:.48;cursor:not-allowed}
.character-card-actions .character-revoke-action{color:#8B4A1E}
.character-card-actions .character-revoke-action:hover:not(:disabled){border-color:#E7CDB0;background:#FFF8EE}
@media(max-width:700px){
 .character-card-actions .btn{min-height:44px}
}
@media(max-width:420px){
 .character-card{padding:14px;gap:11px}
 .character-portrait{width:78px;height:78px}
 .character-title b{font-size:15px}
 .character-card-top{gap:10px}
 .character-meta dt{width:54px}
}
@media(prefers-reduced-motion:reduce){
 .character-card,.character-card-actions .btn,button.character-portrait{transition:none}
}
</style>
