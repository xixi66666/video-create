import test from 'node:test'
import assert from 'node:assert/strict'
import {
  activePlacements,
  activePlacementsForNeed,
  assignedViewSlots,
  availableViewCandidates,
  batchSource,
  batchSummary,
  batchesForNeed,
  buildAdoptPayload,
  buildCreateNeedCommand,
  buildCreateNeedFields,
  buildSaveCharacterCommand,
  buildSyncScriptCharactersCommand,
  candidatePreviewMap,
  candidateState,
  candidatesLink,
  characterDraftKey,
  characterImportRows,
  characterSourceLabel,
  characterViewSlots,
  coverageGapsForNeed,
  formatMoney,
  formatSeconds,
  importableProfileCount,
  initialAdoptForm,
  isCharacterPendingCasting,
  isProfileImportCandidate,
  isSafePreviewRef,
  matchVoiceCast,
  msFromSeconds,
  needStats,
  placementLocation,
  profilePreviewEntries,
  queryCandidates,
  resolveCandidatePreview,
  referenceRoleNames,
  replacementPlacements,
  scriptRoleOf,
  scriptRoleSummary,
  secondsFromMs,
  toggleCompareIds,
  usedCount,
  userNeeds,
  userNeedsNewestFirst,
  validateAdoptInput,
  voiceCastMatchName,
  voiceWorkbenchLink,
  workbenchOf,
  type AdoptFormValues,
} from '../src/lib/canvas-visual.ts'
import type { Asset, CharacterProfile } from '../src/lib/domain.ts'
import type { VisualBatch, VisualCandidate, VisualNeed, VisualPlacement, VisualWorkbench } from '../src/lib/visual-candidates.ts'
import type { VisualCharacter } from '../src/lib/visual-character.ts'

const sha = (char: string) => char.repeat(64)
const emptyWb = (): VisualWorkbench => ({ schemaVersion: 3, revision: 1, needs: [], batches: [], candidates: [], placements: [], uses: [], legacyAdoptions: [] })
const need = (id: string, extra: Partial<VisualNeed> = {}): VisualNeed => ({ id, title: `需求 ${id}`, description: '', productionNodeId: 'N27', revision: 0, createdAt: '2026-01-01T00:00:00Z', ...extra })
const batch = (id: string, needId: string, mediaKind: 'IMAGE' | 'VIDEO' = 'IMAGE', extra: Partial<VisualBatch> = {}): VisualBatch => ({
  id, needId, mediaKind, prompt: `提示词 ${id}`, modelSnapshot: { name: `模型 ${id}` }, parameters: {}, budgetCents: 1000, createdAt: '2026-01-01T00:00:00Z', ...extra,
})
const candidate = (id: string, batchId: string, needId: string, extra: Partial<VisualCandidate> = {}): VisualCandidate => ({
  id, needId, batchId, assetId: `asset_${id}`, fileRef: `/api/v1/files/${id}`, sha256: sha('a'), mediaKind: 'IMAGE', seed: '7', costCents: 25, note: '', status: 'PENDING', createdAt: '2026-01-01T00:00:00Z', ...extra,
})
const placement = (id: string, extra: Partial<VisualPlacement> = {}): VisualPlacement => ({
  id, needId: 'n1', candidateId: 'c1', purpose: 'REFERENCE', reason: '原因', active: true, createdAt: '2026-01-01T00:00:00Z', ...extra,
})

function visualFixture() {
  const wb = emptyWb()
  wb.needs = [need('n1', { desiredStartMs: 10000, desiredEndMs: 16000 }), need('n2', { productionNodeId: 'N29' })]
  wb.batches = [
    batch('b1', 'n1', 'IMAGE'),
    batch('b2', 'n1', 'VIDEO', { generationSource: 'MEDIA_API' }),
    batch('b3', 'n1', 'VIDEO', { parameters: { localComfyTemplateId: 'h3' } }),
    batch('b4', 'n2', 'IMAGE', { modelSnapshot: { name: '手工', provider: 'MANUAL_IMPORT' } }),
    batch('b_profile', 'n_profile', 'IMAGE', { profileImport: true } as Partial<VisualBatch>),
  ]
  wb.needs.push({ ...need('n_profile', { title: '角色档案导入（非生成任务）' }), profileImport: true } as VisualNeed)
  wb.candidates = [
    candidate('c1', 'b1', 'n1'),
    candidate('c2', 'b2', 'n1', { mediaKind: 'VIDEO', durationMs: 5000, status: 'KEPT' }),
    candidate('c3', 'b3', 'n1', { mediaKind: 'VIDEO', durationMs: 4000 }),
    candidate('c4', 'b4', 'n2'),
    candidate('c_profile', 'b_profile', 'n_profile'),
  ]
  wb.placements = [
    placement('p1', { candidateId: 'c1', purpose: 'TIMELINE', trackId: 'V1', targetStartMs: 10000, targetEndMs: 13000 }),
    placement('p2', { candidateId: 'c2', purpose: 'REFERENCE', referenceRole: 'STYLE' }),
    placement('p3', { candidateId: 'c3', needId: 'n2', active: false, purpose: 'REFERENCE' }),
  ]
  return wb
}

test('批次来源按真实生成标识归类，不把档案导入或本机批次误标为云端', () => {
  assert.deepEqual(batchSource({ profileImport: true }), { key: 'profile', label: '角色档案导入' })
  assert.deepEqual(batchSource({ parameters: { localComfyTemplateId: 'h3' }, generationSource: 'MEDIA_API' }), { key: 'local', label: '本机 ComfyUI' })
  assert.deepEqual(batchSource({ generationSource: 'MEDIA_API', parameters: {} }), { key: 'api', label: '远程媒体 API' })
  assert.deepEqual(batchSource({ generationSource: 'SELF_HOSTED_LTX', parameters: {} }), { key: 'ltx', label: '自托管 LTX' })
  assert.deepEqual(batchSource({ modelSnapshot: { provider: 'MANUAL_IMPORT' } as VisualBatch['modelSnapshot'], parameters: {} }), { key: 'manual', label: '手工导入 / 外部模型' })
  assert.deepEqual(batchSource(batch('b', 'n', 'IMAGE', { parameters: { localComfyTemplateId: '   ' } })), { key: 'other', label: '登记模型批次' })
  assert.deepEqual(batchSource(null), { key: 'other', label: '未知批次' })
  assert.equal(batchSummary(batch('b', 'n', 'VIDEO', { modelSnapshot: { name: '视频模型' } })), '视频 · 视频模型')
  assert.equal(batchSummary(batch('b', 'n', 'IMAGE', { modelSnapshot: { name: '' } })), '图片 · 未记录模型')
})

test('用户需求与批次列表排除档案导入内部记录，同时保留其候选在人物视图中的可用性', () => {
  const wb = visualFixture()
  assert.deepEqual(userNeeds(wb).map(item => item.id), ['n1', 'n2'])
  assert.deepEqual(userNeedsNewestFirst(wb).map(item => item.id), ['n2', 'n1'])
  assert.deepEqual(batchesForNeed(wb, 'n1').map(item => item.id), ['b3', 'b2', 'b1'])
  assert.deepEqual(batchesForNeed(wb, 'n_profile').map(item => item.id), ['b_profile'])
  assert.equal(isProfileImportCandidate(wb, wb.candidates[4]), true)
  assert.equal(isProfileImportCandidate(wb, wb.candidates[0]), false)
})

test('候选查询按需求、批次、来源、状态筛选并按最新在前，跨需求不串数据', () => {
  const wb = visualFixture()
  assert.deepEqual(queryCandidates(wb).map(item => item.id), ['c4', 'c3', 'c2', 'c1'])
  assert.deepEqual(queryCandidates(wb, { includeProfileImport: true }).map(item => item.id), ['c_profile', 'c4', 'c3', 'c2', 'c1'])
  assert.deepEqual(queryCandidates(wb, { needId: 'n1' }).map(item => item.id), ['c3', 'c2', 'c1'])
  assert.deepEqual(queryCandidates(wb, { needId: 'n1', batchId: 'b2' }).map(item => item.id), ['c2'])
  assert.deepEqual(queryCandidates(wb, { batchId: 'b_profile' }).map(item => item.id), ['c_profile'])
  assert.deepEqual(queryCandidates(wb, { needId: 'n1', source: 'local' }).map(item => item.id), ['c3'])
  assert.deepEqual(queryCandidates(wb, { needId: 'n1', source: 'api' }).map(item => item.id), ['c2'])
  assert.deepEqual(queryCandidates(wb, { needId: 'n1', source: 'manual' }).map(item => item.id), [])
  assert.deepEqual(queryCandidates(wb, { status: 'KEPT' }).map(item => item.id), ['c2'])
  assert.deepEqual(queryCandidates(wb, { status: 'USED' }).map(item => item.id), ['c2', 'c1'])
  assert.deepEqual(queryCandidates(wb, { status: 'PENDING' }).map(item => item.id), ['c4', 'c3', 'c1'])
  assert.deepEqual(queryCandidates(wb, { batchId: 'b3', excludeCandidateId: 'c3' }).map(item => item.id), [])
  assert.deepEqual(queryCandidates(wb, { source: 'profile' }).map(item => item.id), [])
})

test('采用统计、状态与位置文案基于生效记录，静态图与视频区分展示', () => {
  const wb = visualFixture()
  assert.deepEqual(activePlacements(wb).map(item => item.id), ['p1', 'p2'])
  assert.deepEqual(activePlacementsForNeed(wb, 'n1').map(item => item.id), ['p1', 'p2'])
  assert.equal(usedCount(wb, 'c1'), 1)
  assert.equal(usedCount(wb, 'c3'), 0)
  assert.deepEqual(candidateState(wb, wb.candidates[0]), { label: '已用 1 处', tone: 'mint', used: 1 })
  assert.deepEqual(candidateState(wb, wb.candidates[1]), { label: '已用 1 处', tone: 'mint', used: 1 })
  assert.deepEqual(candidateState(wb, wb.candidates[2]), { label: '待选', tone: 'neutral', used: 0 })
  assert.deepEqual(candidateState(wb, candidate('x', 'b', 'n', { status: 'KEPT' })), { label: '已保留', tone: 'mint', used: 0 })
  assert.deepEqual(candidateState(wb, candidate('x', 'b', 'n', { status: 'REJECTED' })), { label: '已淘汰', tone: 'muted', used: 0 })
  assert.equal(placementLocation(wb.placements[0]), 'V1 · 10–13 秒')
  assert.equal(placementLocation(wb.placements[1]), '参考 · 风格参考')
  assert.equal(placementLocation(wb.placements[1]), `参考 · ${referenceRoleNames.STYLE}`)
  assert.equal(placementLocation(placement('p', { purpose: 'REFERENCE', referenceRole: undefined })), '参考 · 一般参考')
  assert.deepEqual(needStats(wb, 'n1'), { batches: 3, candidates: 3, used: 2 })
  assert.equal(formatSeconds(12500), '12.5')
  assert.equal(formatSeconds(undefined), '0')
  assert.equal(formatMoney(125), '1.25')
})

test('覆盖缺口只在 N27 需求中按生效动态片段计算', () => {
  const wb = visualFixture()
  wb.placements.push(placement('p4', { candidateId: 'c2', purpose: 'TIMELINE', trackId: 'V1', targetStartMs: 13000, targetEndMs: 15000, sourceInMs: 0, sourceOutMs: 2000 }))
  assert.deepEqual(coverageGapsForNeed(wb, wb.needs[0]), [{ startMs: 10000, endMs: 13000 }, { startMs: 15000, endMs: 16000 }])
  assert.equal(coverageGapsForNeed(wb, wb.needs[1]).length, 0)
  assert.equal(coverageGapsForNeed(wb, { ...wb.needs[0], desiredStartMs: undefined, desiredEndMs: undefined }).length, 0)
  assert.equal(workbenchOf({ visualWorkbench: wb }).needs.length, 3)
  assert.deepEqual(workbenchOf(undefined).needs, [])
})

test('深链只携带作品与可选需求编号，对比选择最多两条并清理不可见项', () => {
  assert.deepEqual(candidatesLink('p1'), { path: '/candidates', query: { projectId: 'p1' } })
  assert.deepEqual(candidatesLink('p1', 'n1'), { path: '/candidates', query: { projectId: 'p1', need: 'n1' } })
  const first = toggleCompareIds([], 'c1', ['c1', 'c2', 'c3'])
  assert.deepEqual(first, { ids: ['c1'], error: '' })
  const second = toggleCompareIds(first.ids, 'c2', ['c1', 'c2', 'c3'])
  assert.deepEqual(second, { ids: ['c1', 'c2'], error: '' })
  const full = toggleCompareIds(second.ids, 'c3', ['c1', 'c2', 'c3'])
  assert.deepEqual(full.ids, ['c1', 'c2'])
  assert.match(full.error, /最多同时对比 2 个候选/)
  assert.deepEqual(toggleCompareIds(second.ids, 'c1', ['c1', 'c2', 'c3']), { ids: ['c2'], error: '' })
  assert.deepEqual(toggleCompareIds(second.ids, 'c3', ['c2', 'c3']), { ids: ['c2', 'c3'], error: '' })
})

test('秒与毫秒转换保留毫秒精度并拒绝无效数值', () => {
  assert.equal(msFromSeconds(0), 0)
  assert.equal(msFromSeconds(3), 3000)
  assert.equal(msFromSeconds(1.2345), 1235)
  assert.equal(msFromSeconds('2.5'), 2500)
  assert.equal(msFromSeconds(0.0004), 0)
  assert.equal(msFromSeconds(-1), null)
  assert.equal(msFromSeconds(''), null)
  assert.equal(msFromSeconds('abc'), null)
  assert.equal(msFromSeconds(Number.NaN), null)
  assert.equal(msFromSeconds(86400), 86400000)
  assert.equal(msFromSeconds(86400.001), null)
  assert.equal(secondsFromMs(1500), 1.5)
})

function adoptForm(over: Partial<AdoptFormValues> = {}): AdoptFormValues {
  return {
    purpose: 'REFERENCE', referenceRole: 'GENERAL', trackId: 'V1', sourceDuration: 0, sourceIn: 0, sourceOut: 0, targetStart: 0, targetEnd: 0, reason: '构图接近分镜', replacesId: '', confirmed: true, ...over,
  }
}

test('采用默认值：静态图只能用参考；视频按目标区间与原速保持等长', () => {
  const wb = visualFixture()
  const image = wb.candidates[0]
  const video = wb.candidates[1]
  const need1 = wb.needs[0]
  const imageForm = initialAdoptForm({ candidate: image, need: need1, placements: wb.placements, replaceId: 'p1' })
  assert.equal(imageForm.purpose, 'REFERENCE')
  assert.equal(imageForm.replacesId, '')
  assert.equal(imageForm.confirmed, false)
  assert.equal(replacementPlacements(wb.placements, image, 'TIMELINE').every(item => item.purpose === 'REFERENCE'), true)

  const videoForm = initialAdoptForm({ candidate: video, need: need1, placements: wb.placements })
  assert.equal(videoForm.purpose, 'TIMELINE')
  assert.equal(videoForm.sourceDuration, 5)
  assert.equal(videoForm.sourceIn, 0)
  assert.equal(videoForm.sourceOut, 5)
  assert.equal(videoForm.targetStart, 10)
  assert.equal(videoForm.targetEnd, 15)
  assert.equal(videoForm.confirmed, false)

  const short = initialAdoptForm({ candidate: candidate('sv', 'b', 'n', { mediaKind: 'VIDEO', durationMs: 2000 }), need: { ...need('n') } })
  assert.equal(short.sourceOut, 2)
  assert.equal(short.targetStart, 0)
  assert.equal(short.targetEnd, 2)

  const unknown = initialAdoptForm({ candidate: candidate('uv', 'b', 'n', { mediaKind: 'VIDEO' }), need: { ...need('n') } })
  assert.equal(unknown.sourceDuration, 0)
  assert.equal(unknown.sourceOut, 3)
  assert.equal(unknown.targetEnd, 3)

  const unknownRange = initialAdoptForm({ candidate: candidate('uv', 'b', 'n', { mediaKind: 'VIDEO' }), need: { ...need('n', { desiredStartMs: 10000, desiredEndMs: 16000 }) } })
  assert.equal(unknownRange.sourceOut, 3)
  assert.equal(unknownRange.targetStart, 10)
  assert.equal(unknownRange.targetEnd, 13)
  const unknownNarrow = initialAdoptForm({ candidate: candidate('uv', 'b', 'n', { mediaKind: 'VIDEO' }), need: { ...need('n', { desiredStartMs: 2000, desiredEndMs: 4000 }) } })
  assert.equal(unknownNarrow.sourceOut, 2)
  assert.equal(unknownNarrow.targetEnd, 4)

  const fromMeta = initialAdoptForm({ candidate: candidate('uv', 'b', 'n', { mediaKind: 'VIDEO' }), need: { ...need('n') }, durationMs: 4000 })
  assert.equal(fromMeta.sourceDuration, 4)
  assert.equal(fromMeta.sourceOut, 3)
  assert.equal(fromMeta.targetEnd, 3)

  const sameReplace = initialAdoptForm({ candidate: video, need: need1, placements: wb.placements, replaceId: 'p2' })
  assert.equal(sameReplace.purpose, 'REFERENCE')
  assert.equal(sameReplace.referenceRole, 'STYLE')
  assert.equal(sameReplace.replacesId, 'p2')
  assert.equal(sameReplace.sourceOut, 5)

  const otherReplace = initialAdoptForm({ candidate: wb.candidates[2], need: need1, placements: wb.placements, replaceId: 'p1' })
  assert.equal(otherReplace.purpose, 'TIMELINE')
  assert.equal(otherReplace.replacesId, 'p1')
  assert.equal(otherReplace.targetStart, 10)
  assert.equal(otherReplace.sourceOut, 3)
  assert.equal(otherReplace.targetEnd, 13)
})

test('静态图片不能作为成片片段采用，参考采用仍需原因与显式确认', () => {
  const wb = visualFixture()
  const image = wb.candidates[0]
  const need1 = wb.needs[0]
  const placements = activePlacements(wb)
  const base = adoptForm()
  const timeline = validateAdoptInput({ candidate: image, need: need1, placements, form: { ...base, purpose: 'TIMELINE' } })
  assert.ok(timeline.some(message => /静态图片不能作为成片片段采用/.test(message)))
  assert.throws(() => buildAdoptPayload({ projectId: 'p1', placementId: 'pl1', candidate: image, need: need1, placements, form: { ...base, purpose: 'TIMELINE' } }), /静态图片不能作为成片片段采用/)

  const noConfirm = validateAdoptInput({ candidate: image, need: need1, placements, form: { ...base, confirmed: false } })
  assert.ok(noConfirm.some(message => /请勾选确认/.test(message)))
  const noReason = validateAdoptInput({ candidate: image, need: need1, placements, form: { ...base, reason: '   ' } })
  assert.ok(noReason.some(message => /请填写采用原因/.test(message)))
  const tooLong = validateAdoptInput({ candidate: image, need: need1, placements, form: { ...base, reason: '长'.repeat(2001) } })
  assert.ok(tooLong.some(message => /不能超过 2000/.test(message)))
  assert.deepEqual(validateAdoptInput({ candidate: image, need: need1, placements, form: base }), [])

  const payload = buildAdoptPayload({ projectId: 'p1', placementId: 'placement_1', candidate: image, need: need1, placements, form: { ...base, referenceRole: 'CHARACTER', reason: '  人物造型参考  ' } })
  assert.deepEqual(payload, { projectId: 'p1', id: 'placement_1', candidateId: 'c1', purpose: 'REFERENCE', reason: '人物造型参考', referenceRole: 'CHARACTER' })
  assert.equal('targetStartMs' in payload, false)
  assert.equal('sourceOutMs' in payload, false)
  assert.throws(() => buildAdoptPayload({ projectId: 'p1', placementId: 'placement_1', candidate: image, need: need1, placements, form: { ...base, referenceRole: 'BAD' } }), /参考用途无效/)
})

test('动态视频采用镜像原速、目标区间、重叠与替换规则', () => {
  const wb = visualFixture()
  const video = wb.candidates[1]
  const need1 = wb.needs[0]
  const placements = activePlacements(wb)
  const form = adoptForm({ purpose: 'TIMELINE', sourceDuration: 5, sourceIn: 0, sourceOut: 2, targetStart: 13, targetEnd: 15, trackId: 'V1' })
  assert.deepEqual(validateAdoptInput({ candidate: video, need: need1, placements, form }), [])

  const payload = buildAdoptPayload({ projectId: 'p1', placementId: 'placement_new', candidate: video, need: need1, placements, form })
  assert.deepEqual(payload, { projectId: 'p1', id: 'placement_new', candidateId: 'c2', purpose: 'TIMELINE', reason: '构图接近分镜', sourceInMs: 0, sourceOutMs: 2000, sourceDurationMs: 5000, targetStartMs: 13000, targetEndMs: 15000, trackId: 'V1' })

  const mismatch = validateAdoptInput({ candidate: video, need: need1, placements, form: { ...form, targetStart: 9, targetEnd: 10 } })
  assert.ok(mismatch.some(message => /原速采用时/.test(message)))
  assert.ok(mismatch.some(message => /超出此需求的目标范围/.test(message)))
  assert.ok(validateAdoptInput({ candidate: video, need: need1, placements, form: { ...form, sourceOut: 6, targetEnd: 16 } }).some(message => /素材出点超过素材时长/.test(message)))
  assert.ok(validateAdoptInput({ candidate: video, need: need1, placements, form: { ...form, sourceIn: 2, sourceOut: 2, targetEnd: 13 } }).some(message => /出点必须晚于入点/.test(message)))
  assert.ok(validateAdoptInput({ candidate: video, need: need1, placements, form: { ...form, trackId: 'V 1' } }).some(message => /画面轨道编号/.test(message)))
  assert.ok(validateAdoptInput({ candidate: video, need: need1, placements, form: { ...form, trackId: '  ' } }).length === 0)
  assert.equal(buildAdoptPayload({ projectId: 'p1', placementId: 'placement_1', candidate: video, need: need1, placements, form: { ...form, trackId: ' ' } }).trackId, 'V1')

  const legacy = placement('legacy', { candidateId: 'c1', purpose: 'TIMELINE', trackId: 'V1', targetStartMs: 14000, targetEndMs: 15000 })
  const overlap = validateAdoptInput({ candidate: video, need: need1, placements: [...placements, legacy], form })
  assert.ok(overlap.some(message => /同一画面轨道已有重叠采用/.test(message)))
  const replaced = validateAdoptInput({ candidate: video, need: need1, placements: [...placements, legacy], form: { ...form, replacesId: 'legacy' } })
  assert.deepEqual(replaced, [])
  const otherTrack = validateAdoptInput({ candidate: video, need: need1, placements: [...placements, legacy], form: { ...form, trackId: 'V2' } })
  assert.deepEqual(otherTrack, [])

  const referencePayload = buildAdoptPayload({ projectId: 'p1', placementId: 'placement_ref', candidate: video, need: need1, placements, form: { ...form, purpose: 'REFERENCE', referenceRole: 'STYLE', sourceIn: 1, sourceOut: 3, targetStart: 'bad', targetEnd: 'bad' } })
  assert.deepEqual(referencePayload, { projectId: 'p1', id: 'placement_ref', candidateId: 'c2', purpose: 'REFERENCE', reason: '构图接近分镜', sourceInMs: 1000, sourceOutMs: 3000, sourceDurationMs: 5000, referenceRole: 'STYLE' })

  const unknownDuration = validateAdoptInput({ candidate: candidate('uv', 'b2', 'n1', { mediaKind: 'VIDEO' }), need: need1, placements, form: { ...form, sourceDuration: 0 } })
  assert.ok(unknownDuration.some(message => /请填写有效的素材总时长/.test(message)))
  const filled = buildAdoptPayload({ projectId: 'p1', placementId: 'placement_uv', candidate: candidate('uv', 'b2', 'n1', { mediaKind: 'VIDEO' }), need: need1, placements, form: { ...form, sourceDuration: 4, sourceIn: 1, sourceOut: 3, targetStart: 13.5, targetEnd: 15.5 } })
  assert.equal(filled.sourceDurationMs, 4000)
  assert.deepEqual([filled.sourceInMs, filled.sourceOutMs, filled.targetStartMs, filled.targetEndMs], [1000, 3000, 13500, 15500])
})

test('采用校验拒绝已淘汰候选、缺失需求、未归类需求与不合法编号', () => {
  const wb = visualFixture()
  const need1 = wb.needs[0]
  const placements = activePlacements(wb)
  const form = adoptForm()
  const rejected = candidate('r', 'b1', 'n1', { status: 'REJECTED' })
  assert.ok(validateAdoptInput({ candidate: rejected, need: need1, placements, form }).some(message => /已淘汰候选/.test(message)))
  assert.ok(validateAdoptInput({ candidate: wb.candidates[0], need: undefined, placements, form }).some(message => /所属画面需求不存在/.test(message)))
  const legacyNeed = { ...need('legacy'), productionNodeId: undefined } as unknown as VisualNeed
  assert.ok(validateAdoptInput({ candidate: candidate('c', 'b', 'legacy'), need: legacyNeed, placements, form }).some(message => /制作任务归属/.test(message)))
  assert.ok(validateAdoptInput({ candidate: wb.candidates[0], need: need1, placements, form: { ...form, replacesId: 'missing' } }).some(message => /只能替换此需求下仍在使用的采用记录/.test(message)))
  const otherNeedPlacement = placement('pn2', { needId: 'n2', candidateId: 'c4' })
  assert.ok(validateAdoptInput({ candidate: wb.candidates[0], need: need1, placements: [...placements, otherNeedPlacement], form: { ...form, replacesId: 'pn2' } }).some(message => /只能替换此需求下仍在使用的采用记录/.test(message)))
  assert.ok(validateAdoptInput({ candidate: null, placements, form }).includes('候选不存在或已移除'))

  assert.throws(() => buildAdoptPayload({ projectId: 'bad id', placementId: 'placement_1', candidate: wb.candidates[0], need: need1, placements, form }), /作品编号无效/)
  assert.throws(() => buildAdoptPayload({ projectId: 'p1', placementId: 'bad id', candidate: wb.candidates[0], need: need1, placements, form: form }), /采用记录编号无效/)
})

test('画面需求创建复用既有合同：可选分镜、可选目标区间，并校验全部字段', () => {
  const basic = buildCreateNeedCommand({ projectId: 'p1', id: 'need_1', title: '  开场氛围  ', description: '  雨夜街口  ', productionNodeId: 'N27', shotId: '  ', motionIntent: 'ACTION', hasRange: false, desiredStartMs: 1, desiredEndMs: 2 })
  assert.deepEqual(basic, { type: 'CREATE_VISUAL_NEED', payload: { projectId: 'p1', id: 'need_1', title: '开场氛围', description: '雨夜街口', productionNodeId: 'N27', motionIntent: 'ACTION' } })
  assert.equal('shotId' in basic.payload, false)
  assert.equal('desiredStartMs' in basic.payload, false)
  assert.equal('sourceNodeId' in basic.payload, false)

  const linked = buildCreateNeedCommand({ projectId: 'p1', id: 'need_2', title: '林晚回头', description: '', productionNodeId: 'N29', shotId: 'S03', motionIntent: 'STILL', hasRange: true, desiredStartMs: 12000, desiredEndMs: 15000 })
  assert.deepEqual(linked.payload, { projectId: 'p1', id: 'need_2', title: '林晚回头', description: '', productionNodeId: 'N29', shotId: 'S03', motionIntent: 'STILL', desiredStartMs: 12000, desiredEndMs: 15000 })

  const fields = buildCreateNeedFields({ title: '默认意图', productionNodeId: 'N27' })
  assert.deepEqual(fields, { title: '默认意图', description: '', productionNodeId: 'N27', motionIntent: 'ACTION' })
  assert.throws(() => buildCreateNeedFields({ title: '  ', productionNodeId: 'N27' }), /画面需求名称/)
  assert.throws(() => buildCreateNeedFields({ title: 'x'.repeat(121), productionNodeId: 'N27' }), /画面需求名称/)
  assert.throws(() => buildCreateNeedFields({ title: 'ok', productionNodeId: 'N28' }), /主体内容 N27 或辅助画面 N29/)
  assert.throws(() => buildCreateNeedFields({ title: 'ok', productionNodeId: 'N27', shotId: 'x'.repeat(101) }), /分镜编号/)
  assert.throws(() => buildCreateNeedFields({ title: 'ok', productionNodeId: 'N27', motionIntent: 'MOVE' }), /画面意图无效/)
  assert.throws(() => buildCreateNeedFields({ title: 'ok', productionNodeId: 'N27', hasRange: true, desiredStartMs: 3000, desiredEndMs: 3000 }), /终点必须晚于起点/)
  assert.throws(() => buildCreateNeedFields({ title: 'ok', productionNodeId: 'N27', hasRange: true, desiredStartMs: -1, desiredEndMs: 3000 }), /目标起点/)
  assert.throws(() => buildCreateNeedFields({ title: 'ok', productionNodeId: 'N27', hasRange: true, desiredStartMs: 0, desiredEndMs: 1.5 }), /目标终点/)
  assert.throws(() => buildCreateNeedCommand({ projectId: 'p 1', id: 'need_1', title: 'ok', productionNodeId: 'N27' }), /作品编号无效/)
  assert.throws(() => buildCreateNeedCommand({ projectId: 'p1', id: 'bad id', title: 'ok', productionNodeId: 'N27' }), /画面需求编号无效/)
})

const asset = (id: string, projectId: string, extra: Partial<Asset> = {}): Asset => ({
  id, name: `${id}.png`, type: 'image/png', size: 100, sha256: sha('a'), fileRef: `/api/v1/files/${id}`, source: '测试', projectId, createdAt: '', rightsStatus: 'APPROVED', rightsNote: '已获授权用于隔离测试', ...extra,
})

test('人物视图槽位与可选图片遵循五视图顺序、淘汰与互斥规则', () => {
  const assets = [asset('a1', 'p1'), asset('a2', 'p1'), asset('a3', 'p1')]
  const candidates = [
    candidate('c1', 'b1', 'n1', { assetId: 'a1' }),
    candidate('c2', 'b1', 'n1', { assetId: 'a2', status: 'KEPT' }),
    candidate('c3', 'b1', 'n1', { assetId: 'a3', status: 'REJECTED' }),
    candidate('v1', 'b2', 'n1', { mediaKind: 'VIDEO', assetId: 'a3' }),
  ]
  const character: Pick<VisualCharacter, 'views'> = { views: { front: 'c1', side: 'missing', costume: 'c3' } }
  const slots = characterViewSlots(character, candidates, assets)
  assert.deepEqual(slots.map(slot => slot.view), ['front', 'side', 'fullBody', 'expression', 'costume'])
  assert.equal(slots[0].available, true)
  assert.equal(slots[0].assetName, 'a1.png')
  assert.equal(slots[1].available, false)
  assert.equal(slots[1].assetName, 'missing')
  assert.equal(slots[4].available, false)
  assert.deepEqual(assignedViewSlots(character, candidates, assets).map(slot => slot.view), ['front', 'side', 'costume'])
  assert.deepEqual(characterViewSlots(null, candidates, assets).every(slot => !slot.candidateId && !slot.available), true)

  const draft = { views: { front: 'c1' } }
  assert.deepEqual(availableViewCandidates(candidates, draft, 'front').map(item => item.id), ['c1', 'c2'])
  assert.deepEqual(availableViewCandidates(candidates, draft, 'side').map(item => item.id), ['c2'])
  assert.deepEqual(availableViewCandidates(candidates, { views: { front: 'c2' } }, 'front').map(item => item.id), ['c1', 'c2'])
})

test('人物保存命令校验并规范化草稿，支持新建与更新且保留原 ID', () => {
  const candidates = [candidate('c1', 'b1', 'n1'), candidate('c2', 'b1', 'n1')]
  const existing: VisualCharacter = { id: 'char1', name: '林晚', description: '', views: { front: 'c1' }, revision: 2, updatedAt: '' }
  const created = buildSaveCharacterCommand({ projectId: 'p1', draft: { id: '', name: '  阿青  ', description: '  青衫  ', views: { side: ' c2 ' } }, candidates, characters: [existing], newId: 'character_new' })
  assert.deepEqual(created, { type: 'SAVE_VISUAL_CHARACTER', payload: { projectId: 'p1', id: 'character_new', name: '阿青', description: '青衫', views: { side: 'c2' } } })
  const updated = buildSaveCharacterCommand({ projectId: 'p1', draft: { id: 'char1', name: '林晚', description: '补充', views: { front: 'c1', side: 'c2' } }, candidates, characters: [existing], newId: 'ignored' })
  assert.equal(updated.payload.id, 'char1')
  assert.deepEqual(updated.payload.views, { front: 'c1', side: 'c2' })
  assert.throws(() => buildSaveCharacterCommand({ projectId: 'p1', draft: { id: '', name: '林晚', description: '', views: { front: 'c2' } }, candidates, characters: [existing], newId: 'character_new' }), /角色名称不能重复/)
  assert.throws(() => buildSaveCharacterCommand({ projectId: 'p1', draft: { id: '', name: '新人', description: '', views: { front: 'c1', side: 'c1' } }, candidates, characters: [existing], newId: 'character_new' }), /不同视图不能使用同一张图片/)
  assert.throws(() => buildSaveCharacterCommand({ projectId: 'p1', draft: { id: '', name: '新人', description: '', views: {} }, candidates, characters: [existing], newId: 'character_new' }), /至少需要分配一个视图/)
  assert.throws(() => buildSaveCharacterCommand({ projectId: 'p1', draft: { id: '', name: '新人', description: '', views: { front: 'c1' } }, candidates, characters: [existing], newId: 'bad id' }), /人物编号无效/)
  assert.equal(characterDraftKey({ id: '', name: 'a', description: '', views: { side: 'c2', front: 'c1' } }), characterDraftKey({ id: '', name: 'a', description: '', views: { front: 'c1', side: 'c2', fullBody: undefined as unknown as string } }))
  assert.notEqual(characterDraftKey({ id: '', name: 'a', description: '', views: { front: 'c1' } }), characterDraftKey({ id: '', name: 'a', description: '', views: { front: 'c2' } }))
})

test('人物库导入列表沿用授权校验并统计可导入数量', () => {
  const assets = [asset('a_front', 'library'), asset('a_side', 'library')]
  const profile = (id: string, revision: number, extra: Partial<CharacterProfile> = {}): CharacterProfile => ({
    id, revision, name: '林晚', ageGroup: '青年女性', voiceTraits: [], faceShape: '鹅蛋脸', appearance: '青衫束发', tags: [], voiceRoleId: '', voiceVersion: '', portraitAssetId: 'a_front', portraitViews: { front: 'a_front', side: 'a_side' }, sourceUrl: '', rightsNote: '已获授权用于隔离测试', voiceAllowed: false, portraitAllowed: true, ...extra,
  })
  const profiles = [profile('p_ok', 1), profile('p_blocked', 1, { portraitAllowed: false }), profile('p_new', 2), null]
  const imported: VisualCharacter[] = [{ id: 'p_ok', name: '林晚', description: '', views: { front: 'c1' }, revision: 0, updatedAt: '', profileId: 'p_ok', profileRevision: 1 }]
  const rows = characterImportRows(profiles, imported, assets)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map(row => row.action), ['IMPORTED', 'BLOCKED', 'IMPORT'])
  assert.equal(rows[0].profile.name, '林晚')
  assert.match(rows[1].reason, /未开启肖像复用授权/)
  assert.equal(importableProfileCount(rows), 1)
  assert.equal(importableProfileCount(characterImportRows('bad', [], assets)), 0)
})


test('预览引用白名单只接受本机文件接口的合法 ID，拒绝外部地址和浏览器本地回退', () => {
  const longId = 'a'.repeat(64)
  for (const value of ['/api/v1/files/a', '/api/v1/files/canvas_harbor', `/api/v1/files/${longId}`, '/api/v1/files/Az09_-']) {
    assert.equal(isSafePreviewRef(value), true, value)
  }
  for (const value of [
    '/api/v1/files/', `/api/v1/files/${'a'.repeat(65)}`, '/api/v1/files/a/b', '/api/v1/files/a.png', '/api/v1/files/../secret',
    '/api/v1/files/a?x=1', '/api/v1/files/a#x', '//evil.example/a.png', 'https://evil.example/a.png', 'http://127.0.0.1/a.png',
    '/studio/harbor.svg', 'javascript:alert(1)', 'data:image/png;base64,xx', 'blob:https://evil.example/x', 'indexeddb:asset_1',
    '/api/v1/files/%2e%2e', '', null, undefined, 5, {url: '/api/v1/files/a'},
  ]) {
    assert.equal(isSafePreviewRef(value), false, String(value))
  }
})

test('候选预览要求当前作品 assetMap 中存在记录、fileRef 一致、种类匹配且引用安全', () => {
  const assets = [
    asset('a_img', 'p1'),
    asset('a_vid', 'p1', { name: 'clip.mp4', type: 'video/mp4', fileRef: '/api/v1/files/a_vid' }),
    asset('a_svg', 'p1', { name: 'scene.svg', type: 'image/svg+xml', fileRef: '/api/v1/files/a_svg' }),
    asset('a_foreign', 'p2', { fileRef: '/api/v1/files/a_foreign' }),
    asset('a_evil', 'p1', { fileRef: 'https://evil.example/a.png' }),
    asset('a_studio', 'p1', { fileRef: '/studio/harbor.svg' }),
    asset('a_audio', 'p1', { name: 'voice.mp3', type: 'audio/mpeg', fileRef: '/api/v1/files/a_audio' }),
    asset('a_bin', 'p1', { name: 'mystery.png', type: 'application/octet-stream', fileRef: '/api/v1/files/a_bin' }),
  ]
  const map = new Map(assets.map(item => [item.id, item]))
  assert.deepEqual(resolveCandidatePreview({ assetId: 'a_img', fileRef: '/api/v1/files/a_img', mediaKind: 'IMAGE' }, map, 'p1'), { url: '/api/v1/files/a_img', kind: 'IMAGE' })
  assert.deepEqual(resolveCandidatePreview({ assetId: 'a_vid', fileRef: '/api/v1/files/a_vid', mediaKind: 'VIDEO' }, map, 'p1'), { url: '/api/v1/files/a_vid', kind: 'VIDEO' })
  assert.equal(resolveCandidatePreview({ assetId: 'a_svg', fileRef: '/api/v1/files/a_svg', mediaKind: 'IMAGE' }, map, 'p1'), undefined)

  assert.equal(resolveCandidatePreview({ assetId: 'missing', fileRef: '/api/v1/files/a_img', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_foreign', fileRef: '/api/v1/files/a_foreign', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_foreign', fileRef: '/api/v1/files/a_foreign', mediaKind: 'IMAGE' }, map, 'p2')?.url, '/api/v1/files/a_foreign')
  assert.equal(resolveCandidatePreview({ assetId: 'a_img', fileRef: '/api/v1/files/a_img', mediaKind: 'IMAGE' }, map, ''), undefined)
  assert.equal(resolveCandidatePreview(null, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_img', fileRef: '/api/v1/files/other', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_evil', fileRef: 'https://evil.example/a.png', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_studio', fileRef: '/studio/harbor.svg', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_img', fileRef: 'data:image/png;base64,xx', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_img', fileRef: '/api/v1/files/a_img', mediaKind: 'VIDEO' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_vid', fileRef: '/api/v1/files/a_vid', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_audio', fileRef: '/api/v1/files/a_audio', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_bin', fileRef: '/api/v1/files/a_bin', mediaKind: 'IMAGE' }, map, 'p1'), undefined)
  assert.equal(resolveCandidatePreview({ assetId: 'a_img', fileRef: '/api/v1/files/a_img', mediaKind: 'AUDIO' as never }, map, 'p1'), undefined)

  const previews = candidatePreviewMap([
    { id: 'ok', assetId: 'a_img', fileRef: '/api/v1/files/a_img', mediaKind: 'IMAGE' },
    { id: 'bad_ref', assetId: 'a_img', fileRef: 'https://evil.example/a.png', mediaKind: 'IMAGE' },
    { id: 'bad_kind', assetId: 'a_vid', fileRef: '/api/v1/files/a_vid', mediaKind: 'IMAGE' },
    { id: 'foreign', assetId: 'a_foreign', fileRef: '/api/v1/files/a_foreign', mediaKind: 'IMAGE' },
  ], map, 'p1')
  assert.deepEqual(previews, { ok: { url: '/api/v1/files/a_img', kind: 'IMAGE' } })
})

test('人物档案导入预览仅在授权与素材链通过后返回安全库文件地址，否则只留不可预览占位', () => {
  const front = asset('a_front', 'library')
  const side = asset('a_side', 'library')
  const base: CharacterProfile = {
    id: 'profile_1', revision: 1, name: '林晚', ageGroup: '青年女性', voiceTraits: [], faceShape: '鹅蛋脸', appearance: '青衫束发', tags: [], voiceRoleId: '', voiceVersion: '', portraitAssetId: 'a_front', portraitViews: { front: 'a_front', side: 'a_side' }, sourceUrl: '', rightsNote: '已获授权用于隔离测试', voiceAllowed: false, portraitAllowed: true,
  }
  const allowed = profilePreviewEntries(base, [front, side])
  assert.deepEqual(allowed, [
    { view: 'front', label: '正面', assetId: 'a_front', url: '/api/v1/files/a_front' },
    { view: 'side', label: '侧面', assetId: 'a_side', url: '/api/v1/files/a_side' },
  ])
  assert.equal(profilePreviewEntries({ ...base, portraitAllowed: false }, [front, side]).every(entry => !entry.url), true)
  assert.equal(profilePreviewEntries({ ...base, portraitAllowed: false }, [front, side]).length, 2)
  assert.equal(profilePreviewEntries({ ...base, rightsNote: '   ' }, [front, side]).every(entry => !entry.url), true)
  assert.equal(profilePreviewEntries({ ...base, portraitAssetId: 'missing', portraitViews: { front: 'missing' } }, [front, side]).every(entry => !entry.url), true)
  const pending = asset('a_front', 'library', { rightsStatus: 'PENDING' })
  assert.equal(profilePreviewEntries(base, [pending, side]).every(entry => !entry.url), true)
  const gif = asset('a_front', 'library', { type: 'image/gif', name: 'front.gif' })
  assert.equal(profilePreviewEntries(base, [gif, side]).every(entry => !entry.url), true)

  const frontOnly = { ...base, portraitAssetId: 'a_front', portraitViews: { front: 'a_front' } }
  for (const unsafe of ['https://evil.example/a.png', '//evil.example/a.png', '/studio/harbor.svg', '/api/v1/files/bad.png', 'data:image/png;base64,xx', 'indexeddb:a_front', `/api/v1/files/${'a'.repeat(65)}`]) {
    const entries = profilePreviewEntries(frontOnly, [asset('a_front', 'library', { fileRef: unsafe }), side])
    assert.deepEqual(entries, [{ view: 'front', label: '正面', assetId: 'a_front' }], unsafe)
  }
  const authorizedChainRoot = asset('root', 'library', { fileRef: '/api/v1/files/shared_front' })
  const reused = asset('a_front', 'library', { fileRef: '/api/v1/files/shared_front', originAssetId: 'root' })
  const chained = profilePreviewEntries({ ...base, portraitAssetId: 'a_front', portraitViews: { front: 'a_front' } }, [authorizedChainRoot, reused])
  assert.deepEqual(chained, [{ view: 'front', label: '正面', assetId: 'a_front', url: '/api/v1/files/shared_front' }])
  const restrictedRoot = asset('root', 'library', { fileRef: '/api/v1/files/shared_front', rightsStatus: 'RESTRICTED' })
  assert.equal(profilePreviewEntries({ ...base, portraitAssetId: 'a_front', portraitViews: { front: 'a_front' } }, [restrictedRoot, reused]).every(entry => !entry.url), true)
})

test('剧本角色同步命令只携带作品编号，配音工作台链接带上当前作品', () => {
  const command = buildSyncScriptCharactersCommand('  canvas_1  ')
  assert.deepEqual(command, { type: 'SYNC_SCRIPT_CHARACTERS', payload: { projectId: 'canvas_1' } })
  assert.deepEqual(Object.keys(command.payload), ['projectId'])
  assert.throws(() => buildSyncScriptCharactersCommand('bad id'), /作品编号无效/)
  assert.throws(() => buildSyncScriptCharactersCommand(''), /作品编号无效/)
  assert.throws(() => buildSyncScriptCharactersCommand('x'.repeat(91)), /作品编号无效/)
  assert.throws(() => buildSyncScriptCharactersCommand(null), /作品编号无效/)
  assert.deepEqual(voiceWorkbenchLink('project_1'), { path: '/voice', query: { projectId: 'project_1' } })
  assert.deepEqual(voiceWorkbenchLink('  project_1 '), { path: '/voice', query: { projectId: 'project_1' } })
  assert.deepEqual(voiceWorkbenchLink(undefined), { path: '/voice', query: { projectId: '' } })
})

test('剧本同步角色规范化来源字段，空白 views 识别为待选型', () => {
  const role = scriptRoleOf({ scriptRole: { name: '  林晚  ', shotIds: [' S01 ', 'S02', 'S01', '', 'bad id', 7], lineCount: 3, needId: 'need_linxia' } })
  assert.deepEqual(role, { name: '林晚', shotIds: ['S01', 'S02'], lineCount: 3, needId: 'need_linxia' })
  assert.equal(scriptRoleSummary(role!), '初始剧本名「林晚」 · 台词 3 句 · 分镜 S01、S02')
  const clipped = scriptRoleOf({ scriptRole: { name: `  ${'长'.repeat(90)}  `, shotIds: [], lineCount: 0 } })
  assert.equal(Array.from(clipped!.name).length, 80)
  assert.equal(clipped!.name.endsWith('…'), true)
  assert.equal(scriptRoleOf({ scriptRole: { name: '甲', shotIds: [], lineCount: 0, needId: 'bad/need' } })!.needId, undefined)
  assert.equal(scriptRoleOf({ scriptRole: { name: '甲', shotIds: [], lineCount: 0, needId: 'need.中文-1' } })!.needId, 'need.中文-1')
  const noNeed = scriptRoleOf({ scriptRole: { name: '阿青', shotIds: [], lineCount: 0 } })
  assert.deepEqual(noNeed, { name: '阿青', shotIds: [], lineCount: 0 })
  assert.equal('needId' in noNeed!, false)
  assert.equal(scriptRoleSummary(noNeed!), '初始剧本名「阿青」 · 台词 0 句 · 未关联分镜')
  assert.equal('needId' in scriptRoleOf({ scriptRole: { name: '阿青', shotIds: [], lineCount: 0, needId: 'bad id' } })!, false)
  assert.equal(scriptRoleOf({ scriptRole: { name: '甲', shotIds: 'S01', lineCount: -2 } })!.lineCount, 0)
  assert.deepEqual(scriptRoleOf({ scriptRole: { name: '甲', shotIds: 'S01', lineCount: -2 } })!.shotIds, [])
  assert.equal(scriptRoleOf({ scriptRole: { name: '   ', shotIds: [], lineCount: 0 } }), undefined)
  assert.equal(scriptRoleOf({ scriptRole: null }), undefined)
  assert.equal(scriptRoleOf({ scriptRole: 'bad' }), undefined)
  assert.equal(scriptRoleOf({ scriptRole: [] }), undefined)
  assert.equal(scriptRoleOf(null), undefined)

  assert.equal(isCharacterPendingCasting({ views: {} }), true)
  assert.equal(isCharacterPendingCasting({ views: { front: 'c1' } }), false)
  assert.equal(isCharacterPendingCasting({ views: { front: '  ' } }), true)
  assert.equal(isCharacterPendingCasting({ views: { invalid: 'c1' } }), true)
  assert.equal(isCharacterPendingCasting({ views: null }), true)
  assert.equal(isCharacterPendingCasting(null), true)

  assert.equal(characterSourceLabel(null), '手工建档')
  assert.equal(characterSourceLabel({ name: '林晚' }), '手工建档')
  assert.equal(characterSourceLabel({ name: '林晚', profileId: ' prof_1 ' }), '个人档案导入')
  assert.equal(characterSourceLabel({ name: '林晚', profileId: '  ' }), '手工建档')
  assert.equal(characterSourceLabel({ name: '阿青', scriptRole: { name: '林晚', shotIds: [], lineCount: 2 } }), '剧本角色「林晚」')
  assert.equal(characterSourceLabel({ name: '阿青', profileId: 'prof_1', scriptRole: { name: '林晚', shotIds: [], lineCount: 2 } }), '个人档案导入 · 剧本角色「林晚」')
})

test('配音同名匹配优先使用剧本初始名，改名后仍匹配现有 voiceCast 且不自动写入', () => {
  const voiceCast = [
    { speaker: '旁白', roleId: 'narrator', name: '旁白', version: '1.0' },
    { speaker: '林晚', roleId: 'linwan', name: '清亮女声', version: '2.0', profileId: 'p_lin', profileRevision: 1 },
  ]
  const renamed = { name: '阿青', scriptRole: { name: '林晚', shotIds: ['S01'], lineCount: 3 } }
  assert.equal(voiceCastMatchName(renamed), '林晚')
  assert.equal(matchVoiceCast(renamed, voiceCast)?.roleId, 'linwan')
  assert.equal(matchVoiceCast({ name: ' 林晚 ' }, voiceCast)?.roleId, 'linwan')
  assert.equal(matchVoiceCast({ name: '阿青' }, voiceCast), undefined)
  assert.equal(matchVoiceCast({ name: '阿青', scriptRole: { name: '阿青', shotIds: [], lineCount: 0 } }, voiceCast), undefined)
  assert.equal(voiceCastMatchName({ name: '  林晚  ' }), '林晚')
  assert.equal(voiceCastMatchName({ name: '   ' }), '')
  assert.equal(voiceCastMatchName(null), '')
  assert.equal(matchVoiceCast({ name: '林晚' }, null), undefined)
  assert.equal(matchVoiceCast({ name: '林晚' }, 'bad'), undefined)
  assert.equal(matchVoiceCast({ name: '林晚' }, [null, { speaker: ' 林晚 ', roleId: 'trimmed', name: '测试声线', version: '1' }])?.roleId, 'trimmed')
  assert.equal(matchVoiceCast({ name: '  ' }, voiceCast), undefined)
})
