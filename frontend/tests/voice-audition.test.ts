import test from 'node:test'
import assert from 'node:assert/strict'
import {
  auditionDownloadName,
  auditionDurationLabel,
  auditionHistoryAriaLabel,
  auditionNoteKey,
  buildAuditionHistory,
  collapseAuditionText,
  findNewSample,
  formatAuditionClock,
  formatAuditionTime,
  normalizeSamples,
  parseAuditionJob,
  projectLinkedVoiceId,
  resolveAuditionTarget,
  roleAuditionNotes,
  sampleDisplayLabel,
  sampleFiles,
} from '../src/lib/voice-audition.ts'

test('样本规范化兼容旧服务仅 file，过滤空值重复和无效时间',()=>{
  const samples = normalizeSamples([
    { file: 'new.wav', createdAt: '2026-12-19T10:20:00Z' },
    { file: 'old.wav' },
    { file: 'old.wav', createdAt: '2026-12-18T10:20:00Z' },
    { file: 'bad-time.wav', createdAt: '不是时间' },
    { file: '  spaced.wav  ', createdAt: '2026-12-17T10:20:00' },
    { file: '' },
    { file: 123 },
    null,
  ])
  assert.deepEqual(samples, [
    { file: 'new.wav', createdAt: '2026-12-19T10:20:00Z' },
    { file: 'old.wav' },
    { file: 'bad-time.wav' },
    { file: 'spaced.wav', createdAt: '2026-12-17T10:20:00' },
  ])
  assert.deepEqual(sampleFiles(samples), ['new.wav', 'old.wav', 'bad-time.wav', 'spaced.wav'])
  assert.deepEqual(normalizeSamples(undefined), [])
})

test('旧服务唯一新增差集才定位本次样本，不唯一不误播',()=>{
  assert.deepEqual(findNewSample(['a.wav'], [{file:'a.wav'},{file:'b.wav',createdAt:'2026-12-19T10:00:00Z'}]), {file:'b.wav',createdAt:'2026-12-19T10:00:00Z'})
  assert.equal(findNewSample(['a.wav'], [{file:'a.wav'}]), null)
  assert.equal(findNewSample(['a.wav'], [{file:'a.wav'},{file:'b.wav'},{file:'c.wav'}]), null)
  assert.deepEqual(findNewSample([], [{file:'b.wav'}]), {file:'b.wav'})
  assert.equal(findNewSample(['a.wav'], undefined), null)
})

test('resolveAuditionTarget 优先使用服务端 sampleFile，缺失时回退唯一差集',()=>{
  const samples = [{file:'a.wav'},{file:'b.wav',createdAt:'2026-12-19T10:00:00Z'},{file:'c.wav'}]
  const hinted = resolveAuditionTarget(' b.wav ', ['a.wav'], samples)
  assert.equal(hinted.file, 'b.wav')
  assert.equal(hinted.source, 'sampleFile')
  assert.equal(hinted.sample?.createdAt, '2026-12-19T10:00:00Z')
  const missingHint = resolveAuditionTarget('not-in-list.wav', ['a.wav'], samples)
  assert.equal(missingHint.file, 'not-in-list.wav')
  assert.equal(missingHint.sample, null)
  const diff = resolveAuditionTarget('', ['a.wav', 'c.wav'], samples)
  assert.equal(diff.file, 'b.wav')
  assert.equal(diff.source, 'diff')
  const ambiguous = resolveAuditionTarget(undefined, ['a.wav'], samples)
  assert.equal(ambiguous.file, '')
  assert.equal(ambiguous.ambiguous, true)
  const none = resolveAuditionTarget('   ', ['a.wav','b.wav','c.wav'], samples)
  assert.equal(none.file, '')
  assert.equal(none.ambiguous, false)
})

test('任务响应解析校验状态并读取可选 sampleFile',()=>{
  assert.deepEqual(parseAuditionJob({id:'job1',role:'r1',status:'done',message:'处理完成',sampleFile:'real.wav'}), {id:'job1',role:'r1',status:'done',message:'处理完成',sampleFile:'real.wav'})
  assert.deepEqual(parseAuditionJob({id:'job2',status:'running'}), {id:'job2',role:'',status:'running',message:'',sampleFile:''})
  assert.equal(parseAuditionJob({id:'',status:'done'}), null)
  assert.equal(parseAuditionJob({id:'job3',status:'unknown'}), null)
  assert.equal(parseAuditionJob(null), null)
})

test('历史保持服务端新到旧顺序，旧数据不编造时间或台词，新生成附带本次台词',()=>{
  const notes = {
    ['new.wav']: {text:'  夜色渐深，\n 渡口亮灯。 ', createdAt:'2026-12-19T10:20:00Z'},
  }
  const history = buildAuditionHistory([
    {file:'new.wav',createdAt:'2026-12-19T10:20:00Z'},
    {file:'old.wav'},
    {file:'old-time.wav',createdAt:'2026-12-18T08:00:00Z'},
  ], notes)
  assert.equal(history[0].file, 'new.wav')
  assert.equal(history[0].text, '夜色渐深， 渡口亮灯。')
  assert.equal(history[0].createdAt, '2026-12-19T10:20:00Z')
  assert.deepEqual(history[1], {file:'old.wav'})
  assert.equal(history[2].createdAt, '2026-12-18T08:00:00Z')
  assert.equal(history[2].text, undefined)
  const extra = buildAuditionHistory([
    {file:'listed.wav'},
  ], {
    older: {text:'旧生成'},
    ['listed.wav']: {text:'列表内'},
    latest: {text:'最新生成', createdAt:'2026-12-19T11:00:00Z'},
  })
  assert.deepEqual(extra.map(item=>item.file), ['latest','older','listed.wav'])
  assert.equal(extra[0].text, '最新生成')
  assert.equal(extra[2].text, '列表内')
  assert.deepEqual(buildAuditionHistory([{file:'old.wav'}], {'old.wav':{text:'同文件会话台词'}})[0], {file:'old.wav',text:'同文件会话台词'})
})

test('时间、时长、文本与下载名格式化不暴露随机文件名',()=>{
  assert.equal(formatAuditionTime('2026-12-19T10:30:00'), '2026-12-19 10:30')
  assert.match(formatAuditionTime('2026-12-19T10:30:00Z'), /^2026-12-19 \d{2}:\d{2}$/)
  assert.equal(formatAuditionTime(''), '')
  assert.equal(formatAuditionTime('invalid'), '')
  assert.equal(formatAuditionTime(null), '')
  assert.equal(formatAuditionClock(0), '0:00')
  assert.equal(formatAuditionClock(65.9), '1:05')
  assert.equal(formatAuditionClock(-1), '--:--')
  assert.equal(formatAuditionClock(Number.NaN), '--:--')
  assert.equal(formatAuditionClock(undefined), '--:--')
  assert.equal(collapseAuditionText('  a \n b\tc  '), 'a b c')
  assert.equal(collapseAuditionText(null), '')
  assert.equal(auditionDownloadName('古诗旁白'), '古诗旁白-试听.wav')
  assert.equal(auditionDownloadName(' 林/青:配音? ', '2026-12-19T10:30:00'), '林_青_配音_-试听-20261219-1030.wav')
  assert.equal(auditionDownloadName('', 'bad'), '配音角色-试听.wav')
  assert.equal(auditionDownloadName('abc', 'bad').includes('bad'), false)
})

test('样本显示名隐藏随机长十六进制文件名，保留具名样本',()=>{
  assert.equal(sampleDisplayLabel('春江花月夜.wav'), '春江花月夜.wav')
  assert.equal(sampleDisplayLabel('sample_one.wav', 2), 'sample_one.wav')
  assert.equal(sampleDisplayLabel('0123456789abcdef0123456789abcdef.wav', 0), '试听样本 1')
  assert.equal(sampleDisplayLabel('0123456789ABCDEF0123456789ABCDEF.wav'), '试听样本')
  assert.equal(sampleDisplayLabel(''), '试听样本')
  assert.equal(sampleDisplayLabel(null), '试听样本')
})

test('历史项可访问名带序号且旧数据不暗示时间',()=>{
  const oldItem = buildAuditionHistory([{file:'old.wav'}])[0]
  assert.equal(auditionHistoryAriaLabel(oldItem, 0), '试听 1：历史试听')
  assert.equal(auditionHistoryAriaLabel(oldItem, 3), '试听 4：历史试听')
  assert.equal(auditionHistoryAriaLabel(oldItem, 3).includes('时间'), false)
  const newItem = {file:'new.wav', text:'夜色渐深，\n渡口亮灯。', createdAt:'2026-12-19T10:30:00'}
  assert.equal(auditionHistoryAriaLabel(newItem, 1), '试听 2：夜色渐深， 渡口亮灯。，2026-12-19 10:30')
  assert.equal(auditionHistoryAriaLabel({file:'bad.wav', text:'台词', createdAt:'invalid'}, 0), '试听 1：台词')
  assert.notEqual(auditionHistoryAriaLabel(oldItem, 0), auditionHistoryAriaLabel(oldItem, 1))
})

test('实测时长格式化仅在有效时长时带标签',()=>{
  assert.equal(auditionDurationLabel(0), '')
  assert.equal(auditionDurationLabel(-1), '')
  assert.equal(auditionDurationLabel(Number.NaN), '')
  assert.equal(auditionDurationLabel(undefined), '')
  assert.equal(auditionDurationLabel(12.8), '时长 0:12')
  assert.equal(auditionDurationLabel(65.9), '时长 1:05')
})

test('作品链接仅绑定唯一版本匹配已定档声音时可自动选中',()=>{
  const voices = [
    {id:'voice_one', version:'1.0.0', selected:1},
    {id:'voice_two', version:'2.0.0', selected:1},
    {id:'voice_three', version:'3.0.0', selected:null},
  ]
  const cast = (roleId:string, version='2.0.0') => [{speaker:'旁白', roleId, version}]
  assert.equal(projectLinkedVoiceId(cast('voice_two'), voices), 'voice_two')
  assert.equal(projectLinkedVoiceId([{speaker:'旁白', roleId:'voice_two', version:'2.0.0'},{speaker:'少年', roleId:'voice_two', version:'2.0.0'}], voices), 'voice_two')
  assert.equal(projectLinkedVoiceId(cast('voice_one', '9.0.0'), voices), '')
  assert.equal(projectLinkedVoiceId(cast('voice_three', '3.0.0'), voices), '')
  assert.equal(projectLinkedVoiceId(cast('missing'), voices), '')
  assert.equal(projectLinkedVoiceId([{speaker:'旁白', roleId:'voice_one', version:'1.0.0'},{speaker:'少年', roleId:'voice_two', version:'2.0.0'}], voices), '')
  assert.equal(projectLinkedVoiceId([{speaker:'旁白', roleId:'voice_two', version:'2.0.0'},{speaker:'少年', roleId:'voice_two', version:'1.0.0'}], voices), '')
  assert.equal(projectLinkedVoiceId([], voices), '')
  assert.equal(projectLinkedVoiceId(undefined, voices), '')
  assert.equal(projectLinkedVoiceId(cast('voice_two'), []), '')
  assert.equal(projectLinkedVoiceId([{speaker:'旁白', roleId:'voice_two', version:''}], voices), '')
  assert.equal(projectLinkedVoiceId([{speaker:'旁白', roleId:'voice_two', version:'2.0.0'}], [{id:'voice_two', version:' 2.0.0 ', selected:1}]), 'voice_two')
})

test('会话台词按角色隔离存储键',()=>{
  const keyA = auditionNoteKey('role_a', 'same.wav')
  const keyB = auditionNoteKey('role_b', 'same.wav')
  assert.notEqual(keyA, keyB)
  const all = {
    [keyA]: {text:'A 的台词'},
    [keyB]: {text:'B 的台词'},
    other: {text:'无关'},
  }
  assert.deepEqual(roleAuditionNotes(all, 'role_a'), {'same.wav': {text:'A 的台词'}})
  assert.deepEqual(roleAuditionNotes(all, 'missing'), {})
  assert.deepEqual(roleAuditionNotes(null, 'role_a'), {})
})
