export const EXPERT_AUTOMATION_MODES = ['MANUAL', 'SMART'] as const
export type ExpertAutomationMode = (typeof EXPERT_AUTOMATION_MODES)[number]

export const EXPERT_AUTOMATION_RUN_MODES = ['FIXTURE', 'LIVE'] as const
export type ExpertAutomationRunMode = (typeof EXPERT_AUTOMATION_RUN_MODES)[number]

export const EXPERT_AUTOMATION_STATUSES = [
  'READY',
  'BLOCKED',
  'PAUSED',
  'QUEUED',
  'RUNNING',
  'WAITING_ACCEPTANCE',
  'FAILED',
  'STALE',
  'DONE',
  'MANUAL',
] as const
export type ExpertAutomationItemStatus = (typeof EXPERT_AUTOMATION_STATUSES)[number]

export type ExpertAutomationTone = 'neutral' | 'info' | 'warning' | 'danger' | 'success'

export interface ExpertAutomationConfig {
  mode: ExpertAutomationMode
  paused: boolean
  runMode: ExpertAutomationRunMode
  maxRuns: number
}

export interface ExpertAutomationItem {
  nodeId: string
  role: string
  consultationRoles: string[]
  status: ExpertAutomationItemStatus
  runId?: string
  reason?: string
}

export interface ExpertAutomationStatus {
  used: number
  items: ExpertAutomationItem[]
}

export interface SetExpertAutomationPayload {
  projectId: string
  mode: ExpertAutomationMode
  paused: boolean
  runMode: ExpertAutomationRunMode
  maxRuns: number
  confirmLive?: true
}

export type ExpertAutomationSummaryCode = ExpertAutomationItemStatus | 'LOADING' | 'UNAVAILABLE'

export interface ExpertAutomationSummary {
  status: ExpertAutomationSummaryCode
  label: string
  tone: ExpertAutomationTone
}

export const MIN_EXPERT_AUTOMATION_RUNS = 1
export const MAX_EXPERT_AUTOMATION_RUNS = 49
export const DEFAULT_EXPERT_AUTOMATION_MAX_RUNS = 10
export const EXPERT_AUTOMATION_POLL_MS = 3000

export const DEFAULT_EXPERT_AUTOMATION: Readonly<ExpertAutomationConfig> = Object.freeze({
  mode: 'MANUAL',
  paused: false,
  runMode: 'FIXTURE',
  maxRuns: DEFAULT_EXPERT_AUTOMATION_MAX_RUNS,
})

export const EXPERT_AUTOMATION_STATUS_LABELS: Readonly<Record<ExpertAutomationItemStatus, string>> = Object.freeze({
  READY: '待运行',
  BLOCKED: '受阻',
  PAUSED: '已暂停',
  QUEUED: '排队中',
  RUNNING: '协作中',
  WAITING_ACCEPTANCE: '等待人工采纳',
  FAILED: '有失败项',
  STALE: '有过期项',
  DONE: '候选/方案已交付',
  MANUAL: '手动处理',
})

export const EXPERT_AUTOMATION_STATUS_TONES: Readonly<Record<ExpertAutomationItemStatus, ExpertAutomationTone>> = Object.freeze({
  READY: 'info',
  BLOCKED: 'warning',
  PAUSED: 'warning',
  QUEUED: 'info',
  RUNNING: 'info',
  WAITING_ACCEPTANCE: 'warning',
  FAILED: 'danger',
  STALE: 'danger',
  DONE: 'success',
  MANUAL: 'neutral',
})

const CONFIG_KEYS = new Set(['mode', 'paused', 'runMode', 'maxRuns'])
const COMMAND_KEYS = new Set(['projectId', ...CONFIG_KEYS, 'confirmLive'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function normalizeProjectId(value: unknown): string {
  if (typeof value !== 'string') throw new Error('作品编号无效')
  const id = value.trim()
  if (!id || id.length > 90 || /\s/.test(id)) throw new Error('作品编号无效')
  return id
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: Set<string>, label: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`${label}包含未知字段：${key}`)
  }
}

export function parseExpertAutomationMaxRuns(value: unknown): number {
  let parsed: number
  if (typeof value === 'number') parsed = value
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) parsed = Number(value.trim())
  else throw new Error(`累计自动运行上限须为 ${MIN_EXPERT_AUTOMATION_RUNS}–${MAX_EXPERT_AUTOMATION_RUNS} 的整数`)
  if (!Number.isInteger(parsed) || parsed < MIN_EXPERT_AUTOMATION_RUNS || parsed > MAX_EXPERT_AUTOMATION_RUNS) {
    throw new Error(`累计自动运行上限须为 ${MIN_EXPERT_AUTOMATION_RUNS}–${MAX_EXPERT_AUTOMATION_RUNS} 的整数`)
  }
  return parsed
}

/** 旧作品或任一持久化字段缺失/异常时整体退回手动默认，不猜测或显示错误状态。 */
export function normalizeExpertAutomation(input: unknown): ExpertAutomationConfig {
  if (!isRecord(input)) return { ...DEFAULT_EXPERT_AUTOMATION }
  const validMode = input.mode === 'MANUAL' || input.mode === 'SMART'
  const validPaused = typeof input.paused === 'boolean'
  const validRunMode = input.runMode === 'FIXTURE' || input.runMode === 'LIVE'
  const validMaxRuns = typeof input.maxRuns === 'number' && Number.isInteger(input.maxRuns)
    && input.maxRuns >= MIN_EXPERT_AUTOMATION_RUNS && input.maxRuns <= MAX_EXPERT_AUTOMATION_RUNS
  if (!validMode || !validPaused || !validRunMode || !validMaxRuns) return { ...DEFAULT_EXPERT_AUTOMATION }
  return {
    mode: input.mode as ExpertAutomationMode,
    paused: input.paused as boolean,
    runMode: input.runMode as ExpertAutomationRunMode,
    maxRuns: input.maxRuns as number,
  }
}

export function normalizeProjectExpertAutomation(project: unknown): ExpertAutomationConfig {
  return normalizeExpertAutomation(isRecord(project) ? project.expertAutomation : undefined)
}

/** 命令目标配置必须显式完整，不能借缺省值静默开启或更改自动模式。 */
export function validateExpertAutomationConfig(input: unknown): ExpertAutomationConfig {
  if (!isRecord(input)) throw new Error('专家团队自动协作配置无效')
  rejectUnknownKeys(input, CONFIG_KEYS, '专家团队自动协作配置')
  if (input.mode !== 'MANUAL' && input.mode !== 'SMART') throw new Error('专家团队自动协作模式须为 MANUAL 或 SMART')
  if (typeof input.paused !== 'boolean') throw new Error('专家团队暂停状态须为布尔值')
  if (input.runMode !== 'FIXTURE' && input.runMode !== 'LIVE') throw new Error('专家团队运行模式须为 FIXTURE 或 LIVE')
  return {
    mode: input.mode,
    paused: input.paused,
    runMode: input.runMode,
    maxRuns: parseExpertAutomationMaxRuns(input.maxRuns),
  }
}

/** 新建作品只能显式选择 SMART + FIXTURE；未提供时保持旧的手动默认。 */
export function parseCreatedExpertAutomation(input: unknown): ExpertAutomationConfig | undefined {
  if (input === undefined || input === null) return undefined
  if (!isRecord(input)) throw new Error('新建作品仅可选择 SMART FIXTURE 自动协作')
  rejectUnknownKeys(input, CONFIG_KEYS, '新建作品专家团队配置')
  if (input.mode !== 'SMART' || input.runMode !== 'FIXTURE' || (input.paused !== undefined && input.paused !== false)) {
    throw new Error('新建作品仅可选择 SMART FIXTURE 自动协作')
  }
  return {
    mode: 'SMART',
    paused: false,
    runMode: 'FIXTURE',
    maxRuns: input.maxRuns === undefined ? DEFAULT_EXPERT_AUTOMATION_MAX_RUNS : parseExpertAutomationMaxRuns(input.maxRuns),
  }
}

export function createSmartFixtureAutomation(maxRuns: unknown = DEFAULT_EXPERT_AUTOMATION_MAX_RUNS): ExpertAutomationConfig {
  return {
    mode: 'SMART',
    paused: false,
    runMode: 'FIXTURE',
    maxRuns: parseExpertAutomationMaxRuns(maxRuns),
  }
}

/** 只有已切换到 SMART 的项目才允许自动轮询状态。 */
export function isExpertAutomationEnabled(input: unknown): boolean {
  return normalizeExpertAutomation(input).mode === 'SMART'
}

export function isLiveExpertAutomationActive(input: unknown): boolean {
  const config = normalizeExpertAutomation(input)
  return config.mode === 'SMART' && config.runMode === 'LIVE' && !config.paused
}

/** 从非活动 LIVE 启用/恢复，或对有效 LIVE 提高 maxRuns，都需要本次显式同意；降额无需。 */
export function requiresLiveConsent(currentInput: unknown, nextInput: unknown): boolean {
  const current = normalizeExpertAutomation(currentInput)
  const next = normalizeExpertAutomation(nextInput)
  const currentActive = isLiveExpertAutomationActive(current)
  const nextActive = isLiveExpertAutomationActive(next)
  if (nextActive && !currentActive) return true
  return currentActive && nextActive && next.maxRuns > current.maxRuns
}

export function buildSetExpertAutomationPayload(
  projectId: string,
  currentInput: unknown,
  nextInput: unknown,
  confirmLive = false,
): SetExpertAutomationPayload {
  const id = normalizeProjectId(projectId)
  const next = validateExpertAutomationConfig(nextInput)
  const consent = requiresLiveConsent(currentInput, next)
  if (consent && confirmLive !== true) {
    throw new Error('启用或恢复真实模型（LIVE）自动调度前须显式确认费用、会诊上限与暂停边界')
  }
  const payload: SetExpertAutomationPayload = {
    projectId: id,
    mode: next.mode,
    paused: next.paused,
    runMode: next.runMode,
    maxRuns: next.maxRuns,
  }
  if (consent && confirmLive === true) payload.confirmLive = true
  return payload
}

export function parseSetExpertAutomationPayload(input: unknown): {
  projectId: string
  config: ExpertAutomationConfig
  confirmLive: boolean
} {
  if (!isRecord(input)) throw new Error('SET_EXPERT_AUTOMATION 载荷无效')
  rejectUnknownKeys(input, COMMAND_KEYS, 'SET_EXPERT_AUTOMATION 载荷')
  const projectId = normalizeProjectId(input.projectId)
  if (input.confirmLive !== undefined && input.confirmLive !== true) throw new Error('confirmLive 仅接受 true 或省略')
  const config = validateExpertAutomationConfig({
    mode: input.mode,
    paused: input.paused,
    runMode: input.runMode,
    maxRuns: input.maxRuns,
  })
  return { projectId, config, confirmLive: input.confirmLive === true }
}

export function resolveSetExpertAutomation(currentInput: unknown, payloadInput: unknown): {
  projectId: string
  config: ExpertAutomationConfig
} {
  const parsed = parseSetExpertAutomationPayload(payloadInput)
  if (requiresLiveConsent(currentInput, parsed.config) && !parsed.confirmLive) {
    throw new Error('启用或恢复真实模型（LIVE）自动调度前须显式确认费用、会诊上限与暂停边界')
  }
  return { projectId: parsed.projectId, config: parsed.config }
}

export function countActiveExpertAutomationItems(items: readonly ExpertAutomationItem[]): number {
  return items.filter(item => ['QUEUED', 'RUNNING', 'WAITING_ACCEPTANCE'].includes(item.status)).length
}

export function summarizeExpertAutomation(
  configInput: unknown,
  remote?: ExpertAutomationStatus | null,
  ui?: { loading?: boolean; error?: string },
): ExpertAutomationSummary {
  const config = normalizeExpertAutomation(configInput)
  if (config.mode === 'MANUAL') return { status: 'MANUAL', label: '手动模式', tone: 'neutral' }
  if (config.paused) return { status: 'PAUSED', label: EXPERT_AUTOMATION_STATUS_LABELS.PAUSED, tone: 'warning' }
  if (ui?.error) return { status: 'UNAVAILABLE', label: '状态暂不可用', tone: 'danger' }
  if (!remote) return { status: 'LOADING', label: ui?.loading === false ? '等待读取状态' : '读取运行状态…', tone: 'neutral' }
  const order: ExpertAutomationItemStatus[] = [
    'RUNNING',
    'QUEUED',
    'WAITING_ACCEPTANCE',
    'FAILED',
    'STALE',
    'PAUSED',
    'READY',
    'BLOCKED',
    'MANUAL',
    'DONE',
  ]
  const found = order.find(status => remote.items.some(item => item.status === status)) ?? 'READY'
  return { status: found, label: EXPERT_AUTOMATION_STATUS_LABELS[found], tone: EXPERT_AUTOMATION_STATUS_TONES[found] }
}

export function buildExpertAutomationStatusUrl(projectId: string): string {
  const id = normalizeProjectId(projectId)
  return `/api/v1/agent-runs/automation?projectId=${encodeURIComponent(id)}`
}

function parseStatusItem(raw: unknown, index: number): ExpertAutomationItem {
  const prefix = `专家团队自动化状态 items[${index}]`
  if (!isRecord(raw)) throw new Error(`${prefix} 无效`)
  if (typeof raw.nodeId !== 'string' || !raw.nodeId.trim()) throw new Error(`${prefix} 缺少 nodeId`)
  if (typeof raw.role !== 'string' || !raw.role.trim()) throw new Error(`${prefix} 缺少 role`)
  if (!Array.isArray(raw.consultationRoles)) throw new Error(`${prefix} 缺少 consultationRoles 数组`)
  const consultationRoles: string[] = []
  for (const role of raw.consultationRoles) {
    if (typeof role !== 'string' || !role.trim()) throw new Error(`${prefix} 的 consultationRoles 仅接受非空字符串`)
    consultationRoles.push(role.trim())
  }
  if (typeof raw.status !== 'string' || !(EXPERT_AUTOMATION_STATUSES as readonly string[]).includes(raw.status)) {
    throw new Error(`${prefix} 的 status 无效`)
  }
  const item: ExpertAutomationItem = {
    nodeId: raw.nodeId.trim(),
    role: raw.role.trim(),
    consultationRoles,
    status: raw.status as ExpertAutomationItemStatus,
  }
  if (raw.runId !== undefined && raw.runId !== null) {
    if (typeof raw.runId !== 'string') throw new Error(`${prefix} 的 runId 无效`)
    if (raw.runId.trim()) item.runId = raw.runId.trim()
  }
  if (raw.reason !== undefined && raw.reason !== null) {
    if (typeof raw.reason !== 'string') throw new Error(`${prefix} 的 reason 无效`)
    if (raw.reason.trim()) item.reason = raw.reason.trim()
  }
  return item
}

export function parseExpertAutomationStatus(data: unknown): ExpertAutomationStatus {
  if (!isRecord(data)) throw new Error('专家团队自动化状态响应格式无效')
  if (typeof data.used !== 'number' || !Number.isInteger(data.used) || data.used < 0) {
    throw new Error('专家团队自动化状态缺少有效的 used')
  }
  if (!Array.isArray(data.items)) throw new Error('专家团队自动化状态缺少 items 列表')
  return {
    used: data.used,
    items: data.items.map((item, index) => parseStatusItem(item, index)),
  }
}

export async function fetchExpertAutomationStatus(
  projectId: string,
  options: { fetcher?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<ExpertAutomationStatus> {
  const url = buildExpertAutomationStatusUrl(projectId)
  const fetcher = options.fetcher ?? (typeof fetch === 'function' ? fetch : undefined)
  if (!fetcher) throw new Error('当前环境无法读取专家团队自动化状态')
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 12000
  const timeout = options.signal ? undefined : AbortSignal.timeout(timeoutMs)
  let response: Response
  try {
    response = await fetcher(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: options.signal ?? timeout,
    })
  } catch (error) {
    const name = (error as { name?: string } | null)?.name
    if (name === 'TimeoutError') throw new Error('读取专家团队自动化状态超时，请稍后重试')
    if (name === 'AbortError') throw error
    throw new Error('无法连接工作区服务，未能读取专家团队自动化状态')
  }
  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error('专家团队自动化状态响应不是有效 JSON')
  }
  if (!response.ok) {
    const message = isRecord(body) && typeof body.message === 'string' && body.message.trim()
      ? body.message.trim()
      : `读取专家团队自动化状态失败（HTTP ${response.status}）`
    throw new Error(message)
  }
  if (!isRecord(body) || !Object.prototype.hasOwnProperty.call(body, 'data')) {
    throw new Error('专家团队自动化状态响应缺少 data')
  }
  return parseExpertAutomationStatus(body.data)
}
