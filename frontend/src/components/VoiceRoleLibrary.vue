<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'

interface Role {
  id: string
  name: string
  version: string | null
  selected: number | null
  clips: { start: number; end: number }[]
  samples: { file: string; createdAt?: string }[]
}

const props = defineProps<{
  voices: Role[]
  selectedId: string
  loading: boolean
}>()

const emit = defineEmits<{
  select: [voice: Role]
  refresh: []
}>()

const query = ref('')
const mobileOpen = ref(false)
const isMobile = ref(typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 860px)').matches)
const highlightedIndex = ref(-1)
const searchInput = ref<HTMLInputElement | null>(null)
const switchButton = ref<HTMLButtonElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
let mobileQuery: MediaQueryList | null = null

const current = computed(() => props.voices.find(voice => voice.id === props.selectedId) ?? null)
const keyword = computed(() => query.value.trim().toLocaleLowerCase())
const filtered = computed(() => {
  const key = keyword.value
  if (!key) return props.voices
  return props.voices.filter(voice =>
    voice.name.toLocaleLowerCase().includes(key) || voice.id.toLocaleLowerCase().includes(key))
})
const hasQuery = computed(() => query.value.trim().length > 0)
const activeDescendant = computed(() => {
  const voice = filtered.value[highlightedIndex.value]
  return voice ? `voice-role-${voice.id}` : undefined
})

watch(keyword, () => { highlightedIndex.value = -1 })
watch(isMobile, value => { if (!value) mobileOpen.value = false })

function onMobileQueryChange(event: MediaQueryListEvent) {
  isMobile.value = event.matches
}

onMounted(() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
  mobileQuery = window.matchMedia('(max-width: 860px)')
  isMobile.value = mobileQuery.matches
  if (typeof mobileQuery.addEventListener === 'function') mobileQuery.addEventListener('change', onMobileQueryChange)
  else if (typeof mobileQuery.addListener === 'function') mobileQuery.addListener(onMobileQueryChange)
})

onBeforeUnmount(() => {
  if (!mobileQuery) return
  if (typeof mobileQuery.removeEventListener === 'function') mobileQuery.removeEventListener('change', onMobileQueryChange)
  else if (typeof mobileQuery.removeListener === 'function') mobileQuery.removeListener(onMobileQueryChange)
  mobileQuery = null
})

function toggleMobile() {
  mobileOpen.value = !mobileOpen.value
  if (mobileOpen.value) void nextTick(() => searchInput.value?.focus({ preventScroll: true }))
}

function closeMobile(restoreFocus = false) {
  if (!mobileOpen.value) return
  mobileOpen.value = false
  if (restoreFocus) void nextTick(() => switchButton.value?.focus({ preventScroll: true }))
}

function choose(voice: Role) {
  const wasOpen = mobileOpen.value
  highlightedIndex.value = -1
  mobileOpen.value = false
  emit('select', voice)
  if (wasOpen) void nextTick(() => switchButton.value?.focus({ preventScroll: true }))
}

function scrollHighlightedIntoView() {
  void nextTick(() => {
    const buttons = listEl.value?.querySelectorAll<HTMLElement>('.voice-role')
    buttons?.[highlightedIndex.value]?.scrollIntoView({ block: 'nearest' })
  })
}

function moveHighlight(step: number) {
  const count = filtered.value.length
  if (!count) { highlightedIndex.value = -1; return }
  const current = highlightedIndex.value
  if (current < 0) highlightedIndex.value = step > 0 ? 0 : count - 1
  else highlightedIndex.value = Math.max(0, Math.min(count - 1, current + step))
  scrollHighlightedIntoView()
}

function onSearchKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveHighlight(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveHighlight(-1)
    return
  }
  if (event.key === 'Enter' && filtered.value.length) {
    event.preventDefault()
    const index = highlightedIndex.value >= 0 && highlightedIndex.value < filtered.value.length ? highlightedIndex.value : 0
    choose(filtered.value[index])
  }
}

function clearQuery() {
  query.value = ''
  void nextTick(() => searchInput.value?.focus({ preventScroll: true }))
}

function tone(voice: Role | null) {
  const key = (voice?.id || voice?.name || '').trim()
  let hash = 0
  for (let index = 0; index < key.length; index++) hash = (hash * 31 + key.charCodeAt(index)) >>> 0
  return `tone-${hash % 6}`
}

function initial(voice: Role | null) {
  const name = (voice?.name || '').trim()
  if (!name) return '声'
  const first = Array.from(name)[0]
  return /[a-z]/.test(first) ? first.toUpperCase() : first
}
</script>

<template>
  <aside id="voice-role-library" :class="['voice-library', { open: mobileOpen }]">
    <button v-if="isMobile" ref="switchButton" type="button" class="voice-switcher" aria-label="切换声音角色" :aria-expanded="mobileOpen ? 'true' : 'false'" aria-controls="voice-role-library-panel" @click="toggleMobile">
      <span :class="['voice-switcher-avatar', tone(current)]" aria-hidden="true">{{ initial(current) }}</span>
      <span class="voice-switcher-copy">
        <small>{{ loading ? '正在读取角色库…' : current ? '当前声音角色' : '声音角色' }}</small>
        <strong>{{ current?.name || (loading ? '读取中' : voices.length ? '选择声音角色' : '暂无角色') }}</strong>
      </span>
      <span class="voice-switcher-action" aria-hidden="true">{{ mobileOpen ? '收起' : '切换' }}<Icon name="ChevronsUpDown" :size="15"/></span>
    </button>
    <div v-if="!isMobile || mobileOpen" id="voice-role-library-panel" class="voice-library-panel" @keydown.esc.stop="closeMobile(true)">
      <div class="voice-library-head">
        <h2>声音角色<span v-if="voices.length" class="voice-library-total">{{ voices.length }}</span></h2>
        <button type="button" class="voice-refresh" aria-label="刷新角色库" title="刷新角色库" @click="emit('refresh')"><Icon name="RotateCcw" :size="16"/></button>
      </div>
      <div class="voice-search">
        <Icon name="Search" :size="15"/>
        <input ref="searchInput" v-model="query" type="search" aria-label="搜索声音角色" placeholder="搜索角色名称或 ID" autocomplete="off" spellcheck="false" aria-controls="voice-role-list" :aria-activedescendant="activeDescendant" @keydown="onSearchKeydown">
        <button v-if="query" type="button" class="voice-search-clear" aria-label="清空角色搜索" title="清空搜索" @click="clearQuery"><Icon name="X" :size="14"/></button>
      </div>
      <p v-if="loading" class="voice-role-empty" role="status">正在读取角色库…</p>
      <p v-else-if="!voices.length" class="voice-role-empty">还没有声音角色，可在下方创建。</p>
      <template v-else-if="filtered.length">
        <div id="voice-role-list" ref="listEl" class="voice-role-list">
          <button v-for="(voice, index) in filtered" :id="'voice-role-' + voice.id" :key="voice.id" type="button" :data-role-id="voice.id" :title="voice.name + ' · ' + voice.id" :class="['voice-role', { active: voice.id === selectedId, highlighted: index === highlightedIndex }]" :aria-pressed="voice.id === selectedId ? 'true' : 'false'" @click="choose(voice)">
            <span :class="['voice-role-mark', tone(voice)]" aria-hidden="true">{{ initial(voice) }}</span>
            <span class="voice-role-copy">
              <strong>{{ voice.name }}</strong>
              <small class="sr-only">{{ voice.id }}，{{ voice.selected ? '已定档' : '待选段' }}</small>
            </span>
            <span class="voice-role-status" aria-hidden="true">
              <span v-if="voice.id === selectedId" class="voice-role-check"><Icon name="Check" :size="13"/></span>
              <span v-else :class="['voice-role-dot', { ready: !!voice.selected }]"></span>
            </span>
          </button>
        </div>
      </template>
      <div v-else class="voice-role-empty" role="status">
        <p>没有匹配的角色</p>
        <button v-if="hasQuery" type="button" class="voice-search-reset" @click="clearQuery">清空搜索</button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.voice-library{background:#fff;border:1px solid #E3E7F1;border-radius:14px;padding:14px;min-width:0;max-width:100%;position:sticky;top:16px;display:flex;flex-direction:column;max-height:calc(100vh - 32px);box-sizing:border-box;box-shadow:0 1px 2px rgba(24,33,61,.03)}
.voice-switcher{display:none}
.voice-library-panel{display:flex;flex-direction:column;min-height:0;flex:1;min-width:0}
.voice-library-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px 10px;min-width:0}
.voice-library-head h2{display:flex;align-items:center;gap:7px;margin:0;font-size:16px;font-weight:650;letter-spacing:-.01em;color:#18213D;line-height:1.35}
.voice-library-total{display:inline-flex;align-items:center;justify-content:center;min-width:22px;padding:1px 6px;border-radius:999px;background:#F0F1F7;color:#6B7387;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums}
.voice-refresh{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border:0;border-radius:9px;background:transparent;color:#6B7387;cursor:pointer;flex:none;transition:background .15s,color .15s}
.voice-refresh:hover{background:#F1F2FA;color:#5146E5}
.voice-refresh:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
.voice-search{display:flex;align-items:center;gap:7px;min-width:0;height:38px;padding:0 9px 0 11px;border-radius:10px;border:1px solid #E7EAF3;background:#F5F6FA;color:#858DA1;transition:border-color .15s,background .15s,box-shadow .15s}
.voice-search:focus-within{border-color:#5146E5;background:#fff;box-shadow:0 0 0 3px rgba(81,70,229,.13);color:#5146E5}
.voice-search input{flex:1;min-width:0;width:100%;height:34px;min-height:34px;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:#1E2540;font:inherit;font-size:14px;line-height:1.4;outline:none;box-shadow:none;-webkit-appearance:none;appearance:none}
.voice-search input:focus{outline:none;border-color:transparent;box-shadow:none}
.voice-search input::placeholder{color:#858DA1}
.voice-search input::-webkit-search-cancel-button,.voice-search input::-webkit-search-decoration{-webkit-appearance:none;appearance:none}
.voice-search-clear{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:7px;background:transparent;color:#7A8399;cursor:pointer;flex:none}
.voice-search-clear:hover{background:#E9ECF5;color:#2B3350}
.voice-search-clear:focus-visible{outline:2px solid #5146E5;outline-offset:1px}
.voice-role-list{display:flex;flex-direction:column;gap:4px;margin:8px -2px 0;padding:2px;overflow:auto;min-height:0;flex:1;scrollbar-width:thin}
.voice-role{position:relative;display:flex;align-items:center;gap:9px;width:100%;min-width:0;max-width:100%;min-height:52px;padding:8px 10px;box-sizing:border-box;border:1px solid transparent;border-radius:11px;background:transparent;color:#2B3350;text-align:left;cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.voice-role:hover{background:#F7F8FC;border-color:#ECEEF5}
.voice-role.highlighted{background:#F7F6FF;border-color:#D5D1FB}
.voice-role.active{background:#F1F0FE;border-color:#D5D1FB;box-shadow:0 2px 10px rgba(81,70,229,.09)}
.voice-role:focus-visible{outline:2px solid #5146E5;outline-offset:1px}
.voice-role-mark{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;flex:none;font-size:16px;font-weight:700;line-height:1}
.voice-role.active .voice-role-mark{box-shadow:0 0 0 2px #fff,0 0 0 3.5px rgba(81,70,229,.5)}
.voice-role-copy{display:flex;flex:1;min-width:0;overflow:hidden;flex-direction:column;gap:2px}
.voice-role-copy strong{font-size:14px;font-weight:600;line-height:1.4;color:#232B45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.voice-role.active .voice-role-copy strong{color:#1C2260;font-weight:650}
.voice-role-status{display:grid;place-items:center;flex:none;width:20px;height:20px;margin-left:auto}
.voice-role-dot{display:block;width:7px;height:7px;border-radius:50%;border:1.5px solid #C3CADA;background:transparent;box-sizing:border-box}
.voice-role-dot.ready{border-color:#23A583;background:#23A583;box-shadow:0 0 0 3px rgba(35,165,131,.13)}
.voice-role-check{display:grid;place-items:center;width:20px;height:20px;border-radius:50%;background:#5146E5;color:#fff;box-shadow:0 2px 6px rgba(81,70,229,.3)}
.voice-role-empty{margin:10px 4px 2px;font-size:14px;line-height:1.6;color:#7A8399;min-width:0}
.voice-role-empty p{margin:0 0 6px}
.voice-search-reset{border:0;background:transparent;padding:0;color:#5146E5;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.voice-search-reset:hover{text-decoration:underline}
.voice-search-reset:focus-visible{outline:2px solid #5146E5;outline-offset:2px;border-radius:4px}
.tone-0{background:#FCE7E3;color:#B0463C}
.tone-1{background:#DFF2EA;color:#25755A}
.tone-2{background:#E5EBFC;color:#3D54A8}
.tone-3{background:#FBEFD8;color:#93661D}
.tone-4{background:#EFE7FB;color:#6747A6}
.tone-5{background:#E0F1F7;color:#256D86}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);clip-path:inset(50%);white-space:nowrap;border:0}
@media(max-width:860px){
  .voice-library{position:static;max-height:none;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;overflow:visible}
  .voice-library.open{padding:12px;background:#fff;border:1px solid #E3E7F1;border-radius:14px;box-shadow:0 4px 16px rgba(24,33,61,.05)}
  .voice-switcher{display:flex;align-items:center;gap:10px;width:100%;min-width:0;min-height:56px;padding:8px 12px;box-sizing:border-box;border:1px solid #E3E7F1;border-radius:14px;background:#fff;color:#18213D;text-align:left;cursor:pointer;box-shadow:0 4px 14px rgba(24,33,61,.05);transition:border-color .15s,box-shadow .15s}
  .voice-switcher:hover{border-color:#CFCAF7}
  .voice-switcher:focus-visible{outline:2px solid #5146E5;outline-offset:2px}
  .voice-library.open .voice-switcher{min-height:0;padding:0 0 12px;border:0;border-radius:0;background:transparent;box-shadow:none;border-bottom:1px solid #EEF0F6}
  .voice-switcher-avatar{display:grid;place-items:center;width:36px;height:36px;border-radius:10px;flex:none;font-size:16px;font-weight:700;line-height:1}
  .voice-switcher-copy{display:flex;flex:1;min-width:0;flex-direction:column;gap:1px;overflow:hidden}
  .voice-switcher-copy small{font-size:12px;line-height:1.3;color:#7A8399}
  .voice-switcher-copy strong{font-size:15px;font-weight:650;line-height:1.35;color:#18213D;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .voice-switcher-action{display:inline-flex;align-items:center;gap:3px;flex:none;font-size:12px;font-weight:500;color:#6B7387;white-space:nowrap}
  .voice-library.open .voice-switcher-action{color:#5146E5}
  .voice-library-panel{display:none;margin-top:12px}
  .voice-library.open .voice-library-panel{display:flex}
  .voice-role-list{max-height:min(320px,50vh)}
  .voice-role{min-height:56px}
}
@media(max-width:420px){
  .voice-switcher{padding:8px 10px;gap:8px}
  .voice-switcher-action{font-size:12px}
  .voice-library.open{padding:10px}
}
@media(prefers-reduced-motion:reduce){
  .voice-search,.voice-role,.voice-switcher{transition:none}
}
</style>
