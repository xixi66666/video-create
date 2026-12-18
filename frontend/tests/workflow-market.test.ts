import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  buildMarketInputPayload,
  emptyMarketInputDraft,
  importMarketCsv,
  isFictionalMarketData,
  isMarketInputDraftDirty,
  marketInputDraftFromFields,
  marketRecordAssetSource,
  marketVideoExtension,
  sameMarketInputFields,
  sameMarketRecordContext,
  truncateCanvasText,
  wrapCanvasText,
  formatMarketNumber,
  formatMarketPct,
  normalizeMarketInput,
  parseChartText,
  parseIndicatorsText,
  parseMarketCsv,
  parseMarketInputText,
  rowsToCsv,
  sampleMarketInput,
  type MarketIndicatorsSnapshot,
} from '../src/lib/workflow-market.ts'

const hash = 'a'.repeat(64)
const rows = [
  { date: '2024-01-02', close: 100 },
  { date: '2024-01-03', close: 102 },
  { date: '2024-01-04', close: 101 },
]
const rawInput = { source: '虚构样本', symbol: 'DEMO', rows }

function indicators(overrides: Record<string, unknown> = {}) {
  return {
    componentId: 'market.indicators',
    schemaVersion: 1,
    source: '虚构样本',
    symbol: 'DEMO',
    range: { startDate: '2024-01-02', endDate: '2024-01-04', count: 3 },
    inputSha256: hash,
    period: 5,
    method: {
      priceField: 'close',
      dailyChangePct: '日涨跌幅口径',
      intervalChange: '区间涨跌幅口径',
      movingAverage: '均线口径',
      rounding: '保留 6 位小数',
    },
    rows: [
      { date: '2024-01-02', close: 100, changePct: null, ma: null },
      { date: '2024-01-03', close: 102, changePct: 2, ma: null },
      { date: '2024-01-04', close: 101, changePct: -0.980392, ma: null },
    ],
    summary: {
      firstDate: '2024-01-02',
      lastDate: '2024-01-04',
      count: 3,
      firstClose: 100,
      lastClose: 101,
      intervalChangeAbs: 1,
      intervalChangePct: 1,
      volatilityPct: 1.490196,
      maPeriod: 5,
      maReady: false,
      maLatest: null,
      maSampleCount: 0,
    },
    limitations: ['样本 3 条少于 MA(5) 所需 5 条，均线记为 null，未补值或外推。'],
    snapshotSha256: 'b'.repeat(64),
    notice: '离线指标结果',
    ...overrides,
  }
}

function chart(overrides: Record<string, unknown> = {}) {
  const categories = ['2024-01-02', '2024-01-03', '2024-01-04']
  const points = (values: (number | null)[]) => categories.map((date, index) => ({ date, value: values[index] }))
  return {
    componentId: 'market.chart',
    schemaVersion: 1,
    kind: 'LINE_CHART',
    source: '虚构样本',
    symbol: 'DEMO',
    range: { startDate: '2024-01-02', endDate: '2024-01-04', count: 3 },
    inputSha256: 'b'.repeat(64),
    sourceSnapshotSha256: hash,
    period: 5,
    categories,
    series: [
      { key: 'close', label: '收盘价', unit: '价格', points: points([100, 102, 101]) },
      { key: 'ma', label: 'MA(5)', unit: '价格', points: points([null, null, null]) },
      { key: 'changePct', label: '日涨跌幅', unit: '%', points: points([null, 2, -0.980392]) },
    ],
    summary: {
      firstDate: '2024-01-02',
      lastDate: '2024-01-04',
      count: 3,
      firstClose: 100,
      lastClose: 101,
      intervalChangeAbs: 1,
      intervalChangePct: 1,
      volatilityPct: 1.490196,
      maPeriod: 5,
      maReady: false,
      maLatest: null,
      maSampleCount: 0,
    },
    redraw: { pointCount: 3, hasMovingAverage: false, durationHintMs: 2400 },
    notice: '可重绘图表数据（非成片）',
    snapshotSha256: 'c'.repeat(64),
    ...overrides,
  }
}

test('虚构样本与原始行情校验：来源、标的、日期与正数收盘价', () => {
  const sample = sampleMarketInput()
  assert.match(sample.source, /虚构样本/)
  assert.ok(sample.rows.length >= 2 && sample.rows.length <= 365)
  assert.deepEqual(normalizeMarketInput(sample), sample)
  const payload = JSON.parse(buildMarketInputPayload(sample)) as Record<string, unknown>
  assert.deepEqual(Object.keys(payload), ['source', 'symbol', 'rows'])
  const parsed = parseMarketInputText(buildMarketInputPayload(sample))
  assert.ok(parsed.value)
  assert.equal(parsed.value!.rows.length, sample.rows.length)
  assert.ok(parseMarketInputText(JSON.stringify({ ...rawInput, source: ' 虚构样本 ' })).value)
  assert.equal(parseMarketInputText(JSON.stringify({ ...rawInput, source: ' 虚构样本 ' })).value!.source, '虚构样本')
})

test('拒绝非法结构、缺少来源/标的、凭据与多余字段', () => {
  assert.match(parseMarketInputText('').error ?? '', /填写或导入/)
  assert.match(parseMarketInputText('not-json').error ?? '', /JSON/)
  assert.match(parseMarketInputText('[]').error ?? '', /对象/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, source: '' })).error ?? '', /来源/)
  assert.match(parseMarketInputText(JSON.stringify({ symbol: 'DEMO', rows })).error ?? '', /来源/)
  assert.match(parseMarketInputText(JSON.stringify({ source: '虚构', rows })).error ?? '', /标的/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, apiKey: 'x' })).error ?? '', /凭据/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, source: 'sk-1234567890abcdef' })).error ?? '', /凭据/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, source: 'Bearer abcdef' })).error ?? '', /凭据/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, source: 'https://user:pass@example.com' })).error ?? '', /凭据/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, rows: [{ ...rows[0], token: 'x' }, rows[1]] })).error ?? '', /凭据/)
  assert.throws(() => normalizeMarketInput({ ...rawInput, rows: [{ ...rows[0], extra: 1 }, rows[1]] }), /仅支持/)
  assert.throws(() => normalizeMarketInput(null), /对象/)
  assert.match(parseMarketInputText(JSON.stringify({ ...rawInput, rows: [{ ...rows[0], note: 1 }, rows[1]] })).error ?? '', /仅支持/)
})

test('拒绝非法日期、倒序、重复日期与非数值/异常价格', () => {
  for (const date of ['2024-02-30', '2023-02-29', '2024-13-01', '2024-1-01', '0000-01-01', '2024/01/01']) {
    const text = JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date, close: 1 }, { date: '2024-12-31', close: 2 }] })
    assert.match(parseMarketInputText(text).error ?? '', /真实日期/)
  }
  assert.match(parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date: '2024-01-02', close: 1 }, { date: '2024-01-01', close: 2 }] })).error ?? '', /晚于前一条/)
  assert.match(parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date: '2024-01-01', close: 1 }, { date: '2024-01-01', close: 2 }] })).error ?? '', /晚于前一条/)
  assert.ok(parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date: '2024-02-28', close: 1 }, { date: '2024-02-29', close: 2 }] })).value)
  for (const close of [0, -1, Number.POSITIVE_INFINITY, 1e16, '100', true, null]) {
    const result = parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date: '2024-01-01', close }, { date: '2024-01-02', close: 2 }] }))
    assert.ok(result.error)
  }
  assert.match(parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date: '2024-01-01', close: '100' }, { date: '2024-01-02', close: 2 }] })).error ?? '', /数值/)
  const one = JSON.stringify({ source: '虚构', symbol: 'X', rows: [{ date: '2024-01-01', close: 1 }] })
  assert.match(parseMarketInputText(one).error ?? '', /2–365/)
  const many = Array.from({ length: 365 }, (_, index) => {
    const day = new Date(Date.UTC(2024, 0, 1 + index)).toISOString().slice(0, 10)
    return { date: day, close: 10 + (index % 7) }
  })
  assert.ok(parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: many })).value)
  assert.match(parseMarketInputText(JSON.stringify({ source: '虚构', symbol: 'X', rows: [...many, { date: '2025-01-01', close: 10 }] })).error ?? '', /2–365/)
})

test('已保存行情快照可被工作台读取，并拒绝错误组件或无效哈希', () => {
  const saved = {
    ...rawInput,
    componentId: 'market.input',
    schemaVersion: 1,
    range: { startDate: '2024-01-02', endDate: '2024-01-04', count: 3 },
    snapshotSha256: hash,
    notice: '离线快照',
  }
  const result = parseMarketInputText(JSON.stringify(saved))
  assert.ok(result.value)
  assert.equal(result.value!.rows.length, 3)
  assert.match(parseMarketInputText(JSON.stringify({ ...saved, snapshotSha256: 'bad' })).error ?? '', /哈希/)
  assert.match(parseMarketInputText(JSON.stringify({ ...saved, range: { startDate: '2024-01-02', endDate: '2024-01-05', count: 3 } })).error ?? '', /范围/)
  assert.match(parseMarketInputText(JSON.stringify({ ...saved, componentId: 'market.chart' })).error ?? '', /market.input/)
})

test('CSV 文件/粘贴解析支持表头、制表符与 BOM，并逐行报告错误', () => {
  const csv = '\uFEFFdate,close\n2024-01-02,100.5\n2024-01-03,102\n2024-01-04,101\n'
  const parsed = parseMarketCsv(csv)
  assert.ok(parsed.rows)
  assert.deepEqual(parsed.rows![0], { date: '2024-01-02', close: 100.5 })
  assert.equal(parseMarketCsv('date\tclose\r\n2024-01-02\t100\r\n2024-01-03\t101').rows?.length, 2)
  assert.equal(parseMarketCsv('2024-01-02,100\n2024-01-03,101').rows?.length, 2)
  const roundtrip = parseMarketCsv(rowsToCsv(rows))
  assert.deepEqual(roundtrip.rows, rows)
  assert.match(parseMarketCsv('').error ?? '', /不能为空/)
  assert.match(parseMarketCsv('2024-01-02,100\n2024-02-30,101').error ?? '', /第 2 行.*真实日期/)
  assert.match(parseMarketCsv('2024-01-02,100\n2024-01-02,101').error ?? '', /第 2 行.*晚于前一条/)
  assert.match(parseMarketCsv('2024-01-02,100\n2024-01-03,-1').error ?? '', /第 2 行.*有限正数/)
  assert.match(parseMarketCsv('2024-01-02,100\n2024-01-03,abc').error ?? '', /第 2 行.*数值/)
  assert.match(parseMarketCsv('2024-01-02,100,extra\n2024-01-03,101,extra').error ?? '', /两列/)
  assert.match(parseMarketCsv('2024-01-02,100').error ?? '', /2–365/)
})

test('指标结果解析保留来源、口径、样本不足的 null 均线与可回查哈希', () => {
  const parsed = parseIndicatorsText(JSON.stringify(indicators()))
  assert.ok(parsed.value)
  const value = parsed.value as MarketIndicatorsSnapshot
  assert.equal(value.source, '虚构样本')
  assert.equal(value.period, 5)
  assert.equal(value.rows[0].ma, null)
  assert.equal(value.summary.maReady, false)
  assert.equal(value.summary.maLatest, null)
  assert.match(value.limitations[0], /未补值|样本不足/)
  assert.match(value.method.rounding, /6 位/)
  assert.match(parseIndicatorsText('').error ?? '', /等待/)
  assert.match(parseIndicatorsText(JSON.stringify(indicators({ componentId: 'market.input' }))).error ?? '', /market.indicators/)
  assert.match(parseIndicatorsText(JSON.stringify(indicators({ period: 1 }))).error ?? '', /周期/)
  assert.match(parseIndicatorsText(JSON.stringify(indicators({ snapshotSha256: 'bad' }))).error ?? '', /哈希/)
  assert.match(parseIndicatorsText(JSON.stringify(indicators({ rows: [{ date: '2024-01-02', close: 100, changePct: null, ma: null }] }))).error ?? '', /2–365/)
})

test('图表结果解析校验引用哈希、分类与三条序列，不伪装成成片', () => {
  const parsed = parseChartText(JSON.stringify(chart()))
  assert.ok(parsed.value)
  assert.equal(parsed.value!.inputSha256, 'b'.repeat(64))
  assert.equal(parsed.value!.sourceSnapshotSha256, hash)
  assert.equal(parsed.value!.series.length, 3)
  assert.equal(parsed.value!.series[1].points[0].value, null)
  assert.match(parsed.value!.notice, /非成片/)
  assert.match(parseChartText('').error ?? '', /等待/)
  assert.match(parseChartText(JSON.stringify(chart({ componentId: 'market.indicators' }))).error ?? '', /market.chart/)
  const missing = chart()
  missing.series = missing.series.slice(0, 2)
  assert.match(parseChartText(JSON.stringify(missing)).error ?? '', /缺少|三条/)
  const badPoint = chart()
  badPoint.series[0].points[0].date = '2024-01-01'
  assert.match(parseChartText(JSON.stringify(badPoint)).error ?? '', /日期与分类不一致/)
  const badValue = chart()
  badValue.series[0].points[0].value = '100' as unknown as number
  assert.match(parseChartText(JSON.stringify(badValue)).error ?? '', /数值或 null/)
  const badRange = chart({ range: { startDate: '2024-01-01', endDate: '2024-01-04', count: 3 } })
  assert.match(parseChartText(JSON.stringify(badRange)).error ?? '', /范围/)
  const badRedraw = chart({ redraw: { pointCount: 2, hasMovingAverage: false, durationHintMs: 2400 } })
  assert.match(parseChartText(JSON.stringify(badRedraw)).error ?? '', /pointCount/)
})

test('数值与涨跌幅展示格式统一，空值显示占位符', () => {
  assert.equal(formatMarketNumber(101.2), '101.20')
  assert.equal(formatMarketNumber(null), '—')
  assert.equal(formatMarketPct(1.5), '+1.50%')
  assert.equal(formatMarketPct(-0.980392), '-0.98%')
  assert.equal(formatMarketPct(0), '0.00%')
  assert.equal(formatMarketPct(null), '—')
})

test('CSV 导入失败返回空 rows，成功导入后要求填写新的来源与标的', () => {
  const failed = importMarketCsv('date,close\n2024-01-02,100\n2024-02-30,101', '粘贴内容')
  assert.equal(failed.ok, false)
  if (!failed.ok) {
    assert.deepEqual(failed.rows, [])
    assert.match(failed.error, /真实日期/)
  }
  const ok = importMarketCsv('date,close\n2024-01-02,100\n2024-01-03,101', '文件 demo.csv')
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.rows.length, 2)
    assert.match(ok.notice, /新的来源/)
    assert.match(ok.notice, /文件 demo\.csv/)
  }
})

test('虚构标记、WebM 封装后缀、录制上下文固定与素材来源哈希可追溯', () => {
  const sample = sampleMarketInput()
  assert.equal(isFictionalMarketData(sample.source, sample.symbol), true)
  assert.equal(isFictionalMarketData('用户提供的指数收盘价', '510300'), false)
  assert.equal(isFictionalMarketData('示例数据', 'REAL'), true)
  assert.equal(marketVideoExtension('video/webm;codecs=vp9'), 'webm')
  assert.equal(marketVideoExtension('video/mp4;codecs=avc1'), 'mp4')
  assert.equal(marketVideoExtension(''), undefined)
  assert.equal(marketVideoExtension('application/octet-stream'), undefined)
  const context = { projectId: 'p1', componentId: 'market.chart', snapshotSha256: 'c'.repeat(64) }
  assert.equal(sameMarketRecordContext(context, { ...context }), true)
  assert.equal(sameMarketRecordContext(context, { ...context, projectId: 'p2' }), false)
  assert.equal(sameMarketRecordContext(context, { ...context, componentId: 'market.indicators' }), false)
  assert.equal(sameMarketRecordContext(context, { ...context, snapshotSha256: 'd'.repeat(64) }), false)
  const source = marketRecordAssetSource('c'.repeat(64), hash)
  assert.match(source, new RegExp('图表快照 c{64}'))
  assert.match(source, new RegExp('行情快照 a{64}'))
  assert.match(source, /非成片/)
})

test('Canvas 文本裁剪与换行保证长来源、标题不越界并保留虚构标记', () => {
  const measure = (value: string) => Array.from(value).length * 12
  const title = truncateCanvasText('FRAME-DEMO 很长的标的名称' + '很长'.repeat(80), 200, measure)
  assert.ok(measure(title) <= 200)
  assert.match(title, /…$/)
  const longSource = '来源：虚构样本（非真实行情）' + '很长来源说明'.repeat(80)
  const lines = wrapCanvasText(longSource, 240, measure, 2)
  assert.equal(lines.length, 2)
  assert.ok(lines.every(line => measure(line) <= 240))
  assert.match(lines[0], /虚构样本/)
  assert.match(lines[1], /…$/)
  assert.deepEqual(wrapCanvasText('来源：短来源', 240, measure, 2), ['来源：短来源'])
  assert.deepEqual(wrapCanvasText('', 240, measure, 2), [])
})

test('行情输入 dirty 纯状态：回显、未解析粘贴、样本、成功保存、后续编辑与失败保留', () => {
  const saved = normalizeMarketInput(rawInput)
  const baseline = marketInputDraftFromFields(saved)
  const echoed = marketInputDraftFromFields(saved)
  assert.equal(isMarketInputDraftDirty(echoed, baseline), false)
  assert.equal(isMarketInputDraftDirty({ ...echoed, csvText: 'date,close\n2024-01-02,100' }, baseline), true)
  assert.equal(isMarketInputDraftDirty({ ...echoed, source: '新来源' }, baseline), true)
  assert.equal(isMarketInputDraftDirty({ ...echoed, symbol: 'NEW' }, baseline), true)
  assert.equal(isMarketInputDraftDirty({ ...echoed, rows: echoed.rows.slice(0, 2) }, baseline), true)
  const sample = sampleMarketInput()
  assert.equal(isMarketInputDraftDirty(marketInputDraftFromFields(sample), emptyMarketInputDraft()), true)

  const edited = {
    source: '新来源',
    symbol: 'NEW',
    rows: [{ date: '2024-01-02', close: 101 }, { date: '2024-01-03', close: 102 }],
    csvText: 'date,close\n2024-01-02,101\n2024-01-03,102',
  }
  const submitted = normalizeMarketInput({ source: edited.source, symbol: edited.symbol, rows: edited.rows })
  const cleanBaseline = marketInputDraftFromFields(submitted, edited.csvText)
  assert.equal(isMarketInputDraftDirty(edited, cleanBaseline), false)
  assert.equal(sameMarketInputFields(edited, submitted), true)

  // 重复保存同值成功后已保存基线一致，不误报；保存前失败时旧基线仍显示未保存。
  assert.equal(isMarketInputDraftDirty(marketInputDraftFromFields(submitted, edited.csvText), cleanBaseline), false)
  assert.equal(isMarketInputDraftDirty(edited, baseline), true)

  // 提交后的新编辑保留，不被旧提交清掉，并继续保持未保存。
  const later = { ...edited, symbol: 'LATER', csvText: 'date,close\n2024-01-02,101' }
  assert.equal(sameMarketInputFields(later, submitted), false)
  assert.equal(isMarketInputDraftDirty(later, cleanBaseline), true)
  assert.equal(later.symbol, 'LATER')
})

test('真实组件文件包含录制取消、上传前复核、无静帧补时与导入失效保护', () => {
  const source = readFileSync(new URL('../src/components/WorkflowMarket.vue', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /setTimeout\([^)]*160/)
  assert.doesNotMatch(source, /stopAnimation/)
  assert.doesNotMatch(source, /离线 · 不联网/)
  assert.match(source, /resolve\('cancelled'\)/)
  assert.match(source, /cancelActiveRecording/)
  assert.match(source, /recordingContextValid/)
  assert.match(source, /recordingContextMatches/)
  assert.match(source, /marketRecordAssetSource\(/)
  assert.match(source, /visibilitychange/)
  assert.match(source, /pagehide/)
  assert.match(source, /beforeunload/)
  assert.match(source, /取消录制/)
  assert.match(source, /来源：\$\{data\.source\}/)
  assert.match(source, /虚构样本 · 非真实行情/)
  assert.match(source, /isFictionalMarketData/)
  assert.match(source, /wrapCanvasText\(/)
  assert.match(source, /truncateCanvasText\(/)
  assert.match(source, /width="960" height="600"/)
  assert.match(source, /marketVideoExtension\(actualMime\)/)
  assert.match(source, /录制封装/)
  assert.match(source, /importSeq/)
  assert.match(source, /importMarketCsv\(/)
  assert.match(source, /sourceName\.value=''/)
  assert.match(source, /rows\.value=result\.rows/)
  assert.match(source, /rows\.value=\[\]/)
})

test('真实组件文件包含 W05 约定事件、未保存状态与上传阶段区分', () => {
  const source = readFileSync(new URL('../src/components/WorkflowMarket.vue', import.meta.url), 'utf8')
  assert.match(source, /\(e:'submit',text:string,done\?:\(ok:boolean\)=>void\):void/)
  assert.match(source, /\(e:'dirty-change',dirty:boolean\):void/)
  assert.match(source, /if\(componentId===MARKET_INPUT\)emit\('dirty-change',value\)/)
  assert.match(source, /if\(props\.componentId===MARKET_INPUT\)emit\('dirty-change',false\)/)
  assert.match(source, /emit\('submit',payload,ok=>handleSubmitDone\(submission\.id,ok\)\)/)
  assert.match(source, /handleSubmitDone/)
  assert.match(source, /submission\.editVersion===editVersion&&sameMarketInputFields/)
  assert.match(source, /submissionContextValid/)
  assert.match(source, /当前填写尚未保存/)
  assert.match(source, /有未保存的修改/)
  assert.match(source, /正在保存行情，等待工作流结果/)
  assert.match(source, /本机解析/)
  assert.match(source, /不会自动请求外部行情接口/)
  assert.match(source, /phase:'recording'\|'uploading'/)
  assert.match(source, /session\.phase='uploading'/)
  assert.match(source, /session\.phase==='uploading'/)
  assert.match(source, /recordingSession\.phase!=='uploading'/)
  assert.match(source, /session\.cancelled&&session\.phase!=='uploading'/)
  assert.match(source, /正在上传并写入当前作品素材，上传开始后无法取消/)
  assert.match(source, /素材上传已开始，无法取消/)
  assert.match(source, /uploading\?'正在写入作品素材…'/)
  assert.match(source, /v-if="recording&&!uploading"/)
})

