import {computed,effectScope,onBeforeUnmount,onMounted,shallowRef,watch,type ComputedRef,type Ref} from 'vue'
import {useWorkbench} from '../stores/workbench'
import type {Project} from './domain'
import {buildProjectCovers,type ProjectCover} from './project-cover'

export type CoverKind = 'default' | 'image' | 'video'
export type CoverFallback = ProjectCover['fallback']
export type CoverCandidate = ProjectCover['candidates'][number]

export const COVER_IMAGE_TIMEOUT_MS = 8000
export const COVER_VIDEO_TIMEOUT_MS = 15000
export const COVER_MAX_WIDTH = 640
export const COVER_VISIBILITY_MARGIN = '240px 0px'
const DEFAULT_FALLBACK: CoverFallback = {src: '/studio/blue.svg', hue: 0, mirror: false}

interface ResolvedMedia {kind: 'image' | 'video'; src: string; url: string}
interface AttemptJob {cancelled: boolean; cleanups: Array<() => void>}

type WorkbenchStore = ReturnType<typeof useWorkbench>
const storeIndexes = new WeakMap<object, ComputedRef<Map<string, ProjectCover>>>()

/** 每个工作区 store 共享一份 buildProjectCovers 索引 computed，避免逐卡全量计算。 */
export function useProjectCoverIndex(store: WorkbenchStore = useWorkbench()): ComputedRef<Map<string, ProjectCover>> {
  const cached = storeIndexes.get(store)
  if (cached) return cached
  // 独立 effectScope：索引不随某张卡片卸载而停止。
  const scope = effectScope(true)
  const index = scope.run(() => computed(() => buildProjectCovers(store.state.projects, store.state.assets)))
  if (!index) throw new Error('无法创建作品封面索引')
  storeIndexes.set(store, index)
  return index
}

/** 预加载图片候选并校验可解码尺寸；坏图、超时或取消均返回 false。 */
function probeImage(src: string, isCancelled: () => boolean, register: (cleanup: () => void) => void): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const image = new Image()
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      image.onload = null
      image.onerror = null
      resolve(ok)
    }
    const abort = () => {
      image.onload = null
      image.onerror = null
      image.removeAttribute('src')
    }
    register(() => {
      if (settled) return
      abort()
      finish(false)
    })
    image.onload = () => {
      if (isCancelled()) { finish(false); return }
      finish(image.naturalWidth > 0 && image.naturalHeight > 0)
    }
    image.onerror = () => finish(false)
    timer = setTimeout(() => { abort(); finish(false) }, COVER_IMAGE_TIMEOUT_MS)
    image.decoding = 'async'
    image.src = src
  })
}

/**
 * 离屏视频取帧：静音、playsInline、不播放，只等 loadeddata 后取时间 0 首帧，
 * 画入最多 640 宽的 canvas 并转成静态 JPEG data URL；结束、失败、超时或取消都会释放视频资源。
 */
function captureVideoFrame(src: string, isCancelled: () => boolean, register: (cleanup: () => void) => void): Promise<string | null> {
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    const release = () => {
      if (timer !== undefined) { clearTimeout(timer); timer = undefined }
      video.onloadeddata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load()
    }
    const finish = (frame: string | null) => {
      if (settled) return
      settled = true
      release()
      resolve(frame)
    }
    register(() => finish(null))
    video.onerror = () => finish(null)
    video.onloadeddata = () => {
      if (settled) return
      if (isCancelled()) { finish(null); return }
      try {
        const width = video.videoWidth
        const height = video.videoHeight
        if (width <= 0 || height <= 0) { finish(null); return }
        const ratio = Math.min(1, COVER_MAX_WIDTH / width)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(width * ratio))
        canvas.height = Math.max(1, Math.round(height * ratio))
        const context = canvas.getContext('2d')
        if (!context) { finish(null); return }
        context.drawImage(video, 0, 0, canvas.width, canvas.height)
        const frame = canvas.toDataURL('image/jpeg', 0.82)
        finish(frame.startsWith('data:image/') ? frame : null)
      } catch {
        finish(null)
      }
    }
    timer = setTimeout(() => finish(null), COVER_VIDEO_TIMEOUT_MS)
    // 赋值 src 会自动开始加载；不调用 play()，避免多余加载与播放。
    video.src = src
  })
}

export interface UseProjectCoverResult {
  coverKind: ComputedRef<CoverKind>
  coverSrc: ComputedRef<string>
  coverVars: ComputedRef<Record<string, string>>
}

/**
 * 单张卡片的封面解析：先展示默认封面，待卡片接近视口后按候选顺序尝试图片与视频首帧。
 * 作品切换、素材变化时重新评估；候选顺序与地址未变时保持当前画面，避免无关 store 变化重载闪烁。
 */
export function useProjectCover(project: () => Pick<Project, 'id'>, poster: Ref<HTMLElement | null>): UseProjectCoverResult {
  const index = useProjectCoverIndex()
  const projectId = computed(() => project().id)
  const fallback = computed<CoverFallback>(() => index.value.get(projectId.value)?.fallback ?? DEFAULT_FALLBACK)
  const candidates = computed<CoverCandidate[]>(() => index.value.get(projectId.value)?.candidates ?? [])
  const candidateKey = computed(() => candidates.value.map(item => `${item.kind}:${item.src}`).join('\n'))

  const media = shallowRef<ResolvedMedia | null>(null)
  let visible = false
  let observer: IntersectionObserver | null = null
  let waiters: Array<() => void> = []
  let activeJob: AttemptJob | null = null
  let runToken = 0
  let started = false

  const coverKind = computed<CoverKind>(() => media.value?.kind ?? 'default')
  const coverSrc = computed(() => media.value?.url ?? fallback.value.src)
  const coverVars = computed<Record<string, string>>(() => ({
    '--cover-hue': `${fallback.value.hue}deg`,
    '--cover-mirror': !media.value && fallback.value.mirror ? '-1' : '1',
  }))

  function cancelActive() {
    const job = activeJob
    activeJob = null
    if (!job) return
    job.cancelled = true
    for (const cleanup of job.cleanups.splice(0)) cleanup()
  }

  function markVisible() {
    if (visible) return
    visible = true
    observer?.disconnect()
    observer = null
    for (const wake of waiters.splice(0)) wake()
  }

  function waitForVisible(register: (cleanup: () => void) => void): Promise<boolean> {
    if (visible) return Promise.resolve(true)
    if (typeof IntersectionObserver === 'undefined' || !poster.value) {
      markVisible()
      return Promise.resolve(true)
    }
    if (!observer) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting || entry.intersectionRatio > 0)) markVisible()
      }, {rootMargin: COVER_VISIBILITY_MARGIN})
      observer.observe(poster.value)
    }
    return new Promise(resolve => {
      const wake = () => {
        const at = waiters.indexOf(wake)
        if (at >= 0) waiters.splice(at, 1)
        resolve(visible)
      }
      waiters.push(wake)
      register(() => {
        const at = waiters.indexOf(wake)
        if (at >= 0) waiters.splice(at, 1)
        resolve(false)
      })
    })
  }

  async function runAttempts() {
    cancelActive()
    const token = ++runToken
    const list = candidates.value.slice()
    const job: AttemptJob = {cancelled: false, cleanups: []}
    activeJob = job
    const isCancelled = () => job.cancelled || token !== runToken
    const register = (cleanup: () => void) => { job.cleanups.push(cleanup) }

    // 旧素材已不在候选列表时立即撤下，不继续展示过期封面。
    const current = media.value
    if (current && !list.some(item => item.kind === current.kind && item.src === current.src)) media.value = null
    if (!list.length) {
      activeJob = null
      return
    }

    for (const candidate of list) {
      // 图片与视频都在卡片接近视口后才加载，避免列表一次性请求所有作品素材。
      const canLoad = await waitForVisible(register)
      if (isCancelled() || !canLoad) return
      const shown = media.value
      // 当前已显示的可用素材仍在候选列表时直接沿用，不重复加载或抓帧。
      if (shown && shown.kind === candidate.kind && shown.src === candidate.src) {
        activeJob = null
        return
      }
      if (candidate.kind === 'image') {
        const ok = await probeImage(candidate.src, isCancelled, register)
        if (isCancelled()) return
        if (ok) {
          media.value = {kind: 'image', src: candidate.src, url: candidate.src}
          activeJob = null
          return
        }
      } else {
        const frame = await captureVideoFrame(candidate.src, isCancelled, register)
        if (isCancelled()) return
        if (frame) {
          media.value = {kind: 'video', src: candidate.src, url: frame}
          activeJob = null
          return
        }
      }
    }

    // 候选耗尽：回到默认封面。
    if (!isCancelled()) media.value = null
    activeJob = null
  }

  function dispose() {
    started = false
    runToken++
    cancelActive()
    observer?.disconnect()
    observer = null
    for (const wake of waiters.splice(0)) wake()
  }

  watch([projectId, candidateKey], ([nextId, nextKey], [prevId, prevKey]) => {
    if (!started) return
    if (nextId !== prevId) {
      cancelActive()
      media.value = null
      void runAttempts()
    } else if (nextKey !== prevKey) {
      void runAttempts()
    }
  })

  onMounted(() => {
    started = true
    void runAttempts()
  })
  onBeforeUnmount(dispose)

  return {coverKind, coverSrc, coverVars}
}
