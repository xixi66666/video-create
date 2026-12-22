<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useWorkbench } from '../stores/workbench'
import Icon from '../components/Icon.vue'
import SmartCasting from '../components/SmartCasting.vue'
import VoiceAudition from '../components/VoiceAudition.vue'
import VoiceProjects from '../components/VoiceProjects.vue'
import VoiceRoleLibrary from '../components/VoiceRoleLibrary.vue'
import { projectLinkedVoiceId, sampleDisplayLabel } from '../lib/voice-audition'

type Clip = {start:number;end:number}
type Voice = {id:string;name:string;version:string|null;selected:number|null;clips:Clip[];samples:{file:string;createdAt?:string}[]}
type Job = {id:string;role:string;status:'queued'|'running'|'done'|'failed';message:string}
type DubRun = {id:string;status:string;message:string;completed:number;audio?:string;lines:{speaker:string;text:string;audio?:string}[]}
const store = useWorkbench()
const route = useRoute()
const voices = ref<Voice[]>([])
const selectedId = ref('')
const loading = ref(true)
const error = ref('')
const job = ref<Job|null>(null)
const configured = ref(false)
const storage = ref<'local'|'mysql'>('local')
const source = ref('')
const file = ref<File|null>(null)
const roleId = ref('')
const roleName = ref('')
const renameId = ref('')
const renameName = ref('')
const renaming = ref(false)
const clean = ref(false)
const start = ref<number|null>(null)
const seconds = ref<number|null>(null)
const text = ref('夜色渐深，渡口最后一盏灯亮了。')
const style = ref('自然、舒展地朗读。')
const player = ref('')
const playerLabel = ref('')
const linkedProjectId = typeof route.query.projectId === 'string' ? route.query.projectId.trim() : ''
const projectId = ref(typeof route.query.projectId === 'string' ? route.query.projectId : '')
const speaker = ref('旁白')
const dubScript = ref('')
const scriptHash = ref('')
const scriptStatus = ref('')
const loadingScript = ref(false)
const dubJob = ref<Job|null>(null)
const dubRuns = ref<DubRun[]>([])
const dubPlayer = ref('')
const dubPlayerLabel = ref('')
const dubSource = ref<{projectId:string;source:string;expectedScript:string;file:File}>()
const savingDub = ref(false)
const savedDub = computed(() => store.state.assets.find(asset => asset.projectId === dubSource.value?.projectId && asset.source === dubSource.value?.source))
const loadedScript = ref<{projectId:string;nodeId:string;outputHash:string;text:string}|null>(null)
const mimoSection = ref<HTMLElement|null>(null)
const detailSection = ref<HTMLElement|null>(null)
const addSection = ref<HTMLElement|null>(null)
const addSourceInput = ref<HTMLInputElement|null>(null)
const addRoleIdInput = ref<HTMLInputElement|null>(null)
const auditionRef = ref<{pause:() => void}|null>(null)
const detailAudio = ref<HTMLAudioElement|null>(null)
const dubAudio = ref<HTMLAudioElement|null>(null)
const auditionBusy = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
let dubTimer: ReturnType<typeof setTimeout> | undefined
let scriptSeq = 0
let listenSeq = 0
let alive = true
let voiceListLoaded = false
let selectionIntended = false
let autoPickSettled = !linkedProjectId
const current = computed(() => voices.value.find(v => v.id === selectedId.value))
const project = computed(() => store.state.projects.find(p => p.id === projectId.value))
const batchBusy = computed(() => job.value?.status === 'running' || job.value?.status === 'queued')
const busy = computed(() => batchBusy.value || auditionBusy.value)
const dubBusy = computed(() => dubJob.value?.status === 'running' || dubJob.value?.status === 'queued')
const dialogue = computed(() => dubScript.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
  const match = line.match(/^([^：:]{1,100})[：:]\s*(.+)$/)
  return {speaker:match ? match[1].trim() : '旁白', text:match ? match[2].trim() : line}
}))
const missingSpeakers = computed(() => [...new Set(dialogue.value.map(line => line.speaker))].filter(name => !project.value?.voiceCast?.some(v => v.speaker === name)))
const readyCount = computed(() => voices.value.filter(v => v.selected).length)
const namedSamples = computed(() => (current.value?.samples ?? [])
  .map((sample, index) => ({ file: sample.file, label: sampleDisplayLabel(sample.file, index) }))
  .filter(sample => !isGeneratedSampleFile(sample.file)))
const planNodeId = computed(() => {
  const fromRoute = typeof route.query.node === 'string' ? route.query.node.trim() : ''
  if (fromRoute && store.catalog.nodes.some(node => node.id === fromRoute)) return fromRoute
  const loaded = loadedScript.value?.nodeId ?? ''
  if (loaded && store.catalog.nodes.some(node => node.id === loaded)) return loaded
  return 'N23'
})

async function request(body: Record<string, unknown>) {
  const res = await fetch('/api/v1/speech/voice', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const result = await res.json()
  if (!res.ok) throw new Error(result.message || '配音服务请求失败')
  return result.data
}
async function loadVoiceList(): Promise<Voice[]> {
  const result = await request({action:'list'})
  voices.value = Array.isArray(result.roles) ? result.roles : []
  configured.value = !!result.mimoConfigured
  storage.value = result.storage === 'mysql' ? 'mysql' : 'local'
  voiceListLoaded = true
  if (!voices.value.some(v => v.id === selectedId.value)) selectedId.value = voices.value[0]?.id || ''
  return voices.value
}
function markSelectionIntended() {
  selectionIntended = true
  autoPickSettled = true
}
function chooseVoice(voice: Voice) {
  markSelectionIntended()
  selectedId.value = voice.id
  roleName.value = voice.name
}
function tryAutoSelectLinkedVoice() {
  if (autoPickSettled || selectionIntended) return
  if (loading.value || !voiceListLoaded) return
  const linkedId = linkedProjectId
  if (!linkedId || projectId.value !== linkedId) { autoPickSettled = true; return }
  const linkedProject = store.state.projects.find(item => item.id === linkedId)
  if (!linkedProject) return
  const targetId = projectLinkedVoiceId(linkedProject.voiceCast, voices.value)
  autoPickSettled = true
  if (!targetId) return
  const target = voices.value.find(voice => voice.id === targetId)
  if (!target) return
  selectedId.value = target.id
  roleName.value = target.name
}
async function refresh() {
  try {
    await loadVoiceList()
    error.value = ''
  } catch (e) { error.value = e instanceof Error ? e.message : '无法加载角色库' }
  finally { loading.value = false }
}
function beginRename(voice: Voice) {
  renameId.value = voice.id
  renameName.value = voice.name
  error.value = ''
}
async function saveRename() {
  const name = renameName.value.trim()
  if (!name || name.length > 100) { error.value = '角色名称须为 1–100 个字符'; return }
  renaming.value = true
  error.value = ''
  try {
    const result = await request({action:'rename',role:renameId.value,name})
    const role = voices.value.find(v => v.id === result.id)
    if (role) role.name = result.name
    if (selectedId.value === result.id) roleName.value = result.name
    renameId.value = ''
    store.toast('角色名称已更新')
  } catch (e) { error.value = e instanceof Error ? e.message : '修改名称失败' }
  finally { renaming.value = false }
}
async function poll(id:string) {
  try {
    job.value = await request({action:'job',id})
    if (job.value?.status === 'done') { markSelectionIntended(); selectedId.value = job.value.role; await refresh() }
    else if (job.value?.status === 'failed') error.value = job.value.message
    else if (alive) timer = setTimeout(() => poll(id), 1800)
  } catch (e) { job.value = null; error.value = e instanceof Error ? e.message : '任务状态不可用，请刷新后查看角色库' }
}
async function run(body:Record<string,unknown>) {
  error.value = ''
  try {
    job.value = await request(body)
    if (job.value) await poll(job.value.id)
  } catch (e) { error.value = e instanceof Error ? e.message : '任务启动失败' }
}
async function fileBase64(input:File):Promise<string> {
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(input)
  })
}
async function extract() {
  try {
    if (!roleId.value.match(/^[a-z][a-z0-9_]{2,31}$/)) throw new Error('角色 ID 需为 3–32 位小写字母、数字或下划线，且以字母开头')
    if (!file.value && !source.value.trim()) throw new Error('请输入链接或选择文件')
    if (file.value && file.value.size > 20*1024*1024) throw new Error('上传文件不能超过 20 MB')
    await run({action:'extract',role:roleId.value,source:source.value.trim(),fileBase64:file.value ? await fileBase64(file.value) : undefined,
      start:start.value === null || String(start.value) === '' ? undefined : Number(start.value), seconds:seconds.value === null || String(seconds.value) === '' ? undefined : Number(seconds.value), clean:clean.value})
  } catch (e) { error.value = e instanceof Error ? e.message : '素材读取失败' }
}
function pauseAudition() { auditionRef.value?.pause() }
function pauseWorkbenchAudio() {
  if (detailAudio.value) { try { detailAudio.value.pause() } catch { /* 已移除的音频元素忽略 */ } }
  if (dubAudio.value) { try { dubAudio.value.pause() } catch { /* 已移除的音频元素忽略 */ } }
}
function locateDetail() {
  void nextTick(() => {
    detailSection.value?.scrollIntoView({behavior:'smooth',block:'start'})
    const select = detailSection.value?.querySelector('.voice-clip .voice-link.select')
    if (select instanceof HTMLButtonElement && !select.disabled) { select.focus({preventScroll:true}); return }
    const field = detailSection.value?.querySelector('.voice-name input')
    if (field instanceof HTMLInputElement) field.focus({preventScroll:true})
  })
}
function openAddRole() {
  void nextTick(() => {
    addSection.value?.scrollIntoView({behavior:'smooth',block:'start'})
    const sourceInput = addSourceInput.value
    const target = sourceInput && !sourceInput.disabled ? sourceInput : addRoleIdInput.value
    target?.focus({preventScroll:true})
  })
}
function isGeneratedSampleFile(file:string) {
  const base = file.trim().replace(/\.[a-z0-9]+$/i, '')
  return /^[0-9a-f]{24,}$/i.test(base)
}
function roleTone(voice: Voice | null | undefined) {
  const key = (voice?.id || voice?.name || '').trim()
  let hash = 0
  for (let index = 0; index < key.length; index++) hash = (hash * 31 + key.charCodeAt(index)) >>> 0
  return `tone-${hash % 6}`
}
function roleInitial(voice: Voice | null | undefined) {
  const name = (voice?.name || '').trim()
  if (!name) return '声'
  const first = Array.from(name)[0]
  return /[a-z]/.test(first) ? first.toUpperCase() : first
}
async function listen(kind:string,name:string|number,label:string) {
  const role = current.value
  if (!role) return
  const seq = ++listenSeq
  pauseAudition()
  if (dubAudio.value) { try { dubAudio.value.pause() } catch { /* 忽略 */ } }
  try {
    const result = await request({action:'audio',role:role.id,kind,name})
    if (seq !== listenSeq || current.value?.id !== role.id) return
    const bytes = Uint8Array.from(atob(result.audioBase64), c => c.charCodeAt(0))
    if (player.value) URL.revokeObjectURL(player.value)
    player.value = URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}))
    playerLabel.value = label
  } catch (e) { if (seq === listenSeq && current.value?.id === role.id) error.value = e instanceof Error ? e.message : '读取音频失败' }
}
function selectVoiceForCasting(roleId:string) {
  const role = voices.value.find(item => item.id === roleId)
  if (!role) { error.value = '角色库中未找到该声音角色，请刷新角色库后重试'; return undefined }
  markSelectionIntended()
  selectedId.value = role.id
  roleName.value = role.name
  error.value = ''
  return role
}
async function previewVoiceFromCasting(roleId:string) {
  const role = selectVoiceForCasting(roleId)
  if (!role) return
  if (role.samples?.length) { const file = role.samples[0].file; await listen('sample', file, sampleDisplayLabel(file, 0)); return }
  if (role.clips?.length) { await listen('original', 1, '原声'); return }
  store.toast('该角色暂无试听样本或参考片段，可在左侧角色详情查看','error')
}
function openMimoFromCasting(payload:{roleId:string;roleName:string;text:string;speaker:string}) {
  const role = selectVoiceForCasting(payload.roleId)
  if (!role) return
  if (payload.text) text.value = payload.text
  void nextTick(() => {
    mimoSection.value?.scrollIntoView({behavior:'smooth',block:'center'})
    const field = mimoSection.value?.querySelector('textarea')
    if (field instanceof HTMLTextAreaElement) field.focus({preventScroll:true})
  })
  store.toast('已选用角色并预填首句台词，请手动点击生成试听（不会自动合成）')
}
function onScriptInput() {
  scriptHash.value = ''
  scriptStatus.value = ''
  loadedScript.value = null
}
async function cast() {
  const role = current.value
  if (!project.value || !role?.version || !speaker.value.trim()) { error.value = '请选择作品、角色并填写说话人'; return }
  const entry = {speaker:speaker.value.trim(),roleId:role.id,name:role.name,version:role.version}
  const cast = [...(project.value.voiceCast || []).filter(v => v.speaker !== entry.speaker),entry]
  await store.command({type:'SET_VOICE_CAST',payload:{projectId:project.value.id,cast}},'选角已保存到作品')
}
async function removeCast(name:string) {
  if (!project.value) return
  await store.command({type:'SET_VOICE_CAST',payload:{projectId:project.value.id,cast:(project.value.voiceCast||[]).filter(v=>v.speaker!==name)}},'选角已移除')
}
async function loadProjectScript() {
  const id = project.value?.id || projectId.value
  if (!id) return
  const seq = ++scriptSeq
  loadingScript.value = true
  scriptStatus.value = ''
  dubScript.value = ''
  scriptHash.value = ''
  loadedScript.value = null
  try {
    const response = await fetch(`/api/v1/projects/${encodeURIComponent(id)}/voice-script`)
    const result = await response.json()
    if (!response.ok) throw new Error(result.message || '读取作品脚本失败')
    if (seq !== scriptSeq || id !== projectId.value) return
    const data = result.data as { lines: {speaker:string;text:string}[]; nodeId:string; outputHash:string }
    const lines = Array.isArray(data.lines) ? data.lines : []
    const text = lines.map(line => `${line.speaker}：${line.text}`).join('\n')
    dubScript.value = text
    scriptHash.value = data.outputHash
    loadedScript.value = {projectId:id,nodeId:data.nodeId,outputHash:data.outputHash,text}
    scriptStatus.value = lines.length ? `已从 ${data.nodeId} 读取 ${lines.length} 句台词` : `${data.nodeId} 已确认全片无对白`
  } catch (e) {
    if (seq === scriptSeq && id === projectId.value) scriptStatus.value = e instanceof Error ? e.message : '读取作品脚本失败'
  } finally {
    if (seq === scriptSeq && id === projectId.value) loadingScript.value = false
  }
}
async function refreshDubs() {
  if (!projectId.value) { dubRuns.value = []; return }
  try { const result = await request({action:'dub_list',projectId:projectId.value}); dubRuns.value = Array.isArray(result.runs) ? result.runs : [] }
  catch (e) { error.value = e instanceof Error ? e.message : '配音记录加载失败' }
}
async function pollDub(id:string) {
  try {
    dubJob.value = await request({action:'job',id})
    if (dubJob.value?.status === 'done' || dubJob.value?.status === 'failed') {
      if (dubJob.value.status === 'failed') error.value = dubJob.value.message
      await refreshDubs()
    } else if (alive) dubTimer = setTimeout(() => pollDub(id),1800)
  } catch (e) { error.value = e instanceof Error ? e.message : '配音任务状态不可用'; await refreshDubs() }
}
async function startDub() {
  if (!project.value || !dialogue.value.length || missingSpeakers.value.length) return
  error.value = ''
  try {
    dubJob.value = await request({action:'dub_start',projectId:project.value.id,lines:dialogue.value,cast:project.value.voiceCast || [],...(scriptHash.value?{scriptHash:scriptHash.value}:{})})
    if (dubJob.value) await pollDub(dubJob.value.id)
  } catch (e) { error.value = e instanceof Error ? e.message : '配音任务启动失败' }
}
async function listenDub(run:DubRun, name:string, label:string) {
  const id = projectId.value
  pauseAudition()
  if (detailAudio.value) { try { detailAudio.value.pause() } catch { /* 忽略 */ } }
  try {
    const result = await request({action:'dub_audio',projectId:id,id:run.id,name})
    if (id !== projectId.value) return
    const bytes = Uint8Array.from(atob(result.audioBase64),c => c.charCodeAt(0))
    const file = new File([bytes], label + '.wav', {type:'audio/wav'})
    if (dubPlayer.value) URL.revokeObjectURL(dubPlayer.value)
    dubPlayer.value = URL.createObjectURL(file)
    dubPlayerLabel.value = label
    dubSource.value = {projectId:id,source:'MiMo 配音 ' + run.id + '/' + name,expectedScript:(name===run.audio?run.lines:run.lines.filter(line=>line.audio===name)).map(line=>line.text).join('\n'),file}
  } catch (e) { error.value = e instanceof Error ? e.message : '音轨读取失败' }
}
async function saveDubForProduction() {
  const track = dubSource.value
  if (!track || track.projectId !== projectId.value || savingDub.value || savedDub.value || store.connection !== 'server') return
  savingDub.value = true
  try { await store.addAsset(track.file, track.projectId, track.source,track.expectedScript) }
  finally { savingDub.value = false }
}
watch([() => store.state.projects, voices, loading, projectId], () => { tryAutoSelectLinkedVoice() }, { immediate: true })
watch(selectedId, () => {
  pauseAudition()
  if (detailAudio.value) { try { detailAudio.value.pause() } catch { /* 忽略 */ } }
  if (player.value) URL.revokeObjectURL(player.value)
  player.value = ''
  playerLabel.value = ''
}, { flush: 'sync' })
watch(projectId, () => {
  scriptSeq++
  loadingScript.value = false
  loadedScript.value = null
  listenSeq++
  dubScript.value = ''
  scriptHash.value = ''
  scriptStatus.value = ''
  dubJob.value = null
  dubSource.value = undefined
  if (dubPlayer.value) URL.revokeObjectURL(dubPlayer.value)
  dubPlayer.value = ''
  clearTimeout(dubTimer)
  if (dubAudio.value) { try { dubAudio.value.pause() } catch { /* 忽略 */ } }
  void refreshDubs()
})
function time(value:number) { return `${Math.floor(value/60)}:${String(Math.floor(value%60)).padStart(2,'0')}` }
onMounted(() => { void refresh(); void refreshDubs() })
onUnmounted(() => { alive=false; scriptSeq++; listenSeq++; clearTimeout(timer); clearTimeout(dubTimer); if(player.value) URL.revokeObjectURL(player.value); if(dubPlayer.value) URL.revokeObjectURL(dubPlayer.value) })
</script>

<template>
  <div class="page-content voice-page">
    <header class="voice-heading">
      <div class="voice-heading-title">
        <p class="voice-kicker">声音资产</p>
        <div class="voice-heading-line">
          <h1>配音工作台</h1>
          <span class="voice-summary"><b>{{ readyCount }}</b> 个可用角色<i aria-hidden="true"></i>{{ storage === 'mysql' ? '共享数据库' : '本机角色库' }}</span>
        </div>
      </div>
      <button type="button" class="voice-quick-add" @click="openAddRole"><Icon name="Plus" :size="16"/><span>添加声音角色</span></button>
    </header>
    <p v-if="error" class="voice-alert" role="alert">{{ error }} <button type="button" @click="error=''">关闭</button></p>
    <p v-if="job && (batchBusy || job.status==='done')" class="voice-notice" role="status">{{ job.message }}<span v-if="batchBusy"> · 处理较长素材可能需要几分钟</span></p>
    <div class="voice-layout">
      <VoiceRoleLibrary :voices="voices" :selected-id="selectedId" :loading="loading" @select="chooseVoice" @refresh="refresh"/>
      <div class="voice-main">
        <section v-if="current" ref="detailSection" class="voice-detail">
          <div class="voice-console-head">
            <div class="voice-console-id">
              <span :class="['voice-console-avatar', roleTone(current)]" aria-hidden="true">{{ roleInitial(current) }}</span>
              <div class="voice-console-title">
                <span class="voice-overline">当前声音</span>
                <template v-if="renameId===current.id">
                  <form class="voice-rename" @submit.prevent="saveRename">
                    <label class="voice-rename-label">角色名称<input v-model="renameName" maxlength="100" required :disabled="renaming" autofocus></label>
                    <button class="btn primary" type="submit" :disabled="renaming">保存</button>
                    <button class="btn" type="button" :disabled="renaming" @click="renameId=''">取消</button>
                  </form>
                </template>
                <div v-else class="voice-title-row"><h2>{{ current.name }}</h2><button class="voice-link voice-rename-trigger" type="button" @click="beginRename(current)">修改名称</button></div>
                <p class="voice-console-meta"><span class="voice-meta-id">{{ current.id }}</span><span v-if="current.version" class="voice-meta-ver">v{{ current.version }}</span></p>
              </div>
            </div>
            <svg class="voice-console-deco" viewBox="0 0 220 48" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
              <defs>
                <linearGradient id="voice-deco-bars" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stop-color="#5146E5" stop-opacity=".12"/>
                  <stop offset=".45" stop-color="#7B73FF" stop-opacity=".95"/>
                  <stop offset="1" stop-color="#5146E5" stop-opacity=".45"/>
                </linearGradient>
                <linearGradient id="voice-deco-arc" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stop-color="#5146E5" stop-opacity="0"/>
                  <stop offset=".6" stop-color="#7B73FF" stop-opacity=".8"/>
                  <stop offset="1" stop-color="#A7A2FF" stop-opacity=".3"/>
                </linearGradient>
              </defs>
              <g fill="none" stroke="url(#voice-deco-arc)" stroke-width="1.2">
                <circle cx="176" cy="24" r="9"/>
                <circle cx="176" cy="24" r="17"/>
                <circle cx="176" cy="24" r="25" opacity=".6"/>
              </g>
              <g fill="url(#voice-deco-bars)">
                <rect x="6" y="20" width="4" height="8" rx="2"/>
                <rect x="14" y="17" width="4" height="14" rx="2"/>
                <rect x="22" y="12" width="4" height="24" rx="2"/>
                <rect x="30" y="18" width="4" height="12" rx="2"/>
                <rect x="38" y="8" width="4" height="32" rx="2"/>
                <rect x="46" y="15" width="4" height="18" rx="2"/>
                <rect x="54" y="5" width="4" height="38" rx="2"/>
                <rect x="62" y="11" width="4" height="26" rx="2"/>
                <rect x="70" y="16" width="4" height="16" rx="2"/>
                <rect x="78" y="9" width="4" height="30" rx="2"/>
                <rect x="86" y="13" width="4" height="22" rx="2"/>
                <rect x="94" y="7" width="4" height="34" rx="2"/>
                <rect x="102" y="17" width="4" height="14" rx="2"/>
                <rect x="110" y="12" width="4" height="24" rx="2"/>
                <rect x="118" y="19" width="4" height="10" rx="2"/>
                <rect x="126" y="21" width="4" height="6" rx="2"/>
              </g>
            </svg>
            <span :class="['voice-tag', { ready: current.selected }]"><i aria-hidden="true"></i>{{ current.selected ? '已定档' : '待选段' }}</span>
          </div>
          <div class="voice-subhead"><h3>参考片段</h3><span>原声与分离人声</span></div>
          <div class="voice-clips">
            <div v-for="(clip,index) in current.clips" :key="index" :class="['voice-clip', { selected: current.selected===index+1 }]">
              <span class="voice-clip-index" aria-hidden="true">{{ String(index+1).padStart(2,'0') }}</span>
              <span class="voice-clip-time">{{ time(clip.start) }} – {{ time(clip.end) }}</span>
              <div class="voice-clip-actions">
                <button type="button" class="voice-link voice-play" @click="listen('original',index+1,'原声')"><Icon name="Play" :size="13"/>听原声</button>
                <button type="button" class="voice-link voice-play" @click="listen('vocals',index+1,'分离人声')"><Icon name="Play" :size="13"/>听人声</button>
              </div>
              <span v-if="current.selected===index+1" class="voice-selected"><Icon name="Check" :size="13"/>已选定</span>
              <button v-else-if="!current.selected" type="button" class="voice-link select" :disabled="busy || !roleName.trim()" @click="run({action:'select',role:current.id,number:index+1,name:roleName})">选为参考</button>
            </div>
            <p v-if="!current.clips.length" class="voice-clips-empty">暂无参考片段</p>
          </div>
          <label v-if="!current.selected" class="voice-label voice-name">角色名称<input v-model="roleName" placeholder="例如：温柔旁白"></label>
          <div v-if="namedSamples.length" class="voice-samples">
            <h3>旧作品</h3>
            <button v-for="sample in namedSamples" :key="sample.file" type="button" class="voice-sample" @click="listen('sample',sample.file,sample.label)"><Icon name="Play" :size="13"/><span>{{ sample.label }}</span></button>
          </div>
          <div v-if="player" class="voice-player">
            <span class="voice-player-label"><Icon name="AudioLines" :size="14"/><span>{{ playerLabel }}</span></span>
            <audio ref="detailAudio" :src="player" controls autoplay @play="pauseAudition"></audio>
          </div>
        </section>
        <section ref="mimoSection" class="voice-audition-shell">
          <VoiceAudition ref="auditionRef" v-model:text="text" v-model:style="style" :role="current ?? null" :configured="configured" :external-busy="batchBusy" :refresh-roles="loadVoiceList" @busy-change="auditionBusy=$event" @play-audio="pauseWorkbenchAudio" @locate-detail="locateDetail"/>
        </section>
        <section ref="addSection" class="voice-create voice-add" aria-labelledby="add-heading">
          <div class="voice-section-head"><div><h2 id="add-heading">添加声音角色</h2><p>粘贴链接或上传音频，提取候选片段。</p></div><span class="voice-section-icon" aria-hidden="true"><Icon name="Plus" :size="18"/></span></div>
          <div class="voice-form-grid">
            <label class="voice-label wide">视频或音频链接<input ref="addSourceInput" v-model="source" type="url" placeholder="粘贴视频、音频或开放声库链接" :disabled="!!file"></label>
            <label class="voice-label">角色 ID<input ref="addRoleIdInput" v-model="roleId" placeholder="例如 story_narrator"></label>
            <label class="voice-label">本地文件 <small>最大 20 MB</small><input type="file" accept="audio/*,video/*" @change="file=($event.target as HTMLInputElement).files?.[0] || null"></label>
            <label class="voice-label">起始时间（秒）<input v-model.number="start" type="number" min="0" placeholder="从头开始"></label>
            <label class="voice-label">处理时长（秒）<input v-model.number="seconds" type="number" min="10" placeholder="处理至结尾"></label>
          </div>
          <div class="voice-create-actions"><label class="voice-check"><input v-model="clean" type="checkbox">素材已是干声，跳过 BGM 分离</label><button class="btn primary" :disabled="busy" @click="extract"><Icon name="Sparkles" :size="16"/>提取声音</button></div>
        </section>
        <VoiceProjects :voices="voices" :configured="configured"/>
        <section class="voice-create voice-cast" aria-labelledby="cast-heading">
          <div class="voice-section-head"><div><h2 id="cast-heading">为作品选角</h2><p>把当前声音分配给作品中的说话人。</p></div></div>
          <p class="voice-hint voice-linkage-note">以下为视频作品交付用的联动区域（N23/N27/N28）：纯试音或配音请使用上方「配音项目」，不要为此新建视频作品。</p>
          <div class="voice-form-grid"><label class="voice-label">作品<select v-model="projectId"><option value="">选择作品</option><option v-for="p in store.state.projects" :key="p.id" :value="p.id">{{ p.title }}</option></select></label><label class="voice-label">说话人<input v-model="speaker" placeholder="例如：旁白"></label></div>
          <div class="voice-create-actions"><span class="voice-hint">{{ current?.selected ? '当前角色：'+current.name : '先选择已定档的声音角色' }}</span><button class="btn primary" :disabled="!project || !current?.selected || store.saving" @click="cast">保存选角</button></div>
          <div v-if="project?.voiceCast?.length" class="voice-cast-list"><div v-for="item in project.voiceCast" :key="item.speaker"><span><strong>{{ item.speaker }}</strong> · {{ voices.find(v => v.id === item.roleId)?.name ?? item.name }} <small>v{{ item.version }}</small><small v-if="item.profileId"> · 档案 v{{ item.profileRevision }}</small></span><button class="voice-link" @click="removeCast(item.speaker)">移除</button></div></div>
        </section>
        <SmartCasting :project-id="projectId" :script-text="dubScript" :loaded-script="loadedScript" :voices="voices" :loading-script="loadingScript" :script-status="scriptStatus" :node-id="planNodeId" @load-script="loadProjectScript" @preview="previewVoiceFromCasting" @mimo="openMimoFromCasting"/>
        <section class="voice-create voice-dub" aria-labelledby="dub-heading">
          <div class="voice-section-head"><div><h2 id="dub-heading">作品自动配音</h2><p>按作品选角逐句生成配音，并保存完整音轨。</p></div></div>
          <p class="voice-hint voice-linkage-note">这是给视频作品 N28 交付用的联动区域；纯试音或配音请使用上方「配音项目」，不要为此新建视频作品。</p>
          <p v-if="!project" class="voice-hint">请先在上方选择作品并为说话人保存选角。</p>
          <template v-else>
            <div class="voice-subhead"><h3>配音台词</h3><button type="button" class="voice-link" :disabled="dubBusy || loadingScript" @click="loadProjectScript">读取作品脚本</button></div>
            <p v-if="scriptStatus" :class="scriptHash?'voice-hint':'voice-alert'" role="status">{{scriptStatus}}</p>
            <label class="voice-label">每行一句，格式为“说话人：台词”<textarea v-model="dubScript" rows="6" placeholder="旁白：夜色渐深。&#10;小明：我们出发吧。" :disabled="dubBusy || loadingScript" @input="onScriptInput"/></label>
            <p class="voice-hint">未写说话人按“旁白”处理；生成会调用 MiMo。</p>
            <p v-if="missingSpeakers.length" class="voice-alert" role="alert">尚未选角：{{ missingSpeakers.join('、') }}。请先在上方为这些说话人保存选角。</p>
            <div class="voice-create-actions"><span role="status" class="voice-hint">{{ dubJob?.message || `共 ${dialogue.length} 段台词` }}</span><button class="btn primary" :disabled="busy || dubBusy || !configured || !dialogue.length || !!missingSpeakers.length" @click="startDub">生成作品配音</button></div>
            <div v-if="dubRuns.length" class="voice-cast-list"><section v-for="run in dubRuns" :key="run.id"><div><span><strong>{{ run.status === 'done' ? '配音已生成' : run.status === 'failed' ? '生成失败' : run.status === 'interrupted' ? '任务已中断' : '处理中' }}</strong> · {{ run.completed }}/{{ run.lines.length }} 段 <small>{{ run.message }}</small></span><button v-if="run.audio" class="voice-link" @click="listenDub(run,run.audio,'完整配音')">试听完整音轨</button></div><details v-if="run.completed"><summary>查看已生成的台词</summary><div v-for="(line,index) in run.lines.filter(l=>l.audio)" :key="index"><span>{{ line.speaker }}：{{ line.text }}</span><button class="voice-link" @click="listenDub(run,line.audio!,`${line.speaker} 第 ${index+1} 段`)">试听</button></div></details></section></div>
            <div v-if="dubPlayer" class="voice-player"><span class="voice-player-label"><Icon name="AudioLines" :size="14"/><span>{{ dubPlayerLabel }}</span></span><audio ref="dubAudio" :src="dubPlayer" controls @play="pauseAudition"/><a :href="dubPlayer" download="作品配音.wav" class="voice-link">下载</a><button v-if="store.connection==='server'" class="voice-link" :disabled="savingDub||!!savedDub" @click="saveDubForProduction">{{savedDub?'已加入作品素材':savingDub?'保存中…':'加入作品素材'}}</button></div>
          </template>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.voice-page{max-width:1440px;margin:auto;padding-top:18px;padding-bottom:56px;font-size:14px;color:#2B3350;min-width:0}

.voice-heading{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-bottom:14px;min-width:0}
.voice-heading-title{flex:1;min-width:0}
.voice-kicker{margin:0 0 2px;font-size:12px;font-weight:600;letter-spacing:.06em;color:#6D66C9}
.voice-heading-line{display:flex;align-items:baseline;gap:6px 12px;flex-wrap:wrap;min-width:0}
.voice-heading h1{margin:0;font-size:26px;line-height:1.25;letter-spacing:-.02em;color:#18213D}
.voice-summary{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:13px;line-height:1.4;color:#6B7387}
.voice-summary b{font-size:14px;font-weight:700;color:#18213D;font-variant-numeric:tabular-nums}
.voice-summary i{display:inline-block;width:3px;height:3px;border-radius:50%;background:#B7BED0}
.voice-quick-add{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:38px;padding:0 14px;border:1px solid #DDE2EE;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;white-space:nowrap;transition:background .15s,border-color .15s,box-shadow .15s}
.voice-quick-add svg{color:#5146E5}
.voice-quick-add:hover{border-color:#C3BEF5;background:#F7F6FF;box-shadow:0 4px 12px rgba(81,70,229,.08)}
.voice-quick-add:focus-visible{outline:2px solid #5146E5;outline-offset:2px}

.voice-alert,.voice-notice{padding:10px 14px;border-radius:12px;margin:0 0 12px;font-size:14px;line-height:1.55}
.voice-alert{background:#FFF3EF;color:#9A3A2A;border:1px solid #F5DAD2}
.voice-alert button{float:right;border:0;background:transparent;padding:2px 4px;color:inherit;font-size:13px;font-weight:600;cursor:pointer}
.voice-notice{background:#ECF8F3;color:#1F6F58;border:1px solid #CFEBE0}

.voice-layout{display:grid;grid-template-columns:260px minmax(0,1fr);gap:20px;align-items:start;min-width:0}
.voice-main{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;min-width:0}

.voice-page .btn{min-height:40px;padding:0 16px;border:1px solid #DCE1EC;border-radius:10px;background:#fff;color:#2B3350;font-size:14px;font-weight:600;transition:background .15s,border-color .15s,box-shadow .15s,transform .15s}
.voice-page .btn:hover:not(:disabled){background:#F5F6FB;border-color:#C7CDDE}
.voice-page .btn.primary{background:#5146E5;border-color:#5146E5;color:#fff;box-shadow:0 4px 12px rgba(81,70,229,.2)}
.voice-page .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}
.voice-page .btn.primary:disabled{box-shadow:none}
.voice-page .btn:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.voice-page .voice-link{border:0;background:transparent;padding:2px 0;color:#5146E5;font-size:14px;font-weight:500;line-height:1.4;cursor:pointer}
.voice-page .voice-link:hover:not(:disabled){color:#3B30C7;text-decoration:underline}
.voice-page .voice-link:disabled{opacity:.48;cursor:not-allowed;text-decoration:none}
.voice-page .voice-link:focus-visible{outline:2px solid #5146E5;outline-offset:2px;border-radius:4px}
.voice-page .voice-link.select{font-weight:600}

/* 深墨蓝当前声音录音台 */
.voice-detail{position:relative;isolation:isolate;overflow:hidden;min-width:0;max-width:100%;padding:18px 22px 20px;border-radius:14px;background:#18213D;color:#EDF0FF;box-shadow:0 10px 28px rgba(24,33,61,.16);scroll-margin-top:16px}
.voice-detail::before{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;background:radial-gradient(120% 150% at 94% 0%,rgba(81,70,229,.28) 0%,rgba(81,70,229,0) 56%)}
.voice-console-deco{display:none;flex:0 1 190px;width:190px;height:48px;align-self:center;pointer-events:none;overflow:visible}
.voice-detail > *{position:relative;z-index:1}

.voice-console-head{display:flex;align-items:center;justify-content:space-between;gap:8px 12px;flex-wrap:wrap;min-width:0}
.voice-console-id{display:flex;align-items:center;gap:12px;flex:1 1 140px;min-width:0}
.voice-console-avatar{display:grid;place-items:center;width:44px;height:44px;border-radius:12px;flex:none;font-size:18px;font-weight:700;line-height:1;box-shadow:inset 0 0 0 1px rgba(255,255,255,.24)}
.voice-console-avatar.tone-0{background:#FCE7E3;color:#B0463C}
.voice-console-avatar.tone-1{background:#DFF2EA;color:#25755A}
.voice-console-avatar.tone-2{background:#E5EBFC;color:#3D54A8}
.voice-console-avatar.tone-3{background:#FBEFD8;color:#93661D}
.voice-console-avatar.tone-4{background:#EFE7FB;color:#6747A6}
.voice-console-avatar.tone-5{background:#E0F1F7;color:#256D86}
.voice-console-title{flex:1;min-width:0}
.voice-overline{display:block;margin:0 0 2px;font-size:12px;font-weight:600;letter-spacing:.05em;color:#A9AEFF}
.voice-title-row{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;min-width:0}
.voice-title-row h2{margin:0;font-size:21px;font-weight:650;line-height:1.3;letter-spacing:-.01em;color:#fff;min-width:0;overflow-wrap:anywhere}
.voice-detail .voice-link.voice-rename-trigger{padding:0;color:#B9BDFF;font-size:12px;font-weight:500;white-space:nowrap}
.voice-detail .voice-link.voice-rename-trigger:hover:not(:disabled){color:#fff;text-decoration:none}
.voice-console-meta{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin:3px 0 0;min-width:0;font-size:12px;line-height:1.4;color:#9EA9D6}
.voice-meta-id{min-width:0;max-width:min(260px,100%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;font-weight:500;color:#9EA9D6}
.voice-meta-ver{flex:none;padding:1px 7px;border-radius:999px;background:rgba(255,255,255,.09);color:#B4BDE5;font-size:12px;white-space:nowrap}
.voice-detail .voice-tag{display:inline-flex;align-items:center;gap:6px;align-self:flex-start;flex:none;padding:5px 10px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.3;white-space:nowrap;color:#FFD08C;background:rgba(255,196,107,.12);border:1px solid rgba(255,196,107,.24)}
.voice-detail .voice-tag i{display:inline-block;width:6px;height:6px;border-radius:50%;background:currentColor}
.voice-detail .voice-tag.ready{color:#7BE3C6;background:rgba(65,203,167,.14);border-color:rgba(95,211,178,.28)}

.voice-detail .voice-rename{display:flex;align-items:flex-end;flex-wrap:wrap;gap:8px;margin:4px 0 2px}
.voice-rename-label{display:flex;flex-direction:column;gap:5px;min-width:0;font-size:12px;font-weight:500;color:#D3D8F7}
.voice-rename-label input{width:min(260px,100%);min-width:0;min-height:36px;border:1px solid rgba(255,255,255,.22);border-radius:9px;padding:7px 10px;background:rgba(255,255,255,.1);color:#fff;font:inherit;font-size:14px;font-weight:400;box-sizing:border-box}
.voice-rename-label input:focus{outline:none;border-color:#9A93FF;box-shadow:0 0 0 3px rgba(154,147,255,.25)}
.voice-detail .btn{min-height:36px;padding:0 14px;border-color:rgba(255,255,255,.2);border-radius:9px;background:rgba(255,255,255,.08);color:#F2F4FF;font-size:13px}
.voice-detail .btn:hover:not(:disabled){background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.3)}
.voice-detail .btn.primary{background:#5146E5;border-color:#5146E5;color:#fff;box-shadow:0 4px 12px rgba(0,0,0,.24)}
.voice-detail .btn.primary:hover:not(:disabled){background:#4338D1;border-color:#4338D1}

.voice-detail .voice-subhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:14px 0 8px;min-width:0}
.voice-detail .voice-subhead h3{margin:0;font-size:14px;font-weight:600;color:#E6EAFF}
.voice-detail .voice-subhead span{font-size:13px;color:#A8B2DE;white-space:nowrap}
.voice-detail .voice-clips{display:flex;flex-direction:column;gap:8px;min-width:0}
.voice-detail .voice-clip{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;min-width:0;padding:9px 12px;border:1px solid rgba(255,255,255,.09);border-radius:12px;background:rgba(255,255,255,.055)}
.voice-detail .voice-clip.selected{border-color:rgba(95,211,178,.34);background:rgba(59,160,140,.13)}
.voice-clip-index{flex:none;font-size:12px;font-weight:600;letter-spacing:.04em;color:#A3AEDB;font-variant-numeric:tabular-nums}
.voice-clip-time{flex:none;margin-right:auto;font-size:14px;font-weight:600;letter-spacing:.01em;color:#F0F3FF;font-variant-numeric:tabular-nums;white-space:nowrap}
.voice-clip-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.voice-detail .voice-link.voice-play{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:36px;padding:0 12px;border:1px solid rgba(255,255,255,.15);border-radius:9px;background:rgba(255,255,255,.07);color:#EEF1FF;font-size:14px;font-weight:500;text-decoration:none;white-space:nowrap;transition:background .15s,border-color .15s,color .15s}
.voice-detail .voice-link.voice-play:hover:not(:disabled){border-color:rgba(129,122,255,.6);background:rgba(81,70,229,.3);color:#fff;text-decoration:none}
.voice-detail .voice-link.voice-play svg{color:#B7B4FF}
.voice-detail .voice-selected{display:inline-flex;align-items:center;gap:4px;padding:5px 9px;border-radius:999px;background:rgba(65,203,167,.16);color:#85E7CC;font-size:12px;font-weight:600;white-space:nowrap}
.voice-detail .voice-link.select{display:inline-flex;align-items:center;justify-content:center;min-height:36px;padding:0 14px;border:1px solid #5146E5;border-radius:9px;background:#5146E5;color:#fff;font-size:14px;font-weight:600;text-decoration:none;white-space:nowrap;box-shadow:0 4px 12px rgba(36,28,150,.35);transition:background .15s,border-color .15s}
.voice-detail .voice-link.select:hover:not(:disabled){border-color:#4338D1;background:#4338D1;color:#fff;text-decoration:none}
.voice-detail .voice-link.select:disabled{border-color:rgba(255,255,255,.12);background:rgba(255,255,255,.08);color:#B7C0E4;box-shadow:none}
.voice-detail .voice-link.voice-play:focus-visible,.voice-detail .voice-link.select:focus-visible,.voice-detail .btn:focus-visible{outline:2px solid #A6A0FF;outline-offset:2px}
.voice-clips-empty{margin:0;padding:8px 0;font-size:13px;color:#A8B2DE}
.voice-detail .voice-label.voice-name{margin:12px 0 0;max-width:300px;gap:6px;font-size:13px;font-weight:500;color:#D3D8F7}
.voice-detail .voice-name input{width:100%;min-width:0;min-height:38px;border:1px solid rgba(255,255,255,.22);border-radius:9px;padding:8px 11px;background:rgba(255,255,255,.1);color:#fff;font:inherit;font-size:14px;font-weight:400;box-sizing:border-box}
.voice-detail .voice-name input::placeholder{color:#A6AFD4}
.voice-detail .voice-name input:focus{outline:none;border-color:#9A93FF;box-shadow:0 0 0 3px rgba(154,147,255,.25)}
.voice-detail .voice-samples{display:flex;align-items:center;gap:6px 8px;flex-wrap:wrap;margin-top:12px;min-width:0}
.voice-detail .voice-samples h3{margin:0;font-size:12px;font-weight:600;letter-spacing:.04em;color:#A8B2DE;white-space:nowrap}
.voice-detail .voice-sample{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:32px;padding:0 11px;border:1px solid rgba(255,255,255,.14);border-radius:999px;background:rgba(255,255,255,.06);color:#E9ECFF;font-size:14px;font-weight:500;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.voice-detail .voice-sample:hover{border-color:rgba(138,131,255,.6);background:rgba(81,70,229,.24);color:#fff}
.voice-detail .voice-sample:focus-visible{outline:2px solid #A6A0FF;outline-offset:2px}
.voice-detail .voice-sample svg{color:#B7B4FF}
.voice-detail .voice-sample span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.voice-detail .voice-player{display:flex;align-items:center;gap:12px;min-width:0;margin-top:12px;padding:8px 12px;border:1px solid rgba(255,255,255,.1);border-radius:12px;background:rgba(255,255,255,.07);color:#DDE2FF;font-size:13px}
.voice-player-label{display:inline-flex;align-items:center;gap:6px;flex:none;min-width:0;max-width:100%;white-space:nowrap;color:inherit}
.voice-player-label>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.voice-detail .voice-player audio{flex:1;width:100%;min-width:0;height:36px;color-scheme:dark}

/* 白底编辑区 */
.voice-audition-shell{min-width:0;max-width:100%}
.voice-create{min-width:0;max-width:100%;padding:22px 24px;border:1px solid #E3E7F1;border-radius:14px;background:#fff;scroll-margin-top:16px}
.voice-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px;min-width:0}
.voice-section-head>div{min-width:0}
.voice-section-head h2{margin:0 0 4px;font-size:17px;font-weight:650;line-height:1.35;letter-spacing:-.01em;color:#18213D}
.voice-section-head p{margin:0;font-size:13px;line-height:1.55;color:#6B7387}
.voice-section-icon{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;flex:none;background:#F1F0FE;color:#5146E5}
.voice-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 14px;min-width:0}
.voice-label{display:flex;flex-direction:column;gap:6px;min-width:0;margin-bottom:12px;font-size:14px;font-weight:600;line-height:1.45;color:#2B3350}
.voice-label.wide{grid-column:1/-1}
.voice-label small{font-size:12px;font-weight:400;color:#7A8399}
.voice-label input,.voice-label textarea,.voice-label select{width:100%;min-width:0;max-width:100%;min-height:42px;padding:9px 12px;border:1px solid #D9DEEB;border-radius:10px;background:#fff;color:#1E2540;font:inherit;font-size:14px;font-weight:400;line-height:1.5;box-sizing:border-box;transition:border-color .15s,box-shadow .15s}
.voice-label input::placeholder,.voice-label textarea::placeholder{color:#8A92A6}
.voice-label input:focus,.voice-label textarea:focus,.voice-label select:focus{outline:none;border-color:#5146E5;box-shadow:0 0 0 3px rgba(81,70,229,.14)}
.voice-label input:disabled,.voice-label textarea:disabled,.voice-label select:disabled{background:#F5F6FA;color:#8A92A6}
.voice-label textarea{min-height:112px;resize:vertical;line-height:1.65}
.voice-label input[type=file]{padding:8px 10px;font-size:13px}
.voice-check{display:inline-flex;align-items:center;gap:8px;min-width:0;font-size:14px;line-height:1.5;color:#4A536A}
.voice-check input{width:16px;height:16px;min-height:16px;margin:0;flex:none;accent-color:#5146E5}
.voice-create-actions{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;margin-top:2px;min-width:0}
.voice-create-actions>span{min-width:0;overflow-wrap:anywhere}
.voice-hint{margin:0;font-size:13px;line-height:1.55;color:#6B7387}
p.voice-hint{margin:0 0 10px}
.voice-empty{font-size:14px;color:#7A8399}
.voice-create .voice-subhead{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:2px 0 8px;min-width:0}
.voice-create .voice-subhead h3{margin:0;font-size:14px;font-weight:600;color:#18213D}
.voice-cast-list{margin-top:14px;border-top:1px solid #EEF0F6}
.voice-cast-list div{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;padding:10px 0;border-bottom:1px solid #F1F3F8;font-size:14px;color:#303850}
.voice-cast-list div>span{min-width:0;overflow-wrap:anywhere}
.voice-cast-list small{font-size:12px;font-weight:400;color:#7A8399}
.voice-cast-list section{padding:0}
.voice-cast-list details{padding:2px 0 8px}
.voice-cast-list summary{padding:6px 0;font-size:13px;color:#5146E5;cursor:pointer}
.voice-cast-list details div{border-bottom-style:dashed;font-size:13px}
.voice-create .voice-player{display:flex;align-items:center;flex-wrap:wrap;gap:10px 12px;min-width:0;margin-top:14px;padding:10px 12px;border:1px solid #ECEEF5;border-radius:12px;background:#F6F7FB;color:#4A536A;font-size:13px}
.voice-create .voice-player audio{flex:1 1 220px;width:100%;min-width:0;height:36px}

@media(min-width:1100px){
  .voice-console-deco{display:block}
}
@media(max-width:860px){
  .voice-layout{grid-template-columns:minmax(0,1fr);gap:12px}
  .voice-main{gap:12px}
  .voice-heading{margin-bottom:12px}
  .voice-heading h1{font-size:24px}
  .voice-quick-add{min-height:36px;padding:0 12px;font-size:13px}
  .voice-detail{padding:16px}
  .voice-console-avatar{width:40px;height:40px;font-size:17px}
  .voice-title-row h2{font-size:19px}
  .voice-create{padding:20px}
}
@media(max-width:640px){
  .voice-kicker{display:none}
  .voice-quick-add{min-height:40px}
  .voice-create{padding:18px 16px}
  .voice-form-grid{grid-template-columns:minmax(0,1fr)}
  .voice-label.wide{grid-column:auto}
  .voice-label input,.voice-label textarea,.voice-label select{font-size:16px;min-height:44px;padding:10px 12px}
  .voice-label input[type=file]{font-size:13px}
  .voice-create-actions{align-items:stretch;flex-direction:column}
  .voice-create-actions .btn{width:100%}
  .voice-detail .voice-player{flex-direction:column;align-items:stretch;gap:8px}
  .voice-detail .voice-player audio{width:100%}
  .voice-detail .voice-clip{gap:6px 8px;padding:8px 10px}
  .voice-clip-index{display:none}
  .voice-clip-time{font-size:13px}
  .voice-clip-actions{gap:4px}
  .voice-detail .voice-link.voice-play{min-height:34px;padding:0 8px;gap:4px;font-size:13px}
  .voice-detail .voice-selected{gap:0;padding:3px 7px;font-size:12px}
  .voice-detail .voice-selected svg{display:none}
  .voice-detail .voice-link.select{min-height:34px;padding:0 10px;font-size:13px}
  .voice-page .btn{min-height:44px}
}
@media(max-width:420px){
  .voice-summary i{display:none}
  .voice-detail{padding:14px}
  .voice-summary{font-size:12px}
  .voice-quick-add{padding:0 11px}
}
@media(prefers-reduced-motion:reduce){
  .voice-quick-add,.voice-page .btn,.voice-detail .voice-link.voice-play,.voice-detail .voice-link.select,.voice-detail .voice-sample{transition:none}
}
</style>
