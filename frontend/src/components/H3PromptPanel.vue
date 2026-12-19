<script setup lang="ts">
import {computed} from 'vue'
import type {VisualCharacter} from '../lib/visual-candidates'
import type {ImageReferenceDraft,VideoReferenceDraft,AudioReferenceDraft} from '../lib/local-reference'
import type {GuideDraft} from '../lib/shot-guide'
import {composeH3Prompt,missingPromptTags,promptTagRequirements,type PromptBuildInput} from '../lib/h3-prompt'
import Icon from './Icon.vue'

const props=defineProps<{
 references:ImageReferenceDraft[]
 videoReferences:VideoReferenceDraft[]
 audioReferences:AudioReferenceDraft[]
 guides:GuideDraft[]
 characters:VisualCharacter[]
 legacyAudio?:boolean
 audioNames:Record<string,string>
 candidateNames:Record<string,string>
}>()
const prompt=defineModel<string>('prompt',{required:true})

const input=computed<PromptBuildInput>(()=>({
 references:props.references,
 videoReferences:props.videoReferences,
 audioReferences:props.audioReferences,
 guides:props.guides,
 characters:props.characters,
 legacyAudio:props.legacyAudio,
 names:props.audioNames,
 candidateNames:props.candidateNames,
}))
const requirements=computed(()=>promptTagRequirements(input.value).all)
const missing=computed(()=>missingPromptTags(prompt.value,input.value))
const tagCount=computed(()=>requirements.value.length)
function writeTags(){prompt.value=composeH3Prompt(prompt.value,input.value)}
</script>

<template>
 <div class="h3-prompt-panel">
  <div class="h3-prompt-head">
   <div class="h3-prompt-title">
    <span class="h3-prompt-icon" aria-hidden="true"><Icon name="Sparkles" :size="15"/></span>
    <div>
     <b>H3 提示词标签与人物特征</b>
     <p>按图片、视频、音轨顺序生成 &lt;Picture n&gt;、&lt;Video n&gt;、&lt;Audio n&gt; 与角色特征；可一键写入或更新，仍可手工编辑。仅 guides 时无需标签。</p>
    </div>
   </div>
   <button class="btn" type="button" data-role="write-prompt-tags" @click="writeTags"><Icon name="Braces" :size="14"/>写入 / 更新标签与人物特征</button>
  </div>
  <ul v-if="tagCount" class="h3-tag-list" aria-label="提示词必需标签">
   <li v-for="item in requirements" :key="item.tag" :class="{missing:missing.includes(item.tag)}" :data-tag="item.tag"><code>{{item.tag}}</code><span>{{item.label}} · {{missing.includes(item.tag)?'提示词中尚未出现':'已出现'}}</span></li>
  </ul>
  <p v-if="missing.length" class="h3-tag-warning" role="status"><Icon name="AlertCircle" :size="13"/>提示词缺少标签：{{missing.join('、')}}。后端提交时也会校验模板、标签与素材归属。</p>
  <p v-else-if="tagCount" class="h3-tag-ok" role="status"><Icon name="CheckCircle2" :size="13"/>已包含全部必需标签；仍请检查角色特征与台词说明是否准确。</p>
  <p v-if="guides.length" class="h3-tag-note">时间轴引导已单独列出（无需标签），引导不等于口型通过。</p>
 </div>
</template>

<style scoped>
.h3-prompt-panel{min-width:0;margin-top:8px;padding:12px 14px;border:1px solid var(--line,#DFE5F0);border-radius:12px;background:var(--surface,#fff);color:var(--ink,#18213D);font-size:13px}
.h3-prompt-panel *{box-sizing:border-box}
.h3-prompt-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px 14px;flex-wrap:wrap;min-width:0}
.h3-prompt-title{display:flex;align-items:flex-start;gap:9px;flex:1 1 300px;min-width:0}
.h3-prompt-icon{display:grid;place-items:center;flex:none;width:30px;height:30px;border-radius:9px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.h3-prompt-title>div{min-width:0}
.h3-prompt-head b{display:block;font-size:13px;font-weight:650;line-height:1.4;color:var(--ink,#18213D)}
.h3-prompt-head p{margin:3px 0 0;max-width:620px;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.h3-prompt-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;margin:0;padding:0 12px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.h3-prompt-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.h3-prompt-panel .btn:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.h3-tag-list{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 0;padding:0;list-style:none;min-width:0}
.h3-tag-list li{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:4px 9px;border:1px solid #CFEBE0;border-radius:999px;background:#ECF8F3;color:#1F6F58;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.h3-tag-list li.missing{border-color:#F5DAD2;background:#FFF3EF;color:#9A3A2A}
.h3-tag-list code{padding:0 3px;border-radius:4px;background:rgba(24,33,61,.06);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:600}
.h3-tag-warning,.h3-tag-ok,.h3-tag-note{display:flex;align-items:flex-start;gap:6px;margin:8px 0 0;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.h3-tag-warning{padding:8px 10px;border:1px solid #F5DAD2;border-radius:9px;background:#FFF3EF;color:#9A3A2A}
.h3-tag-ok{padding:8px 10px;border:1px solid #CFEBE0;border-radius:9px;background:#F1FAF6;color:#1F6F58}
.h3-tag-warning svg,.h3-tag-ok svg{flex:none;margin-top:2px}
.h3-tag-note{color:var(--muted,#596781)}
@media(max-width:700px){
 .h3-prompt-panel{padding:10px 12px}
 .h3-prompt-head .btn{width:100%;min-height:42px}
 .h3-tag-list li{border-radius:9px}
}
@media(prefers-reduced-motion:reduce){.h3-prompt-panel .btn{transition:none}}
</style>
