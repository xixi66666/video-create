import type { AgentRun } from './agent-api.ts'
import type { Catalog, NodeDefinition, ReviewRisk } from './domain.ts'
import { resolvePolicyConsultants, reviewPolicyOf, reviewRiskLabel } from './review-policy.ts'

export interface ExpertNode extends NodeDefinition {
  executorKind?: string
  manualFallback?: string
  implementationStatus?: string
}

export interface ExpertAgent {
  id: string
  name: string
  responsibility: string
}

export type ReviewModeKind = 'TEXT' | 'PLAN_ONLY' | 'MANUAL_MEDIA'

export interface NodeReviewMode {
  kind: ReviewModeKind
  label: string
  summary: string
  note: string
}

export const manualMediaNodes = ['N28', 'N36', 'N37'] as const

export function requiresManualMedia(nodeId: string): boolean {
  return (manualMediaNodes as readonly string[]).includes(nodeId)
}

export function reviewMode(nodeId: string, node: Pick<ExpertNode, 'executorKind'>): NodeReviewMode {
  if (requiresManualMedia(nodeId)) {
    return {
      kind: 'MANUAL_MEDIA',
      label: '人工媒体核验',
      summary: 'Agent 只交付文字意见或检查清单；本节点原件仍须由人工测量、试听或看片并签收。',
      note: '请在下方「原件质检」选择原件，完成技术测量和人工结论；文字草稿不能替代原件核验。',
    }
  }
  const planOnly = !!node.executorKind && node.executorKind !== 'AGENT'
  if (planOnly) {
    return {
      kind: 'PLAN_ONLY',
      label: '仅方案',
      summary: 'Agent 只交付制作方案或检查清单；本节点不会自动拍摄、生成、剪辑、上传或发布。',
      note: '方案和清单仍需人工执行并核对真实材料，不能计为已生成媒体或已发布。',
    }
  }
  return {
    kind: 'TEXT',
    label: '文本产物',
    summary: 'Agent 只交付文字草稿；须人工核对事实与来源、采纳并亲自确认完成后才生效。',
    note: '专家候选不等于已通过人工核对，测试模型产物也不能作为真实交付。',
  }
}

export const responsibilityLevelText: Record<string, string> = {
  A: '规则明确后可自动执行',
  B: '人机协作',
  C: '由你主导',
}

export interface NodeContextCheck {
  label: string
  text: string
}

export interface NodeContextPolicyCheck {
  index: number
  criterion: string
  evidence: string
  repair: string
}

export interface NodeContext {
  roleId: string
  roleName: string
  roleResponsibility: string
  roleOverridden: boolean
  responsibility: string
  responsibilityLabel: string
  standard: string
  checkItems: NodeContextCheck[]
  requiredFields: string[]
  hasReviewPolicy: boolean
  risk?: ReviewRisk
  riskLabel: string
  policyChecks: NodeContextPolicyCheck[]
}

export function nodeContext(node: ExpertNode, catalog: Catalog, effectiveRoleId?: string, roleOverridden = false): NodeContext {
  const roleId = effectiveRoleId || node.agentRole
  const role = catalog.agents.find(agent => agent.id === roleId) as ExpertAgent | undefined
  const checkItems: NodeContextCheck[] = []
  if (node.humanAction?.trim()) checkItems.push({ label: '人工检查与决定', text: node.humanAction.trim() })
  if (node.reworkAction?.trim()) checkItems.push({ label: '返工时', text: node.reworkAction.trim() })
  if (!checkItems.length) checkItems.push({ label: '检查内容', text: '按节点标准人工核对交付内容、来源与依据。' })
  const responsibility = node.responsibility || ''
  const policy = reviewPolicyOf(node)
  const policyChecks: NodeContextPolicyCheck[] = (policy?.checks ?? []).map((check, index) => ({
    index,
    criterion: check.criterion,
    evidence: check.evidence,
    repair: check.repair,
  }))
  return {
    roleId,
    roleName: role?.name ?? roleId,
    roleResponsibility: role?.responsibility ?? `目录中未找到角色 ${roleId} 的职责说明。`,
    roleOverridden,
    responsibility,
    responsibilityLabel: responsibilityLevelText[responsibility] ?? '按节点责任级别执行',
    standard: node.acceptanceCriteria?.trim() || '节点目录未提供验收标准，请人工核对交付依据。',
    checkItems,
    requiredFields: [...(node.output?.requiredFields ?? [])],
    hasReviewPolicy: !!policy,
    ...(policy ? { risk: policy.risk, riskLabel: reviewRiskLabel(policy.risk) } : { riskLabel: reviewRiskLabel(undefined) }),
    policyChecks,
  }
}

export type PrecheckLevel = 'pass' | 'warn' | 'fail' | 'info'

export interface PrecheckItem {
  code: string
  level: PrecheckLevel
  title: string
  detail?: string
}

export interface PrecheckOptions {
  savedDraft?: string
  n23Script?: string
}

export interface PrecheckSummary {
  level: 'fail' | 'warn' | 'pass'
  label: string
  fail: number
  warn: number
}

const productionScriptNodes = ['N22', 'N23', 'N24'] as const
const productionScriptFields = ['purpose', 'cameraPosition', 'composition', 'cameraMovement', 'continuity', 'startState', 'endState'] as const
const episodeHeading = /^第\s*[0-9一二三四五六七八九十百零]+\s*集(?:[：:、 .\-].*)?$/
const spokenLine = /^([^：:]{1,100})[：:]\s*(.+)$/
const shotIdPattern = /^[\p{L}\p{N}_.-]{1,100}$/u
const pointerPattern = /^(?:(?:待补(?:充)?|待填写|占位(?:符)?|同上|tbd|todo|placeholder)[。.!！…\s]*|(?:(?:请)?(?:详见|参见|见|参考)|see|refer to)\s*[:：]?\s*(?:附件|上文|下文|原稿|原文|脚本|正文|分镜|台词|[A-Za-z0-9_./\\-]+\.(?:json|txt|md|srt|docx?)|https?:\/\/).*|[A-Za-z0-9_./\\-]+\.(?:json|txt|md|srt|docx?)(?:\s+.*)?|\/api\/v1\/files\/\S+|https?:\/\/\S+)$/i
const placeholderPattern = /(【测试[^】]*】|测试正文|测试材料|示例产物[：:]|仅用于演示|待补充|待填写|占位(?:符|内容|文本)|TODO|TBD|placeholder)/gi

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isPointer(value: string): boolean {
  return pointerPattern.test(value.trim())
}

function isProse(value: unknown): value is string {
  return isText(value) && !isPointer(value)
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2147483647
}

function isMissingField(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim())
}

function hasOwn(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key)
}

function normalizeDraft(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
}

function looksLikeObjectBody(value: string): boolean {
  for (const char of value) {
    if (/\s/.test(char)) continue
    return char === '"' || char === '}' || char === "'"
  }
  return false
}

function looksLikeArrayBody(value: string): boolean {
  for (const char of value) {
    if (/\s/.test(char)) continue
    return char === '{' || char === '[' || char === '"' || char === ']' || char === '-' || char === 't' || char === 'f' || char === 'n' || (char >= '0' && char <= '9')
  }
  return false
}

type JsonParseResult = { ok: true; value: unknown } | { ok: false }

function tryParseJson(raw: string): JsonParseResult {
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false }
  }
}

function inspectField(value: unknown, path: string, issues: string[]): void {
  if (value === null || value === undefined) {
    issues.push(`字段 ${path} 不能为空值`)
    return
  }
  if (typeof value === 'string') {
    if (!value.trim()) issues.push(`字段 ${path} 不能为空白`)
    return
  }
  if (typeof value === 'number' || typeof value === 'boolean') return
  if (Array.isArray(value)) {
    if (!value.length) {
      issues.push(`字段 ${path} 不能为空集合`)
      return
    }
    value.forEach((entry, index) => inspectField(entry, `${path}[${index}]`, issues))
    return
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
    if (!keys.length) {
      issues.push(`字段 ${path} 不能为空集合`)
      return
    }
    for (const key of keys) inspectField(value[key], `${path}.${key}`, issues)
  }
}

function intersectsRequired(object: Record<string, unknown>, required: string[]): boolean {
  const names = new Set(required)
  return Object.keys(object).some(key => names.has(key))
}

function structuredFieldItems(object: Record<string, unknown>, required: string[]): PrecheckItem[] {
  const issues: string[] = []
  const missing: string[] = []
  const checkFields = (target: Record<string, unknown>) => {
    for (const key of required) {
      if (!hasOwn(target, key)) {
        missing.push(key)
        issues.push(`缺少必填字段：${key}`)
        continue
      }
      inspectField(target[key], key, issues)
    }
  }
  if (hasOwn(object, 'fields') && !required.every(key => hasOwn(object, key))) {
    const fields = object.fields
    if (!isRecord(fields)) {
      issues.push('结构化产物字段有误：fields 须为 JSON 对象')
    } else {
      checkFields(fields)
    }
  } else {
    checkFields(object)
  }
  if (!issues.length) {
    if (!required.length) return []
    return [{
      code: 'required-fields',
      level: 'pass',
      title: `结构化字段齐全（${required.join('、')}）`,
      detail: '已检查字段存在、非空集合与嵌套值；内容是否真实充分仍需人工核对。',
    }]
  }
  if (issues.every(issue => issue.startsWith('缺少必填字段：'))) {
    return [{
      code: 'required-fields',
      level: 'fail',
      title: `缺少必填字段：${missing.join('、')}`,
      detail: '请补齐非空值后再核对或保存完成。',
    }]
  }
  return [{
    code: 'required-fields',
    level: 'fail',
    title: '结构化产物字段有误',
    detail: `${issues.slice(0, 6).join('；')}${issues.length > 6 ? `；另 ${issues.length - 6} 项` : ''}。请补齐非空字段后再核对或保存完成。`,
  }]
}

function extractTrailingObject(text: string): { object?: Record<string, unknown>; error?: 'json' | 'object' } {
  const separator = text.lastIndexOf('\n\n')
  if (separator >= 0) {
    let start = separator + 2
    while (start < text.length && /\s/.test(text[start])) start++
    if (start < text.length && text[start] === '{' && looksLikeObjectBody(text.slice(start + 1))) {
      const parsed = tryParseJson(text.slice(start))
      if (!parsed.ok) return { error: 'json' }
      return isRecord(parsed.value) ? { object: parsed.value } : { error: 'object' }
    }
  }
  let invalidLineStart = false
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== '{') continue
    const lineStart = text.lastIndexOf('\n', index - 1) + 1
    if (lineStart === 0) continue
    let onlyIndent = true
    for (let cursor = lineStart; cursor < index; cursor++) {
      if (!/\s/.test(text[cursor])) {
        onlyIndent = false
        break
      }
    }
    if (!onlyIndent) continue
    const suffix = text.slice(index)
    if (!looksLikeObjectBody(suffix.slice(1))) continue
    const parsed = tryParseJson(suffix)
    if (parsed.ok && isRecord(parsed.value)) return { object: parsed.value }
    invalidLineStart = true
  }
  if (invalidLineStart && text.endsWith('}')) return { error: 'json' }
  return {}
}

function plainTextItem(required: string[]): PrecheckItem {
  return required.length
    ? {
        code: 'free-text',
        level: 'info',
        title: '自由文本草稿',
        detail: `未按 JSON 结构化填写；请人工核对交付字段：${required.join('、')}。本地预检不判断自由文本内容是否满足字段。`,
      }
    : { code: 'free-text', level: 'info', title: '自由文本草稿', detail: '本地预检不判断自由文本内容是否满足节点标准。' }
}

function dialogueRow(row: unknown, label: string, issues: string[]): { speaker: string; text: string } | undefined {
  if (!isRecord(row)) {
    issues.push(`${label}须为对象`)
    return undefined
  }
  let ok = true
  const speaker = row.speaker
  const text = row.text
  if (!isText(speaker) || isPointer(speaker)) {
    issues.push(`${label}的 speaker 须填写实际说话人`)
    ok = false
  } else if (speaker.trim().length > 100 || /[：:\r\n]/.test(speaker.trim())) {
    issues.push(`${label}的说话人无效`)
    ok = false
  }
  if (!isText(text) || isPointer(text)) {
    issues.push(`${label}的 text 须填写实际台词`)
    ok = false
  } else if (/[\r\n]/.test(text.trim())) {
    issues.push(`${label}的每句台词须单列`)
    ok = false
  }
  return ok ? { speaker: (speaker as string).trim(), text: (text as string).trim() } : undefined
}

function spokenRows(script: string): { speaker: string; text: string }[] {
  const rows: { speaker: string; text: string }[] = []
  for (const raw of script.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || episodeHeading.test(line)) continue
    const match = spokenLine.exec(line)
    if (!match || isPointer(line)) continue
    const speaker = match[1].trim()
    const text = match[2].trim()
    if (speaker && text && !isPointer(speaker) && !isPointer(text)) rows.push({ speaker, text })
  }
  return rows
}

function checkN22(data: Record<string, unknown>, missing: string[]): string[] {
  const issues: string[] = []
  if (!missing.includes('segments')) {
    const segments = data.segments
    if (!Array.isArray(segments) || !segments.length) {
      issues.push('segments 须为非空数组')
    } else {
      const ids = new Set<string>()
      let lineCount = 0
      segments.forEach((value, index) => {
        const label = `第 ${index + 1} 段`
        if (!isRecord(value)) {
          issues.push(`${label}须为对象`)
          return
        }
        const id = value.id
        if (!isProse(id)) issues.push(`${label}缺少有效编号`)
        else if (ids.has(id.trim())) issues.push(`${label}编号重复：${id.trim()}`)
        else ids.add(id.trim())
        for (const key of ['action', 'transition']) {
          if (!isProse(value[key])) issues.push(`${label}的 ${key} 须填写实际内容`)
        }
        if (value.dialogue !== undefined) {
          if (!Array.isArray(value.dialogue)) issues.push(`${label}的 dialogue 须为数组`)
          else {
            value.dialogue.forEach((entry, lineIndex) => {
              if (dialogueRow(entry, `${label}的第 ${lineIndex + 1} 句台词`, issues)) lineCount++
            })
          }
        }
      })
      if (lineCount === 0 && !isProse(data.noDialogueReason)) issues.push('全片无对白时须填写 noDialogueReason 说明原因')
    }
  }
  if (data.claims !== undefined && !Array.isArray(data.claims)) issues.push('claims 须为数组')
  if (!missing.includes('sourceRefs')) {
    const refs = data.sourceRefs
    if (!Array.isArray(refs) || !refs.length) issues.push('sourceRefs 须填写出处或原创说明')
    else if (refs.some(item => !isText(item))) issues.push('sourceRefs 每项须为非空文本')
  }
  if (!missing.includes('estimatedDurationMs') && !isPositiveInteger(data.estimatedDurationMs)) {
    issues.push('estimatedDurationMs 须为正整数（毫秒）')
  }
  return issues
}

function checkN23(data: Record<string, unknown>, missing: string[]): string[] {
  const issues: string[] = []
  if (!missing.includes('spokenScript')) {
    const script = data.spokenScript
    if (typeof script !== 'string') {
      issues.push('spokenScript 须为文本')
    } else {
      let position = 0
      let lines = 0
      for (const raw of script.split(/\r?\n/)) {
        position++
        const line = raw.trim()
        if (!line || episodeHeading.test(line)) continue
        const match = spokenLine.exec(line)
        if (!match || isPointer(line)) {
          issues.push(`第 ${position} 行须填写「说话人：台词正文」`)
          continue
        }
        const before = issues.length
        if (dialogueRow({ speaker: match[1], text: match[2] }, `第 ${position} 行`, issues) && issues.length === before) lines++
      }
      if (lines === 0 && !issues.length) {
        if (script.trim()) issues.push('spokenScript 只有标题，缺少台词正文')
        else if (!isProse(data.noDialogueReason)) issues.push('全片无对白时须填写 noDialogueReason 说明原因')
      }
    }
  }
  if (!missing.includes('timingEstimate') && !isPositiveInteger(data.timingEstimate)) issues.push('timingEstimate（秒）须为正整数')
  if (data.pronunciationGuide !== undefined && !Array.isArray(data.pronunciationGuide)) issues.push('pronunciationGuide 须为数组')
  if (data.previewRefs !== undefined && !Array.isArray(data.previewRefs)) issues.push('previewRefs 须为数组')
  return issues
}

function checkN24(data: Record<string, unknown>, missing: string[], n23Script?: string): string[] {
  const issues: string[] = []
  const ids = new Set<string>()
  const covered = new Set<number>()
  let expectedLines: { speaker: string; text: string }[] | undefined
  if (n23Script?.trim()) {
    try {
      const parsed: unknown = JSON.parse(n23Script)
      if (isRecord(parsed) && typeof parsed.spokenScript === 'string') expectedLines = spokenRows(parsed.spokenScript)
    } catch {
      expectedLines = undefined
    }
  }
  const knownLines = expectedLines
  if (!missing.includes('shots')) {
    const shots = data.shots
    if (!Array.isArray(shots) || !shots.length) {
      issues.push('shots 须为非空数组')
    } else {
      shots.forEach((value, index) => {
        const label = `第 ${index + 1} 镜`
        if (!isRecord(value)) {
          issues.push(`${label}须为对象`)
          return
        }
        const id = value.id
        const idText = isText(id) ? id.trim() : ''
        const validId = !!idText && shotIdPattern.test(idText)
        if (!validId) issues.push(`${label}缺少有效镜号`)
        else if (ids.has(idText)) issues.push(`${label}镜号重复：${idText}`)
        else ids.add(idText)
        const shotLabel = validId ? `镜头 ${idText}` : label
        for (const key of ['action', 'framing', 'transition']) {
          if (!isProse(value[key])) issues.push(`${shotLabel}的 ${key} 须填写实际内容`)
        }
        if (!isText(value.source)) issues.push(`${shotLabel}缺少 source`)
        if (!isPositiveInteger(value.durationMs)) issues.push(`${shotLabel}的 durationMs 须为正整数`)
        if (value.prompt !== undefined && !isProse(value.prompt)) issues.push(`${shotLabel}的 prompt 须填写实际内容`)
        if (value.performance !== undefined) {
          if (!Array.isArray(value.performance)) issues.push(`${shotLabel}的 performance 须为数组`)
          else {
            value.performance.forEach((entry, entryIndex) => {
              const entryLabel = `${shotLabel}的表演第 ${entryIndex + 1} 条`
              if (!isRecord(entry)) {
                issues.push(`${entryLabel}须为对象`)
                return
              }
              for (const key of ['actor', 'cue', 'action']) {
                if (!isText(entry[key])) issues.push(`${entryLabel}的 ${key} 不能为空`)
              }
            })
          }
        }
        if (value.productionSpec !== undefined) {
          if (!isRecord(value.productionSpec)) issues.push(`${shotLabel}的 productionSpec 须为对象`)
          else {
            const spec = value.productionSpec
            if ('keyShot' in spec && typeof spec.keyShot !== 'boolean') issues.push(`${shotLabel}的 productionSpec.keyShot 须为布尔值`)
            for (const key of productionScriptFields) {
              if (key in spec && typeof spec[key] !== 'string') issues.push(`${shotLabel}的 productionSpec.${key} 须为字符串`)
            }
            if (spec.keyShot === true && (!isText(spec.endState) || isPointer(String(spec.endState)))) {
              issues.push(`${shotLabel}标记为关键镜，请填写 productionSpec.endState 结束画面`)
            }
          }
        }
        if (value.dialogue !== undefined) {
          if (!Array.isArray(value.dialogue)) issues.push(`${shotLabel}的 dialogue 须为数组`)
          else {
            value.dialogue.forEach((entry, entryIndex) => {
              const lineLabel = `${shotLabel}的对白第 ${entryIndex + 1} 句`
              if (!isRecord(entry)) {
                issues.push(`${lineLabel}须为对象`)
                return
              }
              const row = dialogueRow(entry, lineLabel, issues)
              const line = entry.line
              if (!isPositiveInteger(line)) {
                issues.push(`${lineLabel}的 line 须为正整数行号`)
                return
              }
              if (knownLines) {
                const expected = knownLines[line - 1]
                if (!row || !expected || row.speaker !== expected.speaker || row.text !== expected.text) {
                  issues.push(`${lineLabel}与 N23 第 ${line} 句不一致`)
                }
              }
              covered.add(line)
            })
          }
        }
      })
      if (knownLines?.length) {
        const missingCount = knownLines.filter((_, lineIndex) => !covered.has(lineIndex + 1)).length
        if (missingCount > 0) issues.push(`尚有 ${missingCount} 句 N23 台词未分配到镜头`)
      }
    }
  }
  if (data.assetNeeds !== undefined && !Array.isArray(data.assetNeeds)) issues.push('assetNeeds 须为数组')
  if (!missing.includes('styleGuideRef') && !isProse(data.styleGuideRef)) issues.push('styleGuideRef 须填写实际引用')
  for (const key of ['animaticRef', 'hardShotTest']) {
    if (missing.includes(key)) continue
    const value = data[key]
    if (!isProse(value)) issues.push(`${key} 须填写实际材料，或说明不适用原因`)
    else if (/^不适用[。.!！：:\s]*$/.test(value.trim())) issues.push(`${key} 不能只写“不适用”，须说明原因`)
  }
  return issues
}

export function localPrecheck(node: ExpertNode, draft: string, options: PrecheckOptions = {}): PrecheckItem[] {
  const items: PrecheckItem[] = []
  const raw = String(draft ?? '')
  const trimmed = normalizeDraft(raw)
  if (options.savedDraft !== undefined && String(options.savedDraft) !== raw) {
    items.push({
      code: 'unsaved-draft',
      level: 'info',
      title: '当前为未保存草稿',
      detail: '本地预检基于编辑区当前文字；保存后才会写入节点草稿。',
    })
  }
  if (!trimmed) {
    items.push({
      code: 'draft-empty',
      level: 'fail',
      title: '草稿为空',
      detail: '请填写、导入产物，或经人工采纳专家候选后再核对。',
    })
    if (requiresManualMedia(node.id)) {
      items.push({
        code: 'manual-media',
        level: 'info',
        title: '人工媒体核验另行确认',
        detail: '文字草稿之外，还需在下方「原件质检」选择原件、测量并保存人工签收。',
      })
    }
    return items
  }
  const required = node.output?.requiredFields ?? []
  const production = (productionScriptNodes as readonly string[]).includes(node.id)
  if (trimmed.startsWith('{')) {
    const parsed = tryParseJson(trimmed)
    if (!parsed.ok) {
      items.push({
        code: 'json-parse',
        level: 'fail',
        title: production ? 'JSON 格式无法解析' : '结构化产物 JSON 格式有误',
        detail: production
          ? '草稿以 { 开头但不是有效 JSON。请修正格式；N22—N24 完成前须按 JSON 制作稿合同填写。'
          : '请检查括号、引号、逗号与字段名。',
      })
    } else if (!isRecord(parsed.value)) {
      items.push({ code: 'json-object', level: 'fail', title: '结构化产物须为 JSON 对象', detail: '请检查最外层结构。' })
    } else {
      const parsedObject = parsed.value
      if (production) {
        const missing = required.filter(key => isMissingField(parsedObject[key]))
        if (missing.length) {
          items.push({
            code: 'required-fields',
            level: 'fail',
            title: `缺少必填字段：${missing.join('、')}`,
            detail: '请补齐非空值后再核对或保存完成。',
          })
        } else if (required.length) {
          items.push({
            code: 'required-fields',
            level: 'pass',
            title: `结构化字段齐全（${required.join('、')}）`,
            detail: '仅检查字段存在且非空，内容是否真实充分仍需人工核对。',
          })
        }
        const issues = node.id === 'N22'
          ? checkN22(parsedObject, missing)
          : node.id === 'N23'
            ? checkN23(parsedObject, missing)
            : checkN24(parsedObject, missing, options.n23Script)
        const unique = [...new Set(issues)]
        if (unique.length) {
          items.push({
            code: 'production-script',
            level: 'fail',
            title: `${node.id} 制作稿本地检查发现 ${unique.length} 项`,
            detail: `${unique.slice(0, 4).join('；')}${unique.length > 4 ? `；另 ${unique.length - 4} 项` : ''}。正式完成时仍以系统合同校验为准。`,
          })
        } else if (!missing.length) {
          items.push({
            code: 'production-script',
            level: 'pass',
            title: `${node.id} 制作稿基础结构通过本地检查`,
            detail: options.n23Script?.trim() ? '已核对基本结构与 N23 台词行号；正式完成时仍以系统合同校验为准。' : '仅检查基本结构；N23 台词逐句对应关系在提供 N23 已完成产物后再核对，正式完成时仍以系统合同校验为准。',
          })
        }
      } else {
        items.push(...structuredFieldItems(parsedObject, required))
      }
    }
  } else if (trimmed.startsWith('[')) {
    if (production) {
      items.push({
        code: 'json-object',
        level: 'fail',
        title: '当前草稿以数组开头',
        detail: 'N22—N24 制作稿须为 JSON 对象。',
      })
    } else {
      const parsed = tryParseJson(trimmed)
      if (parsed.ok && Array.isArray(parsed.value)) {
        items.push({
          code: 'json-object',
          level: 'fail',
          title: '结构化产物须为包含必填字段的 JSON 对象',
          detail: '当前草稿是 JSON 数组；请改为包含必填字段的 JSON 对象，普通说明文字可直接书写。',
        })
      } else if (!parsed.ok && looksLikeArrayBody(trimmed.slice(1))) {
        items.push({
          code: 'json-parse',
          level: 'fail',
          title: '结构化产物 JSON 格式有误',
          detail: '请检查括号、引号、逗号与字段名。',
        })
      } else {
        items.push(plainTextItem(required))
      }
    }
  } else if (production) {
    items.push({
      code: 'production-json',
      level: 'fail',
      title: `${node.id} 制作稿需为 JSON 对象`,
      detail: '当前为自由文本；N22—N24 完成前须按 JSON 制作稿合同填写，可先插入字段模板。',
    })
  } else {
    const trailing = extractTrailingObject(trimmed)
    if (trailing.error) {
      items.push({
        code: 'json-parse',
        level: 'fail',
        title: '结构化产物 JSON 格式有误',
        detail: trailing.error === 'object' ? '结构化产物须为包含必填字段的 JSON 对象。' : '请检查括号、引号、逗号与字段名。',
      })
    } else if (trailing.object && (hasOwn(trailing.object, 'fields') || intersectsRequired(trailing.object, required))) {
      items.push(...structuredFieldItems(trailing.object, required))
    } else {
      items.push(plainTextItem(required))
    }
  }
  const placeholders = [...new Set([...trimmed.matchAll(new RegExp(placeholderPattern.source, 'gi'))].map(match => match[0]))]
  if (placeholders.length) {
    items.push({
      code: 'placeholder',
      level: 'warn',
      title: `草稿含示例或占位文字：${placeholders.slice(0, 4).join('、')}`,
      detail: '若来自测试模型、模板或示例作品，请替换为已核实内容后再标记完成。',
    })
  }
  if (requiresManualMedia(node.id)) {
    items.push({
      code: 'manual-media',
      level: 'info',
      title: '人工媒体核验另行确认',
      detail: '文字草稿之外，还需在下方「原件质检」选择原件、测量并保存人工签收；本地预检只检查文字。',
    })
  }
  return items
}

export function precheckSummary(items: PrecheckItem[]): PrecheckSummary {
  const fail = items.filter(item => item.level === 'fail').length
  const warn = items.filter(item => item.level === 'warn').length
  if (fail) return { level: 'fail', label: `本地预检发现 ${fail} 项需补充`, fail, warn }
  if (warn) return { level: 'warn', label: `本地预检有 ${warn} 项提示，请人工确认`, fail, warn }
  return { level: 'pass', label: '本地预检完成，未见明显缺项（仍需人工核对）', fail, warn }
}

export interface ConsultationSuggestion {
  roleId: string
  roleName: string
  reason: string
}

export const consultationReminder = '会诊可选，最多六位，按勾选顺序串行执行并共享调用次数与时间预算；真实模型可能产生额外费用，测试模型不调用付费服务。'

const roleSuggestionIds: Record<string, string[]> = {
  PRODUCER: ['BUSINESS', 'WRITER'],
  POSITIONING: ['FACT_CHECK', 'PACKAGING'],
  TOPIC_RESEARCH: ['FACT_CHECK', 'PACKAGING'],
  FACT_CHECK: ['TOPIC_RESEARCH', 'WRITER'],
  WRITER: ['DIRECTOR', 'FACT_CHECK'],
  DIRECTOR: ['WRITER', 'ART_CONTINUITY'],
  ART_CONTINUITY: ['DIRECTOR', 'IMAGE'],
  CAPTURE: ['DIRECTOR', 'EDITOR'],
  AUDIO: ['TTS_QA', 'WRITER'],
  IMAGE: ['ART_CONTINUITY', 'DIRECTOR'],
  VIDEO: ['DIRECTOR', 'VISUAL_QA'],
  EDITOR: ['DIRECTOR', 'VISUAL_QA'],
  QUALITY: ['VIDEO_QA', 'TTS_QA'],
  VISUAL_QA: ['EDITOR', 'ART_CONTINUITY'],
  TTS_QA: ['AUDIO', 'WRITER'],
  VIDEO_QA: ['EDITOR', 'TTS_QA'],
  PACKAGING: ['WRITER', 'QUALITY'],
  PUBLISHER: ['QUALITY', 'PACKAGING'],
  FEEDBACK: ['ANALYST', 'PACKAGING'],
  ANALYST: ['BUSINESS', 'PRODUCER'],
  LIBRARIAN: ['QUALITY', 'ART_CONTINUITY'],
  BUSINESS: ['ANALYST', 'PRODUCER'],
}

const nodeSuggestionIds: Record<string, string[]> = {
  N06: ['ART_CONTINUITY', 'WRITER'],
  N14: ['FACT_CHECK', 'BUSINESS', 'WRITER'],
  N15: ['FACT_CHECK', 'PACKAGING', 'DIRECTOR'],
  N24: ['ART_CONTINUITY', 'VIDEO', 'WRITER'],
  N27: ['DIRECTOR', 'EDITOR', 'ART_CONTINUITY'],
  N28: ['AUDIO', 'WRITER'],
  N29: ['DIRECTOR', 'ART_CONTINUITY', 'VISUAL_QA'],
  N31: ['DIRECTOR', 'VISUAL_QA', 'TTS_QA'],
  N32: ['DIRECTOR', 'VISUAL_QA', 'TTS_QA'],
  N33: ['TTS_QA', 'DIRECTOR', 'WRITER'],
  N35: ['TTS_QA', 'EDITOR', 'VIDEO_QA'],
  N36: ['DIRECTOR', 'EDITOR', 'ART_CONTINUITY'],
  N37: ['EDITOR', 'TTS_QA', 'DIRECTOR'],
  N39: ['ART_CONTINUITY', 'VISUAL_QA'],
  N41: ['VIDEO_QA', 'TTS_QA', 'VISUAL_QA'],
  N42: ['QUALITY', 'PACKAGING'],
  N44: ['QUALITY', 'PACKAGING'],
  N46: ['BUSINESS', 'PRODUCER'],
  N47: ['BUSINESS', 'WRITER'],
  N48: ['BUSINESS', 'PRODUCER'],
}

const fallbackSuggestionIds = ['QUALITY', 'WRITER', 'FACT_CHECK', 'DIRECTOR', 'PRODUCER', 'BUSINESS']

const roleReasons: Record<string, string> = {
  PRODUCER: '从范围、资源和推进顺序复核阻塞与下一步',
  POSITIONING: '复核目标受众、长期定位与表达一致性',
  TOPIC_RESEARCH: '补充需求、同类内容与选题依据视角',
  FACT_CHECK: '核对事实、来源、引用位置与证据缺口',
  WRITER: '检查结构、口语表达、台词和事实强度',
  DIRECTOR: '检查镜头拆解、声画安排与动态可行性',
  ART_CONTINUITY: '核对人物、场景、风格、道具与画面连续性',
  CAPTURE: '评估拍摄、录屏、演示环境和缺镜头风险',
  AUDIO: '复核配音、发音、时间对齐与基础声音处理',
  IMAGE: '复核画面素材、构图、说明图和封面可用性',
  VIDEO: '补充镜头生成、候选选择和返工判断',
  EDITOR: '从剪辑节奏、字幕、时间线与导出一致性复核',
  QUALITY: '做独立质检清单核对并指出待人工判断项',
  VISUAL_QA: '审查画幅、清晰度、构图、遮挡和画面连续性',
  TTS_QA: '审查实际音轨时长、静音、响度、发音与逐句核对',
  VIDEO_QA: '审查成片动态、疑似定格与逐句音画同步证据',
  PACKAGING: '复核标题、封面、配文和平台表达',
  PUBLISHER: '核对平台发布设置、授权范围和真实回执',
  FEEDBACK: '从评论、问题沉淀和受众反馈角度复核',
  ANALYST: '检查指标口径、数据证据和改进假设',
  LIBRARIAN: '复核资产归档、来源、复用限制与备份',
  BUSINESS: '从工时、成本、收入与经营取舍角度复核',
}

export function consultationSuggestions(node: ExpertNode, catalog: Catalog, effectiveRoleId?: string, limit = 3): ConsultationSuggestion[] {
  const primaryRole = effectiveRoleId || node.agentRole
  const policyPlan = resolvePolicyConsultants(node, catalog, effectiveRoleId)
  if (policyPlan.policy) {
    const cap = Number.isFinite(limit) ? Math.max(0, Math.min(6, Math.floor(limit))) : 3
    return policyPlan.recommended.slice(0, cap).map(item => ({roleId: item.roleId, roleName: item.roleName, reason: item.reason}))
  }
  const collect = (candidates: readonly string[]) => {
    const seen = new Set<string>()
    const result: ConsultationSuggestion[] = []
    for (const roleId of candidates) {
      if (roleId === primaryRole || seen.has(roleId)) continue
      const agent = catalog.agents.find(item => item.id === roleId) as ExpertAgent | undefined
      if (!agent) continue
      seen.add(roleId)
      result.push({ roleId, roleName: agent.name, reason: roleReasons[roleId] ?? agent.responsibility })
      if (result.length >= limit) break
    }
    return result
  }
  const curated = collect(nodeSuggestionIds[node.id] ?? roleSuggestionIds[node.agentRole] ?? [])
  return curated.length ? curated : collect(fallbackSuggestionIds)
}

const runStateLabels: Record<string, string> = {
  PENDING_SUBMISSION: '等待投递',
  SUBMITTED: '已投递',
  QUEUED: '排队中',
  RUNNING: '协作中',
  WAITING_ACCEPTANCE: '等你采纳',
  ACCEPT_PENDING_SYNC: '草稿已保存 · 同步中',
  ADOPTED: '已采纳为草稿',
  ACCEPTED: '已采纳',
  REJECT_PENDING_SYNC: '拒绝同步中',
  REJECTED: '已拒绝',
  CANCEL_PENDING_SYNC: '取消同步中',
  CANCEL_SYNC_FAILED: '取消结果未确认',
  CANCELLED: '已取消',
  FAILED: '执行失败',
  UNKNOWN: '结果未知 · 需核对',
  REWORK_EXHAUSTED: '返工次数已用完',
  SUBMISSION_FAILED: '投递失败 · 需处理',
  ADOPTED_SYNC_FAILED: '草稿已保存 · 检查点同步失败',
  REJECTED_SYNC_FAILED: '拒绝已记录 · 检查点同步失败',
}

const terminalRunStates = new Set([
  'ADOPTED', 'REJECTED', 'REJECT_PENDING_SYNC', 'CANCEL_PENDING_SYNC', 'CANCEL_SYNC_FAILED',
  'CANCELLED', 'SUBMISSION_FAILED', 'ADOPTED_SYNC_FAILED', 'REJECTED_SYNC_FAILED',
])
const warningRunStates = new Set([
  'WAITING_ACCEPTANCE', 'FAILED', 'UNKNOWN', 'REWORK_EXHAUSTED', 'SUBMISSION_FAILED',
  'CANCEL_SYNC_FAILED', 'ADOPTED_SYNC_FAILED', 'REJECTED_SYNC_FAILED', 'REJECT_PENDING_SYNC', 'CANCEL_PENDING_SYNC',
])

export function executionModeLabel(executionMode: string | undefined): string {
  if (executionMode === 'PLAN_ONLY') return '仅方案 / 检查清单'
  if (executionMode === 'GENERATE_TEXT') return '文字候选'
  return '协作记录'
}

export function runModeLabel(mode: string | undefined): string {
  if (mode === 'FIXTURE') return '测试模型（不调用付费服务）'
  if (mode === 'LIVE') return '真实模型（费用以供应商账单为准）'
  return mode || '未知模式'
}

function runStatusKey(run: AgentRun): string {
  return run.state?.startsWith('ACCEPT') || terminalRunStates.has(run.state)
    ? run.state
    : run.runtime?.status ?? run.state
}

export function nodeRunStatus(run: AgentRun): { key: string; label: string; tone: 'success' | 'warning' | 'neutral' } {
  const key = runStatusKey(run)
  const label = runStateLabels[key] ?? key ?? '状态未知'
  const tone = key === 'ACCEPTED' || key === 'ADOPTED'
    ? 'success'
    : warningRunStates.has(key)
      ? 'warning'
      : 'neutral'
  return { key, label, tone }
}

function runTime(run: AgentRun): number {
  const value = Date.parse(run.createdAt ?? '')
  return Number.isFinite(value) ? value : 0
}

export function nodeRunHistory(runs: readonly AgentRun[], projectId: string, nodeId: string): { active: AgentRun[]; deleted: AgentRun[] } {
  const matching = runs.filter(run => run.projectId === projectId && run.nodeId === nodeId)
  const sortDesc = (list: AgentRun[]) => list.sort((a, b) => runTime(b) - runTime(a) || (b.id ?? '').localeCompare(a.id ?? ''))
  return {
    active: sortDesc(matching.filter(run => !run.deletedAt)),
    deleted: sortDesc(matching.filter(run => !!run.deletedAt)),
  }
}

export function latestNodeRun(runs: readonly AgentRun[], projectId: string, nodeId: string): AgentRun | undefined {
  return nodeRunHistory(runs, projectId, nodeId).active[0]
}

export interface MediaReviewSummary {
  code: 'NONE' | 'PENDING' | 'REWORK' | 'CONFIRMED' | 'STALE'
  label: string
  tone: 'neutral' | 'success' | 'warning'
  detail: string
}

const mediaReviewLabels: Record<string, string> = {
  PENDING: '待人工复核',
  REWORK: '已退回返工',
  CONFIRMED: '人工已确认',
  STALE: '制作依据已变，请重新测量',
}

interface MediaReviewLike {
  status?: string
  reviewedAt?: string
  measuredAt?: string
}

export function mediaReviewSummary(nodeState?: {
  acceptedMediaAssetId?: string
  mediaReviews?: Record<string, MediaReviewLike>
}): MediaReviewSummary {
  const reviews = Object.entries(nodeState?.mediaReviews ?? {})
  if (!reviews.length) {
    return {
      code: 'NONE',
      label: '尚未保存原件人工核验记录',
      tone: 'neutral',
      detail: '请先在下方「原件质检」选择原件、测量并保存人工结论。',
    }
  }
  const acceptedId = nodeState?.acceptedMediaAssetId ?? ''
  const acceptedEntry = acceptedId ? reviews.find(([id]) => id === acceptedId) : undefined
  const picked = acceptedEntry ?? reviews.slice().sort((a, b) => {
    const left = Date.parse(a[1].reviewedAt ?? a[1].measuredAt ?? '')
    const right = Date.parse(b[1].reviewedAt ?? b[1].measuredAt ?? '')
    return (Number.isFinite(right) ? right : 0) - (Number.isFinite(left) ? left : 0)
  })[0]
  const status = picked[1].status ?? ''
  const code = (['PENDING', 'REWORK', 'CONFIRMED', 'STALE'].includes(status) ? status : 'PENDING') as MediaReviewSummary['code']
  const label = mediaReviewLabels[status] ?? '待人工复核'
  if (acceptedEntry) {
    if (code === 'CONFIRMED') {
      return {
        code,
        label: '人工已确认原件',
        tone: 'success',
        detail: '该原件已记录人工确认，可作为节点完成依据；制作依据变化后需重新测量和签收。',
      }
    }
    return {
      code,
      label: `随节点原件：${label}`,
      tone: code === 'PENDING' ? 'neutral' : 'warning',
      detail: '当前原件记录尚未确认；请完成测量与人工结论后再保存完成。',
    }
  }
  return {
    code,
    label: `最近一次原件签收：${label}`,
    tone: code === 'CONFIRMED' ? 'success' : code === 'PENDING' ? 'neutral' : 'warning',
    detail: '尚未选定随节点完成的原件；请在下方「原件质检」选择并确认对应原件。',
  }
}
