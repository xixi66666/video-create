import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildVideoPostPayload, emptyVideoPostForm, newVideoPostJobId,
  type VideoPostPlan, type VideoPostReadiness, type VideoPostForm,
} from '../src/lib/video-post.ts'

const shaA = 'a'.repeat(64)
const shaB = 'b'.repeat(64)
const readiness: VideoPostReadiness = {
  ffmpeg: { name: 'FFmpeg', enabled: true, available: true, message: '可用' },
  ffprobe: { name: 'FFprobe', enabled: true, available: true, message: '可用' },
  video2x: { name: 'Video2X', enabled: true, available: true, message: '可用' },
  facefusion: { name: 'FaceFusion', enabled: true, available: true, message: '可用' },
  defaultFps: 24, maxOutputBytes: 50 * 1024 * 1024, maxConcurrent: 1,
  renderTimeoutSeconds: 1800, toolTimeoutSeconds: 900,
}
const plan: VideoPostPlan = {
  timeline: {
    sourceNode: 'N32', totalDurationMs: 4000, valid: true, errors: [],
    segments: [{
      placementId: 'p1', shotId: 'S01', title: '镜头一', assetId: 'v1', fileRef: '/api/v1/files/videofile',
      sha256: 'c'.repeat(64), targetStartMs: 0, targetEndMs: 4000, sourceInMs: 1000, sourceOutMs: 5000,
      measuredDurationMs: 6000, width: 384, height: 640, fps: 24, sourceHasAudio: true,
    }],
  },
  audioAssets: [
    { id: 'a1', name: 'MiMo 全轨', source: 'MiMo 配音 run/full.wav', type: 'audio/wav', sha256: shaA, size: 1000, durationMs: 2000, mimoHint: true },
    { id: 'a2', name: 'MiMo 第二句', source: 'MiMo 配音 run/line2.wav', type: 'audio/wav', sha256: shaB, size: 1000, durationMs: 3500, mimoHint: true },
    { id: 'raw', name: '现场录音', source: '人工上传', type: 'audio/wav', sha256: 'd'.repeat(64), size: 1000, durationMs: 1000, mimoHint: false },
  ],
  defaults: { orientation: 'PORTRAIT', fps: 24, audioMode: 'MIMO' },
  workspaceVersion: 7,
}
const context = { id: 'vpost_00000000-0000-4000-8000-000000000001', projectId: 'project_1', expectedVersion: 7 }

function validForm(patch: Partial<VideoPostForm> = {}): VideoPostForm {
  return {
    ...emptyVideoPostForm(), motionConfirmed: true, audioMode: 'MIMO',
    tracks: [{ assetId: 'a1', targetStartMs: 1000 }], ...patch,
  }
}

test('silent mode requires explicit reason and produces distinct audio mode', () => {
  const missing = buildVideoPostPayload(validForm({ audioMode: 'SILENT', tracks: [], silentReason: '  ' }), plan, readiness, context)
  assert.equal(missing.ok, false)
  assert.match(missing.errors.join('|'), /零对白.*原因/)
  const built = buildVideoPostPayload(validForm({ audioMode: 'SILENT', tracks: [], silentReason: '全片无对白' }), plan, readiness, context)
  assert.equal(built.ok, true)
  assert.deepEqual(built.payload?.audio, { mode: 'SILENT', silentReason: '全片无对白', tracks: [] })
  assert.equal(built.payload?.fps, 24)
})

test('motion confirmation, orientation, MiMo asset hash and duration are enforced', () => {
  const unconfirmed = buildVideoPostPayload(validForm({ motionConfirmed: false }), plan, readiness, context)
  assert.equal(unconfirmed.ok, false)
  assert.match(unconfirmed.errors.join('|'), /可见运动/)
  const built = buildVideoPostPayload(validForm({ orientation: 'LANDSCAPE', rife: true }), plan, readiness, context)
  assert.equal(built.ok, true)
  assert.equal(built.payload?.orientation, 'LANDSCAPE')
  assert.equal(built.payload?.fps, 48)
  assert.deepEqual(built.payload?.audio.tracks, [{ assetId: 'a1', sha256: shaA, targetStartMs: 1000 }])
  const raw = buildVideoPostPayload(validForm({ tracks: [{ assetId: 'raw', targetStartMs: 0 }] }), plan, readiness, context)
  assert.equal(raw.ok, false)
  assert.match(raw.errors.join('|'), /MiMo/)
})

test('multi-sentence MiMo tracks use millisecond placement and reject cutting dialogue', () => {
  const built = buildVideoPostPayload(validForm({ tracks: [{ assetId: 'a1', targetStartMs: 0 }, { assetId: 'a2', targetStartMs: 500 }] }), plan, readiness, context)
  assert.equal(built.ok, true)
  assert.equal(built.payload?.audio.tracks.length, 2)
  assert.equal(built.payload?.audio.tracks[1].targetStartMs, 500)
  const overrun = buildVideoPostPayload(validForm({ tracks: [{ assetId: 'a1', targetStartMs: 2005 }] }), plan, readiness, context)
  assert.equal(overrun.ok, false)
  assert.match(overrun.errors.join('|'), /裁掉台词/)
  const badMs = buildVideoPostPayload(validForm({ tracks: [{ assetId: 'a1', targetStartMs: -1 }] }), plan, readiness, context)
  assert.equal(badMs.ok, false)
  assert.match(badMs.errors.join('|'), /非负整数/)
})

test('optional tools must be available and FaceFusion restricted to single reviewed clip with one audio at zero', () => {
  const feature = buildVideoPostPayload(validForm({ realesrgan: true }), plan, readiness, { ...context, expectedVersion: 7 })
  assert.equal(feature.ok, true)
  assert.equal(feature.payload?.enhance.realesrgan, true)
  const unavailable = { ...readiness, video2x: { ...readiness.video2x, available: false, message: '未找到 Video2X' } }
  const blocked = buildVideoPostPayload(validForm({ rife: true }), plan, unavailable, context)
  assert.equal(blocked.ok, false)
  assert.match(blocked.errors.join('|'), /未找到 Video2X/)
  const rifeNotWhitelisted: VideoPostReadiness = {
    ...readiness,
    video2x: {
      ...readiness.video2x, available: true,
      realesrgan: { available: true, modelOptions: ['realesrgan-plus'], selectedModel: 'realesrgan-plus', message: '可用' },
      rife: { available: false, modelOptions: [], message: '未配置 videoPost.video2x.rifeModels 白名单模型' },
    },
  }
  const noRifeModel = buildVideoPostPayload(validForm({ rife: true }), plan, rifeNotWhitelisted, context)
  assert.equal(noRifeModel.ok, false)
  assert.match(noRifeModel.errors.join('|'), /rifeModels.*白名单/)
  const faceOk = buildVideoPostPayload(validForm({ facefusion: true, facefusionConfirmed: true, tracks: [{ assetId: 'a1', targetStartMs: 0 }] }), plan, readiness, context)
  assert.equal(faceOk.ok, true)
  const noConfirm = buildVideoPostPayload(validForm({ facefusion: true, tracks: [{ assetId: 'a1', targetStartMs: 0 }] }), plan, readiness, context)
  assert.equal(noConfirm.ok, false)
  assert.match(noConfirm.errors.join('|'), /需确认/)
  const offset = buildVideoPostPayload(validForm({ facefusion: true, facefusionConfirmed: true, tracks: [{ assetId: 'a1', targetStartMs: 100 }] }), plan, readiness, context)
  assert.equal(offset.ok, false)
  const twoSegments: VideoPostPlan = {
    ...plan,
    timeline: {
      ...plan.timeline, totalDurationMs: 6000,
      segments: [plan.timeline.segments[0], { ...plan.timeline.segments[0], placementId: 'p2', targetStartMs: 4000, targetEndMs: 6000, sourceInMs: 0, sourceOutMs: 2000 }],
    },
  }
  const multi = buildVideoPostPayload(validForm({ facefusion: true, facefusionConfirmed: true, tracks: [{ assetId: 'a1', targetStartMs: 0 }] }), twoSegments, readiness, context)
  assert.equal(multi.ok, false)
  assert.match(multi.errors.join('|'), /单片段/)
})

test('invalid timeline blocks submission and job ids match backend contract', () => {
  const invalid: VideoPostPlan = { ...plan, timeline: { ...plan.timeline, valid: false, errors: ['时间线在 2000–4000ms 存在缺口'] } }
  const built = buildVideoPostPayload(validForm(), invalid, readiness, context)
  assert.equal(built.ok, false)
  assert.match(built.errors.join('|'), /缺口/)
  assert.match(newVideoPostJobId(), /^vpost_[a-f0-9-]{36}$/)
})
