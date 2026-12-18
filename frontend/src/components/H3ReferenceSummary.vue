<script setup lang="ts">
import {computed} from 'vue'
import type {VisualBatch} from '../lib/visual-candidates'
import {characterViewNames} from '../lib/visual-character'
import {frozenGuideSummary} from '../lib/shot-guide'

const props=defineProps<{batch?:VisualBatch;candidateNames:Record<string,string>;assetNames:Record<string,string>;fps?:number}>()
const names=computed(()=>({...props.assetNames,...props.candidateNames}))
const roleNames:Record<string,string>={CHARACTER:'人物参考',STYLE:'风格参考',GENERAL:'场景 / 一般参考',FIRST_FRAME:'首帧参考',LAST_FRAME:'尾帧参考'}
const viewName=(view:string|undefined)=>view&&view in characterViewNames?characterViewNames[view as keyof typeof characterViewNames]:view??''
const guideTexts=computed(()=>(props.batch?.guides??[]).map(guide=>frozenGuideSummary(guide,names.value,props.fps??24)))
const legacyDialogueAssetId=computed(()=>{const value=props.batch?.parameters?.dialogueAudioAssetId;return typeof value==='string'&&value?value:''})
</script>

<template>
 <div v-if="batch" class="h3-batch-summary">
  <template v-if="batch.references?.length">
   <p><b>冻结参考图（{{batch.references.length}}）</b></p>
   <ul>
    <li v-for="(ref,index) in batch.references" :key="`${ref.candidateId}-${index}`">
     &lt;Picture {{index+1}}&gt; {{candidateNames[ref.candidateId]??ref.candidateId}} · {{roleNames[ref.role]??ref.role}}
     <template v-if="ref.characterId"> · 角色快照：{{ref.characterSnapshot?.name??ref.characterId}}<template v-if="ref.view">（{{viewName(ref.view)}}）</template><template v-if="ref.characterSnapshot"> · 版本 {{ref.characterSnapshot.revision}}<template v-if="ref.characterSnapshot.description"> · 特征：{{ref.characterSnapshot.description}}</template></template></template>
     <small class="h3-sha">fileRef {{ref.fileRef}} · SHA-256 {{ref.sha256}}</small>
    </li>
   </ul>
  </template>
  <template v-if="batch.videoReferences?.length">
   <p><b>冻结视频参考（{{batch.videoReferences.length}}）</b></p>
   <ul>
    <li v-for="(ref,index) in batch.videoReferences" :key="`${ref.candidateId}-${index}`">&lt;Video {{index+1}}&gt; {{candidateNames[ref.candidateId]??ref.candidateId}}<template v-if="ref.durationMs"> · {{(ref.durationMs/1000).toFixed(3).replace(/\.?0+$/,'')}} 秒</template><small class="h3-sha">fileRef {{ref.fileRef}} · SHA-256 {{ref.sha256}}</small></li>
   </ul>
  </template>
  <template v-if="batch.audioReferences?.length">
   <p><b>冻结音轨参考（{{batch.audioReferences.length}}）</b></p>
   <ul>
    <li v-for="(ref,index) in batch.audioReferences" :key="`${ref.assetId}-${index}`">&lt;Audio {{index+1}}&gt; {{assetNames[ref.assetId]??ref.assetId}}<small class="h3-sha">fileRef {{ref.fileRef}} · SHA-256 {{ref.sha256}}</small></li>
   </ul>
  </template>
  <template v-if="batch.audioReference">
   <p><b>历史单台词音轨</b>：{{assetNames[batch.audioReference.assetId]??batch.audioReference.assetId}} <small class="h3-sha">fileRef {{batch.audioReference.fileRef}} · SHA-256 {{batch.audioReference.sha256}}</small></p>
  </template>
  <template v-else-if="legacyDialogueAssetId">
   <p><b>历史单台词音轨</b>：{{assetNames[legacyDialogueAssetId]??legacyDialogueAssetId}} <small class="h3-sha">parameters.dialogueAudioAssetId（旧路径；生成时按当前音轨核对）</small></p>
  </template>
  <template v-if="guideTexts.length">
   <p><b>冻结时间轴引导（{{guideTexts.length}}）</b></p>
   <ul>
    <li v-for="(text,index) in guideTexts" :key="index">{{text}}</li>
   </ul>
  </template>
 </div>
</template>

<style scoped>
.h3-batch-summary{font-size:12px;line-height:1.7;color:#4a5261;margin:8px 0;min-width:0}
.h3-batch-summary p{margin:6px 0 2px}.h3-batch-summary ul{margin:0 0 4px 18px;padding:0}.h3-batch-summary li{margin:3px 0;overflow-wrap:anywhere}
.h3-sha{display:block;font-size:10px;color:#7a8291;word-break:break-all}
</style>
