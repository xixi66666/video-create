<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useWorkbench } from '../stores/workbench'
import Icon from './Icon.vue'
import {
  visualEffectsApi,
  VisualEffectsApiError,
  visualEffectStateNames,
  visualEffectViews,
  safeEffectFileRef,
  parseRefToken,
  buildFluxEffectRequest,
  buildTrackEffectRequest,
  activeVisualEffectStates,
  type VisualEffectsReadiness,
  type VisualEffectJob,
  type VisualEffectKind,
  type EffectRegion,
} from '../lib/visual-effects'
import { imageTypes, mediaKind } from '../lib/visual-candidates'

const props = defineProps<{ projectId: string }>()
const store = useWorkbench()
const readiness = ref<VisualEffectsReadiness>({
  online: false, message: '正在检查本机 ComfyUI', fps: 24, frameOptions: [], maxMediaBytes: 50 * 1024 * 1024, items: [],
})
const jobs = ref<VisualEffectJob[]>([])
const mode = ref<VisualEffectKind>('FLUX_KLEIN')
const fluxPrompt = ref('')
const fluxView = ref('FRONT')
const fluxSeed = ref<number>(42)
const fluxRefs = ref<string[]>([])
const fluxBatch = ref('')
const trackSource = ref('')
const trackTarget = ref('')
const trackPrompt = ref('')
const trackSeed = ref<number>(42)
const trackBatch = ref('')
const trackStrength = ref<number>(1)
const regionType = ref<'BOX' | 'POINT'>('POINT')
const regionX = ref<number>(0)
const regionY = ref<number>(0)
const regionWidth = ref<number>(128)
const regionHeight = ref<number>(128)
const error = ref('')
const busy = ref(false)
const loaded = ref(false)
const pending = ref<{ id: string; request: Record<string, unknown> } | undefined>()

const project = computed(() => store.state.projects.find((item) => item.id === props.projectId))
const fluxItem = computed(() => readiness.value.items.find((item) => item.kind === 'FLUX_KLEIN'))
const trackItem = computed(() => readiness.value.items.find((item) => item.kind === 'TRACK_REDRAW'))
const status = computed(() => readiness.value.online ? '本机 ComfyUI 已连接' : '本机 ComfyUI 不可用')

const refOptions = computed(() => {
  const result: { token: string; label: string }[] = []
  for (const asset of store.state.assets) {
    if (asset.projectId !== props.projectId) continue
    if (imageTypes.has(asset.type)) result.push({ token: `asset:${asset.id}`, label: `图片原件 · ${asset.name}` })
    if (mediaKind(asset.type) === 'VIDEO') result.push({ token: `asset:${asset.id}`, label: `视频原件 · ${asset.name}` })
  }
  const workbench = project.value?.visualWorkbench
  if (workbench) {
    for (const candidate of workbench.candidates) {
      if (candidate.status === 'REJECTED') continue
      if (candidate.mediaKind === 'IMAGE') result.push({ token: `candidate:${candidate.id}`, label: `图片候选 · ${candidate.note || candidate.id}` })
      if (candidate.mediaKind === 'VIDEO') result.push({ token: `candidate:${candidate.id}`, label: `视频候选 · ${candidate.note || candidate.id}` })
    }
  }
  return result
})
const imageOptions = computed(() => refOptions.value.filter((item) => item.label.startsWith('图片')))
const videoOptions = computed(() => refOptions.value.filter((item) => item.label.startsWith('视频')))
const imageBatches = computed(() => (project.value?.visualWorkbench?.batches ?? []).filter((batch) => batch.mediaKind === 'IMAGE'))
const videoBatches = computed(() => (project.value?.visualWorkbench?.batches ?? []).filter((batch) => batch.mediaKind === 'VIDEO'))

const fluxReady = computed(() => readiness.value.online && !!fluxItem.value?.ready)
const trackReady = computed(() => readiness.value.online && !!trackItem.value?.ready)
const canFlux = computed(() => store.connection === 'server' && fluxReady.value && fluxPrompt.value.trim().length > 0 && fluxRefs.value.length >= 1 && fluxRefs.value.length <= 4 && !busy.value)
const canTrack = computed(() => store.connection === 'server' && trackReady.value && !!trackSource.value && trackTarget.value.trim().length > 0 && trackPrompt.value.trim().length > 0 && !busy.value)

function toggleRef(token: string) {
  if (fluxRefs.value.includes(token)) fluxRefs.value = fluxRefs.value.filter((item) => item !== token)
  else if (fluxRefs.value.length < 4) fluxRefs.value = [...fluxRefs.value, token]
  else error.value = '多参考最多选择 4 张本作品图片'
}

function regionInput(): EffectRegion {
  if (regionType.value === 'BOX') {
    return { type: 'BOX', x: Number(regionX.value), y: Number(regionY.value), width: Number(regionWidth.value), height: Number(regionHeight.value) }
  }
  return { type: 'POINT', x: Number(regionX.value), y: Number(regionY.value) }
}

function buildRequest(): { id: string; request: Record<string, unknown> } {
  const id = 'vfx_' + crypto.randomUUID()
  if (mode.value === 'FLUX_KLEIN') {
    return {
      id,
      request: buildFluxEffectRequest({
        id, projectId: props.projectId, prompt: fluxPrompt.value, view: fluxView.value, seed: fluxSeed.value,
        references: fluxRefs.value.map(parseRefToken), batchId: fluxBatch.value || undefined,
      }) as unknown as Record<string, unknown>,
    }
  }
  return {
    id,
    request: buildTrackEffectRequest({
      id, projectId: props.projectId, source: parseRefToken(trackSource.value), target: trackTarget.value,
      prompt: trackPrompt.value, region: regionInput(), seed: trackSeed.value, batchId: trackBatch.value || undefined,
      strength: Number(trackStrength.value),
    }) as unknown as Record<string, unknown>,
  }
}

let timer: ReturnType<typeof setInterval> | undefined
let polling = false
let stopped = false
let lastReadiness = 0

async function refresh(manual = false) {
  if (polling || store.connection !== 'server') return
  polling = true
  try {
    const checkReady = manual || !loaded.value || Date.now() - lastReadiness >= 30000
    const [ready, list] = await Promise.all([
      checkReady ? visualEffectsApi<VisualEffectsReadiness>('/readiness') : Promise.resolve(readiness.value),
      visualEffectsApi<VisualEffectJob[]>('/jobs?projectId=' + encodeURIComponent(props.projectId)),
    ])
    if (stopped) return
    if (checkReady) lastReadiness = Date.now()
    const changed = list.some((job) => job.state === 'SUCCEEDED' && job.result && !store.state.assets.some((asset) => asset.projectId === props.projectId && asset.id === job.result?.assetId))
    readiness.value = ready
    jobs.value = list
    loaded.value = true
    if (changed) await store.init()
    if (!manual && !error.value) error.value = pending.value ? error.value : ''
  } catch (e) {
    if (!stopped) {
      lastReadiness = 0
      readiness.value = { ...readiness.value, online: false }
      if (manual || !loaded.value || !pending.value) error.value = e instanceof Error ? e.message : '无法连接视觉特效服务'
    }
  } finally {
    polling = false
  }
}

async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const current = pending.value ?? buildRequest()
    pending.value = current
    await visualEffectsApi('/jobs', current.request)
    pending.value = undefined
    store.toast('视觉特效任务已排队；完成后请检查新素材')
    await refresh(true)
  } catch (e) {
    if (e instanceof VisualEffectsApiError && e.status < 500 && e.status !== 408) {
      pending.value = undefined
      error.value = e.message
      if (e.status === 409) await store.init()
    } else {
      error.value = '未收到受理结果。可核对这次提交，系统会沿用原任务编号，不会自动重投。'
    }
  } finally {
    busy.value = false
  }
}

async function checkPending() {
  if (!pending.value || busy.value) return
  await submit()
}

function jobTitle(job: VisualEffectJob) {
  return job.kind === 'FLUX_KLEIN' ? 'FLUX.2 Klein 定妆/多图编辑' : 'SAM3 跟踪 + H3 FunControl 局部重绘'
}

function regionLabel(job: VisualEffectJob) {
  if (!job.region) return ''
  return job.region.type === 'BOX'
    ? `框选 x=${job.region.x}, y=${job.region.y}, ${job.region.width}×${job.region.height}`
    : `点选 x=${job.region.x}, y=${job.region.y}`
}

const hasActive = computed(() => jobs.value.some((job) => activeVisualEffectStates.includes(job.state)))

onMounted(() => {
  void refresh(true)
  timer = setInterval(() => { if (!document.hidden) void refresh() }, 3000)
})
onUnmounted(() => {
  stopped = true
  if (timer) clearInterval(timer)
})
</script>

<template>
  <section class="vfx-panel" aria-label="视觉特效">
    <div class="vfx-heading">
      <div class="vfx-title">
        <span class="vfx-icon" aria-hidden="true"><Icon name="Shapes" :size="16"/></span>
        <div>
          <h3>视觉特效</h3>
          <p>FLUX.2 Klein 多参考角色定妆，以及 SAM3 视频跟踪 + H3 Fun ControlNet 局部重绘。仅使用显式启用的本机回环 ComfyUI，结果作为新素材保存，不覆盖原件。</p>
        </div>
      </div>
      <span :class="['badge', readiness.online ? 'success' : 'neutral']"><i aria-hidden="true"/>{{ status }}</span>
    </div>

    <p v-if="store.connection !== 'server'" class="vfx-note">请连接后端和远端数据库后使用视觉特效。</p>
    <template v-else>
      <p v-if="readiness.message" class="vfx-note">{{ readiness.message }}</p>
      <div class="vfx-capabilities" aria-label="特效能力状态">
        <article v-for="item in readiness.items" :key="item.id" :class="['vfx-capability',{ready:item.ready}]">
          <div class="vfx-row">
            <b>{{ item.name }}</b>
            <span :class="['badge', item.ready ? 'success' : 'neutral']">{{ item.ready ? '可用' : '不可用' }}</span>
          </div>
          <p class="vfx-note">{{ item.message }}</p>
        </article>
      </div>
      <p v-if="error" class="vfx-error" role="alert">{{ error }}</p>
      <div v-if="pending" class="vfx-pending">
        <p class="vfx-note">待核对的提交编号：<code>{{ pending.id }}</code>。若记录尚未出现，可沿用原编号核对，不会重复生成。</p>
        <button type="button" class="btn" :disabled="busy" @click="checkPending"><Icon name="RotateCcw" :size="14"/>核对这次提交</button>
      </div>

      <div class="vfx-modes" role="tablist" aria-label="视觉特效模式">
        <button type="button" class="btn" :class="{ primary: mode === 'FLUX_KLEIN' }" :aria-pressed="mode === 'FLUX_KLEIN'" @click="mode = 'FLUX_KLEIN'"><Icon name="Sparkles" :size="14"/>FLUX.2 Klein 定妆</button>
        <button type="button" class="btn" :class="{ primary: mode === 'TRACK_REDRAW' }" :aria-pressed="mode === 'TRACK_REDRAW'" @click="mode = 'TRACK_REDRAW'"><Icon name="MonitorPlay" :size="14"/>SAM3 + H3 局部重绘</button>
        <button type="button" class="btn vfx-refresh" @click="refresh(true)"><Icon name="RotateCcw" :size="14"/>刷新状态</button>
      </div>

      <form v-if="mode === 'FLUX_KLEIN'" class="vfx-form" @submit.prevent="submit">
        <p class="vfx-note">选择 1 至 4 张本作品图片原件或未淘汰图片候选作为多参考；填写描述、视图和 seed。回收图片会新增为作品素材，可作为角色参考从已有素材导入。</p>
        <fieldset class="vfx-refs">
          <legend>参考图片（{{ fluxRefs.length }}/4）</legend>
          <p v-if="!imageOptions.length" class="vfx-note">当前作品没有可用的图片原件或图片候选。</p>
          <div v-else class="vfx-ref-grid">
            <label v-for="item in imageOptions" :key="item.token" class="vfx-check">
              <input type="checkbox" :checked="fluxRefs.includes(item.token)" :disabled="!fluxRefs.includes(item.token) && fluxRefs.length >= 4" @change="toggleRef(item.token)"/>
              <span>{{ item.label }}</span>
            </label>
          </div>
        </fieldset>
        <label>角色/定妆描述<textarea v-model="fluxPrompt" aria-label="角色定妆描述" maxlength="4000" rows="3" placeholder="例如：古风青年山君，黑色长发束起，深青长袍，玉佩与暗金纹样一致"/></label>
        <div class="vfx-controls">
          <label>视图<select v-model="fluxView" aria-label="角色视图"><option v-for="(label, value) in visualEffectViews" :key="value" :value="value">{{ label }}</option></select></label>
          <label>随机种子<input v-model.number="fluxSeed" aria-label="定妆随机种子" type="number" min="0" max="9007199254740991" step="1" required/></label>
          <label>登记到图片批次（可选）<select v-model="fluxBatch" aria-label="定妆登记批次"><option value="">不自动登记</option><option v-for="batch in imageBatches" :key="batch.id" :value="batch.id">{{ batch.prompt.slice(0, 24) }}{{ batch.prompt.length > 24 ? '…' : '' }}</option></select></label>
          <button class="btn primary" type="submit" :disabled="!canFlux"><Icon name="Play" :size="14"/>生成定妆图</button>
        </div>
        <p v-if="fluxItem && !fluxItem.ready" class="vfx-note">{{ fluxItem.message }}</p>
      </form>

      <form v-else class="vfx-form" @submit.prevent="submit">
        <p class="vfx-note">源视频须为 24fps、124/175/226/277 帧、宽高为 32 倍数；服务端会实际探测帧率、尺寸与帧数，不符合会直接失败，不重采样、不补静帧。整段用多帧遮罩交给 H3 Fun ControlNet 局部重绘。</p>
        <label>源视频原件或候选<select v-model="trackSource" aria-label="局部重绘源视频"><option value="">选择视频</option><option v-for="item in videoOptions" :key="item.token" :value="item.token">{{ item.label }}</option></select></label>
        <div class="vfx-controls">
          <label>跟踪目标<input v-model="trackTarget" aria-label="跟踪目标描述" maxlength="200" placeholder="例如：人物手里的红色杯子"/></label>
          <label>重绘强度<input v-model.number="trackStrength" aria-label="重绘强度" type="number" min="0.01" max="10" step="0.01"/></label>
          <label>随机种子<input v-model.number="trackSeed" aria-label="重绘随机种子" type="number" min="0" max="9007199254740991" step="1" required/></label>
        </div>
        <label>局部重绘描述<textarea v-model="trackPrompt" aria-label="局部重绘描述" maxlength="10000" rows="3" placeholder="描述被跟踪区域要变成什么，以及保持画面其他部分不变"/></label>
        <fieldset class="vfx-refs">
          <legend>跟踪区域（首帧）</legend>
          <div class="vfx-region-type">
            <label class="vfx-check"><input v-model="regionType" type="radio" value="POINT"/><span>点选</span></label>
            <label class="vfx-check"><input v-model="regionType" type="radio" value="BOX"/><span>框选</span></label>
          </div>
          <div class="vfx-controls">
            <label>区域 x<input v-model.number="regionX" aria-label="区域 x" type="number" min="0" max="4096" step="1"/></label>
            <label>区域 y<input v-model.number="regionY" aria-label="区域 y" type="number" min="0" max="4096" step="1"/></label>
            <label v-if="regionType === 'BOX'">区域宽度<input v-model.number="regionWidth" aria-label="区域宽度" type="number" min="1" max="4096" step="1"/></label>
            <label v-if="regionType === 'BOX'">区域高度<input v-model.number="regionHeight" aria-label="区域高度" type="number" min="1" max="4096" step="1"/></label>
          </div>
        </fieldset>
        <div class="vfx-controls">
          <label>登记到视频批次（可选）<select v-model="trackBatch" aria-label="重绘登记批次"><option value="">不自动登记</option><option v-for="batch in videoBatches" :key="batch.id" :value="batch.id">{{ batch.prompt.slice(0, 24) }}{{ batch.prompt.length > 24 ? '…' : '' }}</option></select></label>
          <button class="btn primary" type="submit" :disabled="!canTrack"><Icon name="Play" :size="14"/>开始局部重绘</button>
        </div>
        <p v-if="trackItem && !trackItem.ready" class="vfx-note">{{ trackItem.message }}</p>
      </form>

      <div v-if="jobs.length" class="vfx-jobs" aria-live="polite">
        <div class="vfx-section-head"><h4>本作品的视觉特效任务</h4><small v-if="hasActive">有任务处理中或待对账</small></div>
        <article v-for="job in jobs" :key="job.id" class="vfx-job">
          <div class="vfx-row vfx-job-head">
            <b>{{ jobTitle(job) }} · {{ visualEffectStateNames[job.state] ?? job.state }}</b>
            <small>{{ new Date(job.createdAt).toLocaleString('zh-CN') }}</small>
          </div>
          <p class="vfx-note">
            seed {{ job.seed }}<template v-if="job.view"> · 视图 {{ visualEffectViews[job.view] ?? job.view }}</template>
            <template v-if="job.target"> · 目标 {{ job.target }}</template>
            <template v-if="job.region"> · {{ regionLabel(job) }}</template>
            <template v-if="job.frames"> · {{ job.width }}×{{ job.height }} · {{ job.frames }} 帧 @ {{ job.fps }}fps</template>
          </p>
          <p v-if="job.prompt" class="vfx-note">描述：{{ job.prompt }}</p>
          <p v-if="job.message">{{ job.message }}</p>
          <p v-if="job.state === 'UNKNOWN'" class="vfx-note vfx-warn">任务提交结果未知，请等待后端对账；不会自动再次提交。</p>
          <template v-if="job.state === 'SUCCEEDED' && job.result && safeEffectFileRef(job.result.fileRef)">
            <img v-if="job.kind === 'FLUX_KLEIN'" class="vfx-preview" :src="job.result.fileRef" alt="生成的定妆参考图"/>
            <video v-else class="vfx-preview" :src="job.result.fileRef" controls preload="metadata" aria-label="生成的局部重绘视频"/>
            <div class="vfx-row vfx-job-links">
              <a class="text-link" :href="job.result.fileRef" target="_blank" rel="noopener"><Icon name="ExternalLink" :size="13"/>打开新素材</a>
              <span class="vfx-note">{{ job.result.imageWidth ? `${job.result.imageWidth}×${job.result.imageHeight} · ` : '' }}{{ job.result.size }} 字节</span>
            </div>
            <p v-if="job.registeredBatchId" class="vfx-note">已登记到批次 {{ job.registeredBatchId }}；请比较后决定是否采用。</p>
            <p v-else class="vfx-note">{{ job.batchMessage || '可从已有素材导入角色或视频候选，不覆盖原件。' }}</p>
          </template>
        </article>
      </div>
    </template>
  </section>
</template>

<style scoped>
.vfx-panel{min-width:0;margin:0;padding:16px 18px;border:1px solid var(--line,#DFE5F0);border-radius:var(--radius,14px);background:var(--surface,#fff);color:var(--ink,#18213D);font-size:14px}
.vfx-panel *{box-sizing:border-box}
.vfx-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 14px;flex-wrap:wrap;min-width:0}
.vfx-title{display:flex;align-items:flex-start;gap:10px;flex:1 1 300px;min-width:0}
.vfx-icon{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:10px;background:var(--soft,#EEEDFF);color:var(--accent,#5146E5)}
.vfx-title>div{min-width:0}
.vfx-heading h3,.vfx-jobs h4{margin:0;font-size:17px;font-weight:650;line-height:1.35;color:var(--ink,#18213D)}
.vfx-heading p,.vfx-note,.vfx-job p{margin:6px 0;font-size:12px;line-height:1.6;color:var(--muted,#596781);overflow-wrap:anywhere;word-break:break-word}
.vfx-heading p{margin:2px 0 0}
.vfx-panel .badge{display:inline-flex;align-items:center;gap:5px;flex:none;padding:3px 9px;border-radius:999px;background:#F1F3F9;color:#4A536A;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.vfx-panel .badge i{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor}
.vfx-panel .badge.success{background:#E7F5EF;color:var(--green,#08775D)}
.vfx-panel .badge.neutral{background:#F1F3F9;color:#4A536A}
.vfx-panel code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;padding:1px 4px;border-radius:4px;background:#EEF1F8;color:#4A5360;overflow-wrap:anywhere;word-break:break-word}
.vfx-panel .vfx-note{margin:6px 0}
.vfx-warn{color:#7A4E12!important}
.vfx-capabilities{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:10px;margin:12px 0;min-width:0}
.vfx-capability{min-width:0;padding:10px 12px;border:1px solid #E6EAF3;border-radius:12px;background:#FAFBFE}
.vfx-capability.ready{border-color:#CFE7DC;background:#F6FBF9}
.vfx-capability p{margin:5px 0 0}
.vfx-row,.vfx-controls,.vfx-modes{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0}
.vfx-row b{font-size:13px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.vfx-modes{justify-content:flex-start;margin:12px 0}
.vfx-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:38px;margin:0;padding:0 13px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;box-shadow:none;transform:none;transition:background .15s,border-color .15s}
.vfx-panel .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE;transform:none}
.vfx-panel .btn.primary{background:var(--accent,#5146E5);border-color:var(--accent,#5146E5);color:#fff}
.vfx-panel .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.vfx-modes .btn.primary{background:var(--soft,#EEEDFF);border-color:#CFC9F8;color:#3B30C7;box-shadow:inset 0 0 0 1px rgba(81,70,229,.08)}
.vfx-modes .btn.primary:hover:not(:disabled){background:#E4E1FF;border-color:#BDB6F5}
.vfx-panel .btn.vfx-refresh{margin-left:auto;color:#4A5360;font-weight:500}
.vfx-panel .btn:disabled{opacity:.48;cursor:not-allowed}
.vfx-panel .btn:focus-visible,.vfx-panel .text-link:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
.vfx-panel .text-link{display:inline-flex;align-items:center;gap:5px;min-height:36px;padding:0 2px;border-radius:4px;color:var(--accent,#5146E5);font-size:13px;font-weight:500;text-decoration:none}
.vfx-panel .text-link:hover{text-decoration:underline}
.vfx-error{margin:10px 0;padding:9px 11px;border:1px solid #F5DAD2;border-radius:10px;background:#FFF3EF;color:#9A3A2A;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.vfx-pending{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin:10px 0;padding:10px 12px;border:1px dashed #D9B873;border-radius:10px;background:#FFF9EC}
.vfx-pending p{margin:0;flex:1 1 220px;color:#7A4E12!important}
.vfx-form{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-top:6px;min-width:0;max-width:100%}
.vfx-form label{display:grid;gap:5px;min-width:0;font-size:12px;font-weight:600;line-height:1.45;color:#2B3350}
.vfx-form select,.vfx-form textarea,.vfx-form input:not([type=checkbox]):not([type=radio]){width:100%;min-width:0;max-width:100%;min-height:40px;padding:9px 11px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#1E2540;font:inherit;font-size:13px;line-height:1.5;box-sizing:border-box}
.vfx-form select{padding-right:28px}
.vfx-form textarea{resize:vertical;min-height:84px;line-height:1.65}
.vfx-form select:focus,.vfx-form textarea:focus,.vfx-form input:focus{outline:none;border-color:var(--accent,#5146E5);box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.vfx-controls{align-items:end;justify-content:flex-start;max-width:100%}
.vfx-controls label{flex:1 1 140px;min-width:0;width:auto;max-width:100%}
.vfx-controls .btn{margin-bottom:0}
.vfx-refs{display:grid;grid-template-columns:minmax(0,1fr);min-width:0;margin:0;padding:10px 12px;border:1px solid #E3E7F1;border-radius:12px;background:#FBFCFE;display:grid;gap:8px}
.vfx-refs legend{padding:0 5px;font-size:12px;font-weight:650;line-height:1.4;color:#3A4360}
.vfx-ref-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:6px;min-width:0}
.vfx-check{display:flex!important;flex-direction:row;align-items:flex-start;gap:8px;min-width:0;font-size:13px!important;font-weight:500!important;line-height:1.5;color:#3A4360!important;cursor:pointer}
.vfx-check input{flex:none;width:16px;height:16px;min-height:16px;margin:2px 0 0;padding:0;accent-color:var(--accent,#5146E5)}
.vfx-check span{min-width:0;overflow-wrap:anywhere}
.vfx-region-type{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.vfx-region-type .vfx-check{flex:none;align-items:center}
.vfx-region-type .vfx-check input{margin-top:0}
.vfx-jobs{margin-top:16px;padding-top:14px;border-top:1px solid #EEF1F7;min-width:0}
.vfx-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.vfx-section-head h4{font-size:14px}
.vfx-section-head small{font-size:12px;color:#7A4E12}
.vfx-job{display:grid;gap:6px;margin-top:10px;padding:12px;border:1px solid #E3E7F1;border-radius:12px;background:#FAFBFE;min-width:0}
.vfx-job-head{align-items:flex-start}
.vfx-job-head b{flex:1 1 220px;font-size:13px;font-weight:650;color:#2B3350;overflow-wrap:anywhere}
.vfx-job-head small{font-size:12px;color:var(--muted,#596781)}
.vfx-job>p{margin:0}
.vfx-job-links{justify-content:flex-start}
.vfx-preview{display:block;width:100%;max-width:100%;max-height:320px;margin:6px auto;border-radius:10px;background:#0F1628;object-fit:contain}
.vfx-form input[type=checkbox]:focus-visible,.vfx-form input[type=radio]:focus-visible{outline:2px solid var(--accent,#5146E5);outline-offset:2px}
@media(max-width:640px){
 .vfx-panel{padding:14px}
 .vfx-panel .btn{min-height:42px}
 .vfx-modes .btn{flex:1 1 calc(50% - 4px)}
 .vfx-panel .btn.vfx-refresh{flex:1 1 100%;margin-left:0}
 .vfx-controls{align-items:stretch;flex-direction:column;flex-wrap:nowrap}
 .vfx-controls label{flex:0 0 auto;flex-basis:auto;width:100%}
 .vfx-controls .btn,.vfx-pending .btn{width:100%;min-height:42px}
 .vfx-form select,.vfx-form textarea,.vfx-form input:not([type=checkbox]):not([type=radio]){min-height:44px;font-size:16px}
 .vfx-ref-grid{grid-template-columns:minmax(0,1fr)}
}
@media(max-width:380px){
 .vfx-modes .btn{flex-basis:100%}
}
@media(prefers-reduced-motion:reduce){.vfx-panel .btn{transition:none}}
</style>
