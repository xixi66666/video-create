<script setup lang="ts">
import {computed} from 'vue'
import type {VisualCharacter} from '../lib/visual-candidates'
import type {ImageReferenceDraft,VideoReferenceDraft,AudioReferenceDraft} from '../lib/local-reference'
import type {GuideDraft} from '../lib/shot-guide'
import {composeH3Prompt,missingPromptTags,promptTagRequirements,type PromptBuildInput} from '../lib/h3-prompt'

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
   <div>
    <b>H3 提示词标签与人物特征</b>
    <p>按图片、视频、音轨顺序生成 &lt;Picture n&gt;、&lt;Video n&gt;、&lt;Audio n&gt; 与角色特征；可一键写入或更新，仍可手工编辑。仅 guides 时无需标签。</p>
   </div>
   <button class="btn" type="button" data-role="write-prompt-tags" @click="writeTags">写入 / 更新标签与人物特征</button>
  </div>
  <ul v-if="tagCount" class="h3-tag-list" aria-label="提示词必需标签">
   <li v-for="item in requirements" :key="item.tag" :class="{missing:missing.includes(item.tag)}" :data-tag="item.tag"><code>{{item.tag}}</code> {{item.label}} · {{missing.includes(item.tag)?'提示词中尚未出现':'已出现'}}</li>
  </ul>
  <p v-if="missing.length" class="h3-tag-warning" role="status">提示词缺少标签：{{missing.join('、')}}。后端提交时也会校验模板、标签与素材归属。</p>
  <p v-else-if="tagCount" class="h3-tag-ok" role="status">已包含全部必需标签；仍请检查角色特征与台词说明是否准确。</p>
  <p v-if="guides.length" class="h3-tag-note">时间轴引导已单独列出（无需标签），引导不等于口型通过。</p>
 </div>
</template>

<style scoped>
.h3-prompt-panel{border:1px solid #e1e5ef;border-radius:10px;padding:10px;margin-top:8px;min-width:0}
.h3-prompt-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap}
.h3-prompt-head b{font-size:12px}.h3-prompt-head p{font-size:11px;line-height:1.6;color:#606a7a;margin:4px 0 0;max-width:560px}
.h3-tag-list{display:flex;gap:6px;flex-wrap:wrap;list-style:none;padding:0;margin:8px 0 0}
.h3-tag-list li{font-size:11px;background:#eef7ef;color:#2f5c38;border-radius:6px;padding:4px 7px}
.h3-tag-list li.missing{background:#fff0ee;color:#a23d34}
.h3-tag-list code{font-size:11px;font-weight:600}
.h3-tag-warning,.h3-tag-ok,.h3-tag-note{font-size:11px;line-height:1.6;margin:7px 0 0}
.h3-tag-warning{color:#a23d34}.h3-tag-ok{color:#2f5c38}.h3-tag-note{color:#606a7a}
@media(max-width:700px){.h3-prompt-head .btn{width:100%}}
</style>
