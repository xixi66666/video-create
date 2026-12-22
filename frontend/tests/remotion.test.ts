import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildRemotionPayload, defaultRemotionParams, newRemotionJobId,
  type RemotionTemplate,
} from '../src/lib/remotion.ts'

const template: RemotionTemplate = {
  id: 'data-card', name: '数据卡片', description: '数字动画', revision: '1.0.0', compositionId: 'DataCard',
  width: 1080, height: 1920, fps: 30, durationInFrames: 120, durationMs: 4000,
  params: [
    { key: 'title', label: '标题', type: 'text', required: true, default: '完播率提升', maxLength: 30 },
    { key: 'value', label: '数值', type: 'text', required: true, default: '38', maxLength: 12 },
    { key: 'ratio', label: '比例', type: 'number', required: false, default: 0.5, min: 0, max: 1 },
    { key: 'accent', label: '强调色', type: 'enum', required: true, default: 'indigo', options: ['indigo', 'amber'] },
    { key: 'bold', label: '加粗', type: 'boolean', required: false, default: true },
  ],
}

const context = { id: 'rem_00000000-0000-0000-0000-000000000000', projectId: 'p1', nodeId: 'N34' as const, expectedVersion: 7 }

test('模板默认值、任务编号与请求构造', () => {
  assert.match(newRemotionJobId(), /^rem_[0-9a-f-]{36}$/)
  const defaults = defaultRemotionParams(template)
  assert.deepEqual(defaults, { title: '完播率提升', value: '38', ratio: 0.5, accent: 'indigo', bold: true })
  const built = buildRemotionPayload(template, { ...defaults, title: '  新标题  ', accent: 'amber' }, context)
  assert.equal(built.ok, true)
  assert.equal(built.payload?.nodeId, 'N34')
  assert.equal(built.payload?.templateId, 'data-card')
  assert.equal(built.payload?.templateRevision, '1.0.0')
  assert.equal(built.payload?.params.title, '新标题')
  assert.equal(built.payload?.params.accent, 'amber')
  assert.equal(built.payload?.params.bold, true)
  assert.equal(built.payload?.expectedVersion, 7)
})

test('校验必填、长度、范围、枚举与阶段', () => {
  const blank = buildRemotionPayload(template, { ...defaultRemotionParams(template), title: '   ' }, context)
  assert.equal(blank.ok, false)
  assert.ok(blank.errors.some(e => e.includes('标题不能为空')))

  const long = buildRemotionPayload(template, { ...defaultRemotionParams(template), title: '长'.repeat(31) }, context)
  assert.equal(long.ok, false)
  assert.ok(long.errors.some(e => e.includes('不能超过')))

  const range = buildRemotionPayload(template, { ...defaultRemotionParams(template), ratio: 2 }, context)
  assert.equal(range.ok, false)
  assert.ok(range.errors.some(e => e.includes('不能大于')))

  const enumError = buildRemotionPayload(template, { ...defaultRemotionParams(template), accent: 'red' }, context)
  assert.equal(enumError.ok, false)
  assert.ok(enumError.errors.some(e => e.includes('不在可选范围')))

  const badStage = buildRemotionPayload(template, defaultRemotionParams(template), { ...context, nodeId: 'N27' as never })
  assert.equal(badStage.ok, false)
  assert.ok(badStage.errors.some(e => e.includes('N33')))

  const noTemplate = buildRemotionPayload(undefined, {}, context)
  assert.equal(noTemplate.ok, false)
})
