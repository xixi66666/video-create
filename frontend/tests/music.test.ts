import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MUSIC_MAX_DURATION, MUSIC_MAX_LYRICS, MUSIC_MAX_PROMPT, MUSIC_MIN_DURATION,
  MusicApiError, buildMusicAsset, buildMusicRequest, createEmptyMusicDraft, findExistingMusicAsset,
  formatMusicDuration, formatMusicSize, isActiveMusicJob, isDefinitiveMusicRejection, musicApi,
  musicAssetId, musicDownloadName, swapMusicDraft, validMusicFileRef, type MusicDraft, type MusicJob,
} from '../src/lib/music.ts'

const SHA = 'a'.repeat(64)

function job(overrides: Partial<MusicJob> = {}): MusicJob {
  return {
    id: 'job_abc123',
    projectId: 'project_real',
    prompt: '古风悬疑配乐',
    duration: 30,
    instrumental: true,
    status: 'SUCCEEDED',
    message: '生成完成',
    fileRef: '/api/v1/files/file_music_1',
    sha256: SHA,
    size: 204800,
    type: 'audio/mpeg',
    ...overrides,
  }
}

test('生成参数校验：规范文本、纯音乐空歌词与时长范围', () => {
  const built = buildMusicRequest({
    prompt: '  古风悬疑，竹笛与鼓点  ',
    lyrics: '  夜色落在旧桥上  ',
    instrumental: false,
    duration: 45,
  }, '  project_real  ')
  assert.equal(built.ok, true)
  if (!built.ok) return
  assert.deepEqual(built.payload, {
    projectId: 'project_real',
    prompt: '古风悬疑，竹笛与鼓点',
    lyrics: '夜色落在旧桥上',
    instrumental: false,
    duration: 45,
  })

  const instrumental = buildMusicRequest({
    prompt: '纯音乐配乐',
    lyrics: '即使传入也不提交',
    instrumental: true,
    duration: MUSIC_MIN_DURATION,
  }, 'project_real')
  assert.equal(instrumental.ok, true)
  if (instrumental.ok) assert.equal(instrumental.payload.lyrics, '')

  const maxed = buildMusicRequest({
    prompt: '风'.repeat(MUSIC_MAX_PROMPT),
    lyrics: '词'.repeat(MUSIC_MAX_LYRICS),
    instrumental: false,
    duration: MUSIC_MAX_DURATION,
  }, 'project_real')
  assert.equal(maxed.ok, true)

  const stringDuration = buildMusicRequest({
    prompt: '配乐', lyrics: '', instrumental: true, duration: '60',
  }, 'project_real')
  assert.equal(stringDuration.ok, true)
  if (stringDuration.ok) assert.equal(stringDuration.payload.duration, 60)
})

test('生成参数校验：拒绝缺失、超长、非整数和越界输入', () => {
  const cases: Array<[Parameters<typeof buildMusicRequest>, RegExp]> = [
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: 30}, '  '], /请先选择真实作品/],
    [[{prompt: '  ', lyrics: '', instrumental: true, duration: 30}, 'p'], /请填写风格提示/],
    [[{prompt: '风'.repeat(MUSIC_MAX_PROMPT + 1), lyrics: '', instrumental: true, duration: 30}, 'p'], /风格提示不能超过 1000/],
    [[{prompt: '配乐', lyrics: '   ', instrumental: false, duration: 30}, 'p'], /请填写歌词，或勾选纯音乐/],
    [[{prompt: '配乐', lyrics: '词'.repeat(MUSIC_MAX_LYRICS + 1), instrumental: false, duration: 30}, 'p'], /歌词不能超过 3000/],
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: 9}, 'p'], /10–180/],
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: 181}, 'p'], /10–180/],
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: 30.5}, 'p'], /10–180/],
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: ''}, 'p'], /10–180/],
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: Number.NaN}, 'p'], /10–180/],
    [[{prompt: '配乐', lyrics: '', instrumental: true, duration: 30}, ''], /请先选择真实作品/],
  ]
  for (const [args, pattern] of cases) {
    const result = buildMusicRequest(...args)
    assert.equal(result.ok, false)
    assert.ok(result.errors.some(error => pattern.test(error)), `${pattern} 应命中：${result.errors.join(' | ')}`)
  }
  const all = buildMusicRequest({prompt: '', lyrics: '', instrumental: false, duration: 5}, '')
  assert.equal(all.ok, false)
  assert.ok(all.errors.length >= 4)
})

test('操作分类：明确拒绝状态与未知受理状态区分', () => {
  for (const status of [400, 404, 409, 413, 422]) assert.equal(isDefinitiveMusicRejection(status), true, String(status))
  // 后端可能先创建任务记录再返回 503，必须按受理未知刷新历史，不能当成明确拒绝。
  for (const status of [0, 408, 429, 500, 502, 503, 504]) assert.equal(isDefinitiveMusicRejection(status), false, String(status))
})

test('页面内存草稿按作品隔离，纯音乐勾选保留歌词草稿', () => {
  const drafts = new Map<string, MusicDraft>()
  let current: MusicDraft = {...createEmptyMusicDraft(), prompt: '甲风格', lyrics: '甲作品歌词', instrumental: true, duration: 60}

  // 首次选择作品时保留已输入内容，并记为该作品草稿。
  current = swapMusicDraft(drafts, '', 'proj_a', current)
  assert.deepEqual(current, {prompt: '甲风格', lyrics: '甲作品歌词', instrumental: true, duration: 60})

  // 切到新作品得到独立空草稿，不携带上一作品的歌词。
  current = swapMusicDraft(drafts, 'proj_a', 'proj_b', current)
  assert.deepEqual(current, createEmptyMusicDraft())

  current = {...current, prompt: '乙风格', lyrics: '乙作品歌词', duration: 75}
  // 在乙作品输入后切回甲，甲草稿保持原样且恢复纯音乐勾选与歌词。
  current = swapMusicDraft(drafts, 'proj_b', 'proj_a', current)
  assert.deepEqual(current, {prompt: '甲风格', lyrics: '甲作品歌词', instrumental: true, duration: 60})
  current = swapMusicDraft(drafts, 'proj_a', 'proj_b', current)
  assert.deepEqual(current, {prompt: '乙风格', lyrics: '乙作品歌词', instrumental: false, duration: 75})

  // 切回未选择作品时保存并清空，再次选回仍恢复草稿。
  current = swapMusicDraft(drafts, 'proj_b', '', current)
  assert.deepEqual(current, createEmptyMusicDraft())
  current = swapMusicDraft(drafts, '', 'proj_b', current)
  assert.deepEqual(current, {prompt: '乙风格', lyrics: '乙作品歌词', instrumental: false, duration: 75})

  // 切到未访问过的新作品时从空草稿开始，仍不会带入旧作品歌词。
  current = swapMusicDraft(drafts, 'proj_b', 'proj_c', current)
  assert.deepEqual(current, createEmptyMusicDraft())

  // 纯音乐草稿中的歌词仍由请求构造器归一化为空串。
  const request = buildMusicRequest({
    prompt: '甲风格', lyrics: '甲作品歌词', instrumental: true, duration: 60,
  }, 'proj_a')
  assert.equal(request.ok, true)
  if (request.ok) assert.equal(request.payload.lyrics, '')
})

test('原件校验、素材绑定与去重只引用已入库原件', () => {
  assert.equal(validMusicFileRef('/api/v1/files/file_music_1'), true)
  assert.equal(validMusicFileRef('/api/v1/files/../secret'), false)
  assert.equal(validMusicFileRef('https://example.invalid/a.mp3'), false)
  assert.equal(validMusicFileRef(undefined), false)

  const first = job()
  assert.equal(isActiveMusicJob(first), false)
  assert.equal(isActiveMusicJob({status: 'PENDING'}), true)
  assert.equal(isActiveMusicJob({status: 'RUNNING'}), true)

  const asset = buildMusicAsset(first, 'project_real')
  assert.match(asset.id, /^[a-zA-Z0-9_-]{1,100}$/)
  assert.equal(asset.id, musicAssetId(first))
  assert.equal(asset.fileRef, first.fileRef)
  assert.equal(asset.sha256, SHA)
  assert.equal(asset.size, 204800)
  assert.equal(asset.type, 'audio/mpeg')
  assert.equal(asset.projectId, 'project_real')
  assert.equal(asset.name, musicDownloadName(first))
  assert.match(asset.name, /^音乐-古风悬疑配乐-job_abc123\.mp3$/)
  assert.match(asset.source, /ACE-Step 1\.5/)

  const other = job({id: 'job_other', prompt: 'a/b:c*?"<>|'})
  const download = musicDownloadName(other)
  assert.equal(download.endsWith('.mp3'), true)
  assert.equal(/[\\/:*?"<>|]/.test(download), false)

  assert.throws(() => buildMusicAsset(job({projectId: 'project_b'}), 'project_real'), /不属于当前作品/)
  assert.throws(() => buildMusicAsset(job({status: 'RUNNING'}), 'project_real'), /尚未成功完成/)
  assert.throws(() => buildMusicAsset(job({fileRef: 'javascript:alert(1)'}), 'project_real'), /原件引用无效/)
  assert.throws(() => buildMusicAsset(job({sha256: 'xyz'}), 'project_real'), /SHA-256/)
  assert.throws(() => buildMusicAsset(job({size: 0}), 'project_real'), /大小无效/)
  assert.throws(() => buildMusicAsset(job({type: 'audio/wav'}), 'project_real'), /不是 MP3/)

  const assets = [
    {id: 'asset_other', fileRef: '/api/v1/files/file_other', projectId: 'project_b'},
  ]
  assert.equal(findExistingMusicAsset(assets, first), undefined)
  // 原件 fileRef 在全库范围唯一，其他作品已登记时也识别为重复。
  const duplicateRef = [{id: 'asset_ref', fileRef: first.fileRef!, projectId: 'project_b'}]
  assert.equal(findExistingMusicAsset(duplicateRef, first)?.id, 'asset_ref')
  const duplicateId = [{id: musicAssetId(first), fileRef: '/api/v1/files/different', projectId: 'project_real'}]
  assert.equal(findExistingMusicAsset(duplicateId, first)?.id, musicAssetId(first))
  assert.equal(findExistingMusicAsset(duplicateId, job({fileRef: 'bad'})), undefined)
})

test('时长与大小格式化', () => {
  assert.equal(formatMusicDuration(30), '30 秒')
  assert.equal(formatMusicDuration(60), '1 分钟')
  assert.equal(formatMusicDuration(125), '2 分 5 秒')
  assert.equal(formatMusicSize(512), '512 B')
  assert.equal(formatMusicSize(2048), '2.0 KB')
  assert.equal(formatMusicSize(2 * 1024 * 1024), '2.00 MB')
  assert.equal(formatMusicSize(undefined), '')
})

test('音乐接口封装：路径、方法、请求体与 data 解包', async () => {
  const originalFetch = globalThis.fetch
  const calls: Array<{url: string; init: RequestInit | undefined}> = []
  const responses: unknown[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({url: String(input), init})
    return new Response(JSON.stringify(responses.shift()), {status: 200, headers: {'Content-Type': 'application/json'}})
  }) as typeof fetch
  try {
    responses.push({code: 'OK', message: '成功', data: {ready: true, message: 'ACE-Step 1.5 就绪'}})
    assert.deepEqual(await musicApi.health(), {ready: true, message: 'ACE-Step 1.5 就绪'})
    assert.equal(calls[0].url, '/api/v1/music/health')
    assert.equal(calls[0].init?.method, 'GET')

    responses.push({data: [job()]})
    const list = await musicApi.jobs('project real')
    assert.equal(list.length, 1)
    assert.equal(calls[1].url, '/api/v1/music/jobs?projectId=project+real')

    responses.push({data: job({projectId: 'project real'})})
    const refreshed = await musicApi.job('project real', 'job/abc')
    assert.equal(refreshed.id, 'job_abc123')
    assert.equal(calls[2].url, '/api/v1/music/jobs/job%2Fabc?projectId=project+real')

    responses.push({code: 'OK', data: job()})
    const created = await musicApi.create({
      projectId: 'project_real', prompt: '配乐', lyrics: '', instrumental: true, duration: 30,
    })
    assert.equal(created.status, 'SUCCEEDED')
    assert.equal(calls[3].url, '/api/v1/music/jobs')
    assert.equal(calls[3].init?.method, 'POST')
    assert.deepEqual(JSON.parse(String(calls[3].init?.body)), {
      projectId: 'project_real', prompt: '配乐', lyrics: '', instrumental: true, duration: 30,
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('音乐接口封装：HTTP 错误、非法响应与网络失败', async () => {
  const originalFetch = globalThis.fetch
  let reply: () => Promise<Response> = async () => new Response('{}', {status: 500})
  globalThis.fetch = (async () => await reply()) as typeof fetch
  try {
    reply = async () => new Response(JSON.stringify({code: 'ERROR', message: 'ACE-Step 未就绪'}), {status: 503})
    await assert.rejects(musicApi.health(), (error: unknown) => error instanceof MusicApiError && error.status === 503 && /ACE-Step 未就绪/.test(error.message))

    reply = async () => new Response('not json', {status: 502})
    await assert.rejects(musicApi.jobs('p'), (error: unknown) => error instanceof MusicApiError && error.status === 502)

    reply = async () => new Response(JSON.stringify({code: 'OK', message: '成功'}), {status: 200})
    await assert.rejects(musicApi.job('p', 'id'), (error: unknown) => error instanceof MusicApiError && /缺少 data/.test(error.message))

    reply = async () => new Response(JSON.stringify({data: {ready: 'yes', message: 'x'}}), {status: 200})
    await assert.rejects(musicApi.health(), (error: unknown) => error instanceof MusicApiError && /健康检查响应格式无效/.test(error.message))

    reply = async () => new Response(JSON.stringify({data: [{id: 1}, job()]}), {status: 200})
    const filtered = await musicApi.jobs('p')
    assert.equal(filtered.length, 1)

    reply = async () => { throw new TypeError('Failed to fetch') }
    await assert.rejects(musicApi.jobs('p'), (error: unknown) => error instanceof MusicApiError && error.status === 0 && /无法连接音乐服务/.test(error.message))
  } finally {
    globalThis.fetch = originalFetch
  }
})
