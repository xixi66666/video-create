/** 配音工作台「用台词试听」纯逻辑：样本历史、旧服务差集定位、时间与下载名。 */

export interface AuditionSample {
  file: string
  createdAt?: string
}

export interface AuditionRoleLike {
  id: string
  name?: string
  version?: string | null
  selected?: number | null
  samples?: AuditionSample[]
}

export interface AuditionGeneratedNote {
  text?: string
  createdAt?: string
}

export interface AuditionHistoryItem {
  file: string
  createdAt?: string
  text?: string
}

export interface AuditionJob {
  id: string
  role: string
  status: 'queued' | 'running' | 'done' | 'failed'
  message: string
  sampleFile: string
}

export interface AuditionTargetResolution {
  file: string
  sample: AuditionSample | null
  source: 'sampleFile' | 'diff' | ''
  ambiguous: boolean
}

/** 作品链接初次加载：仅当作品只绑定了一个声音角色、版本匹配且角色已定档时返回该角色 ID。 */
export function projectLinkedVoiceId(cast: unknown, voices: unknown): string {
  if (!Array.isArray(cast) || !cast.length || !Array.isArray(voices)) return ''
  const versionsByRole = new Map<string, Set<string>>()
  for (const entry of cast) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return ''
    const source = entry as Record<string, unknown>
    const roleId = typeof source.roleId === 'string' ? source.roleId.trim() : ''
    if (!roleId) continue
    const version = typeof source.version === 'string' ? source.version.trim() : ''
    if (!version) return ''
    const versions = versionsByRole.get(roleId) ?? new Set<string>()
    versions.add(version)
    versionsByRole.set(roleId, versions)
  }
  if (versionsByRole.size !== 1) return ''
  const [roleId, versions] = [...versionsByRole.entries()][0]
  if (versions.size !== 1) return ''
  const castVersion = [...versions][0]
  const voice = voices.find(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    return (item as Record<string, unknown>).id === roleId
  }) as Record<string, unknown> | undefined
  if (!voice) return ''
  const version = typeof voice.version === 'string' ? voice.version.trim() : ''
  const selected = typeof voice.selected === 'number' && Number.isFinite(voice.selected) && voice.selected > 0
  if (!selected || !version || version !== castVersion) return ''
  return roleId
}

function validTimeValue(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  return Number.isFinite(Date.parse(trimmed)) ? trimmed : ''
}

export function readSampleFile(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function normalizeSamples(raw: unknown): AuditionSample[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const items: AuditionSample[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const source = item as Record<string, unknown>
    if (typeof source.file !== 'string') continue
    const file = source.file.trim()
    if (!file || seen.has(file)) continue
    seen.add(file)
    const createdAt = validTimeValue(source.createdAt)
    items.push(createdAt ? { file, createdAt } : { file })
  }
  return items
}

export function sampleFiles(raw: unknown): string[] {
  return normalizeSamples(raw).map(item => item.file)
}

/** 旧服务无 sampleFile 时，只接受同角色提交前后样本的唯一新增差集。 */
export function findNewSample(beforeFiles: unknown, afterSamples: unknown): AuditionSample | null {
  const before = new Set<string>()
  if (Array.isArray(beforeFiles)) {
    for (const file of beforeFiles) {
      if (typeof file === 'string' && file.trim()) before.add(file.trim())
    }
  }
  const added = normalizeSamples(afterSamples).filter(item => !before.has(item.file))
  return added.length === 1 ? added[0] : null
}

export function resolveAuditionTarget(sampleFile: unknown, beforeFiles: unknown, afterSamples: unknown): AuditionTargetResolution {
  const samples = normalizeSamples(afterSamples)
  const hint = readSampleFile(sampleFile)
  if (hint) {
    return { file: hint, sample: samples.find(item => item.file === hint) ?? null, source: 'sampleFile', ambiguous: false }
  }
  const before = new Set<string>()
  if (Array.isArray(beforeFiles)) {
    for (const file of beforeFiles) {
      if (typeof file === 'string' && file.trim()) before.add(file.trim())
    }
  }
  const added = samples.filter(item => !before.has(item.file))
  if (added.length === 1) {
    return { file: added[0].file, sample: added[0], source: 'diff', ambiguous: false }
  }
  return { file: '', sample: null, source: '', ambiguous: added.length > 1 }
}

export function parseAuditionJob(raw: unknown): AuditionJob | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  const id = typeof source.id === 'string' ? source.id.trim() : ''
  const status = source.status
  if (!id || (status !== 'queued' && status !== 'running' && status !== 'done' && status !== 'failed')) return null
  return {
    id,
    role: typeof source.role === 'string' ? source.role : '',
    status,
    message: typeof source.message === 'string' ? source.message.trim() : '',
    sampleFile: readSampleFile(source.sampleFile),
  }
}

export function collapseAuditionText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

export function formatAuditionTime(value: unknown): string {
  const valid = validTimeValue(value)
  if (!valid) return ''
  const date = new Date(valid)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (number: number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatAuditionClock(seconds: unknown): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '--:--'
  const total = Math.floor(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function auditionDurationLabel(seconds: unknown): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return ''
  return `时长 ${formatAuditionClock(seconds)}`
}

/** 历史项可访问名带序号，旧数据无 createdAt 时不附时间。 */
export function auditionHistoryAriaLabel(item: AuditionHistoryItem, index: number): string {
  const sequence = Number.isInteger(index) && index >= 0 ? index + 1 : 1
  const label = collapseAuditionText(item?.text) || '历史试听'
  const time = formatAuditionTime(item?.createdAt)
  return `试听 ${sequence}：${label}${time ? `，${time}` : ''}`
}

/** 角色详情里也隐藏随机生成的长十六进制文件名，保留用户可识别的具名样本。 */
export function sampleDisplayLabel(file: unknown, index?: number): string {
  const name = typeof file === 'string' ? file.trim() : ''
  if (!name) return '试听样本'
  const base = name.replace(/\.[a-z0-9]+$/i, '')
  if (/^[0-9a-f]{24,}$/i.test(base)) {
    return typeof index === 'number' && index >= 0 ? `试听样本 ${index + 1}` : '试听样本'
  }
  return name
}

export function auditionDownloadName(roleName: unknown, createdAt?: unknown): string {
  const raw = typeof roleName === 'string' ? roleName.trim() : ''
  const safe = raw.replace(/[\\/:*?"<>|\r\n]+/g, '_').replace(/\s+/g, ' ').slice(0, 60).trim() || '配音角色'
  const valid = validTimeValue(createdAt)
  if (!valid) return `${safe}-试听.wav`
  const date = new Date(valid)
  if (!Number.isFinite(date.getTime())) return `${safe}-试听.wav`
  const pad = (number: number) => String(number).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
  return `${safe}-试听-${stamp}.wav`
}

export function auditionNoteKey(roleId: string, file: string): string {
  return `${roleId}\u0000${file}`
}

export function roleAuditionNotes(all: Record<string, AuditionGeneratedNote> | null | undefined, roleId: string): Record<string, AuditionGeneratedNote> {
  const result: Record<string, AuditionGeneratedNote> = {}
  if (!all || !roleId) return result
  const prefix = `${roleId}\u0000`
  for (const [key, note] of Object.entries(all)) {
    if (key.startsWith(prefix)) result[key.slice(prefix.length)] = note
  }
  return result
}

/** 服务端样本已按新到旧返回，保持其顺序；仅在本地新生成样本尚未出现在列表时前置。旧样本不补造时间或台词。 */
export function buildAuditionHistory(samples: unknown, generated?: Record<string, AuditionGeneratedNote> | null): AuditionHistoryItem[] {
  const normalized = normalizeSamples(samples)
  const seen = new Set<string>()
  const items: AuditionHistoryItem[] = []
  for (const sample of normalized) {
    seen.add(sample.file)
    const note = generated?.[sample.file]
    const noteCreatedAt = validTimeValue(note?.createdAt)
    const createdAt = sample.createdAt ?? (noteCreatedAt || undefined)
    const text = collapseAuditionText(note?.text)
    items.push({
      file: sample.file,
      ...(createdAt ? { createdAt } : {}),
      ...(text ? { text } : {}),
    })
  }
  const extras: AuditionHistoryItem[] = []
  if (generated) {
    for (const [file, note] of Object.entries(generated)) {
      const name = file.trim()
      if (!name || seen.has(name)) continue
      const createdAt = validTimeValue(note?.createdAt)
      const text = collapseAuditionText(note?.text)
      extras.push({
        file: name,
        ...(createdAt ? { createdAt } : {}),
        ...(text ? { text } : {}),
      })
    }
  }
  extras.reverse()
  return [...extras, ...items]
}
