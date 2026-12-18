import type {Catalog, NodeReviewPolicy, ReviewPolicyCheck, ReviewPolicyConsultant, ReviewRisk} from './domain.ts'

/** 节点评审策略与逐项评审结果的纯逻辑辅助；不读写存储，不发起任何运行或付费调用。 */

export type ReviewCheckStatus = 'PASS' | 'REVISE' | 'UNVERIFIED'
export type ReviewVerdict = '' | 'PASS' | 'REVISE'

export interface ReviewCheckResult {
  index: number
  status: ReviewCheckStatus
  evidence: string
  action: string
}

export interface ParsedReviewCheck extends ReviewCheckResult {
  criterion?: string
  criterionSource?: 'review' | 'policy'
  repair?: string
  evidenceMissing: boolean
  actionMissing: boolean
}

export interface MissingPolicyCheck {
  index: number
  criterion: string
  evidence: string
  repair: string
}

export interface ReviewResultView {
  hasReview: boolean
  verdict: ReviewVerdict
  summary: string
  issues: string[]
  fixture: boolean
  simulated: boolean
  hasCheckResults: boolean
  legacy: boolean
  checkResults: ParsedReviewCheck[]
  invalidCheckCount: number
  missingChecks: MissingPolicyCheck[]
  message: string
}

export interface ConsultantCandidate {
  roleId: string
  roleName: string
  reason: string
}

export interface ExclusionDetail {
  role: string
  roleName: string
  reason: string
  detail: string
  cause: 'PRIMARY_ROLE' | 'INVALID_ROLE' | 'DUPLICATE' | 'LIMIT'
}

export interface PolicyConsultantRow {
  role: string
  roleName: string
  reason: string
  recommended: boolean
  detail: string
  cause?: ExclusionDetail['cause']
}

export interface ConsultantPlan {
  policy?: NodeReviewPolicy
  risk?: ReviewRisk
  riskLabel: string
  limit: number
  recommended: ConsultantCandidate[]
  excluded: ExclusionDetail[]
  rows: PolicyConsultantRow[]
}

type PolicyNode = {reviewPolicy?: unknown; agentRole?: unknown}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function normalizeReviewPolicy(value: unknown): NodeReviewPolicy | undefined {
  if (!isRecord(value)) return undefined
  const risk = value.risk
  if (risk !== 'STANDARD' && risk !== 'HIGH') return undefined
  const rawChecks = value.checks
  if (!Array.isArray(rawChecks) || rawChecks.length < 2 || rawChecks.length > 4) return undefined
  const checks: ReviewPolicyCheck[] = []
  for (const entry of rawChecks) {
    if (!isRecord(entry)) return undefined
    const criterion = cleanText(entry.criterion)
    const evidence = cleanText(entry.evidence)
    const repair = cleanText(entry.repair)
    if (!criterion || !evidence || !repair) return undefined
    checks.push({criterion, evidence, repair})
  }
  if (!Array.isArray(value.consultants)) return undefined
  const consultants: ReviewPolicyConsultant[] = []
  for (const entry of value.consultants) {
    if (!isRecord(entry)) continue
    const role = cleanText(entry.role)
    const reason = cleanText(entry.reason)
    if (!role || !reason) continue
    consultants.push({role, reason})
  }
  return {risk, checks, consultants}
}

export function reviewPolicyOf(node: unknown): NodeReviewPolicy | undefined {
  if (!node || typeof node !== 'object') return undefined
  return normalizeReviewPolicy((node as PolicyNode).reviewPolicy)
}

export function reviewRiskLabel(risk: ReviewRisk | string | undefined): string {
  if (risk === 'HIGH') return '高风险'
  if (risk === 'STANDARD') return '标准风险'
  return '未配置评审策略'
}

export function riskConsultantLimit(risk: ReviewRisk): number {
  return risk === 'HIGH' ? 2 : 1
}

function catalogAgents(catalog: Pick<Catalog, 'agents'> | null | undefined): {id: string; name: string}[] {
  if (!catalog || !Array.isArray(catalog.agents)) return []
  return catalog.agents
    .filter(agent => !!agent && isText(agent.id))
    .map(agent => ({id: agent.id, name: isText(agent.name) ? agent.name : agent.id}))
}

/** 过滤无效角色、工作流覆盖后的主责角色和重复角色，最多保留六位。 */
export function sanitizeConsultationRoles(
  roles: unknown,
  catalog: Pick<Catalog, 'agents'> | null | undefined,
  effectiveRoleId?: string,
  max = 6,
): string[] {
  if (!Array.isArray(roles)) return []
  const agents = catalogAgents(catalog)
  const validRoles = new Set(agents.map(agent => agent.id))
  const primaryRole = typeof effectiveRoleId === 'string' ? effectiveRoleId.trim() : ''
  const rawCap = Number.isFinite(max) ? Math.floor(max) : 6
  const cap = Math.max(0, Math.min(6, rawCap))
  const result: string[] = []
  for (const raw of roles) {
    if (typeof raw !== 'string') continue
    const role = raw.trim()
    if (!role || result.includes(role)) continue
    if (primaryRole && role === primaryRole) continue
    if (!validRoles.has(role)) continue
    if (result.length >= cap) break
    result.push(role)
  }
  return result
}

/** 按节点评审策略解析会诊建议：标准风险推荐 1 人，高风险推荐 2 人；不自动发起运行。 */
export function resolvePolicyConsultants(
  node: PolicyNode | null | undefined,
  catalog: Pick<Catalog, 'agents'> | null | undefined,
  effectiveRoleId?: string,
): ConsultantPlan {
  const policy = reviewPolicyOf(node)
  if (!policy) {
    return {riskLabel: reviewRiskLabel(undefined), limit: 0, recommended: [], excluded: [], rows: []}
  }
  const agents = new Map(catalogAgents(catalog).map(agent => [agent.id, agent.name]))
  const primaryRole = (typeof effectiveRoleId === 'string' && effectiveRoleId.trim())
    || cleanText(node?.agentRole)
  const limit = riskConsultantLimit(policy.risk)
  const recommended: ConsultantCandidate[] = []
  const excluded: ExclusionDetail[] = []
  const rows: PolicyConsultantRow[] = []
  const taken = new Set<string>()
  for (const entry of policy.consultants) {
    const role = entry.role.trim()
    const roleName = agents.get(role) ?? (role || '（空角色）')
    let exclusion: ExclusionDetail | undefined
    if (!agents.has(role)) {
      exclusion = {
        role,
        roleName,
        reason: entry.reason,
        detail: `建议角色「${role || '空'}」不在角色目录中，已忽略`,
        cause: 'INVALID_ROLE',
      }
    } else if (primaryRole && role === primaryRole) {
      exclusion = {
        role,
        roleName,
        reason: entry.reason,
        detail: `${roleName} 是当前主责角色（含工作流覆盖），已排除`,
        cause: 'PRIMARY_ROLE',
      }
    } else if (taken.has(role)) {
      exclusion = {
        role,
        roleName,
        reason: entry.reason,
        detail: `${roleName} 重复出现，已合并`,
        cause: 'DUPLICATE',
      }
    } else if (recommended.length >= limit) {
      exclusion = {
        role,
        roleName,
        reason: entry.reason,
        detail: `超出${reviewRiskLabel(policy.risk)}推荐上限（${limit} 人），未自动预选`,
        cause: 'LIMIT',
      }
    }
    if (exclusion) {
      excluded.push(exclusion)
      rows.push({role, roleName, reason: entry.reason, recommended: false, detail: exclusion.detail, cause: exclusion.cause})
      continue
    }
    taken.add(role)
    recommended.push({roleId: role, roleName, reason: entry.reason})
    rows.push({
      role,
      roleName,
      reason: entry.reason,
      recommended: true,
      detail: `按策略推荐预选（${reviewRiskLabel(policy.risk)}上限 ${limit} 人）`,
    })
  }
  return {policy, risk: policy.risk, riskLabel: reviewRiskLabel(policy.risk), limit, recommended, excluded, rows}
}

export function reviewCheckStatusLabel(status: ReviewCheckStatus | string): string {
  if (status === 'PASS') return '通过'
  if (status === 'REVISE') return '需返工'
  if (status === 'UNVERIFIED') return '未核验'
  return '未核验'
}

export function reviewCheckStatusTone(status: ReviewCheckStatus | string): 'success' | 'warning' | 'neutral' {
  if (status === 'PASS') return 'success'
  if (status === 'REVISE') return 'warning'
  return 'neutral'
}

export function reviewSimulationLabel(): string {
  return '模拟结果 · 测试模型，不代表真实领域验收'
}

export interface LiveConsultationAttempt {
  mode: string
  contextVersion: number
  liveConsult: boolean
}

/** LIVE 会诊授权仅对本次请求有效：只有确实携带会诊权限或人选的 LIVE 请求才需要单次清理。 */
export function liveConsultationAttempt(mode: string, consent: boolean, roles: readonly string[]): boolean {
  return mode === 'LIVE' && (consent === true || (Array.isArray(roles) && roles.length > 0))
}

/** 请求结束（无论成功或失败）时，仅在同一 LIVE 上下文内清除本次授权与人选，避免误清新上下文或 FIXTURE。 */
export function shouldClearLiveConsultation(
  attempt: LiveConsultationAttempt | null | undefined,
  current: {mode: string; contextVersion: number},
): boolean {
  return !!attempt && attempt.liveConsult && attempt.mode === 'LIVE'
    && current.mode === 'LIVE' && attempt.contextVersion === current.contextVersion
}

export interface ReviewResultOptions {
  mode?: string
  fixture?: boolean
  policy?: NodeReviewPolicy | null
}

/** 解析评审结果中的逐项检查；无 checkResults 的历史结果只展示原结论，不归因当前策略。 */
export function reviewResultView(content: unknown, options: ReviewResultOptions = {}): ReviewResultView {
  const empty: ReviewResultView = {
    hasReview: false,
    verdict: '',
    summary: '',
    issues: [],
    fixture: false,
    simulated: false,
    hasCheckResults: false,
    legacy: false,
    checkResults: [],
    invalidCheckCount: 0,
    missingChecks: [],
    message: '',
  }
  if (!isRecord(content)) return empty
  const verdict: ReviewVerdict = content.verdict === 'PASS' || content.verdict === 'REVISE' ? content.verdict : ''
  const summary = cleanText(content.summary)
  const issues = Array.isArray(content.issues)
    ? content.issues.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim())
    : []
  const fixture = content.fixture === true || content.simulated === true || content.mode === 'FIXTURE'
  const simulated = options.fixture === true || options.mode === 'FIXTURE' || fixture
  const policy = options.policy ?? undefined
  const rawChecks = content.checkResults
  const hasCheckResults = Array.isArray(rawChecks)
  const legacy = !hasCheckResults
  const parsed = new Map<number, ParsedReviewCheck>()
  let invalidCheckCount = 0
  if (hasCheckResults) {
    for (const item of rawChecks) {
      if (!isRecord(item)) {
        invalidCheckCount++
        continue
      }
      const index = item.index
      const status = item.status
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
        invalidCheckCount++
        continue
      }
      if (status !== 'PASS' && status !== 'REVISE' && status !== 'UNVERIFIED') {
        invalidCheckCount++
        continue
      }
      if (parsed.has(index)) {
        invalidCheckCount++
        continue
      }
      const evidence = cleanText(item.evidence)
      const action = cleanText(item.action)
      const recordedCriterion = cleanText(item.criterion)
      const policyCheck = policy?.checks[index]
      const criterion = recordedCriterion || policyCheck?.criterion
      const criterionSource = criterion ? (recordedCriterion ? 'review' : 'policy') : undefined
      parsed.set(index, {
        index,
        status,
        evidence,
        action,
        ...(criterion ? {criterion} : {}),
        ...(criterionSource ? {criterionSource} : {}),
        ...(policyCheck ? {repair: policyCheck.repair} : {}),
        evidenceMissing: !evidence,
        actionMissing: !action,
      })
    }
  }
  const checkResults = [...parsed.values()].sort((left, right) => left.index - right.index)
  const missingChecks: MissingPolicyCheck[] = []
  if (policy && hasCheckResults) {
    policy.checks.forEach((check, index) => {
      if (!parsed.has(index)) missingChecks.push({index, ...check})
    })
  }
  const notes: string[] = []
  if (legacy) {
    notes.push('历史评审未提供逐项检查结果（checkResults）；仅展示原评审结论，不按当前节点策略归因或推断，相关检查项均未核验。')
  } else {
    if (invalidCheckCount > 0) notes.push(`${invalidCheckCount} 条逐项结果格式无效，已按未核验处理，未计入有效结果。`)
    if (!checkResults.length && invalidCheckCount === 0) notes.push('本次评审未返回逐项检查结果，所有检查项均未核验。')
    if (policy && missingChecks.length > 0) notes.push(`当前节点策略有 ${missingChecks.length} 项未在本次评审中返回，已按未核验列出。`)
    if (!policy) notes.push('当前节点未配置评审策略，仅展示评审返回的逐项结果，无法对照检查标准。')
    if (checkResults.some(item => item.criterionSource === 'policy')) {
      notes.push('部分检查项名称取自当前节点策略，仅按 index 对照；逐项结果与证据以本次评审实际返回为准。')
    }
    if (checkResults.some(item => item.criterionSource === 'review')) {
      notes.push('检查项名称取自本次评审记录，未回填当前节点策略。')
    }
  }
  return {
    hasReview: true,
    verdict,
    summary,
    issues,
    fixture,
    simulated,
    hasCheckResults,
    legacy,
    checkResults,
    invalidCheckCount,
    missingChecks,
    message: notes.join(' '),
  }
}
