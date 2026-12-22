<script setup lang="ts">
import {ref,watch} from 'vue'
import {Film,ImageOff} from 'lucide-vue-next'

const props=withDefaults(defineProps<{src:string;kind:'IMAGE'|'VIDEO';label:string;fit?:'cover'|'contain';controls?:boolean;startMs?:number;endMs?:number}>(),{fit:'cover',controls:true})
const emit=defineEmits<{metadata:[durationMs:number];error:[]}>()
const failed=ref(false),video=ref<HTMLVideoElement>()

watch(()=>props.src,()=>{failed.value=false})
function onError(){failed.value=true;emit('error')}

function loaded(){
 const el=video.value
 if(!el)return
 if(Number.isFinite(el.duration)&&el.duration>0)emit('metadata',Math.round(el.duration*1000))
 if(props.startMs!==undefined)el.currentTime=props.startMs/1000
}
function onPlay(){
 const el=video.value
 if(el&&props.startMs!==undefined&&(el.currentTime<props.startMs/1000||(props.endMs!==undefined&&el.currentTime>=props.endMs/1000)))el.currentTime=props.startMs/1000
}
function onTimeUpdate(){
 const el=video.value
 if(el&&props.endMs!==undefined&&el.currentTime>=props.endMs/1000){el.pause();el.currentTime=props.endMs/1000}
}
</script>

<template>
 <div :class="['visual-media',`is-${props.kind.toLowerCase()}`,`fit-${props.fit}`]">
  <p v-if="!props.src||failed" class="visual-media-state" role="status">
   <ImageOff v-if="props.kind==='IMAGE'" :size="20" aria-hidden="true"/>
   <Film v-else :size="20" aria-hidden="true"/>
   <span>{{!props.src?'原件不可预览':'原件不可预览，请核对素材'}}</span>
  </p>
  <img v-else-if="props.kind==='IMAGE'" :src="props.src" :alt="props.label" loading="lazy" @error="onError">
  <video v-else ref="video" :src="props.src" :controls="props.controls" playsinline preload="metadata" :aria-label="props.label" @error="onError" @loadedmetadata="loaded" @play="onPlay" @timeupdate="onTimeUpdate"/>
 </div>
</template>

<style scoped>
.visual-media{position:relative;display:grid;place-items:center;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;background:#0b0d12;color:#a4a9b6}
.visual-media img,.visual-media video{display:block;width:100%;height:100%;min-width:0;min-height:0;background:#0b0d12}
.visual-media.fit-cover img,.visual-media.fit-cover video{object-fit:cover}
.visual-media.fit-contain img,.visual-media.fit-contain video{object-fit:contain}
.visual-media video{outline:none}
.visual-media video:focus-visible{outline:2px solid #62e6d1;outline-offset:-3px}
.visual-media-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;margin:0;padding:12px;text-align:center;font-size:11px;line-height:1.5;color:#a4a9b6;overflow-wrap:anywhere}
</style>
