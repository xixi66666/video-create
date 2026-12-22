<script setup lang="ts">
import {computed,onBeforeUnmount,ref,watch} from 'vue'
import {ImageOff} from 'lucide-vue-next'
import {isAnimaticSourceAllowed,normalizeFrameMs,requestAnimaticFrame,type AnimaticFrameHandle,type AnimaticFramePhase} from '../../lib/animatic-frames'

const props=defineProps<{src:string;frameMs:number;alt:string}>()

const imageSrc=ref(''),loading=ref(false),loadingPhase=ref<AnimaticFramePhase>('reading'),error=ref(''),frameMsAttr=ref<string|undefined>(undefined)
let generation=0,active:AnimaticFrameHandle|null=null

function releaseActive(){
 const handle=active
 active=null
 handle?.release()
}

function loadFrame(){
 // 先取新帧再释放旧订阅：同一预演源切换时间时不会出现订阅归零而清空缓存
 const previous=active
 active=null
 const token=++generation
 imageSrc.value=''
 error.value=''
 loading.value=false
 loadingPhase.value='reading'
 frameMsAttr.value=undefined
 const ms=normalizeFrameMs(props.frameMs)
 if(!isAnimaticSourceAllowed(props.src)||ms===null){
  previous?.release()
  error.value=isAnimaticSourceAllowed(props.src)?'取帧时间无效':'预演源无效'
  return
 }
 loading.value=true
 const handle=requestAnimaticFrame(props.src,ms,phase=>{
  if(token!==generation)return
  loadingPhase.value=phase
 })
 active=handle
 previous?.release()
 void handle.promise.then(result=>{
  if(token!==generation)return
  loading.value=false
  if(result.status==='ok'){
   if(result.ms!==ms){
    handle.release()
    if(active===handle)active=null
    error.value='取帧结果不匹配'
    return
   }
   imageSrc.value=result.dataUrl
   frameMsAttr.value=String(result.ms)
   error.value=''
   // 成功挂载期间保持订阅，已有帧可在卡片/列表/放大之间复用，切换或卸载时再释放
  }else if(result.status==='error'){
   handle.release()
   if(active===handle)active=null
   error.value=result.message||'预演取帧失败'
  }else{
   handle.release()
   if(active===handle)active=null
   error.value='预演取帧已取消'
  }
 })
}

watch(()=>[props.src,props.frameMs] as const,loadFrame,{immediate:true})
onBeforeUnmount(()=>{generation++;releaseActive()})

const altText=computed(()=>props.alt||'预演帧')
const loadingText=computed(()=>loadingPhase.value==='seeking'?'取帧中…':'正在读取预演…')

function onImageError(){
 imageSrc.value=''
 frameMsAttr.value=undefined
 loading.value=false
 error.value='预演帧显示失败'
}
</script>

<template>
 <div class="animatic-frame" style="position:relative;display:flex;align-items:center;justify-content:center;width:100%;height:100%;min-width:0;min-height:0;flex:1 1 auto;align-self:stretch;justify-self:stretch;overflow:hidden;background:#0b0d12;color:#a4a9b6">
  <img v-if="imageSrc" :src="imageSrc" :alt="altText" :data-animatic-ms="frameMsAttr" draggable="false" style="display:block;width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;background:#0b0d12" @error="onImageError">
  <p v-else-if="error" class="animatic-frame-state is-error" role="status" :title="error">
   <ImageOff :size="16" aria-hidden="true"/>
   <span class="animatic-frame-text">{{ error }}</span>
  </p>
  <p v-else-if="loading" class="animatic-frame-state is-loading" role="status" aria-live="polite">
   <span class="animatic-spinner" aria-hidden="true"/>
   <span class="animatic-frame-text">{{ loadingText }}</span>
  </p>
  <p v-else class="animatic-frame-state" role="status">
   <span class="animatic-frame-text">预演待取帧</span>
  </p>
 </div>
</template>

<style scoped>
.animatic-frame-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;box-sizing:border-box;max-width:100%;max-height:100%;margin:0;padding:8px;overflow:hidden;text-align:center;color:#a4a9b6;font-family:inherit;font-size:11px;line-height:1.45;pointer-events:none}
.animatic-frame-text{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;max-width:100%}
.animatic-frame-state svg{flex:none;opacity:.85}
.animatic-spinner{display:block;flex:none;width:16px;height:16px;border:2px solid rgba(164,169,182,.28);border-top-color:#62e6d1;border-radius:50%;animation:animatic-frame-spin .8s linear infinite}
@keyframes animatic-frame-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.animatic-spinner{animation:none}}
</style>
