import test from 'node:test'
import assert from 'node:assert/strict'
import {buildCastingPlan, prepareCastingBatch} from '../src/lib/casting-plan.ts'
import {queryPrivacyWarnings} from '../src/lib/smart-casting.ts'
import type {Asset, CharacterProfile} from '../src/lib/domain.ts'
import type {LoadedScriptRef, SmartCastingInput, SmartProjectContext, VoiceRole} from '../src/lib/smart-casting.ts'

const profile = (overrides: Partial<CharacterProfile> = {}): CharacterProfile => ({
  id: 'profile_1', revision: 1, name: '青岚', ageGroup: '', voiceTraits: [], faceShape: '', appearance: '', tags: [],
  voiceRoleId: '', voiceVersion: '', portraitAssetId: '', sourceUrl: '', rightsNote: '', voiceAllowed: false, portraitAllowed: false, ...overrides,
})
const role = (overrides: Partial<VoiceRole> = {}): VoiceRole => ({
  id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1, clips: [{start: 0, end: 3}], samples: [{file: 'sample.wav'}], ...overrides,
})
const asset = (overrides: Partial<Asset> = {}): Asset => ({
  id: 'asset_1', name: 'portrait.png', type: 'image/png', size: 1024, source: '人工上传', fileRef: '/api/v1/files/portrait',
  projectId: 'project_a', createdAt: '2026-12-01T00:00:00.000Z', ...overrides,
})

const baseScript = '林青：今晚月色真好？\n旁白：风起了。'
const baseNeeds = [
  {speaker: '林青', ageGroup: '青年', voiceTraits: ['清亮', '温柔'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: '月色真好', uncertainties: []},
  {speaker: '旁白', ageGroup: '中年', voiceTraits: ['低沉'], faceShape: '方脸', appearance: '玄色长袍', evidence: '风起了', uncertainties: []},
]
const n23Body = (spokenScript: string, characterNeeds: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({
  spokenScript, characterNeeds, pronunciationGuide: [], timingEstimate: 4, previewRefs: [], ...extra,
})
interface ProjectOptions {
  voiceCast?: SmartProjectContext['voiceCast']
  output?: string
  draft?: string
  status?: string
  fixture?: boolean
  reviewedByHuman?: boolean
  scriptReview?: {textSha256?: string; reviewedAt?: string}
  agentDraftReview?: Record<string, unknown>
}
const n23Project = (script: string, needs: unknown, options: ProjectOptions = {}): SmartProjectContext => {
  const output = options.output ?? n23Body(script, needs)
  const node: NonNullable<SmartProjectContext['nodes']>[string] = {
    status: options.status ?? 'COMPLETED', output, draft: options.draft ?? output,
  }
  if (options.fixture !== undefined || options.reviewedByHuman !== undefined || options.agentDraftReview) {
    node.agentDraftReview = {
      ...(options.agentDraftReview ?? {}),
      ...(options.fixture !== undefined ? {fixture: options.fixture} : {}),
      ...(options.reviewedByHuman !== undefined ? {reviewedByHuman: options.reviewedByHuman} : {}),
    }
  }
  if (options.scriptReview) node.scriptReview = options.scriptReview
  return {id: 'project_a', voiceCast: options.voiceCast ?? [], nodes: {N23: node}}
}
const loadedRef = (overrides: Partial<LoadedScriptRef> = {}): LoadedScriptRef => ({
  projectId: 'project_a', nodeId: 'N23', outputHash: 'hash_1', ...overrides,
})

function recommendFixture(): SmartCastingInput {
  return {
    projectId: 'project_a',
    scriptText: baseScript,
    loaded: loadedRef(),
    project: n23Project(baseScript, baseNeeds),
    voices: [
      role({id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1}),
      role({id: 'role_two', name: '低沉男声', version: '2.0.0', selected: 2}),
    ],
    profiles: [
      profile({
        id: 'p1', name: '青岚', ageGroup: '青年', voiceTraits: ['清亮', '温柔'], faceShape: '鹅蛋脸', appearance: '青色长衫',
        voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '仅本作品声音克隆',
        portraitAssetId: 'asset_1', portraitAllowed: true,
      }),
      profile({
        id: 'p2', name: '松声', ageGroup: '中年', voiceTraits: ['低沉'], faceShape: '方脸', appearance: '玄色长袍',
        voiceRoleId: 'role_two', voiceVersion: '2.0.0', voiceAllowed: true, rightsNote: '允许声音与肖像复用',
        portraitAssetId: 'asset_2', portraitAllowed: true,
      }),
    ],
    assets: [asset({id: 'asset_1', name: '青岚.png'}), asset({id: 'asset_2', name: '松声.png'})],
  }
}

function singleSpeakerInput(overrides: {
  speaker?: string
  line?: string
  need?: Record<string, unknown>
  profiles?: CharacterProfile[]
  voices?: VoiceRole[]
  assets?: Asset[]
  project?: SmartProjectContext
} = {}): SmartCastingInput {
  const speaker = overrides.speaker ?? '林青'
  const line = overrides.line ?? '今晚月色真好？'
  const script = `${speaker}：${line}`
  const need = overrides.need ?? {speaker, ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: line.replace(/[？?。！!]/g, ''), uncertainties: []}
  return {
    projectId: 'project_a', scriptText: script,
    loaded: loadedRef(), project: overrides.project ?? n23Project(script, [need]),
    voices: overrides.voices ?? [role({id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1})],
    profiles: overrides.profiles ?? [profile({
      id: 'p1', name: '青岚', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫',
      voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '仅本作品声音克隆',
      portraitAssetId: 'asset_1', portraitAllowed: true,
    })],
    assets: overrides.assets ?? [asset({id: 'asset_1', name: '青岚.png'})],
  }
}

function ruleHighScoreInput(options: {project?: SmartProjectContext | null; loaded?: LoadedScriptRef | null; script?: string} = {}): SmartCastingInput {
  const script = options.script ?? '林青：今晚月色真好？'
  const input: SmartCastingInput = {
    projectId: 'project_a', scriptText: script,
    loaded: options.loaded === undefined ? null : options.loaded,
    voices: [role({id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1})],
    profiles: [profile({
      id: 'p_rule', name: '规则高分档案', ageGroup: '', voiceTraits: ['疑问语气'], faceShape: '', appearance: '', tags: [],
      voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许声音克隆',
      portraitAssetId: '', portraitAllowed: false,
    })],
    assets: [],
  }
  if (options.project !== undefined) input.project = options.project
  return input
}

test('空库按缺口返回缺失行与通用脱敏检索词，key 稳定且不含明文', () => {
  const input: SmartCastingInput = {
    projectId: 'project_a', scriptText: baseScript, loaded: loadedRef(), project: n23Project(baseScript, baseNeeds),
    voices: [], profiles: [], assets: [],
  }
  const plan = buildCastingPlan(input)
  assert.equal(plan.rows.length, 2)
  for (const row of plan.rows) {
    assert.equal(row.status, 'missing')
    assert.equal(row.voice, null)
    assert.equal(row.portrait, null)
    assert.ok(row.reasons.length > 0)
    assert.ok(row.reasons.some(reason => /缺少/.test(reason)))
  }
  assert.equal(plan.searches.length, 4)
  const speakers = ['林青', '旁白']
  const dialogueTexts = ['今晚月色真好？', '风起了。']
  for (const search of plan.searches) {
    assert.ok(['voice', 'portrait'].includes(search.kind))
    assert.ok(search.query.length > 0)
    for (const name of speakers) assert.ok(!search.query.includes(name))
    for (const text of dialogueTexts) assert.ok(!search.query.includes(text))
    assert.ok(!/今晚|月色真好|风起了/.test(search.query))
    assert.deepEqual(queryPrivacyWarnings(search.query, {speaker: search.speaker, allSpeakers: speakers, dialogueTexts}), [])
  }
  assert.ok(plan.warnings.length > 0)
  assert.match(plan.key, /^cp_[0-9a-z]+$/)
  for (const plain of ['project_a', baseScript, '林青', '旁白', '今晚月色真好', '风起了']) {
    assert.ok(!plan.key.includes(plain), `key 不应包含明文 ${plain}`)
  }
  const again = buildCastingPlan(input)
  assert.equal(again.key, plan.key)
  assert.deepEqual(again.rows, plan.rows)
})

test('完整已复核需求且唯一最高分时给出声音与肖像推荐，并可按计划批量应用', () => {
  const input = recommendFixture()
  const plan = buildCastingPlan(input)
  assert.deepEqual(plan.warnings, [])
  assert.deepEqual(plan.searches, [])
  assert.equal(plan.rows.length, 2)
  assert.deepEqual(plan.rows.map(row => row.speaker), ['林青', '旁白'])
  assert.deepEqual(plan.rows.map(row => row.status), ['recommend', 'recommend'])
  assert.equal(plan.rows[0].voice?.profileId, 'p1')
  assert.equal(plan.rows[0].portrait?.profileId, 'p1')
  assert.equal(plan.rows[0].portrait?.assetId, 'asset_1')
  assert.equal(plan.rows[1].voice?.profileId, 'p2')
  assert.equal(plan.rows[1].portrait?.profileId, 'p2')
  assert.ok(plan.rows[0].reasons.some(reason => /推荐声音档案/.test(reason)))
  assert.ok(plan.rows[0].reasons.some(reason => /推荐肖像档案/.test(reason)))

  const prepared = prepareCastingBatch(input, plan.key, ['林青', '旁白'])
  assert.equal(prepared.ok, true)
  if (!prepared.ok) return
  assert.deepEqual(prepared.cast, [
    {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1},
    {speaker: '旁白', roleId: 'role_two', name: '低沉男声', version: '2.0.0', profileId: 'p2', profileRevision: 1},
  ])
})

test('保留有效旧选角与无关项，拒绝隐式替换、重复、未知名、空选择与过期计划', () => {
  const input = recommendFixture()
  const existingCast = [
    {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1},
    {speaker: '旧角色', roleId: 'role_extra', name: '旧版路人', version: '3.0.0'},
  ]
  input.project = n23Project(baseScript, baseNeeds, {voiceCast: existingCast.map(row => ({...row}))})
  const plan = buildCastingPlan(input)
  assert.equal(plan.rows[0].status, 'keep')
  assert.equal(plan.rows[0].voice?.profileId, 'p1')
  assert.equal(plan.rows[0].portrait?.profileId, 'p1')
  assert.ok(plan.rows[0].reasons.some(reason => /保留/.test(reason)))
  assert.equal(plan.rows[1].status, 'recommend')

  const prepared = prepareCastingBatch(input, plan.key, ['旁白'])
  assert.equal(prepared.ok, true)
  if (!prepared.ok) return
  assert.deepEqual(prepared.cast.slice(0, 2), existingCast)
  assert.deepEqual(prepared.cast[2], {speaker: '旁白', roleId: 'role_two', name: '低沉男声', version: '2.0.0', profileId: 'p2', profileRevision: 1})
  assert.deepEqual(input.project?.voiceCast, existingCast)

  const keepAttempt = prepareCastingBatch(input, plan.key, ['林青'])
  assert.equal(keepAttempt.ok, false)
  if (!keepAttempt.ok) assert.match(keepAttempt.error, /替换/)
  const duplicateSpeakers = prepareCastingBatch(input, plan.key, ['旁白', '旁白'])
  assert.equal(duplicateSpeakers.ok, false)
  if (!duplicateSpeakers.ok) assert.match(duplicateSpeakers.error, /重复/)
  const unknown = prepareCastingBatch(input, plan.key, ['路人甲'])
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.match(unknown.error, /不在|未知|无法/)
  const empty = prepareCastingBatch(input, plan.key, [])
  assert.equal(empty.ok, false)
  const staleKey = prepareCastingBatch(input, plan.key + '-old', ['旁白'])
  assert.equal(staleKey.ok, false)
  if (!staleKey.ok) assert.match(staleKey.error, /过期/)
})

test('旧选角过期、并列、低置信与模拟建议均需人工判断并拒绝批量应用', () => {
  const staleInput = recommendFixture()
  staleInput.project = n23Project(baseScript, baseNeeds, {
    voiceCast: [{speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 0}],
  })
  const stalePlan = buildCastingPlan(staleInput)
  assert.equal(stalePlan.rows[0].status, 'review')
  assert.ok(stalePlan.rows[0].reasons.some(reason => /过期/.test(reason)))
  const staleBatch = prepareCastingBatch(staleInput, stalePlan.key, ['林青'])
  assert.equal(staleBatch.ok, false)
  if (!staleBatch.ok) assert.match(staleBatch.error, /替换|人工/)

  const tieInput = singleSpeakerInput({
    profiles: [
      profile({id: 'p1', name: '青岚', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许', portraitAssetId: 'asset_1', portraitAllowed: true}),
      profile({id: 'p2', name: '同分档案', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', voiceRoleId: 'role_two', voiceVersion: '2.0.0', voiceAllowed: true, rightsNote: '允许', portraitAssetId: 'asset_2', portraitAllowed: true}),
    ],
    voices: [
      role({id: 'role_one', version: '1.0.0', selected: 1}),
      role({id: 'role_two', name: '并列男声', version: '2.0.0', selected: 2}),
    ],
    assets: [asset({id: 'asset_1'}), asset({id: 'asset_2', name: 'p2.png'})],
  })
  const tiePlan = buildCastingPlan(tieInput)
  assert.equal(tiePlan.rows[0].status, 'review')
  assert.ok(tiePlan.rows[0].reasons.some(reason => /并列/.test(reason)))
  assert.ok(tiePlan.searches.some(search => search.kind === 'voice'))
  assert.equal(prepareCastingBatch(tieInput, tiePlan.key, ['林青']).ok, false)

  const lowInput = singleSpeakerInput({
    profiles: [profile({
      id: 'p1', name: '低置信档案', ageGroup: '', voiceTraits: ['温柔'], faceShape: '', appearance: '', tags: ['清亮'],
      voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许',
      portraitAssetId: 'asset_1', portraitAllowed: true,
    })],
  })
  const lowPlan = buildCastingPlan(lowInput)
  assert.equal(lowPlan.rows[0].status, 'review')
  assert.ok(lowPlan.rows[0].reasons.some(reason => /低置信|置信不足/.test(reason)))
  assert.equal(lowPlan.rows[0].voice?.score, 5)
  assert.equal(prepareCastingBatch(lowInput, lowPlan.key, ['林青']).ok, false)

  const simulatedInput = recommendFixture()
  simulatedInput.project = n23Project(baseScript, baseNeeds, {fixture: true, reviewedByHuman: true})
  const simulatedPlan = buildCastingPlan(simulatedInput)
  assert.deepEqual(simulatedPlan.rows.map(row => row.status), ['review', 'review'])
  assert.ok(simulatedPlan.rows.every(row => row.reasons.some(reason => /模拟/.test(reason))))
  assert.ok(simulatedPlan.warnings.some(warning => /模拟/.test(warning)))
  assert.equal(prepareCastingBatch(simulatedInput, simulatedPlan.key, ['林青']).ok, false)
})

test('N23 建议过期或指纹不一致时按人工判断处理并给出警告', () => {
  const input = recommendFixture()
  input.loaded = loadedRef({outputHash: 'hash_old'})
  input.project = n23Project(baseScript, baseNeeds, {
    fixture: false, reviewedByHuman: true, scriptReview: {textSha256: 'hash_new'}, agentDraftReview: {reviewedTextSha256: 'hash_new'},
  })
  const plan = buildCastingPlan(input)
  assert.ok(plan.rows.every(row => row.status === 'review'))
  assert.ok(plan.rows.every(row => row.reasons.some(reason => /过期|不一致/.test(reason))))
  assert.ok(plan.warnings.some(warning => /不一致|过期/.test(warning)))
  assert.equal(prepareCastingBatch(input, plan.key, ['林青']).ok, false)
})

test('同音色冲突需人工判断，已有有效旧选角不被推荐覆盖', () => {
  const script = '甲：今晚月色真好？\n乙：风起了。'
  const needs = [
    {speaker: '甲', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: '月色真好', uncertainties: []},
    {speaker: '乙', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: '风起了', uncertainties: []},
  ]
  const input: SmartCastingInput = {
    projectId: 'project_a', scriptText: script, loaded: loadedRef(), project: n23Project(script, needs),
    voices: [role({id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1})],
    profiles: [profile({
      id: 'p1', name: '青岚', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫',
      voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许',
      portraitAssetId: 'asset_1', portraitAllowed: true,
    })],
    assets: [asset({id: 'asset_1', name: '青岚.png'})],
  }
  const plan = buildCastingPlan(input)
  assert.equal(plan.rows.length, 2)
  for (const row of plan.rows) {
    assert.equal(row.status, 'review')
    assert.ok(row.reasons.some(reason => /同音色/.test(reason)))
  }
  assert.equal(prepareCastingBatch(input, plan.key, ['甲']).ok, false)

  input.project = n23Project(script, needs, {
    voiceCast: [{speaker: '甲', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1}],
  })
  const occupied = buildCastingPlan(input)
  const jia = occupied.rows.find(row => row.speaker === '甲')!
  const yi = occupied.rows.find(row => row.speaker === '乙')!
  assert.equal(jia.status, 'keep')
  assert.equal(yi.status, 'review')
  assert.ok(yi.reasons.some(reason => /同音色/.test(reason)))
  assert.equal(prepareCastingBatch(input, occupied.key, ['乙']).ok, false)
})

test('授权被撤回或档案版本变化时计划/批量拒绝无权限应用', () => {
  const input = recommendFixture()
  const originalPlan = buildCastingPlan(input)
  const revoked = recommendFixture()
  const revokedProfile = revoked.profiles![0]
  revokedProfile.voiceAllowed = false
  revokedProfile.rightsNote = '授权已撤回'
  const revokedPlan = buildCastingPlan(revoked)
  assert.notEqual(revokedPlan.key, originalPlan.key)
  assert.equal(revokedPlan.rows[0].status, 'review')
  const rejected = prepareCastingBatch(revoked, revokedPlan.key, ['林青'])
  assert.equal(rejected.ok, false)
  if (!rejected.ok) assert.match(rejected.error, /人工|授权|不可用|缺少/)
  assert.equal(prepareCastingBatch(revoked, originalPlan.key, ['林青']).ok, false)

  const changed = recommendFixture()
  changed.profiles![0].revision = 2
  const changedBatch = prepareCastingBatch(changed, originalPlan.key, ['林青'])
  assert.equal(changedBatch.ok, false)
  if (!changedBatch.ok) assert.match(changedBatch.error, /过期/)
})

test('过期 N23、全局模拟、跨作品与无作品上下文时，台词规则高分也不能 recommend 或批量应用', () => {
  const script = '林青：今晚月色真好？'
  const staleInput = ruleHighScoreInput({
    loaded: loadedRef(),
    project: {
      id: 'project_a', voiceCast: [],
      nodes: {N23: {status: 'COMPLETED', output: n23Body(script, []), draft: n23Body(script, baseNeeds)}},
    },
  })
  const stalePlan = buildCastingPlan(staleInput)
  assert.equal(stalePlan.rows[0].voice?.score, 10)
  assert.equal(stalePlan.rows[0].voice?.profileId, 'p_rule')
  assert.equal(stalePlan.rows[0].portrait, null)
  assert.equal(stalePlan.rows[0].status, 'review')
  assert.ok(stalePlan.rows[0].reasons.some(reason => /过期|不一致/.test(reason)))
  const staleBatch = prepareCastingBatch(staleInput, stalePlan.key, ['林青'])
  assert.equal(staleBatch.ok, false)
  if (!staleBatch.ok) assert.match(staleBatch.error, /人工|过期/)

  const simulatedInput = ruleHighScoreInput({
    loaded: loadedRef(),
    project: n23Project(script, [], {fixture: true, reviewedByHuman: true}),
  })
  const simulatedPlan = buildCastingPlan(simulatedInput)
  assert.equal(simulatedPlan.rows[0].voice?.score, 10)
  assert.equal(simulatedPlan.rows[0].portrait, null)
  assert.equal(simulatedPlan.rows[0].status, 'review')
  assert.ok(simulatedPlan.rows[0].reasons.some(reason => /模拟/.test(reason)))
  assert.equal(prepareCastingBatch(simulatedInput, simulatedPlan.key, ['林青']).ok, false)

  const crossWorkInput = ruleHighScoreInput({
    loaded: null,
    project: {id: 'project_other', voiceCast: [], nodes: {}},
  })
  const crossWorkPlan = buildCastingPlan(crossWorkInput)
  assert.equal(crossWorkPlan.rows[0].voice?.score, 10)
  assert.equal(crossWorkPlan.rows[0].status, 'review')
  assert.ok(crossWorkPlan.rows[0].reasons.some(reason => /作品上下文|作品编号/.test(reason)))
  assert.equal(prepareCastingBatch(crossWorkInput, crossWorkPlan.key, ['林青']).ok, false)

  const noContextInput = ruleHighScoreInput({loaded: null, project: null})
  const noContextPlan = buildCastingPlan(noContextInput)
  assert.equal(noContextPlan.rows[0].voice?.score, 10)
  assert.equal(noContextPlan.rows[0].status, 'review')
  assert.ok(noContextPlan.rows[0].reasons.some(reason => /缺少作品上下文/.test(reason)))
  const noContextBatch = prepareCastingBatch(noContextInput, noContextPlan.key, ['林青'])
  assert.equal(noContextBatch.ok, false)
  if (!noContextBatch.ok) assert.match(noContextBatch.error, /上下文|作品/)
})

test('正常手填无 N23 的未过期脚本仍可推荐并批量应用', () => {
  const input = ruleHighScoreInput({loaded: null, project: {id: 'project_a', voiceCast: [], nodes: {}}})
  const plan = buildCastingPlan(input)
  assert.deepEqual(plan.warnings, [])
  assert.equal(plan.rows[0].status, 'recommend')
  assert.equal(plan.rows[0].voice?.profileId, 'p_rule')
  assert.equal(plan.rows[0].voice?.score, 10)
  assert.equal(plan.rows[0].portrait, null)
  assert.ok(plan.rows[0].reasons.some(reason => /推荐声音档案/.test(reason)))
  const prepared = prepareCastingBatch(input, plan.key, ['林青'])
  assert.equal(prepared.ok, true)
  if (!prepared.ok) return
  assert.deepEqual(prepared.cast, [
    {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p_rule', profileRevision: 1},
  ])
})

test('同库无关低分肖像不阻塞两位唯一授权高分声音的批量应用', () => {
  const script = '甲：可以吗？\n乙：今天的风真是太舒服了，我们马上出发吧！'
  const legacyCast = {speaker: '旧角色', roleId: 'role_legacy', name: '旧版旁白', version: '0.9.0'}
  const input: SmartCastingInput = {
    projectId: 'project_a', scriptText: script, loaded: null,
    project: {id: 'project_a', voiceCast: [legacyCast], nodes: {}},
    voices: [
      role({id: 'role_a', name: '清亮疑问女声', version: '1.0.0', selected: 1}),
      role({id: 'role_b', name: '沉稳感叹男声', version: '1.0.0', selected: 1}),
    ],
    profiles: [
      profile({
        id: 'p_a', name: '疑问短句角色', voiceTraits: ['疑问语气', '短句干脆'], voiceRoleId: 'role_a', voiceVersion: '1.0.0',
        voiceAllowed: true, rightsNote: '允许声音克隆', portraitAssetId: '', portraitAllowed: false,
      }),
      profile({
        id: 'p_b', name: '感叹长句角色', voiceTraits: ['感叹语气', '长句连贯'], voiceRoleId: 'role_b', voiceVersion: '1.0.0',
        voiceAllowed: true, rightsNote: '允许声音克隆', portraitAssetId: '', portraitAllowed: false,
      }),
      profile({
        id: 'p_unrelated', name: '无关低分肖像', ageGroup: '中年', voiceTraits: ['低沉'], faceShape: '方脸', appearance: '玄色长袍',
        voiceAllowed: false, rightsNote: '仅肖像授权', portraitAssetId: 'asset_unrelated', portraitAllowed: true,
      }),
    ],
    assets: [asset({id: 'asset_unrelated', name: '无关肖像.png'})],
  }
  const plan = buildCastingPlan(input)
  assert.deepEqual(plan.rows.map(row => row.speaker), ['甲', '乙'])
  assert.deepEqual(plan.rows.map(row => row.status), ['recommend', 'recommend'])
  assert.deepEqual(plan.rows.map(row => row.voice?.profileId), ['p_a', 'p_b'])
  assert.deepEqual(plan.rows.map(row => row.voice?.score), [20, 20])
  for (const row of plan.rows) {
    assert.equal(row.portrait, null)
    assert.ok(row.reasons.some(reason => /肖像/.test(reason) && /低置信|置信不足/.test(reason)))
    assert.ok(row.reasons.some(reason => /人工/.test(reason)))
    assert.ok(plan.searches.some(search => search.speaker === row.speaker && search.kind === 'portrait'))
  }
  const prepared = prepareCastingBatch(input, plan.key, ['甲', '乙'])
  assert.equal(prepared.ok, true)
  if (!prepared.ok) return
  assert.deepEqual(prepared.cast, [
    legacyCast,
    {speaker: '甲', roleId: 'role_a', name: '清亮疑问女声', version: '1.0.0', profileId: 'p_a', profileRevision: 1},
    {speaker: '乙', roleId: 'role_b', name: '沉稳感叹男声', version: '1.0.0', profileId: 'p_b', profileRevision: 1},
  ])
})

test('同分肖像不作确定建议，保留人工核对与检索缺口且不阻塞唯一声音批量应用', () => {
  const script = '林青：今晚月色真好？'
  const needs = [{speaker: '林青', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: '月色真好', uncertainties: []}]
  const input: SmartCastingInput = {
    projectId: 'project_a', scriptText: script, loaded: loadedRef(),
    project: n23Project(script, needs),
    voices: [role({id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1})],
    profiles: [
      profile({
        id: 'p_voice', name: '唯一声音角色', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '', appearance: '',
        voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许声音克隆',
        portraitAssetId: '', portraitAllowed: false,
      }),
      profile({
        id: 'p_portrait_a', name: '同分肖像甲', ageGroup: '青年', voiceTraits: ['温柔'], faceShape: '鹅蛋脸', appearance: '青色长衫',
        voiceAllowed: false, rightsNote: '仅肖像授权', portraitAssetId: 'asset_a', portraitAllowed: true,
      }),
      profile({
        id: 'p_portrait_b', name: '同分肖像乙', ageGroup: '青年', voiceTraits: ['温柔'], faceShape: '鹅蛋脸', appearance: '青色长衫',
        voiceAllowed: false, rightsNote: '仅肖像授权', portraitAssetId: 'asset_b', portraitAllowed: true,
      }),
    ],
    assets: [asset({id: 'asset_a', name: '甲.png'}), asset({id: 'asset_b', name: '乙.png'})],
  }
  const plan = buildCastingPlan(input)
  const row = plan.rows[0]
  assert.equal(row.status, 'recommend')
  assert.equal(row.voice?.profileId, 'p_voice')
  assert.equal(row.voice?.score, 30)
  assert.equal(row.portrait, null)
  assert.ok(row.reasons.some(reason => /肖像/.test(reason) && /并列/.test(reason)))
  assert.ok(row.reasons.some(reason => /人工/.test(reason)))
  assert.ok(plan.searches.some(search => search.speaker === '林青' && search.kind === 'portrait'))
  const prepared = prepareCastingBatch(input, plan.key, ['林青'])
  assert.equal(prepared.ok, true)
  if (!prepared.ok) return
  assert.deepEqual(prepared.cast, [
    {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p_voice', profileRevision: 1},
  ])
})

test('过期或模拟全局风险下仍保留有效旧选角，不自动替换', () => {
  const validCast = {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1}
  const variants: [string, SmartProjectContext][] = [
    ['过期', n23Project(baseScript, baseNeeds, {draft: n23Body(baseScript, []), voiceCast: [validCast]})],
    ['模拟', n23Project(baseScript, baseNeeds, {fixture: true, reviewedByHuman: true, voiceCast: [validCast]})],
  ]
  for (const [label, project] of variants) {
    const input = recommendFixture()
    input.project = project
    const plan = buildCastingPlan(input)
    const lin = plan.rows.find(row => row.speaker === '林青')!
    const narrator = plan.rows.find(row => row.speaker === '旁白')!
    assert.equal(lin.status, 'keep', label)
    assert.equal(lin.voice?.profileId, 'p1', label)
    assert.ok(lin.reasons.some(reason => /保留/.test(reason)), label)
    assert.equal(narrator.status, 'review', label)
    const keepAttempt = prepareCastingBatch(input, plan.key, ['林青'])
    assert.equal(keepAttempt.ok, false, label)
    if (!keepAttempt.ok) assert.match(keepAttempt.error, /替换/, label)
    assert.equal(prepareCastingBatch(input, plan.key, ['旁白']).ok, false, label)
  }
})

test('无关旧选角条目无效时标记警告并拒绝写回，不静默过滤丢失', () => {
  const validUnrelated = {speaker: '旧角色', roleId: 'role_extra', name: '旧版路人', version: '3.0.0'}
  const invalidVariants: [string, unknown][] = [
    ['null 条目', [validUnrelated, null]],
    ['缺少版本', [validUnrelated, {speaker: '无关旧角色', roleId: 'role_extra', name: '旧版路人'}]],
    ['非对象条目', [validUnrelated, '旧字符串']],
    ['非数组旧选角', {speaker: '旧角色'}],
  ]
  for (const [label, rawCast] of invalidVariants) {
    const input = recommendFixture()
    input.project = n23Project(baseScript, baseNeeds, {voiceCast: rawCast as SmartProjectContext['voiceCast']})
    const before = JSON.stringify(input.project.voiceCast)
    const plan = buildCastingPlan(input)
    assert.ok(plan.warnings.some(warning => /无效/.test(warning)), label)
    assert.ok(plan.rows.length > 0, label)
    assert.ok(plan.rows.every(row => row.status === 'review'), label)
    assert.ok(plan.rows.every(row => row.reasons.some(reason => /无效/.test(reason))), label)
    const prepared = prepareCastingBatch(input, plan.key, ['林青'])
    assert.equal(prepared.ok, false, label)
    if (!prepared.ok) assert.match(prepared.error, /无效|写回|修复/, label)
    assert.equal(JSON.stringify(input.project.voiceCast), before, label)
  }
})

test('key 随稿件、作品、版本、授权、候选或选角变化失效且不含明文', () => {
  const secretScript = '密语者：绝对不出现的内容。'
  const make = (): SmartCastingInput => ({
    projectId: 'project-secret-id',
    scriptText: secretScript,
    loaded: {projectId: 'project-secret-id', nodeId: 'N23', outputHash: 'hash-secret'},
    project: {
      id: 'project-secret-id',
      voiceCast: [{speaker: '密语者', roleId: 'role_one', name: '秘密声线', version: '1.0.0'}],
      nodes: {N23: {status: 'COMPLETED', output: '{}', draft: '{}'}},
    },
    voices: [role({id: 'role_one', name: '秘密声线', version: '1.0.0', selected: 1})],
    profiles: [profile({
      id: 'p_secret', name: '秘密档案', ageGroup: '青年', voiceTraits: ['清亮'], voiceRoleId: 'role_one', voiceVersion: '1.0.0',
      voiceAllowed: true, rightsNote: '仅限机密授权用途', portraitAssetId: 'asset_secret', portraitAllowed: true,
    })],
    assets: [asset({id: 'asset_secret', name: '秘密图片.png'})],
  })
  const base = make()
  const baseKey = buildCastingPlan(base).key
  assert.match(baseKey, /^cp_[0-9a-z]+$/)
  for (const plain of ['project-secret-id', '密语者', '绝对不出现', '秘密声线', '秘密档案', '机密授权用途', 'role_one', 'p_secret', 'asset_secret', 'hash-secret']) {
    assert.ok(!baseKey.includes(plain), `key 不应包含明文 ${plain}`)
  }
  assert.equal(buildCastingPlan(make()).key, baseKey)

  const variants: [string, (input: SmartCastingInput) => void][] = [
    ['稿件正文', input => { input.scriptText = '密语者：改稿内容。' }],
    ['读取来源', input => { input.loaded = {...input.loaded!, outputHash: 'hash-other'} }],
    ['作品编号', input => { input.projectId = 'project-other' }],
    ['作品节点', input => { input.project!.nodes!.N23!.draft = '{"changed":true}' }],
    ['档案版本', input => { input.profiles![0].revision = 2 }],
    ['声音授权', input => { input.profiles![0].voiceAllowed = false }],
    ['肖像授权', input => { input.profiles![0].portraitAllowed = false }],
    ['授权说明', input => { input.profiles![0].rightsNote = '授权说明已更新' }],
    ['角色版本', input => { input.voices![0].version = '1.0.1' }],
    ['角色定档', input => { input.voices![0].selected = 2 }],
    ['候选档案', input => { input.profiles = [] }],
    ['候选素材', input => { input.assets![0].rightsStatus = 'RESTRICTED' }],
    ['已有选角', input => { input.project!.voiceCast = [...(input.project!.voiceCast ?? []), {speaker: '新角色', roleId: 'role_two', name: '新声线', version: '1.0.0'}] }],
  ]
  for (const [label, mutate] of variants) {
    const changed = make()
    mutate(changed)
    const changedKey = buildCastingPlan(changed).key
    assert.notEqual(changedKey, baseKey, label)
    assert.ok(!changedKey.includes('密语者') && !changedKey.includes('absolute'), label)
  }
  const reordered = make()
  const sameKey = buildCastingPlan({
    assets: reordered.assets, profiles: reordered.profiles, voices: reordered.voices,
    project: reordered.project, loaded: reordered.loaded, scriptText: reordered.scriptText, projectId: reordered.projectId,
  }).key
  assert.equal(sameKey, baseKey)
})

test('原型键说话人可正常规划与批量应用，不污染原型；异常输入安全拒绝', () => {
  const speakers = ['constructor', '__proto__', 'toString', 'hasOwnProperty']
  const lines = ['第一句。', '第二句。', '第三句。', '第四句。']
  const traits = ['甲特质', '乙特质', '丙特质', '丁特质']
  const faces = ['甲脸型', '乙脸型', '丙脸型', '丁脸型']
  const script = speakers.map((speaker, index) => `${speaker}：${lines[index]}`).join('\n')
  const needs = speakers.map((speaker, index) => ({
    speaker, ageGroup: '', voiceTraits: [traits[index]], faceShape: faces[index], appearance: '', evidence: lines[index].replace(/。$/, ''), uncertainties: [],
  }))
  const input: SmartCastingInput = {
    projectId: 'project_a', scriptText: script, loaded: loadedRef(),
    project: n23Project(script, needs),
    voices: speakers.map((_, index) => role({id: `role_${'abcd'[index]}`, name: `声线${'甲乙丙丁'[index]}`, version: '1.0.0', selected: 1})),
    profiles: speakers.map((speaker, index) => profile({
      id: `profile_${'abcd'[index]}`, name: `角色${'甲乙丙丁'[index]}`, ageGroup: '', voiceTraits: [traits[index]], faceShape: faces[index], appearance: '',
      voiceRoleId: `role_${'abcd'[index]}`, voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许声音克隆',
      portraitAssetId: `asset_${'abcd'[index]}`, portraitAllowed: true,
    })),
    assets: speakers.map((_, index) => asset({id: `asset_${'abcd'[index]}`, name: `头像${'甲乙丙丁'[index]}.png`})),
  }
  const plan = buildCastingPlan(input)
  assert.deepEqual(plan.rows.map(row => row.speaker), speakers)
  assert.ok(plan.rows.every(row => row.status === 'recommend'))
  assert.deepEqual(plan.rows.map(row => row.voice?.profileId), speakers.map((_, index) => `profile_${'abcd'[index]}`))
  for (const search of plan.searches) {
    assert.ok(!search.query.includes('constructor') && !search.query.includes('prototype'))
  }
  assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, 'speaker'), false)
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
  const prepared = prepareCastingBatch(input, plan.key, ['constructor', '__proto__', 'toString', 'hasOwnProperty'])
  assert.equal(prepared.ok, true)
  if (!prepared.ok) return
  assert.deepEqual(prepared.cast.map(entry => entry.speaker), speakers)
  assert.deepEqual(prepared.cast.map(entry => entry.roleId), ['role_a', 'role_b', 'role_c', 'role_d'])

  const invalid = buildCastingPlan(null as unknown as SmartCastingInput)
  assert.deepEqual(invalid.rows, [])
  assert.ok(invalid.warnings.length > 0)
  assert.match(invalid.key, /^cp_[0-9a-z]+$/)
  const invalidArray = buildCastingPlan([] as unknown as SmartCastingInput)
  assert.deepEqual(invalidArray.rows, [])
  assert.ok(invalidArray.warnings.length > 0)

  const throwing = {get projectId(): string { throw new Error('boom') }} as unknown as SmartCastingInput
  const caught = buildCastingPlan(throwing)
  assert.deepEqual(caught.rows, [])
  assert.ok(caught.warnings.some(warning => /boom/.test(warning)))
  assert.match(caught.key, /^cp_[0-9a-z]+$/)
  const caughtBatch = prepareCastingBatch(throwing, caught.key, ['甲'])
  assert.equal(caughtBatch.ok, false)

  const cyclic = recommendFixture() as SmartCastingInput & {self?: unknown}
  cyclic.self = cyclic
  const cyclicPlan = buildCastingPlan(cyclic)
  assert.equal(cyclicPlan.rows.length, 2)
  assert.match(cyclicPlan.key, /^cp_[0-9a-z]+$/)

  const valid = singleSpeakerInput()
  const validPlan = buildCastingPlan(valid)
  assert.equal(prepareCastingBatch(null as unknown as SmartCastingInput, validPlan.key, ['林青']).ok, false)
  assert.equal(prepareCastingBatch(valid, '', ['林青']).ok, false)
  assert.equal(prepareCastingBatch(valid, validPlan.key, null as unknown as string[]).ok, false)
  assert.equal(prepareCastingBatch(valid, validPlan.key, [123 as unknown as string]).ok, false)
  assert.equal(prepareCastingBatch(valid, validPlan.key, ['   ']).ok, false)
})
