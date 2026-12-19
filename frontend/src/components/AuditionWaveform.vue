<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

const props = defineProps<{
  source: ArrayBuffer | null
  progress: number
}>()

const BAR_COUNT = 64
const HEAD_WIDTH = 2

const peaks = ref<number[]>([])
let decodeSeq = 0

const percent = computed(() => {
  const value = Number.isFinite(props.progress) ? props.progress : 0
  return Math.max(0, Math.min(1, value)) * 100
})
const heights = computed(() => peaks.value.map(peak => `${Math.max(6, Math.min(100, Math.round(peak * 100)))}%`))
const fillClip = computed(() => `inset(0 ${Math.max(0, 100 - percent.value)}% 0 0)`)
/** 轨道头部随进度移动，0% 与 100% 时完整落在有效轨道内，不越界裁切。 */
const headLeft = computed(() => `calc(${percent.value}% - ${(percent.value / 100) * HEAD_WIDTH}px)`)

function buildPeaks(buffer: AudioBuffer, count: number): number[] {
  const channels: Float32Array[] = []
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) channels.push(buffer.getChannelData(channel))
  const length = buffer.length
  if (!length || !channels.length) return []
  const buckets = Math.max(1, Math.min(count, length))
  const result: number[] = []
  let overall = 0
  for (let index = 0; index < buckets; index++) {
    const start = Math.floor((index / buckets) * length)
    const end = Math.max(start + 1, Math.floor(((index + 1) / buckets) * length))
    let max = 0
    for (let sample = start; sample < end && sample < length; sample++) {
      for (const channel of channels) {
        const value = Math.abs(channel[sample] ?? 0)
        if (value > max) max = value
      }
    }
    result.push(max)
    if (max > overall) overall = max
  }
  if (overall <= 0) return []
  return result.map(value => Math.pow(value / overall, 0.7))
}

function releaseContext(context: AudioContext | undefined) {
  if (!context) return
  try {
    const closing = context.close()
    if (closing && typeof closing.catch === 'function') void closing.catch(() => { /* 已关闭的音频上下文忽略 */ })
  } catch { /* 忽略 */ }
}

async function decode(source: ArrayBuffer | null) {
  const seq = ++decodeSeq
  peaks.value = []
  if (!source || !source.byteLength || typeof window === 'undefined') return
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return
  let context: AudioContext | undefined
  try {
    context = new Ctor()
    const buffer = await context.decodeAudioData(source.slice(0))
    if (seq !== decodeSeq) return
    peaks.value = buildPeaks(buffer, BAR_COUNT)
  } catch {
    if (seq === decodeSeq) peaks.value = []
  } finally {
    releaseContext(context)
  }
}

watch(() => props.source, source => { void decode(source) }, { immediate: true })

onBeforeUnmount(() => { decodeSeq++ })
</script>

<template>
  <div class="aw" aria-hidden="true">
    <span v-if="heights.length" class="aw-track">
      <span class="aw-bars aw-base">
        <i v-for="(height, index) in heights" :key="`base-${index}`" :style="{ height }"></i>
      </span>
      <span class="aw-bars aw-fill" :style="{ clipPath: fillClip }">
        <i v-for="(height, index) in heights" :key="`fill-${index}`" :style="{ height }"></i>
      </span>
      <span class="aw-head" :style="{ left: headLeft }"></span>
    </span>
    <span v-else class="aw-fallback">
      <span class="aw-fallback-fill" :style="{ width: `${percent}%` }"></span>
    </span>
  </div>
</template>

<style scoped>
.aw{position:absolute;inset:0;display:block;pointer-events:none;overflow:hidden}
/* 与 range 滑块的 16px thumb 对齐：有效轨道两端各内缩 thumb 的一半。 */
.aw-track{position:absolute;top:0;bottom:0;left:calc(var(--va-range-thumb,16px) / 2);right:calc(var(--va-range-thumb,16px) / 2)}
.aw-bars{position:absolute;inset:0;display:flex;align-items:center;gap:2px}
.aw-bars i{display:block;flex:1 1 0;min-width:0;border-radius:2px}
.aw-base i{background:rgba(196,208,236,.34)}
.aw-fill i{background:#9b98ff}
.aw-head{position:absolute;top:4px;bottom:4px;width:2px;border-radius:1px;background:#e0e7ff;box-shadow:0 0 6px rgba(165,180,252,.7);transition:left .08s linear}
.aw-fallback{position:absolute;left:calc(var(--va-range-thumb,16px) / 2);right:calc(var(--va-range-thumb,16px) / 2);top:50%;height:6px;margin-top:-3px;border-radius:999px;background:rgba(196,208,236,.22);overflow:hidden}
.aw-fallback-fill{display:block;height:100%;border-radius:999px;background:#9b98ff;transition:width .08s linear}
@media(max-width:520px){
  .aw-bars{gap:1px}
}
@media(prefers-reduced-motion:reduce){
  .aw-head,.aw-fallback-fill{transition:none}
}
</style>
