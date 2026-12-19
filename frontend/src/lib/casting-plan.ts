import {
  buildSmartCasting,
  checkCastApplication,
  generateSearchQueries,
  queryPrivacyWarnings,
  type CastEntry,
  type PortraitProfileMatch,
  type SmartCastingInput,
  type SmartProjectContext,
  type SpeakerAnalysis,
  type VoiceProfileMatch,
} from './smart-casting.ts'

/** 整部作品 AI 素材准备的纯逻辑：只读输入并生成计划、检索词与批量应用结果，不读写存储、不发起请求。 */

export interface CastingPlanRow {
  speaker: string
  status: 'keep' | 'recommend' | 'review' | 'missing'
  voice: VoiceProfileMatch | null
  portrait: PortraitProfileMatch | null
  reasons: string[]
}

export interface CastingSearch {
  speaker: string
  kind: 'voice' | 'portrait'
  query: string
}

export interface CastingPlan {
  key: string
  rows: CastingPlanRow[]
  searches: CastingSearch[]
  warnings: string[]
}

const MIN_RECOMMEND_SCORE = 10
const VOICE_GAP_CODES = new Set(['voice-none', 'voice-uncovered', 'voice-traits-missing', 'age-missing', 'features-rule', 'features-simulated', 'cast-stale'])
const PORTRAIT_GAP_CODES = new Set(['portrait-none', 'portrait-uncovered', 'appearance-missing', 'age-missing', 'features-rule', 'features-simulated'])
const FALLBACK_QUERIES: Record<'voice' | 'portrait', string> = {
  voice: '通用 中文配音 音色',
  portrait: '通用 人物 肖像 正面',
}

type DimensionStatus = 'keep' | 'recommend' | 'review' | 'missing'

interface VoiceIdentity {
  roleId: string
  profileId: string
  label: string
}

interface DraftRow {
  analysis: SpeakerAnalysis
  status: CastingPlanRow['status']
  voice: VoiceProfileMatch | null
  portrait: PortraitProfileMatch | null
  voiceStatus: DimensionStatus
  portraitStatus: DimensionStatus
  keepCast: CastEntry | null
  reasons: string[]
  conflict: boolean
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function dedupeReasons(input: string[]): string[] {
  const seen = new Set<string>(), list: string[] = []
  for (const raw of input) {
    if (typeof raw !== 'string') continue
    const value = raw.trim()
    if (!value || seen.has(value)) continue
    seen.add(value); list.push(value)
  }
  return list
}

function canonical(value: unknown, seen: WeakSet<object> = new WeakSet()): string {
  if (value === null || value === undefined) return 'null'
  const kind = typeof value
  if (kind === 'string') return JSON.stringify(value)
  if (kind === 'number') return Number.isFinite(value as number) ? JSON.stringify(value) : JSON.stringify(String(value))
  if (kind === 'boolean') return value ? 'true' : 'false'
  if (kind === 'bigint') return JSON.stringify(`${String(value)}n`)
  if (kind === 'function' || kind === 'symbol') return 'null'
  const object = value as object
  if (seen.has(object)) return '"[Circular]"'
  seen.add(object)
  let result: string
  if (Array.isArray(object)) {
    result = '[' + object.map(item => canonical(item, seen)).join(',') + ']'
  } else {
    const record = object as Record<string, unknown>
    const keys = Object.keys(record).sort()
    result = '{' + keys.map(key => JSON.stringify(key) + ':' + canonical(record[key], seen)).join(',') + '}'
  }
  seen.delete(object)
  return result
}

function hashText(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9, h3 = 0x85ebca6b, h4 = 0xc2b2ae35
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ code, 0x9e3779b1)
    h3 = Math.imul(h3 + code + index, 0x85ebca77)
    h4 = Math.imul(h4 ^ (code + index), 0xc2b2ae3d)
    h1 ^= h1 >>> 13
    h2 ^= h2 >>> 15
    h3 ^= h3 >>> 16
    h4 ^= h4 >>> 13
  }
  const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0')
  return `${hex(h1)}${hex(h2)}${hex(h3)}${hex(h4)}${text.length.toString(36)}`
}

/** 本机计划指纹只输出哈希片段，不包含稿件、说话人、作品编号或授权说明明文。 */
function planKeyFor(input: unknown): string {
  let snapshot: string
  try {
    snapshot = canonical(input)
  } catch {
    snapshot = '"[UnreadableInput]"'
  }
  return `cp_${hashText(`casting-plan-v1|${snapshot}`)}`
}

function gapTextFor(speaker: SpeakerAnalysis, code: string): string {
  const gap = Array.isArray(speaker.gaps) ? speaker.gaps.find(item => item && item.code === code) : undefined
  return gap && typeof gap.text === 'string' ? gap.text.trim() : ''
}

function evaluateVoice(speaker: SpeakerAnalysis): {status: DimensionStatus; match: VoiceProfileMatch | null; reasons: string[]} {
  const eligible = speaker.voiceMatches.filter(match => match.eligible)
  const top = eligible[0] ?? null
  if (!top) {
    return {
      status: 'missing',
      match: null,
      reasons: [gapTextFor(speaker, 'voice-none') || '缺少可用的已授权声音档案：需允许声音克隆、填写授权说明，且角色库中的声音已真实定档并与档案版本一致。'],
    }
  }
  const reasons: string[] = []
  const tied = eligible.filter(match => match.score === top.score)
  const tiedTop = tied.length > 1
  const lowConfidence = top.score < MIN_RECOMMEND_SCORE
  if (tiedTop) {
    reasons.push(`声音档案最高分并列（${top.score} 分）：${tied.map(match => `${match.name}（${match.profileId}）`).join('、')}，需人工选择。`)
  }
  if (lowConfidence) {
    reasons.push(`声音档案匹配置信不足（低置信：最高 ${top.score} 分，低于自动推荐阈值 ${MIN_RECOMMEND_SCORE} 分），需人工确认。`)
  }
  if (tiedTop || lowConfidence) return {status: 'review', match: top, reasons}
  reasons.push(`推荐声音档案「${top.name}」v${top.profileRevision}（角色「${top.roleName || top.roleId}」v${top.version}，匹配 ${top.score} 分）。`)
  return {status: 'recommend', match: top, reasons}
}

function evaluatePortrait(speaker: SpeakerAnalysis): {status: DimensionStatus; match: PortraitProfileMatch | null; reasons: string[]} {
  const eligible = speaker.portraitMatches.filter(match => match.eligible)
  const top = eligible[0] ?? null
  if (!top) {
    return {
      status: 'missing',
      match: null,
      reasons: [gapTextFor(speaker, 'portrait-none') || '缺少可用的已授权肖像档案：需允许肖像复用、填写授权说明并绑定可用的肖像素材。'],
    }
  }
  const reasons: string[] = []
  const tied = eligible.filter(match => match.score === top.score)
  const tiedTop = tied.length > 1
  const lowConfidence = top.score < MIN_RECOMMEND_SCORE
  if (tiedTop) {
    reasons.push(`肖像档案最高分并列（${top.score} 分）：${tied.map(match => `${match.name}（${match.profileId}）`).join('、')}，需人工选择。`)
  }
  if (lowConfidence) {
    reasons.push(`肖像档案匹配置信不足（低置信：最高 ${top.score} 分，低于自动推荐阈值 ${MIN_RECOMMEND_SCORE} 分），需人工确认。`)
  }
  if (tiedTop || lowConfidence) return {status: 'review', match: top, reasons}
  reasons.push(`推荐肖像档案「${top.name}」v${top.profileRevision}（素材「${top.assetName || top.assetId}」，匹配 ${top.score} 分）。`)
  return {status: 'recommend', match: top, reasons}
}

function safeQuery(speaker: SpeakerAnalysis, kind: 'voice' | 'portrait', allSpeakers: string[], dialogueTexts: string[]): string {
  const options = {speaker: speaker.speaker, allSpeakers, dialogueTexts}
  let query = kind === 'voice' ? speaker.generatedQueries.voice : speaker.generatedQueries.portrait
  if (!query || queryPrivacyWarnings(query, options).length) {
    try {
      query = generateSearchQueries(speaker.features, options)[kind]
    } catch {
      query = ''
    }
  }
  if (!query || queryPrivacyWarnings(query, options).length) return FALLBACK_QUERIES[kind]
  return query
}

function isValidCastEntry(value: unknown): value is CastEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  if (typeof entry.speaker !== 'string' || !entry.speaker.trim()) return false
  if (typeof entry.roleId !== 'string' || !entry.roleId.trim()) return false
  if (typeof entry.name !== 'string' || !entry.name.trim()) return false
  if (typeof entry.version !== 'string' || !entry.version.trim()) return false
  if (entry.profileId !== undefined && typeof entry.profileId !== 'string') return false
  if (entry.profileRevision !== undefined && (typeof entry.profileRevision !== 'number' || !Number.isInteger(entry.profileRevision) || entry.profileRevision < 0)) return false
  return true
}

/** 读取作品旧选角：只要存在无效条目就标记，不把无效条目静默过滤成可写回列表。 */
function inspectExistingCast(project: SmartProjectContext | null): {entries: CastEntry[]; invalid: boolean} {
  if (!project) return {entries: [], invalid: false}
  const raw: unknown = project.voiceCast
  if (raw === undefined || raw === null) return {entries: [], invalid: false}
  if (!Array.isArray(raw)) return {entries: [], invalid: true}
  const invalid = raw.some(entry => !isValidCastEntry(entry))
  const entries = raw.filter(isValidCastEntry).map(entry => ({...entry}))
  return {entries, invalid}
}

function addOwner(target: Map<string, string[]>, key: string, speaker: string): void {
  if (!key) return
  const list = target.get(key)
  if (!list) {
    target.set(key, [speaker])
    return
  }
  if (!list.includes(speaker)) list.push(speaker)
}

function keepIdentity(draft: DraftRow): VoiceIdentity | null {
  if (draft.voiceStatus !== 'keep' || !draft.keepCast) return null
  const cast = draft.keepCast
  return {roleId: stringValue(cast.roleId), profileId: stringValue(cast.profileId), label: stringValue(cast.name) || stringValue(cast.roleId)}
}

function recommendIdentity(draft: DraftRow): VoiceIdentity | null {
  if (draft.voiceStatus !== 'recommend' || !draft.voice) return null
  return {roleId: stringValue(draft.voice.roleId), profileId: stringValue(draft.voice.profileId), label: stringValue(draft.voice.roleName) || stringValue(draft.voice.name) || stringValue(draft.voice.roleId)}
}

function candidateIdentity(draft: DraftRow): VoiceIdentity | null {
  return keepIdentity(draft) ?? (draft.voice ? {
    roleId: stringValue(draft.voice.roleId),
    profileId: stringValue(draft.voice.profileId),
    label: stringValue(draft.voice.roleName) || stringValue(draft.voice.name) || stringValue(draft.voice.roleId),
  } : null)
}

function identityConflict(own: VoiceIdentity, other: VoiceIdentity): boolean {
  return (!!own.roleId && own.roleId === other.roleId) || (!!own.profileId && own.profileId === other.profileId)
}

function conflictOwners(
  index: number,
  drafts: DraftRow[],
  ownersByRole: Map<string, string[]>,
  ownersByProfile: Map<string, string[]>,
  includeExisting: boolean,
  includeAssignments: boolean,
): string[] {
  const draft = drafts[index]
  const identity = candidateIdentity(draft)
  if (!identity) return []
  const self = draft.analysis.speaker.trim()
  const owners = new Set<string>()
  if (includeExisting) {
    if (identity.roleId) for (const owner of ownersByRole.get(identity.roleId) ?? []) if (owner !== self) owners.add(owner)
    if (identity.profileId) for (const owner of ownersByProfile.get(identity.profileId) ?? []) if (owner !== self) owners.add(owner)
  }
  if (includeAssignments) {
    for (let otherIndex = 0; otherIndex < drafts.length; otherIndex++) {
      if (otherIndex === index) continue
      const other = drafts[otherIndex]
      const otherIdentity = keepIdentity(other) ?? recommendIdentity(other)
      if (!otherIdentity) continue
      const otherSpeaker = other.analysis.speaker.trim()
      if (otherSpeaker === self) continue
      if (identityConflict(identity, otherIdentity)) owners.add(otherSpeaker)
    }
  }
  return [...owners]
}

function conflictReason(label: string, owners: string[]): string {
  return `同音色冲突：声音角色「${label || '未命名'}」与「${owners.join('、')}」重复分配，需人工确认。`
}

/** 按当前作品稿件、角色需求、授权库与已有选角生成整部作品计划；只给建议与通用检索词，不自动授权、生成或完成节点。 */
export function buildCastingPlan(input: SmartCastingInput): CastingPlan {
  const key = planKeyFor(input)
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {key, rows: [], searches: [], warnings: ['智能选角输入无效，未生成整部作品选角计划。']}
  }
  let analysis
  let projectId = ''
  let rawProject: SmartProjectContext | null = null
  let project: SmartProjectContext | null = null
  let castInspection: {entries: CastEntry[]; invalid: boolean} = {entries: [], invalid: false}
  try {
    projectId = stringValue(input.projectId)
    rawProject = input.project && typeof input.project === 'object' && !Array.isArray(input.project) ? input.project : null
    project = rawProject && rawProject.id === projectId ? rawProject : null
    castInspection = inspectExistingCast(project)
    const rawCast: unknown = project ? (project as {voiceCast?: unknown}).voiceCast : undefined
    const castShapeInvalid = !!project && rawCast !== undefined && rawCast !== null && !Array.isArray(rawCast)
    const analysisInput = castShapeInvalid ? {...input, project: {...project!, voiceCast: []}} : input
    analysis = buildSmartCasting(analysisInput)
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : '读取输入失败'
    return {key, rows: [], searches: [], warnings: [`无法生成整部作品选角计划：${message}`]}
  }
  const warnings: string[] = []
  const addWarning = (text: string) => {
    const value = typeof text === 'string' ? text.trim() : ''
    if (value && !warnings.includes(value)) warnings.push(value)
  }
  const contextMissing = !rawProject
  const contextMismatch = !!rawProject && rawProject.id !== projectId
  const existingCast = castInspection.entries
  const globalReviewReasons: string[] = []
  if (contextMissing) {
    const reason = '当前缺少作品上下文，无法核对已有选角或安全写回，需先载入当前作品并人工确认。'
    globalReviewReasons.push(reason)
    addWarning(reason)
  }
  if (contextMismatch) {
    const reason = '当前作品上下文与作品编号不一致，无法核对或保留旧选角，需重新载入作品后再确认。'
    globalReviewReasons.push(reason)
    addWarning(reason)
  }
  if (castInspection.invalid) {
    const reason = '作品旧选角包含无效条目，无法安全核对与写回，需先人工修复后再应用。'
    globalReviewReasons.push(reason)
    addWarning(reason)
  }
  if (analysis.n23.reason) addWarning(analysis.n23.reason)
  if (analysis.n23.simulated) {
    const reason = '角色需求建议来自模拟测试模型，仅供演练，需人工核对，不能自动应用。'
    globalReviewReasons.push(reason)
    addWarning('当前角色建议来自模拟测试模型，仅供演练，不能作为真实匹配结论，需人工核对。')
  }
  if (analysis.n23.stale) {
    const reason = analysis.n23.reason ? `角色需求建议已过期或与当前稿不一致（${analysis.n23.reason}），需人工确认。` : '角色需求建议已过期或与当前稿不一致，需人工确认。'
    globalReviewReasons.push(reason)
  }

  const ownersByRole = new Map<string, string[]>()
  const ownersByProfile = new Map<string, string[]>()
  for (const entry of existingCast) {
    const speaker = entry.speaker.trim()
    if (!speaker) continue
    addOwner(ownersByRole, stringValue(entry.roleId), speaker)
    addOwner(ownersByProfile, stringValue(entry.profileId), speaker)
  }

  const drafts: DraftRow[] = []
  for (const speaker of analysis.speakers) {
    const existing = speaker.cast
    const castValid = !!existing && !speaker.castStatus.stale && speaker.castStatus.tone !== 'warning'
    if (castValid && existing) {
      const linkedProfileId = stringValue(existing.profileId)
      let voice: VoiceProfileMatch | null = null
      let portrait: PortraitProfileMatch | null = null
      const reasons: string[] = []
      if (linkedProfileId) {
        voice = speaker.voiceMatches.find(match => match.profileId === linkedProfileId && match.profileRevision === existing.profileRevision && match.eligible) ?? null
        const portraitMatch = speaker.portraitMatches.find(match => match.profileId === linkedProfileId && match.eligible) ?? null
        portrait = portraitMatch
        reasons.push(`保留已有有效选角：${existing.name || existing.roleId} v${existing.version}（关联角色档案 ${linkedProfileId} v${existing.profileRevision}）。`)
        if (portraitMatch) reasons.push(`沿用关联角色档案肖像「${portraitMatch.name}」v${portraitMatch.profileRevision}。`)
        else reasons.push('关联角色档案暂无可用授权肖像，需补充肖像素材或人工确认。')
      } else {
        reasons.push(`保留已有有效旧选角：${existing.name || existing.roleId} v${existing.version}（未关联个人角色档案，按旧字段核对有效，不自动替换）。`)
        reasons.push('旧选角未关联角色档案，肖像需人工确认。')
      }
      drafts.push({
        analysis: speaker,
        status: 'keep',
        voice,
        portrait,
        voiceStatus: 'keep',
        portraitStatus: portrait ? 'keep' : 'missing',
        keepCast: {...existing},
        reasons,
        conflict: false,
      })
      continue
    }

    const voiceEval = evaluateVoice(speaker)
    const portraitEval = evaluatePortrait(speaker)
    let voiceStatus = voiceEval.status
    let portraitStatus = portraitEval.status
    const reasons = [...voiceEval.reasons, ...portraitEval.reasons]
    if (existing) reasons.push(`旧选角已过期或不可用：${speaker.castStatus.message || '需人工重新确认'}，不会自动替换。`)
    if (speaker.source.simulated) {
      if (voiceStatus === 'recommend') voiceStatus = 'review'
      if (portraitStatus === 'recommend') portraitStatus = 'review'
      reasons.push('当前角色特征来自模拟测试模型，匹配仅供演练，需人工核对。')
    }
    if (globalReviewReasons.length) reasons.push(...globalReviewReasons)

    let status: CastingPlanRow['status']
    if (globalReviewReasons.length > 0 || !!existing || speaker.source.simulated || voiceStatus === 'review') status = 'review'
    else if (voiceStatus === 'recommend') status = 'recommend'
    else status = 'missing'
    // 低置信或并列的肖像不当作确定建议，只保留人工核对原因与检索缺口，不阻塞可用的声音批量应用。
    const portrait = portraitStatus === 'recommend' ? portraitEval.match : null

    drafts.push({
      analysis: speaker,
      status,
      voice: voiceEval.match,
      portrait,
      voiceStatus,
      portraitStatus,
      keepCast: null,
      reasons,
      conflict: false,
    })
  }

  for (let index = 0; index < drafts.length; index++) {
    const draft = drafts[index]
    if (draft.keepCast) {
      const identity = keepIdentity(draft)
      if (identity) {
        const owners = conflictOwners(index, drafts, ownersByRole, ownersByProfile, true, false)
        if (owners.length) {
          draft.conflict = true
          draft.status = 'review'
          draft.reasons.push(conflictReason(identity.label, owners))
        }
      }
      continue
    }
    if (recommendIdentity(draft)) {
      const identity = recommendIdentity(draft)!
      const owners = conflictOwners(index, drafts, ownersByRole, ownersByProfile, true, true)
      if (owners.length) {
        draft.conflict = true
        draft.status = 'review'
        draft.reasons.push(conflictReason(identity.label, owners))
      }
      continue
    }
    if (draft.voice && draft.voiceStatus === 'review') {
      const identity = candidateIdentity(draft)
      if (identity) {
        const owners = conflictOwners(index, drafts, ownersByRole, ownersByProfile, true, true)
        if (owners.length) {
          draft.conflict = true
          draft.reasons.push(conflictReason(identity.label, owners))
        }
      }
    }
  }

  const allSpeakers = analysis.speakers.map(speaker => speaker.speaker)
  const dialogueTexts = analysis.lines.map(line => line.text)
  const rows: CastingPlanRow[] = []
  const searches: CastingSearch[] = []

  for (const draft of drafts) {
    const speaker = draft.analysis
    const reasons = [...draft.reasons]
    const voiceGaps = speaker.gaps.filter(gap => VOICE_GAP_CODES.has(gap.code))
    const portraitGaps = speaker.gaps.filter(gap => PORTRAIT_GAP_CODES.has(gap.code))
    if (draft.voiceStatus !== 'keep' && draft.voiceStatus !== 'recommend') {
      for (const gap of voiceGaps) reasons.push(gap.text)
    }
    if (draft.portraitStatus !== 'keep' && draft.portraitStatus !== 'recommend') {
      for (const gap of portraitGaps) reasons.push(gap.text)
    }

    const voiceNeedsSearch = (draft.voiceStatus !== 'keep' && draft.voiceStatus !== 'recommend') || voiceGaps.length > 0 || (draft.conflict && draft.voiceStatus === 'recommend')
    const portraitNeedsSearch = (draft.portraitStatus !== 'keep' && draft.portraitStatus !== 'recommend') || portraitGaps.length > 0
    if (voiceNeedsSearch) {
      searches.push({speaker: speaker.speaker, kind: 'voice', query: safeQuery(speaker, 'voice', allSpeakers, dialogueTexts)})
    }
    if (portraitNeedsSearch) {
      searches.push({speaker: speaker.speaker, kind: 'portrait', query: safeQuery(speaker, 'portrait', allSpeakers, dialogueTexts)})
    }

    const finalReasons = dedupeReasons(reasons)
    if (!finalReasons.length) finalReasons.push('已生成整部作品选角计划，请人工核对。')
    const row: CastingPlanRow = {
      speaker: speaker.speaker,
      status: draft.status,
      voice: draft.voice,
      portrait: draft.portrait,
      reasons: finalReasons,
    }
    rows.push(row)
    if (row.status === 'review') addWarning(`「${row.speaker}」需人工判断：${row.reasons[0] || '请核对匹配结果'}`)
    else if (row.status === 'missing') addWarning(`「${row.speaker}」缺少可用匹配：${row.reasons[0] || '请补充授权素材或检索'}`)
  }

  return {key, rows, searches, warnings}
}

function duplicateError(name: string, roleLabel: string, owner: string): {ok: false; error: string} {
  return {ok: false, error: `不能重复分配声音角色「${roleLabel || name}」：「${owner}」已使用相同音色，请人工确认。`}
}

/** 仅批量应用计划中明确推荐且当前仍有授权的选角；保留无关旧选角，拒绝隐式替换、重复分配、需人工判断或无依据项。 */
export function prepareCastingBatch(
  input: SmartCastingInput,
  planKey: string,
  speakers: string[],
): {ok: true; cast: CastEntry[]} | {ok: false; error: string} {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {ok: false, error: '选角输入无效，无法准备批量选角'}
    if (typeof planKey !== 'string' || !planKey.trim()) return {ok: false, error: '缺少选角计划标识，请重新生成选角计划后再应用'}
    if (!Array.isArray(speakers) || speakers.length === 0) return {ok: false, error: '请选择至少一位需要应用选角的说话人'}
    const selected: string[] = []
    const seen = new Set<string>()
    for (const raw of speakers) {
      if (typeof raw !== 'string') return {ok: false, error: '批量选角的说话人格式无效'}
      const name = raw.trim()
      if (!name) return {ok: false, error: '批量选角的说话人不能为空'}
      if (name.length > 100) return {ok: false, error: '批量选角的说话人名称过长'}
      if (seen.has(name)) return {ok: false, error: `说话人「${name}」重复选择，不能重复分配选角`}
      seen.add(name)
      selected.push(name)
    }
    const projectId = stringValue(input.projectId)
    const rawProject = input.project && typeof input.project === 'object' && !Array.isArray(input.project) ? input.project : null
    if (!rawProject) return {ok: false, error: '缺少当前作品上下文，无法核对并写回选角，请先载入作品后再应用'}
    if (rawProject.id !== projectId) return {ok: false, error: '作品已切换或作品上下文不匹配，请重新分析后再应用选角'}
    const project = rawProject
    const plan = buildCastingPlan(input)
    if (plan.key !== planKey.trim()) return {ok: false, error: '选角计划已过期：稿件、作品、版本、授权、候选或选角已变化，请重新生成后再应用'}
    const castInspection = inspectExistingCast(project)
    if (castInspection.invalid) return {ok: false, error: '作品旧选角包含无效条目，不能静默过滤或覆盖写回；请先人工修复后再批量应用'}
    const rowBySpeaker = new Map<string, CastingPlanRow>()
    for (const row of plan.rows) rowBySpeaker.set(row.speaker, row)
    const existingCast: CastEntry[] = castInspection.entries.map(entry => ({...entry}))

    for (const name of selected) {
      const row = rowBySpeaker.get(name)
      if (!row) return {ok: false, error: `说话人「${name}」不在当前作品台词或选角计划中，无法应用选角`}
      const existing = existingCast.find(entry => entry.speaker.trim() === name)
      if (existing) return {ok: false, error: `说话人「${name}」已有旧选角，不能隐式替换；如已过期或需更换，请人工确认后单独处理`}
      if (row.status === 'keep') return {ok: false, error: `说话人「${name}」已有有效旧选角，不能隐式替换`}
      if (row.status === 'review') return {ok: false, error: `说话人「${name}」需人工判断，不能批量应用：${row.reasons.join('；') || '请重新分析并人工确认'}`}
      if (row.status === 'missing') return {ok: false, error: `说话人「${name}」缺少可用匹配，不能批量应用：${row.reasons.join('；') || '请先补充已授权素材'}`}
      if (!row.voice) return {ok: false, error: `说话人「${name}」没有可应用的推荐声音档案`}
      if (!row.voice.eligible) return {ok: false, error: `说话人「${name}」推荐的声音档案当前不可用或未授权`}
    }

    const analysis = buildSmartCasting(input)
    const usedRoles = new Map<string, string>()
    const usedProfiles = new Map<string, string>()
    for (const entry of existingCast) {
      const owner = entry.speaker.trim()
      if (!owner) continue
      if (entry.roleId && !usedRoles.has(entry.roleId)) usedRoles.set(entry.roleId, owner)
      if (entry.profileId && !usedProfiles.has(entry.profileId)) usedProfiles.set(entry.profileId, owner)
    }

    const newEntries: CastEntry[] = []
    for (const name of selected) {
      const row = rowBySpeaker.get(name)!
      const match = row.voice!
      const guard = checkCastApplication({
        projectId: analysis.projectId,
        expectedProjectId: projectId,
        key: analysis.key,
        expectedKey: analysis.key,
        profileId: match.profileId,
        profileRevision: match.profileRevision,
        speaker: name,
        profiles: input.profiles ?? [],
        voices: input.voices ?? [],
      })
      if (!guard.ok || !guard.entry) return {ok: false, error: guard.error || `说话人「${name}」的选角校验失败，无法应用`}
      const entry = guard.entry
      if (entry.roleId !== match.roleId || entry.version !== match.version || entry.profileId !== match.profileId || entry.profileRevision !== match.profileRevision) {
        return {ok: false, error: `说话人「${name}」的推荐选角已变化，请重新生成选角计划后再应用`}
      }
      const roleOwner = usedRoles.get(entry.roleId)
      if (roleOwner) return duplicateError(name, entry.name || entry.roleId, roleOwner)
      const profileOwner = entry.profileId ? usedProfiles.get(entry.profileId) : undefined
      if (profileOwner) return duplicateError(name, entry.name || entry.roleId, profileOwner)
      usedRoles.set(entry.roleId, name)
      if (entry.profileId) usedProfiles.set(entry.profileId, name)
      newEntries.push({...entry})
    }

    return {ok: true, cast: [...existingCast, ...newEntries]}
  } catch (error) {
    return {ok: false, error: error instanceof Error && error.message ? `准备批量选角失败：${error.message}` : '准备批量选角失败'}
  }
}
