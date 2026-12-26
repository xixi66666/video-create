<script setup lang="ts">
import {computed} from 'vue'
import type {VisualBatch} from '../lib/visual-candidates'
import {characterViewNames} from '../lib/visual-character'
import {frozenGuideSummary} from '../lib/shot-guide'
import {h3RoleLabel,h3RoleScope} from '../lib/local-reference'

const props=defineProps<{batch?:VisualBatch;candidateNames:Record<string,string>;assetNames:Record<string,string>;fps?:number}>()
const names=computed(()=>({...props.assetNames,...props.candidateNames}))
const fixedRoleNames:Record<string,string>={FIRST_FRAME:'首帧参考',LAST_FRAME:'尾帧参考'}
const roleName=(role:string)=>fixedRoleNames[role]??h3RoleLabel(role)
const roleScope=(role:string)=>h3RoleScope(role)
const viewName=(view:string|undefined)=>view&&view in characterViewNames?characterViewNames[view as keyof typeof characterViewNames]:view??''
const guideTexts=computed(()=>(props.batch?.guides??[]).map(guide=>frozenGuideSummary(guide,names.value,props.fps??24)))
const legacyDialogueAssetId=computed(()=>{const value=props.batch?.parameters?.dialogueAudioAssetId;return typeof value==='string'&&value?value:''})
</script>

<template>
 <div v-if="batch" class="h3-batch-summary">
  <div v-if="batch.references?.length" class="h3-summary-group">
   <p><b>冻结参考图（{{batch.references.length}}）</b></p>
   <ul>
    <li v-for="(ref,index) in batch.references" :key="`${ref.candidateId}-${index}`">
     <span class="h3-summary-main"><span class="h3-summary-tag">&lt;Picture {{index+1}}&gt;</span> {{candidateNames[ref.candidateId]??ref.candidateId}} · {{roleName(ref.role)}}<template v-if="ref.characterId"> · 角色快照：{{ref.characterSnapshot?.name??ref.characterId}}<template v-if="ref.view">（{{viewName(ref.view)}}）</template><template v-if="ref.characterSnapshot"> · 版本 {{ref.characterSnapshot.revision}}<template v-if="ref.characterSnapshot.description"> · 特征：{{ref.characterSnapshot.description}}</template></template></template></span>
     <small v-if="roleScope(ref.role)" class="h3-role-scope">{{roleScope(ref.role)}}</small>
     <small class="h3-sha">fileRef {{ref.fileRef}} · SHA-256 {{ref.sha256}}</small>
    </li>
   </ul>
  </div>
  <div v-if="batch.videoReferences?.length" class="h3-summary-group">
   <p><b>冻结视频参考（{{batch.videoReferences.length}}）</b></p>
   <ul>
    <li v-for="(ref,index) in batch.videoReferences" :key="`${ref.candidateId}-${index}`"><span class="h3-summary-main"><span class="h3-summary-tag">&lt;Video {{index+1}}&gt;</span> {{candidateNames[ref.candidateId]??ref.candidateId}}<template v-if="ref.durationMs"> · {{(ref.durationMs/1000).toFixed(3).replace(/\.?0+$/,'')}} 秒</template></span><small class="h3-sha">fileRef {{ref.fileRef}} · SHA-256 {{ref.sha256}}</small></li>
   </ul>
  </div>
  <div v-if="batch.audioReferences?.length" class="h3-summary-group">
   <p><b>冻结音轨参考（{{batch.audioReferences.length}}）</b></p>
   <ul>
    <li v-for="(ref,index) in batch.audioReferences" :key="`${ref.assetId}-${index}`"><span class="h3-summary-main"><span class="h3-summary-tag">&lt;Audio {{index+1}}&gt;</span> {{assetNames[ref.assetId]??ref.assetId}}</span><small class="h3-sha">fileRef {{ref.fileRef}} · SHA-256 {{ref.sha256}}</small></li>
   </ul>
  </div>
  <p v-if="batch.audioReference" class="h3-summary-line"><b>历史单台词音轨</b>：{{assetNames[batch.audioReference.assetId]??batch.audioReference.assetId}} <small class="h3-sha">fileRef {{batch.audioReference.fileRef}} · SHA-256 {{batch.audioReference.sha256}}</small></p>
  <p v-else-if="legacyDialogueAssetId" class="h3-summary-line"><b>历史单台词音轨</b>：{{assetNames[legacyDialogueAssetId]??legacyDialogueAssetId}} <small class="h3-sha">parameters.dialogueAudioAssetId（旧路径；生成时按当前音轨核对）</small></p>
  <div v-if="guideTexts.length" class="h3-summary-group">
   <p><b>冻结时间轴引导（{{guideTexts.length}}）</b></p>
   <ul>
    <li v-for="(text,index) in guideTexts" :key="index"><span class="h3-summary-main">{{text}}</span></li>
   </ul>
  </div>
 </div>
</template>

<style scoped>
.h3-batch-summary{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0;margin:8px 0;font-size:12px;line-height:1.6;color:#4A5261}
.h3-summary-group{display:grid;grid-template-columns:minmax(0,1fr);gap:4px;min-width:0}
.h3-batch-summary p{margin:0}
.h3-batch-summary p b{font-size:12px;font-weight:650;color:#3A4360}
.h3-batch-summary ul{display:grid;gap:5px;margin:0;padding:0;list-style:none;min-width:0}
.h3-batch-summary li{display:grid;gap:2px;min-width:0;padding:6px 8px;border-left:2px solid #D6DAE8;border-radius:0 7px 7px 0;background:#F7F8FC;overflow-wrap:anywhere;word-break:break-word}
.h3-summary-main{min-width:0;overflow-wrap:anywhere}
.h3-summary-tag{display:inline-block;margin-right:2px;padding:0 5px;border-radius:4px;background:var(--soft,#EEEDFF);color:#3B30C7;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:600}
.h3-summary-line{padding:6px 8px;border:1px solid #E6EAF3;border-radius:8px;background:#FAFBFE;overflow-wrap:anywhere}
.h3-role-scope{display:block;margin-top:2px;font-size:11px;line-height:1.5;color:#4A5360;overflow-wrap:anywhere}
.h3-sha{display:block;margin-top:1px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:1.5;color:#7B849B;word-break:break-all;overflow-wrap:anywhere}
</style>
