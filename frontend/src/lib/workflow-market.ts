/** 财经工作流 market.input / market.indicators / market.chart 的前端校验、解析与展示辅助。 */

export const MARKET_INPUT = 'market.input'
export const MARKET_INDICATORS = 'market.indicators'
export const MARKET_CHART = 'market.chart'
export const MARKET_MIN_ROWS = 2
export const MARKET_MAX_ROWS = 365
export const MARKET_MIN_PERIOD = 2
export const MARKET_MAX_PERIOD = 60
export const MARKET_MAX_PRICE = 1e15
export const MARKET_MAX_TEXT_LENGTH = 1_000_000
export const MARKET_NOTICE = '离线图表数据（非成片）；仅用于动态图表预览或显式录制素材，不自动剪辑，也不替代 N24 制作稿。'

export class MarketDataError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MarketDataError'
  }
}

export interface MarketRow {
  date: string
  close: number
}

export interface MarketInput {
  source: string
  symbol: string
  rows: MarketRow[]
}

export interface MarketRange {
  startDate: string
  endDate: string
  count: number
}

export interface MarketInputSnapshot extends MarketInput {
  componentId: 'market.input'
  schemaVersion: 1
  range: MarketRange
  snapshotSha256: string
  notice: string
}

export interface MarketIndicatorRow {
  date: string
  close: number
  changePct: number | null
  ma: number | null
}

export interface MarketSummary {
  firstDate: string
  lastDate: string
  count: number
  firstClose: number
  lastClose: number
  intervalChangeAbs: number
  intervalChangePct: number
  volatilityPct: number
  maPeriod: number
  maReady: boolean
  maLatest: number | null
  maSampleCount: number
}

export interface MarketMethodRecord {
  priceField: string
  dailyChangePct: string
  intervalChange: string
  movingAverage: string
  volatility?: string
  rounding: string
}

export interface MarketIndicatorsSnapshot {
  componentId: 'market.indicators'
  schemaVersion: 1
  source: string
  symbol: string
  range: MarketRange
  inputSha256: string
  period: number
  method: MarketMethodRecord
  rows: MarketIndicatorRow[]
  summary: MarketSummary
  limitations: string[]
  snapshotSha256: string
  notice: string
}

export interface MarketSeriesPoint {
  date: string
  value: number | null
}

export interface MarketChartSeries {
  key: string
  label: string
  unit: string
  points: MarketSeriesPoint[]
}

export interface MarketChartRedraw {
  pointCount: number
  hasMovingAverage: boolean
  durationHintMs: number
}

export interface MarketChartSnapshot {
  componentId: 'market.chart'
  schemaVersion: 1
  kind: string
  source: string
  symbol: string
  range: MarketRange
  inputSha256: string
  sourceSnapshotSha256: string
  period: number
  categories: string[]
  series: MarketChartSeries[]
  summary: MarketSummary
  redraw: MarketChartRedraw
  notice: string
  snapshotSha256: string
}

export interface MarketParseResult<T> {
  value?: T
  error?: string
}

export interface MarketRecordContext {
  projectId: string
  componentId: string
  snapshotSha256: string
}

export type MarketCsvImportResult =
  | { ok: true; rows: MarketRow[]; notice: string }
  | { ok: false; rows: []; error: string }

export interface MarketInputDraftState {
  source: string
  symbol: string
  rows: MarketRow[]
  csvText: string
}

export function emptyMarketInputDraft(): MarketInputDraftState {
  return { source: '', symbol: '', rows: [], csvText: '' }
}

export function marketInputDraftFromFields(
  fields: { source: string; symbol: string; rows: MarketRow[] },
  csvText = '',
): MarketInputDraftState {
  return {
    source: fields.source,
    symbol: fields.symbol,
    rows: fields.rows.map(row => ({ ...row })),
    csvText,
  }
}

export function sameMarketInputFields(
  left: { source: string; symbol: string; rows: MarketRow[] },
  right: { source: string; symbol: string; rows: MarketRow[] },
): boolean {
  if (left.source.trim() !== right.source.trim() || left.symbol.trim() !== right.symbol.trim()) return false
  if (left.rows.length !== right.rows.length) return false
  for (let i = 0; i < left.rows.length; i++) {
    if (left.rows[i].date !== right.rows[i].date || left.rows[i].close !== right.rows[i].close) return false
  }
  return true
}

export function isMarketInputDraftDirty(draft: MarketInputDraftState, baseline: MarketInputDraftState): boolean {
  if (draft.source.trim() !== baseline.source.trim()) return true
  if (draft.symbol.trim() !== baseline.symbol.trim()) return true
  if (draft.csvText !== baseline.csvText) return true
  if (draft.rows.length !== baseline.rows.length) return true
  for (let i = 0; i < draft.rows.length; i++) {
    if (draft.rows[i].date !== baseline.rows[i].date || draft.rows[i].close !== baseline.rows[i].close) return true
  }
  return false
}

type PlainObject = Record<string, unknown>
type JsonReadResult = { value?: PlainObject; error?: string }

const RAW_INPUT_KEYS = new Set(['source', 'symbol', 'rows'])
const INPUT_SNAPSHOT_KEYS = new Set(['componentId', 'schemaVersion', 'source', 'symbol', 'range', 'rows', 'snapshotSha256', 'notice'])
const INDICATOR_KEYS = new Set(['componentId', 'schemaVersion', 'source', 'symbol', 'range', 'inputSha256', 'period', 'method', 'rows', 'summary', 'limitations', 'snapshotSha256', 'notice'])
const CHART_KEYS = new Set(['componentId', 'schemaVersion', 'kind', 'source', 'symbol', 'range', 'inputSha256', 'sourceSnapshotSha256', 'period', 'categories', 'series', 'summary', 'redraw', 'notice', 'snapshotSha256'])
const ROW_KEYS = new Set(['date', 'close'])
const INDICATOR_ROW_KEYS = new Set(['date', 'close', 'changePct', 'ma'])
const RANGE_KEYS = new Set(['startDate', 'endDate', 'count'])
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const HEX64 = /^[0-9a-f]{64}$/
const SENSITIVE_KEY = /(api[_-]?key|access[_-]?token|token|secret|password|passwd|authorization|auth|credential|cookie|session[_-]?id)/i
const SENSITIVE_VALUE = /(?:api[_-]?key|access[_-]?token|secret|password|passwd|authorization|bearer|credential|密码|口令|密钥|令牌|凭据)\s*[:=：]|\bsk-[A-Za-z0-9_-]{10,}\b|\bBearer\s+\S+|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b|:\/\/[^/\s@]+:[^/\s@]+@/i

function isRecord(value: unknown): value is PlainObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string): never {
  throw new MarketDataError(message)
}

function rejectSensitive(value: unknown): void {
  if (value === null || value === undefined) return
  if (Array.isArray(value)) {
    for (const item of value) rejectSensitive(item)
    return
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) fail('输入包含疑似凭据字段，请移除后再提交')
      rejectSensitive(item)
    }
    return
  }
  if (typeof value === 'string' && SENSITIVE_VALUE.test(value)) fail('输入包含疑似凭据，请移除后再提交')
}

function requireKeys(obj: PlainObject, allowed: Set<string>, message: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail(message)
  }
}

function readLabel(obj: PlainObject, key: string, label: string, max: number, missing: string): string {
  const value = obj[key]
  if (typeof value !== 'string') fail(missing)
  const trimmed = value.trim()
  if (!trimmed) fail(missing)
  if (trimmed.length > max) fail(`${label} ${key} 不能超过 ${max} 字符`)
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) fail(`${label} ${key} 包含非法控制字符`)
  if (SENSITIVE_VALUE.test(trimmed)) fail(`${label}包含疑似凭据，请移除后再提交`)
  return trimmed
}

function isRealDate(date: string): boolean {
  if (!DATE_PATTERN.test(date)) return false
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const day = Number(date.slice(8, 10))
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= days[month - 1]
}

function decimalScale(value: number): number {
  const text = value.toString().toLowerCase()
  if (!text.includes('e')) {
    const dot = text.indexOf('.')
    return dot < 0 ? 0 : text.length - dot - 1
  }
  const [mantissa, exponentText] = text.split('e')
  const exponent = Number(exponentText)
  const fraction = mantissa.includes('.') ? mantissa.split('.')[1].length : 0
  return Math.max(0, fraction - exponent)
}

function readPrice(value: unknown, index: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`第 ${index} 条行情收盘价须为数值`)
  if (value <= 0 || value > MARKET_MAX_PRICE || decimalScale(value) > 20) fail(`第 ${index} 条行情收盘价须为有限正数`)
  return value
}

function readRows(value: unknown): MarketRow[] {
  if (!Array.isArray(value)) fail('行情 rows 须为数组')
  if (value.length < MARKET_MIN_ROWS || value.length > MARKET_MAX_ROWS) fail(`行情需包含 ${MARKET_MIN_ROWS}–${MARKET_MAX_ROWS} 条记录`)
  const rows: MarketRow[] = []
  let previous = ''
  for (let i = 0; i < value.length; i++) {
    const index = i + 1
    const row = value[i]
    if (!isRecord(row)) fail(`第 ${index} 条行情须为对象`)
    rejectSensitive(row)
    requireKeys(row, ROW_KEYS, `第 ${index} 条行情仅支持 date、close 字段`)
    const date = row.date
    if (typeof date !== 'string' || !isRealDate(date)) fail(`第 ${index} 条行情日期须为真实日期，格式 YYYY-MM-DD`)
    if (previous && date <= previous) fail(`第 ${index} 条行情日期须晚于前一条且不能重复`)
    previous = date
    rows.push({ date, close: readPrice(row.close, index) })
  }
  return rows
}

export function normalizeMarketInput(value: unknown): MarketInput {
  if (!isRecord(value)) fail('行情数据须为 JSON 对象')
  rejectSensitive(value)
  requireKeys(value, RAW_INPUT_KEYS, '行情输入仅支持 source、symbol、rows 字段')
  const source = readLabel(value, 'source', '行情来源', 300, '请填写行情来源 source')
  const symbol = readLabel(value, 'symbol', '行情标的', 80, '请填写行情标的 symbol')
  const rows = readRows(value.rows)
  return { source, symbol, rows }
}

function parseObjectText(text: string, emptyMessage: string, invalidMessage: string, objectMessage: string): JsonReadResult {
  if (typeof text !== 'string' || !text.trim()) return { error: emptyMessage }
  if (text.length > MARKET_MAX_TEXT_LENGTH) return { error: `行情文本过大，请控制在 ${MARKET_MAX_ROWS} 条记录以内` }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { error: invalidMessage }
  }
  if (!isRecord(parsed)) return { error: objectMessage }
  try {
    rejectSensitive(parsed)
  } catch (error) {
    return { error: error instanceof Error ? error.message : '输入包含疑似凭据' }
  }
  return { value: parsed }
}

function readRange(value: unknown, rows: MarketRow[], message = '行情范围 range 与记录不一致，请重新保存上游结果'): MarketRange {
  if (!isRecord(value)) fail('行情范围 range 无效')
  rejectSensitive(value)
  requireKeys(value, RANGE_KEYS, '行情范围 range 仅支持 startDate、endDate、count 字段')
  const count = value.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count !== rows.length) fail(message)
  if (typeof value.startDate !== 'string' || typeof value.endDate !== 'string' || value.startDate !== rows[0].date || value.endDate !== rows[rows.length - 1].date) fail(message)
  return { startDate: rows[0].date, endDate: rows[rows.length - 1].date, count: rows.length }
}

function readBoolean(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') fail(message)
  return value
}

function readFiniteNumber(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(message)
  return value
}

function readInteger(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) fail(`${label}须为 ${min}–${max} 的整数`)
  return value
}

function readHash(obj: PlainObject, key: string, message: string): string {
  const value = obj[key]
  if (typeof value !== 'string' || !HEX64.test(value)) fail(message)
  return value
}

function readRangeFromRows(rows: MarketRow[]): MarketRange {
  return { startDate: rows[0].date, endDate: rows[rows.length - 1].date, count: rows.length }
}

function readSummary(value: unknown): MarketSummary {
  if (!isRecord(value)) fail('指标 summary 无效')
  const firstDate = value.firstDate
  const lastDate = value.lastDate
  if (typeof firstDate !== 'string' || !isRealDate(firstDate) || typeof lastDate !== 'string' || !isRealDate(lastDate)) fail('指标 summary 日期无效')
  const maLatest = value.maLatest
  if (maLatest !== null && (typeof maLatest !== 'number' || !Number.isFinite(maLatest))) fail('指标 summary.maLatest 须为数值或 null')
  return {
    firstDate,
    lastDate,
    count: readInteger(value.count, MARKET_MIN_ROWS, MARKET_MAX_ROWS, '指标 summary.count '),
    firstClose: readFiniteNumber(value.firstClose, '指标 summary.firstClose 须为数值'),
    lastClose: readFiniteNumber(value.lastClose, '指标 summary.lastClose 须为数值'),
    intervalChangeAbs: readFiniteNumber(value.intervalChangeAbs, '指标 summary.intervalChangeAbs 须为数值'),
    intervalChangePct: readFiniteNumber(value.intervalChangePct, '指标 summary.intervalChangePct 须为数值'),
    volatilityPct: readFiniteNumber(value.volatilityPct, '指标 summary.volatilityPct 须为数值'),
    maPeriod: readInteger(value.maPeriod, MARKET_MIN_PERIOD, MARKET_MAX_PERIOD, '指标 summary.maPeriod '),
    maReady: readBoolean(value.maReady, '指标 summary.maReady 须为布尔值'),
    maLatest,
    maSampleCount: readInteger(value.maSampleCount, 0, MARKET_MAX_ROWS, '指标 summary.maSampleCount '),
  }
}

function readMethod(value: unknown): MarketMethodRecord {
  if (!isRecord(value)) fail('指标 method 无效')
  for (const key of ['priceField', 'dailyChangePct', 'intervalChange', 'movingAverage', 'rounding']) {
    if (typeof value[key] !== 'string' || !(value[key] as string).trim()) fail('指标 method 口径说明不完整')
  }
  return {
    priceField: value.priceField as string,
    dailyChangePct: value.dailyChangePct as string,
    intervalChange: value.intervalChange as string,
    movingAverage: value.movingAverage as string,
    ...(typeof value.volatility === 'string' ? { volatility: value.volatility } : {}),
    rounding: value.rounding as string,
  }
}

export function parseMarketInputText(text: string): MarketParseResult<MarketInput> {
  const parsed = parseObjectText(text, '请填写或导入行情 JSON', '行情文本不是有效的 JSON', '行情数据须为 JSON 对象')
  if (parsed.error) return { error: parsed.error }
  const obj = parsed.value!
  try {
    if (obj.componentId !== undefined) {
      if (typeof obj.componentId !== 'string') fail('行情快照 componentId 无效')
      if (obj.componentId !== MARKET_INPUT) fail('请先保存有效的 market.input 行情快照')
      requireKeys(obj, INPUT_SNAPSHOT_KEYS, '已保存行情快照包含未知字段，请重新保存 market.input')
      if (obj.schemaVersion !== 1) fail('schemaVersion 须为 1')
      const source = readLabel(obj, 'source', '行情来源', 300, '请填写行情来源 source')
      const symbol = readLabel(obj, 'symbol', '行情标的', 80, '请填写行情标的 symbol')
      const rows = readRows(obj.rows)
      readRange(obj.range, rows)
      readHash(obj, 'snapshotSha256', '行情快照哈希 snapshotSha256 无效')
      if (obj.notice !== undefined && typeof obj.notice !== 'string') fail('行情快照 notice 无效')
      return { value: { source, symbol, rows } }
    }
    return { value: normalizeMarketInput(obj) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : '行情数据无效' }
  }
}

export function buildMarketInputPayload(input: MarketInput): string {
  const normalized = normalizeMarketInput(input)
  return JSON.stringify({ source: normalized.source, symbol: normalized.symbol, rows: normalized.rows })
}

function parseIndicatorRows(value: unknown): MarketIndicatorRow[] {
  if (!Array.isArray(value)) fail('指标 rows 须为数组')
  if (value.length < MARKET_MIN_ROWS || value.length > MARKET_MAX_ROWS) fail(`指标 rows 需包含 ${MARKET_MIN_ROWS}–${MARKET_MAX_ROWS} 条记录`)
  const rows: MarketIndicatorRow[] = []
  let previous = ''
  for (let i = 0; i < value.length; i++) {
    const index = i + 1
    const row = value[i]
    if (!isRecord(row)) fail(`第 ${index} 条指标数据须为对象`)
    rejectSensitive(row)
    requireKeys(row, INDICATOR_ROW_KEYS, `第 ${index} 条指标数据仅支持 date、close、changePct、ma 字段`)
    const date = row.date
    if (typeof date !== 'string' || !isRealDate(date)) fail(`第 ${index} 条行情日期须为真实日期，格式 YYYY-MM-DD`)
    if (previous && date <= previous) fail(`第 ${index} 条行情日期须晚于前一条且不能重复`)
    previous = date
    const close = readPrice(row.close, index)
    const changePct = row.changePct
    if (changePct !== null && (typeof changePct !== 'number' || !Number.isFinite(changePct))) fail(`第 ${index} 条指标数据 changePct 须为数值或 null`)
    const ma = row.ma
    if (ma !== null && (typeof ma !== 'number' || !Number.isFinite(ma))) fail(`第 ${index} 条指标数据 ma 须为数值或 null`)
    rows.push({ date, close, changePct: changePct as number | null, ma: ma as number | null })
  }
  return rows
}

export function parseIndicatorsText(text: string): MarketParseResult<MarketIndicatorsSnapshot> {
  const parsed = parseObjectText(text, '等待 market.input 的已保存行情快照。', '指标文本不是有效的 JSON', '指标数据须为 JSON 对象')
  if (parsed.error) return { error: parsed.error }
  const obj = parsed.value!
  try {
    if (obj.componentId !== MARKET_INDICATORS) fail('请先保存有效的 market.indicators 指标结果')
    requireKeys(obj, INDICATOR_KEYS, '已保存指标快照包含未知字段，请重新保存 market.indicators')
    if (obj.schemaVersion !== 1) fail('schemaVersion 须为 1')
    const source = readLabel(obj, 'source', '行情来源', 300, '请填写行情来源 source')
    const symbol = readLabel(obj, 'symbol', '行情标的', 80, '请填写行情标的 symbol')
    const period = readInteger(obj.period, MARKET_MIN_PERIOD, MARKET_MAX_PERIOD, '指标周期 period ')
    const inputSha256 = readHash(obj, 'inputSha256', '行情快照哈希 inputSha256 无效')
    const snapshotSha256 = readHash(obj, 'snapshotSha256', '指标快照哈希 snapshotSha256 无效')
    const method = readMethod(obj.method)
    const rows = parseIndicatorRows(obj.rows)
    const range = readRange(obj.range, rows.map(row => ({ date: row.date, close: row.close })))
    const summary = readSummary(obj.summary)
    if (!Array.isArray(obj.limitations) || obj.limitations.some(item => typeof item !== 'string')) fail('指标 limitations 须为字符串数组')
    if (obj.notice !== undefined && typeof obj.notice !== 'string') fail('指标 notice 无效')
    return {
      value: {
        componentId: MARKET_INDICATORS,
        schemaVersion: 1,
        source,
        symbol,
        range,
        inputSha256,
        period,
        method,
        rows,
        summary,
        limitations: obj.limitations as string[],
        snapshotSha256,
        notice: typeof obj.notice === 'string' ? obj.notice : '',
      },
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : '指标数据无效' }
  }
}

function parseChartSeries(value: unknown, categories: string[]): MarketChartSeries[] {
  if (!Array.isArray(value) || value.length < 3) fail('图表 series 须包含收盘价、均线与涨跌幅三条序列')
  const keys = new Set<string>()
  const result: MarketChartSeries[] = []
  for (const raw of value) {
    if (!isRecord(raw)) fail('图表 series 项须为对象')
    const key = raw.key
    if (typeof key !== 'string' || !key.trim() || keys.has(key)) fail('图表 series key 无效或重复')
    keys.add(key)
    if (typeof raw.label !== 'string' || !raw.label.trim() || typeof raw.unit !== 'string') fail('图表 series 标签无效')
    if (!Array.isArray(raw.points) || raw.points.length !== categories.length) fail(`图表序列 ${key} 点数与日期不一致`)
    const points: MarketSeriesPoint[] = []
    for (let i = 0; i < raw.points.length; i++) {
      const point = raw.points[i]
      if (!isRecord(point)) fail(`图表序列 ${key} 的第 ${i + 1} 个点无效`)
      if (point.date !== categories[i]) fail(`图表序列 ${key} 的第 ${i + 1} 个点日期与分类不一致`)
      const pointValue = point.value
      if (pointValue !== null && (typeof pointValue !== 'number' || !Number.isFinite(pointValue))) fail(`图表序列 ${key} 的第 ${i + 1} 个值须为数值或 null`)
      points.push({ date: point.date as string, value: pointValue as number | null })
    }
    result.push({ key, label: raw.label, unit: raw.unit, points })
  }
  for (const required of ['close', 'ma', 'changePct']) {
    if (!keys.has(required)) fail(`图表 series 缺少 ${required} 序列`)
  }
  return result
}

export function parseChartText(text: string): MarketParseResult<MarketChartSnapshot> {
  const parsed = parseObjectText(text, '等待 market.indicators 的已保存指标结果。', '图表文本不是有效的 JSON', '图表数据须为 JSON 对象')
  if (parsed.error) return { error: parsed.error }
  const obj = parsed.value!
  try {
    if (obj.componentId !== MARKET_CHART) fail('请先保存有效的 market.chart 图表结果')
    requireKeys(obj, CHART_KEYS, '已保存图表快照包含未知字段，请重新保存 market.chart')
    if (obj.schemaVersion !== 1) fail('schemaVersion 须为 1')
    if (obj.kind !== 'LINE_CHART') fail('图表 kind 须为 LINE_CHART')
    const source = readLabel(obj, 'source', '行情来源', 300, '请填写行情来源 source')
    const symbol = readLabel(obj, 'symbol', '行情标的', 80, '请填写行情标的 symbol')
    const period = readInteger(obj.period, MARKET_MIN_PERIOD, MARKET_MAX_PERIOD, '指标周期 period ')
    const inputSha256 = readHash(obj, 'inputSha256', '指标快照哈希 inputSha256 无效')
    const sourceSnapshotSha256 = readHash(obj, 'sourceSnapshotSha256', '行情快照哈希 sourceSnapshotSha256 无效')
    const snapshotSha256 = readHash(obj, 'snapshotSha256', '图表快照哈希 snapshotSha256 无效')
    if (!Array.isArray(obj.categories) || obj.categories.length < MARKET_MIN_ROWS || obj.categories.length > MARKET_MAX_ROWS) fail(`图表 categories 需包含 ${MARKET_MIN_ROWS}–${MARKET_MAX_ROWS} 个日期`)
    const categories: string[] = []
    let previous = ''
    for (const date of obj.categories) {
      if (typeof date !== 'string' || !isRealDate(date)) fail('图表 categories 须为真实日期')
      if (previous && date <= previous) fail('图表 categories 日期须严格升序且不重复')
      previous = date
      categories.push(date)
    }
    const series = parseChartSeries(obj.series, categories)
    const rowsForRange = categories.map(date => ({ date, close: 1 }))
    const range = readRange(obj.range, rowsForRange)
    const summary = readSummary(obj.summary)
    if (!isRecord(obj.redraw)) fail('图表 redraw 无效')
    const redraw: MarketChartRedraw = {
      pointCount: readInteger(obj.redraw.pointCount, MARKET_MIN_ROWS, MARKET_MAX_ROWS, '图表 redraw.pointCount '),
      hasMovingAverage: readBoolean(obj.redraw.hasMovingAverage, '图表 redraw.hasMovingAverage 须为布尔值'),
      durationHintMs: readInteger(obj.redraw.durationHintMs, 0, 60000, '图表 redraw.durationHintMs '),
    }
    if (redraw.pointCount !== categories.length) fail('图表 redraw.pointCount 与日期数量不一致')
    if (typeof obj.notice !== 'string') fail('图表 notice 无效')
    return {
      value: {
        componentId: MARKET_CHART,
        schemaVersion: 1,
        kind: 'LINE_CHART',
        source,
        symbol,
        range,
        inputSha256,
        sourceSnapshotSha256,
        period,
        categories,
        series,
        summary,
        redraw,
        notice: obj.notice,
        snapshotSha256,
      },
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : '图表数据无效' }
  }
}

/** 解析 CSV 文件或粘贴内容；支持日期,收盘价两列及可选表头。 */
export function parseMarketCsv(text: string): { rows?: MarketRow[]; error?: string } {
  try {
    if (typeof text !== 'string' || !text.trim()) fail('CSV 内容不能为空，请粘贴 date,close 两列数据')
    if (text.length > MARKET_MAX_TEXT_LENGTH) fail(`CSV 内容过大，请控制在 ${MARKET_MAX_ROWS} 条记录以内`)
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
    const rows: MarketRow[] = []
    let previous = ''
    let headerChecked = false
    for (let i = 0; i < lines.length; i++) {
      const lineNumber = i + 1
      const line = lines[i].trim()
      if (!line) continue
      const cells = line.includes('\t') && !line.includes(',') ? line.split('\t') : line.split(',')
      const clean = cells.map(cell => cell.trim().replace(/^"(.*)"$/, '$1').trim())
      if (!headerChecked) {
        headerChecked = true
        const first = clean[0]?.toLowerCase() ?? ''
        const second = clean[1]?.toLowerCase() ?? ''
        if (clean.length === 2 && (first === 'date' || first.includes('日期')) && (second === 'close' || second.includes('收盘'))) continue
      }
      if (clean.length !== 2) fail(`CSV 第 ${lineNumber} 行须为 date,close 两列`)
      const [date, closeText] = clean
      if (!isRealDate(date)) fail(`CSV 第 ${lineNumber} 行日期须为真实日期，格式 YYYY-MM-DD`)
      if (previous && date <= previous) fail(`CSV 第 ${lineNumber} 行日期须晚于前一条且不能重复`)
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(closeText)) fail(`CSV 第 ${lineNumber} 行收盘价须为数值`)
      const close = Number(closeText)
      if (!Number.isFinite(close) || close <= 0 || close > MARKET_MAX_PRICE || decimalScale(close) > 20) fail(`CSV 第 ${lineNumber} 行收盘价须为有限正数`)
      rows.push({ date, close })
      previous = date
      if (rows.length > MARKET_MAX_ROWS) fail(`CSV 行情需包含 ${MARKET_MIN_ROWS}–${MARKET_MAX_ROWS} 条记录`)
    }
    if (rows.length < MARKET_MIN_ROWS || rows.length > MARKET_MAX_ROWS) fail(`CSV 行情需包含 ${MARKET_MIN_ROWS}–${MARKET_MAX_ROWS} 条记录`)
    return { rows }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'CSV 解析失败' }
  }
}

export function rowsToCsv(rows: MarketRow[]): string {
  return ['date,close', ...rows.map(row => `${row.date},${row.close}`)].join('\n')
}

const SAMPLE_ROWS: MarketRow[] = [
  { date: '2026-01-05', close: 100 },
  { date: '2026-01-06', close: 101.2 },
  { date: '2026-01-07', close: 100.6 },
  { date: '2026-01-08', close: 102.4 },
  { date: '2026-01-09', close: 103.1 },
  { date: '2026-01-10', close: 102.75 },
  { date: '2026-01-11', close: 104.3 },
  { date: '2026-01-12', close: 105 },
  { date: '2026-01-13', close: 104.55 },
  { date: '2026-01-14', close: 106.2 },
  { date: '2026-01-15', close: 107.4 },
  { date: '2026-01-16', close: 106.85 },
  { date: '2026-01-17', close: 108.1 },
  { date: '2026-01-18', close: 109.25 },
  { date: '2026-01-19', close: 108.9 },
  { date: '2026-01-20', close: 110.35 },
  { date: '2026-01-21', close: 111.6 },
  { date: '2026-01-22', close: 110.95 },
  { date: '2026-01-23', close: 112.4 },
  { date: '2026-01-24', close: 113.2 },
]

/** 虚构行情样本：来源字段明确标记非真实行情，仅用于界面演练。 */
export function sampleMarketInput(): MarketInput {
  return {
    source: '虚构样本（非真实行情，仅用于演示）',
    symbol: 'FRAME-DEMO',
    rows: SAMPLE_ROWS.map(row => ({ ...row })),
  }
}

export function marketRange(rows: MarketRow[]): MarketRange | undefined {
  return rows.length ? readRangeFromRows(rows) : undefined
}

export function formatMarketNumber(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const fixed = value.toFixed(digits)
  return Number(fixed) === 0 ? (0).toFixed(digits) : fixed
}

export function formatMarketPct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  const fixed = Math.abs(value).toFixed(digits)
  return `${sign}${fixed}%`
}

/** 导入失败时显式返回空 rows，避免界面继续把旧行情当成新数据保存。 */
export function importMarketCsv(text: string, label: string): MarketCsvImportResult {
  const parsed = parseMarketCsv(text)
  if (parsed.error || !parsed.rows) {
    return { ok: false, rows: [], error: parsed.error ?? 'CSV 解析失败，请修正后重试。' }
  }
  return {
    ok: true,
    rows: parsed.rows,
    notice: `已从${label}解析 ${parsed.rows.length} 条行情，请填写新的来源说明与标的后再保存。`,
  }
}

export function isFictionalMarketData(source: string, symbol = ''): boolean {
  return /虚构|示例|演示|非真实|模拟|demo|sample|fake|mock/i.test(`${source ?? ''} ${symbol ?? ''}`)
}

export function marketVideoExtension(mime: string): string | undefined {
  const base = (mime || '').split(';')[0].trim().toLowerCase()
  if (base === 'video/webm') return 'webm'
  if (base === 'video/mp4') return 'mp4'
  if (base === 'video/ogg') return 'ogv'
  return undefined
}

export function marketRecordAssetSource(snapshotSha256: string, sourceSnapshotSha256: string): string {
  return `工作流 market.chart 动态图表预览（非成片）｜图表快照 ${snapshotSha256}｜行情快照 ${sourceSnapshotSha256}`
}

export function sameMarketRecordContext(left: MarketRecordContext, right: MarketRecordContext): boolean {
  return left.projectId === right.projectId
    && left.componentId === right.componentId
    && left.snapshotSha256 === right.snapshotSha256
}

export function truncateCanvasText(text: string, maxWidth: number, measure: (value: string) => number): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean || maxWidth <= 0) return ''
  if (measure(clean) <= maxWidth) return clean
  const ellipsis = '…'
  const chars = Array.from(clean)
  while (chars.length > 0 && measure(chars.join('') + ellipsis) > maxWidth) chars.pop()
  return chars.length ? chars.join('') + ellipsis : ''
}

export function wrapCanvasText(text: string, maxWidth: number, measure: (value: string) => number, maxLines = 2): string[] {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean || maxWidth <= 0 || maxLines <= 0) return []
  if (measure(clean) <= maxWidth) return [clean]
  const ellipsis = '…'
  const lines: string[] = []
  let current = ''
  for (const char of Array.from(clean)) {
    const next = current + char
    if (!current || measure(next) <= maxWidth) {
      current = next
      continue
    }
    lines.push(current)
    current = char
    if (lines.length >= maxLines) {
      const truncated = truncateCanvasText(lines[maxLines - 1] + current + ellipsis, maxWidth, measure)
      lines[maxLines - 1] = truncated
      return lines
    }
  }
  if (current) {
    if (lines.length < maxLines) lines.push(current)
    else lines[maxLines - 1] = truncateCanvasText(lines[maxLines - 1] + current + ellipsis, maxWidth, measure)
  }
  return lines
}
