<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useWorkbench } from '../stores/workbench'
import { uid, type VoiceCastEntry, type VoiceProject, type VoiceTake } from '../lib/domain'
import { parseVoiceScript } from '../lib/voice-projects'
import Icon from './Icon.vue'

interface Voice {
  id: string
  name: string
  version: string | null
  selected: number | null
  clips: { start: number; end: number }[]
  samples: { file: string; createdAt?: string }[]
}
interface ProjectJob {
  id: string
  role?: string
  status: 'queued' | 'running' | 'done' | 'failed'
  message: string
}
interface ProjectDubLine { speaker: string; text: string; audio?: string }
interface ProjectDubRun {
  id: string
  status: string
  message: string
  completed: number
  audio?: string
  lines: ProjectDubLine[]
}

const props = defineProps<{ voices: Voice[]; configured: boolean }>()
const store = useWorkbench()
const route = useRoute()

const selectedId = ref(typeof route.query.voiceProjectId === 'string' ? route.query.voiceProjectId.trim() : '')
const creating = ref(false)
const newTitle = ref('')
const newNote = ref('')
const draftTitle = ref('')
const draftNote = ref('')
const draftScript = ref('')
const draftCast = ref<Record<string, VoiceCastEntry>>({})
const error = ref('')
const saving = ref(false)
const submittingDub = ref(false)
const projectJob = ref<ProjectJob | null>(null)
const projectRuns = ref<ProjectDubRun[]>([])
const projectPlayer = ref('')
const projectPlayerLabel = ref('')
const projectAudio = ref<HTMLAudioElement | null>(null)

let projectTimer: ReturnType<typeof setTimeout> | undefined
let alive = true

const projects = computed<VoiceProject[]>(() => store.state.voiceProjects ?? [])
const current = computed<VoiceProject | null>(() => projects.value.find(item => item.id === selectedId.value) ?? null)
const dialogue = computed(() => parseVoiceScript(draftScript.value))
const speakers = computed(() => [...new Set(dialogue.value.map(line => line.speaker))])
const availableVoices = computed(() => props.voices
  .filter(voice => voice.selected && typeof voice.version === 'string' && voice.version.length > 0)
  .map(voice => ({ ...voice, version: voice.version as string })))
const voiceJobBusy = computed(() => projectJob.value?.status === 'queued' || projectJob.value?.status === 'running')

function castKey(cast: VoiceCastEntry[]) {
  return [...cast].map(entry => [entry.speaker, entry.roleId, entry.name, entry.version, entry.profileId ?? '', entry.profileRevision ?? ''].join('\u0001')).sort().join('\u0002')
}

function normalizeDraftEntry(speaker: string, entry: VoiceCastEntry): VoiceCastEntry {
  const original = (current.value?.cast ?? []).find(item => item.speaker === speaker)
  const base: VoiceCastEntry = { speaker, roleId: entry.roleId, name: entry.name, version: entry.version }
  if (original && original.roleId === base.roleId && original.version === base.version && original.profileId) {
    return { ...base, profileId: original.profileId, profileRevision: original.profileRevision }
  }
  return base
}

function buildCast(): VoiceCastEntry[] {
  const result: VoiceCastEntry[] = []
  const handled = new Set<string>()
  for (const speaker of speakers.value) {
    handled.add(speaker)
    const entry = draftCast.value[speaker]
    if (entry) result.push(normalizeDraftEntry(speaker, entry))
  }
  for (const old of current.value?.cast ?? []) {
    if (!handled.has(old.speaker)) result.push({ ...old })
  }
  return result
}

const dirty = computed(() => {
  const saved = current.value
  if (!saved) return false
  return draftTitle.value !== saved.title || draftNote.value !== saved.note || draftScript.value !== saved.script
    || castKey(buildCast()) !== castKey(saved.cast ?? [])
})
const missingSpeakers = computed(() => speakers.value.filter(speaker => {
  const entry = draftCast.value[speaker]
  if (!entry) return true
  return !availableVoices.value.some(voice => voice.id === entry.roleId && voice.version === entry.version)
}))
const canGenerate = computed(() => !!current.value && !dirty.value && !saving.value && !submittingDub.value
  && !voiceJobBusy.value && props.configured && dialogue.value.length > 0 && missingSpeakers.value.length === 0)

function loadDraft(project: VoiceProject | null) {
  draftTitle.value = project?.title ?? ''
  draftNote.value = project?.note ?? ''
  draftScript.value = project?.script ?? ''
  draftCast.value = Object.fromEntries((project?.cast ?? []).map(entry => [entry.speaker, { ...entry }]))
}

function resetRunState() {
  projectJob.value = null
  projectRuns.value = []
  projectPlayerLabel.value = ''
  clearTimeout(projectTimer)
  if (projectAudio.value) { try { projectAudio.value.pause() } catch { /* 已移除的音频元素忽略 */ } }
  if (projectPlayer.value) URL.revokeObjectURL(projectPlayer.value)
  projectPlayer.value = ''
}

async function speechRequest(body: Record<string, unknown>) {
  const response = await fetch('/api/v1/speech/voice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message || '配音服务请求失败')
  return result.data
}

async function refreshProjectRuns() {
  const project = current.value
  if (!project) { projectRuns.value = []; return }
  const id = project.id
  try {
    const result = await speechRequest({ action: 'dub_list', projectId: id })
    if (!alive || selectedId.value !== id) return
    projectRuns.value = Array.isArray(result?.runs) ? result.runs : []
  } catch (e) {
    if (alive && selectedId.value === id) error.value = e instanceof Error ? e.message : '配音记录加载失败'
  }
}

watch(selectedId, id => {
  const project = projects.value.find(item => item.id === id) ?? null
  loadDraft(project)
  resetRunState()
  error.value = ''
  if (project) void refreshProjectRuns()
  else projectRuns.value = []
}, { immediate: true })

watch(() => route.query.voiceProjectId, value => {
  if (typeof value !== 'string') return
  const target = value.trim()
  if (target && target !== selectedId.value) selectedId.value = target
})

function selectProject(id: string) {
  if (creating.value) {
    creating.value = false
    newTitle.value = ''
    newNote.value = ''
  }
  error.value = ''
  if (selectedId.value !== id) selectedId.value = id
}

function beginCreate() {
  creating.value = true
  newTitle.value = ''
  newNote.value = ''
  error.value = ''
}

function cancelCreate() {
  creating.value = false
  newTitle.value = ''
  newNote.value = ''
  error.value = ''
}

async function createProject() {
  if (saving.value) return
  error.value = ''
  const title = newTitle.value.trim()
  const id = uid('vp')
  saving.value = true
  const ok = await store.command({ type: 'CREATE_VOICE_PROJECT', payload: { id, title, note: newNote.value } }, '配音项目已创建')
  saving.value = false
  if (!ok) {
    if (store.noticeKind === 'error') error.value = store.notice
    return
  }
  creating.value = false
  newTitle.value = ''
  newNote.value = ''
  const created = projects.value.find(item => item.id === id) ?? projects.value[0]
  if (created) {
    if (selectedId.value === created.id) { loadDraft(created); void refreshProjectRuns() }
    else selectedId.value = created.id
  }
}

async function saveProject() {
  if (!current.value || saving.value) return
  error.value = ''
  saving.value = true
  const payload = {
    id: current.value.id,
    title: draftTitle.value.trim(),
    note: draftNote.value,
    script: draftScript.value,
    cast: buildCast(),
  }
  const ok = await store.command({ type: 'UPDATE_VOICE_PROJECT', payload }, '配音项目已保存')
  saving.value = false
  if (!ok) {
    if (store.noticeKind === 'error') error.value = store.notice
    return
  }
  const updated = projects.value.find(item => item.id === payload.id)
  if (updated) loadDraft(updated)
}

function onCastChange(speaker: string, event: Event) {
  const roleId = (event.target as HTMLSelectElement).value
  const next = { ...draftCast.value }
  if (!roleId) {
    delete next[speaker]
  } else {
    const voice = availableVoices.value.find(item => item.id === roleId)
    if (voice) next[speaker] = { speaker, roleId: voice.id, name: voice.name, version: voice.version }
  }
  draftCast.value = next
}

async function pollProjectJob(id: string, projectId: string) {
  try {
    const job = await speechRequest({ action: 'job', id }) as ProjectJob
    if (!alive || selectedId.value !== projectId) return
    projectJob.value = job
    if (job.status === 'done') {
      await refreshProjectRuns()
    } else if (job.status === 'failed') {
      error.value = job.message || '配音任务失败'
      await refreshProjectRuns()
    } else if (alive && selectedId.value === projectId) {
      projectTimer = setTimeout(() => { void pollProjectJob(id, projectId) }, 1800)
    }
  } catch (e) {
    if (!alive || selectedId.value !== projectId) return
    error.value = e instanceof Error ? e.message : '配音任务状态不可用'
    await refreshProjectRuns()
  }
}

async function generateDub() {
  const project = current.value
  if (!project || !canGenerate.value) return
  error.value = ''
  submittingDub.value = true
  try {
    const lines = parseVoiceScript(project.script)
    projectJob.value = await speechRequest({
      action: 'dub_start',
      scope: 'voiceProject',
      projectId: project.id,
      lines,
      cast: project.cast,
    }) as ProjectJob
    if (projectJob.value?.id) await pollProjectJob(projectJob.value.id, project.id)
  } catch (e) {
    error.value = e instanceof Error ? e.message : '配音任务启动失败'
  } finally {
    submittingDub.value = false
  }
}

async function listenProjectDub(run: ProjectDubRun, name: string, label: string) {
  const project = current.value
  if (!project) return
  if (projectAudio.value) { try { projectAudio.value.pause() } catch { /* 忽略 */ } }
  try {
    const result = await speechRequest({ action: 'dub_audio', projectId: project.id, id: run.id, name })
    if (!alive || selectedId.value !== project.id) return
    const bytes = Uint8Array.from(atob(result.audioBase64), char => char.charCodeAt(0))
    const file = new File([bytes], label + '.wav', { type: 'audio/wav' })
    if (projectPlayer.value) URL.revokeObjectURL(projectPlayer.value)
    projectPlayer.value = URL.createObjectURL(file)
    projectPlayerLabel.value = label
  } catch (e) {
    error.value = e instanceof Error ? e.message : '音轨读取失败'
  }
}

function runStatusLabel(status: string) {
  return status === 'done' ? '配音已生成' : status === 'failed' ? '生成失败' : status === 'interrupted' ? '任务已中断' : '处理中'
}

function takeTakes(takes: VoiceTake[] | undefined) {
  return Array.isArray(takes) ? takes : []
}

onMounted(() => { alive = true })
onUnmounted(() => {
  alive = false
  clearTimeout(projectTimer)
  if (projectPlayer.value) URL.revokeObjectURL(projectPlayer.value)
})
</script>

<template>
  <section class="voice-create voice-projects" aria-labelledby="voice-projects-heading">
    <div class="voice-section-head">
      <div>
        <h2 id="voice-projects-heading">配音项目</h2>
        <p>纯试音与配音使用独立的配音项目，保存在远端工作区数据库，不会出现在视频作品、素材库作品文件夹或作品选择器中。</p>
      </div>
      <button v-if="projects.length && !creating" type="button" class="btn" @click="beginCreate"><Icon name="Plus" :size="16"/>新建配音项目</button>
    </div>
    <p v-if="error" class="voice-inline-alert" role="alert">{{ error }} <button type="button" @click="error=''">关闭</button></p>

    <form v-if="creating" class="voice-project-create" @submit.prevent="createProject">
      <div class="voice-form-grid">
        <label class="voice-label">配音项目名称<input v-model="newTitle" placeholder="例如：孙悟空试音" :disabled="saving"></label>
        <label class="voice-label">配音项目备注<input v-model="newNote" placeholder="可选，记录试音用途" :disabled="saving"></label>
      </div>
      <div class="voice-create-actions">
        <span class="voice-hint">新建后可在项目中选择说话人声音、保存台词并生成配音。</span>
        <div class="voice-project-actions">
          <button type="submit" class="btn primary" :disabled="saving">创建配音项目</button>
          <button type="button" class="btn" :disabled="saving" @click="cancelCreate">取消</button>
        </div>
      </div>
    </form>

    <template v-else>
      <div v-if="!projects.length" class="voice-project-empty">
        <p>还没有配音项目。配音项目用于纯试音和配音，独立于视频作品；不会出现在视频作品列表、素材与资产作品文件夹或作品选择器中。</p>
        <button type="button" class="btn primary" @click="beginCreate">新建配音项目</button>
      </div>
      <template v-else>
        <div class="voice-project-tabs" role="group" aria-label="配音项目列表">
          <button v-for="item in projects" :key="item.id" type="button" :class="['voice-project-tab', { active: item.id === selectedId }]" :aria-pressed="item.id === selectedId ? 'true' : 'false'" @click="selectProject(item.id)">
            <strong>{{ item.title }}</strong>
            <small v-if="item.migratedFrom">已从视频作品迁移</small>
            <small>{{ item.id }}</small>
          </button>
        </div>

        <div v-if="current" class="voice-project-body">
          <div class="voice-form-grid">
            <label class="voice-label">配音项目名称<input v-model="draftTitle" placeholder="例如：孙悟空试音" :disabled="saving"></label>
            <label class="voice-label">配音项目备注<input v-model="draftNote" placeholder="可选" :disabled="saving"></label>
            <label class="voice-label wide">项目台词<textarea v-model="draftScript" rows="5" placeholder="旁白：夜色渐深。&#10;孙悟空：师父。" :disabled="saving"></textarea></label>
          </div>
          <p class="voice-hint">每行一句，格式为“说话人：台词”；不写说话人按“旁白”处理。最多 100 句，单句正文不超过 1000 字、总正文不超过 12000 字。</p>

          <div v-if="speakers.length" class="voice-project-cast">
            <div class="voice-subhead"><h3>项目选角</h3><span>按台词说话人选择已定档声音</span></div>
            <p v-if="!availableVoices.length" class="voice-inline-alert" role="alert">声音库暂无可用的已定档角色，请先在上方角色库定档后再为说话人选择声音。</p>
            <div class="voice-form-grid">
              <label v-for="speaker in speakers" :key="speaker" class="voice-label">为「{{ speaker }}」选择声音
                <select :value="draftCast[speaker]?.roleId ?? ''" :aria-label="`为「${speaker}」选择声音`" :disabled="saving" @change="onCastChange(speaker, $event)">
                  <option value="">请选择已定档声音</option>
                  <option v-for="voice in availableVoices" :key="voice.id" :value="voice.id">{{ voice.name }} · v{{ voice.version }}</option>
                  <option v-if="draftCast[speaker] && !availableVoices.some(voice => voice.id === draftCast[speaker]?.roleId)" :value="draftCast[speaker].roleId">{{ draftCast[speaker]?.name }} · v{{ draftCast[speaker]?.version }}（当前绑定）</option>
                </select>
              </label>
            </div>
          </div>

          <div class="voice-project-save">
            <p v-if="dirty" class="voice-hint voice-dirty" role="status">有未保存修改</p>
            <p v-else class="voice-hint" role="status">当前内容已保存</p>
            <button type="button" class="btn primary" :disabled="saving" @click="saveProject">保存配音项目</button>
          </div>

          <div class="voice-project-dub">
            <div class="voice-subhead"><h3>配音生成与记录</h3><span role="status">{{ projectJob?.message || `共 ${dialogue.length} 段台词` }}</span></div>
            <p class="voice-hint">配音只用于此配音项目，不会创建视频作品，也不会自动写入作品素材。</p>
            <p v-if="dirty" class="voice-hint" role="status">当前有未保存的修改，请先保存配音项目后再生成配音。</p>
            <p v-if="missingSpeakers.length" class="voice-inline-alert" role="alert">尚未选角：{{ missingSpeakers.join('、') }}。请先为这些说话人选择声音并保存配音项目。</p>
            <p v-if="!configured" class="voice-hint">MiMo 尚未配置，完成配置后才能生成配音。</p>
            <div class="voice-create-actions">
              <span class="voice-hint">配音项目生成会调用 MiMo，请确认台词与选角后再手动点击。</span>
              <button type="button" class="btn primary" :disabled="!canGenerate" @click="generateDub">生成配音</button>
            </div>
            <div v-if="projectRuns.length" class="voice-project-runs">
              <section v-for="run in projectRuns" :key="run.id">
                <div class="voice-project-run-head">
                  <span><strong>{{ runStatusLabel(run.status) }}</strong> · {{ run.completed }}/{{ run.lines.length }} 段 <small>{{ run.message }}</small></span>
                  <button v-if="run.audio" type="button" class="voice-link" @click="listenProjectDub(run, run.audio, '完整配音')">试听完整音轨</button>
                </div>
                <details v-if="run.completed">
                  <summary>查看已生成的台词</summary>
                  <div v-for="(line, index) in run.lines.filter(item => item.audio)" :key="index" class="voice-project-run-line">
                    <span>{{ line.speaker }}：{{ line.text }}</span>
                    <button type="button" class="voice-link" @click="listenProjectDub(run, line.audio!, `${line.speaker} 第 ${index + 1} 段`)">试听</button>
                  </div>
                </details>
              </section>
            </div>
            <div v-if="projectPlayer" class="voice-player">
              <span class="voice-player-label"><Icon name="AudioLines" :size="14"/><span>{{ projectPlayerLabel }}</span></span>
              <audio ref="projectAudio" :src="projectPlayer" controls/>
              <a :href="projectPlayer" :download="(projectPlayerLabel || '配音项目') + '.wav'" class="voice-link">下载</a>
            </div>
          </div>

          <div class="voice-project-takes">
            <div class="voice-subhead"><h3>试音素材</h3><span>共 {{ takeTakes(current.takes).length }} 条</span></div>
            <p v-if="!takeTakes(current.takes).length" class="voice-hint">该项目暂无试音素材；试听生成请在左侧角色库的「用台词试听」或「试听历史」中保留。</p>
            <ul v-else class="voice-take-list">
              <li v-for="take in takeTakes(current.takes)" :key="take.id" class="voice-take">
                <div class="voice-take-meta">
                  <strong>{{ take.name }}</strong>
                  <span class="voice-hint">{{ take.source }} · {{ take.type }}</span>
                </div>
                <audio v-if="String(take.type ?? '').toLowerCase().startsWith('audio/')" :src="take.fileRef" controls preload="metadata"></audio>
                <a :href="take.fileRef" :download="take.name" class="voice-link">下载</a>
              </li>
            </ul>
          </div>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.voice-projects{display:grid;gap:2px}
.voice-projects .voice-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:14px;min-width:0;flex-wrap:wrap}
.voice-projects .voice-section-head>div{min-width:0;flex:1 1 220px}
.voice-projects h2{margin:0 0 4px;font-size:17px;font-weight:650;line-height:1.35;color:#18213D}
.voice-projects .voice-section-head p{margin:0;font-size:13px;line-height:1.55;color:#6B7387}
.voice-projects .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 16px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600}
.voice-projects .btn.primary{background:#5146E5;border-color:#5146E5;color:#fff}
.voice-projects .btn:disabled{opacity:.55;cursor:not-allowed}
.voice-projects .btn:focus-visible,.voice-projects .voice-link:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.voice-projects .voice-link{border:0;background:transparent;padding:2px 0;color:#5146E5;font-size:14px;font-weight:500;line-height:1.4;cursor:pointer;text-decoration:none;white-space:nowrap}
.voice-inline-alert{padding:9px 12px;border-radius:10px;margin:0 0 12px;background:#FFF3EF;color:#9A3A2A;border:1px solid #F5DAD2;font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.voice-inline-alert button{float:right;border:0;background:transparent;padding:2px 4px;color:inherit;font-size:13px;font-weight:600;cursor:pointer}
.voice-project-empty{padding:16px;border:1px dashed #D9DEEB;border-radius:12px;background:#F8F9FD;margin-top:4px}
.voice-project-empty p{margin:0 0 12px;font-size:14px;line-height:1.6;color:#5F6880}
.voice-project-tabs{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;min-width:0}
.voice-project-tab{display:flex;flex-direction:column;align-items:flex-start;gap:2px;max-width:100%;min-width:0;padding:10px 14px;border:1px solid #DDE2EE;border-radius:11px;background:#fff;color:#2B3350;text-align:left;cursor:pointer}
.voice-project-tab strong{font-size:14px;font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.voice-project-tab small{font-size:12px;font-weight:400;line-height:1.35;color:#7A8399;overflow-wrap:anywhere;max-width:100%}
.voice-project-tab.active{border-color:#5146E5;background:#F4F3FF;box-shadow:0 0 0 2px rgba(81,70,229,.12)}
.voice-project-tab:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.voice-project-body{min-width:0}
.voice-projects .voice-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 14px;min-width:0}
.voice-projects .voice-label{display:flex;flex-direction:column;gap:6px;min-width:0;margin-bottom:12px;font-size:14px;font-weight:600;line-height:1.45;color:#2B3350}
.voice-projects .voice-label.wide{grid-column:1/-1}
.voice-projects .voice-label input,.voice-projects .voice-label textarea,.voice-projects .voice-label select{width:100%;min-width:0;max-width:100%;min-height:42px;padding:9px 12px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#1E2540;font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box}
.voice-projects .voice-label textarea{min-height:112px;resize:vertical;line-height:1.65}
.voice-projects .voice-label input:focus,.voice-projects .voice-label textarea:focus,.voice-projects .voice-label select:focus{outline:none;border-color:#5146E5;box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.voice-projects .voice-hint{margin:0 0 8px;font-size:13px;line-height:1.55;color:#6B7387;overflow-wrap:anywhere}
.voice-projects .voice-subhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:14px 0 8px;min-width:0;flex-wrap:wrap}
.voice-projects .voice-subhead h3{margin:0;font-size:14px;font-weight:600;color:#18213D}
.voice-projects .voice-subhead span{font-size:13px;color:#6B7387}
.voice-project-cast,.voice-project-dub,.voice-project-takes{min-width:0;margin-top:6px;padding-top:4px;border-top:1px solid #EEF0F6}
.voice-project-save{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin:2px 0 12px;min-width:0}
.voice-project-save .voice-hint{margin:0}
.voice-dirty{color:#9A3A2A;font-weight:600}
.voice-projects .voice-create-actions{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-top:2px;min-width:0}
.voice-projects .voice-create-actions>span{min-width:0;overflow-wrap:anywhere}
.voice-project-actions{display:flex;gap:8px;flex-wrap:wrap}
.voice-project-runs{margin-top:10px;border-top:1px solid #EEF0F6}
.voice-project-runs section{padding:8px 0;border-bottom:1px solid #F1F3F8}
.voice-project-run-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0;font-size:14px;color:#303850}
.voice-project-run-head>span{min-width:0;overflow-wrap:anywhere}
.voice-project-runs small{font-size:12px;color:#7A8399}
.voice-project-runs details{padding:2px 0 4px}
.voice-project-runs summary{padding:6px 0;font-size:13px;color:#5146E5;cursor:pointer}
.voice-project-run-line{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;border-top:1px dashed #E8EAF2;font-size:13px;color:#303850;min-width:0}
.voice-project-run-line>span{min-width:0;overflow-wrap:anywhere}
.voice-projects .voice-player{display:flex;align-items:center;flex-wrap:wrap;gap:10px 12px;min-width:0;margin-top:12px;padding:10px 12px;border:1px solid #ECEEF5;border-radius:12px;background:#F6F7FB;color:#4A536A;font-size:13px}
.voice-player-label{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;color:inherit}
.voice-player-label>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.voice-projects .voice-player audio{flex:1 1 220px;width:100%;min-width:0;max-width:100%;height:36px}
.voice-take-list{list-style:none;margin:0;padding:0;display:grid;gap:10px;min-width:0}
.voice-take{display:flex;flex-direction:column;gap:8px;min-width:0;padding:12px;border:1px solid #ECEEF5;border-radius:12px;background:#FAFBFE}
.voice-take-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.voice-take-meta strong{font-size:14px;font-weight:600;color:#18213D;overflow-wrap:anywhere}
.voice-take-meta .voice-hint{margin:0}
.voice-take audio{width:100%;max-width:100%;min-width:0;height:36px}
.voice-take .voice-link{align-self:flex-start}
@media(max-width:640px){
 .voice-projects .voice-form-grid{grid-template-columns:minmax(0,1fr)}
 .voice-projects .voice-label.wide{grid-column:auto}
 .voice-projects .voice-label input,.voice-projects .voice-label textarea,.voice-projects .voice-label select{font-size:16px;min-height:44px;padding:10px 12px}
 .voice-projects .btn{min-height:44px}
 .voice-projects .voice-create-actions{align-items:stretch;flex-direction:column}
 .voice-projects .voice-create-actions .btn{width:100%}
 .voice-project-actions{flex-direction:column}
 .voice-project-actions .btn{width:100%}
 .voice-project-save{align-items:stretch;flex-direction:column}
 .voice-project-save .btn{width:100%}
 .voice-project-run-head{align-items:flex-start;flex-direction:column}
 .voice-projects .voice-player{flex-direction:column;align-items:stretch}
}
</style>
