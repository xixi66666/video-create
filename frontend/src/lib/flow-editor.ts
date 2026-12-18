import type {WorkflowComponent, WorkflowDefinition, WorkflowStep} from './workflows'

export const CARD_WIDTH = 210
export const CARD_HEIGHT = 100
export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 1.8
export const CONDITION_OPTIONS = [
  {id: 'ALWAYS', name: '始终适用'},
  {id: 'DOUYIN', name: '仅抖音'},
  {id: 'XIAOHONGSHU', name: '仅小红书'},
] as const
export const TEMPLATE_OPTIONS = [
  {id: 'SCREENCAST', name: '录屏讲解'},
  {id: 'REAL_PERSON', name: '真人出镜'},
  {id: 'AI_STORY', name: 'AI 叙事'},
] as const
export const STEP_NAME_MAX = 80
export const STEP_DESCRIPTION_MAX = 500
export const STEP_PROMPT_MAX = 2000
export const STEP_SOURCE_MAX = 300

const STEP_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ANCHOR_PATTERN = /^N(\d{2})$/

export interface FlowPoint {x: number; y: number}
export interface FlowView {x: number; y: number; zoom: number}
export interface FlowEdge {id: string; from: string; to: string}
export interface FlowRect {left: number; top: number; width: number; height: number}

export function isSafeStepId(id: unknown): boolean {
  return typeof id === 'string' && STEP_ID_PATTERN.test(id) && !FORBIDDEN_KEYS.has(id)
}

export function anchorOrder(nodeId: string | undefined): number | null {
  if (!nodeId) return null
  const match = ANCHOR_PATTERN.exec(nodeId)
  return match ? Number(match[1]) : null
}

export function componentMap(components: WorkflowComponent[]): Record<string, WorkflowComponent> {
  return Object.fromEntries(components.map(c => [c.id, c]))
}

export function cloneFlow<T extends WorkflowDefinition>(flow: T): T {
  return JSON.parse(JSON.stringify(flow)) as T
}

export function localUid(prefix: string): string {
  const uuid = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2, 12)
  return `${prefix}_${uuid}`
}

export function sanitizeStepBase(componentId: string): string {
  const cleaned = componentId.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^[^A-Za-z]+/, '')
  return (cleaned || 'step').slice(0, 40)
}

export function uniqueStepId(steps: WorkflowStep[], componentId: string): string {
  const base = sanitizeStepBase(componentId)
  const used = new Set(steps.map(s => s.id))
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base}_${index}`)) index++
  return `${base}_${index}`
}

export function clampCoord(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(10000, Math.max(0, Math.round(value)))
}

export function moveStepTo(steps: WorkflowStep[], stepId: string, x: number, y: number): WorkflowStep[] {
  return steps.map(step => step.id === stepId ? {...step, x: clampCoord(x), y: clampCoord(y)} : step)
}

export function createStep(components: WorkflowComponent[], steps: WorkflowStep[], component: WorkflowComponent, position: FlowPoint): WorkflowStep {
  if (!components.some(c => c.id === component.id)) throw new Error('组件不存在')
  return {
    id: uniqueStepId(steps, component.id),
    componentId: component.id,
    name: component.name.slice(0, STEP_NAME_MAX),
    x: clampCoord(position.x),
    y: clampCoord(position.y),
    dependsOn: [],
    ...(component.kind === 'NODE' ? {} : {condition: 'ALWAYS' as const}),
  }
}

export function addStep(flow: WorkflowDefinition, components: WorkflowComponent[], component: WorkflowComponent, position: FlowPoint): {flow: WorkflowDefinition; step: WorkflowStep} {
  const step = createStep(components, flow.steps, component, position)
  return {flow: {...flow, steps: [...flow.steps, step]}, step}
}

export function removeStep(steps: WorkflowStep[], stepId: string): WorkflowStep[] {
  return steps.filter(step => step.id !== stepId).map(step => ({
    ...step,
    dependsOn: step.dependsOn.filter(id => id !== stepId),
  }))
}

export interface FlowRoleOption {id:string;name:string}
export interface FlowModelChoice extends FlowRoleOption {capabilities?:string[]}
export interface FlowReferenceState {value:string;invalid:boolean;label:string}
export const MEDIA_QA_ROLES = ['TTS_QA','VISUAL_QA','VIDEO_QA'] as const

/** 仅保留工作台已登记且声明支持语言能力的模型，供节点覆盖引用选择。 */
export function selectableReasoningModels(models: FlowModelChoice[]): FlowRoleOption[] {
  return models.filter(model => Array.isArray(model.capabilities) && model.capabilities.includes('TEXT_REASONING')).map(({id,name}) => ({id,name}))
}

export function isRestrictedAgentRole(nodeId: string, originalRole: string | undefined): boolean {
  return nodeId === 'N17' || (!!originalRole && (MEDIA_QA_ROLES as readonly string[]).includes(originalRole))
}

/** 按现有校验规则给出节点可选的专家：N17 与媒体质检节点只能继承或使用原角色。 */
export function agentRoleOptions(nodeId: string, originalRole: string | undefined, agents: FlowRoleOption[]): FlowRoleOption[] {
  if (!isRestrictedAgentRole(nodeId, originalRole)) return agents
  if (!originalRole) return []
  return agents.filter(agent => agent.id === originalRole)
}

/** 原角色若不在可选范围（目录缺失、失去资格或校验不允许），保留原值并标记不可用，避免静默变为继承。 */
export function roleReferenceState(currentRole: string | undefined, options: FlowRoleOption[]): FlowReferenceState {
  if (!currentRole) return {value:'',invalid:false,label:''}
  const found = options.find(option => option.id === currentRole)
  if (found) return {value:currentRole,invalid:false,label:found.name}
  return {value:currentRole,invalid:true,label:`原角色不可用：${currentRole}`}
}

/** 原模型引用不在可选范围（档案缺失或不支持语言能力）时保留原值并明确标记，供用户清除。 */
export function modelReferenceState(currentModelId: string | undefined, options: FlowRoleOption[]): FlowReferenceState {
  if (!currentModelId) return {value:'',invalid:false,label:''}
  const found = options.find(option => option.id === currentModelId)
  if (found) return {value:currentModelId,invalid:false,label:found.name}
  return {value:currentModelId,invalid:true,label:`原模型不可用：${currentModelId}`}
}

/** 合并步骤字段；值为 undefined 的键会被真正移除，用于恢复继承或清空可选输入。 */
export function updateStep(steps: WorkflowStep[], stepId: string, patch: Partial<WorkflowStep>): WorkflowStep[] {
  return steps.map(step => {
    if (step.id !== stepId) return step
    const next: Record<string, unknown> = {...step}
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'id') continue
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    return next as unknown as WorkflowStep
  })
}

export function flowEdges(steps: WorkflowStep[]): FlowEdge[] {
  const ids = new Set(steps.map(s => s.id))
  const edges: FlowEdge[] = []
  for (const step of steps) {
    for (const dep of step.dependsOn) {
      if (ids.has(dep) && dep !== step.id) edges.push({id: `${dep}->${step.id}`, from: dep, to: step.id})
    }
  }
  return edges
}

export function ancestorsOf(steps: WorkflowStep[], stepId: string): Set<string> {
  const byId = new Map(steps.map(s => [s.id, s]))
  const seen = new Set<string>()
  const stack = [...(byId.get(stepId)?.dependsOn ?? [])]
  while (stack.length) {
    const id = stack.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    for (const dep of byId.get(id)?.dependsOn ?? []) stack.push(dep)
  }
  return seen
}

export interface DependencyResult {
  ok: boolean
  steps: WorkflowStep[]
  error?: string
}

/** 尝试给 toId 增加来自 fromId 的依赖；失败时返回原因且不改动原数组。规则与保存校验保持一致。 */
export function addDependency(steps: WorkflowStep[], components: WorkflowComponent[], fromId: string, toId: string): DependencyResult {
  if (fromId === toId) return {ok: false, steps, error: '步骤不能依赖自己'}
  const from = steps.find(s => s.id === fromId)
  const to = steps.find(s => s.id === toId)
  if (!from || !to) return {ok: false, steps, error: '依赖的步骤不存在'}
  if (to.dependsOn.includes(fromId)) return {ok: false, steps, error: '这条依赖已经存在'}
  const byComponent = componentMap(components)
  const fromComponent = byComponent[from.componentId]
  const toComponent = byComponent[to.componentId]
  if (fromComponent && toComponent) {
    const fromOrder = anchorOrder(fromComponent.nodeId)
    const toOrder = anchorOrder(toComponent.nodeId)
    if (fromOrder !== null && toOrder !== null && fromOrder > toOrder) {
      return {ok: false, steps, error: '不能依赖顺序更晚的步骤'}
    }
    if (fromComponent.kind === 'NODE' && (fromOrder === null || toOrder === null || fromOrder >= toOrder)) {
      return {ok: false, steps, error: '制作节点只能指向顺序更晚的步骤'}
    }
  }
  if (to.componentId === 'market.indicators') {
    if (from.componentId !== 'market.input' || to.dependsOn.length > 0) {
      return {ok: false, steps, error: '指标计算只能直接依赖一个行情输入步骤'}
    }
  }
  if (to.componentId === 'market.chart') {
    if (from.componentId !== 'market.indicators' || to.dependsOn.length > 0) {
      return {ok: false, steps, error: '图表生成只能直接依赖一个指标计算步骤'}
    }
  }
  if (ancestorsOf(steps, fromId).has(toId)) return {ok: false, steps, error: '新增依赖会形成环'}
  return {ok: true, steps: steps.map(s => s.id === toId ? {...s, dependsOn: [...s.dependsOn, fromId]} : s)}
}

export function removeDependency(steps: WorkflowStep[], fromId: string, toId: string): WorkflowStep[] {
  return steps.map(s => s.id === toId ? {...s, dependsOn: s.dependsOn.filter(id => id !== fromId)} : s)
}

export function renameFlow(flow: WorkflowDefinition, name: string): WorkflowDefinition {
  return {...flow, name: name.slice(0, 80)}
}

/** 复制任意版本为新的个人流程：新 ID、版本 1，步骤深拷贝。 */
export function copyAsPersonal(flow: WorkflowDefinition, userId: () => string = () => localUid('wf')): WorkflowDefinition {
  const copy = cloneFlow(flow)
  return {
    ...copy,
    id: userId(),
    name: flow.name.endsWith('（我的流程）') ? flow.name : `${flow.name}（我的流程）`.slice(0, 80),
    version: 1,
  }
}

/** 基于旧版或最新版生成待保存的下一版本，保留流程 ID 与历史版本。 */
export function nextVersionDraft(latestVersion: number, source: WorkflowDefinition): WorkflowDefinition {
  const copy = cloneFlow(source)
  return {...copy, version: latestVersion, steps: copy.steps.map(s => ({...s, dependsOn: [...s.dependsOn]}))}
}

export function versionsOf(all: WorkflowDefinition[], flowId: string): WorkflowDefinition[] {
  return all.filter(f => f.id === flowId).sort((a, b) => b.version - a.version)
}

export function latestPersonal(all: WorkflowDefinition[]): WorkflowDefinition[] {
  const map = new Map<string, WorkflowDefinition>()
  for (const flow of all) {
    if (!flow.id.startsWith('wf_')) continue
    const current = map.get(flow.id)
    if (!current || flow.version > current.version) map.set(flow.id, flow)
  }
  return [...map.values()]
}

export function flowMatches(flow: WorkflowDefinition, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [flow.name, flow.description, flow.id, ...flow.steps.map(s => s.name)].join(' ').toLowerCase().includes(q)
}

export function cloneDraft(flow: WorkflowDefinition): WorkflowDefinition {
  return cloneFlow(flow)
}

export function sameFlow(a: WorkflowDefinition, b: WorkflowDefinition): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100))
}

export function zoomAt(view: FlowView, nextZoom: number, center: FlowPoint): FlowView {
  const zoom = clampZoom(nextZoom)
  const ratio = zoom / view.zoom
  return {zoom, x: center.x - (center.x - view.x) * ratio, y: center.y - (center.y - view.y) * ratio}
}

/** 把屏幕坐标换算为画布世界坐标，用于拖拽与放置。 */
export function screenToCanvas(client: FlowPoint, rect: FlowRect, view: FlowView): FlowPoint {
  return {x: (client.x - rect.left - view.x) / view.zoom, y: (client.y - rect.top - view.y) / view.zoom}
}

export function stepBounds(steps: WorkflowStep[]): {minX: number; minY: number; maxX: number; maxY: number; width: number; height: number} {
  if (!steps.length) return {minX: 80, minY: 80, maxX: 80 + CARD_WIDTH, maxY: 80 + CARD_HEIGHT, width: CARD_WIDTH, height: CARD_HEIGHT}
  const minX = Math.min(...steps.map(s => s.x))
  const minY = Math.min(...steps.map(s => s.y))
  const maxX = Math.max(...steps.map(s => s.x + CARD_WIDTH))
  const maxY = Math.max(...steps.map(s => s.y + CARD_HEIGHT))
  return {minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY}
}

/** 计算适配视图，使全部步骤落在可视区域内并留出内边距。 */
export function fitView(steps: WorkflowStep[], width: number, height: number, padding = 48): FlowView {
  if (!steps.length || width <= 0 || height <= 0) return {x: 0, y: 0, zoom: 1}
  const bounds = stepBounds(steps)
  const zoom = clampZoom(Math.min((width - padding * 2) / bounds.width, (height - padding * 2) / bounds.height, 1.2))
  const x = (width - bounds.width * zoom) / 2 - bounds.minX * zoom
  const y = (height - bounds.height * zoom) / 2 - bounds.minY * zoom
  return {x, y, zoom}
}

function overlapsStep(steps: WorkflowStep[], x: number, y: number, gap = 16): boolean {
  return steps.some(s => !(x + CARD_WIDTH + gap <= s.x || s.x + CARD_WIDTH + gap <= x || y + CARD_HEIGHT + gap <= s.y || s.y + CARD_HEIGHT + gap <= y))
}

/** 在当前可见区域内寻找不重叠的落点；可见区域放不下时放到下方，由画布平移到新卡片。 */
export function nextDropPosition(steps: WorkflowStep[], view: FlowView, width: number, height: number, margin = 20): FlowPoint {
  const zoom = view.zoom || 1
  const left = -view.x / zoom
  const top = -view.y / zoom
  const right = (width - view.x) / zoom
  const bottom = (height - view.y) / zoom
  const minX = left + margin
  const maxX = right - CARD_WIDTH - margin
  const minY = top + margin
  const maxY = bottom - CARD_HEIGHT - margin
  const centerX = maxX >= minX ? (minX + maxX) / 2 : left + margin
  const centerY = maxY >= minY ? (minY + maxY) / 2 : top + margin
  if (maxX >= minX && maxY >= minY) {
    const stepX = CARD_WIDTH + 28
    const stepY = CARD_HEIGHT + 28
    const cols = Math.max(1, Math.floor((maxX - minX) / stepX) + 1)
    const rows = Math.max(1, Math.floor((maxY - minY) / stepY) + 1)
    const positions: {x: number; y: number; d: number}[] = []
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = cols === 1 ? clampCoord(centerX) : clampCoord(minX + col * ((maxX - minX) / (cols - 1)))
        const y = rows === 1 ? clampCoord(centerY) : clampCoord(minY + row * ((maxY - minY) / (rows - 1)))
        positions.push({x, y, d: Math.hypot(x - centerX, y - centerY)})
      }
    }
    positions.sort((a, b) => a.d - b.d)
    for (const pos of positions) {
      if (!overlapsStep(steps, pos.x, pos.y)) return {x: pos.x, y: pos.y}
    }
  }
  if (steps.length) {
    const lowest = Math.max(...steps.map(s => s.y + CARD_HEIGHT))
    const beside = {x: clampCoord(minX), y: clampCoord(lowest + 32)}
    if (beside.y <= 10000 - CARD_HEIGHT) return beside
  }
  return {x: clampCoord(minX), y: clampCoord(minY)}
}

/** 平移视图使指定步骤完整可见，保持当前缩放。 */
export function ensureStepVisible(view: FlowView, step: FlowPoint, width: number, height: number, margin = 18): FlowView {
  if (width <= 0 || height <= 0) return view
  let x = view.x, y = view.y
  const z = view.zoom || 1
  const left = step.x * z + x, top = step.y * z + y
  const right = left + CARD_WIDTH * z, bottom = top + CARD_HEIGHT * z
  if (left < margin) x += margin - left
  else if (right > width - margin) x -= right - (width - margin)
  if (top < margin) y += margin - top
  else if (bottom > height - margin) y -= bottom - (height - margin)
  return x === view.x && y === view.y ? view : {...view, x, y}
}

export function keyboardMove(position: FlowPoint, key: string, shift = false): FlowPoint | null {
  const step = shift ? 50 : 16
  if (key === 'ArrowLeft') return {x: clampCoord(position.x - step), y: clampCoord(position.y)}
  if (key === 'ArrowRight') return {x: clampCoord(position.x + step), y: clampCoord(position.y)}
  if (key === 'ArrowUp') return {x: clampCoord(position.x), y: clampCoord(position.y - step)}
  if (key === 'ArrowDown') return {x: clampCoord(position.x), y: clampCoord(position.y + step)}
  return null
}
