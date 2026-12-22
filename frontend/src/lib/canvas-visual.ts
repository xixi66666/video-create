import type { Asset, VoiceCastEntry } from './domain.ts'
import {
  emptyVisualWorkbench,
  mediaKind,
  videoCoverageGaps,
  type VisualBatch,
  type VisualCandidate,
  type VisualNeed,
  type VisualPlacement,
  type VisualWorkbench,
} from './visual-candidates.ts'
import {
  characterViewNames,
  characterViews,
  normalizeCharacterViews,
  profileImportActionState,
  validateCharacterDraft,
  validateCharacterIdentity,
  validateProfileForImport,
  type CharacterDraft,
  type CharacterView,
  type ProfileImportState,
  type ProfileViewSource,
  type VisualCharacter,
  type VisualCharacterViews,
} from './visual-character.ts'

/** 画布视觉侧栏（人物选型、抽卡、候选采用）的纯数据逻辑。 */

export type CandidateSourceKey = 'local' | 'api' | 'ltx' | 'profile' | 'manual' | 'other'
export interface CandidateSource {
  key: CandidateSourceKey
  label: string
}
export type CandidateStatusFilter = 'ALL' | 'PENDING' | 'KEPT' | 'REJECTED' | 'USED'
export type CandidateTone = 'mint' | 'neutral' | 'warn' | 'muted'
export type AdoptPurpose = 'TIMELINE' | 'REFERENCE'
export const referenceRoles = ['GENERAL', 'FIRST_FRAME', 'LAST_FRAME', 'CHARACTER', 'STYLE'] as const
export type AdoptReferenceRole = (typeof referenceRoles)[number]
export const referenceRoleNames: Record<string, string> = {
  GENERAL: '一般参考',
  FIRST_FRAME: '首帧参考',
  LAST_FRAME: '尾帧参考',
  CHARACTER: '人物参考',
  STYLE: '风格参考',
}
export const candidateStatusNames: Record<VisualCandidate['status'], string> = {
  PENDING: '待选',
  KEPT: '已保留',
  REJECTED: '已淘汰',
}
export const productionNodeNames: Record<string, string> = {
  N27: '主体内容 · N27',
  N29: '辅助画面 · N29',
}
export const CONFIRM_REQUIRED = '请勾选确认后再提交采用'
const CODE_PATTERN = /^[A-Za-z0-9_-]{1,100}$/
const MAX_RANGE_MS = 86_400_000

type BatchLike = Partial<Pick<VisualBatch, 'generationSource' | 'modelSnapshot' | 'parameters'>> & { profileImport?: unknown }
type NeedLike = Pick<VisualNeed, 'id'> & { profileImport?: unknown }

export function workbenchOf(project?: { visualWorkbench?: VisualWorkbench } | null): VisualWorkbench {
  return project?.visualWorkbench ?? emptyVisualWorkbench()
}

export function isProfileImportBatch(batch?: BatchLike | null): boolean {
  return batch?.profileImport === true
}

export function isProfileImportNeed(need?: NeedLike | null): boolean {
  return need?.profileImport === true
}

/* 预览素材校验：只允许本机文件接口的合法原件引用，候选与当前作品素材记录必须一致。 */
export const SAFE_PREVIEW_REF_PATTERN = /^\/api\/v1\/files\/[A-Za-z0-9_-]{1,64}$/
const PROFILE_PREVIEW_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export function isSafePreviewRef(value: unknown): value is string {
  return typeof value === 'string' && SAFE_PREVIEW_REF_PATTERN.test(value)
}

export type PreviewAssetRecord = Pick<Asset, 'id' | 'projectId' | 'type' | 'fileRef'>
export interface CandidatePreview {
  url: string
  kind: 'IMAGE' | 'VIDEO'
}

/** 候选预览：必须在当前作品 assetMap 中有对应素材，fileRef 一致且安全，素材种类与候选类型一致；否则不可预览。 */
export function resolveCandidatePreview(
  candidate: Pick<VisualCandidate, 'assetId' | 'fileRef' | 'mediaKind'> | null | undefined,
  assetsById: ReadonlyMap<string, PreviewAssetRecord>,
  projectId: string,
): CandidatePreview | undefined {
  if (!candidate || !projectId) return undefined
  const kind = candidate.mediaKind
  if (kind !== 'IMAGE' && kind !== 'VIDEO') return undefined
  if (!isSafePreviewRef(candidate.fileRef)) return undefined
  const asset = assetsById.get(candidate.assetId)
  if (!asset || asset.projectId !== projectId) return undefined
  if (asset.fileRef !== candidate.fileRef || !isSafePreviewRef(asset.fileRef)) return undefined
  if (mediaKind(String(asset.type ?? '').trim().toLowerCase()) !== kind) return undefined
  return { url: asset.fileRef, kind }
}

export function candidatePreviewMap(
  candidates: readonly Pick<VisualCandidate, 'id' | 'assetId' | 'fileRef' | 'mediaKind'>[],
  assetsById: ReadonlyMap<string, PreviewAssetRecord>,
  projectId: string,
): Record<string, CandidatePreview> {
  const map: Record<string, CandidatePreview> = {}
  for (const candidate of candidates) {
    const preview = resolveCandidatePreview(candidate, assetsById, projectId)
    if (preview) map[candidate.id] = preview
  }
  return map
}

export interface ProfilePreviewEntry {
  view: CharacterView
  label: string
  assetId: string
  url?: string
}

/** 档案导入预览：仅当档案授权、授权说明与逐张素材授权链全部通过校验时，返回 PNG/JPEG/WebP 且引用安全的库文件地址。 */
export function profilePreviewEntries(profile: ProfileViewSource, assets: Asset[]): ProfilePreviewEntry[] {
  const validation = validateProfileForImport(profile, assets)
  return validation.entries.map(entry => {
    let url: string | undefined
    if (validation.ok) {
      const asset = assets.find(item => item.id === entry.assetId)
      if (asset && PROFILE_PREVIEW_TYPES.has(String(asset.type ?? '').trim().toLowerCase()) && isSafePreviewRef(asset.fileRef)) url = asset.fileRef
    }
    return { view: entry.view, label: entry.label, assetId: entry.assetId, ...(url ? { url } : {}) }
  })
}

/** 按批次来源归类，供筛选和对比标签使用；不代表已经调用过外部服务。 */
export function batchSource(batch?: BatchLike | null): CandidateSource {
  if (!batch) return { key: 'other', label: '未知批次' }
  if (batch.profileImport === true) return { key: 'profile', label: '角色档案导入' }
  const parameters = batch.parameters && typeof batch.parameters === 'object' ? batch.parameters : {}
  if (typeof parameters.localComfyTemplateId === 'string' && parameters.localComfyTemplateId.trim()) return { key: 'local', label: '本机 ComfyUI' }
  if (batch.generationSource === 'MEDIA_API') return { key: 'api', label: '远程媒体 API' }
  if (batch.generationSource === 'SELF_HOSTED_LTX') return { key: 'ltx', label: '自托管 LTX' }
  if (batch.modelSnapshot?.provider === 'MANUAL_IMPORT') return { key: 'manual', label: '手工导入 / 外部模型' }
  return { key: 'other', label: '登记模型批次' }
}

export function batchSummary(batch: Pick<VisualBatch, 'mediaKind' | 'modelSnapshot'>): string {
  return `${batch.mediaKind === 'IMAGE' ? '图片' : '视频'} · ${batch.modelSnapshot?.name || '未记录模型'}`
}

export function isProfileImportCandidate(wb: VisualWorkbench, candidate: Pick<VisualCandidate, 'batchId' | 'needId'>): boolean {
  const batch = wb.batches.find(item => item.id === candidate.batchId)
  if (batch) return isProfileImportBatch(batch)
  return wb.needs.some(item => item.id === candidate.needId && isProfileImportNeed(item))
}

/** 面向用户展示的画面需求，不包含人物档案导入自动建立的内部需求。 */
export function userNeeds(wb: VisualWorkbench): VisualNeed[] {
  return wb.needs.filter(need => !isProfileImportNeed(need))
}

export function userNeedsNewestFirst(wb: VisualWorkbench): VisualNeed[] {
  return userNeeds(wb).slice().reverse()
}

export function batchesForNeed(wb: VisualWorkbench, needId: string, options: { includeProfileImport?: boolean } = {}): VisualBatch[] {
  const need = wb.needs.find(item => item.id === needId)
  const allowProfile = options.includeProfileImport === true || (!!need && isProfileImportNeed(need))
  return wb.batches.filter(batch => batch.needId === needId && (allowProfile || !isProfileImportBatch(batch))).slice().reverse()
}

export function activePlacements(wb: VisualWorkbench): VisualPlacement[] {
  return wb.placements.filter(placement => placement.active)
}

export function activePlacementsForNeed(wb: VisualWorkbench, needId: string): VisualPlacement[] {
  return wb.placements.filter(placement => placement.active && placement.needId === needId)
}

export function usedCount(wb: VisualWorkbench, candidateId: string): number {
  return wb.placements.filter(placement => placement.active && placement.candidateId === candidateId).length
}

export function needStats(wb: VisualWorkbench, needId: string): { batches: number; candidates: number; used: number } {
  return {
    batches: wb.batches.filter(batch => batch.needId === needId && !isProfileImportBatch(batch)).length,
    candidates: wb.candidates.filter(candidate => candidate.needId === needId).length,
    used: wb.placements.filter(placement => placement.active && placement.needId === needId).length,
  }
}

export interface CandidateQuery {
  needId?: string
  batchId?: string
  source?: CandidateSourceKey | 'ALL'
  status?: CandidateStatusFilter
  includeProfileImport?: boolean
  excludeCandidateId?: string
}

/** 最新的候选在前；指定需求或批次范围时按真实归属筛选，不跨作品读取。 */
export function queryCandidates(wb: VisualWorkbench, query: CandidateQuery = {}): VisualCandidate[] {
  const batches = new Map(wb.batches.map(batch => [batch.id, batch]))
  const used = new Set(wb.placements.filter(placement => placement.active).map(placement => placement.candidateId))
  const scoped = !!(query.needId || query.batchId)
  const status = query.status ?? 'ALL'
  const result: VisualCandidate[] = []
  for (let index = wb.candidates.length - 1; index >= 0; index--) {
    const candidate = wb.candidates[index]
    if (query.excludeCandidateId && candidate.id === query.excludeCandidateId) continue
    if (query.needId && candidate.needId !== query.needId) continue
    if (query.batchId && candidate.batchId !== query.batchId) continue
    if (!scoped && query.includeProfileImport !== true && isProfileImportCandidate(wb, candidate)) continue
    if (query.source && query.source !== 'ALL' && batchSource(batches.get(candidate.batchId)).key !== query.source) continue
    if (status === 'USED') {
      if (!used.has(candidate.id)) continue
    } else if (status !== 'ALL' && candidate.status !== status) continue
    result.push(candidate)
  }
  return result
}

export function candidateState(wb: VisualWorkbench, candidate: Pick<VisualCandidate, 'id' | 'status'>): { label: string; tone: CandidateTone; used: number } {
  const used = usedCount(wb, candidate.id)
  if (used > 0) return { label: `已用 ${used} 处`, tone: 'mint', used }
  if (candidate.status === 'KEPT') return { label: '已保留', tone: 'mint', used: 0 }
  if (candidate.status === 'REJECTED') return { label: '已淘汰', tone: 'muted', used: 0 }
  return { label: '待选', tone: 'neutral', used: 0 }
}

export function formatSeconds(ms?: number): string {
  const value = typeof ms === 'number' && Number.isFinite(ms) ? ms / 1000 : 0
  return value.toFixed(3).replace(/\.?0+$/, '') || '0'
}

export function formatMoney(cents: number): string {
  return (Number.isFinite(cents) ? cents / 100 : 0).toFixed(2)
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '未记录'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN')
}

export function placementLocation(placement: Pick<VisualPlacement, 'purpose' | 'referenceRole' | 'trackId' | 'targetStartMs' | 'targetEndMs'>): string {
  if (placement.purpose === 'REFERENCE') return `参考 · ${referenceRoleNames[placement.referenceRole ?? 'GENERAL'] ?? '一般参考'}`
  return `${placement.trackId ?? 'V1'} · ${formatSeconds(placement.targetStartMs)}–${formatSeconds(placement.targetEndMs)} 秒`
}

/** 与 VideoCandidates 原规则一致：仅 N27 主体内容检查动态片段覆盖缺口。 */
export function coverageGapsForNeed(wb: VisualWorkbench, need?: VisualNeed | null): { startMs: number; endMs: number }[] {
  if (!need || need.productionNodeId !== 'N27') return []
  return videoCoverageGaps(need, wb.placements.filter(placement => placement.active && placement.needId === need.id))
}

export function candidatesLink(projectId: string, needId?: string): { path: string; query: Record<string, string> } {
  return { path: '/candidates', query: needId ? { projectId, need: needId } : { projectId } }
}

/** 配音工作台作品上下文链接：只携带当前作品编号，由工作台读取对应作品台词与选角。 */
export function voiceWorkbenchLink(projectId: unknown): { path: string; query: { projectId: string } } {
  return { path: '/voice', query: { projectId: typeof projectId === 'string' ? projectId.trim() : '' } }
}

export function toggleCompareIds(current: string[], candidateId: string, availableIds: Iterable<string>, max = 2): { ids: string[]; error: string } {
  const valid = new Set(availableIds)
  const base = current.filter(id => valid.has(id))
  if (base.includes(candidateId)) return { ids: base.filter(id => id !== candidateId), error: '' }
  if (base.length >= max) return { ids: base, error: `最多同时对比 ${max} 个候选，请先移出一条` }
  return { ids: [...base, candidateId], error: '' }
}

/** 秒输入转换为毫秒整数；拒绝 NaN、负数和超出 24 小时的异常值。 */
export function msFromSeconds(value: unknown): number | null {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (!Number.isFinite(num) || num < 0) return null
  const ms = Math.round(num * 1000)
  return Number.isSafeInteger(ms) && ms <= MAX_RANGE_MS ? ms : null
}

export function secondsFromMs(ms: number): number {
  return Math.round(ms) / 1000
}

export interface AdoptFormValues {
  purpose: AdoptPurpose
  referenceRole: string
  trackId: string
  sourceDuration: number | string
  sourceIn: number | string
  sourceOut: number | string
  targetStart: number | string
  targetEnd: number | string
  reason: string
  replacesId: string
  confirmed: boolean
}

export interface VisualAdoptPayload {
  projectId: string
  id: string
  candidateId: string
  purpose: AdoptPurpose
  reason: string
  referenceRole?: string
  trackId?: string
  sourceInMs?: number
  sourceOutMs?: number
  sourceDurationMs?: number
  targetStartMs?: number
  targetEndMs?: number
  replacesId?: string
}

export interface AdoptValidationInput {
  candidate?: VisualCandidate | null
  need?: VisualNeed | null
  placements: VisualPlacement[]
  form: AdoptFormValues
}

/** 采用表单默认值：静态图片固定为参考；动态视频按原速保持成片区间与素材片段等长。 */
export function initialAdoptForm(input: {
  candidate: VisualCandidate
  need?: VisualNeed | null
  placements?: VisualPlacement[]
  replaceId?: string
  durationMs?: number
}): AdoptFormValues {
  const { candidate, need } = input
  const isVideo = candidate.mediaKind === 'VIDEO'
  const activeForNeed = (input.placements ?? []).filter(placement => placement.active && placement.needId === candidate.needId)
  const requested = input.replaceId ? activeForNeed.find(placement => placement.id === input.replaceId) : undefined
  const replace = requested && (isVideo || requested.purpose === 'REFERENCE') ? requested : undefined
  const purpose: AdoptPurpose = isVideo ? replace?.purpose ?? 'TIMELINE' : 'REFERENCE'
  const known = typeof candidate.durationMs === 'number' && candidate.durationMs > 0
    ? candidate.durationMs
    : typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0
      ? Math.round(input.durationMs)
      : 0
  const desiredStart = need?.desiredStartMs ?? 0
  const desiredEnd = need?.desiredEndMs
  const windowMs = desiredEnd !== undefined ? Math.max(0, desiredEnd - desiredStart) : 0
  const replaceLengthMs = replace?.purpose === 'TIMELINE' && replace.targetStartMs !== undefined && replace.targetEndMs !== undefined && replace.targetEndMs > replace.targetStartMs
    ? replace.targetEndMs - replace.targetStartMs
    : 0
  const referenceRole = replace?.referenceRole && (referenceRoles as readonly string[]).includes(replace.referenceRole) ? replace.referenceRole : 'GENERAL'
  if (!isVideo) {
    return {
      purpose: 'REFERENCE',
      referenceRole,
      trackId: 'V1',
      sourceDuration: 0,
      sourceIn: 0,
      sourceOut: 0,
      targetStart: 0,
      targetEnd: 0,
      reason: '',
      replacesId: replace?.id ?? '',
      confirmed: false,
    }
  }
  let targetStartMs = replace?.targetStartMs ?? desiredStart
  let sourceInMs = 0
  let sourceOutMs = 0
  if (replace && replace.candidateId === candidate.id && replace.sourceInMs !== undefined && replace.sourceOutMs !== undefined) {
    sourceInMs = replace.sourceInMs
    sourceOutMs = replace.sourceOutMs
  } else {
    // 时长未知时先给 3 秒默认片段（不超过目标区间），待读取到真实时长后再由用户核对。
    const length = replaceLengthMs > 0
      ? replaceLengthMs
      : known > 0
        ? (windowMs > 0 ? windowMs : 3000)
        : (windowMs > 0 ? Math.min(windowMs, 3000) : 3000)
    sourceInMs = 0
    sourceOutMs = known > 0 ? Math.min(known, length) : length
  }
  let targetEndMs = targetStartMs + (sourceOutMs - sourceInMs)
  if (purpose === 'REFERENCE') {
    targetStartMs = desiredStart
    targetEndMs = 0
  }
  return {
    purpose,
    referenceRole,
    trackId: replace?.trackId ?? 'V1',
    sourceDuration: secondsFromMs(known),
    sourceIn: secondsFromMs(sourceInMs),
    sourceOut: secondsFromMs(sourceOutMs),
    targetStart: secondsFromMs(targetStartMs),
    targetEnd: secondsFromMs(targetEndMs),
    reason: '',
    replacesId: replace?.id ?? '',
    confirmed: false,
  }
}

/** 可替换的采用记录：同一需求、仍在生效且用途兼容（静态图只替换参考）。 */
export function replacementPlacements(placements: VisualPlacement[], candidate: Pick<VisualCandidate, 'mediaKind' | 'needId'>, purpose: AdoptPurpose): VisualPlacement[] {
  const effective: AdoptPurpose = candidate.mediaKind === 'IMAGE' ? 'REFERENCE' : purpose
  return placements.filter(placement => placement.active && placement.needId === candidate.needId && placement.purpose === effective)
}

/** 镜像服务端采用校验：用途原因、显式确认、静态图不当成片、原速等长、目标范围、轨道不重叠。 */
export function validateAdoptInput(input: AdoptValidationInput): string[] {
  const errors: string[] = []
  const { candidate, need, form } = input
  if (!candidate) return ['候选不存在或已移除']
  if (!need || need.id !== candidate.needId) errors.push('候选所属画面需求不存在，无法采用')
  else if (need.productionNodeId !== 'N27' && need.productionNodeId !== 'N29') errors.push('请先为画面需求指定制作任务归属（N27 或 N29）')
  if (candidate.status === 'REJECTED') errors.push('已淘汰候选不能采用，请先在画面抽卡页恢复候选')
  const isVideo = candidate.mediaKind === 'VIDEO'
  const purpose = form.purpose
  if (purpose !== 'TIMELINE' && purpose !== 'REFERENCE') errors.push('请选择采用用途')
  if (!isVideo && purpose === 'TIMELINE') errors.push('静态图片不能作为成片片段采用，只能作为参考素材')
  if (!form.confirmed) errors.push(CONFIRM_REQUIRED)
  const reason = typeof form.reason === 'string' ? form.reason.trim() : ''
  if (!reason) errors.push('请填写采用原因')
  else if (reason.length > 2000) errors.push('采用原因不能超过 2000 个字符')

  let sourceInMs: number | null = null
  let sourceOutMs: number | null = null
  let sourceDurationMs: number | null = null
  if (isVideo) {
    sourceInMs = msFromSeconds(form.sourceIn)
    sourceOutMs = msFromSeconds(form.sourceOut)
    if (sourceInMs === null) errors.push('素材入点须为有效的非负秒数')
    if (sourceOutMs === null) errors.push('素材出点须为有效的非负秒数')
    if (sourceInMs !== null && sourceOutMs !== null && sourceOutMs <= sourceInMs) errors.push('素材出点必须晚于入点')
    if (typeof candidate.durationMs === 'number' && Number.isSafeInteger(candidate.durationMs) && candidate.durationMs > 0) {
      sourceDurationMs = candidate.durationMs
    } else {
      sourceDurationMs = msFromSeconds(form.sourceDuration)
      if (sourceDurationMs === null || sourceDurationMs <= 0) errors.push('请填写有效的素材总时长（秒）')
    }
    if (sourceDurationMs !== null && sourceOutMs !== null && sourceOutMs > sourceDurationMs) errors.push('素材出点超过素材时长')
  }

  let targetStartMs: number | null = null
  let targetEndMs: number | null = null
  if (purpose === 'TIMELINE' && isVideo) {
    targetStartMs = msFromSeconds(form.targetStart)
    targetEndMs = msFromSeconds(form.targetEnd)
    if (targetStartMs === null) errors.push('成片起点须为有效的非负秒数')
    if (targetEndMs === null) errors.push('成片终点须为有效的非负秒数')
    if (targetStartMs !== null && targetEndMs !== null && targetEndMs <= targetStartMs) errors.push('成片终点必须晚于起点')
    if (need && need.desiredStartMs !== undefined && need.desiredEndMs !== undefined && targetStartMs !== null && targetEndMs !== null && targetEndMs > targetStartMs
      && (targetStartMs < need.desiredStartMs || targetEndMs > need.desiredEndMs)) {
      errors.push('采用位置超出此需求的目标范围')
    }
    if (targetStartMs !== null && targetEndMs !== null && targetEndMs > targetStartMs && sourceInMs !== null && sourceOutMs !== null && sourceOutMs > sourceInMs
      && targetEndMs - targetStartMs !== sourceOutMs - sourceInMs) {
      errors.push('原速采用时，成片时长须与素材片段时长一致')
    }
    const trackId = (form.trackId ?? '').trim() || 'V1'
    if (!CODE_PATTERN.test(trackId)) errors.push('画面轨道编号须为 1 到 100 位字母、数字、下划线或连字符')
  } else if (purpose === 'REFERENCE') {
    if (!(referenceRoles as readonly string[]).includes(form.referenceRole || 'GENERAL')) errors.push('参考用途无效')
  }

  const replacesId = (form.replacesId ?? '').trim()
  if (replacesId) {
    const replaced = input.placements.find(placement => placement.id === replacesId)
    if (!replaced || !replaced.active || replaced.needId !== candidate.needId) errors.push('只能替换此需求下仍在使用的采用记录')
  }
  if (purpose === 'TIMELINE' && isVideo && targetStartMs !== null && targetEndMs !== null && targetEndMs > targetStartMs) {
    const trackId = (form.trackId ?? '').trim() || 'V1'
    if (CODE_PATTERN.test(trackId)) {
      const overlap = input.placements.find(placement => placement.active && placement.id !== replacesId && placement.purpose === 'TIMELINE'
        && (placement.trackId ?? 'V1') === trackId && placement.targetStartMs !== undefined && placement.targetEndMs !== undefined
        && placement.targetStartMs < targetEndMs && targetStartMs < placement.targetEndMs)
      if (overlap) errors.push('同一画面轨道已有重叠采用，请替换现有记录或调整范围')
    }
  }
  return errors
}

/** 构造 ADOPT_VISUAL_CANDIDATE payload；只写采用方案，不写节点产物或素材状态。 */
export function buildAdoptPayload(input: AdoptValidationInput & { projectId: unknown; placementId: unknown }): VisualAdoptPayload {
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
  if (!projectId || projectId.length > 90 || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('作品编号无效')
  const placementId = typeof input.placementId === 'string' ? input.placementId.trim() : ''
  if (!CODE_PATTERN.test(placementId)) throw new Error('采用记录编号无效')
  const errors = validateAdoptInput(input)
  if (errors.length) throw new Error(errors[0])
  const { candidate, form } = input
  if (!candidate) throw new Error('候选不存在或已移除')
  const payload: VisualAdoptPayload = {
    projectId,
    id: placementId,
    candidateId: candidate.id,
    purpose: form.purpose,
    reason: form.reason.trim(),
  }
  if (candidate.mediaKind === 'VIDEO') {
    const sourceDurationMs = typeof candidate.durationMs === 'number' && Number.isSafeInteger(candidate.durationMs) && candidate.durationMs > 0
      ? candidate.durationMs
      : msFromSeconds(form.sourceDuration)
    if (sourceDurationMs === null) throw new Error('请填写有效的素材总时长（秒）')
    payload.sourceInMs = msFromSeconds(form.sourceIn) ?? 0
    payload.sourceOutMs = msFromSeconds(form.sourceOut) ?? 0
    payload.sourceDurationMs = sourceDurationMs
  }
  if (candidate.mediaKind === 'VIDEO' && form.purpose === 'TIMELINE') {
    payload.targetStartMs = msFromSeconds(form.targetStart) ?? 0
    payload.targetEndMs = msFromSeconds(form.targetEnd) ?? 0
    payload.trackId = form.trackId.trim() || 'V1'
  } else {
    payload.referenceRole = form.referenceRole || 'GENERAL'
  }
  const replacesId = form.replacesId.trim()
  if (replacesId) payload.replacesId = replacesId
  return payload
}

export interface CreateNeedFields {
  title: unknown
  description?: unknown
  productionNodeId: unknown
  shotId?: unknown
  motionIntent?: unknown
  hasRange?: boolean
  desiredStartMs?: unknown
  desiredEndMs?: unknown
}

export interface CreateNeedInput {
  id: string
  title: string
  description: string
  productionNodeId: 'N27' | 'N29'
  shotId?: string
  motionIntent: 'ACTION' | 'STILL'
  desiredStartMs?: number
  desiredEndMs?: number
}

export interface CreateNeedRequest {
  type: 'CREATE_VISUAL_NEED'
  payload: CreateNeedInput & { projectId: string }
}

function validMs(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_RANGE_MS) throw new Error(`${label}须为有效的非负整数毫秒`)
  return value
}

/** 画面需求创建字段，复用 CREATE_VISUAL_NEED 既有合同；分镜编号可选。 */
export function buildCreateNeedFields(input: CreateNeedFields): Omit<CreateNeedInput, 'id'> {
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title || title.length > 120) throw new Error('画面需求名称须为 1 到 120 个字符')
  if (input.description !== undefined && input.description !== null && typeof input.description !== 'string') throw new Error('画面描述格式无效')
  const description = typeof input.description === 'string' ? input.description.trim() : ''
  if (description.length > 10000) throw new Error('画面描述不能超过 10000 个字符')
  const productionNodeId = input.productionNodeId
  if (productionNodeId !== 'N27' && productionNodeId !== 'N29') throw new Error('画面需求只能归属主体内容 N27 或辅助画面 N29')
  if (input.shotId !== undefined && input.shotId !== null && typeof input.shotId !== 'string') throw new Error('分镜编号格式无效')
  const shotId = typeof input.shotId === 'string' ? input.shotId.trim() : ''
  if (shotId.length > 100) throw new Error('分镜编号不能超过 100 个字符')
  const motionIntent = input.motionIntent ?? 'ACTION'
  if (motionIntent !== 'ACTION' && motionIntent !== 'STILL') throw new Error('画面意图无效')
  const fields: Omit<CreateNeedInput, 'id'> = {
    title,
    description,
    productionNodeId,
    motionIntent,
    ...(shotId ? { shotId } : {}),
  }
  if (input.hasRange) {
    const desiredStartMs = validMs(input.desiredStartMs, '目标起点')
    const desiredEndMs = validMs(input.desiredEndMs, '目标终点')
    if (desiredEndMs <= desiredStartMs) throw new Error('目标范围终点必须晚于起点')
    fields.desiredStartMs = desiredStartMs
    fields.desiredEndMs = desiredEndMs
  }
  return fields
}

export function buildCreateNeedCommand(input: CreateNeedFields & { projectId: unknown; id: unknown }): CreateNeedRequest {
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
  if (!projectId || projectId.length > 90 || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('作品编号无效')
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!CODE_PATTERN.test(id)) throw new Error('画面需求编号无效')
  return {
    type: 'CREATE_VISUAL_NEED',
    payload: { projectId, id, ...buildCreateNeedFields(input) },
  }
}

export interface CharacterViewSlot {
  view: CharacterView
  label: string
  candidateId?: string
  candidate?: VisualCandidate
  available: boolean
  assetName: string
}

/** 五视图固定顺序，缺失视图也保留占位，便于对比和编辑。 */
export function characterViewSlots(
  character: Pick<VisualCharacter, 'views'> | null | undefined,
  candidates: VisualCandidate[],
  assets: Array<Pick<Asset, 'id' | 'name'>>,
): CharacterViewSlot[] {
  const candidateById = new Map(candidates.map(candidate => [candidate.id, candidate]))
  const assetById = new Map(assets.map(asset => [asset.id, asset]))
  return characterViews.map(view => {
    const candidateId = character?.views?.[view]
    const candidate = candidateId ? candidateById.get(candidateId) : undefined
    const asset = candidate ? assetById.get(candidate.assetId) : undefined
    return {
      view,
      label: characterViewNames[view],
      ...(candidateId ? { candidateId } : {}),
      ...(candidate ? { candidate } : {}),
      available: !!candidate && candidate.mediaKind === 'IMAGE' && candidate.status !== 'REJECTED',
      assetName: asset?.name ?? candidateId ?? '',
    }
  })
}

export function assignedViewSlots(
  character: Pick<VisualCharacter, 'views'>,
  candidates: VisualCandidate[],
  assets: Array<Pick<Asset, 'id' | 'name'>>,
): CharacterViewSlot[] {
  return characterViewSlots(character, candidates, assets).filter(slot => !!slot.candidateId)
}

/** 某视图可选图片：本作品未淘汰图片候选，且未被其他视图占用。 */
export function availableViewCandidates(candidates: VisualCandidate[], draft: Pick<CharacterDraft, 'views'>, view: CharacterView): VisualCandidate[] {
  const used = new Set(Object.entries(draft.views ?? {}).filter(([key, value]) => key !== view && !!value).map(([, value]) => value!))
  return candidates.filter(candidate => candidate.mediaKind === 'IMAGE' && candidate.status !== 'REJECTED' && (candidate.id === draft.views[view] || !used.has(candidate.id)))
}

export function characterDraftKey(draft: CharacterDraft): string {
  const views: Record<string, string> = {}
  for (const view of characterViews) {
    const value = draft.views?.[view]
    if (value) views[view] = value
  }
  return JSON.stringify({ id: draft.id, name: draft.name, description: draft.description, views })
}

export interface SaveCharacterRequest {
  type: 'SAVE_VISUAL_CHARACTER'
  payload: { projectId: string; id: string; name: string; description: string; views: VisualCharacterViews }
}

export function buildSaveCharacterCommand(input: {
  projectId: unknown
  draft: CharacterDraft
  candidates: VisualCandidate[]
  characters: VisualCharacter[]
  newId: unknown
}): SaveCharacterRequest {
  const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : ''
  if (!projectId || projectId.length > 90 || !/^[A-Za-z0-9_-]+$/.test(projectId)) throw new Error('作品编号无效')
  const draft: CharacterDraft = {
    id: typeof input.draft.id === 'string' ? input.draft.id.trim() : '',
    name: typeof input.draft.name === 'string' ? input.draft.name : '',
    description: typeof input.draft.description === 'string' ? input.draft.description : '',
    views: input.draft.views ?? {},
  }
  const errors = validateCharacterDraft(draft, input.candidates, input.characters)
  if (errors.length) throw new Error(errors[0])
  const id = draft.id || (typeof input.newId === 'string' ? input.newId.trim() : '')
  if (!CODE_PATTERN.test(id)) throw new Error('人物编号无效')
  const identity = validateCharacterIdentity(draft.name, draft.description, input.characters, draft.id || undefined)
  const views = normalizeCharacterViews(draft.views, input.candidates)
  return {
    type: 'SAVE_VISUAL_CHARACTER',
    payload: { projectId, id, name: identity.name, description: identity.description, views },
  }
}

/** 剧本同步角色关联：name 为初始剧本名，改名后仍用于复用与配音同名匹配。 */
export interface CharacterScriptRole {
  name: string
  shotIds: string[]
  lineCount: number
  needId?: string
}

interface CharacterScriptLike {
  name?: unknown
  views?: unknown
  profileId?: unknown
  scriptRole?: unknown
}

const SCRIPT_ROLE_NODE_SUFFIX_PATTERN = /^[\p{L}\p{N}_.-]{1,120}$/u
const SCRIPT_ROLE_CONTROL_PATTERN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

function cleanScriptRoleText(value: unknown): string {
  return typeof value === 'string' ? value.replace(SCRIPT_ROLE_CONTROL_PATTERN, ' ').replace(/\s+/g, ' ').trim() : ''
}

function clipScriptRoleName(name: string): string {
  const chars = Array.from(name)
  return chars.length <= 80 ? name : `${chars.slice(0, 79).join('')}…`
}

/** 读取并规范化角色的 scriptRole，格式不完整时返回 undefined，不猜测来源。 */
export function scriptRoleOf(character: CharacterScriptLike | null | undefined): CharacterScriptRole | undefined {
  const raw = character?.scriptRole
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const name = clipScriptRoleName(cleanScriptRoleText(record.name))
  if (!name) return undefined
  const lineCount = typeof record.lineCount === 'number' && Number.isSafeInteger(record.lineCount) && record.lineCount >= 0 ? record.lineCount : 0
  const shotIds: string[] = []
  if (Array.isArray(record.shotIds)) {
    for (const value of record.shotIds) {
      if (typeof value !== 'string') continue
      const shotId = value.trim()
      if (!SCRIPT_ROLE_NODE_SUFFIX_PATTERN.test(shotId) || shotIds.includes(shotId)) continue
      shotIds.push(shotId)
    }
  }
  const rawNeedId = typeof record.needId === 'string' ? record.needId.trim() : ''
  const needId = SCRIPT_ROLE_NODE_SUFFIX_PATTERN.test(rawNeedId) ? rawNeedId : undefined
  return { name, shotIds, lineCount, ...(needId ? { needId } : {}) }
}

/** views 中没有任何候选即视为待选型（剧本同步新角色的 views 为 {}）。 */
export function isCharacterPendingCasting(character: { views?: unknown } | null | undefined): boolean {
  const views = character?.views
  if (!views || typeof views !== 'object' || Array.isArray(views)) return true
  const record = views as Record<string, unknown>
  return !characterViews.some(view => {
    const value = record[view]
    return typeof value === 'string' && value.trim() !== ''
  })
}

/** 角色来源文案：保留个人档案导入，同时标出剧本角色初始名。 */
export function characterSourceLabel(character: CharacterScriptLike | null | undefined): string {
  const parts: string[] = []
  if (typeof character?.profileId === 'string' && character.profileId.trim()) parts.push('个人档案导入')
  const role = scriptRoleOf(character)
  if (role) parts.push(`剧本角色「${role.name}」`)
  return parts.length ? parts.join(' · ') : '手工建档'
}

export function scriptRoleSummary(role: CharacterScriptRole): string {
  const shots = role.shotIds.length ? `分镜 ${role.shotIds.join('、')}` : '未关联分镜'
  return `初始剧本名「${role.name}」 · 台词 ${role.lineCount} 句 · ${shots}`
}

/** 配音同名匹配使用的名称：有剧本关联时固定用初始剧本名，改名后仍能匹配既有 voiceCast。 */
export function voiceCastMatchName(character: CharacterScriptLike | null | undefined): string {
  const role = scriptRoleOf(character)
  if (role) return role.name
  return typeof character?.name === 'string' ? character.name.trim() : ''
}

/** 只读检查作品现有 voiceCast 是否已有同名说话人，不修改或自动应用选角。 */
export function matchVoiceCast(character: CharacterScriptLike | null | undefined, voiceCast: unknown): VoiceCastEntry | undefined {
  const name = voiceCastMatchName(character)
  if (!name || !Array.isArray(voiceCast)) return undefined
  for (const row of voiceCast) {
    if (!row || typeof row !== 'object') continue
    const entry = row as { speaker?: unknown }
    if (typeof entry.speaker === 'string' && entry.speaker.trim() === name) return row as VoiceCastEntry
  }
  return undefined
}

export interface SyncScriptCharactersRequest {
  type: 'SYNC_SCRIPT_CHARACTERS'
  payload: { projectId: string }
}

/** 手动同步剧本角色命令：只携带作品编号，由服务端从已保存稿件补齐角色与选型需求；不触发生成。 */
export function buildSyncScriptCharactersCommand(projectId: unknown): SyncScriptCharactersRequest {
  const id = typeof projectId === 'string' ? projectId.trim() : ''
  if (!id || id.length > 90 || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('作品编号无效')
  return { type: 'SYNC_SCRIPT_CHARACTERS', payload: { projectId: id } }
}

export type CharacterImportProfile = ProfileViewSource & { id: string; revision: number; name?: string; ageGroup?: string; appearance?: string }
export interface CharacterImportRow extends ProfileImportState {
  profile: CharacterImportProfile
}

/** 人物库导入列表：沿用档案授权校验与版本状态，不绕过授权。 */
export function characterImportRows(profiles: unknown, characters: VisualCharacter[], assets: Asset[]): CharacterImportRow[] {
  if (!Array.isArray(profiles)) return []
  const rows: CharacterImportRow[] = []
  for (const profile of profiles) {
    if (!profile || typeof profile !== 'object') continue
    const candidate = profile as CharacterImportProfile
    if (typeof candidate.id !== 'string' || typeof candidate.revision !== 'number') continue
    rows.push({ profile: candidate, ...profileImportActionState(candidate, characters, assets) })
  }
  return rows
}

export function importableProfileCount(rows: Array<Pick<ProfileImportState, 'action'>>): number {
  return rows.filter(row => row.action === 'IMPORT' || row.action === 'UPDATE').length
}
