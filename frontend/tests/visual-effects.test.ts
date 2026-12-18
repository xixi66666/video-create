import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildFluxEffectRequest,
  buildTrackEffectRequest,
  normalizeSeed,
  parseRefToken,
  safeEffectFileRef,
  visualEffectStateNames,
} from '../src/lib/visual-effects.ts'

test('FLUX.2 Klein 请求只接受 1 至 4 张本作品引用与合法 seed', () => {
  const request = buildFluxEffectRequest({
    id: 'vfx_12345678', projectId: 'p1', prompt: ' 古风青年，深青长袍 ', view: 'THREE_QUARTER', seed: '42',
    references: [{ assetId: 'a1' }, { candidateId: 'c2' }],
  })
  assert.equal(request.kind, 'FLUX_KLEIN')
  assert.equal(request.prompt, '古风青年，深青长袍')
  assert.equal(request.seed, 42)
  assert.equal(request.view, 'THREE_QUARTER')
  assert.deepEqual(request.references, [{ assetId: 'a1' }, { candidateId: 'c2' }])
  assert.equal('batchId' in request, false)
  assert.throws(() => buildFluxEffectRequest({ id: 'vfx_12345678', projectId: 'p1', prompt: 'x', view: 'FRONT', seed: 1, references: [] }), /1 至 4/)
  assert.throws(() => buildFluxEffectRequest({ id: 'vfx_12345678', projectId: 'p1', prompt: '', view: 'FRONT', seed: 1, references: [{ assetId: 'a' }] }), /角色描述/)
  assert.throws(() => buildFluxEffectRequest({ id: 'vfx_12345678', projectId: 'p1', prompt: 'x', view: 'TOP', seed: 1, references: [{ assetId: 'a' }] }), /视图/)
  assert.throws(() => buildFluxEffectRequest({ id: 'vfx_12345678', projectId: 'p1', prompt: 'x', view: 'FRONT', seed: -1, references: [{ assetId: 'a' }] }), /随机种子/)
})

test('局部重绘请求校验框选/点选区域、目标、描述与强度', () => {
  const request = buildTrackEffectRequest({
    id: 'vfx_12345678', projectId: 'p1', source: { candidateId: 'v9' }, target: ' 红色杯子 ',
    prompt: '替换为青瓷茶杯，保持其余画面不变', region: { type: 'BOX', x: 10, y: 20, width: 100, height: 80 },
    seed: 7, batchId: 'batch_1', strength: 0.8,
  })
  assert.equal(request.kind, 'TRACK_REDRAW')
  assert.equal(request.target, '红色杯子')
  assert.deepEqual(request.region, { type: 'BOX', x: 10, y: 20, width: 100, height: 80 })
  assert.equal(request.strength, 0.8)
  assert.equal(request.batchId, 'batch_1')
  const point = buildTrackEffectRequest({
    id: 'vfx_12345678', projectId: 'p1', source: { assetId: 'v1' }, target: '人物', prompt: '改表情',
    region: { type: 'POINT', x: 50, y: 60 }, seed: 7,
  })
  assert.deepEqual(point.region, { type: 'POINT', x: 50, y: 60 })
  assert.equal(point.strength, 1)
  assert.throws(() => buildTrackEffectRequest({
    id: 'vfx_12345678', projectId: 'p1', source: { assetId: 'v1' }, target: '', prompt: 'x',
    region: { type: 'POINT', x: 1, y: 1 }, seed: 1,
  }), /跟踪目标/)
  assert.throws(() => buildTrackEffectRequest({
    id: 'vfx_12345678', projectId: 'p1', source: { assetId: 'v1' }, target: 'x', prompt: 'x',
    region: { type: 'BOX', x: 0, y: 0, width: 0, height: 10 }, seed: 1,
  }), /框选宽度/)
  assert.throws(() => buildTrackEffectRequest({
    id: 'vfx_12345678', projectId: 'p1', source: { assetId: 'v1' }, target: 'x', prompt: 'x',
    region: { type: 'POINT', x: 1, y: 1 }, seed: 1, strength: 11,
  }), /重绘强度/)
})

test('引用令牌、校验值与共享状态名保持受限', () => {
  assert.deepEqual(parseRefToken('asset:a1'), { assetId: 'a1' })
  assert.deepEqual(parseRefToken('candidate:c1'), { candidateId: 'c1' })
  assert.throws(() => parseRefToken('http://example.com/a.png'))
  assert.equal(normalizeSeed('9007199254740991'), 9007199254740991)
  assert.throws(() => normalizeSeed('9007199254740992'))
  assert.equal(safeEffectFileRef('/api/v1/files/abc-123'), true)
  assert.equal(safeEffectFileRef('/api/v1/files/../secret'), false)
  assert.equal(safeEffectFileRef('https://example.com/a.png'), false)
  assert.equal(visualEffectStateNames.UNKNOWN, '结果未知 · 等待对账')
})
