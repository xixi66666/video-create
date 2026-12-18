import {
  latestWorkflows,
  stepStatus,
  workflowBlockers,
  workflowComponents,
  workflowPresets,
  type WorkflowBaseTemplate,
  type WorkflowComponent,
  type WorkflowComponentKind,
  type WorkflowCondition,
  type WorkflowDefinition,
  type WorkflowResult,
  type WorkflowStep,
  type WorkflowStepStatus,
} from './workflows.ts'
import type {Project, WorkspaceState} from './domain.ts'

/** 工作流选用与专业制作页面的纯逻辑辅助，不读写存储。 */

export const componentKindNames: Record<WorkflowComponentKind, string> = {
  INPUT: '输入材料',
  PROGRAM: '程序计算',
  REVIEW: '人工确认',
  NODE: '固定节点',
}

export const workflowStatusNames: Record<WorkflowStepStatus, string> = {
  READY: '可执行',
  BLOCKED: '被阻塞',
  COMPLETED: '已完成',
  SKIPPED: '不适用',
  NEEDS_REVALIDATION: '需重新验证',
}

export const baseTemplateNames: Record<WorkflowBaseTemplate, string> = {
  SCREENCAST: '录屏解说',
  REAL_PERSON: '真人口播',
  AI_STORY: 'AI 故事',
}

export const conditionNames: Record<WorkflowCondition, string> = {
  ALWAYS: '全部平台',
  DOUYIN: '仅抖音',
  XIAOHONGSHU: '仅小红书',
}

export interface WorkflowOption {
  key: string
  id: string
  name: string
  description: string
  version: number
  baseTemplate: WorkflowBaseTemplate
  preset: boolean
  stepCount: number
}

export function workflowOptionKey(id: string, version: number): string {
  return `${id}@${version}`
}

export function findWorkflowVersion(state: WorkspaceState, id: string, version: number): WorkflowDefinition | undefined {
  if (!id || !Number.isInteger(version) || version < 1) return undefined
  const preset = workflowPresets.find(flow => flow.id === id && flow.version === version)
  if (preset) return preset
  return (state.workflows ?? []).find(flow => !!flow && flow.id === id && flow.version === version)
}

/** 新建弹窗可选列表：四套预设与全部自建工作流的最新版。 */
export function workflowOptions(state: WorkspaceState): WorkflowOption[] {
  const presetIds = new Set(workflowPresets.map(flow => flow.id))
  return latestWorkflows(state).map(flow => ({
    key: workflowOptionKey(flow.id, flow.version),
    id: flow.id,
    name: flow.name,
    description: flow.description,
    version: flow.version,
    baseTemplate: flow.baseTemplate,
    preset: presetIds.has(flow.id),
    stepCount: flow.steps?.length ?? 0,
  }))
}

export interface WorkflowSelection {
  key: string
  flow?: WorkflowDefinition
  error?: string
}

/** 解析弹窗外部传入的 workflowId / workflowVersion；找不到时明确报错，不静默回退。 */
export function resolveWorkflowSelection(state: WorkspaceState, workflowId?: string, workflowVersion?: number): WorkflowSelection {
  const id = typeof workflowId === 'string' ? workflowId.trim() : ''
  if (!id) return {key: ''}
  if (workflowVersion === undefined || workflowVersion === null) {
    const latest = latestWorkflows(state).find(flow => flow.id === id)
    if (!latest) return {key: '', error: `找不到所选工作流：${id}`}
    return {key: workflowOptionKey(latest.id, latest.version), flow: latest}
  }
  const flow = findWorkflowVersion(state, id, workflowVersion)
  if (flow) return {key: workflowOptionKey(flow.id, flow.version), flow}
  const exists = workflowPresets.some(item => item.id === id) || (state.workflows ?? []).some(item => item?.id === id)
  return {
    key: '',
    error: exists ? `找不到工作流「${id}」的 v${workflowVersion} 版，请刷新后重试` : `找不到所选工作流：${id}`,
  }
}

export function resolveWorkflowKey(state: WorkspaceState, key: string): WorkflowDefinition | undefined {
  if (!key) return undefined
  const at = key.lastIndexOf('@')
  if (at <= 0) return undefined
  const id = key.slice(0, at)
  const version = Number(key.slice(at + 1))
  return findWorkflowVersion(state, id, version)
}

export interface NewProjectForm {
  id: string
  title: string
  brief: string
  template: string
  budget: number
  platforms: string[]
}

/** 组装 CREATE_PROJECT payload：仅选择工作流时附带 workflowId/workflowVersion，并以工作流模板为准。 */
export function buildCreateProjectPayload(form: NewProjectForm, flow?: WorkflowDefinition): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: form.id,
    title: form.title,
    brief: form.brief,
    template: flow ? flow.baseTemplate : form.template,
    budget: form.budget,
    platforms: [...form.platforms],
  }
  if (flow) {
    payload.workflowId = flow.id
    payload.workflowVersion = flow.version
  }
  return payload
}

export function componentFor(componentId: string): WorkflowComponent | undefined {
  return workflowComponents.find(component => component.id === componentId)
}

export function stepComponent(step: WorkflowStep): WorkflowComponent | undefined {
  return componentFor(step.componentId)
}

export function isNodeStep(step: WorkflowStep): boolean {
  return stepComponent(step)?.kind === 'NODE'
}

export function stepCondition(step: WorkflowStep): WorkflowCondition {
  return step.condition ?? 'ALWAYS'
}

export function conditionApplies(step: WorkflowStep, platforms: string[]): boolean {
  const condition = stepCondition(step)
  return condition === 'ALWAYS' || platforms.includes(condition)
}

export function findFlowStep(flow: WorkflowDefinition | undefined, stepId: string): WorkflowStep | undefined {
  return flow?.steps?.find(step => step.id === stepId)
}

export function stepAnchor(step: WorkflowStep): string {
  return stepComponent(step)?.nodeId ?? ''
}

/** 平台条件不适用但尚未留下有效不适用记录。 */
export function conditionSkipPending(project: Project, step: WorkflowStep): boolean {
  if (isNodeStep(step)) return false
  if (conditionApplies(step, project.platforms)) return false
  const result = project.workflowResults?.[step.id]
  return !(result?.status === 'SKIPPED' && typeof result.reason === 'string' && result.reason.trim().length > 0)
}

export interface DependencyRow {
  id: string
  name: string
  anchor: string
  kind: WorkflowComponentKind | ''
  isNode: boolean
  status: WorkflowStepStatus
  currentRevision: number
  recordedRevision?: number
  changed: boolean
}

function currentStepRevision(project: Project, step: WorkflowStep): number {
  const component = stepComponent(step)
  if (component?.kind === 'NODE') return project.nodes?.[component.nodeId]?.revision ?? 0
  return project.workflowResults?.[step.id]?.revision ?? 0
}

function recordedDependencyRevision(project: Project, step: WorkflowStep, dep: WorkflowStep): number | undefined {
  const component = stepComponent(step)
  if (component?.kind === 'NODE') {
    const node = project.nodes?.[component.nodeId]
    if (!node) return undefined
    // 工作流额外依赖按前置步骤 ID（含 NODE）记录在 workflowDependencies；旧数据回退原节点依赖。
    const recorded = node.workflowDependencies?.[dep.id]
    if (typeof recorded === 'number' && Number.isFinite(recorded)) return recorded
    const depComponent = stepComponent(dep)
    const legacyKey = depComponent?.kind === 'NODE' ? depComponent.nodeId : dep.id
    const legacy = node.dependencies?.[legacyKey]
    return typeof legacy === 'number' && Number.isFinite(legacy) ? legacy : undefined
  }
  const result = project.workflowResults?.[step.id]
  const value = result?.dependencies?.[dep.id]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 列出步骤的直接前置、当前版本及结果记录的版本，用于展示前后步骤版本与失效提醒。 */
export function dependencyRows(project: Project, step: WorkflowStep): DependencyRow[] {
  const flow = project.workflow
  if (!flow) return []
  return (step.dependsOn ?? []).map(depId => {
    const dep = findFlowStep(flow, depId)
    if (!dep) {
      return {
        id: depId,
        name: depId,
        anchor: '',
        kind: '',
        isNode: false,
        status: 'BLOCKED' as WorkflowStepStatus,
        currentRevision: 0,
        recordedRevision: undefined,
        changed: false,
      }
    }
    const component = stepComponent(dep)
    const currentRevision = currentStepRevision(project, dep)
    const recordedRevision = recordedDependencyRevision(project, step, dep)
    return {
      id: dep.id,
      name: dep.name,
      anchor: component?.nodeId ?? '',
      kind: component?.kind ?? '',
      isNode: component?.kind === 'NODE',
      status: stepStatus(project, dep),
      currentRevision,
      recordedRevision,
      changed: recordedRevision !== undefined && recordedRevision !== currentRevision,
    }
  })
}

export function downstreamSteps(flow: WorkflowDefinition | undefined, stepId: string, transitive = false): WorkflowStep[] {
  if (!flow) return []
  const result = new Map<string, WorkflowStep>()
  let frontier = new Set([stepId])
  while (frontier.size) {
    const next = new Set<string>()
    for (const step of flow.steps ?? []) {
      if (result.has(step.id)) continue
      if ((step.dependsOn ?? []).some(depId => frontier.has(depId))) {
        result.set(step.id, step)
        next.add(step.id)
      }
    }
    if (!transitive) break
    frontier = next
  }
  return [...result.values()]
}

/** 专业步骤的阻塞原因；NODE 复用工作流阻塞判断 workflowBlockers。 */
export function stepBlockers(project: Project, step: WorkflowStep): string[] {
  const component = stepComponent(step)
  if (!component) return ['工作流组件不存在']
  if (component.kind === 'NODE') return workflowBlockers(project, component.nodeId)
  const result = project.workflowResults?.[step.id]
  const messages: string[] = []
  const add = (text: string) => {
    if (text && !messages.includes(text)) messages.push(text)
  }
  if (!conditionApplies(step, project.platforms)) {
    add(conditionSkipPending(project, step)
      ? `平台条件「${conditionNames[stepCondition(step)]}」不适用，请记录不适用理由`
      : result?.reason?.trim() || `平台条件「${conditionNames[stepCondition(step)]}」不适用`)
    return messages
  }
  const status = stepStatus(project, step)
  if (status === 'COMPLETED' || status === 'SKIPPED') return messages
  if (status === 'NEEDS_REVALIDATION') {
    add(result?.reason?.trim() || '前置步骤或平台条件已变化，需重新验证并重新运行')
  }
  for (const row of dependencyRows(project, step)) {
    if (row.status === 'COMPLETED' || row.status === 'SKIPPED') continue
    if (row.status === 'NEEDS_REVALIDATION') add(`请先重新验证前置步骤「${row.name}」`)
    else if (row.kind === '') add(`缺少前置步骤：${row.name}`)
    else add(`等待前置步骤「${row.name}」`)
  }
  if (status === 'BLOCKED' && !messages.length) add('等待前置步骤完成')
  return messages
}

/** 当前是否真的可以操作该步骤：过期专业步骤仅在上游全部有效时允许重新运行。 */
export function isStepActionable(project: Project, step: WorkflowStep): boolean {
  const component = stepComponent(step)
  if (!component) return false
  const status = stepStatus(project, step)
  if (component.kind === 'NODE') return status === 'READY' || status === 'NEEDS_REVALIDATION'
  if (conditionSkipPending(project, step)) return true
  if (!conditionApplies(step, project.platforms)) return false
  if (status === 'READY') return true
  if (status !== 'NEEDS_REVALIDATION') return false
  return (step.dependsOn ?? []).every(depId => {
    const dep = findFlowStep(project.workflow, depId)
    if (!dep) return false
    const depStatus = stepStatus(project, dep)
    return depStatus === 'COMPLETED' || depStatus === 'SKIPPED'
  })
}

/** 下一步真正可操作的步骤；全部完成或全部受阻时返回空，不再兜底推荐第一步。 */
export function actionableStepId(project: Project): string {
  const steps = project.workflow?.steps ?? []
  if (!steps.length) return ''
  const actionable = steps.filter(step => isStepActionable(project, step))
  const find = (predicate: (step: WorkflowStep) => boolean) => actionable.find(predicate)?.id
  return find(step => !isNodeStep(step) && stepStatus(project, step) === 'READY')
    || find(step => !isNodeStep(step) && stepStatus(project, step) === 'NEEDS_REVALIDATION')
    || find(step => conditionSkipPending(project, step))
    || find(step => stepStatus(project, step) === 'READY')
    || find(step => stepStatus(project, step) === 'NEEDS_REVALIDATION')
    || ''
}

/** 默认展开时突出可操作专业步骤；没有可操作项时选中第一个未完成步骤供查看阻塞原因。 */
export function pickInitialStepId(project: Project): string {
  const steps = project.workflow?.steps ?? []
  if (!steps.length) return ''
  const actionable = actionableStepId(project)
  if (actionable) return actionable
  return steps.find(step => {
    const status = stepStatus(project, step)
    return status !== 'COMPLETED' && status !== 'SKIPPED'
  })?.id ?? ''
}

export interface WorkflowSummary {
  total: number
  professionalTotal: number
  professionalDone: number
  invalid: number
  pending: number
  actionableStepId: string
  nextStep?: WorkflowStep
}

export function workflowSummary(project: Project): WorkflowSummary {
  const flow = project.workflow
  const steps = flow?.steps ?? []
  let professionalTotal = 0
  let professionalDone = 0
  let invalid = 0
  for (const step of steps) {
    const status = stepStatus(project, step)
    if (status === 'NEEDS_REVALIDATION') invalid++
    if (!isNodeStep(step)) {
      professionalTotal++
      if (status === 'COMPLETED' || status === 'SKIPPED') professionalDone++
    }
  }
  const nextActionable = actionableStepId(project)
  return {
    total: steps.length,
    professionalTotal,
    professionalDone,
    invalid,
    pending: professionalTotal - professionalDone,
    actionableStepId: nextActionable,
    nextStep: findFlowStep(flow, nextActionable),
  }
}

export interface NodeWorkflowOverride {
  step?: WorkflowStep
  role?: string
  modelId?: string
  roleOverridden: boolean
  modelOverridden: boolean
}

/** 读取工作流对某个固定 NODE 的角色与模型覆盖（只引用已有 ID，由服务端最终校验）。 */
export function nodeWorkflowOverride(project: Project, nodeId: string): NodeWorkflowOverride {
  const steps = project.workflow?.steps ?? []
  const step = steps.find(item => {
    const component = stepComponent(item)
    return component?.kind === 'NODE' && component.nodeId === nodeId
  })
  const role = typeof step?.agentRole === 'string' && step.agentRole.trim() ? step.agentRole.trim() : undefined
  const modelId = typeof step?.modelId === 'string' && step.modelId.trim() ? step.modelId.trim() : undefined
  return {step, role, modelId, roleOverridden: !!role, modelOverridden: !!modelId}
}

export function effectiveRoleForNode(project: Project, nodeId: string, originalRole: string): {role: string; overridden: boolean} {
  const override = nodeWorkflowOverride(project, nodeId)
  return {role: override.role ?? originalRole, overridden: !!override.role && override.role !== originalRole}
}

export function stepResult(project: Project, step: WorkflowStep): WorkflowResult | undefined {
  return project.workflowResults?.[step.id]
}

export function resultIsOld(project: Project, step: WorkflowStep): boolean {
  const result = project.workflowResults?.[step.id]
  if (!result || isNodeStep(step)) return false
  if (result.status === 'NEEDS_REVALIDATION') return true
  return dependencyRows(project, step).some(row => row.changed)
}


/** 固定 NODE 的图上状态只表示工作流前置是否就绪，完成仍走原工作台与审批流程。 */
export function componentStatusLabel(kind: WorkflowComponentKind | '', status: WorkflowStepStatus): string {
  if (kind === 'NODE') {
    switch (status) {
      case 'READY': return '可前往工作台'
      case 'BLOCKED': return '工作流前置未齐'
      case 'COMPLETED': return '节点已完成'
      case 'SKIPPED': return '节点不适用'
      case 'NEEDS_REVALIDATION': return '节点需复查'
    }
  }
  return workflowStatusNames[status]
}

export function stepStatusLabel(step: WorkflowStep, status: WorkflowStepStatus): string {
  return componentStatusLabel(stepComponent(step)?.kind ?? '', status)
}

export interface DependencyVersionRow {
  id: string
  name: string
  anchor: string
  kind: WorkflowComponentKind | ''
  recordedRevision?: number
  currentRevision: number
  changed: boolean
}

/** 按某次保存结果记录的上游版本逐项展示；直接依赖 NODE 的当前版本取自 project.nodes[component.nodeId]。 */
export function resultDependencyVersions(project: Project, step: WorkflowStep, result: WorkflowResult): DependencyVersionRow[] {
  const flow = project.workflow
  const ids: string[] = []
  const add = (id: string) => {
    if (id && !ids.includes(id)) ids.push(id)
  }
  for (const id of step.dependsOn ?? []) add(id)
  for (const id of Object.keys(result.dependencies ?? {})) add(id)
  return ids.map(id => {
    const dep = findFlowStep(flow, id)
    const component = dep ? stepComponent(dep) : undefined
    const raw = result.dependencies?.[id]
    const recordedRevision = typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
    const currentRevision = dep ? currentStepRevision(project, dep) : 0
    return {
      id,
      name: dep?.name ?? id,
      anchor: component?.nodeId ?? '',
      kind: component?.kind ?? '',
      recordedRevision,
      currentRevision,
      changed: dep ? recordedRevision !== currentRevision : true,
    }
  })
}

export interface StepHistoryEntry {
  result: WorkflowResult
  revision: number
  dependencies: DependencyVersionRow[]
}

/** 读取由旧至新的历史专业步骤产物，只用于查看追溯，不能作为当前结果提交。 */
export function stepHistory(project: Project, step: WorkflowStep): StepHistoryEntry[] {
  const list: WorkflowResult[] = Array.isArray(project.workflowHistory?.[step.id]) ? project.workflowHistory![step.id] : []
  return list
    .filter((item): item is WorkflowResult => !!item && typeof item === 'object')
    .slice()
    .sort((left, right) => Number(left.revision ?? 0) - Number(right.revision ?? 0))
    .map(result => ({
      result,
      revision: Number(result.revision ?? 0),
      dependencies: resultDependencyVersions(project, step, result),
    }))
}

export function formatFlowTime(value?: string): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN')
}
