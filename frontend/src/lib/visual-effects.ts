export type VisualEffectKind = 'FLUX_KLEIN' | 'TRACK_REDRAW'
export type EffectRegion =
  | { type: 'BOX'; x: number; y: number; width: number; height: number }
  | { type: 'POINT'; x: number; y: number }

export interface VisualEffectsItem {
  id: string
  name: string
  kind: VisualEffectKind
  workflow: string
  enabled: boolean
  configured?: boolean
  ready: boolean
  message: string
  missingNodes?: string[]
  missingWeights?: string[]
  invalidParams?: string[]
}

export interface VisualEffectsReadiness {
  online: boolean
  message: string
  fps: number
  frameOptions: number[]
  maxMediaBytes: number
  items: VisualEffectsItem[]
}

export interface VisualEffectResult {
  assetId: string
  fileRef: string
  sha256: string
  size: number
  mediaType: string
  imageWidth?: number
  imageHeight?: number
  width?: number
  height?: number
  frames?: number
  fps?: number
  durationMs?: number
}

export interface VisualEffectJob {
  id: string
  projectId: string
  kind: VisualEffectKind
  state: string
  promptId?: string
  createdAt: string
  updatedAt?: string
  message?: string
  seed: number
  prompt?: string
  view?: string
  target?: string
  region?: EffectRegion
  batchId?: string
  width?: number
  height?: number
  frames?: number
  fps?: number
  strength?: number
  startPercent?: number
  endPercent?: number
  registeredBatchId?: string
  batchMessage?: string
  result?: VisualEffectResult
}

export interface AssetOrCandidateRef {
  assetId?: string
  candidateId?: string
}

export class VisualEffectsApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function visualEffectsApi<T>(path = '', body?: object): Promise<T> {
  const response = await fetch('/api/v1/visual-effects' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  const result = await response.json()
  if (!response.ok) throw new VisualEffectsApiError(result.message ?? '视觉特效请求失败', response.status)
  return result.data
}

export const visualEffectViews: Record<string, string> = {
  FRONT: '正面',
  SIDE: '侧面',
  BACK: '背面',
  THREE_QUARTER: '四分之三侧面',
}

export const visualEffectStateNames: Record<string, string> = {
  QUEUED: '等待投递',
  SUBMITTING: '正在提交',
  RUNNING: '生成中',
  COLLECTING: '正在回收素材',
  UNKNOWN: '结果未知 · 等待对账',
  FAILED: '生成失败',
  SUCCEEDED: '候选已生成',
}

export const activeVisualEffectStates = ['QUEUED', 'SUBMITTING', 'RUNNING', 'COLLECTING', 'UNKNOWN']

export function safeEffectFileRef(ref: string | undefined) {
  return !!ref && /^\/api\/v1\/files\/[a-zA-Z0-9_-]{1,64}$/.test(ref)
}

export function parseRefToken(token: string): AssetOrCandidateRef {
  if (token.startsWith('asset:')) return { assetId: token.slice(6) }
  if (token.startsWith('candidate:')) return { candidateId: token.slice(10) }
  throw new Error('请选择本作品素材或候选')
}

export function normalizeSeed(value: unknown) {
  const raw = typeof value === 'string' ? value.trim() : String(value ?? '')
  if (!/^[0-9]{1,16}$/.test(raw)) throw new Error('随机种子必须为 0 至 9007199254740991 的整数')
  const seed = Number(raw)
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 9007199254740991) throw new Error('随机种子必须为 0 至 9007199254740991 的整数')
  return seed
}

export function buildFluxEffectRequest(input: {
  id: string; projectId: string; prompt: string; view: string; seed: unknown
  references: AssetOrCandidateRef[]; batchId?: string
}) {
  const prompt = input.prompt.trim()
  if (!prompt || prompt.length > 4000) throw new Error('请填写 1 至 4000 字的角色描述')
  if (!visualEffectViews[input.view]) throw new Error('请选择角色视图')
  if (!input.references.length || input.references.length > 4) throw new Error('请选择 1 至 4 张本作品图片作为多参考')
  const seed = normalizeSeed(input.seed)
  return {
    id: input.id,
    projectId: input.projectId,
    kind: 'FLUX_KLEIN' as const,
    prompt,
    view: input.view,
    seed,
    references: input.references,
    ...(input.batchId ? { batchId: input.batchId } : {}),
  }
}

export function buildTrackEffectRequest(input: {
  id: string; projectId: string; source: AssetOrCandidateRef; target: string; prompt: string
  region: EffectRegion; seed: unknown; batchId?: string; strength?: number
}) {
  const target = input.target.trim()
  if (!target || target.length > 200) throw new Error('请填写 1 至 200 字的跟踪目标描述')
  const prompt = input.prompt.trim()
  if (!prompt || prompt.length > 10000) throw new Error('请填写 1 至 10000 字的局部重绘描述')
  const seed = normalizeSeed(input.seed)
  const region = input.region
  const int = (value: unknown, label: string, min: number, max: number) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label}须为 ${min} 至 ${max} 的整数`)
    return value
  }
  const normalizedRegion: EffectRegion = region.type === 'BOX'
    ? { type: 'BOX', x: int(region.x, '框选 x', 0, 4096), y: int(region.y, '框选 y', 0, 4096), width: int(region.width, '框选宽度', 1, 4096), height: int(region.height, '框选高度', 1, 4096) }
    : { type: 'POINT', x: int(region.x, '点选 x', 0, 4096), y: int(region.y, '点选 y', 0, 4096) }
  const strength = input.strength === undefined ? 1 : Number(input.strength)
  if (!Number.isFinite(strength) || strength < 0.01 || strength > 10) throw new Error('重绘强度须为 0.01 至 10 的数值')
  return {
    id: input.id,
    projectId: input.projectId,
    kind: 'TRACK_REDRAW' as const,
    source: input.source,
    target,
    prompt,
    region: normalizedRegion,
    seed,
    strength,
    ...(input.batchId ? { batchId: input.batchId } : {}),
  }
}
