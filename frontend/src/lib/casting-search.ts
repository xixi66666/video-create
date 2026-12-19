import {
  buildCharacterSearchRequest,
  isAllowedPortraitLicense,
  parseCharacterSearchResponse,
  previewCharacterSearch,
  type CharacterSearchCandidate,
  type CharacterSearchKind,
  type CharacterSearchRequest,
} from './character-library.ts'

/** 第五阶段整部作品素材检索队列的纯逻辑：缺口去重、通用词与隐私拦截、逐批串行调用和取消控制。只调用现有 character_search，不自动下载、授权或入库。 */

export const MAX_CASTING_SEARCH_BATCH = 6

export type CastingSearchKind = CharacterSearchKind
export type CastingSearchProvider = 'trusted' | 'commons'

/** 与 A 的 CastingSearch 结构兼容；不运行时依赖 casting-plan.ts。 */
export interface CastingSearch {
  speaker: string
  kind: CastingSearchKind
  query: string
}

/** 点击 use 时交给 B 的单一参数。 */
export interface CastingSearchUsePayload {
  speaker: string
  kind: CastingSearchKind
  query: string
  candidate: CharacterSearchCandidate
}

export interface CastingSearchGap {
  key: string
  kind: CastingSearchKind
  query: string
  speakers: string[]
  provider: CastingSearchProvider
  request: CharacterSearchRequest | null
  issue: string
}

export interface CastingSearchQueue {
  gaps: CastingSearchGap[]
  warnings: string[]
}

export interface CastingBatchGap {
  key: string
  kind: CastingSearchKind
  query: string
  speakers: string[]
}

export interface CastingSearchBatchResult {
  key: string
  kind: CastingSearchKind
  query: string
  speakers: string[]
  candidates: CharacterSearchCandidate[]
  hiddenCandidates: number
  note: string
}

export interface CastingSearchBatchFailure {
  key: string
  kind: CastingSearchKind | ''
  query: string
  speakers: string[]
  message: string
  rateLimited: boolean
}

export type CastingSearchStopReason = '' | 'rate-limit' | 'cancelled' | 'blocked' | 'limit'

export interface CastingSearchBatchOutcome {
  ok: boolean
  error: string
  sent: number
  results: CastingSearchBatchResult[]
  failures: CastingSearchBatchFailure[]
  stopReason: CastingSearchStopReason
  pendingKeys: string[]
}

export interface RunCastingSearchBatchInput {
  gaps: CastingBatchGap[]
  confirmed: boolean
  isActive?: () => boolean
  send: (request: CharacterSearchRequest) => Promise<unknown>
  knownSpeakers?: string[]
  maxQueries?: number
}

export interface LegalCandidateSelection {
  candidates: CharacterSearchCandidate[]
  hidden: number
}

// 与 smart-casting.ts 的受控通用词库保持一致，用于拦截角色名、作品名与台词等任意自由文本。
const GENERIC_CASTING_TERMS = [
  '儿童', '幼年', '青少年', '少年', '少女', '青年', '中年', '中老年', '老年', '成年',
  '温柔', '清亮', '清澈', '清朗', '低沉', '浑厚', '磁性', '甜美', '甜润', '活泼', '开朗', '沉稳', '冷静', '成熟', '沙哑',
  '明亮', '柔和', '坚定', '自然', '温润', '洪亮', '少女音', '少年音', '御姐音', '大叔音', '女声', '男声', '旁白', '叙述',
  '疑问语气', '感叹语气', '舒缓停顿', '长句连贯', '短句干脆', '自然陈述',
  '鹅蛋脸', '瓜子脸', '圆脸', '国字脸', '方脸', '长脸', '心形脸', '菱形脸', '娃娃脸', '窄脸', '宽脸',
  '古风', '现代', '汉服', '长衫', '长袍', '青衣', '玄色', '素色', '青色', '布衣', '华服', '铠甲', '书生', '侠客', '道士', '僧人',
  '将军', '公子', '小姐', '温婉', '清冷', '英气', '儒雅', '俊朗', '秀丽', '端庄', '朴素', '华丽', '魁梧', '纤细', '高挑', '清瘦',
  '中文配音', '音色', '人物', '肖像', '正面', '角色', '通用', '配音',
]
const GENERIC_TERM_SET = new Set<string>(GENERIC_CASTING_TERMS)
const MAX_GENERIC_TERM_LENGTH = 8
const MAX_QUERY_TOKEN_LENGTH = 16
const RATE_LIMIT_PATTERN = /限流|已停止请求|429|rate\s*limit|too many requests/i

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeSpaces(value: string): string {
  return value.trim().replace(/[ \t]+/g, ' ')
}

function normalizeQueryKey(value: string): string {
  return normalizeSpaces(value).toLowerCase()
}

function errorMessage(error: unknown, fallback = '素材搜索失败，请稍后重试'): string {
  const message = error instanceof Error ? error.message.trim() : ''
  return message || fallback
}

export function castingSearchProvider(kind: CastingSearchKind): CastingSearchProvider {
  return kind === 'portrait' ? 'commons' : 'trusted'
}

/** 统一由现有 character-library 构造请求：voice 使用可信研究服务（省略 provider），portrait 显式使用 commons。 */
export function castingSearchRequest(query: string, kind: CastingSearchKind, confirmed: boolean): CharacterSearchRequest {
  return buildCharacterSearchRequest({query, kind, confirmed, provider: castingSearchProvider(kind)})
}

/** 判断无空格的中文长词是否完全由受控通用词库拼接而成（如「温柔青年女声」）。 */
function isGenericChineseToken(token: string): boolean {
  if (GENERIC_TERM_SET.has(token)) return true
  if (token.length > 32) return false
  const reachable = new Array<boolean>(token.length + 1).fill(false)
  reachable[0] = true
  for (let index = 0; index < token.length; index++) {
    if (!reachable[index]) continue
    for (let length = 1; length <= MAX_GENERIC_TERM_LENGTH && index + length <= token.length; length++) {
      if (GENERIC_TERM_SET.has(token.slice(index, index + length))) reachable[index + length] = true
    }
  }
  return reachable[token.length]
}

function speakerNameIssue(terms: string[], speakerNames: string[]): string {
  const query = terms.join(' ').toLowerCase()
  for (const raw of speakerNames) {
    const name = normalizeSpaces(raw).toLowerCase()
    if (!name) continue
    if (query.includes(name) || query.replace(/\s+/g, '').includes(name.replace(/\s+/g, ''))) {
      return `检索词包含角色姓名「${normalizeSpaces(raw)}」，已拦截，不会外发`
    }
    for (const term of terms) {
      const lower = term.toLowerCase()
      if (lower.includes(name) || (name.length >= 2 && name.includes(lower))) {
        return `检索词包含或映射到角色姓名「${normalizeSpaces(raw)}」，已拦截，不会外发`
      }
    }
  }
  return ''
}

function validatedQueryIssue(query: string, speakerNames: string[]): string {
  if (!/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u.test(query)) {
    return '仅允许通用词与空格，不能包含标点、符号或整句'
  }
  const terms = query.split(' ')
  const nameIssue = speakerNameIssue(terms, speakerNames)
  if (nameIssue) return nameIssue
  for (const term of terms) {
    if (term.length > MAX_QUERY_TOKEN_LENGTH) return '仅允许通用词，疑似包含整句或自由文本'
    if (/^[A-Za-z0-9]+$/.test(term)) continue
    if (/[\u4e00-\u9fff]/.test(term) && isGenericChineseToken(term)) continue
    return `检索词包含非通用词「${term}」，已拦截，不会外发`
  }
  return ''
}

/** 使用现有接口校验检索词，并额外限制为通用词；返回空字符串表示可外发。 */
export function castingQueryIssue(queryInput: unknown, kindInput: unknown, speakerNames: string[] = []): string {
  if (kindInput !== 'voice' && kindInput !== 'portrait') return '检索类型无效'
  let request: CharacterSearchRequest
  try {
    request = previewCharacterSearch(queryInput, kindInput, castingSearchProvider(kindInput)).request
  } catch (error) {
    return errorMessage(error, '检索词无效')
  }
  const query = normalizeSpaces(request.query)
  return validatedQueryIssue(query, Array.isArray(speakerNames) ? speakerNames.filter(item => typeof item === 'string') : [])
}

/** 将计划中的缺口按 kind/query 去重，合并对应角色；同一缺口内可再选择具体角色。 */
export function buildCastingSearchQueue(searchesInput: unknown): CastingSearchQueue {
  const searches = Array.isArray(searchesInput) ? searchesInput : []
  const warnings: string[] = []
  const allSpeakers: string[] = []
  const seenSpeakers = new Set<string>()
  for (const raw of searches) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const speaker = textValue((raw as Record<string, unknown>).speaker)
    if (!speaker || seenSpeakers.has(speaker)) continue
    seenSpeakers.add(speaker); allSpeakers.push(speaker)
  }
  const gaps: CastingSearchGap[] = []
  const byKey = new Map<string, CastingSearchGap>()
  for (const raw of searches) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      warnings.push('已忽略格式无效的检索缺口。')
      continue
    }
    const record = raw as Record<string, unknown>
    const speaker = textValue(record.speaker)
    if (!speaker) { warnings.push('已忽略缺少角色名称的检索缺口。'); continue }
    const kind = record.kind
    if (kind !== 'voice' && kind !== 'portrait') {
      warnings.push(`已忽略未知检索类型「${String(kind ?? '').slice(0, 20)}」的检索缺口。`)
      continue
    }
    const provider = castingSearchProvider(kind)
    const rawQuery = typeof record.query === 'string' ? record.query : ''
    let query = normalizeSpaces(rawQuery)
    let request: CharacterSearchRequest | null = null
    let issue = ''
    try {
      request = previewCharacterSearch(rawQuery, kind, provider).request
      query = normalizeSpaces(request.query)
      issue = validatedQueryIssue(query, allSpeakers)
      if (issue) request = null
    } catch (error) {
      issue = errorMessage(error, '检索词无效')
      request = null
    }
    const key = `${kind}|${normalizeQueryKey(query)}`
    const existing = byKey.get(key)
    if (existing) {
      if (!existing.speakers.includes(speaker)) existing.speakers.push(speaker)
      if (!existing.issue && issue) { existing.issue = issue; existing.request = null }
      continue
    }
    const gap: CastingSearchGap = {key, kind, query, speakers: [speaker], provider, request, issue}
    byKey.set(key, gap); gaps.push(gap)
  }
  return {gaps, warnings}
}

/** 切换本批缺口选择；超过上限时不加入并返回提醒。 */
export function toggleCastingBatchGap(selectedKeys: string[], key: string, max = MAX_CASTING_SEARCH_BATCH): {selected: string[]; warning: string} {
  const current = Array.isArray(selectedKeys) ? selectedKeys.filter(item => typeof item === 'string') : []
  const limit = Math.min(MAX_CASTING_SEARCH_BATCH, typeof max === 'number' && Number.isInteger(max) && max >= 1 ? max : MAX_CASTING_SEARCH_BATCH)
  if (current.includes(key)) return {selected: current.filter(item => item !== key), warning: ''}
  if (current.length >= limit) return {selected: current, warning: `单次最多 ${limit} 个不同查询，请分批确认。`}
  return {selected: [...current, key], warning: ''}
}

/** 缺口内角色选择切换。 */
export function toggleCastingGapSpeaker(selectedSpeakers: string[], speaker: string, allSpeakers: string[] = []): string[] {
  const current = Array.isArray(selectedSpeakers) ? selectedSpeakers.filter(item => typeof item === 'string') : []
  if (current.includes(speaker)) return current.filter(item => item !== speaker)
  const order = Array.isArray(allSpeakers) && allSpeakers.includes(speaker) ? allSpeakers : [...allSpeakers, speaker]
  const set = new Set([...current, speaker])
  return order.filter(item => set.has(item))
}

export function isRateLimitMessage(message: string): boolean {
  return RATE_LIMIT_PATTERN.test(String(message ?? ''))
}

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const status = (error as {status?: unknown}).status
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

/** 优先按 speechVoiceRequest 携带的 HTTP 状态识别限流（429），同时保留原文案识别兼容旧调用。 */
export function isRateLimitError(error: unknown): boolean {
  if (errorStatus(error) === 429) return true
  return isRateLimitMessage(errorMessage(error))
}

/** 只把链接安全且（肖像）许可为 CC0/公有领域的候选交给界面展示。 */
export function legalSearchCandidates(kind: CastingSearchKind, candidates: CharacterSearchCandidate[]): LegalCandidateSelection {
  const list = Array.isArray(candidates) ? candidates : []
  const legal: CharacterSearchCandidate[] = []
  for (const candidate of list) {
    if (!candidate || typeof candidate !== 'object') continue
    const safeUrl = typeof candidate.safeUrl === 'string' ? candidate.safeUrl.trim() : ''
    if (!safeUrl) continue
    if (kind === 'portrait' && !isAllowedPortraitLicense(candidate.license)) continue
    legal.push(candidate)
  }
  return {candidates: legal, hidden: Math.max(0, list.length - legal.length)}
}

interface NormalizedBatchItem extends CastingBatchGap {
  normalizedQuery: string
}

function normalizeBatchItems(gapsInput: CastingBatchGap[]): NormalizedBatchItem[] {
  const input = Array.isArray(gapsInput) ? gapsInput : []
  const items: NormalizedBatchItem[] = []
  const byKey = new Map<string, NormalizedBatchItem>()
  for (const raw of input) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const kind = raw.kind === 'portrait' ? 'portrait' : raw.kind === 'voice' ? 'voice' : ''
    const query = typeof raw.query === 'string' ? raw.query.trim() : ''
    const normalizedQuery = normalizeSpaces(query)
    const speakers = Array.isArray(raw.speakers)
      ? raw.speakers.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean)
      : []
    const uniqueSpeakers = [...new Set(speakers)]
    const key = typeof raw.key === 'string' && raw.key ? raw.key : `${kind || 'invalid'}|${normalizeQueryKey(normalizedQuery)}`
    const dedupeKey = `${kind || 'invalid'}|${normalizeQueryKey(normalizedQuery)}`
    const existing = byKey.get(dedupeKey)
    if (existing) {
      for (const speaker of uniqueSpeakers) if (!existing.speakers.includes(speaker)) existing.speakers.push(speaker)
      continue
    }
    const item: NormalizedBatchItem = {key, kind: kind as CastingSearchKind, query: normalizedQuery, speakers: uniqueSpeakers, normalizedQuery}
    byKey.set(dedupeKey, item); items.push(item)
  }
  return items
}

function blockedOutcome(error: string, stopReason: CastingSearchStopReason, pendingKeys: string[]): CastingSearchBatchOutcome {
  return {ok: false, error, sent: 0, results: [], failures: [], stopReason, pendingKeys}
}

/**
 * 串行执行一批已确认的缺口查询：一次最多 6 个不同查询；不自动重试。
 * 限流立即停止后续；切换计划或卸载时通过 isActive() 停止后续并丢弃在途旧结果。
 */
export async function runCastingSearchBatch(input: RunCastingSearchBatchInput): Promise<CastingSearchBatchOutcome> {
  const items = normalizeBatchItems(input?.gaps ?? [])
  const keys = items.map(item => item.key)
  const requestedMaxQueries = typeof input?.maxQueries === 'number' && Number.isInteger(input.maxQueries) && input.maxQueries >= 1
    ? input.maxQueries
    : MAX_CASTING_SEARCH_BATCH
  const maxQueries = Math.min(requestedMaxQueries, MAX_CASTING_SEARCH_BATCH)
  if (input?.confirmed !== true) return blockedOutcome('请先勾选确认本批外部搜索', 'blocked', keys)
  if (!items.length) return blockedOutcome('请先选择要搜索的缺口查询', 'blocked', [])
  if (items.length > maxQueries) return blockedOutcome(`单次最多 ${maxQueries} 个不同查询，请分批确认。`, 'limit', keys)
  const active = () => typeof input.isActive === 'function' ? input.isActive() !== false : true
  if (!active()) return {ok: true, error: '', sent: 0, results: [], failures: [], stopReason: 'cancelled', pendingKeys: keys}
  const knownSpeakers = [
    ...(Array.isArray(input.knownSpeakers) ? input.knownSpeakers.filter(item => typeof item === 'string') : []),
    ...items.flatMap(item => item.speakers),
  ]
  const results: CastingSearchBatchResult[] = []
  const failures: CastingSearchBatchFailure[] = []
  let sent = 0
  let stopReason: CastingSearchStopReason = ''
  let pendingKeys: string[] = []
  const cancelled = (pending: string[]): CastingSearchBatchOutcome => ({
    ok: true, error: '', sent, results: [], failures: [], stopReason: 'cancelled', pendingKeys: pending,
  })
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const remaining = items.slice(index).map(entry => entry.key)
    if (!active()) return cancelled(remaining)
    if (!item.speakers.length) {
      failures.push({key: item.key, kind: item.kind || '', query: item.query, speakers: [], message: '未选择具体角色，未发送该查询', rateLimited: false})
      continue
    }
    const kind: CastingSearchKind | '' = item.kind === 'voice' || item.kind === 'portrait' ? item.kind : ''
    if (!kind) {
      failures.push({key: item.key, kind: '', query: item.query, speakers: [...item.speakers], message: '检索类型无效，未发送该查询', rateLimited: false})
      continue
    }
    let query = ''
    let request: CharacterSearchRequest
    try {
      const preview = previewCharacterSearch(item.query, kind, castingSearchProvider(kind)).request
      query = normalizeSpaces(preview.query)
      const issue = validatedQueryIssue(query, knownSpeakers)
      if (issue) {
        failures.push({key: item.key, kind, query, speakers: [...item.speakers], message: issue, rateLimited: false})
        continue
      }
      request = castingSearchRequest(query, kind, true)
    } catch (error) {
      failures.push({key: item.key, kind, query: query || item.query, speakers: [...item.speakers], message: errorMessage(error, '检索词无效，未发送该查询'), rateLimited: false})
      continue
    }
    sent++
    let data: unknown
    try {
      data = await input.send(request)
    } catch (error) {
      if (!active()) return cancelled(remaining)
      const message = errorMessage(error)
      const rateLimited = isRateLimitError(error)
      failures.push({key: item.key, kind, query, speakers: [...item.speakers], message, rateLimited})
      if (rateLimited) {
        stopReason = 'rate-limit'
        pendingKeys = items.slice(index + 1).map(entry => entry.key)
        break
      }
      continue
    }
    if (!active()) return cancelled(items.slice(index + 1).map(entry => entry.key))
    let parsed
    try {
      parsed = parseCharacterSearchResponse(data)
    } catch (error) {
      failures.push({key: item.key, kind, query, speakers: [...item.speakers], message: errorMessage(error, '搜索响应解析失败'), rateLimited: false})
      continue
    }
    const legal = legalSearchCandidates(kind, parsed.results)
    results.push({
      key: item.key, kind, query, speakers: [...item.speakers], candidates: legal.candidates, hiddenCandidates: legal.hidden, note: parsed.note,
    })
  }
  return {ok: true, error: '', sent, results, failures, stopReason, pendingKeys}
}
