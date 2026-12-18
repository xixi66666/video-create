import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import type {Catalog} from '../src/lib/domain.ts'
import type {AgentRun} from '../src/lib/agent-api.ts'
import {
  consultationReminder,
  consultationSuggestions,
  executionModeLabel,
  latestNodeRun,
  localPrecheck,
  manualMediaNodes,
  mediaReviewSummary,
  nodeContext,
  nodeRunHistory,
  nodeRunStatus,
  precheckSummary,
  requiresManualMedia,
  reviewMode,
  runModeLabel,
  type ExpertNode,
} from '../src/lib/expert-review.ts'
import {normalizeReviewPolicy} from '../src/lib/review-policy.ts'

const catalog = JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json', import.meta.url), 'utf8')) as Catalog

function node(id: string): ExpertNode {
  const found = catalog.nodes.find(item => item.id === id)
  if (!found) throw new Error('节点不存在：' + id)
  return found as ExpertNode
}

function legacyNode(id: string): ExpertNode {
  const copy = {...node(id)} as ExpertNode & {reviewPolicy?: unknown}
  delete copy.reviewPolicy
  return copy
}

function runFixture(overrides: Partial<AgentRun> & { id: string }): AgentRun {
  return {
    projectId: 'p1',
    nodeId: 'N24',
    state: 'SUBMITTED',
    createdAt: '2026-12-18T10:00:00Z',
    mode: 'FIXTURE',
    executionMode: 'GENERATE_TEXT',
    models: {},
    limits: { maxModelCalls: 30, maxReworks: 1 },
    ...overrides,
  } as AgentRun
}

test('49 个活动节点完整区分文本、仅方案与人工媒体核验', () => {
  assert.equal(catalog.nodes.length, 49)
  const buckets: Record<string, string[]> = { TEXT: [], PLAN_ONLY: [], MANUAL_MEDIA: [] }
  for (const item of catalog.nodes) buckets[reviewMode(item.id, item as ExpertNode).kind].push(item.id)
  assert.deepEqual(buckets.MANUAL_MEDIA, [...manualMediaNodes])
  assert.deepEqual(buckets.MANUAL_MEDIA, ['N28', 'N36', 'N37'])
  assert.equal(buckets.TEXT.length, 28)
  assert.equal(buckets.PLAN_ONLY.length, 18)
  assert.equal(buckets.TEXT.length + buckets.PLAN_ONLY.length + buckets.MANUAL_MEDIA.length, 49)
  for (const id of ['N02', 'N22', 'N24', 'N50']) assert.equal(reviewMode(id, node(id)).kind, 'TEXT')
  for (const id of ['N25', 'N31', 'N41', 'N42', 'N49']) assert.equal(reviewMode(id, node(id)).kind, 'PLAN_ONLY')
  for (const id of ['N28', 'N36', 'N37']) assert.equal(reviewMode(id, node(id)).kind, 'MANUAL_MEDIA')
  assert.equal(reviewMode('N28', node('N28')).label, '人工媒体核验')
  assert.equal(reviewMode('N31', node('N31')).label, '仅方案')
  assert.equal(reviewMode('N22', node('N22')).label, '文本产物')
  assert.match(reviewMode('N28', node('N28')).summary, /人工/)
  assert.match(reviewMode('N31', node('N31')).summary, /不会自动/)
  assert.match(reviewMode('N31', node('N31')).note, /不能计为已生成媒体或已发布/)
  assert.match(reviewMode('N24', node('N24')).summary, /人工核对/)
  assert.equal(requiresManualMedia('N37'), true)
  assert.equal(requiresManualMedia('N41'), false)
  assert.equal(reviewMode('N02', {}).kind, 'TEXT')
  assert.equal(reviewMode('N02', { executorKind: 'CONNECTOR' }).kind, 'PLAN_ONLY')
})

test('节点上下文显示主责、节点标准与检查内容，并支持工作流覆盖角色', () => {
  const context = nodeContext(node('N24'), catalog)
  assert.equal(context.roleId, 'DIRECTOR')
  assert.equal(context.roleName, '导演与分镜')
  assert.match(context.roleResponsibility, /镜头拆解/)
  assert.equal(context.roleOverridden, false)
  assert.match(context.standard, /逐镜填写唯一镜号/)
  assert.deepEqual(context.requiredFields, ['shots', 'assetNeeds', 'styleGuideRef', 'animaticRef', 'hardShotTest'])
  assert.ok(context.checkItems.some(item => item.label.includes('人工检查') && item.text.includes('保存草稿')))
  assert.ok(context.checkItems.some(item => item.label.includes('返工') && item.text.includes('调整难镜')))
  assert.equal(context.responsibilityLabel, '人机协作')
  assert.equal(nodeContext(node('N37'), catalog).responsibilityLabel, '规则明确后可自动执行')
  assert.equal(nodeContext(node('N14'), catalog).responsibilityLabel, '由你主导')

  const overridden = nodeContext(node('N24'), catalog, 'WRITER', true)
  assert.equal(overridden.roleId, 'WRITER')
  assert.equal(overridden.roleName, '编剧')
  assert.equal(overridden.roleOverridden, true)

  const unknownRole = nodeContext(node('N24'), catalog, 'UNKNOWN_ROLE')
  assert.equal(unknownRole.roleName, 'UNKNOWN_ROLE')
  assert.match(unknownRole.roleResponsibility, /未找到角色 UNKNOWN_ROLE/)
  assert.match(nodeContext({ ...node('N02'), acceptanceCriteria: '', humanAction: '', reworkAction: '' }, catalog).standard, /未提供验收标准/)
})

test('本地预检区分空稿、未保存、自由文本和占位内容', () => {
  const empty = localPrecheck(node('N08'), '   ', { savedDraft: '旧草稿' })
  assert.equal(empty.find(item => item.code === 'draft-empty')?.level, 'fail')
  assert.equal(empty.find(item => item.code === 'unsaved-draft')?.level, 'info')
  assert.match(precheckSummary(empty).label, /1 项需补充/)

  const free = localPrecheck(node('N08'), '真实经历：三年剪辑经验')
  assert.equal(free.find(item => item.code === 'free-text')?.level, 'info')
  assert.match(free.find(item => item.code === 'free-text')?.detail ?? '', /rawContent、inputMode、capturedAt/)
  assert.equal(free.some(item => item.code === 'placeholder'), false)
  assert.equal(free.some(item => item.level === 'fail'), false)

  const placeholder = localPrecheck(node('N08'), '待补充来源：示例产物：占位内容')
  assert.equal(placeholder.find(item => item.code === 'placeholder')?.level, 'warn')
  assert.match(precheckSummary(placeholder).label, /1 项提示/)

  const unsaved = localPrecheck(node('N08'), '真实材料', { savedDraft: '旧草稿' })
  assert.equal(unsaved.find(item => item.code === 'unsaved-draft')?.level, 'info')
})

test('结构化草稿检查必填字段、空值和无效 JSON', () => {
  const missing = localPrecheck(node('N08'), '{"rawContent":"原始记录","inputMode":""}')
  const missingItem = missing.find(item => item.code === 'required-fields')
  assert.equal(missingItem?.level, 'fail')
  assert.match(missingItem?.detail ?? '', /inputMode/)
  assert.match(missingItem?.detail ?? '', /capturedAt/)
  assert.match(missingItem?.detail ?? '', /不能为空白/)

  const complete = localPrecheck(node('N08'), '{"rawContent":"原始记录","inputMode":"文字","capturedAt":"2026-12-18"}')
  assert.equal(complete.find(item => item.code === 'required-fields')?.level, 'pass')
  assert.equal(complete.some(item => item.level === 'fail'), false)

  const broken = localPrecheck(node('N08'), '{"rawContent":')
  assert.equal(broken.find(item => item.code === 'json-parse')?.level, 'fail')
  assert.match(broken.find(item => item.code === 'json-parse')?.title ?? '', /JSON 格式有误/)

  const arrayDraft = localPrecheck(node('N08'), '[1,2]')
  assert.equal(arrayDraft.find(item => item.code === 'json-object')?.level, 'fail')
  assert.match(arrayDraft.find(item => item.code === 'json-object')?.title ?? '', /JSON 对象/)

  const brokenArray = localPrecheck(node('N08'), '[{"rawContent":}]')
  assert.equal(brokenArray.find(item => item.code === 'json-parse')?.level, 'fail')
})

test('非生产文稿支持正文后附 fields 与候选信封并校验字段对象', () => {
  const n02 = node('N02')
  const fields = { skills: ['拍摄'], experiences: ['经历'], resources: ['相机'], privacyBoundaries: ['边界'] }
  const envelope = { fields, body: '专家正文', sources: [], uncertainties: [], artifactType: 'RESOURCE_PROFILE' }
  const ok = localPrecheck(n02, '专家正文\n\n' + JSON.stringify(envelope, null, 2))
  assert.equal(ok.find(item => item.code === 'required-fields')?.level, 'pass')
  assert.equal(ok.some(item => item.level === 'fail'), false)

  const rawOk = localPrecheck(n02, '专家正文\n\n' + JSON.stringify(fields))
  assert.equal(rawOk.find(item => item.code === 'required-fields')?.level, 'pass')

  const badFields = { ...fields, skills: [] as string[] }
  const bad = localPrecheck(n02, '说明正文\n  ' + JSON.stringify(badFields))
  const badItem = bad.find(item => item.code === 'required-fields')
  assert.equal(badItem?.level, 'fail')
  assert.match(badItem?.detail ?? '', /skills/)
  assert.match(badItem?.detail ?? '', /空集合/)

  const malformed = localPrecheck(n02, '专家正文\n\n{"fields":{"skills":"摄影",}}')
  assert.equal(malformed.find(item => item.code === 'json-parse')?.level, 'fail')
  assert.match(malformed.find(item => item.code === 'json-parse')?.title ?? '', /JSON 格式有误/)

  const fieldsNotObject = localPrecheck(n02, '专家正文\n\n{"fields":"不是对象"}')
  assert.equal(fieldsNotObject.find(item => item.code === 'required-fields')?.level, 'fail')
  assert.match(fieldsNotObject.find(item => item.code === 'required-fields')?.detail ?? '', /fields 须为 JSON 对象/)
})

test('非生产文稿拒绝空嵌套、null、空白与空集合，允许 0 和 false', () => {
  const n02 = node('N02')
  const base = { skills: ['拍摄'], experiences: ['经历'], resources: ['相机'], privacyBoundaries: ['边界'] }

  const nestedNull = localPrecheck(n02, JSON.stringify({ ...base, skills: [{ name: '拍摄', note: null }] }))
  const nullItem = nestedNull.find(item => item.code === 'required-fields')
  assert.equal(nullItem?.level, 'fail')
  assert.match(nullItem?.detail ?? '', /skills\[0\]\.note/)
  assert.match(nullItem?.detail ?? '', /空值/)

  const nestedBlank = localPrecheck(n02, JSON.stringify({ ...base, skills: { primary: '  ' } }))
  const blankDetail = nestedBlank.find(item => item.code === 'required-fields')?.detail ?? ''
  assert.match(blankDetail, /skills\.primary/)
  assert.match(blankDetail, /空白/)

  const nestedEmpty = localPrecheck(n02, JSON.stringify({ ...base, skills: { primary: [] } }))
  const emptyDetail = nestedEmpty.find(item => item.code === 'required-fields')?.detail ?? ''
  assert.match(emptyDetail, /skills\.primary/)
  assert.match(emptyDetail, /空集合/)

  const collections = localPrecheck(n02, JSON.stringify({ ...base, experiences: {}, privacyBoundaries: [] }))
  const collectionDetail = collections.find(item => item.code === 'required-fields')?.detail ?? ''
  assert.match(collectionDetail, /experiences/)
  assert.match(collectionDetail, /privacyBoundaries/)

  const custom = {
    ...node('N19'),
    output: { artifactType: 'TEST', requiredFields: ['count', 'enabled', 'nested'] },
  } as ExpertNode
  const zeroAndFalse = localPrecheck(custom, '{"count":0,"enabled":false,"nested":{"zero":0,"flag":false}}')
  assert.equal(zeroAndFalse.find(item => item.code === 'required-fields')?.level, 'pass')
  assert.equal(zeroAndFalse.some(item => item.level === 'fail'), false)

  const blankEnabled = localPrecheck(custom, '{"count":0,"enabled":"  ","nested":{"zero":0}}')
  const blankItem = blankEnabled.find(item => item.code === 'required-fields')
  assert.equal(blankItem?.level, 'fail')
  assert.match(blankItem?.detail ?? '', /enabled/)
  assert.match(blankItem?.detail ?? '', /不能为空白/)
})

test('非生产文稿区分 JSON 数组、普通方括号文本与合法普通文本', () => {
  const n02 = node('N02')
  const bracket = localPrecheck(n02, '[镜头] 普通文稿，不是 JSON 数组')
  assert.equal(bracket.find(item => item.code === 'free-text')?.level, 'info')
  assert.equal(bracket.some(item => item.level === 'fail' || item.level === 'warn'), false)

  const storyboardBracket = localPrecheck(n02, '[S01] 开场：人物转身\n[S02] 切到桌面')
  assert.equal(storyboardBracket.some(item => item.level === 'fail' || item.level === 'warn'), false)

  const arrayDraft = localPrecheck(n02, '[{"skills":["拍摄"]}]')
  assert.equal(arrayDraft.find(item => item.code === 'json-object')?.level, 'fail')

  const malformedArray = localPrecheck(n02, '[{"skills":}]')
  assert.equal(malformedArray.find(item => item.code === 'json-parse')?.level, 'fail')

  const prose = localPrecheck(n02, '我的真实资源')
  assert.equal(prose.find(item => item.code === 'free-text')?.level, 'info')
  assert.equal(prose.some(item => item.level === 'fail' || item.level === 'warn'), false)

  const doc = localPrecheck(n02, '## 说明\n\n{占位} 不是结构化交付')
  assert.equal(doc.find(item => item.code === 'free-text')?.level, 'info')
  assert.equal(doc.some(item => item.level === 'fail' || item.level === 'warn'), false)

  const unrelated = localPrecheck(n02, '以下是示例说明：\n\n{"note":"普通文档里的示例"}')
  assert.equal(unrelated.find(item => item.code === 'free-text')?.level, 'info')
  assert.equal(unrelated.some(item => item.level === 'fail' || item.level === 'warn'), false)

  const extra = localPrecheck(n02, JSON.stringify({
    skills: ['拍摄'],
    experiences: ['经历'],
    resources: ['相机'],
    privacyBoundaries: ['边界'],
    extra: true,
  }))
  assert.equal(extra.find(item => item.code === 'required-fields')?.level, 'pass')
})

test('N22 制作稿本地预检检查段落、对白说明和来源时长', () => {
  const valid = {
    segments: [{ id: 'S01', action: '主角走进画面', dialogue: [{ speaker: '旁白', text: '今天讲清楚一件事' }], transition: '切到桌面' }],
    claims: [],
    sourceRefs: ['原创记录'],
    estimatedDurationMs: 4000,
  }
  const ok = localPrecheck(node('N22'), JSON.stringify(valid))
  assert.equal(ok.find(item => item.code === 'production-script')?.level, 'pass')

  const noDialogue = localPrecheck(node('N22'), JSON.stringify({
    ...valid,
    segments: [{ id: 'S01', action: '展示风景', dialogue: [], transition: '渐隐' }],
  }))
  assert.equal(noDialogue.find(item => item.code === 'production-script')?.level, 'fail')
  assert.match(noDialogue.find(item => item.code === 'production-script')?.detail ?? '', /noDialogueReason/)

  const duplicate = localPrecheck(node('N22'), JSON.stringify({
    ...valid,
    segments: [valid.segments[0], { ...valid.segments[0] }],
  }))
  assert.match(duplicate.find(item => item.code === 'production-script')?.detail ?? '', /编号重复/)
  assert.match(duplicate.find(item => item.code === 'production-script')?.detail ?? '', /编号重复：S01/)

  const badDuration = localPrecheck(node('N22'), JSON.stringify({ ...valid, estimatedDurationMs: 0 }))
  assert.match(badDuration.find(item => item.code === 'production-script')?.detail ?? '', /estimatedDurationMs/)

  const freeText = localPrecheck(node('N22'), '纯文本脚本')
  assert.equal(freeText.find(item => item.code === 'production-json')?.level, 'fail')
  assert.equal(freeText.some(item => item.code === 'production-script'), false)
})

test('N23 制作稿本地预检检查台词行、占位引用和时长', () => {
  const valid = {
    spokenScript: '旁白：今天讲清楚一件事\n角色：好的',
    pronunciationGuide: ['重音'],
    timingEstimate: 5,
    previewRefs: ['试听1'],
  }
  const ok = localPrecheck(node('N23'), JSON.stringify(valid))
  assert.equal(ok.find(item => item.code === 'production-script')?.level, 'pass')

  const badLine = localPrecheck(node('N23'), JSON.stringify({ ...valid, spokenScript: '旁白：第一句\n只有标题没有冒号' }))
  assert.match(badLine.find(item => item.code === 'production-script')?.detail ?? '', /第 2 行/)

  const pointer = localPrecheck(node('N23'), JSON.stringify({ ...valid, spokenScript: '旁白：见附件' }))
  assert.equal(pointer.find(item => item.code === 'production-script')?.level, 'fail')

  const headingOnly = localPrecheck(node('N23'), JSON.stringify({ ...valid, spokenScript: '第一集 开头' }))
  assert.match(headingOnly.find(item => item.code === 'production-script')?.detail ?? '', /只有标题/)

  const noScript = localPrecheck(node('N23'), JSON.stringify({ ...valid, spokenScript: '' }))
  assert.equal(noScript.find(item => item.code === 'required-fields')?.level, 'fail')
  assert.equal(noScript.some(item => item.code === 'production-script' && item.level === 'pass'), false)
})

test('N24 制作稿本地预检核对 N23 台词、关键镜结束画面和不适用原因', () => {
  const n23Script = JSON.stringify({ spokenScript: '旁白：今天讲清楚一件事\n角色：好的' })
  const shot = {
    id: 'S01',
    action: '主角走进画面',
    framing: '中景',
    durationMs: 3000,
    source: '实拍',
    transition: '切到桌面',
    dialogue: [
      { line: 1, speaker: '旁白', text: '今天讲清楚一件事' },
      { line: 2, speaker: '角色', text: '好的' },
    ],
    performance: [{ actor: '主角', cue: '台词开始', action: '抬手示意' }],
  }
  const valid = {
    shots: [shot],
    assetNeeds: [],
    styleGuideRef: 'N07 规范',
    animaticRef: '预演样片 v1',
    hardShotTest: '难镜测试已通过',
  }
  const ok = localPrecheck(node('N24'), JSON.stringify(valid), { n23Script })
  assert.equal(ok.find(item => item.code === 'production-script')?.level, 'pass')
  assert.equal(ok.some(item => item.level === 'fail'), false)

  const mismatch = localPrecheck(node('N24'), JSON.stringify({
    ...valid,
    shots: [{ ...shot, dialogue: [{ line: 1, speaker: '旁白', text: '被改过的台词' }] }],
  }), { n23Script })
  const mismatchDetail = mismatch.find(item => item.code === 'production-script')?.detail ?? ''
  assert.match(mismatchDetail, /与 N23 第 1 句不一致/)
  assert.match(mismatchDetail, /尚有 1 句 N23 台词未分配到镜头/)

  const badRef = localPrecheck(node('N24'), JSON.stringify({ ...valid, animaticRef: '不适用' }), { n23Script })
  assert.match(badRef.find(item => item.code === 'production-script')?.detail ?? '', /animaticRef 不能只写/)

  const keyShot = localPrecheck(node('N24'), JSON.stringify({
    ...valid,
    shots: [{ ...shot, productionSpec: { keyShot: true, endState: '' } }],
  }), { n23Script })
  assert.match(keyShot.find(item => item.code === 'production-script')?.detail ?? '', /productionSpec\.endState/)

  const duplicate = localPrecheck(node('N24'), JSON.stringify({ ...valid, shots: [shot, shot] }), { n23Script })
  assert.match(duplicate.find(item => item.code === 'production-script')?.detail ?? '', /镜号重复/)

  const unknownN23 = localPrecheck(node('N24'), JSON.stringify(valid))
  assert.equal(unknownN23.find(item => item.code === 'production-script')?.level, 'pass')
  assert.match(unknownN23.find(item => item.code === 'production-script')?.detail ?? '', /N23/)

  const badJsonRef = localPrecheck(node('N24'), JSON.stringify(valid), { n23Script: '{"spokenScript":"旁白：不同台词"}' })
  assert.match(badJsonRef.find(item => item.code === 'production-script')?.detail ?? '', /不一致/)
})

test('人工媒体节点在本地预检与协作模式中明确要求原件核验', () => {
  const items = localPrecheck(node('N28'), JSON.stringify({
    trackId: 'T01',
    audioRef: 'asset-1',
    transcript: '台词',
    alignment: [{ startSeconds: 0, endSeconds: 1 }],
  }))
  assert.equal(items.find(item => item.code === 'manual-media')?.level, 'info')
  assert.match(items.find(item => item.code === 'manual-media')?.detail ?? '', /原件质检/)
  const empty = localPrecheck(node('N36'), '')
  assert.equal(empty.find(item => item.code === 'manual-media')?.level, 'info')
  assert.equal(localPrecheck(node('N24'), '{"shots":[]}').some(item => item.code === 'manual-media'), false)
})

test('会诊建议适配节点、排除主责且覆盖全部目录（有策略按策略，无策略保底）', () => {
  for (const item of catalog.nodes) {
    const suggestions = consultationSuggestions(item as ExpertNode, catalog)
    const hasPolicy = !!normalizeReviewPolicy((item as {reviewPolicy?: unknown}).reviewPolicy)
    if (hasPolicy) assert.ok(suggestions.length <= 2, `${item.id} 策略推荐不应超过 2 人`)
    else assert.ok(suggestions.length >= 1 && suggestions.length <= 3, `${item.id} 应有 1-3 条会诊建议`)
    const roleIds = suggestions.map(entry => entry.roleId)
    assert.equal(new Set(roleIds).size, roleIds.length, `${item.id} 会诊建议不应重复`)
    assert.ok(roleIds.every(roleId => roleId !== item.agentRole), `${item.id} 不应建议主责角色`)
    assert.ok(roleIds.every(roleId => catalog.agents.some(agent => agent.id === roleId)), `${item.id} 建议角色须存在`)
    assert.ok(suggestions.every(entry => entry.roleName.trim() && entry.reason.trim()))
  }
  assert.deepEqual(consultationSuggestions(legacyNode('N28'), catalog).map(entry => entry.roleId), ['AUDIO', 'WRITER'])
  assert.deepEqual(consultationSuggestions(legacyNode('N24'), catalog).map(entry => entry.roleId), ['ART_CONTINUITY', 'VIDEO', 'WRITER'])
  assert.deepEqual(consultationSuggestions(legacyNode('N37'), catalog).map(entry => entry.roleId), ['EDITOR', 'TTS_QA', 'DIRECTOR'])
  assert.deepEqual(consultationSuggestions(legacyNode('N41'), catalog).map(entry => entry.roleId), ['VIDEO_QA', 'TTS_QA', 'VISUAL_QA'])
  assert.ok(consultationSuggestions(legacyNode('N08'), catalog).some(entry => entry.roleId === 'FACT_CHECK'))

  const overridden = consultationSuggestions(legacyNode('N24'), catalog, 'ART_CONTINUITY')
  assert.ok(overridden.every(entry => entry.roleId !== 'ART_CONTINUITY'))
  assert.ok(overridden.some(entry => entry.roleId === 'PRODUCER' || entry.roleId === 'QUALITY' || entry.roleId === 'VIDEO'))
  assert.equal(consultationSuggestions(legacyNode('N24'), catalog, 'DIRECTOR', 1).length, 1)
  assert.match(consultationReminder, /最多六位/)
  assert.match(consultationReminder, /额外费用/)
  assert.match(consultationReminder, /测试模型不调用付费服务/)
})

test('节点评审策略展示专业检查证据与返工标准，并统一会诊建议过滤规则', () => {
  const policyNode = {
    ...node('N24'),
    reviewPolicy: {
      risk: 'HIGH',
      checks: [
        {criterion: '逐镜动作可执行', evidence: '每镜写清可见动作、起始画面和结束画面', repair: '补齐动作或调整难镜方案后重做样镜'},
        {criterion: '对白与 N23 一致', evidence: '逐句标注 N23 行号、说话人和正文', repair: '回查 N23 并逐句修正分镜对白'},
      ],
      consultants: [
        {role: 'UNKNOWN_ROLE', reason: '不存在的角色'},
        {role: 'WRITER', reason: '核对台词与行号'},
        {role: 'WRITER', reason: '重复建议'},
        {role: 'DIRECTOR', reason: '与主责重复'},
        {role: 'ART_CONTINUITY', reason: '核对人物与画面连续性'},
      ],
    },
  } as ExpertNode
  const context = nodeContext(policyNode, catalog)
  assert.equal(context.hasReviewPolicy, true)
  assert.equal(context.risk, 'HIGH')
  assert.equal(context.riskLabel, '高风险')
  assert.equal(context.policyChecks.length, 2)
  assert.deepEqual(context.policyChecks[0], {
    index: 0,
    criterion: '逐镜动作可执行',
    evidence: '每镜写清可见动作、起始画面和结束画面',
    repair: '补齐动作或调整难镜方案后重做样镜',
  })
  assert.equal(context.policyChecks[1].index, 1)
  assert.match(context.policyChecks[1].repair, /回查 N23/)

  const suggestions = consultationSuggestions(policyNode, catalog)
  assert.deepEqual(suggestions.map(item => item.roleId), ['WRITER', 'ART_CONTINUITY'])
  assert.equal(suggestions[0].reason, '核对台词与行号')
  const overridden = consultationSuggestions(policyNode, catalog, 'WRITER')
  assert.deepEqual(overridden.map(item => item.roleId), ['DIRECTOR', 'ART_CONTINUITY'])
  assert.ok(overridden.every(item => item.roleId !== 'WRITER'))
  const limited = consultationSuggestions(policyNode, catalog, undefined, 1)
  assert.deepEqual(limited.map(item => item.roleId), ['WRITER'])

  const legacyContext = nodeContext(legacyNode('N24'), catalog)
  assert.equal(legacyContext.hasReviewPolicy, false)
  assert.equal(legacyContext.riskLabel, '未配置评审策略')
  assert.deepEqual(legacyContext.policyChecks, [])
  assert.equal(consultationSuggestions(legacyNode('N24'), catalog).length, 3)
})

test('协作运行按作品和节点过滤、忽略已删除并选择最新记录', () => {
  const runs = [
    runFixture({ id: 'run_a', createdAt: '2026-12-18T09:00:00Z' }),
    runFixture({ id: 'run_b', createdAt: '2026-12-18T11:00:00Z' }),
    runFixture({ id: 'run_other_node', nodeId: 'N25', createdAt: '2026-12-18T12:00:00Z' }),
    runFixture({ id: 'run_other_project', projectId: 'p2', createdAt: '2026-12-18T13:00:00Z' }),
    runFixture({ id: 'run_deleted', createdAt: '2026-12-18T14:00:00Z', deletedAt: '2026-12-18T15:00:00Z' }),
    runFixture({ id: 'run_c', createdAt: 'invalid' }),
  ]
  assert.equal(latestNodeRun(runs, 'p1', 'N24')?.id, 'run_b')
  const history = nodeRunHistory(runs, 'p1', 'N24')
  assert.deepEqual(history.active.map(item => item.id), ['run_b', 'run_a', 'run_c'])
  assert.deepEqual(history.deleted.map(item => item.id), ['run_deleted'])
  assert.equal(latestNodeRun(runs, 'p1', 'N99'), undefined)
  assert.equal(latestNodeRun(runs.filter(item => item.deletedAt), 'p1', 'N24'), undefined)
})

test('真实协作状态映射覆盖等待、运行、采纳、失败与未知边界', () => {
  const cases: [Partial<AgentRun>, string, string][] = [
    [{ state: 'PENDING_SUBMISSION' }, '等待投递', 'neutral'],
    [{ state: 'SUBMITTED' }, '已投递', 'neutral'],
    [{ state: 'SUBMITTED', runtime: { status: 'QUEUED', artifacts: [] } }, '排队中', 'neutral'],
    [{ state: 'SUBMITTED', runtime: { status: 'RUNNING', artifacts: [] } }, '协作中', 'neutral'],
    [{ state: 'SUBMITTED', runtime: { status: 'WAITING_ACCEPTANCE', artifacts: [] } }, '等你采纳', 'warning'],
    [{ state: 'SUBMITTED', runtime: { status: 'UNKNOWN', artifacts: [] } }, '结果未知 · 需核对', 'warning'],
    [{ state: 'ACCEPT_PENDING_SYNC' }, '草稿已保存 · 同步中', 'neutral'],
    [{ state: 'ADOPTED' }, '已采纳为草稿', 'success'],
    [{ state: 'ACCEPTED' }, '已采纳', 'success'],
    [{ state: 'SUBMISSION_FAILED' }, '投递失败 · 需处理', 'warning'],
    [{ state: 'CANCEL_SYNC_FAILED' }, '取消结果未确认', 'warning'],
    [{ state: 'REWORK_EXHAUSTED' }, '返工次数已用完', 'warning'],
    [{ state: 'REJECTED' }, '已拒绝', 'neutral'],
    [{ state: 'CANCELLED' }, '已取消', 'neutral'],
    [{ state: 'STRANGE_STATE' }, 'STRANGE_STATE', 'neutral'],
  ]
  for (const [overrides, label, tone] of cases) {
    const status = nodeRunStatus(runFixture({ id: 'run_x', ...overrides }))
    assert.equal(status.label, label)
    assert.equal(status.tone, tone)
  }
})

test('运行模式与执行类型明确区分方案、文字和费用边界', () => {
  assert.equal(executionModeLabel('PLAN_ONLY'), '仅方案 / 检查清单')
  assert.equal(executionModeLabel('GENERATE_TEXT'), '文字候选')
  assert.equal(executionModeLabel(undefined), '协作记录')
  assert.match(runModeLabel('FIXTURE'), /不调用付费服务/)
  assert.match(runModeLabel('LIVE'), /供应商账单/)
  assert.equal(runModeLabel('LIVE').includes('不调用付费服务'), false)
  assert.equal(runModeLabel(undefined), '未知模式')
})

test('人工媒体核验状态区分未签收、待核、退回、确认与依据变化', () => {
  assert.equal(mediaReviewSummary(undefined).code, 'NONE')
  assert.equal(mediaReviewSummary({}).code, 'NONE')
  const pending = mediaReviewSummary({ mediaReviews: { a: { status: 'PENDING', measuredAt: '2026-12-18T10:00:00Z' } } })
  assert.equal(pending.code, 'PENDING')
  assert.equal(pending.tone, 'neutral')
  assert.match(pending.label, /最近一次原件签收：待人工复核/)

  const confirmed = mediaReviewSummary({
    acceptedMediaAssetId: 'a',
    mediaReviews: { a: { status: 'CONFIRMED', reviewedAt: '2026-12-18T11:00:00Z' } },
  })
  assert.equal(confirmed.code, 'CONFIRMED')
  assert.equal(confirmed.tone, 'success')
  assert.equal(confirmed.label, '人工已确认原件')

  const rework = mediaReviewSummary({
    acceptedMediaAssetId: 'a',
    mediaReviews: { a: { status: 'REWORK', reviewedAt: '2026-12-18T11:00:00Z' } },
  })
  assert.equal(rework.tone, 'warning')
  assert.match(rework.label, /已退回返工/)

  const stale = mediaReviewSummary({
    acceptedMediaAssetId: 'b',
    mediaReviews: {
      a: { status: 'CONFIRMED', reviewedAt: '2026-12-18T11:00:00Z' },
      b: { status: 'STALE', measuredAt: '2026-12-18T12:00:00Z' },
    },
  })
  assert.equal(stale.code, 'STALE')
  assert.equal(stale.tone, 'warning')
  assert.match(stale.label, /随节点原件：制作依据已变/)

  const latest = mediaReviewSummary({
    mediaReviews: {
      a: { status: 'REWORK', reviewedAt: '2026-12-17T10:00:00Z' },
      b: { status: 'PENDING', reviewedAt: '2026-12-18T10:00:00Z' },
    },
  })
  assert.equal(latest.code, 'PENDING')
  assert.match(latest.detail, /尚未选定随节点完成的原件/)
})

test('工作台已接入专家核对面板，面板只复用现有协作接口', () => {
  const workspace = fs.readFileSync(new URL('../src/pages/Workspace.vue', import.meta.url), 'utf8')
  const panel = fs.readFileSync(new URL('../src/components/ExpertReviewPanel.vue', import.meta.url), 'utf8')
  assert.match(workspace, /import ExpertReviewPanel from '\.\.\/components\/ExpertReviewPanel\.vue'/)
  assert.match(workspace, /<ExpertReviewPanel\b[^>]*:project-id="project\.id"[^>]*:node-id="selected\.id"[^>]*:draft="text"/)
  assert.match(panel, /agentApi<AgentRun\[\]>\(/)
  assert.match(panel, /agentApi<AgentRun>\('\/'\+latest\.id/)
  assert.doesNotMatch(panel, /method:\s*'POST'/)
  assert.doesNotMatch(panel, /\/api\/v1\/agent-runs\//)
  assert.match(panel, /catch\{\s*if\(disposed\|\|seq!==requestSeq\)return/)
  assert.match(panel, /本地规则 · 非专家评审/)
  assert.match(panel, /专业检查与返工标准/)
  assert.match(panel, /context\.policyChecks/)
  assert.match(panel, /reviewResultView/)
  assert.match(panel, /模拟结果/)
  assert.match(panel, /未核验/)
  assert.doesNotMatch(panel, /@submit\.prevent="start"|启动.*协作.*@click|autoStart/i)
})

test('运行页接入策略预选、LIVE 显式同意与真实检查结果展示，且不自动发起运行', () => {
  const runs = fs.readFileSync(new URL('../src/pages/Runs.vue', import.meta.url), 'utf8')
  assert.match(runs, /resolvePolicyConsultants/)
  assert.match(runs, /sanitizeConsultationRoles/)
  assert.match(runs, /consultationRoles:roles/)
  assert.match(runs, /reviewResultView/)
  assert.match(runs, /reviewPolicyOf\(selectedNode\.value\)/)
  assert.match(runs, /liveConsultConsent/)
  assert.match(runs, /onLiveConsentChange/)
  assert.match(runs, /clearConsultants/)
  assert.match(runs, /restoreConsultants/)
  assert.match(runs, /清空/)
  assert.match(runs, /恢复推荐/)
  assert.match(runs, /同意会诊/)
  assert.match(runs, /模拟结果 · 测试模型/)
  assert.match(runs, /历史评审 · 无逐项检查/)
  assert.match(runs, /未核验/)
  assert.match(runs, /watch\(\[projectId,nodeId,effectiveRole,mode\],resetConsultation/)
  assert.match(runs, /consultationContextVersion/)
  assert.match(runs, /liveConsultationAttempt\(startMode,liveConsultConsent\.value,roles\)/)
  assert.match(runs, /finally\{[\s\S]*?shouldClearLiveConsultation\(liveAttempt,\{mode:mode\.value,contextVersion:consultationContextVersion\}\)[\s\S]*?liveConsultConsent\.value=false[\s\S]*?consultationRoles\.value=\[\]/)
  assert.doesNotMatch(runs, /(?:watch|onLiveConsentChange|restoreConsultants|resetConsultation)[^{]*\{[^}]*\bstart\(\)/)
})
