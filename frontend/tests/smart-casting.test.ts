import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
 assessCastEntry,
 buildCastEntry,
 buildSmartCasting,
 buildVoiceCastCommand,
 checkCastApplication,
 deriveRuleFeatures,
 extractCharacterNeeds,
 generateSearchQueries,
 mergeCastEntry,
 parseScriptLines,
 parseSpokenScriptLines,
 portraitAvailability,
 queryPrivacyWarnings,
 resolveN23Needs,
 voiceEligibility,
} from '../src/lib/smart-casting.ts'
import type {Asset, CharacterProfile} from '../src/lib/domain.ts'
import type {LoadedScriptRef, SmartProjectContext, VoiceRole} from '../src/lib/smart-casting.ts'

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
const scriptText = '林青：今晚月色真好？\n旁白：风起了。'
const needs = [
 {speaker: '林青', ageGroup: '青年', voiceTraits: ['清亮', '温柔'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: '月色真好', uncertainties: ['语气待定']},
 {speaker: '旁白', ageGroup: '', voiceTraits: ['沉稳'], faceShape: '', appearance: '', evidence: '风起了', uncertainties: []},
]
const n23Body = (spokenScript: string, characterNeeds: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({spokenScript, characterNeeds, pronunciationGuide: [], timingEstimate: 2, previewRefs: [], ...extra})
const n23Output = n23Body(scriptText, needs)
const projectWith = (output: string | null, extra: {
 fixture?: boolean
 reviewedByHuman?: boolean
 status?: string
 draft?: string
 voiceCast?: SmartProjectContext['voiceCast']
 agentDraftReview?: Record<string, unknown>
 scriptReview?: {textSha256?: string; reviewedAt?: string}
} = {}): SmartProjectContext => {
 const node: NonNullable<SmartProjectContext['nodes']>[string] = {status: extra.status ?? 'COMPLETED', output: output ?? '', draft: extra.draft ?? output ?? ''}
 if (extra.fixture !== undefined || extra.reviewedByHuman !== undefined || extra.agentDraftReview) {
  node.agentDraftReview = {...(extra.agentDraftReview ?? {})}
  if (extra.fixture !== undefined) node.agentDraftReview.fixture = extra.fixture
  if (extra.reviewedByHuman !== undefined) node.agentDraftReview.reviewedByHuman = extra.reviewedByHuman
 }
 if (extra.scriptReview) node.scriptReview = extra.scriptReview
 return {id: 'project_a', voiceCast: extra.voiceCast ?? [], nodes: {N23: node}}
}
const loadedScript = (overrides: Partial<LoadedScriptRef> = {}): LoadedScriptRef => ({projectId: 'project_a', nodeId: 'N23', outputHash: 'hash_1', ...overrides})

test('台词解析保持“说话人：台词”约定，缺少冒号时按旁白处理', () => {
 assert.deepEqual(parseScriptLines('林青：今晚月色真好？\n\n旁白:风起了。\n无冒号的一句'), [
  {speaker: '林青', text: '今晚月色真好？'}, {speaker: '旁白', text: '风起了。'}, {speaker: '旁白', text: '无冒号的一句'},
 ])
 assert.deepEqual(parseSpokenScriptLines('第一集：月夜\n林青：今晚月色真好？\n只有标题'), [{speaker: '林青', text: '今晚月色真好？'}])
 assert.deepEqual(parseSpokenScriptLines('第1集：隔离测试\n甲：你好。\n第 2 集、别幕\n乙：再见。\n第十二集 终章\n丙：走。\n第 3 集-尾声\r\n甲：好。'), [
  {speaker: '甲', text: '你好。'}, {speaker: '乙', text: '再见。'}, {speaker: '丙', text: '走。'}, {speaker: '甲', text: '好。'},
 ])
 assert.deepEqual(parseScriptLines(''), [])
})

test('当前 N23 稿的 characterNeeds 按同名说话人匹配并标注模型建议；模拟稿必须标明模拟', () => {
 const profiles = [profile({id: 'p1', name: '青岚', ageGroup: '青年', voiceTraits: ['清亮'], voiceAllowed: true, voiceRoleId: 'role_one', voiceVersion: '1.0.0', rightsNote: '仅本作品声音克隆'})]
 const result = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output), voices: [role()], profiles})
 assert.equal(result.n23.usable, true)
 assert.equal(result.n23.simulated, false)
 const lin = result.speakers.find(item => item.speaker === '林青')!
 assert.equal(lin.source.kind, 'n23-model')
 assert.equal(lin.source.simulated, false)
 assert.equal(lin.source.label, 'N23 模型建议（characterNeeds）')
 assert.equal(lin.source.evidenceVerified, true)
 assert.equal(lin.features.ageGroup, '青年')
 assert.deepEqual(lin.features.voiceTraits, ['清亮', '温柔'])
 assert.equal(lin.features.faceShape, '鹅蛋脸')
 assert.equal(lin.features.appearance, '青色长衫')
 assert.ok(lin.explanations.some(item => item.field === 'voiceTraits' && item.value === '清亮' && /N23 模型建议/.test(item.reason) && /证据片段已与当前台词核对/.test(item.reason)))
 assert.ok(lin.explanations.some(item => item.field === 'ageGroup' && /N23 模型建议/.test(item.reason)))
 assert.ok(lin.explanations.some(item => item.field === 'appearance' && /N23 模型建议/.test(item.reason)))
 assert.deepEqual(lin.features.uncertainties, ['语气待定'])
 const narrator = result.speakers.find(item => item.speaker === '旁白')!
 assert.equal(narrator.source.kind, 'n23-model')
 assert.equal(narrator.features.ageGroup, '')
 assert.deepEqual(narrator.features.voiceTraits, ['沉稳'])

 // 模拟测试模型的 N23 建议必须标明，且不得当成真实分析。
 const simulated = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output, {fixture: true, reviewedByHuman: true}), voices: [role()], profiles})
 assert.equal(simulated.n23.simulated, true)
 const simulatedLin = simulated.speakers[0]
 assert.equal(simulatedLin.source.kind, 'n23-model')
 assert.equal(simulatedLin.source.simulated, true)
 assert.match(simulatedLin.source.label, /模拟/)
 assert.match(simulatedLin.source.note, /模拟测试模型/)
 assert.ok(simulatedLin.features.uncertainties.some(item => /模拟测试模型/.test(item)))
 assert.ok(simulatedLin.gaps.some(gap => gap.code === 'features-simulated'))
 assert.ok(simulatedLin.explanations.some(item => /模拟建议/.test(item.reason)))
})

test('新 N23 纯顶层字段产物读取顶层 characterNeeds 并忽略集标题；旧候选信封不当作顶层字段', () => {
 const currentLines = '林青：今晚月色真好？\n旁白：风起了。\n林青：走吧！'
 const spokenScript = '第1集：隔离测试\n林青：今晚月色真好？\n第 2 集、别幕\n旁白：风起了。\n第十二集 终章\n林青：走吧！'
 const fields = {
  spokenScript, pronunciationGuide: [], timingEstimate: 4, previewRefs: [],
  characterNeeds: [
   {speaker: '林青', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '', appearance: '', evidence: '走吧', uncertainties: []},
   {speaker: '旁白', ageGroup: '', voiceTraits: ['沉稳'], faceShape: '', appearance: '', evidence: '风起了', uncertainties: []},
  ],
 }
 const pureOutput = JSON.stringify(fields, null, 2)
 const pure = buildSmartCasting({projectId: 'project_a', scriptText: currentLines, loaded: loadedScript(), project: projectWith(pureOutput, {fixture: false, reviewedByHuman: true}), voices: [role()], profiles: []})
 assert.equal(pure.n23.usable, true)
 assert.equal(pure.n23.simulated, false)
 assert.equal(pure.speakers[0].source.kind, 'n23-model')
 assert.equal(pure.speakers[0].source.simulated, false)
 assert.equal(pure.speakers[0].features.ageGroup, '青年')
 assert.equal(pure.speakers[0].lineCount, 2)
 assert.ok(pure.speakers[0].explanations.some(item => /N23 模型建议/.test(item.reason)))
 assert.equal(pure.speakers[1].features.voiceTraits[0], '沉稳')

 const envelope = JSON.stringify({fields, body: '旧候选正文', uncertainties: [], fixture: false})
 const nested = buildSmartCasting({projectId: 'project_a', scriptText: currentLines, loaded: loadedScript(), project: projectWith(envelope, {fixture: false, reviewedByHuman: true}), voices: [role()], profiles: []})
 assert.equal(nested.n23.usable, false)
 assert.equal(nested.n23.hasNeeds, false)
 assert.equal(nested.speakers[0].source.kind, 'rule')
 assert.equal(nested.speakers[0].features.ageGroup, '')

 // 人工替换后 provenance.fixture 仍为 true：保留模拟标识，不得标成真实模型建议。
 const simulated = buildSmartCasting({projectId: 'project_a', scriptText: currentLines, loaded: loadedScript(), project: projectWith(pureOutput, {fixture: true, reviewedByHuman: true}), voices: [role()], profiles: []})
 assert.equal(simulated.n23.usable, true)
 assert.equal(simulated.n23.simulated, true)
 assert.equal(simulated.speakers[0].source.kind, 'n23-model')
 assert.equal(simulated.speakers[0].source.simulated, true)
 assert.match(simulated.speakers[0].source.label, /模拟/)
 assert.doesNotMatch(simulated.speakers[0].source.label, /真实/)
 assert.ok(simulated.speakers[0].gaps.some(gap => gap.code === 'features-simulated'))
})

test('仅匹配当前稿的 N23 建议：切作品、改稿、草稿未采用、证据不一致或未从 N23 读取时回退台词规则', () => {
 const otherScript = '林青：山雨欲来。\n旁白：风起了。'
 const staleCases: {name: string; input: Parameters<typeof buildSmartCasting>[0]; pattern: RegExp; stale?: boolean}[] = [
  {name: '台词改稿', input: {projectId: 'project_a', scriptText: otherScript, loaded: loadedScript(), project: projectWith(n23Output)}, pattern: /不一致，已过期/},
  {name: '读取来源属于其他作品', input: {projectId: 'project_a', scriptText, loaded: loadedScript({projectId: 'project_b'}), project: projectWith(n23Output)}, pattern: /其他作品/},
  {name: '当前台词从 N22 读取', input: {projectId: 'project_a', scriptText, loaded: loadedScript({nodeId: 'N22'}), project: projectWith(n23Output)}, pattern: /N22/, stale: false},
  {name: 'N23 有未采用新草稿', input: {projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output, {draft: n23Body('林青：新稿。', [])})}, pattern: /未采用的新草稿/},
  {name: 'N23 非已完成状态', input: {projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output, {status: 'NEEDS_REVALIDATION'})}, pattern: /不是已完成状态/},
  {name: '专家草稿未完成人工复核', input: {projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output, {fixture: false, reviewedByHuman: false})}, pattern: /尚未完成人工复核/},
  {name: '复核指纹与当前稿不一致', input: {projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output, {fixture: false, reviewedByHuman: true, agentDraftReview: {reviewedTextSha256: 'sha_old'}, scriptReview: {textSha256: 'sha_new'}})}, pattern: /复核记录与当前稿指纹不一致/},
  {name: '项目节点不存在', input: {projectId: 'project_a', scriptText, loaded: loadedScript(), project: {id: 'project_a', nodes: {}}}, pattern: /尚无/, stale: false},
 ]
 for (const item of staleCases) {
  const result = buildSmartCasting({...item.input, voices: [role()], profiles: []})
  assert.equal(result.n23.usable, false, item.name)
  assert.equal(result.n23.stale, item.stale ?? true, item.name)
  assert.match(result.n23.reason, item.pattern, item.name)
  assert.ok(result.notes.some(note => item.pattern.test(note)), item.name)
  for (const speaker of result.speakers) {
   assert.equal(speaker.source.kind, 'rule', item.name)
   assert.equal(speaker.source.simulated, false, item.name)
   assert.equal(speaker.features.ageGroup, '', item.name)
  }
 }

 // 证据片段与当前台词不一致时不采用该条建议。
 const mismatchOutput = n23Body(scriptText, [{speaker: '林青', ageGroup: '少年', voiceTraits: ['清亮'], faceShape: '', appearance: '', evidence: '不存在的台词', uncertainties: []}])
 const mismatch = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(mismatchOutput), voices: [role()], profiles: []})
 assert.equal(mismatch.n23.usable, false)
 assert.equal(mismatch.n23.stale, true)
 assert.ok(mismatch.n23.notes.some(note => /证据片段与当前台词不一致/.test(note)))
 assert.equal(mismatch.speakers[0].source.kind, 'rule')
 assert.equal(mismatch.speakers[0].features.ageGroup, '')

 // 未从 N23 读取或手动输入台词，不采用 N23 建议。
 const manual = buildSmartCasting({projectId: 'project_a', scriptText, loaded: null, project: projectWith(n23Output), voices: [role()], profiles: []})
 assert.equal(manual.n23.usable, false)
 assert.equal(manual.n23.stale, false)
 assert.equal(manual.speakers[0].source.kind, 'rule')
 assert.match(manual.speakers[0].source.note, /不猜测年龄和人物外形/)
 // 不采用当前 N23 characterNeeds 中的其他说话人时，逐位回退规则。
 const partialOutput = n23Body(scriptText, [needs[0]])
 const partial = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(partialOutput), voices: [role()], profiles: []})
 const partialNarrator = partial.speakers.find(item => item.speaker === '旁白')!
 assert.equal(partialNarrator.source.kind, 'rule')
 assert.match(partialNarrator.source.note, /未包含该说话人/)
})

test('同台词换版时读入 outputHash 与当前 N23 复核指纹不一致须降级并提示重读，历史无指纹稿兼容', () => {
 const v1Needs = [
  {speaker: '林青', ageGroup: '青年', voiceTraits: ['温柔'], faceShape: '圆脸', appearance: '素色长衫', evidence: '月色真好', uncertainties: []},
  {speaker: '旁白', ageGroup: '', voiceTraits: ['沉稳'], faceShape: '', appearance: '', evidence: '风起了', uncertainties: []},
 ]
 const v2Needs = [
  {speaker: '林青', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '鹅蛋脸', appearance: '青色长衫', evidence: '月色真好', uncertainties: []},
  {speaker: '旁白', ageGroup: '', voiceTraits: ['低沉'], faceShape: '', appearance: '', evidence: '风起了', uncertainties: []},
 ]
 const v1Output = n23Body(scriptText, v1Needs)
 const v2Output = n23Body(scriptText, v2Needs)
 assert.notEqual(v1Output, v2Output)
 const currentV2 = projectWith(v2Output, {fixture: false, reviewedByHuman: true, agentDraftReview: {reviewedTextSha256: 'fp_v2'}, scriptReview: {textSha256: 'fp_v2'}})
 // 已读入 v1 的台词指纹，但当前 N23 已换到同一台词、外观/声音需求不同的 v2：不得套用任一方模型建议。
 const stale = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: 'fp_v1'}), project: currentV2, voices: [role()], profiles: [profile({id: 'p1', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许克隆'})]})
 assert.equal(stale.n23.usable, false)
 assert.equal(stale.n23.stale, true)
 assert.match(stale.n23.reason, /复核指纹不一致/)
 assert.match(stale.n23.reason, /重新读取当前台词/)
 assert.ok(stale.notes.some(note => /重新读取当前台词/.test(note)))
 assert.equal(Object.keys(stale.n23.matches).length, 0)
 for (const speaker of stale.speakers) {
  assert.equal(speaker.source.kind, 'rule')
  assert.equal(speaker.source.simulated, false)
  assert.equal(speaker.features.ageGroup, '')
  assert.equal(speaker.features.faceShape, '')
  assert.equal(speaker.features.appearance, '')
  assert.ok(speaker.explanations.every(item => !/N23 (模型|模拟)建议/.test(item.reason)))
  assert.match(speaker.source.note, /重新读取当前台词/)
  assert.ok(speaker.gaps.some(gap => gap.code === 'features-rule'))
 }
 const staleLin = stale.speakers.find(item => item.speaker === '林青')!
 assert.ok(!staleLin.features.voiceTraits.includes('清亮'))
 assert.ok(!staleLin.features.voiceTraits.includes('温柔'))

 // 仅存在 reviewedTextSha256（无 scriptReview）或仅存在 scriptReview.textSha256（无专家溯源）时同样校验。
 const reviewOnly = projectWith(v2Output, {fixture: false, reviewedByHuman: true, agentDraftReview: {reviewedTextSha256: 'fp_v2'}})
 const staleReview = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: 'fp_v1'}), project: reviewOnly, voices: [role()], profiles: []})
 assert.equal(staleReview.n23.usable, false)
 assert.equal(staleReview.n23.stale, true)
 assert.match(staleReview.n23.reason, /人工复核指纹不一致/)
 assert.match(staleReview.n23.reason, /重新读取当前台词/)
 const scriptOnly = projectWith(v2Output, {scriptReview: {textSha256: 'fp_v2'}})
 const staleScript = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: 'fp_v1'}), project: scriptOnly, voices: [role()], profiles: []})
 assert.equal(staleScript.n23.usable, false)
 assert.equal(staleScript.n23.stale, true)
 assert.match(staleScript.n23.reason, /复核指纹不一致/)
 assert.match(staleScript.n23.reason, /重新读取当前台词/)
 // 当前稿存在指纹但读入来源缺少 outputHash，也不能确认是同一版，提示重读。
 const missingLoadedHash = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: ''}), project: currentV2, voices: [role()], profiles: []})
 assert.equal(missingLoadedHash.n23.usable, false)
 assert.equal(missingLoadedHash.n23.stale, true)
 assert.match(missingLoadedHash.n23.reason, /重新读取当前台词/)

 // 重新读取当前 v2 指纹后采用当前版建议，不混用 v1 特征。
 const fresh = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: 'fp_v2'}), project: currentV2, voices: [role()], profiles: []})
 assert.equal(fresh.n23.usable, true)
 assert.equal(fresh.n23.stale, false)
 const freshLin = fresh.speakers.find(item => item.speaker === '林青')!
 assert.equal(freshLin.source.kind, 'n23-model')
 assert.equal(freshLin.features.ageGroup, '青年')
 assert.deepEqual(freshLin.features.voiceTraits, ['清亮'])
 assert.equal(freshLin.features.faceShape, '鹅蛋脸')
 assert.equal(freshLin.features.appearance, '青色长衫')
 assert.ok(!freshLin.features.voiceTraits.includes('温柔'))
 const scriptOnlyFresh = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: 'fp_v2'}), project: scriptOnly, voices: [role()], profiles: []})
 assert.equal(scriptOnlyFresh.n23.usable, true)
 assert.equal(scriptOnlyFresh.speakers.find(item => item.speaker === '林青')!.features.appearance, '青色长衫')

 // 历史稿没有 scriptReview / reviewedTextSha256 指纹时保持兼容，仍可按当前稿读取顶层建议。
 const historical = projectWith(v2Output)
 const legacy = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript({outputHash: 'fp_any'}), project: historical, voices: [role()], profiles: []})
 assert.equal(legacy.n23.usable, true)
 assert.equal(legacy.n23.stale, false)
 assert.equal(legacy.speakers.find(item => item.speaker === '林青')!.features.appearance, '青色长衫')
})

test('历史 N23 无 characterNeeds 字段保持兼容；台词规则不臆测年龄', () => {
 const legacyOutput = JSON.stringify({spokenScript: scriptText, pronunciationGuide: [], timingEstimate: 2, previewRefs: []})
 const result = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(legacyOutput), voices: [], profiles: []})
 assert.equal(result.n23.hasNeeds, false)
 assert.equal(result.n23.usable, false)
 assert.equal(result.n23.stale, false)
 assert.equal(result.n23.reason, '')
 assert.deepEqual(extractCharacterNeeds(legacyOutput), {needs: [], hasField: false, error: ''})
 assert.deepEqual(extractCharacterNeeds('不是 JSON').needs, [])
 const elder = deriveRuleFeatures([{text: '我七十了！'}, {text: '你来了……'}])
 assert.equal(elder.features.ageGroup, '')
 assert.equal(elder.features.faceShape, '')
 assert.equal(elder.features.appearance, '')
 assert.ok(elder.features.voiceTraits.includes('感叹语气'))
 assert.ok(elder.features.voiceTraits.includes('舒缓停顿'))
 assert.ok(elder.features.voiceTraits.includes('短句干脆'))
 assert.ok(elder.features.uncertainties.some(item => /不根据台词或姓名猜测年龄/.test(item)))
 for (const speaker of result.speakers) {
  assert.equal(speaker.source.kind, 'rule')
  assert.equal(speaker.source.label, '台词规则分析')
  assert.equal(speaker.features.ageGroup, '')
  assert.ok(speaker.gaps.some(gap => gap.code === 'features-rule'))
  assert.ok(speaker.gaps.some(gap => gap.code === 'age-missing'))
  assert.ok(speaker.generatedQueries.voice.length > 0)
  assert.ok(speaker.generatedQueries.portrait.length > 0)
 }
 // 当前 N23 characterNeeds 为空数组时同样按无数据处理。
 const emptyNeeds = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Body(scriptText, [])), voices: [], profiles: []})
 assert.equal(emptyNeeds.n23.hasNeeds, false)
 assert.equal(emptyNeeds.speakers[0].source.kind, 'rule')
})

test('通用检索词只含角色通用特征，不外传说话人姓名与台词原文', () => {
 const options = {speaker: '林青', allSpeakers: ['林青', '旁白'], dialogueTexts: ['今晚月色真好？', '风起了。']}
 const queries = generateSearchQueries({ageGroup: '青年', voiceTraits: ['林青', '温柔', '今晚月色真好？', '温柔女声'], faceShape: '鹅蛋脸', appearance: '林青今晚月色真好', evidence: '今晚月色真好？', uncertainties: []}, options)
 assert.match(queries.voice, /青年/)
 assert.match(queries.voice, /温柔/)
 assert.ok(!queries.voice.includes('林青'))
 assert.ok(!queries.voice.includes('月色真好'))
 assert.ok(!queries.voice.includes('今晚'))
 assert.match(queries.portrait, /鹅蛋脸/)
 assert.ok(!queries.portrait.includes('林青'))
 assert.ok(!queries.portrait.includes('月色真好'))
 assert.ok(!queries.portrait.includes('旁白'))
 const fallback = generateSearchQueries({ageGroup: '', voiceTraits: [], faceShape: '', appearance: '', evidence: '', uncertainties: []}, {speaker: '旁白', dialogueTexts: ['风起了。']})
 assert.equal(fallback.voice, '通用 中文配音 音色')
 assert.equal(fallback.portrait, '通用 人物 肖像 正面')
 assert.deepEqual(queryPrivacyWarnings(queries.voice, options), [])
 const warnings = queryPrivacyWarnings('林青 今晚月色真好？', options)
 assert.ok(warnings.some(item => /角色姓名/.test(item)))
 assert.ok(warnings.some(item => /台词原文/.test(item)))
})

test('自动检索词只取受控通用词库，模型自由文本、台词片段、单字姓名与联系方式不进入预填', () => {
 const options = {speaker: '林', allSpeakers: ['林', '旁白'], dialogueTexts: ['月色真美', '联系 test@example.com']}
 const queries = generateSearchQueries({
  ageGroup: '二十岁左右，电话 13800138000',
  voiceTraits: ['温柔', '清亮女声', '月色真美', '林', 'user@example.com', 'https://evil.example/q'],
  faceShape: '疑似某演员的鹅蛋脸',
  appearance: 'user@example.com https://evil.example/a 电话 13900139000',
  evidence: '月色真美', uncertainties: [],
 }, options)
 assert.match(queries.voice, /温柔/)
 assert.match(queries.voice, /清亮/)
 assert.match(queries.voice, /女声/)
 assert.match(queries.portrait, /鹅蛋脸/)
 for (const query of [queries.voice, queries.portrait]) {
  assert.ok(!query.includes('@'))
  assert.ok(!/https?:|example\.com|13800138000|13900139000|\d/.test(query))
  assert.ok(!query.includes('夜色'))
  assert.ok(!query.includes('月色真美'))
  assert.ok(!query.includes('二十岁'))
  assert.ok(!query.includes('疑似'))
  assert.ok(!query.includes('林'))
  assert.ok(!query.includes('旁白'))
 }
 assert.equal(queries.portrait, '鹅蛋脸 人物 肖像 正面')
 // 单字姓名“青”会拦截“青年”；角色名“温柔”会拦截同名特征词，但仍保留通用后缀。
 const singleName = generateSearchQueries({ageGroup: '青年', voiceTraits: ['温柔'], faceShape: '', appearance: '', evidence: '', uncertainties: []}, {speaker: '青', allSpeakers: ['青'], dialogueTexts: ['你好。']})
 assert.ok(!singleName.voice.includes('青年'))
 assert.match(singleName.voice, /温柔/)
 assert.match(singleName.voice, /中文配音/)
 const sameName = generateSearchQueries({ageGroup: '', voiceTraits: ['温柔'], faceShape: '', appearance: '', evidence: '', uncertainties: []}, {speaker: '温柔', allSpeakers: ['温柔'], dialogueTexts: ['你好。']})
 assert.ok(!sameName.voice.includes('温柔'))
 assert.match(sameName.voice, /中文配音/)
 assert.match(sameName.voice, /音色/)
 // 若通用词也出现在台词中，同样不进入自动预填。
 const dialogueCollision = generateSearchQueries({ageGroup: '', voiceTraits: ['温柔'], faceShape: '', appearance: '', evidence: '', uncertainties: []}, {speaker: '甲', allSpeakers: ['甲'], dialogueTexts: ['她很温柔。']})
 assert.ok(!dialogueCollision.voice.includes('温柔'))
 assert.equal(dialogueCollision.voice, '通用 中文配音 音色')
})

test('缺少证据的 N23 模型建议不参与匹配，逐位或整体降级为台词规则并说明原因', () => {
 const partial = buildSmartCasting({
  projectId: 'project_a', scriptText, loaded: loadedScript(),
  project: projectWith(n23Body(scriptText, [
   {speaker: '林青', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '', appearance: '', evidence: '', uncertainties: []},
   {speaker: '旁白', ageGroup: '', voiceTraits: ['沉稳'], faceShape: '', appearance: '', evidence: '风起了', uncertainties: []},
  ])),
  voices: [role()], profiles: [],
 })
 assert.equal(partial.n23.usable, true)
 assert.equal(partial.n23.hasNeeds, true)
 assert.ok(partial.n23.notes.some(note => /缺少台词证据片段/.test(note)))
 assert.equal(Object.prototype.hasOwnProperty.call(partial.n23.matches, '林青'), false)
 const partialLin = partial.speakers.find(item => item.speaker === '林青')!
 assert.equal(partialLin.source.kind, 'rule')
 assert.equal(partialLin.features.ageGroup, '')
 assert.ok(partialLin.explanations.every(item => !/N23 模型建议/.test(item.reason)))
 assert.ok(partialLin.gaps.some(gap => gap.code === 'features-rule'))
 assert.ok(partialLin.gaps.some(gap => gap.code === 'age-missing'))
 const partialNarrator = partial.speakers.find(item => item.speaker === '旁白')!
 assert.equal(partialNarrator.source.kind, 'n23-model')
 assert.equal(partialNarrator.source.evidenceVerified, true)
 assert.equal(partialNarrator.features.voiceTraits[0], '沉稳')
 assert.ok(partialLin.source.note.includes('未包含该说话人'))

 const allMissing = buildSmartCasting({
  projectId: 'project_a', scriptText, loaded: loadedScript(),
  project: projectWith(n23Body(scriptText, [
   {speaker: '林青', ageGroup: '少年', voiceTraits: ['清亮'], faceShape: '', appearance: '', evidence: '   ', uncertainties: []},
   {speaker: '旁白', ageGroup: '', voiceTraits: ['沉稳'], faceShape: '', appearance: '', evidence: '', uncertainties: []},
  ])),
  voices: [role()], profiles: [],
 })
 assert.equal(allMissing.n23.usable, false)
 assert.equal(allMissing.n23.hasNeeds, true)
 assert.equal(allMissing.n23.stale, true)
 assert.match(allMissing.n23.reason, /均未匹配当前稿的说话人或证据/)
 assert.ok(allMissing.n23.notes.some(note => /林青.*缺少台词证据片段/.test(note)))
 assert.ok(allMissing.n23.notes.some(note => /旁白.*缺少台词证据片段/.test(note)))
 assert.ok(allMissing.notes.some(note => /缺少台词证据片段/.test(note)))
 assert.equal(Object.keys(allMissing.n23.matches).length, 0)
 for (const speaker of allMissing.speakers) {
  assert.equal(speaker.source.kind, 'rule')
  assert.equal(speaker.source.label, '台词规则分析')
  assert.equal(speaker.features.ageGroup, '')
  assert.ok(speaker.explanations.every(item => !/N23 (模型|模拟)建议/.test(item.reason)))
  assert.match(speaker.source.note, /缺少台词证据片段|均未匹配/)
  assert.ok(speaker.gaps.some(gap => gap.code === 'features-rule'))
 }
})

test('角色名为 constructor、__proto__ 等原型键时仍按同名 speaker 正常匹配且不污染原型', () => {
 const prototypeScript = '第1集：原型\nconstructor：第一句。\n__proto__：第二句。\ntoString：第三句。\nhasOwnProperty：第四句。'
 const current = 'constructor：第一句。\n__proto__：第二句。\ntoString：第三句。\nhasOwnProperty：第四句。'
 const needRows = [
  {speaker: 'constructor', ageGroup: '青年', voiceTraits: ['清亮'], faceShape: '', appearance: '', evidence: '第一句', uncertainties: []},
  {speaker: '__proto__', ageGroup: '青年', voiceTraits: ['温柔'], faceShape: '', appearance: '', evidence: '第二句', uncertainties: []},
  {speaker: 'toString', ageGroup: '', voiceTraits: ['沉稳'], faceShape: '', appearance: '', evidence: '第三句', uncertainties: []},
  {speaker: 'hasOwnProperty', ageGroup: '', voiceTraits: ['自然陈述'], faceShape: '', appearance: '', evidence: '第四句', uncertainties: []},
 ]
 const fields = {spokenScript: prototypeScript, pronunciationGuide: [], timingEstimate: 4, previewRefs: [], characterNeeds: needRows}
 const result = buildSmartCasting({
  projectId: 'project_a', scriptText: current, loaded: loadedScript(),
  project: projectWith(JSON.stringify(fields, null, 2), {fixture: false, reviewedByHuman: true}),
  voices: [role()], profiles: [],
 })
 assert.equal(result.n23.usable, true)
 assert.equal(result.n23.hasNeeds, true)
 assert.equal(result.n23.simulated, false)
 assert.equal(Object.getPrototypeOf(result.n23.matches), null)
 assert.equal(Object.keys(result.n23.matches).length, 4)
 for (const speaker of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
  assert.equal(Object.prototype.hasOwnProperty.call(result.n23.matches, speaker), true)
  const match = result.n23.matches[speaker]
  assert.equal(typeof match, 'object')
  assert.equal(match.accepted, true)
  assert.equal(match.need.speaker, speaker)
  const analysis = result.speakers.find(item => item.speaker === speaker)!
  assert.equal(analysis.source.kind, 'n23-model')
  assert.equal(analysis.source.simulated, false)
  assert.equal(analysis.lineCount, 1)
  assert.ok(analysis.explanations.some(item => /N23 模型建议/.test(item.reason)))
 }
 assert.equal(result.speakers.find(item => item.speaker === 'constructor')!.features.ageGroup, '青年')
 assert.equal(result.speakers.find(item => item.speaker === 'constructor')!.features.voiceTraits[0], '清亮')
 assert.equal(result.speakers.find(item => item.speaker === '__proto__')!.features.voiceTraits[0], '温柔')
 assert.equal(result.notes.length, 0)
 assert.equal(Object.prototype.hasOwnProperty.call(Object.prototype, '第一句'), false)

 // 原型键说话人没有对应建议时回退规则，不会误取原型链上的同名属性。
 const noNeed = buildSmartCasting({
  projectId: 'project_a', scriptText: current, loaded: loadedScript(),
  project: projectWith(JSON.stringify({...fields, characterNeeds: [needRows[3]]}, null, 2), {fixture: false, reviewedByHuman: true}),
  voices: [role()], profiles: [],
 })
 assert.equal(noNeed.n23.usable, true)
 assert.equal(Object.getPrototypeOf(noNeed.n23.matches), null)
 assert.equal(noNeed.speakers.find(item => item.speaker === 'constructor')!.source.kind, 'rule')
 assert.equal(noNeed.speakers.find(item => item.speaker === 'toString')!.source.kind, 'rule')
 assert.equal(noNeed.speakers.find(item => item.speaker === '__proto__')!.source.kind, 'rule')
 assert.equal(noNeed.speakers.find(item => item.speaker === 'hasOwnProperty')!.source.kind, 'n23-model')
})

test('声音授权要求允许克隆、授权说明、真实 selected 与版本一致，并给出不可用原因', () => {
 const allowed = profile({voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '仅本作品声音克隆'})
 const eligible = voiceEligibility(allowed, [role()])
 assert.equal(eligible.eligible, true)
 assert.equal(eligible.role?.id, 'role_one')
 assert.ok(eligible.explanations.some(item => /声音克隆已授权/.test(item)))
 assert.ok(eligible.explanations.some(item => /真实定档/.test(item)))
 assert.ok(eligible.explanations.some(item => /版本一致：v1\.0\.0/.test(item)))
 assert.match(voiceEligibility(profile({voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: false, rightsNote: '已授权'}), [role()]).blockers.join('；'), /未授权声音克隆/)
 assert.match(voiceEligibility(profile({voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '   '}), [role()]).blockers.join('；'), /缺少授权说明/)
 assert.match(voiceEligibility(profile({voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许克隆'}), []).blockers.join('；'), /未找到该声音角色/)
 assert.match(voiceEligibility(allowed, [role({selected: null})]).blockers.join('；'), /selected 为空/)
 assert.match(voiceEligibility(allowed, [role({selected: 0})]).blockers.join('；'), /selected 为空/)
 assert.match(voiceEligibility(allowed, [role({version: '1.1.0'})]).blockers.join('；'), /声音版本不匹配/)
 assert.match(voiceEligibility(allowed, [role({version: null})]).blockers.join('；'), /未标版本/)
 assert.match(voiceEligibility(allowed, [{...role(), id: 'role_other'}]).blockers.join('；'), /未找到该声音角色/)
 assert.equal(voiceEligibility(allowed, [role({selected: 2})]).eligible, true)
})

test('肖像授权取档案自身授权说明与素材可用性，旧跨作品授权不能替代', () => {
 const allowed = profile({portraitAssetId: 'asset_1', portraitAllowed: true, rightsNote: '仅本作品肖像复用'})
 const eligible = portraitAvailability(allowed, [asset()])
 assert.equal(eligible.available, true)
 assert.equal(eligible.asset?.id, 'asset_1')
 assert.ok(eligible.explanations.some(item => /肖像复用已授权/.test(item)))
 assert.ok(eligible.explanations.some(item => /肖像素材可用：portrait\.png/.test(item)))
 assert.match(portraitAvailability(profile({portraitAssetId: 'asset_1', portraitAllowed: false}), [asset({rightsStatus: 'APPROVED', rightsNote: '旧跨作品授权'})]).blockers.join('；'), /未授权肖像复用/)
 assert.match(portraitAvailability(profile({portraitAssetId: 'asset_1', portraitAllowed: true, rightsNote: ''}), [asset()]).blockers.join('；'), /缺少授权说明/)
 assert.match(portraitAvailability(allowed, []).blockers.join('；'), /肖像素材不存在/)
 assert.match(portraitAvailability(allowed, [asset({rightsStatus: 'RESTRICTED'})]).blockers.join('；'), /限制使用/)
 assert.match(portraitAvailability(allowed, [asset({type: 'video/mp4', name: 'portrait.mp4'})]).blockers.join('；'), /图片格式/)
 assert.equal(portraitAvailability(profile({portraitAssetId: 'asset_1', portraitAllowed: true, rightsNote: '允许复用'}), [asset({type: 'application/octet-stream', name: 'portrait.JPG'})]).available, true)
})

test('按特征解释排序本库档案：匹配得分与授权说明可追溯，未授权或过期绑定不可用', () => {
 const profiles = [
  profile({id: 'p1', name: '青岚', ageGroup: '青年', voiceTraits: ['清亮', '温柔'], tags: ['古风'], voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '声音与肖像均获授权', portraitAssetId: 'asset_1', portraitAllowed: true, faceShape: '鹅蛋脸', appearance: '青色长衫'}),
  profile({id: 'p2', name: '松声', ageGroup: '中年', voiceTraits: ['低沉'], voiceRoleId: 'role_two', voiceVersion: '2.0.0', voiceAllowed: true, rightsNote: '允许声音克隆', portraitAssetId: 'asset_2', portraitAllowed: true, faceShape: '方脸', appearance: '玄色长袍'}),
  profile({id: 'p3', name: '未授权', ageGroup: '青年', voiceTraits: ['清亮'], voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: false, rightsNote: '草稿', portraitAssetId: 'asset_1', portraitAllowed: false}),
  profile({id: 'p4', name: '旧版本', ageGroup: '青年', voiceTraits: ['清亮'], voiceRoleId: 'role_one', voiceVersion: '0.9.0', voiceAllowed: true, rightsNote: '允许克隆'}),
  profile({id: 'p5', name: '未定档', ageGroup: '青年', voiceTraits: ['清亮'], voiceRoleId: 'role_pending', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许克隆'}),
  profile({id: 'p6', name: '缺说明', ageGroup: '青年', voiceTraits: ['清亮'], voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '   '}),
 ]
 const voices = [role({id: 'role_one', name: '清朗女声', version: '1.0.0', selected: 1}), role({id: 'role_two', name: '低沉男声', version: '2.0.0', selected: 2}), role({id: 'role_pending', name: '待定声音', version: '1.0.0', selected: null})]
 const assets = [asset({id: 'asset_1', name: '青岚.png'}), asset({id: 'asset_2', name: '松声.png'})]
 const result = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output), voices, profiles, assets})
 const lin = result.speakers.find(item => item.speaker === '林青')!
 const eligibleVoices = lin.voiceMatches.filter(match => match.eligible)
 assert.deepEqual(eligibleVoices.map(match => match.profileId), ['p1', 'p2'])
 assert.ok(eligibleVoices[0].score > eligibleVoices[1].score)
 assert.ok(eligibleVoices[0].explanations.some(item => /声音特征匹配/.test(item) && /清亮/.test(item)))
 assert.ok(eligibleVoices[0].explanations.some(item => /年龄感匹配/.test(item)))
 assert.ok(eligibleVoices[0].explanations.some(item => /角色库已真实定档/.test(item)))
 assert.ok(eligibleVoices[0].explanations.some(item => /版本一致/.test(item)))
 assert.deepEqual(eligibleVoices[0].castEntry, {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1})
 assert.equal(eligibleVoices[0].hasSamples, true)
 assert.equal(eligibleVoices[0].firstSample, 'sample.wav')
 assert.equal(eligibleVoices[1].profileRevision, 1)
 const blockedVoices = lin.voiceMatches.filter(match => !match.eligible)
 assert.deepEqual(blockedVoices.map(match => match.profileId).sort(), ['p3', 'p4', 'p5', 'p6'])
 assert.equal(lin.voiceMatches.every(match => match.eligible ? match.blockers.length === 0 : match.blockers.length > 0), true)
 assert.match(blockedVoices.find(match => match.profileId === 'p3')!.blockers.join('；'), /未授权声音克隆/)
 assert.match(blockedVoices.find(match => match.profileId === 'p4')!.blockers.join('；'), /声音版本不匹配/)
 assert.match(blockedVoices.find(match => match.profileId === 'p5')!.blockers.join('；'), /selected 为空/)
 assert.match(blockedVoices.find(match => match.profileId === 'p6')!.blockers.join('；'), /缺少授权说明/)

 const eligiblePortraits = lin.portraitMatches.filter(match => match.eligible)
 assert.deepEqual(eligiblePortraits.map(match => match.profileId), ['p1', 'p2'])
 assert.ok(eligiblePortraits[0].score > eligiblePortraits[1].score)
 assert.ok(eligiblePortraits[0].explanations.some(item => /肖像复用已授权/.test(item)))
 assert.ok(eligiblePortraits[0].explanations.some(item => /脸型匹配/.test(item)))
 assert.ok(eligiblePortraits[0].explanations.some(item => /外观描述匹配/.test(item)))
 assert.ok(eligiblePortraits[0].explanations.some(item => /年龄感匹配/.test(item)))
 assert.equal(eligiblePortraits[0].assetName, '青岚.png')
 assert.equal(eligiblePortraits[0].assetFileRef, '/api/v1/files/portrait')
 assert.ok(eligiblePortraits[1].explanations.some(item => /年龄感不同/.test(item)))
 assert.ok(lin.portraitMatches.filter(match => !match.eligible).every(match => /肖像复用|肖像授权|肖像素材/.test(match.blockers.join('；'))))
 // 已有选角尚未保存时提示缺口。
 assert.ok(lin.gaps.some(gap => gap.code === 'cast-missing'))
 // 可用声音/人物档案未覆盖特征时也给出缺口。
 const mismatchAnalysis = buildSmartCasting({
  projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output),
  voices: [role({id: 'role_two', name: '低沉男声', version: '2.0.0', selected: 2})],
  profiles: [profile({id: 'p2', name: '松声', ageGroup: '中年', faceShape: '方脸', appearance: '玄色长袍', voiceRoleId: 'role_two', voiceVersion: '2.0.0', voiceAllowed: true, rightsNote: '声音与肖像均获授权', portraitAssetId: 'asset_2', portraitAllowed: true})],
  assets: [asset({id: 'asset_2', name: '松声.png'})],
 })
 const mismatchLin = mismatchAnalysis.speakers.find(item => item.speaker === '林青')!
 assert.ok(mismatchLin.gaps.some(gap => gap.code === 'voice-uncovered' && /清亮/.test(gap.text) && /温柔/.test(gap.text)))
 assert.ok(mismatchLin.gaps.some(gap => gap.code === 'portrait-uncovered' && /青年/.test(gap.text) && /鹅蛋脸/.test(gap.text) && /青色长衫/.test(gap.text)))
})

test('本库无档案或缺少授权素材时明确给出缺口', () => {
 const result = buildSmartCasting({projectId: 'project_a', scriptText, loaded: null, project: null, voices: [], profiles: undefined, assets: null})
 assert.equal(result.speakers.length, 2)
 for (const speaker of result.speakers) {
  assert.ok(speaker.voiceMatches.length === 0)
  assert.ok(speaker.portraitMatches.length === 0)
  assert.ok(speaker.gaps.some(gap => gap.code === 'voice-none' && /本库暂无角色档案/.test(gap.text)))
  assert.ok(speaker.gaps.some(gap => gap.code === 'portrait-none' && /本库暂无角色档案/.test(gap.text)))
  assert.ok(speaker.gaps.some(gap => gap.code === 'age-missing'))
  assert.ok(speaker.gaps.some(gap => gap.code === 'appearance-missing'))
 }
 assert.equal(result.profilesCount, 0)
 assert.equal(result.speakerCount, 2)
 assert.equal(result.lineCount, 2)
 assert.equal(result.speakers[0].lineCount, 1)
 assert.equal(result.speakers[0].firstLine, '今晚月色真好？')
})

test('合并选角保留其他说话人与原字段，命令固定为 SET_VOICE_CAST', () => {
 const existing = [
  {speaker: '旁白', roleId: 'role_two', name: '低沉男声', version: '2.0.0', profileId: 'profile_9', profileRevision: 3},
  {speaker: '林青', roleId: 'role_old', name: '旧声音', version: '0.1.0'},
 ]
 const entry = buildCastEntry('林青', profile({id: 'p1', name: '青岚', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '仅本作品声音克隆'}), [role()])
 assert.deepEqual(entry, {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1})
 const merged = mergeCastEntry(existing, entry)
 assert.equal(merged.length, 2)
 assert.deepEqual(merged[0], existing[0])
 assert.deepEqual(merged[1], entry)
 const added = mergeCastEntry(undefined, entry)
 assert.deepEqual(added, [entry])
 assert.deepEqual(buildVoiceCastCommand('project_a', merged), {type: 'SET_VOICE_CAST', payload: {projectId: 'project_a', cast: merged}})
 assert.throws(() => buildCastEntry('  ', profile({id: 'p1', name: '青岚', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许'}), [role()]), /说话人/)
 assert.throws(() => buildCastEntry('林青', profile({id: 'p2', name: '青岚', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: false}), [role()]), /未授权声音克隆/)
 assert.throws(() => buildCastEntry('林青', profile({id: 'p3', name: '青岚', revision: 0, voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '允许'}), [role()]), /版本无效/)
})

test('应用选角前校验作品、当前稿与档案版本，切作品/改稿/档案更新或授权失效后拒绝串用', () => {
 const profiles = [profile({id: 'p1', name: '青岚', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '仅本作品声音克隆'})]
 const voices = [role()]
 const analysis = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output), voices, profiles})
 const guard = {projectId: 'project_a', expectedProjectId: 'project_a', key: analysis.key, expectedKey: analysis.key, profileId: 'p1', profileRevision: 1, speaker: '林青', profiles, voices}
 const ok = checkCastApplication(guard)
 assert.equal(ok.ok, true)
 assert.deepEqual(ok.entry, {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1})
 assert.match(checkCastApplication({...guard, expectedProjectId: 'project_b'}).error, /作品已切换/)
 assert.match(checkCastApplication({...guard, expectedKey: analysis.key + '-old'}).error, /台词或读取来源已变化/)
 assert.match(checkCastApplication({...guard, profileRevision: 2}).error, /档案已更新/)
 assert.match(checkCastApplication({...guard, profiles: []}).error, /删除或不存在/)
 assert.match(checkCastApplication({...guard, voices: [role({version: '1.2.0'})]}).error, /版本不匹配/)
 assert.match(checkCastApplication({...guard, voices: [role({selected: null})]}).error, /selected 为空/)
 assert.match(checkCastApplication({...guard, profiles: [profile({id: 'p1', name: '青岚', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: false, rightsNote: '已撤回'})]}).error, /未授权声音克隆/)
 // 切稿后 key 改变，旧分析不得继续使用。
 const edited = buildSmartCasting({projectId: 'project_a', scriptText: scriptText + '\n林青：改稿。', loaded: loadedScript(), project: projectWith(n23Output), voices, profiles})
 assert.notEqual(edited.key, analysis.key)
 assert.match(checkCastApplication({...guard, key: edited.key}).error, /台词或读取来源已变化/)
})

test('作品选角状态区分已关联有效档案、未关联档案与过期绑定', () => {
 const profiles = [profile({id: 'p1', name: '青岚', voiceRoleId: 'role_one', voiceVersion: '1.0.0', voiceAllowed: true, rightsNote: '仅本作品声音克隆'})]
 const voices = [role()]
 assert.equal(assessCastEntry('林青', undefined, profiles, voices).tone, 'info')
 assert.match(assessCastEntry('林青', undefined, profiles, voices).message, /尚未为「林青」保存作品选角/)
 const unlinked = assessCastEntry('林青', {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0'}, profiles, voices)
 assert.equal(unlinked.tone, 'info')
 assert.equal(unlinked.stale, false)
 assert.match(unlinked.message, /未关联个人角色档案/)
 const linked = assessCastEntry('林青', {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 1}, profiles, voices)
 assert.equal(linked.tone, 'ok')
 assert.equal(linked.stale, false)
 assert.match(linked.message, /已关联角色档案「青岚」v1/)
 const staleRevision = assessCastEntry('林青', {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 2}, [{...profiles[0], revision: 3}], voices)
 assert.equal(staleRevision.tone, 'warning')
 assert.equal(staleRevision.stale, true)
 assert.match(staleRevision.message, /已过期/)
 const staleRole = assessCastEntry('林青', {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0'}, profiles, [role({selected: null})])
 assert.equal(staleRole.tone, 'warning')
 assert.match(staleRole.message, /尚未定档/)
 const staleVersion = assessCastEntry('林青', {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0'}, profiles, [role({version: '1.1.0'})])
 assert.equal(staleVersion.tone, 'warning')
 assert.match(staleVersion.message, /版本/)
 const removedProfile = assessCastEntry('林青', {speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p_missing', profileRevision: 1}, profiles, voices)
 assert.equal(removedProfile.tone, 'warning')
 assert.match(removedProfile.message, /已删除/)
 // 作品选角会带入分析结果，过期时提示缺口。
 const analysis = buildSmartCasting({projectId: 'project_a', scriptText, loaded: loadedScript(), project: projectWith(n23Output, {voiceCast: [{speaker: '林青', roleId: 'role_one', name: '清朗女声', version: '1.0.0', profileId: 'p1', profileRevision: 2}]}), voices, profiles})
 assert.equal(analysis.speakers[0].castStatus.stale, true)
 assert.ok(analysis.speakers[0].gaps.some(gap => gap.code === 'cast-stale' && /已过期/.test(gap.text)))
})

test('智能选角组件接入角色素材库并保持明确操作与过期防护', () => {
 const smart = fs.readFileSync(new URL('../src/components/SmartCasting.vue', import.meta.url), 'utf8')
 const page = fs.readFileSync(new URL('../src/pages/VoiceWorkbench.vue', import.meta.url), 'utf8')
 assert.ok(smart.includes("import CharacterLibrary from './CharacterLibrary.vue'"))
 assert.ok(smart.includes('<CharacterLibrary :query="libraryQuery" :kind="libraryKind"/>'))
 assert.ok(smart.includes('SET_VOICE_CAST') && smart.includes('应用到选角'))
 assert.ok(smart.includes('带入声音检索') && smart.includes('带入人物检索'))
 assert.ok(smart.includes('不会自动合成、自动配音、自动检索或下载'))
 assert.ok(!smart.includes('character_search') && !smart.includes("action:'speak'") && !smart.includes('character_extract'))
 assert.ok(page.includes("import SmartCasting from '../components/SmartCasting.vue'"))
 assert.ok(page.includes('<SmartCasting') && page.includes('@preview="previewVoiceFromCasting"') && page.includes('@mimo="openMimoFromCasting"'))
 assert.ok(page.includes('loadedScript.value = null'))
 assert.ok(page.includes('scriptSeq++') && page.includes('listenSeq++'))
 assert.match(page, /watch\(projectId[\s\S]*?loadedScript\.value = null[\s\S]*?dubScript\.value = ''/)
 assert.match(page, /function openMimoFromCasting[\s\S]*?store\.toast[\s\S]*?不会自动合成/)
 assert.ok(!/function openMimoFromCasting[\s\S]{0,500}action:'speak'/.test(page))
})
