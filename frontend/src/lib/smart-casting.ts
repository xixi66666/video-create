import type {Asset, CharacterProfile, VoiceCastEntry} from './domain.ts'

/** 智能选角的纯逻辑：台词分析、N23 角色建议核对、本库档案匹配、授权检查、选角应用与过期校验。不读写存储，不发起请求。 */

export interface DialogueLine {speaker: string; text: string}
export interface VoiceRole {id: string; name: string; version: string | null; selected: number | null; clips?: {start?: number; end?: number}[]; samples?: {file: string}[]}
export type CastEntry = VoiceCastEntry
export interface CharacterNeed {speaker: string; ageGroup: string; voiceTraits: string[]; faceShape: string; appearance: string; evidence: string; uncertainties: string[]}
export interface LoadedScriptRef {projectId: string; nodeId: string; outputHash: string; text?: string}
export interface SmartNodeState {
 output?: string
 draft?: string
 status?: string
 scriptReview?: {textSha256?: string; reviewedAt?: string}
 agentDraftReview?: {fixture?: boolean; reviewedByHuman?: boolean; reviewedTextSha256?: string}
}
export interface SmartProjectContext {id: string; voiceCast?: CastEntry[]; nodes?: Record<string, SmartNodeState>}
export interface SpeakerFeatures {ageGroup: string; voiceTraits: string[]; faceShape: string; appearance: string; evidence: string; uncertainties: string[]}
export interface FeatureExplanation {field: 'ageGroup' | 'voiceTraits' | 'faceShape' | 'appearance'; value: string; reason: string}
export interface SpeakerFeatureSource {kind: 'n23-model' | 'rule'; label: string; note: string; simulated: boolean; evidenceVerified: boolean}
export interface SearchQueries {voice: string; portrait: string}
export interface GapItem {code: string; text: string}

export interface N23NeedMatch {need: CharacterNeed; accepted: boolean; reason: string}
export interface N23NeedsStatus {
 usable: boolean
 hasNeeds: boolean
 simulated: boolean
 stale: boolean
 reason: string
 notes: string[]
 needs: CharacterNeed[]
 matches: Record<string, N23NeedMatch>
 nodeId: string
}

export interface VoiceEligibility {eligible: boolean; role?: VoiceRole; blockers: string[]; explanations: string[]}
export interface PortraitAvailability {available: boolean; asset?: Asset; blockers: string[]; explanations: string[]}

export interface ProfileMatchBase {
 profileId: string
 profileRevision: number
 name: string
 score: number
 eligible: boolean
 explanations: string[]
 blockers: string[]
 profile: CharacterProfile
}
export interface VoiceProfileMatch extends ProfileMatchBase {
 roleId: string
 roleName: string
 version: string
 selected: number | null
 hasSamples: boolean
 hasClips: boolean
 firstSample: string
 castEntry?: CastEntry
}
export interface PortraitProfileMatch extends ProfileMatchBase {
 assetId: string
 assetName: string
 assetFileRef: string
 portraitAllowed: boolean
}

export interface CastAssessment {tone: 'ok' | 'info' | 'warning'; stale: boolean; message: string; profileId?: string; profileRevision?: number; profileName?: string}

export interface SpeakerAnalysis {
 speaker: string
 lineCount: number
 charCount: number
 lines: string[]
 firstLine: string
 features: SpeakerFeatures
 source: SpeakerFeatureSource
 explanations: FeatureExplanation[]
 gaps: GapItem[]
 voiceMatches: VoiceProfileMatch[]
 portraitMatches: PortraitProfileMatch[]
 generatedQueries: SearchQueries
 cast: CastEntry | null
 castStatus: CastAssessment
}

export interface SmartCastingInput {
 projectId: string
 scriptText: string
 loaded?: LoadedScriptRef | null
 project?: SmartProjectContext | null
 voices?: VoiceRole[] | null
 profiles?: CharacterProfile[] | null
 assets?: Asset[] | null
}

export interface SmartCastingAnalysis {
 projectId: string
 key: string
 lines: DialogueLine[]
 lineCount: number
 speakerCount: number
 speakers: SpeakerAnalysis[]
 n23: N23NeedsStatus
 notes: string[]
 profilesCount: number
 voiceRolesCount: number
}

export interface QueryGenerationOptions {speaker: string; dialogueTexts: string[]; allSpeakers?: string[]}
export interface CastApplicationGuard {
 projectId: string
 expectedProjectId: string
 key: string
 expectedKey: string
 profileId: string
 profileRevision: number
 speaker: string
 profiles?: CharacterProfile[] | null
 voices?: VoiceRole[] | null
}
export interface CastApplicationCheck {ok: boolean; error: string; profile?: CharacterProfile; role?: VoiceRole; entry?: CastEntry}

const EPISODE_HEADING = /^第\s*[0-9一二三四五六七八九十百零]+\s*集(?:[：:、 .\-].*)?$/
const SPOKEN_LINE = /^([^：:]{1,100})[：:]\s*(.+)$/
const ROLE_ID_PATTERN = /^[a-z][a-z0-9_]{2,31}$/
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif']

function stringValue(value: unknown): string {
 return typeof value === 'string' ? value.trim() : ''
}

function stringList(value: unknown): string[] {
 if (!Array.isArray(value)) return []
 const seen = new Set<string>(), list: string[] = []
 for (const raw of value) {
  if (typeof raw !== 'string') continue
  const item = raw.trim()
  if (!item || seen.has(item)) continue
  seen.add(item); list.push(item)
 }
 return list
}

function normalizeWhitespace(value: string): string {
 return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeTerm(value: string): string {
 return normalizeWhitespace(value).toLowerCase()
}

function termsMatch(a: string, b: string): boolean {
 const x = normalizeTerm(a), y = normalizeTerm(b)
 if (!x || !y) return false
 if (x === y) return true
 const shorter = x.length <= y.length ? x : y
 const longer = x.length <= y.length ? y : x
 return shorter.length >= 2 && longer.includes(shorter)
}

function tokens(value: string): string[] {
 return String(value ?? '').split(/[\s,，、;；/|·]+/).map(item => item.trim()).filter(item => item.length >= 2)
}

function descriptorMatch(a: string, b: string): boolean {
 if (!normalizeTerm(a) || !normalizeTerm(b)) return false
 if (termsMatch(a, b)) return true
 const left = tokens(a), right = tokens(b)
 return left.some(item => right.some(other => termsMatch(item, other)))
}

function hashText(value: string): string {
 let h1 = 0x811c9dc5, h2 = 0x9e3779b9
 for (let index = 0; index < value.length; index++) {
  const code = value.charCodeAt(index)
  h1 ^= code; h1 = Math.imul(h1, 0x01000193) >>> 0
  h2 ^= code + ((index + 1) << 1); h2 = Math.imul(h2, 0x85ebca6b) >>> 0
 }
 return `${h1.toString(36)}${h2.toString(36)}-${value.length.toString(36)}`
}

/** 与配音工作台文本框一致：每行读取“说话人：台词”，缺少冒号时按旁白处理。 */
export function parseScriptLines(text: string): DialogueLine[] {
 const lines: DialogueLine[] = []
 if (typeof text !== 'string') return lines
 for (const raw of text.split(/\r?\n/)) {
  const value = raw.trim()
  if (!value) continue
  const match = SPOKEN_LINE.exec(value)
  if (match) lines.push({speaker: match[1].trim(), text: match[2].trim()})
  else lines.push({speaker: '旁白', text: value})
 }
 return lines
}

/** 与后端 N23 spokenScript 顺序一致：跳过空行、集标题及缺少“说话人：台词”的行。 */
export function parseSpokenScriptLines(spokenScript: string): DialogueLine[] {
 const lines: DialogueLine[] = []
 if (typeof spokenScript !== 'string') return lines
 // 与 Java ProductionScript 的 \R 及集标题规则保持一致，跳过空行和集标题。
 for (const raw of spokenScript.split(/\r\n|[\n\r\u0085\u2028\u2029\v\f]/)) {
  const value = raw.trim()
  if (!value || EPISODE_HEADING.test(value)) continue
  const match = SPOKEN_LINE.exec(value)
  if (match) lines.push({speaker: match[1].trim(), text: match[2].trim()})
 }
 return lines
}

export function sameDialogueLines(left: DialogueLine[], right: DialogueLine[]): boolean {
 if (left.length !== right.length) return false
 return left.every((line, index) => line.speaker === right[index].speaker && line.text === right[index].text)
}

export function normalizeCharacterNeeds(input: unknown): CharacterNeed[] {
 if (!Array.isArray(input)) return []
 const needs: CharacterNeed[] = []
 for (const raw of input) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
  const row = raw as Record<string, unknown>
  const speaker = stringValue(row.speaker)
  if (!speaker) continue
  needs.push({
   speaker,
   ageGroup: stringValue(row.ageGroup),
   voiceTraits: stringList(row.voiceTraits),
   faceShape: stringValue(row.faceShape),
   appearance: stringValue(row.appearance),
   evidence: stringValue(row.evidence),
   uncertainties: stringList(row.uncertainties),
  })
 }
 return needs
}

export function extractCharacterNeeds(output: unknown): {needs: CharacterNeed[]; hasField: boolean; error: string} {
 if (typeof output !== 'string' || !output.trim()) return {needs: [], hasField: false, error: ''}
 let parsed: unknown
 try { parsed = JSON.parse(output) } catch { return {needs: [], hasField: false, error: 'N23 产物不是有效 JSON'} }
 if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {needs: [], hasField: false, error: 'N23 产物不是 JSON 对象'}
 const record = parsed as Record<string, unknown>
 if (!('characterNeeds' in record)) return {needs: [], hasField: false, error: ''}
 const needs = normalizeCharacterNeeds(record.characterNeeds)
 return {needs, hasField: true, error: ''}
}

function evidenceMatches(text: string, evidence: string): boolean {
 const expected = normalizeWhitespace(evidence)
 return !!expected && normalizeWhitespace(text).includes(expected)
}

function emptyNeedMatches(): Record<string, N23NeedMatch> {
 return Object.create(null) as Record<string, N23NeedMatch>
}

function emptyN23Status(reason: string, extra: Partial<N23NeedsStatus> = {}): N23NeedsStatus {
 return {usable: false, hasNeeds: false, simulated: false, stale: false, reason, notes: [], needs: [], matches: emptyNeedMatches(), nodeId: 'N23', ...extra}
}

/** 仅当当前台词确实来自本作品的 N23 稿，且 N23 产物、草稿与台词内容一致时才允许采用 characterNeeds。 */
export function resolveN23Needs(input: {projectId: string; loaded?: LoadedScriptRef | null; project?: SmartProjectContext | null; lines: DialogueLine[]}): N23NeedsStatus {
 const projectId = stringValue(input.projectId)
 const loaded = input.loaded ?? null
 const lines = Array.isArray(input.lines) ? input.lines : []
 if (!loaded) return emptyN23Status('')
 if (stringValue(loaded.projectId) !== projectId) return emptyN23Status('读取来源属于其他作品，已忽略旧稿的 N23 角色建议。', {stale: true})
 if (loaded.nodeId !== 'N23') return emptyN23Status(loaded.nodeId ? `当前台词来自 ${loaded.nodeId}，不匹配 N23 角色建议。` : '当前台词未从 N23 读取，不采用 N23 角色建议。')
 const project = input.project && input.project.id === projectId ? input.project : null
 if (!project) return emptyN23Status('当前作品未载入，无法核对 N23 角色建议。', {stale: true})
 const node = project.nodes?.N23
 if (!node || typeof node.output !== 'string' || !node.output.trim()) return emptyN23Status('N23 尚无已采用的角色建议产物。')
 if (node.status && node.status !== 'COMPLETED') return emptyN23Status('N23 当前不是已完成状态，角色建议已过期，已改按台词规则分析。', {stale: true})
 if (typeof node.draft === 'string' && node.draft !== node.output) return emptyN23Status('N23 有未采用的新草稿，旧的 characterNeeds 已过期，已改按台词规则分析。', {stale: true})
 const review = node.agentDraftReview
 // 专家草稿必须有人工复核记录；未复核或复核指纹与当前稿不一致的旧稿不得当成真实模型建议。
 if (review && review.reviewedByHuman !== true) return emptyN23Status('N23 专家草稿尚未完成人工复核，旧的 characterNeeds 不得作为真实建议，已改按台词规则分析。', {stale: true})
 const loadedFingerprint = stringValue(loaded.outputHash)
 const scriptFingerprint = stringValue(node.scriptReview?.textSha256)
 const reviewedFingerprint = review ? stringValue(review.reviewedTextSha256) : ''
 if (scriptFingerprint && reviewedFingerprint && scriptFingerprint !== reviewedFingerprint) {
  return emptyN23Status('N23 复核记录与当前稿指纹不一致，旧的 characterNeeds 已过期并改按台词规则分析；请重新读取当前台词后再匹配。', {stale: true})
 }
 // 读入的台词即使文字未变，也可能来自外观/声音建议不同的另一版：服务端 outputHash 必须与当前稿存在的指纹一致。
 if (scriptFingerprint && loadedFingerprint !== scriptFingerprint) {
  return emptyN23Status('当前读入的 N23 台词版本与当前稿复核指纹不一致，可能已经换版；请重新读取当前台词后再匹配，已改按台词规则分析。', {stale: true})
 }
 if (reviewedFingerprint && loadedFingerprint !== reviewedFingerprint) {
  return emptyN23Status('当前读入的 N23 台词版本与当前稿人工复核指纹不一致，可能已经换版；请重新读取当前台词后再匹配，已改按台词规则分析。', {stale: true})
 }
 let parsed: unknown
 try { parsed = JSON.parse(node.output) } catch { return emptyN23Status('N23 产物无法解析，已忽略角色建议并改按台词规则分析。', {stale: true}) }
 if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyN23Status('N23 产物格式无效，已忽略角色建议并改按台词规则分析。', {stale: true})
 const record = parsed as Record<string, unknown>
 if (typeof record.spokenScript !== 'string') return emptyN23Status('N23 产物缺少 spokenScript，无法核对角色建议，已改按台词规则分析。', {stale: true})
 const n23Lines = parseSpokenScriptLines(record.spokenScript)
 if (!sameDialogueLines(n23Lines, lines)) return emptyN23Status('N23 characterNeeds 与当前台词不一致，已过期并改按台词规则分析。', {stale: true})
 const simulated = node.agentDraftReview?.fixture === true
 if (!Array.isArray(record.characterNeeds)) return emptyN23Status('', {simulated})
 const needs = normalizeCharacterNeeds(record.characterNeeds)
 if (!needs.length) return emptyN23Status('', {simulated})
 const notes: string[] = []
 // 无原型对象保存匹配，避免说话人名为 constructor、__proto__ 或 toString 时与对象原型冲突。
 const matches = emptyNeedMatches()
 const lineBySpeaker = new Map<string, string[]>()
 for (const line of lines) {
  const bucket = lineBySpeaker.get(line.speaker)
  if (bucket) bucket.push(line.text)
  else lineBySpeaker.set(line.speaker, [line.text])
 }
 const hasOwn = (speaker: string) => Object.prototype.hasOwnProperty.call(matches, speaker)
 for (const need of needs) {
  const texts = lineBySpeaker.get(need.speaker)
  if (!texts) { notes.push(`N23 角色建议中的「${need.speaker}」不在当前台词中，已忽略该条建议。`); continue }
  if (hasOwn(need.speaker)) { notes.push(`N23 角色建议中「${need.speaker}」重复出现，仅采用第一条。`); continue }
  if (!need.evidence) {
   notes.push(`N23 角色建议「${need.speaker}」缺少台词证据片段，已忽略该条建议并改按台词规则分析。`)
   continue
  }
  if (!texts.some(text => evidenceMatches(text, need.evidence))) {
   notes.push(`N23 角色建议「${need.speaker}」的证据片段与当前台词不一致，已忽略该条建议。`)
   continue
  }
  matches[need.speaker] = {need, accepted: true, reason: '证据片段匹配当前台词'}
 }
 if (!Object.keys(matches).length) {
  return {usable: false, hasNeeds: true, simulated, stale: true, reason: 'N23 角色建议均未匹配当前稿的说话人或证据，已忽略并改按台词规则分析。', notes, needs, matches, nodeId: 'N23'}
 }
 return {usable: true, hasNeeds: true, simulated, stale: false, reason: '', notes, needs, matches, nodeId: 'N23'}
}

/** 无 N23 角色建议时的保守台词规则：只依据标点与句长，不按姓名或台词猜测年龄、外形。 */
export function deriveRuleFeatures(speakerLines: Pick<DialogueLine, 'text'>[]): {features: SpeakerFeatures; explanations: FeatureExplanation[]} {
 const texts = speakerLines.map(line => stringValue(line.text)).filter(Boolean)
 if (!texts.length) {
  return {
   features: {ageGroup: '', voiceTraits: [], faceShape: '', appearance: '', evidence: '', uncertainties: ['当前稿未提供该说话人的台词，无法分析特征。']},
   explanations: [],
  }
 }
 const joined = texts.join('\n')
 const hasQuestion = /[?？]/.test(joined)
 const hasExclamation = /[!！]/.test(joined)
 const hasEllipsis = /……|\.\.\.|…/.test(joined)
 const totalChars = texts.reduce((sum, text) => sum + text.replace(/\s+/g, '').length, 0)
 const average = Math.round((totalChars / texts.length) * 10) / 10
 const traits: string[] = [], explanations: FeatureExplanation[] = []
 const addTrait = (value: string, reason: string) => { traits.push(value); explanations.push({field: 'voiceTraits', value, reason}) }
 if (hasQuestion) addTrait('疑问语气', '台词含问号，可能需要疑问或探询语气。')
 if (hasExclamation) addTrait('感叹语气', '台词含感叹号，可能需要强调或情绪起伏。')
 if (hasEllipsis) addTrait('舒缓停顿', '台词含省略号，语气可能需要停顿与舒缓。')
 if (average >= 16) addTrait('长句连贯', `平均每句约 ${average} 字，偏长句，需要连贯气息。`)
 else if (average <= 5) addTrait('短句干脆', `平均每句约 ${average} 字，偏短句，表达干脆。`)
 if (!traits.length) addTrait('自然陈述', '台词无明显特殊标点，按自然陈述语气参考。')
 return {
  features: {
   ageGroup: '', voiceTraits: traits, faceShape: '', appearance: '', evidence: texts[0],
   uncertainties: [
    '年龄未注明：系统不根据台词或姓名猜测年龄，请人工确认。',
    '人物外形与脸型未注明：台词规则无法推断，需 N23 建议或人工补充。',
   ],
  },
  explanations,
 }
}

// 自动检索词只从受控通用词库中提取，不拼接模型或用户的任意自由文本，避免台词片段、姓名、邮箱、手机号或链接进入预填。
const GENERIC_AGE_TERMS = ['儿童', '幼年', '青少年', '少年', '少女', '青年', '中年', '中老年', '老年', '成年']
const GENERIC_VOICE_TERMS = [
 '温柔', '清亮', '清澈', '清朗', '低沉', '浑厚', '磁性', '甜美', '甜润', '活泼', '开朗', '沉稳', '冷静', '成熟', '沙哑',
 '明亮', '柔和', '坚定', '自然', '温润', '洪亮', '少女音', '少年音', '御姐音', '大叔音', '女声', '男声', '旁白', '叙述',
 '疑问语气', '感叹语气', '舒缓停顿', '长句连贯', '短句干脆', '自然陈述',
]
const GENERIC_FACE_TERMS = ['鹅蛋脸', '瓜子脸', '圆脸', '国字脸', '方脸', '长脸', '心形脸', '菱形脸', '娃娃脸', '窄脸', '宽脸']
const GENERIC_APPEARANCE_TERMS = [
 '古风', '现代', '汉服', '长衫', '长袍', '青衣', '玄色', '素色', '青色', '布衣', '华服', '铠甲', '书生', '侠客', '道士', '僧人',
 '将军', '公子', '小姐', '少女', '青年', '中年', '老年', '温婉', '清冷', '英气', '儒雅', '俊朗', '秀丽', '端庄', '朴素', '华丽',
 '魁梧', '纤细', '高挑', '清瘦',
]

function extractGenericTerms(sources: string[], vocabulary: string[]): string[] {
 const text = sources.map(normalizeWhitespace).filter(Boolean).join(' ')
 if (!text) return []
 const ordered = [...vocabulary].sort((left, right) => right.length - left.length || vocabulary.indexOf(left) - vocabulary.indexOf(right))
 const picked: string[] = []
 for (const term of ordered) {
  if (!text.includes(term)) continue
  if (picked.some(existing => existing.includes(term))) continue
  picked.push(term)
  if (picked.length >= 6) break
 }
 return picked
}

function dedupeTerms(terms: string[]): string[] {
 const seen = new Set<string>(), list: string[] = []
 for (const term of terms) {
  const key = normalizeTerm(term)
  if (!key || seen.has(key)) continue
  seen.add(key); list.push(term)
 }
 return list
}

function safeGenericTerms(terms: string[], speakerNames: string[], dialogueTexts: string[]): string[] {
 const names = speakerNames.map(normalizeWhitespace).filter(Boolean)
 const dialogues = dialogueTexts.map(normalizeWhitespace).filter(Boolean)
 return dedupeTerms(terms.filter(term => {
  if (!/^[\u4e00-\u9fff]{2,}$/.test(term)) return false
  // 单字姓名也要拦截：例如说话人名为“青”时，“青年”不会进入预填。
  if (names.some(name => term.includes(name) || (name.length >= 2 && name.includes(term)))) return false
  if (dialogues.some(line => line.length >= 2 && line.includes(term))) return false
  return true
 }))
}

function assemblyQuery(terms: string[], tails: string[], fallback: string, speakerNames: string[], dialogueTexts: string[]): string {
 const base = terms.length ? terms : safeGenericTerms([fallback], speakerNames, dialogueTexts)
 const combined = safeGenericTerms([...(base.length ? base : [fallback]), ...tails], speakerNames, dialogueTexts)
 if (combined.length) return combined.join(' ')
 for (const candidate of ['角色', '通用', '配音', '音色', '肖像']) {
  if (!speakerNames.some(name => candidate.includes(normalizeWhitespace(name)))) return candidate
 }
 return fallback
}

/** 按受控通用词库生成检索词；只含通用描述，不拼接任意自由文本，不包含说话人姓名或台词原文。 */
export function generateSearchQueries(features: SpeakerFeatures, options: QueryGenerationOptions): SearchQueries {
 const speakerNames = [options.speaker, ...(options.allSpeakers ?? [])].filter(Boolean)
 const dialogueTexts = Array.isArray(options.dialogueTexts) ? options.dialogueTexts : []
 const voiceSources = [features.ageGroup, ...(Array.isArray(features.voiceTraits) ? features.voiceTraits : [])]
 const voiceTerms = safeGenericTerms(extractGenericTerms(voiceSources, [...GENERIC_AGE_TERMS, ...GENERIC_VOICE_TERMS]), speakerNames, dialogueTexts)
 const voice = assemblyQuery(voiceTerms, ['中文配音', '音色'], '通用', speakerNames, dialogueTexts)
 const portraitSources = [features.ageGroup, features.faceShape, features.appearance]
 const portraitTerms = safeGenericTerms(extractGenericTerms(portraitSources, [...GENERIC_AGE_TERMS, ...GENERIC_FACE_TERMS, ...GENERIC_APPEARANCE_TERMS]), speakerNames, dialogueTexts)
 const portrait = assemblyQuery(portraitTerms, ['人物', '肖像', '正面'], '通用', speakerNames, dialogueTexts)
 return {voice, portrait}
}

export function queryPrivacyWarnings(query: string, options: QueryGenerationOptions): string[] {
 const text = normalizeWhitespace(query).toLowerCase()
 if (!text) return []
 const warnings: string[] = []
 const speakerNames = [options.speaker, ...(options.allSpeakers ?? [])].filter(Boolean)
 for (const name of speakerNames) {
  const value = normalizeWhitespace(name)
  if (value.length >= 2 && text.includes(value.toLowerCase())) warnings.push(`检索词包含角色姓名「${value}」`)
 }
 for (const dialogue of Array.isArray(options.dialogueTexts) ? options.dialogueTexts : []) {
  const line = normalizeWhitespace(dialogue)
  if (line.length >= 4 && text.includes(line.toLowerCase())) warnings.push(`检索词包含台词原文「${line.slice(0, 16)}${line.length > 16 ? '…' : ''}」`)
 }
 return [...new Set(warnings)]
}

/** 声音档案必须明确允许克隆、有授权说明，并在真实角色库中已定档（selected）且版本与档案一致。 */
export function voiceEligibility(profile: CharacterProfile, voices: VoiceRole[] = []): VoiceEligibility {
 const blockers: string[] = []
 const list = Array.isArray(voices) ? voices : []
 const roleId = stringValue(profile.voiceRoleId)
 const version = stringValue(profile.voiceVersion)
 if (profile.voiceAllowed !== true) blockers.push('未授权声音克隆（voiceAllowed=false）')
 if (profile.voiceAllowed === true && !stringValue(profile.rightsNote)) blockers.push('声音授权缺少授权说明（rightsNote）')
 if (!roleId) blockers.push('未绑定声音角色（voiceRoleId）')
 if (!version) blockers.push('未绑定声音版本（voiceVersion）')
 const role = roleId ? list.find(item => !!item && item.id === roleId) : undefined
 const selectedOk = !!role && typeof role.selected === 'number' && Number.isInteger(role.selected) && role.selected >= 1
 if (roleId) {
  if (!role) blockers.push('角色库中未找到该声音角色或角色库尚未加载')
  else {
   if (!selectedOk) blockers.push('角色尚未定档：未选定参考片段（selected 为空）')
   const roleVersion = typeof role.version === 'string' ? role.version.trim() : ''
   if (version && roleVersion !== version) blockers.push(`声音版本不匹配：角色库 ${roleVersion ? 'v' + roleVersion : '未标版本'} ≠ 档案 v${version}`)
  }
 }
 const eligible = blockers.length === 0 && !!role && selectedOk
 const explanations = eligible && role ? [
  '声音克隆已授权',
  `授权说明：${stringValue(profile.rightsNote)}`,
  `角色库已真实定档：${role.name}（参考片段 #${role.selected}）`,
  `版本一致：v${version}`,
 ] : []
 return {eligible, role, blockers, explanations}
}

export function isImageAsset(asset: Pick<Asset, 'type' | 'name'>): boolean {
 const type = String(asset.type ?? '').toLowerCase()
 if (type.startsWith('image/')) return true
 if (type && type !== 'application/octet-stream') return false
 const name = String(asset.name ?? '').toLowerCase(), dot = name.lastIndexOf('.')
 return dot >= 0 && IMAGE_EXTENSIONS.includes(name.slice(dot + 1))
}

/** 肖像复用取档案自身的 portraitAllowed 与授权说明，并要求绑定的肖像素材仍可用；旧跨作品授权不替代档案授权。 */
export function portraitAvailability(profile: CharacterProfile, assets: Asset[] = []): PortraitAvailability {
 const blockers: string[] = []
 const list = Array.isArray(assets) ? assets : []
 if (profile.portraitAllowed !== true) blockers.push('未授权肖像复用（portraitAllowed=false）')
 if (profile.portraitAllowed === true && !stringValue(profile.rightsNote)) blockers.push('肖像授权缺少授权说明（rightsNote）')
 const assetId = stringValue(profile.portraitAssetId)
 const asset = assetId ? list.find(item => !!item && item.id === assetId) : undefined
 if (!assetId) blockers.push('未绑定肖像素材（portraitAssetId）')
 else if (!asset) blockers.push('肖像素材不存在或已从素材库移除')
 else {
  if (!isImageAsset(asset)) blockers.push('肖像素材不是可预览的图片格式')
  if (asset.rightsStatus === 'RESTRICTED') blockers.push('肖像素材授权已撤回或限制使用')
 }
 const available = blockers.length === 0 && !!asset
 const explanations = available && asset ? [
  '肖像复用已授权',
  `授权说明：${stringValue(profile.rightsNote)}`,
  `肖像素材可用：${asset.name || asset.id}`,
 ] : []
 return {available, asset, blockers, explanations}
}

function normalizeProfiles(input?: CharacterProfile[] | null): CharacterProfile[] {
 if (!Array.isArray(input)) return []
 const seen = new Set<string>(), profiles: CharacterProfile[] = []
 for (const raw of input) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
  const item = raw as Partial<CharacterProfile>
  const id = stringValue(item.id)
  if (!id || seen.has(id)) continue
  seen.add(id)
  profiles.push({
   id,
   revision: typeof item.revision === 'number' && Number.isFinite(item.revision) ? item.revision : 0,
   name: stringValue(item.name) || '未命名角色',
   ageGroup: stringValue(item.ageGroup),
   voiceTraits: stringList(item.voiceTraits),
   faceShape: stringValue(item.faceShape),
   appearance: stringValue(item.appearance),
   tags: stringList(item.tags),
   voiceRoleId: stringValue(item.voiceRoleId),
   voiceVersion: stringValue(item.voiceVersion),
   portraitAssetId: stringValue(item.portraitAssetId),
   sourceUrl: stringValue(item.sourceUrl),
   rightsNote: stringValue(item.rightsNote),
   voiceAllowed: item.voiceAllowed === true,
   portraitAllowed: item.portraitAllowed === true,
  })
 }
 return profiles
}

function sortMatches<T extends ProfileMatchBase>(matches: T[]): T[] {
 return [...matches].sort((left, right) => {
  if (left.eligible !== right.eligible) return left.eligible ? -1 : 1
  if (right.score !== left.score) return right.score - left.score
  return left.name.localeCompare(right.name, 'zh-CN') || left.profileId.localeCompare(right.profileId)
 })
}

/** 生成用于 SET_VOICE_CAST 的单项：原有 roleId/version/name/speaker 语义不变，并记录档案 ID 与版本。 */
export function buildCastEntry(speaker: string, profile: CharacterProfile, voices: VoiceRole[] = []): CastEntry {
 const name = stringValue(speaker)
 if (!name || name.length > 100) throw new Error('说话人须为 1–100 个字符')
 if (!stringValue(profile.id) || !Number.isInteger(profile.revision) || profile.revision < 1) throw new Error('角色档案版本无效，请刷新档案后重试')
 const eligibility = voiceEligibility(profile, voices)
 const role = eligibility.role
 if (eligibility.blockers.length || !role) throw new Error(`声音档案当前不可用：${eligibility.blockers[0] ?? '未绑定可用声音角色'}`)
 const roleId = stringValue(profile.voiceRoleId), version = stringValue(profile.voiceVersion), roleName = stringValue(role.name)
 if (!ROLE_ID_PATTERN.test(roleId)) throw new Error('声音角色编号无效')
 if (!version || version.length > 30) throw new Error('声音版本无效')
 if (!roleName || roleName.length > 100) throw new Error('声音角色名称无效')
 return {speaker: name, roleId, name: roleName, version, profileId: profile.id, profileRevision: profile.revision}
}

export function mergeCastEntry(cast: CastEntry[] | undefined, entry: CastEntry): CastEntry[] {
 const rows = Array.isArray(cast) ? cast.filter(row => !!row && typeof row.speaker === 'string') : []
 const index = rows.findIndex(row => row.speaker.trim() === entry.speaker.trim())
 if (index >= 0) {
  const next = rows.map(row => ({...row}))
  next[index] = {...entry}
  return next
 }
 return [...rows.map(row => ({...row})), {...entry}]
}

export function buildVoiceCastCommand(projectId: string, cast: CastEntry[]): {type: 'SET_VOICE_CAST'; payload: {projectId: string; cast: CastEntry[]}} {
 return {type: 'SET_VOICE_CAST', payload: {projectId, cast}}
}

/** 应用前重新核对作品、当前稿、档案版本与实时授权，防止切换作品、改稿或档案更新后串用旧匹配。 */
export function checkCastApplication(input: CastApplicationGuard): CastApplicationCheck {
 const projectId = stringValue(input.projectId), expectedProjectId = stringValue(input.expectedProjectId)
 if (!expectedProjectId || expectedProjectId !== projectId) return {ok: false, error: '作品已切换，请重新分析后再应用选角'}
 if (!input.expectedKey || input.expectedKey !== input.key) return {ok: false, error: '当前台词或读取来源已变化，请重新分析后再应用选角'}
 const profiles = normalizeProfiles(input.profiles)
 const profile = profiles.find(item => item.id === input.profileId)
 if (!profile) return {ok: false, error: '角色档案已删除或不存在，请刷新后重试'}
 if (profile.revision !== input.profileRevision) return {ok: false, error: `角色档案已更新（v${profile.revision}），当前匹配已过期，请重新确认后再应用`}
 if (!stringValue(input.speaker)) return {ok: false, error: '缺少说话人，无法应用选角'}
 let entry: CastEntry
 try { entry = buildCastEntry(input.speaker, profile, input.voices ?? []) }
 catch (error) { return {ok: false, error: error instanceof Error ? error.message : '角色档案当前不可用'} }
 return {ok: true, error: '', profile, role: voiceEligibility(profile, input.voices ?? []).role, entry}
}

/** 检查作品当前选角是否仍关联有效档案、真实已定档角色和一致版本。 */
export function assessCastEntry(speaker: string, entry: CastEntry | undefined | null, profilesInput?: CharacterProfile[] | null, voicesInput?: VoiceRole[] | null): CastAssessment {
 if (!entry) return {tone: 'info', stale: false, message: `尚未为「${speaker}」保存作品选角`}
 const profiles = normalizeProfiles(profilesInput)
 const voices = Array.isArray(voicesInput) ? voicesInput : []
 const warnings: string[] = []
 const role = voices.find(item => !!item && item.id === entry.roleId)
 const roleSelected = !!role && typeof role.selected === 'number' && Number.isInteger(role.selected) && role.selected >= 1
 const roleVersion = typeof role?.version === 'string' ? role!.version.trim() : ''
 if (!role) warnings.push('作品选角的声音角色在角色库中不存在，请重新选择')
 else {
  if (!roleSelected) warnings.push('作品选角的声音角色尚未定档（待选段），请重新确认')
  if (roleVersion !== stringValue(entry.version)) warnings.push(`作品选角版本 v${entry.version} 与角色库 ${roleVersion ? 'v' + roleVersion : '未标版本'} 不一致，请重新确认`)
 }
 if (entry.profileId) {
  const profile = profiles.find(item => item.id === entry.profileId)
  if (!profile) warnings.push('选角关联的角色档案已删除，请重新应用可用档案')
  else {
   if (profile.revision !== entry.profileRevision) warnings.push(`选角关联档案版本 v${entry.profileRevision ?? '?'} 已过期（当前 v${profile.revision}），请重新确认`)
   if (profile.voiceRoleId !== entry.roleId || profile.voiceVersion !== entry.version) warnings.push('选角与当前档案的声音绑定不一致，请重新应用')
   const eligibility = voiceEligibility(profile, voices)
   if (eligibility.blockers.length) warnings.push(`关联档案声音当前不可用：${eligibility.blockers[0]}`)
   if (!warnings.length) return {tone: 'ok', stale: false, message: `已关联角色档案「${profile.name}」v${profile.revision}，角色库已定档且版本一致`, profileId: profile.id, profileRevision: profile.revision, profileName: profile.name}
  }
 }
 if (warnings.length) return {tone: 'warning', stale: true, message: [...new Set(warnings)].join('；'), profileId: entry.profileId, profileRevision: entry.profileRevision}
 const name = stringValue(role?.name) || entry.name
 return {tone: 'info', stale: false, message: `作品已有选角：${name} v${entry.version}（未关联个人角色档案）`}
}

function buildVoiceMatches(speaker: string, features: SpeakerFeatures, profiles: CharacterProfile[], voices: VoiceRole[]): VoiceProfileMatch[] {
 const matches: VoiceProfileMatch[] = []
 for (const profile of profiles) {
  const eligibility = voiceEligibility(profile, voices)
  const explanations = [...eligibility.explanations]
  const blockers = [...eligibility.blockers]
  let eligible = eligibility.eligible
  if (profile.revision < 1) { blockers.push('角色档案版本无效，请刷新档案'); eligible = false }
  let castEntry: CastEntry | undefined
  if (eligible) {
   try { castEntry = buildCastEntry(speaker, profile, voices) }
   catch (error) {
    eligible = false
    blockers.push(error instanceof Error ? error.message.replace(/^声音档案当前不可用：/, '') : '角色档案当前不可用')
   }
  }
  let score = 0
  for (const desired of features.voiceTraits) {
   const direct = (profile.voiceTraits ?? []).find(term => termsMatch(desired, term))
   if (direct) { score += 10; explanations.push(`声音特征匹配：「${desired}」≈ 档案「${direct}」`); continue }
   const tag = (profile.tags ?? []).find(term => termsMatch(desired, term))
   if (tag) { score += 5; explanations.push(`档案标签补充匹配：「${desired}」≈ 标签「${tag}」`) }
  }
  if (features.ageGroup && profile.ageGroup) {
   if (termsMatch(features.ageGroup, profile.ageGroup)) { score += 20; explanations.push(`年龄感匹配：「${features.ageGroup}」≈ 档案「${profile.ageGroup}」`) }
   else { score = Math.max(0, score - 5); explanations.push(`年龄感不同：档案为「${profile.ageGroup}」，建议为「${features.ageGroup}」`) }
  } else if (features.ageGroup && !profile.ageGroup) {
   explanations.push(`档案未填写年龄感（建议「${features.ageGroup}」）`)
  }
  if (!features.voiceTraits.length && !features.ageGroup) explanations.push('当前稿未提供声音特征，仅按授权与定档可用性排序')
  const role = eligibility.role
  const selectedOk = !!role && typeof role.selected === 'number' && Number.isInteger(role.selected) && role.selected >= 1
  const samples = Array.isArray(role?.samples) ? role!.samples!.map(sample => sample?.file).filter((file): file is string => typeof file === 'string' && !!file) : []
  const hasClips = Array.isArray(role?.clips) && role!.clips!.length > 0
  matches.push({
   profileId: profile.id, profileRevision: profile.revision, name: profile.name, score, eligible, explanations, blockers, profile,
   roleId: stringValue(profile.voiceRoleId), roleName: stringValue(role?.name), version: stringValue(profile.voiceVersion),
   selected: selectedOk ? role!.selected! : null, hasSamples: samples.length > 0, hasClips, firstSample: samples[0] ?? '',
   ...(castEntry ? {castEntry} : {}),
  })
 }
 return sortMatches(matches)
}

function buildPortraitMatches(features: SpeakerFeatures, profiles: CharacterProfile[], assets: Asset[]): PortraitProfileMatch[] {
 const matches: PortraitProfileMatch[] = []
 for (const profile of profiles) {
  const availability = portraitAvailability(profile, assets)
  const explanations = [...availability.explanations]
  const blockers = [...availability.blockers]
  let eligible = availability.available
  if (profile.revision < 1) { blockers.push('角色档案版本无效，请刷新档案'); eligible = false }
  let score = 0, matchedAny = false
  if (features.ageGroup && profile.ageGroup) {
   if (termsMatch(features.ageGroup, profile.ageGroup)) { score += 20; matchedAny = true; explanations.push(`年龄感匹配：「${features.ageGroup}」≈ 档案「${profile.ageGroup}」`) }
   else explanations.push(`年龄感不同：档案为「${profile.ageGroup}」，建议为「${features.ageGroup}」`)
  }
  if (features.faceShape && profile.faceShape) {
   if (descriptorMatch(features.faceShape, profile.faceShape)) { score += 20; matchedAny = true; explanations.push(`脸型匹配：「${features.faceShape}」≈ 档案「${profile.faceShape}」`) }
   else explanations.push(`脸型不同：档案为「${profile.faceShape}」，建议为「${features.faceShape}」`)
  }
  if (features.appearance && profile.appearance) {
   if (descriptorMatch(features.appearance, profile.appearance)) { score += 15; matchedAny = true; explanations.push(`外观描述匹配：「${features.appearance.slice(0, 24)}${features.appearance.length > 24 ? '…' : ''}」≈ 档案「${profile.appearance.slice(0, 24)}${profile.appearance.length > 24 ? '…' : ''}」`) }
   else explanations.push('外观描述未直接匹配：需对照肖像人工确认。')
  }
  const tagged = new Set<string>()
  const desiredTerms = [features.ageGroup, features.faceShape, ...tokens(features.appearance)].filter(Boolean)
  for (const desired of desiredTerms) {
   if (tagged.has(desired)) continue
   const tag = (profile.tags ?? []).find(term => termsMatch(desired, term))
   if (tag) { tagged.add(desired); score += 5; explanations.push(`人物标签补充匹配：「${desired}」≈ 标签「${tag}」`) }
  }
  const hasPortraitFeatures = !!(features.ageGroup || features.faceShape || features.appearance)
  if (!hasPortraitFeatures) explanations.push('当前稿未提供人物外形特征，仅按授权与素材可用性排序')
  else if (!matchedAny && eligible) explanations.push('外形特征与档案描述未命中，需对照肖像人工确认')
  const asset = availability.asset
  matches.push({
   profileId: profile.id, profileRevision: profile.revision, name: profile.name, score, eligible, explanations, blockers, profile,
   assetId: stringValue(profile.portraitAssetId), assetName: stringValue(asset?.name), assetFileRef: stringValue(asset?.fileRef), portraitAllowed: profile.portraitAllowed === true,
  })
 }
 return sortMatches(matches)
}

function uncoveredVoiceFeatures(features: SpeakerFeatures, matches: VoiceProfileMatch[]): string[] {
 const uncovered: string[] = []
 for (const desired of features.voiceTraits) {
  const covered = matches.some(match => (match.profile.voiceTraits ?? []).some(term => termsMatch(desired, term)) || (match.profile.tags ?? []).some(term => termsMatch(desired, term)))
  if (!covered) uncovered.push(desired)
 }
 if (features.ageGroup) {
  const covered = matches.some(match => (!!match.profile.ageGroup && termsMatch(features.ageGroup, match.profile.ageGroup)) || (match.profile.tags ?? []).some(term => termsMatch(features.ageGroup, term)))
  if (!covered) uncovered.push(features.ageGroup)
 }
 return uncovered
}

function uncoveredPortraitFeatures(features: SpeakerFeatures, matches: PortraitProfileMatch[]): string[] {
 const uncovered: string[] = []
 if (features.ageGroup) {
  const covered = matches.some(match => (!!match.profile.ageGroup && termsMatch(features.ageGroup, match.profile.ageGroup)) || (match.profile.tags ?? []).some(term => termsMatch(features.ageGroup, term)))
  if (!covered) uncovered.push(features.ageGroup)
 }
 if (features.faceShape) {
  const covered = matches.some(match => (!!match.profile.faceShape && descriptorMatch(features.faceShape, match.profile.faceShape)) || (match.profile.tags ?? []).some(term => termsMatch(features.faceShape, term)))
  if (!covered) uncovered.push(features.faceShape)
 }
 if (features.appearance) {
  const wanted = tokens(features.appearance)
  const covered = matches.some(match => (!!match.profile.appearance && descriptorMatch(features.appearance, match.profile.appearance)) || wanted.some(token => (match.profile.tags ?? []).some(term => termsMatch(token, term))))
  if (!covered) uncovered.push(features.appearance)
 }
 return uncovered
}

function buildGaps(features: SpeakerFeatures, source: SpeakerFeatureSource, voiceMatches: VoiceProfileMatch[], portraitMatches: PortraitProfileMatch[], profilesCount: number, castStatus: CastAssessment): GapItem[] {
 const gaps: GapItem[] = []
 const add = (code: string, text: string) => { if (text && !gaps.some(item => item.code === code)) gaps.push({code, text}) }
 if (source.kind === 'rule') add('features-rule', '当前特征基于台词规则估算，年龄与外形等未知项需人工确认。')
 if (source.simulated) add('features-simulated', '当前角色建议来自模拟测试模型，仅供演练，不能视为真实分析。')
 if (!features.ageGroup) add('age-missing', '年龄未注明：系统不猜测年龄，需人工确认。')
 if (!features.faceShape && !features.appearance) add('appearance-missing', '人物外形特征未注明：缺少脸型与外观描述，人物匹配只能按授权与素材可用性排序。')
 if (!features.voiceTraits.length) add('voice-traits-missing', '声音特征未注明：无法按特征排序声音档案。')
 const eligibleVoices = voiceMatches.filter(match => match.eligible)
 if (!eligibleVoices.length) add('voice-none', profilesCount ? '缺少可用的已授权声音档案：需允许声音克隆、填写授权说明，且角色库中的声音已真实定档并与档案版本一致。' : '本库暂无角色档案，缺少可用声音来源。')
 else {
  const uncovered = uncoveredVoiceFeatures(features, eligibleVoices)
  if (uncovered.length) add('voice-uncovered', `本库可用声音档案未覆盖特征：${uncovered.join('、')}。`)
 }
 const eligiblePortraits = portraitMatches.filter(match => match.eligible)
 if (!eligiblePortraits.length) add('portrait-none', profilesCount ? '缺少可用人物肖像档案：需允许肖像复用、填写授权说明并绑定可用的肖像素材。' : '本库暂无角色档案，缺少可用人物肖像来源。')
 else {
  const uncovered = uncoveredPortraitFeatures(features, eligiblePortraits)
  if (uncovered.length) add('portrait-uncovered', `本库可用人物档案未覆盖外形特征：${uncovered.join('、')}。`)
 }
 if (castStatus.tone === 'info' && castStatus.message.startsWith('尚未为')) add('cast-missing', `${castStatus.message}，可从可用声音档案应用选角。`)
 else if (castStatus.tone === 'warning') add('cast-stale', castStatus.message)
 return gaps
}

/** 构建当前作品、当前台词与实时角色库/档案/素材的完整选角分析，结果可用 key 做切换作品与改稿的过期校验。 */
export function buildSmartCasting(input: SmartCastingInput): SmartCastingAnalysis {
 const projectId = stringValue(input.projectId)
 const scriptText = typeof input.scriptText === 'string' ? input.scriptText : ''
 const lines = parseScriptLines(scriptText)
 const loaded = input.loaded ?? null
 const sourceTag = loaded && stringValue(loaded.projectId) === projectId ? `${loaded.nodeId}:${loaded.outputHash}` : 'manual'
 const key = `${projectId}|${hashText(scriptText)}|${sourceTag}`
 const project = input.project && input.project.id === projectId ? input.project : null
 const n23 = resolveN23Needs({projectId, loaded, project, lines})
 const profiles = normalizeProfiles(input.profiles)
 const assets = Array.isArray(input.assets) ? input.assets : []
 const voices = Array.isArray(input.voices) ? input.voices : []
 const notes: string[] = []
 if (n23.reason) notes.push(n23.reason)
 for (const note of n23.notes) if (!notes.includes(note)) notes.push(note)

 const speakerOrder: string[] = []
 const bySpeaker = new Map<string, DialogueLine[]>()
 for (const line of lines) {
  const bucket = bySpeaker.get(line.speaker)
  if (bucket) bucket.push(line)
  else { bySpeaker.set(line.speaker, [line]); speakerOrder.push(line.speaker) }
 }
 const allSpeakers = speakerOrder
 const allTexts = lines.map(line => line.text)
 const speakers: SpeakerAnalysis[] = []
 for (const speaker of speakerOrder) {
  const speakerLines = bySpeaker.get(speaker) ?? []
  const texts = speakerLines.map(line => line.text)
  const needMatch = n23.usable && Object.prototype.hasOwnProperty.call(n23.matches, speaker) ? n23.matches[speaker] : undefined
  let features: SpeakerFeatures
  let source: SpeakerFeatureSource
  let explanations: FeatureExplanation[]
  if (needMatch?.accepted) {
   const need = needMatch.need
   const evidenceNote = `证据片段已与当前台词核对：「${need.evidence.slice(0, 30)}${need.evidence.length > 30 ? '…' : ''}」`
   const origin = n23.simulated ? 'N23 模拟建议（测试模型，仅供演练）' : 'N23 模型建议（characterNeeds）'
   features = {
    ageGroup: need.ageGroup, voiceTraits: [...need.voiceTraits], faceShape: need.faceShape, appearance: need.appearance, evidence: need.evidence,
    uncertainties: [
     ...need.uncertainties,
     ...(n23.simulated ? ['该建议来自模拟测试模型，仅供演练，需人工核实。'] : []),
    ],
   }
   source = {
    kind: 'n23-model',
    label: n23.simulated ? 'N23 模拟建议（测试模型）' : 'N23 模型建议（characterNeeds）',
    note: n23.simulated ? '来自当前 N23 稿的 characterNeeds；该稿由模拟测试模型生成，仅供演练，不代表真实分析，请人工核对全部特征。' : '来自当前 N23 稿的 characterNeeds，已核对台词内容与证据片段，仍需人工核对。',
    simulated: n23.simulated,
    evidenceVerified: true,
   }
   explanations = []
   if (need.ageGroup) explanations.push({field: 'ageGroup', value: need.ageGroup, reason: `${origin}；${evidenceNote}`})
   for (const trait of need.voiceTraits) explanations.push({field: 'voiceTraits', value: trait, reason: `${origin}；${evidenceNote}`})
   if (need.faceShape) explanations.push({field: 'faceShape', value: need.faceShape, reason: `${origin}；${evidenceNote}`})
   if (need.appearance) explanations.push({field: 'appearance', value: need.appearance, reason: `${origin}；${evidenceNote}`})
  } else {
   const derived = deriveRuleFeatures(speakerLines)
   features = {...derived.features, evidence: derived.features.evidence || texts[0] || ''}
   const fallbackReason = n23.usable && n23.hasNeeds ? '当前 N23 characterNeeds 未包含该说话人，或该说话人的建议缺少/不匹配台词证据，已改为基于当前台词规则分析。' : n23.reason
   source = {
    kind: 'rule',
    label: '台词规则分析',
    note: `未采用 N23 角色建议，已依据当前台词的标点与句长规则估算；不猜测年龄和人物外形。${fallbackReason ? ' ' + fallbackReason : ''}`,
    simulated: false,
    evidenceVerified: false,
   }
   explanations = derived.explanations
  }
  const generatedQueries = generateSearchQueries(features, {speaker, dialogueTexts: allTexts, allSpeakers})
  const voiceMatches = buildVoiceMatches(speaker, features, profiles, voices)
  const portraitMatches = buildPortraitMatches(features, profiles, assets)
  const castRow = (project?.voiceCast ?? []).find(row => !!row && typeof row.speaker === 'string' && row.speaker.trim() === speaker)
  const cast = castRow ? {...castRow} as CastEntry : null
  const castStatus = assessCastEntry(speaker, cast ?? undefined, profiles, voices)
  const charCount = texts.reduce((sum, text) => sum + text.replace(/\s+/g, '').length, 0)
  speakers.push({
   speaker, lineCount: speakerLines.length, charCount, lines: texts, firstLine: texts[0] ?? '', features, source, explanations,
   gaps: buildGaps(features, source, voiceMatches, portraitMatches, profiles.length, castStatus),
   voiceMatches, portraitMatches, generatedQueries, cast, castStatus,
  })
 }
 return {
  projectId, key, lines, lineCount: lines.length, speakerCount: speakers.length, speakers, n23, notes,
  profilesCount: profiles.length, voiceRolesCount: voices.length,
 }
}
