<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { WorkspaceState } from '../lib/domain'
import { useWorkbench } from '../stores/workbench'
import Icon from './Icon.vue'

interface ReferenceRun {
  id: string
  fileName: string
  state: 'RUNNING' | 'SUCCEEDED' | 'FAILED'
  inputKind?: 'LINK'
  shotCount?: number
  durationSeconds?: number
  verdict?: string
  message?: string
}

const props = defineProps<{ projectId: string; selection?: { runId: string; fileName: string } }>()
const store = useWorkbench()
const base = '/api/v1/reference-videos'
interface Readiness { ready: boolean; linkReady?: boolean; message?: string }
const readiness = ref<Readiness>()
const runs = ref<ReferenceRun[]>([])
const file = ref<File>()
const input = ref<HTMLInputElement>()
const source = ref<'link' | 'file'>('link')
const link = ref('')
const error = ref('')
const busy = ref(false)
const running = computed(() => runs.value.some(run => run.state === 'RUNNING'))
const locked = computed(() => busy.value || running.value || !readiness.value?.ready)
const canStart = computed(() => !locked.value && (source.value === 'link'
  ? readiness.value?.linkReady && link.value.trim()
  : file.value))
let timer: ReturnType<typeof setInterval> | undefined
let refreshing = false

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(base + url, init)
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.message ?? '无法连接本机参考视频分析。')
  return result.data
}

function showError(cause: unknown) {
  error.value = cause instanceof Error ? cause.message : '操作失败，请重试。'
}

async function refresh(checkTool = false) {
  if (refreshing || store.connection !== 'server') return
  refreshing = true
  try {
    const [records, tool] = await Promise.all([
      request<ReferenceRun[]>('?projectId=' + encodeURIComponent(props.projectId)),
      checkTool ? request<Readiness>('/readiness') : readiness.value,
    ])
    runs.value = records
    readiness.value = tool
  } catch (cause) {
    showError(cause)
  } finally {
    refreshing = false
  }
}

async function start() {
  if (!canStart.value) return
  const fromLink = source.value === 'link'
  if (!fromLink && file.value && file.value.size > 50 * 1024 * 1024) {
    error.value = '参考视频最大 50 MB。'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const run = fromLink
      ? await request<ReferenceRun>('/link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: props.projectId, url: link.value.trim() }),
      })
      : await uploadFile()
    runs.value = [run, ...runs.value.filter(record => record.id !== run.id)].slice(0, 20)
    if (fromLink) link.value = ''
    else {
      file.value = undefined
      if (input.value) input.value.value = ''
    }
  } catch (cause) {
    showError(cause)
    await refresh()
  } finally {
    busy.value = false
  }
}

function uploadFile() {
  if (!file.value) throw new Error('请选择一个参考视频。')
  const body = new FormData()
  body.set('projectId', props.projectId)
  body.set('video', file.value)
  return request<ReferenceRun>('', { method: 'POST', body })
}

async function select(runId: string | null) {
  if (busy.value || store.saving) return
  busy.value = true
  error.value = ''
  try {
    const updated = await request<WorkspaceState>('/selection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: props.projectId, runId, expectedVersion: store.state.version }),
    })
    if (updated.version >= store.state.version) store.state = updated
    store.toast(runId ? '已设为 N12 和 N24 的 Agent 参考输入' : '已取消使用这份分析')
  } catch (cause) {
    showError(cause)
    await store.init()
  } finally {
    busy.value = false
  }
}

function reportUrl(runId: string, name: string) {
  return base + '/' + encodeURIComponent(runId) + '/report/' + name
}

watch(() => store.connection, connection => {
  if (timer) clearInterval(timer)
  if (connection === 'server') {
    void refresh(true)
    timer = setInterval(() => {
      if (running.value && !document.hidden) void refresh()
    }, 2500)
  }
}, { immediate: true })
onUnmounted(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <section class="reference-panel" aria-label="参考视频分析">
    <header class="reference-heading">
      <div>
        <h3>参考视频分析</h3>
        <p>用 rea-video 拆出镜头和节奏，给选题对比与分镜提供参考。</p>
      </div>
      <span v-if="readiness" :class="['badge', readiness.ready ? 'success' : 'neutral']">
        {{ readiness.ready ? '本机可用' : '待配置' }}
      </span>
    </header>
    <p v-if="store.connection !== 'server'">连接本机工作台后即可分析。</p>
    <template v-else>
      <p v-if="error" class="reference-error" role="alert">{{ error }}</p>
      <p v-if="readiness?.message">{{ readiness.message }}</p>
      <div class="reference-source" role="group" aria-label="参考视频来源">
        <button type="button" class="btn" :aria-pressed="source === 'link'" :disabled="busy"
                @click="source = 'link'; file = undefined">粘贴链接</button>
        <button type="button" class="btn" :aria-pressed="source === 'file'" :disabled="busy"
                @click="source = 'file'">上传文件</button>
      </div>
      <form class="reference-form" @submit.prevent="start">
        <label v-if="source === 'link'">
          <span>参考视频链接</span>
          <input v-model="link" type="text" maxlength="4096" autocomplete="off" :disabled="locked || !readiness?.linkReady"
                 placeholder="粘贴链接，或直接粘贴平台复制的分享文字">
        </label>
        <label v-else>
          <span>选择参考视频 <small>最大 50 MB</small></span>
          <input ref="input" type="file" accept=".mp4,.mov,.m4v,.mkv,.webm"
                 :disabled="locked"
                 @change="file = ($event.target as HTMLInputElement).files?.[0]">
        </label>
        <button class="btn primary" type="submit" :disabled="!canStart">
          <Icon name="Play" :size="14"/>开始分析
        </button>
        <button class="btn" type="button" @click="error = ''; refresh(true)">刷新</button>
      </form>
      <p v-if="source === 'link' && readiness?.ready">
        {{ readiness.linkReady ? '支持视频直链，也可尝试 B 站、抖音、TikTok、YouTube 的公开视频链接。' : '安装链接工具后即可分析，也可以上传视频文件。' }}
      </p>
      <p v-if="selection" class="reference-selection">
        <span>Agent 当前参考 <strong>{{ selection.fileName }}</strong></span>
        <button class="text-link" type="button" :disabled="busy || store.saving" @click="select(null)">取消使用</button>
      </p>
      <div v-if="runs.length" class="reference-runs" aria-live="polite">
        <article v-for="run in runs" :key="run.id" class="reference-run">
          <div class="reference-heading">
            <strong>{{ run.fileName }}</strong>
            <span :class="['badge', run.state === 'SUCCEEDED' ? 'success' : 'neutral']">
              {{ run.state === 'RUNNING' ? (run.inputKind === 'LINK' ? '正在下载和分析' : '正在分析') : run.state === 'SUCCEEDED' ? '分析完成' : '分析失败' }}
            </span>
          </div>
          <p v-if="run.message">{{ run.message }}</p>
          <template v-if="run.state === 'SUCCEEDED'">
            <p>{{ run.shotCount }} 个镜头 · {{ run.durationSeconds?.toFixed(1) }} 秒 · {{ run.verdict }}</p>
            <div class="reference-actions">
              <a class="text-link" :href="reportUrl(run.id, 'report.html')" target="_blank" rel="noopener">查看报告</a>
              <a class="text-link" :href="reportUrl(run.id, 'breakdown.json')" download>下载 JSON</a>
              <button class="btn" type="button" :disabled="busy || store.saving || selection?.runId === run.id"
                      @click="select(run.id)">
                {{ selection?.runId === run.id ? '正在使用' : '设为 Agent 参考' }}
              </button>
            </div>
          </template>
        </article>
      </div>
    </template>
  </section>
</template>

<style scoped>
.reference-panel {
  margin: 20px 0;
  padding: 18px;
  border: 1px solid #dfe7db;
  border-radius: 14px;
  background: #f9fbf7;
}
.reference-heading, .reference-form, .reference-actions, .reference-selection {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.reference-heading, .reference-selection { justify-content: space-between; }
.reference-heading h3 { margin: 0; font-size: 15px; }
.reference-panel p, .reference-form label { margin: 6px 0; font-size: 12px; color: #566451; }
.reference-form { align-items: end; margin-top: 12px; }
.reference-source { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.reference-source button[aria-pressed='true'] { background: #e5eee0; border-color: #a9bca2; }
.reference-form label { display: grid; gap: 6px; flex: 1 1 210px; min-width: 0; margin: 0; }
.reference-form input {
  max-width: 100%;
  color: inherit;
  font: inherit;
  padding: 6px;
  border: 1px solid #dce3d9;
  border-radius: 8px;
  background: #fff;
}
.reference-form small { margin-left: 6px; }
.reference-run {
  background: #fff;
  border: 1px solid #e0e8dd;
  border-radius: 10px;
  padding: 12px;
  margin-top: 10px;
}
.reference-run strong, .reference-selection strong { overflow-wrap: anywhere; }
.reference-run strong { font-size: 13px; }
.reference-actions { margin-top: 10px; }
.reference-panel .reference-error { color: #a23d34; }
.reference-panel .reference-selection { margin-top: 14px; }
</style>
