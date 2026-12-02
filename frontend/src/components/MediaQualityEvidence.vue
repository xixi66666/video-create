<script setup lang="ts">
import type {MediaQualityReport} from '../lib/media-quality'

defineProps<{report:MediaQualityReport;seekable?:boolean}>()
const emit=defineEmits<{seek:[seconds:number,end?:number]}>()
const flags:Record<string,string>={BLACK:'疑似全黑',WHITE:'疑似全白',LOW_CONTRAST:'疑似低对比度',NONE:'亮度范围未触发异常'}
const number=(value:number)=>Number(value.toFixed(2))
const intervalNames={freeze:'疑似定格',black:'黑屏',silence:'静音'} as const
</script>

<template>
 <div class="quality-evidence">
  <p v-if="report.durationSeconds">文件时长 {{number(report.durationSeconds)}} 秒<span v-if="report.video"> · {{report.video.width}} × {{report.video.height}}</span></p>
  <p v-else-if="report.video">画面 {{report.video.width}} × {{report.video.height}}</p>
  <p v-if="report.picture">静帧测量 · {{flags[report.picture.flag]}} · 亮度范围 {{report.picture.YMIN}}–{{report.picture.YMAX}}</p>
  <p v-if="report.audio">音轨 {{report.audio.channels??'未知'}} 声道<span v-if="report.integratedLufs!==undefined"> · {{report.integratedLufs}} LUFS</span><span v-if="report.truePeakDbtp!==undefined"> · 真峰值 {{report.truePeakDbtp}} dBTP</span></p>
  <p v-if="(report.pictureScan||report.audio)&&!report.scanComplete">本次扫描最多覆盖前 {{report.scanLimitSeconds}} 秒，整段覆盖待核对。</p>
  <template v-for="(name,key) in intervalNames" :key="key">
   <details v-if="report[key]?.length" open><summary>{{name}} · {{report[key]!.length}} 处</summary><ul><li v-for="range in report[key]" :key="range.startSeconds"><button v-if="seekable" class="btn" @click="emit('seek',range.startSeconds,range.endSeconds)">回看 {{number(range.startSeconds)}}–{{number(range.endSeconds)}} 秒</button><span v-else>{{number(range.startSeconds)}}–{{number(range.endSeconds)}} 秒</span></li></ul></details>
   <p v-else-if="report[key]">本次扫描未检出{{name}}区间。</p>
  </template>
  <p v-if="report.freezeOpenEnded">片尾疑似定格，结束时间待核对。</p>
  <details v-if="report.motionWindows?.length"><summary>逐秒画面变化</summary><p>数值越小，画面亮度变化越小。需结合连续播放检查慢推和人物动作。</p><ul class="quality-motion"><li v-for="item in report.motionWindows" :key="item.startSeconds">{{item.startSeconds}} 秒 · {{item.meanLumaDifference}}</li></ul></details>
  <p class="quality-hash">原件 SHA-256 {{report.sha256}}</p>
 </div>
</template>

<style scoped>
.quality-evidence{font-size:13px;line-height:1.6}.quality-evidence details{margin:8px 0}.quality-evidence summary{cursor:pointer}.quality-evidence ul{max-height:160px;overflow:auto;padding-left:24px}.quality-motion{columns:2}.quality-hash{overflow-wrap:anywhere;color:var(--muted,#555d6c);font-size:11px}
</style>
