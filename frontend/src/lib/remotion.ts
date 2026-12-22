export type RemotionParamType = 'text' | 'number' | 'enum' | 'boolean'

export interface RemotionParam {
  key: string
  label: string
  type: RemotionParamType
  required: boolean
  default: string | number | boolean
  maxLength?: number
  multiline?: boolean
  min?: number
  max?: number
  options?: string[]
}

export interface RemotionTemplate {
  id: string
  name: string
  description: string
  revision: string
  compositionId: string
  width: number
  height: number
  fps: number
  durationInFrames: number
  durationMs?: number
  params: RemotionParam[]
}

export interface RemotionReadiness {
  enabled: boolean
  available: boolean
  message: string
  nodeVersion?: string
  remotionVersion?: string
  ffprobeAvailable?: boolean
  templates: RemotionTemplate[]
  missing?: string[]
  maxOutputBytes?: number
  timeoutSeconds?: number
  rules?: Record<string, unknown>
}

export type RemotionNodeId = 'N33' | 'N34'
export type RemotionParamValues = Record<string, string | number | boolean>

export interface RemotionJobRequest {
  projectId: string
  nodeId: RemotionNodeId
  templateId: string
  templateRevision: string
  params: Record<string, string | number | boolean>
}

export interface RemotionJobResult {
  fileRef: string
  assetId: string
  sha256: string
  size: number
  durationMs: number
  width: number
  height: number
  fps: number
  nodeId: RemotionNodeId
  templateId: string
  revision: string
  compositionId: string
}

export interface RemotionJob {
  id: string
  projectId: string
  nodeId: RemotionNodeId
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED' | string
  message: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  completedAt?: string
  failedAt?: string
  interruptedAt?: string
  template?: Omit<RemotionTemplate, 'params'>
  request?: RemotionJobRequest
  result?: RemotionJobResult
  fileRef?: string
  assetId?: string
  sha256?: string
  size?: number
  durationMs?: number
  width?: number
  height?: number
  fps?: number
}

export interface RemotionCreateContext {
  id: string
  projectId: string
  nodeId: RemotionNodeId
  expectedVersion: number
}

export interface RemotionPayload extends RemotionJobRequest {
  id: string
  expectedVersion: number
}

export function newRemotionJobId(): string {
  return 'rem_' + globalThis.crypto.randomUUID()
}

export function defaultRemotionParams(template: RemotionTemplate | undefined): RemotionParamValues {
  const values: RemotionParamValues = {}
  if (!template) return values
  for (const param of template.params) values[param.key] = param.default
  return values
}

export function validRemotionFileRef(ref: string | undefined): boolean {
  return !!ref && /^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/.test(ref)
}

export function buildRemotionPayload(
  template: RemotionTemplate | undefined,
  values: RemotionParamValues,
  context: RemotionCreateContext,
): { ok: boolean; errors: string[]; payload?: RemotionPayload } {
  const errors: string[] = []
  if (!template) errors.push('请选择可用的 Remotion 模板')
  if (!['N33', 'N34'].includes(context.nodeId)) errors.push('Remotion 模板渲染只用于 N33 制作字幕或 N34 制作说明画面')
  if (!Number.isSafeInteger(context.expectedVersion) || context.expectedVersion < 0) errors.push('工作区版本无效，请刷新后重试')
  const params: Record<string, string | number | boolean> = {}
  if (template) {
    for (const param of template.params) {
      const raw = values[param.key] ?? param.default
      if (param.type === 'text') {
        if (typeof raw !== 'string') {
          errors.push(`${param.label}须为文本`)
          continue
        }
        const text = raw.trim()
        if (!text && param.required) errors.push(`${param.label}不能为空`)
        if (text.length > (param.maxLength ?? 200)) errors.push(`${param.label}不能超过 ${param.maxLength ?? 200} 个字符`)
        if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text) || (!param.multiline && text.includes('\n'))) {
          errors.push(`${param.label}包含不允许的换行或控制字符`)
        }
        params[param.key] = text
      } else if (param.type === 'number') {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          errors.push(`${param.label}须为数字`)
          continue
        }
        if (param.min !== undefined && raw < param.min) errors.push(`${param.label}不能小于 ${param.min}`)
        if (param.max !== undefined && raw > param.max) errors.push(`${param.label}不能大于 ${param.max}`)
        params[param.key] = raw
      } else if (param.type === 'enum') {
        if (typeof raw !== 'string' || !(param.options ?? []).includes(raw)) {
          errors.push(`${param.label}不在可选范围`)
          continue
        }
        params[param.key] = raw
      } else if (param.type === 'boolean') {
        if (typeof raw !== 'boolean') {
          errors.push(`${param.label}须为布尔值`)
          continue
        }
        params[param.key] = raw
      } else {
        errors.push(`${param.label}参数类型无效`)
      }
    }
  }
  if (errors.length || !template) return { ok: false, errors }
  return {
    ok: true,
    errors: [],
    payload: {
      id: context.id,
      projectId: context.projectId,
      expectedVersion: context.expectedVersion,
      nodeId: context.nodeId,
      templateId: template.id,
      templateRevision: template.revision,
      params,
    },
  }
}

export class RemotionApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'RemotionApiError'
    this.status = status
  }
}

async function call<T>(path: string, body?: object, timeoutMs = 12000): Promise<T> {
  const response = await fetch('/api/v1/remotion' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const result = await response.json().catch(() => ({ message: 'Remotion 服务响应无法解析' }))
  if (!response.ok) throw new RemotionApiError(result.message ?? 'Remotion 请求失败', response.status)
  return result.data as T
}

export const remotionApi = {
  readiness: () => call<RemotionReadiness>('/readiness'),
  jobs: (projectId: string) => call<RemotionJob[]>('/jobs?' + new URLSearchParams({ projectId })),
  create: (payload: RemotionPayload) => call<RemotionJob>('/jobs', payload, 30000),
}
