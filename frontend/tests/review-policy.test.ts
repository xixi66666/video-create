import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import type {Catalog} from '../src/lib/domain.ts'
import {
  liveConsultationAttempt,
  normalizeReviewPolicy,
  resolvePolicyConsultants,
  reviewCheckStatusLabel,
  reviewCheckStatusTone,
  reviewPolicyOf,
  reviewResultView,
  reviewRiskLabel,
  sanitizeConsultationRoles,
  shouldClearLiveConsultation,
} from '../src/lib/review-policy.ts'

const catalog = JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json', import.meta.url), 'utf8')) as Catalog

function policyNode(overrides: Record<string, unknown> = {}) {
  return {
    id: 'N24',
    agentRole: 'DIRECTOR',
    reviewPolicy: {
      risk: 'HIGH',
      checks: [
        { criterion: '逐镜动作可执行', evidence: '每镜写清可见动作与起止状态', repair: '补齐缺失动作与结束画面' },
        { criterion: '台词与分镜一致', evidence: '每句台词对应 N23 行号与正文', repair: '回查 N23 并逐句修正' },
      ],
      consultants: [
        { role: 'WRITER', reason: '核对台词与分镜行号' },
        { role: 'ART_CONTINUITY', reason: '核对人物与画面连续性' },
      ],
      ...overrides,
    },
  }
}

test('reviewPolicy 规范解析：兼容缺失/格式错误并保留 2-4 条检查项下标', () => {
  const parsed = normalizeReviewPolicy(policyNode().reviewPolicy)
  assert.ok(parsed)
  assert.equal(parsed.risk, 'HIGH')
  assert.equal(parsed.checks.length, 2)
  assert.deepEqual(parsed.checks[0], {
    criterion: '逐镜动作可执行',
    evidence: '每镜写清可见动作与起止状态',
    repair: '补齐缺失动作与结束画面',
  })
  assert.equal(reviewPolicyOf(policyNode())?.consultants.length, 2)
  assert.equal(reviewPolicyOf({}), undefined)
  assert.equal(reviewPolicyOf(undefined), undefined)
  assert.equal(normalizeReviewPolicy({risk: 'LOW', checks: parsed.checks, consultants: []}), undefined)
  assert.equal(normalizeReviewPolicy({risk: 'STANDARD', checks: [parsed.checks[0]], consultants: []}), undefined)
  assert.equal(normalizeReviewPolicy({risk: 'STANDARD', checks: [parsed.checks[0], parsed.checks[1], parsed.checks[0], parsed.checks[1], parsed.checks[0]], consultants: []}), undefined)
  assert.equal(normalizeReviewPolicy({risk: 'STANDARD', checks: [{criterion: 'a', evidence: 'b', repair: ''}, parsed.checks[0]], consultants: []}), undefined)
  assert.equal(normalizeReviewPolicy({risk: 'STANDARD', checks: parsed.checks, consultants: 'bad'}), undefined)
  const filtered = normalizeReviewPolicy({risk: 'STANDARD', checks: parsed.checks, consultants: [{role: ' WRITER ', reason: ' 核对台词 '}, {role: '', reason: '无效'}, {role: 'AUDIO'}]})
  assert.deepEqual(filtered?.consultants, [{role: 'WRITER', reason: '核对台词'}])
  assert.equal(reviewRiskLabel('STANDARD'), '标准风险')
  assert.equal(reviewRiskLabel('HIGH'), '高风险')
  assert.equal(reviewRiskLabel(undefined), '未配置评审策略')
})

test('策略会诊建议：标准风险 1 人、高风险 2 人，过滤主责/覆盖主责/重复/无效并按原因说明', () => {
  const standard = policyNode({
    risk: 'STANDARD',
    consultants: [
      { role: 'UNKNOWN_ROLE', reason: '无效角色' },
      { role: 'WRITER', reason: '核对台词' },
      { role: 'ART_CONTINUITY', reason: '核对连续性' },
    ],
  })
  const plan = resolvePolicyConsultants(standard, catalog, 'DIRECTOR')
  assert.equal(plan.riskLabel, '标准风险')
  assert.equal(plan.limit, 1)
  assert.deepEqual(plan.recommended.map(item => item.roleId), ['WRITER'])
  assert.equal(plan.recommended[0].reason, '核对台词')
  assert.deepEqual(plan.excluded.map(item => item.cause), ['INVALID_ROLE', 'LIMIT'])
  assert.match(plan.excluded[0].detail, /不在角色目录/)
  assert.match(plan.excluded[1].detail, /推荐上限（1 人）/)

  const high = policyNode({
    risk: 'HIGH',
    consultants: [
      { role: 'WRITER', reason: '核对台词' },
      { role: 'WRITER', reason: '重复建议' },
      { role: 'ART_CONTINUITY', reason: '核对连续性' },
      { role: 'AUDIO', reason: '多余建议' },
    ],
  })
  const highPlan = resolvePolicyConsultants(high, catalog, 'DIRECTOR')
  assert.equal(highPlan.riskLabel, '高风险')
  assert.equal(highPlan.limit, 2)
  assert.deepEqual(highPlan.recommended.map(item => item.roleId), ['WRITER', 'ART_CONTINUITY'])
  assert.deepEqual(highPlan.excluded.map(item => item.cause), ['DUPLICATE', 'LIMIT'])

  const overridden = resolvePolicyConsultants(high, catalog, 'WRITER')
  assert.deepEqual(overridden.recommended.map(item => item.roleId), ['ART_CONTINUITY', 'AUDIO'])
  assert.ok(overridden.excluded.some(item => item.cause === 'PRIMARY_ROLE' && /工作流覆盖/.test(item.detail)))
  assert.ok(overridden.rows.every(item => item.roleName && item.reason && item.detail))

  const legacy = resolvePolicyConsultants({id: 'N08', agentRole: 'TOPIC_RESEARCH'}, catalog, 'TOPIC_RESEARCH')
  assert.equal(legacy.policy, undefined)
  assert.equal(legacy.riskLabel, '未配置评审策略')
  assert.deepEqual(legacy.recommended, [])
  assert.deepEqual(legacy.excluded, [])
})

test('手动会诊列表过滤无效、覆盖后主责、重复并限制最多六位', () => {
  const raw = ['FACT_CHECK', 'FACT_CHECK', 'UNKNOWN', 'WRITER', 42, '', 'DIRECTOR', 'AUDIO', 'IMAGE', 'VIDEO', 'QUALITY', 'EDITOR']
  assert.deepEqual(sanitizeConsultationRoles(raw, catalog, 'DIRECTOR'), ['FACT_CHECK', 'WRITER', 'AUDIO', 'IMAGE', 'VIDEO', 'QUALITY'])
  assert.deepEqual(sanitizeConsultationRoles(raw, catalog, 'WRITER'), ['FACT_CHECK', 'DIRECTOR', 'AUDIO', 'IMAGE', 'VIDEO', 'QUALITY'])
  assert.deepEqual(sanitizeConsultationRoles(raw, catalog, 'DIRECTOR', 2), ['FACT_CHECK', 'WRITER'])
  assert.deepEqual(sanitizeConsultationRoles('FACT_CHECK', catalog, ''), [])
  assert.deepEqual(sanitizeConsultationRoles(['AUDIO'], catalog, 'DIRECTOR', 0), [])
})

test('目录中的 reviewPolicy（如有）均符合统一接口且推荐人数不超过风险上限', () => {
  let withPolicy = 0
  for (const item of catalog.nodes) {
    const raw = (item as {reviewPolicy?: unknown}).reviewPolicy
    if (raw === undefined) continue
    withPolicy++
    const policy = normalizeReviewPolicy(raw)
    assert.ok(policy, `${item.id} 的 reviewPolicy 格式无效`)
    assert.ok(policy.checks.length >= 2 && policy.checks.length <= 4, `${item.id} 检查项须为 2-4 条`)
    const plan = resolvePolicyConsultants(item as {reviewPolicy?: unknown; agentRole: string}, catalog)
    const limit = policy.risk === 'HIGH' ? 2 : 1
    assert.ok(plan.recommended.length <= limit, `${item.id} 推荐人数超出风险上限`)
    assert.ok(plan.recommended.every(entry => entry.roleId !== item.agentRole), `${item.id} 不应推荐主责角色`)
    assert.equal(new Set(plan.recommended.map(entry => entry.roleId)).size, plan.recommended.length)
  }
  assert.ok(withPolicy <= catalog.nodes.length)
})

test('LIVE 单次会诊授权：请求成功或失败后清理本次同意与人选，FIXTURE 与切换上下文不受影响', () => {
  assert.equal(liveConsultationAttempt('FIXTURE', true, ['WRITER']), false)
  assert.equal(liveConsultationAttempt('FIXTURE', false, ['WRITER']), false)
  assert.equal(liveConsultationAttempt('LIVE', true, ['WRITER']), true)
  assert.equal(liveConsultationAttempt('LIVE', true, []), true)
  assert.equal(liveConsultationAttempt('LIVE', false, ['WRITER']), true)
  assert.equal(liveConsultationAttempt('LIVE', false, []), false)

  const liveAttempt = {mode: 'LIVE', liveConsult: true, contextVersion: 3}
  assert.equal(shouldClearLiveConsultation(liveAttempt, {mode: 'LIVE', contextVersion: 3}), true)
  assert.equal(shouldClearLiveConsultation(liveAttempt, {mode: 'FIXTURE', contextVersion: 4}), false)
  assert.equal(shouldClearLiveConsultation(liveAttempt, {mode: 'LIVE', contextVersion: 4}), false)
  assert.equal(shouldClearLiveConsultation({mode: 'FIXTURE', liveConsult: false, contextVersion: 3}, {mode: 'FIXTURE', contextVersion: 3}), false)
  assert.equal(shouldClearLiveConsultation({mode: 'LIVE', liveConsult: false, contextVersion: 3}, {mode: 'LIVE', contextVersion: 3}), false)
  assert.equal(shouldClearLiveConsultation(undefined, {mode: 'LIVE', contextVersion: 3}), false)
})

test('评审逐项结果：历史无 checkResults 只保留原结论，不归因当前策略', () => {
  const legacy = reviewResultView({verdict: 'PASS', summary: '历史评审通过', issues: []}, {policy: normalizeReviewPolicy(policyNode().reviewPolicy)})
  assert.equal(legacy.hasReview, true)
  assert.equal(legacy.verdict, 'PASS')
  assert.equal(legacy.hasCheckResults, false)
  assert.equal(legacy.legacy, true)
  assert.deepEqual(legacy.checkResults, [])
  assert.deepEqual(legacy.missingChecks, [])
  assert.equal(legacy.simulated, false)
  assert.match(legacy.message, /历史评审未提供逐项检查结果/)
  assert.match(legacy.message, /不按当前节点策略归因/)
  assert.match(legacy.message, /未核验/)
  assert.equal(reviewResultView(undefined).hasReview, false)
  assert.equal(reviewResultView(null).hasReview, false)
})

test('评审逐项结果：解析 checkResults 下标、证据、动作、模拟与未核验', () => {
  const policy = normalizeReviewPolicy(policyNode().reviewPolicy)
  const review = {
    verdict: 'REVISE',
    summary: '需要补充证据',
    issues: ['第 2 项证据不足'],
    fixture: true,
    checkResults: [
      {index: 1, status: 'REVISE', evidence: '缺少 N23 行号', action: '回查 N23 并补齐行号', criterion: '当次评审快照的台词检查项'},
      {index: 0, status: 'UNVERIFIED', evidence: '', action: ''},
    ],
  }
  const view = reviewResultView(review, {policy})
  assert.equal(view.hasReview, true)
  assert.equal(view.simulated, true)
  assert.equal(view.fixture, true)
  assert.equal(view.hasCheckResults, true)
  assert.equal(view.legacy, false)
  assert.deepEqual(view.checkResults.map(item => item.index), [0, 1])
  assert.equal(view.checkResults[0].status, 'UNVERIFIED')
  assert.equal(view.checkResults[0].criterion, '逐镜动作可执行')
  assert.equal(view.checkResults[0].criterionSource, 'policy')
  assert.equal(view.checkResults[0].evidenceMissing, true)
  assert.equal(view.checkResults[0].actionMissing, true)
  assert.equal(view.checkResults[1].status, 'REVISE')
  assert.equal(view.checkResults[1].criterion, '当次评审快照的台词检查项')
  assert.equal(view.checkResults[1].criterionSource, 'review')
  assert.equal(view.checkResults[1].evidence, '缺少 N23 行号')
  assert.equal(view.checkResults[1].action, '回查 N23 并补齐行号')
  assert.deepEqual(view.missingChecks, [])
  assert.match(view.message, /仅按 index 对照/)
  assert.match(view.message, /取自本次评审记录/)
  assert.equal(reviewCheckStatusLabel('PASS'), '通过')
  assert.equal(reviewCheckStatusLabel('REVISE'), '需返工')
  assert.equal(reviewCheckStatusLabel('UNVERIFIED'), '未核验')
  assert.equal(reviewCheckStatusTone('PASS'), 'success')
  assert.equal(reviewCheckStatusTone('REVISE'), 'warning')
  assert.equal(reviewCheckStatusTone('UNVERIFIED'), 'neutral')

  const fixtureRun = reviewResultView({verdict: 'PASS', summary: '测试', issues: [], checkResults: [{index: 0, status: 'PASS', evidence: '模拟证据', action: ''}]}, {mode: 'FIXTURE', policy})
  assert.equal(fixtureRun.simulated, true)
  assert.equal(fixtureRun.checkResults[0].evidence, '模拟证据')
  assert.ok(fixtureRun.checkResults[0].criterion)
})

test('评审逐项结果：缺失、格式无效与无策略节点明确标记未核验', () => {
  const policy = normalizeReviewPolicy(policyNode().reviewPolicy)
  const partial = reviewResultView({
    verdict: 'PASS',
    summary: '部分结果',
    issues: [],
    checkResults: [
      {index: 0, status: 'PASS', evidence: '逐镜动作齐全', action: ''},
      {index: 0, status: 'PASS', evidence: '重复下标', action: ''},
      {index: -1, status: 'PASS', evidence: '非法下标', action: ''},
      {index: 1, status: 'DONE', evidence: '非法状态', action: ''},
      {index: 2, status: 'PASS', evidence: '超出策略范围', action: ''},
    ],
  }, {policy})
  assert.equal(partial.checkResults.length, 2)
  assert.equal(partial.invalidCheckCount, 3)
  assert.equal(partial.missingChecks.length, 1)
  assert.equal(partial.missingChecks[0].index, 1)
  assert.equal(partial.missingChecks[0].criterion, '台词与分镜一致')
  assert.match(partial.message, /3 条逐项结果格式无效/)
  assert.match(partial.message, /未核验|按未核验列出/)
  assert.equal(partial.checkResults[1].index, 2)
  assert.equal(partial.checkResults[1].criterion, undefined)

  const empty = reviewResultView({verdict: 'PASS', summary: '空结果', issues: [], checkResults: []}, {policy})
  assert.equal(empty.hasCheckResults, true)
  assert.equal(empty.checkResults.length, 0)
  assert.equal(empty.missingChecks.length, 2)
  assert.match(empty.message, /未返回逐项检查结果/)
  assert.match(empty.message, /按未核验列出/)

  const noPolicy = reviewResultView({verdict: 'PASS', summary: '旧目录', issues: [], checkResults: [{index: 0, status: 'PASS', evidence: 'ok', action: ''}]})
  assert.equal(noPolicy.hasCheckResults, true)
  assert.equal(noPolicy.checkResults[0].criterion, undefined)
  assert.match(noPolicy.message, /未配置评审策略/)

  const malformed = reviewResultView({verdict: 'PASS', summary: '坏结果', issues: [], checkResults: 'bad'}, {policy})
  assert.equal(malformed.legacy, true)
  assert.match(malformed.message, /历史评审未提供逐项检查结果/)
  const mixed = reviewResultView({verdict: 'PASS', summary: '坏条目', issues: [], checkResults: [null, 'x']}, {policy})
  assert.equal(mixed.invalidCheckCount, 2)
  assert.equal(mixed.missingChecks.length, 2)
})
