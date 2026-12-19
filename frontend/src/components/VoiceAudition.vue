<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import AuditionWaveform from './AuditionWaveform.vue'
import { speechVoiceRequest } from '../lib/character-library'
import {
  auditionDownloadName,
  auditionDurationLabel,
  auditionHistoryAriaLabel,
  auditionNoteKey,
  buildAuditionHistory,
  collapseAuditionText,
  formatAuditionClock,
  formatAuditionTime,
  normalizeSamples,
  parseAuditionJob,
  resolveAuditionTarget,
  roleAuditionNotes,
  sampleFiles,
  type AuditionGeneratedNote,
  type AuditionHistoryItem,
  type AuditionJob,
  type AuditionRoleLike,
} from '../lib/voice-audition'

const props = defineProps<{
  role: AuditionRoleLike | null
  configured: boolean
  externalBusy: boolean
  refreshRoles: () => Promise<AuditionRoleLike[]>
}>()

const text = defineModel<string>('text', { required: true })
const style = defineModel<string>('style', { required: true })

const emit = defineEmits<{
  'busy-change': [boolean]
  'play-audio': []
  'locate-detail': []
}>()

type Phase = 'idle' | 'submitting' | 'waiting' | 'locating' | 'fetching' | 'ready' | 'failed' | 'unknown' | 'audio-error' | 'unlocated'
type AudioOrigin = 'generated' | 'history'
type JobStatus = 'queued' | 'running' | 'done' | 'failed' | ''

interface AudioTarget {
  roleId: string
  file: string
  text: string
  createdAt?: string
  origin: AudioOrigin
}

interface AttemptContext {
  roleId: string
  beforeFiles: string[]
  submittedText: string
  sampleFileHint: string
  jobId: string
}

const phase = ref<Phase>('idle')
const statusMessage = ref('')
const errorMessage = ref('')
const jobStatus = ref<JobStatus>('')
const attemptLine = ref('')
const generatedNotes = ref<Record<string, AuditionGeneratedNote>>({})
const attempt = ref<AttemptContext | null>(null)
const pendingLocate = ref<AttemptContext | null>(null)
const pendingAudioTarget = ref<AudioTarget | null>(null)

const audioUrl = ref('')
const audioBytes = ref<ArrayBuffer | null>(null)
const loadedFile = ref('')
const loadedText = ref('')
const loadedCreatedAt = ref('')
const audioLoading = ref(false)
const loadingFile = ref('')
const playing = ref(false)
const blocked = ref(false)
const mediaError = ref('')
const playbackError = ref('')
const duration = ref(0)
const currentTime = ref(0)
const audioEl = ref<HTMLAudioElement | null>(null)

let pollTimer: ReturnType<typeof setTimeout> | undefined
let runSeq = 0
let audioSeq = 0
let alive = true

const roleId = computed(() => props.role?.id ?? '')
const roleName = computed(() => {
  const name = typeof props.role?.name === 'string' ? props.role.name.trim() : ''
  return name || roleId.value || '未选择角色'
})
const roleReady = computed(() => !!props.role && typeof props.role.selected === 'number' && Number.isFinite(props.role.selected) && props.role.selected > 0)
const roleNotes = computed(() => roleAuditionNotes(generatedNotes.value, roleId.value))
const history = computed(() => buildAuditionHistory(props.role?.samples, roleNotes.value))
const loadedSequence = computed(() => {
  if (!loadedFile.value) return 0
  const index = history.value.findIndex(item => item.file === loadedFile.value)
  return index >= 0 ? index + 1 : 0
})
const locked = computed(() => phase.value === 'submitting' || phase.value === 'waiting' || phase.value === 'locating' || phase.value === 'fetching' || phase.value === 'unknown')
const generateDisabled = computed(() => locked.value || props.externalBusy || !props.role || !roleReady.value || !text.value.trim())
const waitingStatus = computed(() => phase.value === 'submitting' || phase.value === 'waiting' || phase.value === 'locating' || phase.value === 'fetching')
const statusIsError = computed(() => phase.value === 'failed' || phase.value === 'unknown' || phase.value === 'audio-error' || phase.value === 'unlocated')
const showStatus = computed(() => phase.value !== 'idle' && phase.value !== 'ready')
const loadedTimeText = computed(() => formatAuditionTime(loadedCreatedAt.value))
const loadedDurationText = computed(() => auditionDurationLabel(duration.value))
const durationText = computed(() => duration.value > 0 ? formatAuditionClock(duration.value) : '--:--')
const downloadName = computed(() => auditionDownloadName(roleName.value, loadedCreatedAt.value))
const statusLine = computed(() => attemptLine.value)
const statusTitle = computed(() => {
  switch (phase.value) {
    case 'submitting': return '正在提交试听任务'
    case 'waiting': return jobStatus.value === 'queued' ? '排队等待生成' : '正在生成试听'
    case 'locating': return '试听已生成，正在核对音频'
    case 'fetching': return '正在加载音频'
    case 'failed': return '试听生成失败'
    case 'unknown': return '任务状态暂不可用'
    case 'audio-error': return pendingAudioTarget.value?.origin === 'generated' ? '已生成，音频读取失败' : '音频读取失败'
    case 'unlocated': return '已生成，未定位到本次音频'
    default: return ''
  }
})
const statusText = computed(() => statusIsError.value ? errorMessage.value : statusMessage.value)
const textLength = computed(() => Array.from(text.value).length)
const progressRatio = computed(() => {
  if (!(duration.value > 0)) return 0
  return Math.max(0, Math.min(1, currentTime.value / duration.value))
})
function isActiveHistory(file: string) { return phase.value === 'ready' && loadedFile.value === file }
function historySequence(index: number) { return String(index + 1).padStart(2, '0') }

watch(locked, value => { emit('busy-change', value) }, { immediate: true })
watch(roleId, () => { resetForRoleChange() })

function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message.trim()
  }
  return fallback
}

function errorStatus(error: unknown): number | undefined {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status
    if (typeof status === 'number') return status
  }
  return undefined
}

function stopPollTimer() {
  if (pollTimer !== undefined) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

function revokeAudioUrl() {
  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value)
    audioUrl.value = ''
  }
}

function pauseElement() {
  const el = audioEl.value
  if (el) {
    try { el.pause() } catch { /* 已卸载的音频元素忽略 */ }
  }
  playing.value = false
}

function resetAudio() {
  pauseElement()
  revokeAudioUrl()
  audioBytes.value = null
  loadedFile.value = ''
  loadedText.value = ''
  loadedCreatedAt.value = ''
  audioLoading.value = false
  loadingFile.value = ''
  blocked.value = false
  mediaError.value = ''
  playbackError.value = ''
  duration.value = 0
  currentTime.value = 0
  pendingAudioTarget.value = null
}

function resetForRoleChange() {
  stopPollTimer()
  runSeq++
  audioSeq++
  resetAudio()
  phase.value = 'idle'
  statusMessage.value = ''
  errorMessage.value = ''
  jobStatus.value = ''
  attemptLine.value = ''
  attempt.value = null
  pendingLocate.value = null
}

function isCurrentRun(seq: number, roleAtSubmit: string) {
  return alive && seq === runSeq && roleId.value === roleAtSubmit
}

function isCurrentAudio(seq: number, token: number, roleAtSubmit: string) {
  return isCurrentRun(seq, roleAtSubmit) && token === audioSeq
}

function describeJob(job: AuditionJob) {
  if (job.message) return job.message
  return job.status === 'queued' ? '等待处理' : '正在生成语音'
}

function schedulePoll(seq: number, context: AttemptContext) {
  stopPollTimer()
  pollTimer = setTimeout(() => { void pollJob(seq, context) }, 1200)
}

function failGeneration(message: string) {
  stopPollTimer()
  jobStatus.value = 'failed'
  phase.value = 'failed'
  statusMessage.value = ''
  errorMessage.value = message || '试听生成失败，请稍后重试'
}

async function generateAudition() {
  if (generateDisabled.value) return
  const role = props.role
  if (!role) return
  const submittedRaw = text.value
  const submittedLine = collapseAuditionText(submittedRaw)
  const roleAtSubmit = role.id
  const beforeFiles = sampleFiles(role.samples)
  const seq = ++runSeq
  audioSeq++
  stopPollTimer()
  pauseElement()
  phase.value = 'submitting'
  statusMessage.value = '等待服务响应…'
  errorMessage.value = ''
  jobStatus.value = ''
  attemptLine.value = submittedLine
  attempt.value = null
  pendingLocate.value = null
  pendingAudioTarget.value = null
  audioLoading.value = false
  loadingFile.value = ''
  blocked.value = false
  mediaError.value = ''
  playbackError.value = ''
  try {
    const raw = await speechVoiceRequest<unknown>({ action: 'speak', role: roleAtSubmit, text: submittedRaw, style: style.value })
    if (!isCurrentRun(seq, roleAtSubmit)) return
    const job = parseAuditionJob(raw)
    if (!job) throw new Error('生成任务响应无效')
    const context: AttemptContext = { roleId: roleAtSubmit, beforeFiles, submittedText: submittedLine, sampleFileHint: job.sampleFile, jobId: job.id }
    if (job.status === 'done') {
      await onJobDone(seq, context)
    } else if (job.status === 'failed') {
      failGeneration(job.message || '试听生成失败，请稍后重试')
    } else {
      attempt.value = context
      jobStatus.value = job.status
      phase.value = 'waiting'
      statusMessage.value = describeJob(job)
      schedulePoll(seq, context)
    }
  } catch (error) {
    if (!isCurrentRun(seq, roleAtSubmit)) return
    failGeneration(errorText(error, '试听生成请求失败，请稍后重试'))
  }
}

async function pollJob(seq: number, context: AttemptContext) {
  if (!isCurrentRun(seq, context.roleId)) return
  try {
    const raw = await speechVoiceRequest<unknown>({ action: 'job', id: context.jobId })
    if (!isCurrentRun(seq, context.roleId)) return
    const job = parseAuditionJob(raw)
    if (!job) throw new Error('任务状态无效')
    const nextContext: AttemptContext = { ...context, sampleFileHint: job.sampleFile || context.sampleFileHint }
    if (job.status === 'done') {
      attempt.value = nextContext
      await onJobDone(seq, nextContext)
    } else if (job.status === 'failed') {
      failGeneration(job.message || '试听生成失败，请稍后重试')
    } else {
      attempt.value = nextContext
      jobStatus.value = job.status
      phase.value = 'waiting'
      statusMessage.value = describeJob(job)
      schedulePoll(seq, nextContext)
    }
  } catch (error) {
    if (!isCurrentRun(seq, context.roleId)) return
    if (errorStatus(error) === 404) {
      failGeneration(errorText(error, '试听任务不存在，请重新生成'))
      return
    }
    attempt.value = context
    jobStatus.value = ''
    phase.value = 'unknown'
    statusMessage.value = ''
    errorMessage.value = `任务状态读取失败：${errorText(error, '网络异常')}`
  }
}

function retryPoll() {
  const context = attempt.value
  if (phase.value !== 'unknown' || !context) return
  if (!isCurrentRun(runSeq, context.roleId)) return
  phase.value = 'waiting'
  jobStatus.value = ''
  statusMessage.value = '正在重新查询任务状态…'
  errorMessage.value = ''
  void pollJob(runSeq, context)
}

async function onJobDone(seq: number, context: AttemptContext) {
  stopPollTimer()
  if (!isCurrentRun(seq, context.roleId)) return
  attempt.value = context
  jobStatus.value = 'done'
  phase.value = 'locating'
  statusMessage.value = '正在核对本次音频…'
  errorMessage.value = ''
  await locateAndLoad(seq, context)
}

async function locateAndLoad(seq: number, context: AttemptContext) {
  if (!isCurrentRun(seq, context.roleId)) return
  let afterRole: AuditionRoleLike | null = null
  let refreshError = ''
  try {
    const roles = await props.refreshRoles()
    if (!isCurrentRun(seq, context.roleId)) return
    if (Array.isArray(roles)) afterRole = roles.find(item => item && item.id === context.roleId) ?? null
  } catch (error) {
    refreshError = errorText(error, '刷新角色库失败')
  }
  if (!isCurrentRun(seq, context.roleId)) return
  const resolution = resolveAuditionTarget(context.sampleFileHint, context.beforeFiles, afterRole?.samples)
  if (!resolution.file) {
    const reason = refreshError
      ? `试听已生成，但刷新角色库失败：${refreshError}`
      : resolution.ambiguous
        ? '试听已生成，但角色样本变化不唯一，无法确定本次音频；未自动播放。'
        : '试听已生成，但未在角色库中找到新增样本；未自动播放。'
    phase.value = 'unlocated'
    statusMessage.value = ''
    errorMessage.value = reason
    pendingLocate.value = context
    pendingAudioTarget.value = null
    return
  }
  const createdAt = resolution.sample?.createdAt
  const note: AuditionGeneratedNote = {
    text: context.submittedText,
    ...(createdAt ? { createdAt } : {}),
  }
  generatedNotes.value = {
    ...generatedNotes.value,
    [auditionNoteKey(context.roleId, resolution.file)]: note,
  }
  const target: AudioTarget = {
    roleId: context.roleId,
    file: resolution.file,
    text: context.submittedText,
    ...(createdAt ? { createdAt } : {}),
    origin: 'generated',
  }
  pendingLocate.value = null
  pendingAudioTarget.value = target
  await loadAudio(target, true, seq)
}

async function retryLocate() {
  const context = pendingLocate.value
  if (phase.value !== 'unlocated' || !context || locked.value) return
  if (!isCurrentRun(runSeq, context.roleId)) return
  phase.value = 'locating'
  statusMessage.value = '正在重新核对本次音频…'
  errorMessage.value = ''
  await locateAndLoad(runSeq, context)
}

async function loadAudio(target: AudioTarget, autoplay: boolean, seq = runSeq) {
  if (!isCurrentRun(seq, target.roleId)) return
  const token = ++audioSeq
  pendingAudioTarget.value = target
  audioBytes.value = null
  phase.value = 'fetching'
  statusMessage.value = '正在加载音频…'
  errorMessage.value = ''
  blocked.value = false
  mediaError.value = ''
  playbackError.value = ''
  audioLoading.value = true
  loadingFile.value = target.file
  pauseElement()
  try {
    const raw = await speechVoiceRequest<{ audioBase64?: unknown }>({ action: 'audio', role: target.roleId, kind: 'sample', name: target.file })
    if (!isCurrentAudio(seq, token, target.roleId)) return
    const encoded = raw && typeof raw === 'object' ? raw.audioBase64 : undefined
    if (typeof encoded !== 'string' || !encoded) throw new Error('声音库没有返回音频')
    let binary = ''
    try {
      binary = atob(encoded)
    } catch {
      throw new Error('返回的音频数据无效')
    }
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    if (!bytes.length) throw new Error('声音库返回的音频为空')
    if (!isCurrentAudio(seq, token, target.roleId)) return
    revokeAudioUrl()
    audioUrl.value = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
    audioBytes.value = bytes.buffer.slice(0) as ArrayBuffer
    loadedFile.value = target.file
    loadedText.value = target.text
    loadedCreatedAt.value = target.createdAt ?? ''
    audioLoading.value = false
    loadingFile.value = ''
    duration.value = 0
    currentTime.value = 0
    phase.value = 'ready'
    statusMessage.value = ''
    errorMessage.value = ''
    await nextTick()
    if (!isCurrentAudio(seq, token, target.roleId)) return
    if (autoplay) await attemptAutoplay(seq, token, target.roleId)
  } catch (error) {
    if (!isCurrentAudio(seq, token, target.roleId)) return
    audioLoading.value = false
    loadingFile.value = ''
    phase.value = 'audio-error'
    statusMessage.value = ''
    const message = errorText(error, '音频读取失败')
    errorMessage.value = target.origin === 'generated' ? `试听已生成，但音频读取失败：${message}` : `音频读取失败：${message}`
  }
}

async function retryAudio() {
  const target = pendingAudioTarget.value
  if (!target) return
  if (phase.value !== 'audio-error' && !mediaError.value) return
  if (locked.value && phase.value !== 'audio-error') return
  if (!isCurrentRun(runSeq, target.roleId)) return
  mediaError.value = ''
  phase.value = 'fetching'
  await loadAudio(target, true, runSeq)
}

async function attemptAutoplay(seq: number, token: number, roleAtSubmit: string) {
  const el = audioEl.value
  if (!el) {
    blocked.value = true
    playing.value = false
    return
  }
  emit('play-audio')
  try {
    await el.play()
    if (!isCurrentAudio(seq, token, roleAtSubmit)) return
    playing.value = true
    blocked.value = false
  } catch (error) {
    if (!isCurrentAudio(seq, token, roleAtSubmit)) return
    if (error instanceof DOMException && error.name === 'AbortError') return
    playing.value = false
    blocked.value = true
  }
}

async function togglePlay() {
  const el = audioEl.value
  if (!el || !audioUrl.value) return
  if (playing.value || (!el.paused && !el.ended)) {
    try { el.pause() } catch { /* 忽略 */ }
    playing.value = false
    return
  }
  emit('play-audio')
  blocked.value = false
  playbackError.value = ''
  try {
    if (el.ended) {
      try { el.currentTime = 0 } catch { /* 忽略 */ }
      currentTime.value = 0
    }
    await el.play()
    playing.value = true
    blocked.value = false
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    playing.value = false
    blocked.value = true
  }
}

async function playHistory(item: AuditionHistoryItem) {
  const role = props.role
  if (!role || !role.id || locked.value) return
  if (audioLoading.value && loadingFile.value === item.file) return
  if (loadedFile.value === item.file && audioUrl.value && phase.value === 'ready' && !mediaError.value) {
    await togglePlay()
    return
  }
  const target: AudioTarget = {
    roleId: role.id,
    file: item.file,
    text: item.text ?? '',
    ...(item.createdAt ? { createdAt: item.createdAt } : {}),
    origin: 'history',
  }
  await loadAudio(target, true)
}

function syncDuration() {
  const el = audioEl.value
  if (!el) return
  if (Number.isFinite(el.duration) && el.duration > 0) duration.value = el.duration
}

function onAudioMeta() {
  syncDuration()
  const el = audioEl.value
  if (el && Number.isFinite(el.currentTime)) currentTime.value = el.currentTime
}

function onAudioTimeUpdate() {
  const el = audioEl.value
  if (!el) return
  if (Number.isFinite(el.currentTime)) currentTime.value = el.currentTime
  if (Number.isFinite(el.duration) && el.duration > 0) duration.value = el.duration
}

function onAudioPlay() {
  playing.value = true
  blocked.value = false
}

function onAudioPause() {
  playing.value = false
}

function onAudioEnded() {
  playing.value = false
  const el = audioEl.value
  if (el && Number.isFinite(el.duration) && el.duration > 0) currentTime.value = el.duration
}

function onAudioError() {
  if (phase.value !== 'ready' || !audioUrl.value) return
  playing.value = false
  mediaError.value = '音频无法播放，请重新获取。'
}

function onSeek(event: Event) {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  const value = Number(input.value)
  const el = audioEl.value
  if (!el || !Number.isFinite(value)) return
  const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration.value
  if (!(max > 0)) return
  const next = Math.max(0, Math.min(value, max))
  try { el.currentTime = next } catch { /* 忽略 */ }
  currentTime.value = next
}

function onOtherAudioPlay(event: Event) {
  const target = event.target
  if (typeof HTMLAudioElement === 'undefined' || !(target instanceof HTMLAudioElement)) return
  if (target === audioEl.value) return
  const el = audioEl.value
  if (el && !el.paused) {
    try { el.pause() } catch { /* 忽略 */ }
    playing.value = false
  }
}

function pause() {
  pauseElement()
}

defineExpose({ pause })

onMounted(() => {
  document.addEventListener('play', onOtherAudioPlay, true)
})

onBeforeUnmount(() => {
  alive = false
  stopPollTimer()
  runSeq++
  audioSeq++
  resetAudio()
  emit('busy-change', false)
  document.removeEventListener('play', onOtherAudioPlay, true)
})
</script>

<template>
  <div class="va" data-testid="voice-audition">
    <header class="va-head">
      <div class="va-title">
        <span class="va-title-icon" aria-hidden="true"><Icon name="AudioLines" :size="18"/></span>
        <h2>用台词试听</h2>
      </div>
      <div class="va-current">
        <span class="va-voice" :title="props.role ? roleName : '未选择角色'"><Icon name="AudioLines" :size="14"/><b>{{ props.role ? roleName : '未选择角色' }}</b></span>
        <span :class="['va-pill', { ready: roleReady }]"><i aria-hidden="true"></i>{{ roleReady ? '已定档' : props.role ? '未定档' : '待选择' }}</span>
        <span :class="['va-config', { ready: configured }]"><i aria-hidden="true"></i>{{ configured ? 'MiMo 已配置' : 'MiMo 待配置' }}</span>
      </div>
    </header>

    <p v-if="!props.role" class="va-guide">从左侧选择声音角色，或在下方添加声音角色后生成试听。</p>
    <div v-else-if="!roleReady" class="va-guide warn" role="status">
      <span>当前声音尚未定档，请先在角色详情填写名称并选择参考片段。</span>
      <button type="button" class="va-guide-action" @click="emit('locate-detail')"><Icon name="ArrowUp" :size="13"/>去选择参考片段</button>
    </div>

    <div class="va-compose">
      <div class="va-field">
        <div class="va-label-row">
          <label class="va-label" for="va-line-text"><Icon name="FileText" :size="15"/>试听台词</label>
          <span class="va-count">{{ textLength }} 字</span>
        </div>
        <textarea id="va-line-text" v-model="text" class="va-textarea" rows="3" placeholder="输入台词。长文请用空行分段，每段最多 40 个字符。"/>
      </div>
      <div class="va-controls">
        <label class="va-field va-style">
          <span class="va-label"><Icon name="SlidersHorizontal" :size="15"/>语气与读法</span>
          <input v-model="style" class="va-style-input" placeholder="例如：自然、平静地朗读"/>
        </label>
        <button type="button" class="va-generate" :class="{ loading: locked }" :disabled="generateDisabled" :aria-busy="locked" @click="generateAudition">
          <span v-if="locked" class="va-bars" aria-hidden="true"><i></i><i></i><i></i></span>
          <Icon v-else name="Play" :size="16"/>
          <span>生成试听</span>
        </button>
      </div>
      <p class="va-hint">{{ props.externalBusy ? '处理完成后可生成试听' : '生成会发送参考音频与台词至 MiMo' }}</p>
    </div>

    <div v-if="showStatus" :class="['va-status', { error: statusIsError, busy: waitingStatus }]" :role="statusIsError ? 'alert' : 'status'" aria-live="polite">
      <span class="va-status-icon" aria-hidden="true">
        <span v-if="waitingStatus" class="va-bars"><i></i><i></i><i></i><i></i></span>
        <Icon v-else-if="statusIsError" name="AlertCircle" :size="16"/>
        <Icon v-else name="Info" :size="16"/>
      </span>
      <div class="va-status-copy">
        <strong>{{ statusTitle }}</strong>
        <span v-if="statusText" class="va-status-detail">{{ statusText }}</span>
        <span v-if="statusLine" class="va-status-line">台词：{{ statusLine }}</span>
        <div v-if="phase === 'unknown'" class="va-status-actions"><button type="button" class="va-mini-btn" @click="retryPoll">重试查询任务</button></div>
        <div v-else-if="phase === 'audio-error'" class="va-status-actions"><button type="button" class="va-mini-btn" @click="retryAudio">重试获取音频</button></div>
        <div v-else-if="phase === 'unlocated'" class="va-status-actions"><button type="button" class="va-mini-btn" @click="retryLocate">刷新并定位</button></div>
      </div>
    </div>

    <div v-if="phase === 'ready' && audioUrl" class="va-result">
      <div class="va-result-head">
        <div class="va-result-copy">
          <span v-if="loadedSequence > 0" class="va-result-seq">试听 {{ loadedSequence }}</span>
          <strong :title="loadedText || '历史试听'">{{ loadedText || '历史试听' }}</strong>
        </div>
        <div class="va-result-meta">
          <small v-if="loadedTimeText" class="va-meta">{{ loadedTimeText }}</small>
          <small v-if="loadedDurationText" class="va-meta va-duration">{{ loadedDurationText }}</small>
          <span v-if="playing" class="va-playing"><span class="va-bars" aria-hidden="true"><i></i><i></i><i></i></span>播放中</span>
        </div>
      </div>
      <div class="va-player">
        <button type="button" class="va-play" :aria-label="playing ? '暂停试听' : '播放试听'" :title="playing ? '暂停试听' : '播放试听'" @click="togglePlay">
          <Icon :name="playing ? 'CirclePause' : 'Play'" :size="18"/>
        </button>
        <div class="va-wave">
          <AuditionWaveform :source="audioBytes" :progress="progressRatio"/>
          <input class="va-progress" type="range" min="0" :max="duration > 0 ? duration : 0" step="0.01" :value="currentTime" :disabled="!(duration > 0)" aria-label="试听进度" :aria-valuetext="`${formatAuditionClock(currentTime)} / ${durationText}`" @input="onSeek">
        </div>
        <span class="va-time" aria-label="试听时长">{{ formatAuditionClock(currentTime) }} / {{ durationText }}</span>
        <a class="va-download" :href="audioUrl" :download="downloadName"><Icon name="Download" :size="15"/><span>下载</span></a>
      </div>
      <div v-if="blocked && !playing" class="va-blocked" role="status">
        <span>浏览器阻止了自动播放</span>
        <button type="button" class="va-mini-btn primary" @click="togglePlay"><Icon name="Play" :size="13"/>点击播放试听</button>
      </div>
      <p v-if="playbackError || mediaError" class="va-play-error" role="alert">
        {{ playbackError || mediaError }}
        <button type="button" class="va-mini-btn" @click="retryAudio">重试获取音频</button>
      </p>
      <audio ref="audioEl" data-testid="audition-player" class="va-native-audio" :src="audioUrl" preload="metadata" @loadedmetadata="onAudioMeta" @durationchange="onAudioMeta" @timeupdate="onAudioTimeUpdate" @play="onAudioPlay" @pause="onAudioPause" @ended="onAudioEnded" @error="onAudioError"></audio>
    </div>

    <section class="va-history" data-testid="audition-history" aria-label="试听历史">
      <div class="va-history-head"><span><Icon name="Clock3" :size="15"/>试听历史</span><small v-if="history.length">{{ history.length }} 条</small></div>
      <p v-if="!history.length" class="va-history-empty">生成后可在这里回放。</p>
      <div v-else class="va-history-list">
        <button v-for="(item, index) in history" :key="item.file" type="button" :class="['va-history-item', { active: isActiveHistory(item.file), loading: audioLoading && loadingFile === item.file }]" :disabled="locked" :aria-label="auditionHistoryAriaLabel(item, index)" @click="playHistory(item)">
          <span class="va-history-seq" aria-hidden="true">{{ historySequence(index) }}</span>
          <span class="va-history-icon" aria-hidden="true">
            <span v-if="audioLoading && loadingFile === item.file" class="va-spinner"></span>
            <Icon v-else :name="isActiveHistory(item.file) && playing ? 'CirclePause' : 'Play'" :size="13"/>
          </span>
          <span class="va-history-copy">
            <strong :title="item.text || '历史试听'">{{ item.text || '历史试听' }}</strong>
            <small v-if="formatAuditionTime(item.createdAt) || (isActiveHistory(item.file) && loadedDurationText)" class="va-history-meta">
              <span v-if="formatAuditionTime(item.createdAt)">{{ formatAuditionTime(item.createdAt) }}</span>
              <span v-if="isActiveHistory(item.file) && loadedDurationText">{{ loadedDurationText }}</span>
            </small>
          </span>
          <span v-if="isActiveHistory(item.file)" class="va-history-badge">当前</span>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.va{display:flex;flex-direction:column;gap:14px;min-width:0;max-width:100%;box-sizing:border-box;padding:20px 22px;border:1px solid #e4e8f0;border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04);font-size:14px;color:#18213d}
.va-head{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;min-width:0}
.va-title{display:flex;align-items:center;gap:9px;min-width:0}
.va-title-icon{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:10px;background:#eeecfd;color:#5146e5}
.va-title h2{margin:0;font-size:16px;line-height:1.4;font-weight:650;letter-spacing:-.01em;color:#18213d}
.va-current{display:flex;align-items:center;justify-content:flex-end;gap:6px 10px;flex-wrap:wrap;min-width:0;max-width:100%}
.va-voice{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;color:#3d4762;font-size:14px;line-height:1.4}
.va-voice svg{color:#5146e5}
.va-voice b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.va-pill,.va-config{display:inline-flex;align-items:center;gap:5px;font-size:13px;line-height:1.4;white-space:nowrap;color:#707b93}
.va-pill i,.va-config i{display:block;flex:none;width:6px;height:6px;border-radius:50%;background:#b7c0d2}
.va-pill.ready{color:#0f766e}
.va-pill.ready i,.va-config.ready i{background:#14b8a6}
.va-config.ready{color:#4b5873}

.va-guide{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin:0;padding:10px 12px;border-radius:12px;background:#f5f7fb;color:#4c5872;font-size:14px;line-height:1.65;overflow-wrap:anywhere}
.va-guide.warn{background:#fff7e9;border:1px solid #f1e0c2;color:#7d5316}
.va-guide-action{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:36px;padding:0 12px;border:1px solid #e3d2b0;border-radius:10px;background:#fff;color:#7a5218;font:inherit;font-size:14px;line-height:1.3;white-space:nowrap;cursor:pointer}
.va-guide-action:hover{border-color:#cfb27f;background:#fffdf8}

.va-compose{display:flex;flex-direction:column;gap:10px;min-width:0;max-width:100%}
.va-field{display:flex;flex-direction:column;gap:6px;min-width:0;max-width:100%}
.va-label-row{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.va-label{display:inline-flex;align-items:center;gap:6px;font-size:14px;font-weight:600;line-height:1.5;color:#2b3550}
.va-label svg{color:#5146e5}
.va-count{flex:none;font-size:13px;line-height:1.5;color:#6b7690;font-variant-numeric:tabular-nums}
.va-textarea{display:block;width:100%;min-width:0;max-width:100%;min-height:112px;margin:0;padding:12px 14px;border:1px solid #dce2ee;border-radius:12px;background:#fff;color:#18213d;font:inherit;font-size:17px;line-height:1.8;font-weight:400;letter-spacing:.01em;resize:vertical;box-sizing:border-box}
.va-textarea::placeholder{color:#8b95aa}
.va-textarea:hover{border-color:#c6cde0}
.va-textarea:focus{outline:none;border-color:#5146e5;box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.va-controls{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:10px 12px;min-width:0}
.va-style{flex:1 1 auto}
.va-style-input{display:block;width:100%;min-width:0;max-width:100%;height:48px;min-height:48px;margin:0;padding:0 14px;border:1px solid #dce2ee;border-radius:12px;background:#fff;color:#18213d;font:inherit;font-size:15px;line-height:1.4;box-sizing:border-box}
.va-style-input::placeholder{color:#8b95aa}
.va-style-input:hover{border-color:#c6cde0}
.va-style-input:focus{outline:none;border-color:#5146e5;box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.va-generate{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-width:148px;height:48px;min-height:48px;padding:0 22px;border:0;border-radius:12px;background:#5146e5;color:#fff;font:inherit;font-size:15px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;box-shadow:0 6px 16px rgba(81,70,229,.24);transition:background .15s ease,box-shadow .15s ease,transform .15s ease,opacity .15s ease}
.va-generate:hover:not(:disabled){background:#4338ca;box-shadow:0 8px 18px rgba(81,70,229,.3);transform:translateY(-1px)}
.va-generate:active:not(:disabled){transform:translateY(0);box-shadow:0 4px 10px rgba(81,70,229,.22)}
.va-generate:disabled{opacity:.5;cursor:not-allowed;box-shadow:none}
.va-generate.loading{background:#625ae8}
.va-generate.loading:disabled{opacity:.86;cursor:progress}
.va-generate .va-bars{height:13px}
.va-hint{margin:0;font-size:13px;line-height:1.5;color:#66718a;text-align:right;overflow-wrap:anywhere}

.va-bars{display:inline-flex;align-items:flex-end;flex:none;gap:2px;height:14px}
.va-bars i{display:block;width:3px;height:100%;border-radius:2px;background:currentColor;transform-origin:bottom;animation:va-bar .9s ease-in-out infinite}
.va-bars i:nth-child(2){animation-delay:.15s}
.va-bars i:nth-child(3){animation-delay:.3s}
.va-bars i:nth-child(4){animation-delay:.45s}
@keyframes va-bar{0%,100%{transform:scaleY(.35);opacity:.65}50%{transform:scaleY(1);opacity:1}}

.va-status{display:flex;align-items:flex-start;gap:9px;min-width:0;max-width:100%;padding:11px 13px;border:1px solid #e3e7f1;border-radius:12px;background:#f6f7fb;color:#3c4760;animation:va-rise .2s ease-out}
.va-status.busy{background:#f2f1fe;border-color:#dbd7fa;color:#37326b}
.va-status.error{background:#fff4ef;border-color:#f4d6cc;color:#93361b}
.va-status-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;min-height:20px}
.va-status-copy{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:14px;line-height:1.6;overflow-wrap:anywhere}
.va-status-copy strong{font-size:14px;font-weight:600;line-height:1.5}
.va-status-detail{opacity:.92}
.va-status-line{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:13px;opacity:.82}
.va-status-actions{margin-top:5px;display:flex;gap:8px;flex-wrap:wrap}
.va-mini-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:38px;padding:0 13px;border:1px solid #cfd6e5;border-radius:10px;background:#fff;color:#2b3550;font:inherit;font-size:14px;line-height:1.3;white-space:nowrap;cursor:pointer}
.va-mini-btn:hover{background:#f7f8fc;border-color:#b9c2d8}
.va-mini-btn.primary{border-color:#5146e5;background:#5146e5;color:#fff}
.va-mini-btn.primary:hover{border-color:#4338ca;background:#4338ca}
.va-guide-action:focus-visible,.va-generate:focus-visible,.va-mini-btn:focus-visible,.va-history-item:focus-visible{outline:2px solid #5146e5;outline-offset:2px}

@keyframes va-rise{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:translateY(0)}}
.va-result{position:relative;display:flex;flex-direction:column;gap:12px;min-width:0;max-width:100%;padding:16px 18px;border:1px solid #253257;border-radius:14px;background:#18213d;color:#f2f5fc;animation:va-rise .22s ease-out}
.va-result-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;min-width:0}
.va-result-copy{display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;min-width:0;max-width:100%}
.va-result-seq{flex:none;margin-top:1px;padding:2px 8px;border-radius:7px;background:rgba(255,255,255,.1);color:#c7d2fe;font-size:12px;font-weight:600;line-height:1.5;white-space:nowrap;font-variant-numeric:tabular-nums}
.va-result-copy strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-width:0;max-width:100%;font-size:15px;font-weight:600;line-height:1.55;color:#f6f8fe;overflow-wrap:anywhere}
.va-result-meta{display:flex;align-items:center;justify-content:flex-end;gap:4px 10px;flex-wrap:wrap;min-width:0}
.va-meta{font-size:12px;line-height:1.5;color:#a9b5cf;white-space:nowrap}
.va-duration{color:#c7d2fe}
.va-playing{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:500;line-height:1.5;color:#5eead4;white-space:nowrap}
.va-playing .va-bars{height:10px}
.va-playing .va-bars i{width:2px}

.va-player{display:grid;grid-template-columns:44px minmax(0,1fr) auto auto;grid-template-areas:"play wave time download";align-items:center;gap:10px;min-width:0;max-width:100%}
.va-play{grid-area:play;display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:#5146e5;color:#fff;cursor:pointer;box-shadow:0 4px 14px rgba(81,70,229,.4);transition:background .15s ease,transform .15s ease}
.va-play:hover{background:#6258ee;transform:scale(1.04)}
.va-wave{--va-range-thumb:16px;grid-area:wave;position:relative;min-width:0;width:100%;height:46px;border:1px solid rgba(255,255,255,.08);border-radius:10px;background:rgba(255,255,255,.05);overflow:hidden}
.va-progress{position:absolute;inset:0;z-index:2;display:block;width:100%;min-width:0;max-width:100%;height:100%;min-height:0;margin:0;padding:0;border:0;border-radius:10px;background:transparent;opacity:0;cursor:pointer;-webkit-appearance:none;appearance:none;box-sizing:border-box}
.va-progress::-webkit-slider-thumb{-webkit-appearance:none;width:var(--va-range-thumb,16px);height:var(--va-range-thumb,16px);border:0;border-radius:50%;background:transparent}
.va-progress::-moz-range-thumb{width:var(--va-range-thumb,16px);height:var(--va-range-thumb,16px);border:0;border-radius:50%;background:transparent}
.va-progress:disabled{cursor:default}
.va-wave:has(.va-progress:focus-visible){outline:2px solid #a5b4fc;outline-offset:2px}
.va-time{grid-area:time;display:inline-block;font-size:12px;line-height:1.4;color:#b9c4dc;white-space:nowrap;font-variant-numeric:tabular-nums}
.va-download{grid-area:download;position:relative;display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:40px;max-width:100%;box-sizing:border-box;padding:0 12px;border:1px solid rgba(255,255,255,.16);border-radius:10px;background:rgba(255,255,255,.04);color:#e6ebf8;font-size:14px;font-weight:500;line-height:1.2;text-decoration:none;white-space:nowrap;transition:background .15s ease,border-color .15s ease}
.va-download:hover{background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.28)}
.va-play:focus-visible,.va-download:focus-visible,.va-result .va-mini-btn:focus-visible{outline:2px solid #a5b4fc;outline-offset:2px}

.va-result .va-mini-btn{border-color:rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:#eef2fb}
.va-result .va-mini-btn:hover{border-color:rgba(255,255,255,.3);background:rgba(255,255,255,.14)}
.va-result .va-mini-btn.primary{border-color:#5146e5;background:#5146e5;color:#fff}
.va-result .va-mini-btn.primary:hover{border-color:#4338ca;background:#4338ca}
.va-blocked{display:flex;align-items:center;justify-content:space-between;gap:8px 10px;flex-wrap:wrap;padding:8px 10px;border:1px solid rgba(255,255,255,.12);border-radius:10px;background:rgba(255,255,255,.06);color:#dbe2f2;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.va-blocked .va-mini-btn{min-height:36px;font-size:13px}
.va-play-error{display:flex;align-items:center;justify-content:space-between;gap:8px 10px;flex-wrap:wrap;margin:0;padding:8px 10px;border:1px solid rgba(254,205,211,.35);border-radius:10px;background:rgba(153,27,27,.24);color:#fecdd3;font-size:13px;line-height:1.55;overflow-wrap:anywhere}
.va-native-audio{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden}

.va-history{display:flex;flex-direction:column;gap:9px;min-width:0;max-width:100%;padding-top:14px;border-top:1px solid #e8ebf2}
.va-history-head{display:flex;align-items:center;gap:7px;font-size:14px;font-weight:600;line-height:1.4;color:#18213d}
.va-history-head>span{display:inline-flex;align-items:center;gap:6px}
.va-history-head svg{color:#5146e5}
.va-history-head small{font-size:13px;font-weight:400;color:#6b7690}
.va-history-empty{margin:0;font-size:14px;line-height:1.6;color:#6b7690}
.va-history-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,100%),1fr));gap:8px;min-width:0;max-width:100%;max-height:190px;overflow:auto;padding:1px}
.va-history-item{display:grid;grid-template-columns:auto auto minmax(0,1fr);align-items:center;gap:9px;width:100%;min-width:0;max-width:100%;min-height:56px;box-sizing:border-box;padding:8px 10px;border:1px solid #e4e8f1;border-radius:12px;background:#fff;color:#26304a;text-align:left;font:inherit;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.va-history-item:hover:not(:disabled){border-color:#c9c4f4;background:#faf9ff}
.va-history-item.active{grid-template-columns:auto auto minmax(0,1fr) auto;border-color:#b7b0f3;background:#f3f1fe;box-shadow:inset 0 0 0 1px rgba(81,70,229,.08)}
.va-history-item:disabled{cursor:default;opacity:.58}
.va-history-item.loading{border-color:#b7b0f3}
.va-history-seq{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:28px;height:28px;padding:0 5px;box-sizing:border-box;border-radius:8px;background:#f0f2f8;color:#5a6580;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;font-variant-numeric:tabular-nums}
.va-history-item.active .va-history-seq{background:#5146e5;color:#fff}
.va-history-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:32px;height:32px;border-radius:50%;background:#f0f2f8;color:#5146e5}
.va-history-item.active .va-history-icon{background:#5146e5;color:#fff}
.va-spinner{width:12px;height:12px;border-radius:50%;border:2px solid #cfcbf3;border-top-color:#5146e5;animation:va-spin .7s linear infinite}
@keyframes va-spin{to{transform:rotate(360deg)}}
.va-history-copy{display:flex;flex-direction:column;gap:2px;min-width:0;max-width:100%;overflow:hidden}
.va-history-copy strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:500;line-height:1.5;color:#1f2941}
.va-history-meta{display:flex;align-items:center;gap:2px 6px;flex-wrap:wrap;min-width:0;max-width:100%;font-size:12px;line-height:1.4;color:#6f7a92}
.va-history-meta span{white-space:nowrap}
.va-history-badge{flex:none;padding:2px 7px;border-radius:999px;background:#e4f6f2;color:#0f766e;font-size:12px;font-weight:500;line-height:1.4;white-space:nowrap}

@media(max-width:700px){
  .va{padding:14px 14px 16px;gap:12px}
  .va-current{justify-content:flex-start}
  .va-textarea{min-height:104px;padding:11px 12px;font-size:16px}
  .va-controls{grid-template-columns:minmax(0,1fr);align-items:stretch}
  .va-style-input{font-size:16px}
  .va-generate{width:100%;height:46px;min-height:46px}
  .va-hint{text-align:left}
  .va-guide-action,.va-mini-btn,.va-download{min-height:44px}
  .va-guide-action,.va-mini-btn{padding:0 14px}
  .va-download{padding:0 10px}
  .va-result{padding:13px 12px;gap:10px}
  .va-player{grid-template-columns:auto minmax(0,1fr) auto;grid-template-areas:"play time download" "wave wave wave";column-gap:8px;row-gap:8px}
  .va-play{width:44px;height:44px}
  .va-wave{height:48px}
  .va-time{align-self:center}
  .va-result-meta{justify-content:flex-start}
  .va-blocked .va-mini-btn{min-height:44px}
  .va-history-list{grid-template-columns:minmax(0,1fr);max-height:none}
  .va-history-item{min-height:60px;padding:9px 10px}
}
@media(max-width:340px){
  .va-download{width:44px;padding:0}
  .va-download span{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
}
@media(prefers-reduced-motion:reduce){
  .va-bars i,.va-spinner{animation:none!important}
  .va-result,.va-status{animation:none!important}
  .va-play,.va-generate{transition:none}
}
</style>
