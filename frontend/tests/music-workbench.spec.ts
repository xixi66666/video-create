import {test, expect, type Page, type Route} from '@playwright/test'
import fs from 'node:fs'
import {
  applyCommand, initialState, makeProject, type Catalog, type WorkspaceState,
} from '../src/lib/domain'
import type {MusicHealth, MusicJob} from '../src/lib/music'

const catalog = JSON.parse(fs.readFileSync(new URL('../src/data/catalog.json', import.meta.url), 'utf8')) as Catalog
const SHA = 'a'.repeat(64)
const PROJECT_A = 'proj_real_a'
const PROJECT_B = 'proj_real_b'

type Failure = {fail: number | 'network'; message?: string; delayMs?: number}
type HealthHook = (call: number) => MusicHealth | Failure | void | Promise<MusicHealth | Failure | void>
type ListHook = (projectId: string, call: number) => MusicJob[] | Failure | void | Promise<MusicJob[] | Failure | void>
type DetailHook = (projectId: string, id: string, call: number) => MusicJob | Failure | void | Promise<MusicJob | Failure | void>
type CreateHook = (body: any, call: number) => MusicJob | Failure | void | Promise<MusicJob | Failure | void>

interface MockControl {
  state: WorkspaceState
  health: MusicHealth
  jobs: Record<string, MusicJob[]>
  nextJobId: string
  healthRequests: number
  listRequests: string[]
  detailRequests: Array<{projectId: string; id: string}>
  createRequests: any[]
  commandRequests: any[]
  fileUploads: string[]
  fileDownloads: string[]
  unexpected: string[]
  healthHook?: HealthHook
  listHook?: ListHook
  detailHook?: DetailHook
  createHook?: CreateHook
}

function delay(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

function isFailure(value: unknown): value is Failure {
  return !!value && typeof value === 'object' && 'fail' in value
}

function makeWorkspace(projects: Array<{id: string; title: string}> = [{id: PROJECT_A, title: '真实作品甲'}]): WorkspaceState {
  const state = initialState(catalog)
  for (const item of projects) {
    state.projects.unshift(makeProject({
      id: item.id, title: item.title, brief: '音乐工作台隔离测试', template: 'SCREENCAST', platforms: ['DOUYIN'],
    }, catalog.nodes))
  }
  return state
}

function baseJob(overrides: Partial<MusicJob> & {id: string; projectId: string}): MusicJob {
  return {
    prompt: '测试配乐', duration: 30, instrumental: true, status: 'RUNNING', message: '正在生成',
    ...overrides,
  }
}

function successJob(overrides: Partial<MusicJob> & {id: string; projectId: string}): MusicJob {
  return baseJob({
    status: 'SUCCEEDED',
    message: '音乐已生成',
    fileRef: '/api/v1/files/file_music_default',
    sha256: SHA,
    size: 204800,
    type: 'audio/mpeg',
    ...overrides,
  })
}

async function fulfillData(route: Route, data: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({code: 'OK', message: '成功', data}),
  })
}

async function fulfillFailure(route: Route, failure: Failure) {
  if (failure.delayMs) await delay(failure.delayMs)
  if (failure.fail === 'network') {
    await route.abort('failed')
    return
  }
  await route.fulfill({
    status: failure.fail,
    contentType: 'application/json',
    body: JSON.stringify({code: 'ERROR', message: failure.message ?? '模拟失败'}),
  })
}

async function installMusicMock(page: Page, options: {
  state?: WorkspaceState
  health?: MusicHealth
  jobs?: Record<string, MusicJob[]>
  healthHook?: HealthHook
  listHook?: ListHook
  detailHook?: DetailHook
  createHook?: CreateHook
} = {}): Promise<MockControl> {
  const control: MockControl = {
    state: options.state ?? makeWorkspace(),
    health: options.health ?? {ready: true, message: 'ACE-Step 1.5 已就绪'},
    jobs: options.jobs ?? {},
    nextJobId: '',
    healthRequests: 0,
    listRequests: [],
    detailRequests: [],
    createRequests: [],
    commandRequests: [],
    fileUploads: [],
    fileDownloads: [],
    unexpected: [],
    healthHook: options.healthHook,
    listHook: options.listHook,
    detailHook: options.detailHook,
    createHook: options.createHook,
  }
  let counter = 0
  await page.route('**/api/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    try {
      if (method === 'GET' && url.pathname === '/api/v1/workspace') {
        await fulfillData(route, control.state)
        return
      }
      if (method === 'POST' && url.pathname === '/api/v1/commands') {
        const body = request.postDataJSON()
        control.commandRequests.push(body)
        if (body.expectedVersion !== undefined && body.expectedVersion !== control.state.version) {
          await fulfillFailure(route, {fail: 409, message: '工作区已在其他窗口更新，请刷新后重试。'})
          return
        }
        try {
          if (body.type === 'ADD_ASSET') {
            const asset = body.payload?.asset ?? {}
            if (control.state.assets.some(item => item.id === asset.id)) throw new Error('素材 ID 已存在，不能重复添加')
            if (control.state.assets.some(item => item.fileRef === asset.fileRef)) throw new Error('该素材原件已登记，不能更换 ID 重复添加')
          }
          control.state = applyCommand(control.state, {type: body.type, payload: body.payload ?? {}}, catalog)
          await fulfillData(route, control.state)
        } catch (error) {
          await fulfillFailure(route, {fail: 400, message: error instanceof Error ? error.message : '操作失败'})
        }
        return
      }
      if (method === 'POST' && url.pathname === '/api/v1/files') {
        control.fileUploads.push(url.pathname)
        await fulfillFailure(route, {fail: 500, message: '音乐工作台不得重复上传原件'})
        return
      }
      if (method === 'GET' && url.pathname.startsWith('/api/v1/files/')) {
        control.fileDownloads.push(url.pathname)
        await route.fulfill({status: 200, contentType: 'audio/mpeg', body: Buffer.from('ID3mock-audio-bytes')})
        return
      }
      if (method === 'GET' && url.pathname === '/api/v1/music/health') {
        control.healthRequests += 1
        const call = control.healthRequests
        const result = control.healthHook ? await control.healthHook(call) : undefined
        if (isFailure(result)) {
          await fulfillFailure(route, result)
          return
        }
        await fulfillData(route, result ?? control.health)
        return
      }
      if (method === 'GET' && url.pathname === '/api/v1/music/jobs') {
        const projectId = url.searchParams.get('projectId') ?? ''
        control.listRequests.push(projectId)
        const call = control.listRequests.length
        const result = control.listHook ? await control.listHook(projectId, call) : undefined
        if (isFailure(result)) {
          await fulfillFailure(route, result)
          return
        }
        await fulfillData(route, result ?? control.jobs[projectId] ?? [])
        return
      }
      if (method === 'POST' && url.pathname === '/api/v1/music/jobs') {
        const body = request.postDataJSON()
        control.createRequests.push(body)
        const call = control.createRequests.length
        const result = control.createHook ? await control.createHook(body, call) : undefined
        if (isFailure(result)) {
          await fulfillFailure(route, result)
          return
        }
        const job = result ?? {
          id: control.nextJobId || `music_job_new_${++counter}`,
          projectId: body.projectId,
          prompt: String(body.prompt ?? ''),
          duration: Number(body.duration),
          instrumental: Boolean(body.instrumental),
          status: 'PENDING',
          message: '排队中',
        } satisfies MusicJob
        control.nextJobId = ''
        const list = control.jobs[job.projectId] ?? []
        control.jobs[job.projectId] = [job, ...list.filter(item => item.id !== job.id)]
        await fulfillData(route, job)
        return
      }
      if (method === 'GET' && url.pathname.startsWith('/api/v1/music/jobs/')) {
        const id = decodeURIComponent(url.pathname.slice('/api/v1/music/jobs/'.length))
        const projectId = url.searchParams.get('projectId') ?? ''
        control.detailRequests.push({projectId, id})
        const call = control.detailRequests.length
        const result = control.detailHook ? await control.detailHook(projectId, id, call) : undefined
        if (isFailure(result)) {
          await fulfillFailure(route, result)
          return
        }
        if (result) {
          const list = control.jobs[projectId] ?? []
          control.jobs[projectId] = [result, ...list.filter(item => item.id !== result.id)]
          await fulfillData(route, result)
          return
        }
        const existing = (control.jobs[projectId] ?? []).find(item => item.id === id)
        if (!existing) {
          await fulfillFailure(route, {fail: 404, message: '音乐任务不存在'})
          return
        }
        await fulfillData(route, existing)
        return
      }
    } catch {
      await route.fulfill({status: 500, contentType: 'application/json', body: JSON.stringify({message: '模拟路由异常'})})
      return
    }
    control.unexpected.push(`${method} ${url.pathname}`)
    await fulfillFailure(route, {fail: 404, message: '隔离用例未登记该接口'})
  })
  return control
}

async function openMusic(page: Page, path = '/music') {
  await page.goto(path)
  await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
  await expect(page.getByRole('heading', {name: '音乐工作台', exact: true})).toBeVisible()
}

test('侧栏配音旁入口、生成轮询、试听下载与加入素材防重复', async ({page}) => {
  const control = await installMusicMock(page, {
    state: makeWorkspace([{id: PROJECT_A, title: '真实作品甲'}, {id: PROJECT_B, title: '真实作品乙'}]),
    jobs: {[PROJECT_A]: [], [PROJECT_B]: []},
  })
  control.nextJobId = 'music_job_a_1'
  await openMusic(page)

  const navLabels = (await page.locator('#app-sidebar nav a.nav-item').allTextContents()).map(text => text.replace(/\s+/g, ' ').trim())
  const voiceIndex = navLabels.findIndex(text => text.includes('配音工作台'))
  const musicIndex = navLabels.findIndex(text => text.includes('音乐工作台'))
  expect(voiceIndex).toBeGreaterThanOrEqual(0)
  expect(musicIndex).toBe(voiceIndex + 1)
  await expect(page.locator('#app-sidebar a.nav-item[href="/music"]')).toHaveClass(/active/)

  await expect(page.locator('.music-diagnose .music-status')).toHaveText('已就绪')
  await expect(page.locator('.music-diagnose')).toContainText('ACE-Step 1.5 已就绪')
  expect(control.healthRequests).toBe(1)

  const projectSelect = page.locator('#music-project')
  const optionTexts = await projectSelect.locator('option').allTextContents()
  expect(optionTexts).toContain('真实作品甲')
  expect(optionTexts).toContain('真实作品乙')
  expect(optionTexts.join('|')).not.toContain('把时间，留给重要的事')
  expect(await projectSelect.locator('option').count()).toBe(3)

  // 未选作品时生成按钮禁用，并说明原因。
  const generate = page.getByRole('button', {name: '生成音乐'})
  await expect(generate).toBeDisabled()
  await expect(page.locator('.music-form-actions')).toContainText('请选择要绑定素材的真实作品')

  await projectSelect.selectOption(PROJECT_A)
  await expect(page.getByText('当前作品还没有音乐任务。')).toBeVisible()
  expect(control.listRequests).toContain(PROJECT_A)
  expect(control.jobs[PROJECT_A]).toEqual([])
  await expect(generate).toBeEnabled()

  // 表单校验：空提示与空歌词均提示，不发送请求。
  await generate.click()
  await expect(page.locator('.music-errors')).toContainText('请填写风格提示')
  await expect(page.locator('.music-errors')).toContainText('请填写歌词，或勾选纯音乐')
  expect(control.createRequests).toEqual([])

  await page.locator('#music-prompt').fill('古风悬疑配乐，竹笛与鼓点')
  await page.locator('#music-lyrics').fill('夜色落在旧桥上')
  await page.locator('#music-duration').fill('45')
  await generate.click()
  await expect.poll(() => control.createRequests.length).toBe(1)
  expect(control.createRequests[0]).toEqual({
    projectId: PROJECT_A,
    prompt: '古风悬疑配乐，竹笛与鼓点',
    lyrics: '夜色落在旧桥上',
    instrumental: false,
    duration: 45,
  })

  const jobCard = page.locator('.music-job')
  await expect(jobCard).toHaveCount(1)
  await expect(jobCard.locator('.music-status')).toHaveText('排队中')
  await expect(jobCard).toContainText('古风悬疑配乐，竹笛与鼓点')
  await expect(jobCard).toContainText('45 秒 · 含歌词')
  await expect(generate).toBeDisabled()
  await expect(page.locator('.music-form-actions')).toContainText('当前作品已有进行中的音乐任务')

  const finalJob = successJob({
    id: 'music_job_a_1', projectId: PROJECT_A, prompt: '古风悬疑配乐，竹笛与鼓点', duration: 45,
    instrumental: false, fileRef: '/api/v1/files/file_music_a1', sha256: SHA, size: 345678,
  })
  control.detailHook = (_projectId, _id, call) => call === 1
    ? {...finalJob, status: 'RUNNING', message: '正在生成音乐', fileRef: undefined, sha256: undefined, size: undefined, type: undefined}
    : finalJob

  await expect(jobCard.locator('.music-status')).toHaveText('生成中', {timeout: 8000})
  await expect(jobCard.locator('.music-status')).toHaveText('已完成', {timeout: 8000})
  expect(control.detailRequests.length).toBeGreaterThanOrEqual(2)
  expect(control.detailRequests.every(item => item.projectId === PROJECT_A && item.id === 'music_job_a_1')).toBe(true)

  const audio = jobCard.getByLabel('试听音乐')
  await expect(audio).toHaveAttribute('src', '/api/v1/files/file_music_a1')
  const download = jobCard.getByRole('link', {name: /下载 MP3/})
  await expect(download).toHaveAttribute('href', '/api/v1/files/file_music_a1')
  await expect(download).toHaveAttribute('download', /^音乐-.*\.mp3$/)
  await expect(jobCard).toContainText('原件已入库')

  // 加入素材只发送 ADD_ASSET 绑定已有原件，不重新上传文件。
  const addButton = jobCard.getByRole('button', {name: '加入作品素材'})
  await addButton.click()
  await expect.poll(() => control.commandRequests.length).toBe(1)
  const command = control.commandRequests[0]
  expect(command.type).toBe('ADD_ASSET')
  expect(command.payload.asset).toMatchObject({
    projectId: PROJECT_A,
    fileRef: '/api/v1/files/file_music_a1',
    sha256: SHA,
    size: 345678,
    type: 'audio/mpeg',
  })
  expect(command.payload.asset.id).toMatch(/^music_[a-zA-Z0-9_-]{1,80}$/)
  expect(command.payload.asset.name).toMatch(/^音乐-.*\.mp3$/)
  expect(command.payload.asset.source).toContain('ACE-Step 1.5')
  expect(command.payload.asset.source).toContain('music_job_a_1')
  expect(command.payload.asset.tags).toBeUndefined()
  expect(control.fileUploads).toEqual([])
  await expect(jobCard.getByRole('button', {name: '已加入作品素材'})).toBeDisabled()
  await expect(jobCard).toContainText('已绑定当前作品素材')
  expect(control.commandRequests.filter(item => item.type === 'ADD_ASSET').length).toBe(1)

  // 刷新后从服务端已有素材识别重复，不再出现可点击的加入按钮。
  await page.reload()
  await expect(page.locator('.workspace-note')).toContainText('远端存储已连接')
  await page.locator('#music-project').selectOption(PROJECT_A)
  const reloadedCard = page.locator('.music-job')
  await expect(reloadedCard.locator('.music-status')).toHaveText('已完成')
  await expect(reloadedCard.getByRole('button', {name: '已加入作品素材'})).toBeDisabled()
  await expect(reloadedCard).toContainText('已绑定当前作品素材')
  expect(control.commandRequests.filter(item => item.type === 'ADD_ASSET').length).toBe(1)
  expect(control.fileUploads).toEqual([])
  expect(control.unexpected).toEqual([])
})

test('纯音乐保留并禁用歌词草稿，提交仍为空歌词且时长格式化', async ({page}) => {
  const control = await installMusicMock(page)
  control.nextJobId = 'music_job_pure'
  await openMusic(page)
  await page.locator('#music-project').selectOption(PROJECT_A)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')

  const lyrics = page.locator('#music-lyrics')
  const pure = page.locator('#music-instrumental')
  await lyrics.fill('夜色落在旧桥上')
  await pure.check()
  await expect(lyrics).toHaveValue('夜色落在旧桥上')
  await expect(lyrics).toBeDisabled()
  await expect(page.locator('.music-form-card')).toContainText('纯音乐模式：提交时歌词为空，歌词草稿已保留。')
  await pure.uncheck()
  await expect(lyrics).toBeEnabled()
  await expect(lyrics).toHaveValue('夜色落在旧桥上')
  await pure.check()

  await page.locator('#music-prompt').fill('轻快的纯音乐配乐')
  await page.locator('#music-duration').fill('60')
  await expect(page.locator('label[for="music-duration"] .music-label-head small')).toHaveText('1 分钟')
  await page.getByRole('button', {name: '生成音乐'}).click()
  await expect.poll(() => control.createRequests.length).toBe(1)
  expect(control.createRequests[0]).toEqual({
    projectId: PROJECT_A,
    prompt: '轻快的纯音乐配乐',
    lyrics: '',
    instrumental: true,
    duration: 60,
  })
  await expect(lyrics).toHaveValue('夜色落在旧桥上')
  const card = page.locator('.music-job')
  await expect(card.locator('.music-status')).toHaveText('排队中')
  await expect(card).toContainText('1 分钟 · 纯音乐')
  await expect(card).toContainText('轻快的纯音乐配乐')
  expect(control.unexpected).toEqual([])
})

test('页面内存草稿按作品隔离，纯音乐歌词切换作品后仍恢复', async ({page}) => {
  const control = await installMusicMock(page, {
    state: makeWorkspace([{id: PROJECT_A, title: '真实作品甲'}, {id: PROJECT_B, title: '真实作品乙'}]),
    jobs: {[PROJECT_A]: [], [PROJECT_B]: []},
  })
  await openMusic(page)
  const projectSelect = page.locator('#music-project')
  const prompt = page.locator('#music-prompt')
  const lyrics = page.locator('#music-lyrics')
  const pure = page.locator('#music-instrumental')
  const duration = page.locator('#music-duration')

  await projectSelect.selectOption(PROJECT_A)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  await prompt.fill('甲作品风格')
  await lyrics.fill('甲作品歌词')
  await duration.fill('50')
  await pure.check()
  await expect(lyrics).toHaveValue('甲作品歌词')

  // 切换到新作品：不携带甲作品的提示词、歌词与纯音乐状态。
  await projectSelect.selectOption(PROJECT_B)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  await expect(prompt).toHaveValue('')
  await expect(lyrics).toHaveValue('')
  await expect(lyrics).toBeEnabled()
  await expect(pure).not.toBeChecked()
  await expect(duration).toHaveValue('30')
  await prompt.fill('乙作品风格')
  await lyrics.fill('乙作品歌词')

  // 切回甲恢复甲的草稿，包括纯音乐勾选与保留的歌词。
  await projectSelect.selectOption(PROJECT_A)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  await expect(prompt).toHaveValue('甲作品风格')
  await expect(lyrics).toHaveValue('甲作品歌词')
  await expect(lyrics).toBeDisabled()
  await expect(pure).toBeChecked()
  await expect(duration).toHaveValue('50')

  // 再切到乙仍恢复乙作品草稿。
  await projectSelect.selectOption(PROJECT_B)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  await expect(prompt).toHaveValue('乙作品风格')
  await expect(lyrics).toHaveValue('乙作品歌词')
  await expect(lyrics).toBeEnabled()
  await expect(pure).not.toBeChecked()

  // 切回甲以纯音乐提交时仍发送空歌词。
  await projectSelect.selectOption(PROJECT_A)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  control.nextJobId = 'music_job_draft_pure'
  await page.getByRole('button', {name: '生成音乐'}).click()
  await expect.poll(() => control.createRequests.length).toBe(1)
  expect(control.createRequests[0]).toEqual({
    projectId: PROJECT_A,
    prompt: '甲作品风格',
    lyrics: '',
    instrumental: true,
    duration: 50,
  })
  expect(control.unexpected).toEqual([])
})

test('生成返回 503 不当作明确拒绝：刷新历史并显示原因，核对期间拦截重复提交', async ({page}) => {
  const prompt = '已落库后返回 503 的配乐'
  const failedJob = baseJob({
    id: 'music_job_503', projectId: PROJECT_A, prompt, duration: 30, instrumental: false,
    status: 'FAILED', message: '提交音乐任务失败：本机音乐 Worker 不可达',
  })
  const control = await installMusicMock(page, {jobs: {[PROJECT_A]: []}})
  control.createHook = async () => {
    // 模拟后端先创建记录、提交 Worker 失败后再返回 503。
    control.jobs[PROJECT_A] = [failedJob]
    return {fail: 503, message: '提交音乐任务失败：本机音乐 Worker 不可达'}
  }
  control.listHook = async (projectId, call) => {
    if (call >= 2) await delay(900)
    return control.jobs[projectId] ?? []
  }
  await openMusic(page, `/music?projectId=${PROJECT_A}`)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  await page.locator('#music-prompt').fill(prompt)
  await page.locator('#music-lyrics').fill('某句歌词')
  await page.getByRole('button', {name: '生成音乐'}).click()
  await expect.poll(() => control.createRequests.length).toBe(1)

  const alert = page.locator('.music-alert')
  await expect(alert).toContainText('提交音乐任务失败：本机音乐 Worker 不可达')
  await expect(alert).toContainText('任务可能已创建或已提交成功')
  await expect(alert).toContainText('已刷新当前作品的任务历史')
  await expect(page.locator('.music-form-actions')).toContainText('正在刷新任务历史并核对受理结果')
  const generate = page.getByRole('button', {name: '生成音乐'})
  await expect(generate).toBeDisabled()
  await page.locator('.music-form').evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(page.locator('.music-errors')).toContainText('正在刷新任务历史并核对受理结果')
  expect(control.createRequests.length).toBe(1)

  const card = page.locator('.music-job')
  await expect(card).toHaveCount(1)
  await expect(card.locator('.music-status')).toHaveText('生成失败')
  await expect(card).toContainText('本机音乐 Worker 不可达')
  expect(control.listRequests.filter(id => id === PROJECT_A).length).toBeGreaterThanOrEqual(2)
  await expect(generate).toBeEnabled()
  expect(control.unexpected).toEqual([])
})

test('历史初次读取期间禁用并拦截重复提交，读取到进行中任务后继续禁止', async ({page}) => {
  const running = baseJob({
    id: 'music_job_existing', projectId: PROJECT_A, prompt: '已有进行中任务', status: 'RUNNING', message: '正在生成',
  })
  const control = await installMusicMock(page, {jobs: {[PROJECT_A]: [running]}})
  control.listHook = async projectId => {
    if (projectId === PROJECT_A) await delay(900)
    return control.jobs[projectId] ?? []
  }
  await openMusic(page)
  await page.locator('#music-project').selectOption(PROJECT_A)
  await expect(page.locator('.music-history')).toContainText('正在读取当前作品的任务历史…')
  const generate = page.getByRole('button', {name: '生成音乐'})
  await expect(generate).toBeDisabled()
  await expect(page.locator('.music-form-actions')).toContainText('正在读取当前作品的任务历史，请稍候…')

  await page.locator('#music-prompt').fill('读取期间不应重复提交')
  await page.locator('#music-lyrics').fill('某句歌词')
  await page.locator('.music-form').evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(page.locator('.music-errors')).toContainText('当前作品的任务历史仍在读取，请稍候后再提交')
  expect(control.createRequests).toEqual([])

  const card = page.locator('.music-job')
  await expect(card).toContainText('已有进行中任务')
  await expect(card.locator('.music-status')).toHaveText('生成中')
  await expect(generate).toBeDisabled()
  await expect(page.locator('.music-form-actions')).toContainText('当前作品已有进行中的音乐任务')
  await page.locator('.music-form').evaluate((form: HTMLFormElement) => form.requestSubmit())
  await expect(page.locator('.music-errors')).toContainText('当前作品已有进行中的音乐任务')
  expect(control.createRequests).toEqual([])
  expect(control.unexpected).toEqual([])
})

test('切换作品立即清空旧任务，延迟的旧作品响应不串入当前作品', async ({page}) => {
  const jobA = successJob({
    id: 'job_a_done', projectId: PROJECT_A, prompt: '甲作品成品', fileRef: '/api/v1/files/file_a',
    sha256: 'a'.repeat(64), size: 1000,
  })
  const jobB = successJob({
    id: 'job_b_done', projectId: PROJECT_B, prompt: '乙作品成品', fileRef: '/api/v1/files/file_b',
    sha256: 'b'.repeat(64), size: 2000,
  })
  const control = await installMusicMock(page, {
    state: makeWorkspace([{id: PROJECT_A, title: '真实作品甲'}, {id: PROJECT_B, title: '真实作品乙'}]),
    jobs: {[PROJECT_A]: [jobA], [PROJECT_B]: [jobB]},
  })
  control.listHook = async projectId => {
    if (projectId === PROJECT_B) await delay(600)
    return control.jobs[projectId] ?? []
  }

  await openMusic(page, `/music?projectId=${PROJECT_A}`)
  await expect(page.locator('#music-project')).toHaveValue(PROJECT_A)
  await expect(page.locator('.music-job')).toHaveCount(1)
  await expect(page.locator('.music-job')).toContainText('甲作品成品')
  await expect(page.locator('.music-job audio')).toHaveAttribute('src', '/api/v1/files/file_a')

  const projectSelect = page.locator('#music-project')
  await projectSelect.selectOption(PROJECT_B)
  await projectSelect.selectOption(PROJECT_A)
  await expect(page.locator('.music-job')).toContainText('甲作品成品')
  await delay(900)
  await expect(page.locator('.music-job')).toHaveCount(1)
  await expect(page.locator('.music-job')).toContainText('甲作品成品')
  await expect(page.getByText('乙作品成品')).toHaveCount(0)
  await expect(page.locator('.music-job audio')).toHaveAttribute('src', '/api/v1/files/file_a')
  expect(control.listRequests).toContain(PROJECT_B)
  expect(control.unexpected).toEqual([])
})

test('提交期间切换作品：迟到的旧作品受理结果不显示在新作品下', async ({page}) => {
  const control = await installMusicMock(page, {
    state: makeWorkspace([{id: PROJECT_A, title: '真实作品甲'}, {id: PROJECT_B, title: '真实作品乙'}]),
    jobs: {[PROJECT_A]: [], [PROJECT_B]: []},
  })
  control.createHook = async body => {
    await delay(500)
    return baseJob({id: 'job_a_created', projectId: body.projectId, prompt: body.prompt, duration: body.duration, status: 'PENDING', message: '排队中'})
  }
  await openMusic(page)
  await page.locator('#music-project').selectOption(PROJECT_A)
  await expect(page.getByText('当前作品还没有音乐任务。')).toBeVisible()
  await page.locator('#music-prompt').fill('甲的新音乐')
  await page.locator('#music-lyrics').fill('甲作品的歌词')
  await page.getByRole('button', {name: '生成音乐'}).click()
  await expect.poll(() => control.createRequests.length).toBe(1)

  // 请求尚未返回时切换到作品乙。
  await page.locator('#music-project').selectOption(PROJECT_B)
  await expect(page.locator('.music-empty')).toContainText('当前作品还没有音乐任务')
  await delay(750)
  await expect(page.getByText('甲的新音乐')).toHaveCount(0)
  await expect(page.locator('.music-notice')).toHaveCount(0)
  await expect(page.locator('.music-job')).toHaveCount(0)
  expect(control.jobs[PROJECT_A]?.some(job => job.id === 'job_a_created')).toBe(true)

  await page.locator('#music-project').selectOption(PROJECT_A)
  await expect(page.locator('.music-job')).toHaveCount(1)
  await expect(page.locator('.music-job')).toContainText('甲的新音乐')
  await expect(page.locator('.music-job .music-status')).toHaveText('排队中')
  expect(control.unexpected).toEqual([])
})

test('轮询断线保留上次状态并自动重试，恢复后显示完成而非失败', async ({page}) => {
  const running = baseJob({
    id: 'music_job_poll', projectId: PROJECT_A, prompt: '断线重连配乐', status: 'RUNNING', message: '正在生成音乐',
  })
  const finished = successJob({
    id: 'music_job_poll', projectId: PROJECT_A, prompt: '断线重连配乐', fileRef: '/api/v1/files/file_poll_ok',
    sha256: SHA, size: 123456, message: '音乐生成完成',
  })
  let detailCall = 0
  const control = await installMusicMock(page, {
    jobs: {[PROJECT_A]: [running]},
    detailHook: () => {
      detailCall += 1
      if (detailCall === 1) return {fail: 500, message: '后端暂时不可用'}
      if (detailCall === 2) return {fail: 'network'}
      return finished
    },
  })
  await openMusic(page, `/music?projectId=${PROJECT_A}`)
  const card = page.locator('.music-job')
  await expect(card).toHaveCount(1)
  await expect(card.locator('.music-status')).toHaveText('生成中')
  await expect(card).toContainText('断线重连配乐')

  const warning = page.locator('.music-history .music-warning')
  await expect(warning).toContainText('任务进度刷新暂时中断', {timeout: 8000})
  await expect(warning).toContainText('已保留上次状态并自动重试')
  await expect(warning).toContainText('不会把任务标记为失败')
  await expect(card.locator('.music-status')).toHaveText('生成中')
  await expect(card).not.toContainText('生成失败')

  await expect(card.locator('.music-status')).toHaveText('已完成', {timeout: 12000})
  await expect(warning).toHaveCount(0)
  await expect(card.locator('audio')).toHaveAttribute('src', '/api/v1/files/file_poll_ok')
  await expect(card.getByRole('button', {name: '加入作品素材'})).toBeVisible()
  expect(control.detailRequests.length).toBeGreaterThanOrEqual(3)
  expect(control.detailRequests.every(item => item.id === 'music_job_poll' && item.projectId === PROJECT_A)).toBe(true)
  expect(control.unexpected).toEqual([])
})

test('连接诊断：未就绪禁用生成，单次刷新失败保留结果，连续失败报告异常', async ({page}) => {
  const control = await installMusicMock(page, {health: {ready: false, message: 'ACE-Step 1.5 尚未启动'}})
  await openMusic(page)
  await expect(page.locator('.music-diagnose .music-status')).toHaveText('未就绪')
  await expect(page.locator('.music-diagnose')).toContainText('ACE-Step 1.5 尚未启动')
  await page.locator('#music-project').selectOption(PROJECT_A)
  const generate = page.getByRole('button', {name: '生成音乐'})
  await expect(generate).toBeDisabled()
  await expect(page.locator('.music-form-actions')).toContainText('本机 ACE-Step 1.5 尚未就绪')
  expect(control.createRequests).toEqual([])

  control.health = {ready: true, message: 'ACE-Step 1.5 已就绪'}
  await page.getByRole('button', {name: '重新检测'}).click()
  await expect(page.locator('.music-diagnose .music-status')).toHaveText('已就绪')
  await expect(generate).toBeEnabled()

  // 单次刷新失败不把已就绪误报为异常，并自动重试恢复。
  let failOnce = true
  control.healthHook = () => {
    if (failOnce) {
      failOnce = false
      return {fail: 500, message: '临时连接失败'}
    }
    return control.health
  }
  await page.getByRole('button', {name: '重新检测'}).click()
  await expect(page.locator('.music-diagnose')).toContainText('本次刷新暂时失败，已保留上次诊断结果并自动重试。')
  await expect(page.locator('.music-diagnose .music-status')).toHaveText('已就绪')
  await expect(page.locator('.music-diagnose')).not.toContainText('本次刷新暂时失败', {timeout: 6000})

  // 连续失败才显示连接异常并禁用生成。
  control.healthHook = () => ({fail: 500, message: '持续连接失败'})
  await page.getByRole('button', {name: '重新检测'}).click()
  await expect(page.locator('.music-diagnose .music-status')).toHaveText('连接异常', {timeout: 7000})
  await expect(page.locator('.music-diagnose')).toContainText('持续连接失败')
  await expect(generate).toBeDisabled()
  expect(control.unexpected).toEqual([])
})

test('窄屏 320：无真实作品提示、长提示与任务卡均无整页横向溢出', async ({page}) => {
  await page.setViewportSize({width: 320, height: 720})
  const control = await installMusicMock(page, {state: makeWorkspace([])})
  await openMusic(page)
  await expect(page.locator('.music-form-card')).toContainText('还没有真实作品')
  expect(await page.locator('#music-project').locator('option').count()).toBe(1)
  let overflow = await page.evaluate(() => ({scroll: document.documentElement.scrollWidth, inner: window.innerWidth}))
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner + 1)

  const longPrompt = '古风悬疑配乐，竹笛与低沉鼓点由缓渐紧。'.repeat(8)
  const longJob = successJob({
    id: 'music_job_long_identifier_0123456789_abcdefghijklmnopqrstuvwxyz',
    projectId: PROJECT_A,
    prompt: longPrompt,
    fileRef: '/api/v1/files/file_mobile_music',
    sha256: SHA,
    size: 4567890,
  })
  control.state = makeWorkspace([{id: PROJECT_A, title: '真实作品甲'}])
  control.jobs[PROJECT_A] = [longJob]
  await page.goto(`/music?projectId=${PROJECT_A}`)
  await expect(page.getByRole('heading', {name: '音乐工作台', exact: true})).toBeVisible()
  await expect(page.locator('.music-job .music-status')).toHaveText('已完成')
  await expect(page.locator('.music-job audio')).toHaveAttribute('src', '/api/v1/files/file_mobile_music')
  await expect(page.locator('.music-job').getByRole('button', {name: '加入作品素材'})).toBeVisible()
  overflow = await page.evaluate(() => ({scroll: document.documentElement.scrollWidth, inner: window.innerWidth}))
  expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner + 1)
  expect(control.unexpected).toEqual([])
})
