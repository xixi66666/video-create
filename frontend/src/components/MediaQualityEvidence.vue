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
  <div class="quality-metrics">
   <p v-if="report.durationSeconds">文件时长 {{number(report.durationSeconds)}} 秒<span v-if="report.video"> · {{report.video.width}} × {{report.video.height}}</span></p>
   <p v-else-if="report.video">画面 {{report.video.width}} × {{report.video.height}}</p>
   <p v-if="report.picture">静帧测量 · {{flags[report.picture.flag]}} · 亮度范围 {{report.picture.YMIN}}–{{report.picture.YMAX}}</p>
   <p v-if="report.audio">音轨 {{report.audio.channels??'未知'}} 声道<span v-if="report.integratedLufs!==undefined"> · {{report.integratedLufs}} LUFS</span><span v-if="report.truePeakDbtp!==undefined"> · 真峰值 {{report.truePeakDbtp}} dBTP</span></p>
  </div>
  <p v-if="(report.pictureScan||report.audio)&&!report.scanComplete" class="quality-note">本次扫描最多覆盖前 {{report.scanLimitSeconds}} 秒，整段覆盖待核对。</p>
  <template v-for="(name,key) in intervalNames" :key="key">
   <details v-if="report[key]?.length" class="quality-range" open>
    <summary>{{name}} · {{report[key]!.length}} 处</summary>
    <ul>
     <li v-for="range in report[key]" :key="range.startSeconds">
      <button v-if="seekable" class="btn" type="button" @click="emit('seek',range.startSeconds,range.endSeconds)">回看 {{number(range.startSeconds)}}–{{number(range.endSeconds)}} 秒</button>
      <span v-else>{{number(range.startSeconds)}}–{{number(range.endSeconds)}} 秒</span>
     </li>
    </ul>
   </details>
   <p v-else-if="report[key]" class="quality-note">本次扫描未检出{{name}}区间。</p>
  </template>
  <p v-if="report.freezeOpenEnded" class="quality-note">片尾疑似定格，结束时间待核对。</p>
  <details v-if="report.motionWindows?.length" class="quality-range">
   <summary>逐秒画面变化</summary>
   <p class="quality-note">数值越小，画面亮度变化越小。需结合连续播放检查慢推和人物动作。</p>
   <ul class="quality-motion"><li v-for="item in report.motionWindows" :key="item.startSeconds">{{item.startSeconds}} 秒 · {{item.meanLumaDifference}}</li></ul>
  </details>
  <p class="quality-hash">原件 SHA-256 {{report.sha256}}</p>
 </div>
</template>

<style scoped>
.quality-evidence{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0;margin-top:10px;font-size:12px;line-height:1.6;color:#3A4360}
.quality-evidence *{box-sizing:border-box}
.quality-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:8px;min-width:0}
.quality-metrics p{margin:0;padding:8px 10px;border:1px solid #E6EAF3;border-radius:10px;background:#FAFBFE;font-size:12px;line-height:1.55;color:#3A4360;overflow-wrap:anywhere}
.quality-note{margin:0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere}
.quality-range{min-width:0;margin:0;padding:8px 10px;border:1px solid #E3E7F1;border-radius:10px;background:#FBFCFE}
.quality-range summary{display:flex;align-items:center;min-height:30px;cursor:pointer;font-size:12px;font-weight:600;color:#3A4360;overflow-wrap:anywhere}
.quality-range summary:focus-visible,.quality-evidence .btn:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.quality-range ul{margin:6px 0 0;padding-left:18px;max-height:170px;overflow:auto;min-width:0}
.quality-range li{margin:3px 0;font-size:12px;line-height:1.55;color:#4A5360;overflow-wrap:anywhere}
.quality-evidence .btn{display:inline-flex;align-items:center;justify-content:center;min-height:32px;margin:2px 0;padding:0 10px;border:1px solid #DCE1EC;border-radius:8px;background:#fff;color:#3A4360;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;white-space:normal;text-align:left;box-shadow:none;transform:none}
.quality-evidence .btn:hover{background:#F5F6FB;border-color:#C7CDDE}
.quality-motion{columns:2;column-gap:18px;list-style:none;padding-left:0!important}
.quality-motion li{break-inside:avoid}
.quality-hash{margin:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;line-height:1.5;color:#7B849B;overflow-wrap:anywhere;word-break:break-all}
@media(max-width:480px){.quality-motion{columns:1}.quality-metrics{grid-template-columns:minmax(0,1fr)}.quality-evidence .btn{min-height:36px}}
@media(prefers-reduced-motion:reduce){.quality-evidence .btn{transition:none}}
</style>
