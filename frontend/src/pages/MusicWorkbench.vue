<script setup lang="ts">
import {computed,onBeforeUnmount,onMounted,reactive,ref,watch} from 'vue'
import {useRoute} from 'vue-router'
import {useWorkbench} from '../stores/workbench'
import Icon from '../components/Icon.vue'
import type {Asset} from '../lib/domain'
import {
  MUSIC_MAX_DURATION, MUSIC_MAX_LYRICS, MUSIC_MAX_PROMPT, MUSIC_MIN_DURATION, MUSIC_POLL_INTERVAL_MS,
  MUSIC_POLL_MAX_DELAY_MS, MusicApiError, buildMusicAsset, buildMusicRequest, createEmptyMusicDraft,
  findExistingMusicAsset, formatMusicDuration, formatMusicSize, isActiveMusicJob, isDefinitiveMusicRejection,
  musicApi, musicDownloadName, musicStatusNames, swapMusicDraft, validMusicFileRef,
  type MusicDraft, type MusicHealth, type MusicJob, type MusicStatus,
} from '../lib/music'

const store = useWorkbench()
const route = useRoute()
const projects = computed(() => store.actualProjects)
const initialProjectId = typeof route.query.projectId === 'string' ? route.query.projectId.trim() : ''
const projectId = ref(initialProjectId && projects.value.some(project => project.id === initialProjectId) ? initialProjectId : '')

const drafts = new Map<string, MusicDraft>()
const form = reactive<MusicDraft>(createEmptyMusicDraft())
const submitting = ref(false)
const error = ref('')
const notice = ref('')
const formErrors = ref<string[]>([])
let alive = true
let submitSeq = 0

const health = ref<MusicHealth | null>(null)
const healthError = ref('')
const healthChecking = ref(false)
const healthUnstable = ref(false)
let healthFailures = 0
let healthSeq = 0
let healthRetryTimer: ReturnType<typeof setTimeout> | undefined

const jobs = ref<MusicJob[]>([])
const currentJobs = computed(() => jobs.value.filter(job => job.projectId === projectId.value))
const activeJobs = computed(() => currentJobs.value.filter(isActiveMusicJob))
const jobsLoading = ref(false)
const jobsRefreshing = ref(false)
const reconciling = ref(false)
const historyLoaded = ref(false)
const historyBusy = computed(() => jobsLoading.value || jobsRefreshing.value || reconciling.value)
const jobsError = ref('')
const pollWarning = ref('')
const addingJobId = ref('')
let pollFailures = 0
let epoch = 0
let jobsSeq = 0
let addSeq = 0
let reconcileSeq = 0
let pollTimer: ReturnType<typeof setTimeout> | undefined
let pollBusyEpoch = -1

function errorMessage(value: unknown, fallback: string) {
  return value instanceof Error && value.message ? value.message : fallback
}

function clearHealthRetry() {
  if (healthRetryTimer) {
    clearTimeout(healthRetryTimer)
    healthRetryTimer = undefined
  }
}

async function checkHealth() {
  if (healthChecking.value) return
  healthChecking.value = true
  clearHealthRetry()
  const seq = ++healthSeq
  try {
    const result = await musicApi.health()
    if (!alive || seq !== healthSeq) return
    health.value = result
    healthError.value = ''
    healthUnstable.value = false
    healthFailures = 0
  } catch (caught) {
    if (!alive || seq !== healthSeq) return
    healthFailures += 1
    const message = errorMessage(caught, '无法读取连接诊断')
    // 单次刷新失败保留上次结果并自动重试，连续失败才显示连接异常，避免瞬时抖动误报。
    if (health.value !== null && healthFailures === 1) {
      healthUnstable.value = true
      healthRetryTimer = setTimeout(() => {
        healthRetryTimer = undefined
        if (alive) void checkHealth()
      }, 2500)
    } else {
      healthUnstable.value = false
      healthError.value = message
    }
  } finally {
    if (seq === healthSeq) healthChecking.value = false
  }
}

const healthStatus = computed(() => {
  if (healthChecking.value && !health.value && !healthError.value) {
    return {label: '检测中', tone: 'neutral', message: '正在读取本机音乐服务状态…'}
  }
  if (healthError.value) return {label: '连接异常', tone: 'warning', message: healthError.value}
  if (!health.value) return {label: '等待检测', tone: 'neutral', message: '尚未读取连接诊断，请点击“重新检测”。'}
  if (health.value.ready) return {label: '已就绪', tone: 'success', message: health.value.message || 'ACE-Step 1.5 已就绪'}
  return {label: '未就绪', tone: 'warning', message: health.value.message || 'ACE-Step 1.5 尚未就绪'}
})

function clearPollTimer() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = undefined
  }
}

function stale(epochAtStart: number, targetProjectId: string) {
  return !alive || epochAtStart !== epoch || projectId.value !== targetProjectId
}

function replaceJob(job: MusicJob) {
  if (job.projectId !== projectId.value) return
  const index = jobs.value.findIndex(item => item.id === job.id)
  if (index >= 0) jobs.value.splice(index, 1, job)
  else jobs.value.unshift(job)
}

function schedulePoll(delay = MUSIC_POLL_INTERVAL_MS) {
  if (!alive) return
  clearPollTimer()
  const currentEpoch = epoch
  const targetProjectId = projectId.value
  if (!targetProjectId || pollBusyEpoch === currentEpoch) return
  if (!jobs.value.some(job => job.projectId === targetProjectId && isActiveMusicJob(job))) return
  pollTimer = setTimeout(() => {
    pollTimer = undefined
    void pollActive(currentEpoch, targetProjectId)
  }, delay)
}

async function pollActive(currentEpoch: number, targetProjectId: string) {
  if (stale(currentEpoch, targetProjectId) || pollBusyEpoch === currentEpoch) return
  const pending = jobs.value.filter(job => job.projectId === targetProjectId && isActiveMusicJob(job))
  if (!pending.length) return
  pollBusyEpoch = currentEpoch
  let delay: number | null = null
  try {
    const results = await Promise.all(pending.map(async job => ({
      id: job.id,
      updated: await musicApi.job(targetProjectId, job.id),
    })))
    if (stale(currentEpoch, targetProjectId)) return
    for (const item of results) {
      if (item.updated.id !== item.id || item.updated.projectId !== targetProjectId) continue
      replaceJob(item.updated)
    }
    pollFailures = 0
    pollWarning.value = ''
    delay = MUSIC_POLL_INTERVAL_MS
  } catch (caught) {
    if (stale(currentEpoch, targetProjectId)) return
    pollFailures += 1
    const message = errorMessage(caught, '无法读取任务状态')
    pollWarning.value = `任务进度刷新暂时中断（${message}）。已保留上次状态并自动重试，不会把任务标记为失败。`
    delay = Math.min(MUSIC_POLL_MAX_DELAY_MS, MUSIC_POLL_INTERVAL_MS * pollFailures)
  } finally {
    if (pollBusyEpoch === currentEpoch) pollBusyEpoch = -1
  }
  if (!alive || delay === null || stale(currentEpoch, targetProjectId)) return
  schedulePoll(delay)
}

async function loadJobs(targetProjectId: string, currentEpoch: number, options: {manual?: boolean; quiet?: boolean} = {}) {
  if (!targetProjectId) return
  const seq = ++jobsSeq
  if (!options.quiet) {
    if (options.manual) jobsRefreshing.value = true
    else jobsLoading.value = true
  }
  try {
    const list = await musicApi.jobs(targetProjectId)
    if (stale(currentEpoch, targetProjectId) || seq !== jobsSeq) return
    jobs.value = list.filter(job => job.projectId === targetProjectId)
    historyLoaded.value = true
    jobsError.value = ''
    pollFailures = 0
    pollWarning.value = ''
    schedulePoll()
  } catch (caught) {
    if (stale(currentEpoch, targetProjectId) || seq !== jobsSeq) return
    jobsError.value = errorMessage(caught, '无法读取当前作品的任务历史')
  } finally {
    if (seq === jobsSeq) {
      jobsLoading.value = false
      jobsRefreshing.value = false
    }
  }
}

async function reconcileJobs(targetProjectId: string, currentEpoch: number) {
  const seq = ++reconcileSeq
  reconciling.value = true
  try {
    await loadJobs(targetProjectId, currentEpoch, {quiet: true})
  } finally {
    if (seq === reconcileSeq) reconciling.value = false
  }
}

async function refreshJobs() {
  if (!projectId.value || jobsRefreshing.value || reconciling.value) return
  const targetProjectId = projectId.value
  await loadJobs(targetProjectId, epoch, {manual: true})
}

function statusName(status: MusicStatus) {
  return musicStatusNames[status] ?? status
}

function statusTone(status: MusicStatus) {
  if (status === 'SUCCEEDED') return 'success'
  if (status === 'FAILED') return 'danger'
  if (status === 'RUNNING') return 'info'
  return 'neutral'
}

function jobMessage(job: MusicJob) {
  if (job.message?.trim()) return job.message.trim()
  return job.status === 'FAILED' ? '生成失败，未返回具体原因。' : ''
}

function safeFileRef(job: MusicJob) {
  return validMusicFileRef(job.fileRef) ? job.fileRef : ''
}

function jobResultNote(job: MusicJob) {
  const parts: string[] = []
  if (job.sha256) parts.push(`SHA-256 ${job.sha256.slice(0, 16)}…`)
  if (job.size) parts.push(formatMusicSize(job.size))
  parts.push('原件已入库')
  return parts.join(' · ')
}

function existingAsset(job: MusicJob) {
  return findExistingMusicAsset(store.state.assets, job)
}

function assetButtonLabel(job: MusicJob) {
  const existing = existingAsset(job)
  if (existing) return existing.projectId === projectId.value ? '已加入作品素材' : '原件已在素材库'
  return addingJobId.value === job.id ? '加入中…' : '加入作品素材'
}

function existingNote(job: MusicJob) {
  const existing = existingAsset(job)
  if (!existing) return ''
  if (existing.projectId === projectId.value) return `已绑定当前作品素材（${existing.id}）`
  const other = store.state.projects.find(project => project.id === existing.projectId)
  return `原件已登记在素材库${other ? `（作品：${other.title}）` : ''}，不会重复登记。`
}

const durationPreview = computed(() => {
  const value = Number(form.duration)
  return Number.isInteger(value) && value >= MUSIC_MIN_DURATION && value <= MUSIC_MAX_DURATION
    ? formatMusicDuration(value)
    : `${MUSIC_MIN_DURATION}–${MUSIC_MAX_DURATION} 秒`
})

const canSubmit = computed(() =>
  store.connection === 'server'
  && !!projectId.value
  && health.value?.ready === true
  && !healthError.value
  && !submitting.value
  && historyLoaded.value
  && !historyBusy.value
  && !activeJobs.value.length,
)

const submitHint = computed(() => {
  if (store.connection !== 'server') return '远端数据库未连接，无法生成或保存素材。'
  if (!projects.value.length) return '请先在“我的作品”创建真实作品，示例作品不参与音乐生成。'
  if (!projectId.value) return '请选择要绑定素材的真实作品。'
  if (healthChecking.value && !health.value && !healthError.value) return '正在检测本机音乐服务…'
  if (healthError.value) return '连接诊断异常，请重新检测后再生成。'
  if (!health.value) return '等待连接诊断结果后再生成。'
  if (!health.value.ready) return '本机 ACE-Step 1.5 尚未就绪，暂不能生成。'
  if (submitting.value) return '正在提交任务，请稍候…'
  if (reconciling.value) return '正在刷新任务历史并核对受理结果，请稍候…'
  if (jobsLoading.value) return '正在读取当前作品的任务历史，请稍候…'
  if (jobsRefreshing.value) return '正在刷新任务历史，请稍候…'
  if (!historyLoaded.value) return '任务历史尚未成功读取，请先刷新历史确认后再生成。'
  if (activeJobs.value.length) return '当前作品已有进行中的音乐任务，完成后可继续提交。'
  return '成功后原件自动入库；点击历史中的“加入作品素材”绑定到当前作品，不重复上传。'
})

async function submit() {
  if (submitting.value) return
  const built = buildMusicRequest({
    prompt: form.prompt,
    lyrics: form.lyrics,
    instrumental: form.instrumental,
    duration: form.duration,
  }, projectId.value)
  formErrors.value = built.ok ? [] : built.errors
  if (!built.ok) return
  const payload = built.payload
  if (!projects.value.some(project => project.id === payload.projectId)) {
    formErrors.value = ['所选作品不存在或不是真实作品']
    return
  }
  if (store.connection !== 'server') {
    error.value = '远端数据库未连接，无法提交音乐生成'
    return
  }
  if (healthError.value || health.value?.ready !== true) {
    formErrors.value = ['本机 ACE-Step 1.5 尚未就绪，请先完成连接诊断并确认可生成后再试']
    return
  }
  if (historyBusy.value) {
    formErrors.value = [reconciling.value
      ? '正在刷新任务历史并核对受理结果，请稍候后再提交'
      : jobsRefreshing.value ? '正在刷新任务历史，请稍候后再提交' : '当前作品的任务历史仍在读取，请稍候后再提交']
    return
  }
  if (!historyLoaded.value) {
    formErrors.value = ['当前作品的任务历史尚未成功读取，请先点击“刷新历史”确认后再提交']
    return
  }
  if (activeJobs.value.length) {
    formErrors.value = ['当前作品已有进行中的音乐任务，请等待完成后再提交']
    return
  }
  const requestProjectId = payload.projectId
  const currentEpoch = epoch
  const seq = ++submitSeq
  submitting.value = true
  error.value = ''
  notice.value = ''
  formErrors.value = []
  try {
    const job = await musicApi.create(payload)
    if (stale(currentEpoch, requestProjectId) || seq !== submitSeq) return
    if (job.projectId !== requestProjectId || typeof job.id !== 'string' || !job.id.trim()) {
      throw new MusicApiError('音乐服务返回的任务不属于当前作品', 502)
    }
    replaceJob(job)
    if (job.status === 'FAILED') error.value = job.message || '音乐生成失败'
    else notice.value = '音乐任务已提交，正在生成。可留在本页等待，完成后试听、下载并加入作品素材。'
    schedulePoll()
  } catch (caught) {
    if (stale(currentEpoch, requestProjectId) || seq !== submitSeq) return
    if (caught instanceof MusicApiError && isDefinitiveMusicRejection(caught.status)) {
      error.value = caught.message || '音乐生成请求被拒绝'
      if (caught.status === 409) void store.init()
    } else {
      const reason = caught instanceof Error && caught.message.trim() ? caught.message.trim() : ''
      error.value = `未收到明确的受理结果${reason ? `（${reason}）` : ''}。任务可能已创建或已提交成功，已刷新当前作品的任务历史；请先核对任务状态与失败原因，再决定是否重试。`
      void reconcileJobs(requestProjectId, currentEpoch)
    }
  } finally {
    if (seq === submitSeq && currentEpoch === epoch) submitting.value = false
  }
}

async function addToAssets(job: MusicJob) {
  if (addingJobId.value || job.projectId !== projectId.value) return
  if (existingAsset(job)) return
  if (store.connection !== 'server') {
    error.value = '远端数据库未连接，无法保存素材'
    return
  }
  const targetProjectId = projectId.value
  let asset: Asset
  try {
    asset = buildMusicAsset(job, targetProjectId)
  } catch (caught) {
    error.value = errorMessage(caught, '音乐结果不完整，无法加入素材')
    return
  }
  const currentEpoch = epoch
  const seq = ++addSeq
  addingJobId.value = job.id
  error.value = ''
  try {
    const saved = await store.command({type: 'ADD_ASSET', payload: {asset}}, '音乐已加入作品素材')
    if (stale(currentEpoch, targetProjectId) || seq !== addSeq) return
    if (!saved) {
      error.value = `加入素材失败：${store.notice || '请稍后重试'}`
      await store.init()
    } else {
      notice.value = '音乐已绑定到当前作品素材，原件未重复上传。'
    }
  } finally {
    if (seq === addSeq) addingJobId.value = ''
  }
}

watch(projects, list => {
  if (projectId.value && !list.some(project => project.id === projectId.value)) projectId.value = ''
})

watch(projectId, (next, previous) => {
  Object.assign(form, swapMusicDraft(drafts, previous ?? '', next ?? '', form))
  epoch += 1
  submitSeq += 1
  addSeq += 1
  reconcileSeq += 1
  submitting.value = false
  addingJobId.value = ''
  reconciling.value = false
  historyLoaded.value = false
  pollBusyEpoch = -1
  clearPollTimer()
  jobsSeq += 1
  jobs.value = []
  jobsLoading.value = false
  jobsRefreshing.value = false
  jobsError.value = ''
  pollWarning.value = ''
  pollFailures = 0
  error.value = ''
  notice.value = ''
  formErrors.value = []
  if (next) {
    const currentEpoch = epoch
    void loadJobs(next, currentEpoch)
  }
}, {immediate: true})

onMounted(() => {
  void checkHealth()
})

onBeforeUnmount(() => {
  alive = false
  healthSeq += 1
  clearHealthRetry()
  clearPollTimer()
  epoch += 1
  submitSeq += 1
  addSeq += 1
  jobsSeq += 1
  reconcileSeq += 1
})
</script>

<template>
  <div class="page-content music-page">
    <header class="music-heading">
      <div class="music-heading-title">
        <p class="music-kicker">声音资产</p>
        <div class="music-heading-line">
          <h1>音乐工作台</h1>
          <span class="music-summary"><b>{{ currentJobs.length }}</b> 条当前作品任务<i aria-hidden="true"></i>本机 ACE-Step 1.5</span>
        </div>
      </div>
    </header>

    <p v-if="error" class="music-alert" role="alert">
      {{ error }}
      <button type="button" aria-label="关闭错误提示" @click="error=''">关闭</button>
    </p>
    <p v-if="notice" class="music-notice" role="status">{{ notice }}</p>

    <div class="music-layout">
      <div class="music-side">
        <section class="music-card music-diagnose" aria-labelledby="music-connect-heading">
          <div class="music-section-head">
            <div>
              <h2 id="music-connect-heading">连接诊断</h2>
              <p>读取后端与本机 ACE-Step 1.5 的就绪状态。</p>
            </div>
            <span class="music-section-icon" aria-hidden="true"><Icon name="Plug" :size="18"/></span>
          </div>
          <div class="music-health-row">
            <span :class="['music-status', 'is-' + healthStatus.tone]"><i aria-hidden="true"/>{{ healthStatus.label }}</span>
            <button type="button" class="btn" :disabled="healthChecking" @click="checkHealth()">
              <Icon name="RotateCcw" :size="14"/>{{ healthChecking ? '检测中…' : '重新检测' }}
            </button>
          </div>
          <p class="music-health-message">{{ healthStatus.message }}</p>
          <p v-if="healthUnstable" class="music-hint" role="status">本次刷新暂时失败，已保留上次诊断结果并自动重试。</p>
          <p class="music-hint">仅在本机生成，不调用 MiMo、不改变节点状态。</p>
        </section>

        <section class="music-card music-form-card" aria-labelledby="music-create-heading">
          <div class="music-section-head">
            <div>
              <h2 id="music-create-heading">生成音乐</h2>
              <p>选择真实作品，用中文描述风格；纯音乐提交时歌词为空，草稿会保留。</p>
            </div>
            <span class="music-section-icon" aria-hidden="true"><Icon name="Music" :size="18"/></span>
          </div>
          <form class="music-form" novalidate @submit.prevent="submit">
            <label class="music-label" for="music-project">作品
              <select id="music-project" v-model="projectId" aria-describedby="music-project-hint">
                <option value="">请选择真实作品</option>
                <option v-for="project in projects" :key="project.id" :value="project.id">{{ project.title }}</option>
              </select>
            </label>
            <p id="music-project-hint" v-if="!projects.length" class="music-warning" role="status">
              还没有真实作品，请先到 <RouterLink to="/projects" class="music-inline-link">我的作品</RouterLink> 新建；示例作品不参与音乐生成。
            </p>
            <p v-else class="music-hint music-project-hint">仅列出非示例作品；任务、历史与页面内存草稿按作品隔离。</p>

            <label class="music-label" for="music-prompt">
              <span class="music-label-head"><span>风格提示 <span class="music-required" aria-hidden="true">*</span></span><small>{{ form.prompt.length }} / {{ MUSIC_MAX_PROMPT }}</small></span>
              <textarea id="music-prompt" v-model="form.prompt" rows="4" :maxlength="MUSIC_MAX_PROMPT" placeholder="例如：古风悬疑配乐，竹笛与低沉鼓点，节奏由缓渐紧" :disabled="submitting"></textarea>
            </label>

            <label class="music-check" for="music-instrumental">
              <input id="music-instrumental" v-model="form.instrumental" type="checkbox" :disabled="submitting">
              <span class="music-check-copy"><b>纯音乐（无人声）</b><small>勾选后按纯音乐生成；歌词草稿保留，提交时歌词为空。</small></span>
            </label>

            <label class="music-label" for="music-lyrics">
              <span class="music-label-head"><span>歌词 <span v-if="!form.instrumental" class="music-required" aria-hidden="true">*</span></span><small>{{ form.lyrics.length }} / {{ MUSIC_MAX_LYRICS }}</small></span>
              <textarea id="music-lyrics" v-model="form.lyrics" rows="5" :maxlength="MUSIC_MAX_LYRICS" :disabled="form.instrumental || submitting" :placeholder="form.instrumental ? '纯音乐提交时歌词为空（草稿会保留）' : '例如：\n[主歌]\n夜色落在旧桥上…\n[副歌]\n…'"></textarea>
              <small v-if="form.instrumental">纯音乐模式：提交时歌词为空，歌词草稿已保留。</small>
            </label>

            <label class="music-label" for="music-duration">
              <span class="music-label-head"><span>时长（秒） <span class="music-required" aria-hidden="true">*</span></span><small>{{ durationPreview }}</small></span>
              <input id="music-duration" v-model.number="form.duration" type="number" :min="MUSIC_MIN_DURATION" :max="MUSIC_MAX_DURATION" step="1" inputmode="numeric" :disabled="submitting">
              <small>可填 {{ MUSIC_MIN_DURATION }}–{{ MUSIC_MAX_DURATION }} 秒的整数。</small>
            </label>

            <ul v-if="formErrors.length" class="music-errors" role="alert">
              <li v-for="(item, index) in formErrors" :key="index">{{ item }}</li>
            </ul>

            <div class="music-form-actions">
              <button class="btn primary" type="submit" :disabled="!canSubmit">
                <Icon name="Sparkles" :size="16"/>{{ submitting ? '提交中…' : '生成音乐' }}
              </button>
              <span class="music-hint" role="status">{{ submitHint }}</span>
            </div>
          </form>
        </section>
      </div>

      <div class="music-main">
        <section class="music-card music-history" aria-labelledby="music-history-heading">
          <div class="music-section-head">
            <div>
              <h2 id="music-history-heading">生成历史</h2>
              <p>当前作品的任务记录，最新在前；完成任务可试听、下载并加入素材。</p>
            </div>
            <button type="button" class="btn" :disabled="!projectId || jobsLoading || jobsRefreshing || reconciling" @click="refreshJobs">
              <Icon name="RotateCcw" :size="14"/>{{ jobsRefreshing ? '刷新中…' : '刷新历史' }}
            </button>
          </div>

          <p v-if="pollWarning" class="music-warning" role="status">{{ pollWarning }}</p>
          <p v-if="jobsError" class="music-error" role="alert">
            {{ jobsError }}
            <button type="button" class="music-inline-link" @click="refreshJobs">重试</button>
          </p>
          <p v-if="jobsLoading && !currentJobs.length" class="music-empty" role="status">正在读取当前作品的任务历史…</p>
          <div v-else-if="!currentJobs.length && !jobsError" class="music-empty">
            <Icon name="AudioLines" :size="24"/>
            <p v-if="!projectId">请先选择真实作品，再查看该作品的音乐任务。</p>
            <template v-else>
              <p>当前作品还没有音乐任务。</p>
              <small>在上方填写风格提示并生成；完成后会出现在这里，可试听、下载并加入作品素材。</small>
            </template>
          </div>

          <div v-if="currentJobs.length" class="music-jobs" aria-live="polite">
            <article v-for="job in currentJobs" :key="job.id" class="music-job">
              <div class="music-job-head">
                <div class="music-job-title">
                  <span :class="['music-status', 'is-' + statusTone(job.status)]"><i aria-hidden="true"/>{{ statusName(job.status) }}</span>
                  <span class="music-job-id" :title="job.id">{{ job.id }}</span>
                </div>
                <span class="music-job-meta">{{ formatMusicDuration(job.duration) }} · {{ job.instrumental ? '纯音乐' : '含歌词' }}</span>
              </div>
              <h3 class="music-job-prompt">{{ job.prompt }}</h3>
              <p v-if="jobMessage(job)" :class="['music-job-message', {failed: job.status === 'FAILED'}]">{{ jobMessage(job) }}</p>

              <div v-if="job.status === 'SUCCEEDED'" class="music-job-result">
                <template v-if="safeFileRef(job)">
                  <audio :src="safeFileRef(job)" controls preload="metadata" aria-label="试听音乐"></audio>
                  <div class="music-job-actions">
                    <a :href="safeFileRef(job)" :download="musicDownloadName(job)" class="music-download">
                      <Icon name="Download" :size="14"/>下载 MP3
                    </a>
                    <button v-if="existingAsset(job)" type="button" class="btn" disabled>{{ assetButtonLabel(job) }}</button>
                    <button v-else type="button" class="btn primary" :disabled="addingJobId !== '' || store.connection !== 'server'" @click="addToAssets(job)">
                      {{ assetButtonLabel(job) }}
                    </button>
                  </div>
                  <p class="music-hint">{{ jobResultNote(job) }}</p>
                  <p v-if="existingAsset(job)" class="music-hint">{{ existingNote(job) }}</p>
                </template>
                <p v-else class="music-error" role="alert">任务成功但返回的原件引用无效，无法试听、下载或加入素材。</p>
              </div>
              <p v-else-if="isActiveMusicJob(job)" class="music-hint">任务在本机排队或生成中，离开页面后仍会继续；本页会自动刷新进度。</p>
            </article>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.music-page{max-width:1320px;margin:auto;padding-top:18px;padding-bottom:56px;font-size:14px;color:#2B3350;min-width:0}
.music-heading{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-bottom:14px;min-width:0}
.music-heading-title{flex:1;min-width:0}
.music-kicker{margin:0 0 2px;font-size:12px;font-weight:600;letter-spacing:.06em;color:#6D66C9}
.music-heading-line{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;min-width:0}
.music-heading h1{margin:0;font-size:26px;line-height:1.25;letter-spacing:-.02em;color:#18213D;overflow-wrap:anywhere}
.music-summary{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;line-height:1.4;color:#6B7387;min-width:0}
.music-summary b{font-size:14px;font-weight:700;color:#18213D;font-variant-numeric:tabular-nums}
.music-summary i{display:inline-block;width:3px;height:3px;border-radius:50%;background:#B7BED0}

.music-alert,.music-notice{padding:10px 14px;border-radius:12px;margin:0 0 12px;font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.music-alert{background:#FFF3EF;color:#9A3A2A;border:1px solid #F5DAD2}
.music-alert button{float:right;margin-left:10px;border:0;background:transparent;padding:2px 4px;color:inherit;font-size:13px;font-weight:600;cursor:pointer}
.music-notice{background:#ECF8F3;color:#1F6F58;border:1px solid #CFEBE0}

.music-layout{display:grid;grid-template-columns:minmax(0,380px) minmax(0,1fr);gap:18px;align-items:start;min-width:0}
.music-side,.music-main{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0}
.music-card{min-width:0;padding:20px 22px;border:1px solid #E3E7F1;border-radius:14px;background:#fff;box-shadow:0 1px 2px rgba(24,33,61,.04)}
.music-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px 12px;margin-bottom:14px;min-width:0}
.music-section-head>div{min-width:0}
.music-section-head h2{margin:0 0 4px;font-size:17px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:#18213D}
.music-section-head p{margin:0;font-size:13px;line-height:1.55;color:#6B7387;overflow-wrap:anywhere}
.music-section-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;flex:none;background:#F1F0FE;color:#5146E5}

.music-health-row{display:flex;align-items:center;justify-content:space-between;gap:8px 10px;flex-wrap:wrap;margin-bottom:8px;min-width:0}
.music-health-message{margin:0 0 10px;font-size:13px;line-height:1.6;color:#4A536A;overflow-wrap:anywhere}
.music-hint{margin:0;font-size:13px;line-height:1.6;color:#6B7387;overflow-wrap:anywhere}
.music-health-row .btn{min-height:36px;padding:0 12px;font-size:13px}
.music-page .btn{min-height:40px;padding:0 16px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;transition:background .15s,border-color .15s,box-shadow .15s}
.music-page .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE}
.music-page .btn.primary{background:#5146E5;border-color:#5146E5;color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.music-page .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.music-page .btn.primary:disabled{box-shadow:none}
.music-page .btn:focus-visible,.music-download:focus-visible,.music-inline-link:focus-visible{outline:2px solid #5146E5;outline-offset:2px}

.music-status{display:inline-flex;align-items:center;gap:5px;flex:none;max-width:100%;padding:3px 9px;border-radius:999px;background:#EEF1F7;color:#55627C;font-size:12px;font-weight:600;line-height:1.45;white-space:nowrap}
.music-status i{display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;flex:none}
.music-status.is-success{background:#E7F5EF;color:#08775D}
.music-status.is-warning{background:#FFF4E5;color:#8A5A12}
.music-status.is-danger{background:#FFF1EE;color:#A33627}
.music-status.is-info{background:#EEEDFF;color:#3B30C7}
.music-status.is-neutral{background:#EEF1F7;color:#55627C}

.music-label{display:flex;flex-direction:column;gap:6px;min-width:0;margin-bottom:12px;font-size:14px;font-weight:600;line-height:1.45;color:#2B3350}
.music-label-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.music-label-head small{flex:none;font-size:12px;font-weight:400;color:#7A8399;font-variant-numeric:tabular-nums}
.music-label>small{font-size:12px;font-weight:400;line-height:1.55;color:#7A8399}
.music-label input,.music-label textarea,.music-label select{width:100%;min-width:0;max-width:100%;min-height:42px;padding:9px 12px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#1E2540;font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.music-label textarea{min-height:104px;resize:vertical;line-height:1.65}
.music-label input::placeholder,.music-label textarea::placeholder{color:#8A92A6}
.music-label input:focus,.music-label textarea:focus,.music-label select:focus{outline:none;border-color:#5146E5;box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.music-label input:disabled,.music-label textarea:disabled,.music-label select:disabled{background:#F5F6FA;color:#8A92A6}
.music-required{margin-left:2px;color:#B4382C}
.music-check{display:flex;align-items:flex-start;gap:8px;min-width:0;min-height:40px;margin-bottom:12px;cursor:pointer}
.music-check input{width:16px;height:16px;min-height:16px;margin:2px 0 0;flex:none;accent-color:#5146E5}
.music-check-copy{min-width:0}
.music-check-copy b{display:block;font-size:14px;font-weight:600;line-height:1.45;color:#2B3350}
.music-check-copy small{display:block;margin-top:2px;font-size:12px;font-weight:400;line-height:1.5;color:#7A8399}
.music-project-hint{margin:-4px 0 12px}
.music-warning{padding:10px 12px;border-radius:10px;margin:0 0 12px;border:1px solid #F2DFB5;background:#FFF8E8;color:#7A5312;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.music-error{padding:10px 12px;border-radius:10px;margin:0 0 12px;border:1px solid #F5DAD2;background:#FFF3EF;color:#9A3A2A;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.music-errors{margin:0 0 12px;padding:9px 12px 9px 28px;border:1px solid #F5DAD2;border-radius:10px;background:#FFF3EF;color:#9A3A2A;font-size:13px;line-height:1.6;min-width:0;overflow-wrap:anywhere}
.music-form-actions{display:flex;flex-direction:column;align-items:flex-start;gap:8px;min-width:0;margin-top:4px}
.music-form-actions .btn{width:100%}
.music-inline-link{border:0;background:transparent;padding:0;color:#5146E5;font:inherit;font-size:inherit;font-weight:600;line-height:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.music-inline-link:hover{color:#3B30C7}

.music-history .music-section-head{align-items:center}
.music-history .music-section-head>.btn{flex:none;white-space:nowrap}
.music-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:34px 10px;text-align:center;color:#6B7387;font-size:13px;line-height:1.6;overflow-wrap:anywhere}
.music-empty>svg{color:#8D97B0}
.music-empty p{margin:0;font-size:14px;color:#2B3350}
.music-empty small{font-size:12px;color:#7A8399;max-width:52ch}
.music-jobs{display:flex;flex-direction:column;gap:12px;margin-top:12px;min-width:0}
.music-job{padding:14px 16px;border:1px solid #E6EAF3;border-radius:12px;background:#FAFBFE;min-width:0}
.music-job-head{display:flex;align-items:center;justify-content:space-between;gap:6px 10px;flex-wrap:wrap;min-width:0}
.music-job-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;max-width:100%}
.music-job-id{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:#7A8399}
.music-job-meta{font-size:12px;line-height:1.5;color:#6B7387;overflow-wrap:anywhere}
.music-job-prompt{margin:10px 0 6px;font-size:15px;font-weight:600;line-height:1.55;color:#18213D;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.music-job-message{margin:0;font-size:13px;line-height:1.6;color:#4A536A;overflow-wrap:anywhere}
.music-job-message.failed{color:#9A3A2A}
.music-job-result{margin-top:10px;min-width:0}
.music-job-result audio{display:block;width:100%;max-width:100%;height:38px;margin:0 0 10px}
.music-job-actions{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;margin:4px 0 10px;min-width:0}
.music-download{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:40px;padding:0 12px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;line-height:1.2;text-decoration:none;white-space:nowrap;transition:background .15s,border-color .15s}
.music-download:hover{background:#F5F6FB;border-color:#C7CDDE}
.music-job-actions .btn{width:auto;max-width:100%;min-height:40px;height:auto;padding:8px 12px;white-space:normal;text-align:left;line-height:1.35}
.music-job .music-hint+.music-hint{margin-top:4px}

@media(max-width:960px){
  .music-layout{grid-template-columns:minmax(0,1fr);gap:12px}
  .music-side,.music-main{gap:12px}
}
@media(max-width:640px){
  .music-heading{margin-bottom:12px}
  .music-heading h1{font-size:24px}
  .music-card{padding:18px 16px}
  .music-label input,.music-label textarea,.music-label select{font-size:16px;min-height:44px;padding:10px 12px}
  .music-page .btn{min-height:44px}
  .music-job{padding:12px}
  .music-download{min-height:44px}
  .music-job-actions .btn{min-height:44px}
}
@media(max-width:380px){
  .music-card{padding:16px 12px}
  .music-summary{font-size:12px}
  .music-summary i{display:none}
  .music-section-head{flex-wrap:wrap}
}
@media(prefers-reduced-motion:reduce){
  .music-page .btn,.music-download,.music-label input,.music-label textarea,.music-label select{transition:none}
}
</style>
