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
.reference-panel{--ink:#18213D;--muted:#596781;--line:#DFE5F0;--accent:#5146E5;min-width:0;margin:14px 0 0;padding:16px 18px;border:1px solid var(--line);border-radius:14px;background:#fff;color:var(--ink);font-size:14px}

.reference-panel .badge{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;background:#EEF1F7;color:#55627C;font-size:12px;font-weight:600;line-height:1.4;white-space:nowrap}
.reference-panel .badge.success{background:#E3F4ED;color:#08775D}
.reference-panel .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#2B3350;font-size:13px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.reference-panel .btn:hover:not(:disabled){border-color:#C3CBE0;background:#F5F7FC}
.reference-panel .btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.reference-panel .btn.primary{border-color:var(--accent);background:var(--accent);color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.reference-panel .btn.primary:hover:not(:disabled){border-color:#4338D1;background:#4338D1}
.reference-panel .btn.primary:disabled{box-shadow:none}
.reference-panel .text-link{display:inline-flex;align-items:center;gap:4px;min-height:34px;padding:2px 4px;border:0;border-radius:6px;background:transparent;color:#4F46B8;font-size:12.5px;font-weight:600;text-decoration:none;cursor:pointer}
.reference-panel .text-link:hover:not(:disabled){color:#3F36C4;text-decoration:underline}
.reference-panel .text-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.reference-panel .text-link:disabled{opacity:.48;cursor:not-allowed;text-decoration:none}

.reference-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0}
.reference-heading>div{min-width:0;flex:1 1 220px}
.reference-panel h3{margin:0 0 4px;font-size:15px;font-weight:650;line-height:1.4;color:var(--ink)}
.reference-panel p{margin:5px 0 0;font-size:12.5px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}
.reference-heading>div>p{margin-top:0}

.reference-source{display:inline-flex;align-items:center;gap:2px;max-width:100%;margin-top:12px;padding:3px;border-radius:11px;background:#EEF1F7}
.reference-source .btn{min-height:36px;padding:0 14px;border-color:transparent;border-radius:8px;background:transparent;color:#4A5670;box-shadow:none}
.reference-source .btn:hover:not(:disabled){background:rgba(255,255,255,.6);border-color:transparent}
.reference-source .btn[aria-pressed="true"]{border-color:transparent;background:#fff;color:var(--accent);box-shadow:0 1px 3px rgba(24,33,61,.14)}

.reference-form{display:flex;align-items:flex-end;flex-wrap:wrap;gap:10px;margin-top:12px}
.reference-form label{display:grid;flex:1 1 240px;gap:6px;min-width:0;margin:0;font-size:12.5px;font-weight:600;line-height:1.45;color:#3F4B63}
.reference-form label>span{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.reference-form label small{font-size:12px;font-weight:400;color:#6B7890}
.reference-form input{width:100%;max-width:100%;min-width:0;min-height:42px;padding:9px 11px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:var(--ink);font-size:13.5px;font-weight:400;line-height:1.5}
.reference-form input:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px rgba(81,70,229,.12)}
.reference-form input[type="file"]{padding:8px 10px;font-size:12.5px}
.reference-form input:disabled{background:#F5F6FA;color:#7C89A3}
.reference-form .btn{min-height:42px}

.reference-panel .reference-error{padding:9px 11px;border:1px solid #F0D2CC;border-radius:10px;background:#FFF7F5;color:#A23D34}
.reference-selection{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;margin-top:12px;padding:9px 12px;border:1px solid #D5D1F5;border-radius:10px;background:#F7F6FF;font-size:12.5px;color:#3F4B63}
.reference-selection>span{min-width:0;overflow-wrap:anywhere}
.reference-selection strong{font-weight:650;color:var(--ink);overflow-wrap:anywhere}
.reference-panel .reference-selection{margin-top:12px}

.reference-runs{display:grid;gap:10px;margin-top:12px}
.reference-run{min-width:0;padding:12px 13px;border:1px solid #E4E9F2;border-radius:12px;background:#FBFCFE}
.reference-run .reference-heading{align-items:center}
.reference-run strong{font-size:13px;font-weight:650;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}
.reference-run p{margin-top:4px}
.reference-actions{display:flex;align-items:center;gap:8px 12px;flex-wrap:wrap;margin-top:10px}
.reference-actions .btn{min-height:38px;padding:0 12px}

@media(max-width:700px){
  .reference-panel{margin-top:12px;padding:14px 13px}
  .reference-heading>div{flex-basis:100%}
  .reference-source{display:flex;width:100%}
  .reference-source .btn{flex:1;min-height:40px;padding:0 10px}
  .reference-form{align-items:stretch;gap:9px}
  .reference-form label{flex-basis:100%}
  .reference-form input{min-height:44px;font-size:16px}
  .reference-form .btn{flex:1 1 auto;min-height:44px}
  .reference-actions .btn{min-height:42px}
  .reference-panel .text-link{min-height:38px}
}
@media(prefers-reduced-motion:reduce){
  .reference-panel .btn{transition:none}
}
</style>
