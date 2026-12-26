<script setup lang="ts">
import {computed,watch} from 'vue'
import type {VisualCharacter} from '../lib/visual-candidates'
import type {ImageReferenceDraft,VideoReferenceDraft,AudioReferenceDraft} from '../lib/local-reference'
import type {GuideDraft} from '../lib/shot-guide'
import {composeH3Prompt,h3ReferencePreview,hasGeneratedPromptBlock,missingPromptTags,promptTagRequirements,type PromptBuildInput} from '../lib/h3-prompt'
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
const imagePreview=computed(()=>h3ReferencePreview(input.value))
const mediaPreview=computed(()=>{
 const items:{key:string;tag:string;text:string;scope:string}[]=[]
 for(const [index,item] of props.videoReferences.entries())items.push({key:`video-${index}-${item.candidateId}`,tag:`<Video ${index+1}>`,text:`视频参考 · ${props.candidateNames[item.candidateId]??item.candidateId}`,scope:'参考主体动作、镜头运动与节奏。'})
 for(const [index,item] of props.audioReferences.entries())items.push({key:`audio-${index}-${item.assetId}`,tag:`<Audio ${index+1}>`,text:`音频参考 · ${props.audioNames[item.assetId]??item.assetId}`,scope:'参考台词、说话人与语气。'})
 if(props.legacyAudio)items.push({key:`legacy-${props.audioReferences.length}`,tag:`<Audio ${props.audioReferences.length+1}>`,text:'历史单台词音轨',scope:'旧路径台词参考（说话人与口型）；提交前仍按当前音轨核对。'})
 return items
})
function writeTags(){prompt.value=composeH3Prompt(prompt.value,input.value)}
watch(input,next=>{
 if(!hasGeneratedPromptBlock(prompt.value))return
 const updated=composeH3Prompt(prompt.value,next)
 if(updated!==prompt.value)prompt.value=updated
},{deep:true})
</script>

<template>
 <div class="h3-prompt-panel">
  <div class="h3-prompt-head">
   <div class="h3-prompt-title">
    <span class="h3-prompt-icon" aria-hidden="true"><Icon name="Sparkles" :size="15"/></span>
    <div>
     <b>H3 参考分工、顺序预览与提示词标签</b>
     <p>图片按加入顺序绑定 &lt;Picture n&gt;：角色参考只约束指定角色外观，场景参考只约束空间、固定道具与光色且不锁定视角，目标机位参考只约束构图、景别与透视且不替换人物（每批最多 1 张）。如果只有角色图和目标机位图两张，会自动按双图法提示：角色图只看身份与服饰、忽略其背景机位，机位图同时参考环境布局、遮挡与光色。可一键写入或更新标签，保留手写动作描述；只设置时间轴引导时无需标签。</p>
    </div>
   </div>
   <button class="btn" type="button" data-role="write-prompt-tags" @click="writeTags"><Icon name="Braces" :size="14"/>写入 / 更新标签与人物特征</button>
  </div>
  <section class="h3-order-preview" aria-label="参考顺序预览">
   <div class="h3-order-head"><b>参考顺序预览</b><small>按加入顺序绑定标签；删除、重排或修改用途后，已写入的标签块会自动同步，不残留旧绑定。</small></div>
   <ol v-if="imagePreview.length" class="h3-order-list">
    <li v-for="item in imagePreview" :key="item.key" :data-order-ref="item.tag" :data-role="item.role">
     <span class="h3-order-line"><span class="h3-summary-tag">{{item.tag}}</span><span class="h3-order-main">{{item.name}} · {{item.roleName}}</span></span>
     <small class="h3-order-binding">{{item.binding}}</small>
     <small class="h3-order-scope">{{item.scope}}</small>
    </li>
   </ol>
   <p v-else class="h3-order-empty">尚未添加图片参考；添加后在此显示标签顺序、中文分工和角色绑定。</p>
   <ul v-if="mediaPreview.length" class="h3-order-media">
    <li v-for="item in mediaPreview" :key="item.key" :data-order-media="item.tag"><span class="h3-order-line"><span class="h3-summary-tag">{{item.tag}}</span><span class="h3-order-main">{{item.text}}</span></span><small class="h3-order-scope">{{item.scope}}</small></li>
   </ul>
  </section>
  <ul v-if="tagCount" class="h3-tag-list" aria-label="提示词必需标签">
   <li v-for="item in requirements" :key="item.tag" :class="{missing:missing.includes(item.tag)}" :data-tag="item.tag"><code>{{item.tag}}</code><span>{{item.label}} · {{missing.includes(item.tag)?'提示词中尚未出现':'已出现'}}</span></li>
  </ul>
  <p v-if="missing.length" class="h3-tag-warning" role="status"><Icon name="AlertCircle" :size="13"/>提示词缺少标签：{{missing.join('、')}}。后端提交时也会校验模板、标签与素材归属。</p>
  <p v-else-if="tagCount" class="h3-tag-ok" role="status"><Icon name="CheckCircle2" :size="13"/>已包含全部必需标签；仍请检查角色特征、台词说明并人工核对生成结果。</p>
  <p class="h3-tag-note">参考分工与标签只用于提示模型，不保证人物一致、场景不变或目标机位达到；生成后仍需逐镜核对。<template v-if="guides.length">时间轴引导已单独列出（无需标签），引导不等于口型或动作通过。</template></p>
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
.h3-order-preview{margin-top:10px;padding:10px 12px;border:1px solid #E3E7F1;border-radius:11px;background:#F8F9FD;min-width:0}
.h3-order-head{display:flex;align-items:baseline;justify-content:space-between;gap:4px 10px;flex-wrap:wrap;min-width:0}
.h3-order-head b{font-size:12px;font-weight:650;color:#3A4360}
.h3-order-head small{font-size:11px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere}
.h3-order-list,.h3-order-media{display:grid;gap:6px;margin:8px 0 0;padding:0;list-style:none;min-width:0}
.h3-order-list li,.h3-order-media li{display:grid;gap:2px;min-width:0;padding:7px 9px;border:1px solid #E3E7F1;border-radius:9px;background:#fff;overflow-wrap:anywhere;word-break:break-word}
.h3-order-line{display:flex;align-items:flex-start;gap:5px;flex-wrap:wrap;min-width:0}
.h3-summary-tag{display:inline-block;flex:none;padding:0 5px;border-radius:4px;background:var(--soft,#EEEDFF);color:#3B30C7;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:600}
.h3-order-main{min-width:0;font-size:12px;line-height:1.5;font-weight:600;color:#2B3350;overflow-wrap:anywhere}
.h3-order-binding,.h3-order-scope{display:block;font-size:11px;line-height:1.5;color:var(--muted,#596781);overflow-wrap:anywhere}
.h3-order-binding{color:#4A5360}
.h3-order-empty{margin:8px 0 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.h3-order-media{margin-top:6px}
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
