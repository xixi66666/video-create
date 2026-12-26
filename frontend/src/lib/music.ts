import type {Asset} from './domain.ts'

export const MUSIC_MAX_PROMPT = 1000
export const MUSIC_MAX_LYRICS = 3000
export const MUSIC_MIN_DURATION = 10
export const MUSIC_MAX_DURATION = 180
export const MUSIC_POLL_INTERVAL_MS = 1500
export const MUSIC_POLL_MAX_DELAY_MS = 5000
export const MUSIC_FILE_REF_PATTERN = /^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/

export type MusicStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'

export interface MusicHealth {
  ready: boolean
  message: string
}

export interface MusicParameters {
  prompt: string
  lyrics: string
  instrumental: boolean
  duration: number
}

export interface MusicCreateRequest extends MusicParameters {
  projectId: string
}

export interface MusicJob {
  id: string
  projectId: string
  prompt: string
  duration: number
  instrumental: boolean
  status: MusicStatus
  message: string
  fileRef?: string
  sha256?: string
  size?: number
  type?: string
}

export interface MusicDraft {
  prompt: string
  lyrics: string
  instrumental: boolean
  duration: number | string
}

export interface MusicDraftInput {
  prompt?: unknown
  lyrics?: unknown
  instrumental?: unknown
  duration?: unknown
}

export type MusicRequestResult =
  | {ok: true; payload: MusicCreateRequest}
  | {ok: false; errors: string[]}

export const musicStatusNames: Record<MusicStatus, string> = {
  PENDING: '排队中',
  RUNNING: '生成中',
  SUCCEEDED: '已完成',
  FAILED: '生成失败',
}

// 503 可能发生在本机后端已创建任务记录之后（例如提交 Worker 失败），不能当成明确拒绝。
const DEFINITIVE_REJECTION_STATUSES = new Set([400, 401, 403, 404, 405, 409, 410, 413, 415, 422])

/** 明确拒绝的状态可告知用户未受理；超时、断线与 5xx（含 503）保守按受理未知处理。 */
export function isDefinitiveMusicRejection(status: number): boolean {
  return DEFINITIVE_REJECTION_STATUSES.has(status)
}

export function createEmptyMusicDraft(): MusicDraft {
  return {prompt: '', lyrics: '', instrumental: false, duration: 30}
}

export function cloneMusicDraft(draft: MusicDraft): MusicDraft {
  return {prompt: draft.prompt, lyrics: draft.lyrics, instrumental: draft.instrumental, duration: draft.duration}
}

/**
 * 切换作品时保存上一作品的页面内存草稿并恢复目标作品草稿。
 * 草稿包含歌词与纯音乐勾选状态，纯音乐提交时的空歌词由 buildMusicRequest 处理。
 */
export function swapMusicDraft(
  drafts: Map<string, MusicDraft>,
  previousProjectId: string,
  nextProjectId: string,
  current: MusicDraft,
): MusicDraft {
  if (previousProjectId) drafts.set(previousProjectId, cloneMusicDraft(current))
  if (nextProjectId) {
    const stored = drafts.get(nextProjectId)
    if (stored) return cloneMusicDraft(stored)
    if (!previousProjectId) {
      const kept = cloneMusicDraft(current)
      drafts.set(nextProjectId, cloneMusicDraft(kept))
      return kept
    }
    const blank = createEmptyMusicDraft()
    drafts.set(nextProjectId, cloneMusicDraft(blank))
    return blank
  }
  return previousProjectId ? createEmptyMusicDraft() : cloneMusicDraft(current)
}

/** 按接口合同校验并规范化生成参数；纯音乐始终提交空歌词。 */
export function buildMusicRequest(input: MusicDraftInput, projectIdInput: unknown): MusicRequestResult {
  const errors: string[] = []
  const projectId = typeof projectIdInput === 'string' ? projectIdInput.trim() : ''
  if (!projectId) errors.push('请先选择真实作品')

  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) errors.push('请填写风格提示')
  else if (prompt.length > MUSIC_MAX_PROMPT) {
    errors.push(`风格提示不能超过 ${MUSIC_MAX_PROMPT} 个字符（当前 ${prompt.length} 字）`)
  }

  if (typeof input.instrumental !== 'boolean') errors.push('请选择是否为纯音乐')
  const instrumental = input.instrumental === true

  const rawLyrics = typeof input.lyrics === 'string' ? input.lyrics.trim() : ''
  let lyrics = ''
  if (!instrumental) {
    if (!rawLyrics) errors.push('请填写歌词，或勾选纯音乐')
    else if (rawLyrics.length > MUSIC_MAX_LYRICS) {
      errors.push(`歌词不能超过 ${MUSIC_MAX_LYRICS} 个字符（当前 ${rawLyrics.length} 字）`)
    }
    lyrics = rawLyrics
  }

  const rawDuration = input.duration
  const duration = typeof rawDuration === 'number'
    ? rawDuration
    : typeof rawDuration === 'string' && rawDuration.trim() !== ''
      ? Number(rawDuration)
      : Number.NaN
  if (!Number.isInteger(duration) || duration < MUSIC_MIN_DURATION || duration > MUSIC_MAX_DURATION) {
    errors.push(`时长须为 ${MUSIC_MIN_DURATION}–${MUSIC_MAX_DURATION} 之间的整数秒`)
  }

  if (errors.length) return {ok: false, errors}
  return {
    ok: true,
    payload: {projectId, prompt, lyrics, instrumental, duration: duration as number},
  }
}

export function validMusicFileRef(ref: unknown): ref is string {
  return typeof ref === 'string' && MUSIC_FILE_REF_PATTERN.test(ref)
}

export function isActiveMusicJob(job: Pick<MusicJob, 'status'> | null | undefined): boolean {
  return job?.status === 'PENDING' || job?.status === 'RUNNING'
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** 由任务与原件派生稳定素材 ID，满足后端 [a-zA-Z0-9_-]{1,100}。 */
export function musicAssetId(job: Pick<MusicJob, 'id' | 'fileRef'>): string {
  const clean = String(job.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 74)
  const suffix = fnv1a(`${String(job.id ?? '')}|${String(job.fileRef ?? '')}`)
  return `music_${clean ? clean + '_' : ''}${suffix}`
}

function promptFileLabel(prompt: string): string {
  const cleaned = String(prompt ?? '')
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return Array.from(cleaned).slice(0, 28).join('') || '未命名'
}

export function musicDownloadName(job: Pick<MusicJob, 'id' | 'prompt'>): string {
  const idPart = String(job.id ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'track'
  return `音乐-${promptFileLabel(job.prompt)}-${idPart}.mp3`
}

/** 成功原件已在库中，仅生成绑定作品所需的素材记录，不重新上传字节。 */
export function buildMusicAsset(job: MusicJob, projectId: string): Asset {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('缺少作品编号')
  if (typeof job.id !== 'string' || !job.id.trim()) throw new Error('音乐任务编号无效')
  if (job.projectId !== projectId) throw new Error('音乐任务不属于当前作品')
  if (job.status !== 'SUCCEEDED') throw new Error('音乐任务尚未成功完成')
  if (!validMusicFileRef(job.fileRef)) throw new Error('音乐原件引用无效')
  if (typeof job.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(job.sha256)) {
    throw new Error('音乐原件缺少有效的 SHA-256')
  }
  if (typeof job.size !== 'number' || !Number.isInteger(job.size) || job.size <= 0) {
    throw new Error('音乐原件大小无效')
  }
  if (job.type !== undefined && job.type !== 'audio/mpeg') throw new Error('音乐原件类型不是 MP3')
  return {
    id: musicAssetId(job),
    name: musicDownloadName(job),
    type: 'audio/mpeg',
    size: job.size,
    source: `ACE-Step 1.5 音乐 · 任务 ${job.id}`,
    fileRef: job.fileRef,
    projectId,
    createdAt: new Date().toISOString(),
    sha256: job.sha256.toLowerCase(),
  }
}

/** 后端对原件 fileRef 全局去重；优先按原件匹配，再按派生 ID 匹配。 */
export function findExistingMusicAsset<T extends Pick<Asset, 'id' | 'fileRef' | 'projectId'>>(
  assets: T[],
  job: Pick<MusicJob, 'id' | 'fileRef'>,
): T | undefined {
  if (!validMusicFileRef(job.fileRef)) return undefined
  return assets.find(asset => asset.fileRef === job.fileRef) ?? assets.find(asset => asset.id === musicAssetId(job))
}

export function formatMusicDuration(seconds: number): string {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分钟`
}

export function formatMusicSize(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export class MusicApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'MusicApiError'
    this.status = status
  }
}

interface MusicRequestOptions {
  method?: 'GET' | 'POST'
  body?: unknown
  timeoutMs?: number
}

async function request<T>(path: string, options: MusicRequestOptions = {}): Promise<T> {
  const {method = 'GET', body, timeoutMs = 15000} = options
  let response: Response
  try {
    response = await fetch('/api/v1/music' + path, {
      method,
      headers: body === undefined ? undefined : {'Content-Type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new MusicApiError('音乐服务请求超时', 408)
    }
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new MusicApiError('音乐服务请求超时', 408)
    }
    throw new MusicApiError('无法连接音乐服务，请检查后端或网络', 0)
  }
  let result: unknown
  try {
    result = await response.json()
  } catch {
    throw new MusicApiError(
      response.ok ? '音乐服务返回了无法解析的响应' : `音乐服务请求失败（HTTP ${response.status}）`,
      response.ok ? 502 : response.status,
    )
  }
  if (!response.ok) {
    const message = result && typeof result === 'object' && typeof (result as Record<string, unknown>).message === 'string'
      ? String((result as Record<string, unknown>).message).trim()
      : ''
    throw new MusicApiError(message || `音乐服务请求失败（HTTP ${response.status}）`, response.status)
  }
  if (!result || typeof result !== 'object' || !('data' in result)) {
    throw new MusicApiError('音乐服务响应缺少 data', 502)
  }
  return (result as {data: T}).data
}

function validJob(value: unknown): value is MusicJob {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const job = value as Record<string, unknown>
  return typeof job.id === 'string' && typeof job.projectId === 'string' && typeof job.status === 'string'
}

export const musicApi = {
  health: async (): Promise<MusicHealth> => {
    const data = await request<unknown>('/health', {timeoutMs: 20000})
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new MusicApiError('音乐服务健康检查响应格式无效', 502)
    }
    const health = data as Record<string, unknown>
    if (typeof health.ready !== 'boolean' || typeof health.message !== 'string') {
      throw new MusicApiError('音乐服务健康检查响应格式无效', 502)
    }
    return {ready: health.ready, message: health.message}
  },
  jobs: async (projectId: string): Promise<MusicJob[]> => {
    const data = await request<unknown>('/jobs?' + new URLSearchParams({projectId}).toString())
    if (!Array.isArray(data)) throw new MusicApiError('音乐任务列表响应格式无效', 502)
    return data.filter(validJob)
  },
  job: async (projectId: string, id: string): Promise<MusicJob> => {
    const data = await request<unknown>(
      '/jobs/' + encodeURIComponent(id) + '?' + new URLSearchParams({projectId}).toString(),
    )
    if (!validJob(data)) throw new MusicApiError('音乐任务响应格式无效', 502)
    return data
  },
  create: async (payload: MusicCreateRequest): Promise<MusicJob> => {
    const data = await request<unknown>('/jobs', {method: 'POST', body: payload, timeoutMs: 30000})
    if (!validJob(data)) throw new MusicApiError('音乐生成任务响应格式无效', 502)
    return data
  },
}
