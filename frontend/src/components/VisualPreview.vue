<script setup lang="ts">
import {ref,watch} from 'vue'
const props=defineProps<{src:string;kind:'IMAGE'|'VIDEO';label:string;startMs?:number;endMs?:number}>()
const emit=defineEmits<{metadata:[durationMs:number]}>(),video=ref<HTMLVideoElement>(),failed=ref(false)
watch(()=>props.src,()=>{failed.value=false})
function metadata(){const v=video.value;if(!v)return;if(Number.isFinite(v.duration)&&v.duration>0)emit('metadata',Math.round(v.duration*1000));if(props.startMs!==undefined)v.currentTime=props.startMs/1000}
function play(){const v=video.value;if(v&&props.startMs!==undefined&&(v.currentTime<props.startMs/1000||(props.endMs!==undefined&&v.currentTime>=props.endMs/1000)))v.currentTime=props.startMs/1000}
function position(){const v=video.value;if(v&&props.endMs!==undefined&&v.currentTime>=props.endMs/1000){v.pause();v.currentTime=props.endMs/1000}}
</script>
<template>
 <div :class="['visual-preview',`is-${kind.toLowerCase()}`]">
  <p v-if="failed||!src" class="visual-preview-state">{{failed?'暂时无法预览，可下载原件核对':'正在读取素材…'}}</p>
  <img v-else-if="kind==='IMAGE'" :src="src" :alt="label" loading="lazy" @error="failed=true">
  <video v-else ref="video" :src="src" controls playsinline preload="metadata" :aria-label="label" @error="failed=true" @loadedmetadata="metadata" @play="play" @timeupdate="position"/>
 </div>
</template>
<style scoped>
.visual-preview{position:relative;display:grid;place-items:center;width:100%;aspect-ratio:16/9;overflow:hidden;border-radius:12px;background:#0F1628;color:#E8ECF8;min-width:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.06)}
.visual-preview img,.visual-preview video{display:block;width:100%;height:100%;max-height:none;object-fit:contain;background:#0F1628}
.visual-preview video{outline:none}
.visual-preview video:focus-visible{outline:2px solid #8E86FF;outline-offset:-2px}
.visual-preview-state{margin:0;padding:16px;text-align:center;font-size:12px;line-height:1.6;color:#C7CFE4;overflow-wrap:anywhere}
</style>
