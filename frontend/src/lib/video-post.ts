export interface VideoPostFeatureStatus {
  name?: string
  available: boolean
  modelOptions?: string[]
  selectedModel?: string
  message: string
}

export interface VideoPostToolStatus {
  name: string
  enabled: boolean
  available: boolean
  message: string
  executable?: string
  version?: string
  features?: string
  note?: string
  processor?: string
  model?: string
  modelOptions?: string[]
  selectedModel?: string
  executionProvider?: string
  requiresRealTest?: boolean
  realesrgan?: VideoPostFeatureStatus
  rife?: VideoPostFeatureStatus
}

export interface VideoPostReadiness {
  ffmpeg: VideoPostToolStatus
  ffprobe: VideoPostToolStatus
  video2x: VideoPostToolStatus
  facefusion: VideoPostToolStatus
  defaultFps: number
  maxOutputBytes: number
  maxConcurrent: number
  renderTimeoutSeconds: number
  toolTimeoutSeconds: number
  rules?: Record<string, unknown>
}

export interface VideoPostSegment {
  placementId: string
  shotId: string
  title: string
  assetId: string
  fileRef: string
  sha256: string
  targetStartMs: number
  targetEndMs: number
  sourceInMs: number
  sourceOutMs: number
  measuredDurationMs: number
  width: number
  height: number
  fps: number
  sourceHasAudio: boolean
}

export interface VideoPostTimeline {
  sourceNode: string
  totalDurationMs: number
  valid: boolean
  segments: VideoPostSegment[]
  errors: string[]
}

export interface VideoPostAudioAsset {
  id: string
  name: string
  source: string
  type: string
  sha256: string
  size: number
  durationMs?: number
  durationError?: string
  mimoHint: boolean
}

export interface VideoPostPlan {
  timeline: VideoPostTimeline
  audioAssets: VideoPostAudioAsset[]
  defaults: { orientation: string; fps: number; audioMode: string }
  workspaceVersion: number
}

export interface VideoPostJobRequest {
  projectId: string
  motionConfirmed: boolean
  orientation: 'PORTRAIT' | 'LANDSCAPE'
  fps: 24 | 48
  enhance: { realesrgan: boolean; rife: boolean; facefusion: boolean; facefusionConfirmed: boolean }
  audio: { mode: 'SILENT' | 'MIMO'; silentReason: string; tracks: { assetId: string; sha256: string; targetStartMs: number }[] }
}

export interface VideoPostJobResult {
  fileRef: string
  assetId: string
  sha256: string
  size: number
  durationMs: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  audioMode: string
  sourceNode: string
  tools: string
}

export interface VideoPostJob {
  id: string
  projectId: string
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED' | string
  message: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
  failedAt?: string
  interruptedAt?: string
  sourceNode?: string
  totalDurationMs?: number
  request: VideoPostJobRequest
  timeline?: VideoPostTimeline
  tools?: { realesrgan: boolean; rife: boolean; facefusion: boolean; facefusionRequiresRealTest?: boolean }
  result?: VideoPostJobResult
  fileRef?: string
  assetId?: string
  sha256?: string
  size?: number
  durationMs?: number
  width?: number
  height?: number
  fps?: number
  silent?: boolean
  snapshotKey?: string
}

export interface VideoPostForm {
  orientation: 'PORTRAIT' | 'LANDSCAPE'
  motionConfirmed: boolean
  audioMode: 'MIMO' | 'SILENT'
  silentReason: string
  tracks: { assetId: string; targetStartMs: number }[]
  realesrgan: boolean
  rife: boolean
  facefusion: boolean
  facefusionConfirmed: boolean
}

export interface VideoPostCreateContext {
  id: string
  projectId: string
  expectedVersion: number
}

export interface VideoPostPayload {
  id: string
  projectId: string
  expectedVersion: number
  motionConfirmed: boolean
  orientation: 'PORTRAIT' | 'LANDSCAPE'
  fps: 24 | 48
  enhance: { realesrgan: boolean; rife: boolean; facefusion: boolean; facefusionConfirmed: boolean }
  audio: VideoPostJobRequest['audio']
}

export function newVideoPostJobId(): string {
  return 'vpost_' + globalThis.crypto.randomUUID()
}

export function emptyVideoPostForm(): VideoPostForm {
  return {
    orientation: 'PORTRAIT',
    motionConfirmed: false,
    audioMode: 'MIMO',
    silentReason: '',
    tracks: [],
    realesrgan: false,
    rife: false,
    facefusion: false,
    facefusionConfirmed: false,
  }
}

export function validFileRef(ref: string | undefined): boolean {
  return !!ref && /^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/.test(ref)
}

export function buildVideoPostPayload(
  form: VideoPostForm,
  plan: VideoPostPlan | undefined,
  readiness: VideoPostReadiness | undefined,
  context: VideoPostCreateContext,
): { ok: boolean; errors: string[]; payload?: VideoPostPayload } {
  const errors: string[] = []
  if (!plan) errors.push('剪辑采用表尚未加载')
  if (plan && !plan.timeline.valid) {
    errors.push(plan.timeline.errors[0] ?? '剪辑交接未通过校验')
  }
  if (!form.motionConfirmed) errors.push('请先人工确认所选动态 V1 镜头均有可见运动')
  if (!['PORTRAIT', 'LANDSCAPE'].includes(form.orientation)) errors.push('请选择竖屏或横屏')
  const video2xOn = !!readiness?.video2x.enabled && !!readiness.video2x.available
  const realesrganReady = !!readiness?.video2x.enabled && (readiness.video2x.realesrgan?.available ?? video2xOn)
  const rifeReady = !!readiness?.video2x.enabled && (readiness.video2x.rife?.available ?? video2xOn)
  if (form.realesrgan && !realesrganReady) {
    errors.push(readiness?.video2x.realesrgan?.message ?? readiness?.video2x.message ?? 'Video2X Real-ESRGAN 不可用')
  }
  if (form.rife && !rifeReady) {
    errors.push(readiness?.video2x.rife?.message ?? readiness?.video2x.message ?? 'Video2X RIFE 不可用')
  }
  const totalMs = plan?.timeline.totalDurationMs ?? 0
  let audio: VideoPostJobRequest['audio']
  if (form.audioMode === 'SILENT') {
    const reason = form.silentReason.trim()
    if (!reason) errors.push('零对白无声合成必须填写明确原因')
    if (form.tracks.length) errors.push('无声模式不能同时选择配音音轨')
    audio = { mode: 'SILENT', silentReason: reason, tracks: [] }
  } else if (form.audioMode === 'MIMO') {
    if (!form.tracks.length) errors.push('请选择至少一条作品 MiMo 音轨')
    const tracks: VideoPostJobRequest['audio']['tracks'] = []
    const seen = new Set<string>()
    for (const selected of form.tracks) {
      const option = plan?.audioAssets.find((item) => item.id === selected.assetId)
      if (!option) {
        errors.push('所选音轨不属于当前作品或已失效')
        continue
      }
      if (seen.has(option.id)) {
        errors.push('同一条音轨不要重复添加：' + option.name)
        continue
      }
      seen.add(option.id)
      if (!option.mimoHint) errors.push('只能选择项目 MiMo 配音原轨：' + option.name)
      if (!/^[a-f0-9]{64}$/.test(option.sha256)) errors.push('音轨原件缺少有效哈希：' + option.name)
      if (option.durationError) errors.push(option.name + '：' + option.durationError)
      if (option.durationMs === undefined) {
        errors.push(option.name + ' 未测得有效时长')
        continue
      }
      if (!Number.isSafeInteger(selected.targetStartMs) || selected.targetStartMs < 0) {
        errors.push(option.name + ' 的定位毫秒必须为非负整数')
        continue
      }
      if (selected.targetStartMs + option.durationMs > totalMs) {
        errors.push(option.name + ' 在当前定位下会超出成片结束时间并裁掉台词')
      }
      tracks.push({ assetId: option.id, sha256: option.sha256, targetStartMs: selected.targetStartMs })
    }
    audio = { mode: 'MIMO', silentReason: '', tracks }
  } else {
    errors.push('配音模式无效')
    audio = { mode: 'MIMO', silentReason: '', tracks: [] }
  }
  const segmentCount = plan?.timeline.segments.length ?? 0
  if (form.facefusion) {
    if (!readiness?.facefusion.enabled || !readiness.facefusion.available) {
      errors.push(readiness?.facefusion.message ?? 'FaceFusion 口型修正不可用')
    }
    if (!form.facefusionConfirmed) errors.push('FaceFusion 口型修正需确认片段为单人已审核并接受实测')
    if (segmentCount !== 1) errors.push('FaceFusion 只允许单人已审核的单片段（当前镜头片段数为 ' + segmentCount + '）')
    if (form.audioMode !== 'MIMO' || form.tracks.length !== 1 || form.tracks[0].targetStartMs !== 0) {
      errors.push('FaceFusion 必须搭配一条从 0ms 开始的 MiMo 对白音轨')
    }
  }
  if (errors.length) return { ok: false, errors }
  return {
    ok: true,
    errors: [],
    payload: {
      id: context.id,
      projectId: context.projectId,
      expectedVersion: context.expectedVersion,
      motionConfirmed: true,
      orientation: form.orientation,
      fps: form.rife ? 48 : 24,
      enhance: {
        realesrgan: form.realesrgan,
        rife: form.rife,
        facefusion: form.facefusion,
        facefusionConfirmed: form.facefusionConfirmed,
      },
      audio,
    },
  }
}

export class VideoPostApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'VideoPostApiError'
    this.status = status
  }
}

async function call<T>(path: string, body?: object, timeoutMs = 12000): Promise<T> {
  const response = await fetch('/api/v1/video-post' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const result = await response.json().catch(() => ({ message: '视频后期服务响应无法解析' }))
  if (!response.ok) throw new VideoPostApiError(result.message ?? '视频后期请求失败', response.status)
  return result.data
}

export const videoPostApi = {
  readiness: () => call<VideoPostReadiness>('/readiness'),
  plan: (projectId: string) => call<VideoPostPlan>('/plan?' + new URLSearchParams({ projectId }), undefined, 60000),
  jobs: (projectId: string) => call<VideoPostJob[]>('/jobs?' + new URLSearchParams({ projectId })),
  create: (payload: VideoPostPayload) => call<VideoPostJob>('/jobs', payload, 30000),
}
