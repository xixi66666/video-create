import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CARD_HEIGHT, CARD_WIDTH, MIN_ZOOM, addDependency, addStep, anchorOrder, clampCoord, clampZoom, cloneFlow, copyAsPersonal,
  createStep, ensureStepVisible, fitView, flowEdges, flowMatches, keyboardMove, latestPersonal, moveStepTo, nextDropPosition,
  nextVersionDraft, removeDependency, removeStep, sameFlow, screenToCanvas, uniqueStepId, updateStep,
  zoomAt, selectableReasoningModels, agentRoleOptions, isRestrictedAgentRole, roleReferenceState, modelReferenceState,
  type FlowView,
} from '../src/lib/flow-editor.ts'
import catalogData from '../src/data/catalog.json' with {type:'json'}
import {validateWorkflow, workflowComponents, workflowPresets} from '../src/lib/workflows.ts'
import type {WorkflowComponent, WorkflowDefinition, WorkflowStep} from '../src/lib/workflows.ts'

const components: WorkflowComponent[] = workflowComponents
const preset = (id: string) => {
  const found = workflowPresets.find(p => p.id === id)
  assert.ok(found, `缺少预设 ${id}`)
  return cloneFlow(found!)
}
const componentOf = (flow: WorkflowDefinition, stepId: string) => {
  const step = flow.steps.find(s => s.id === stepId)
  assert.ok(step, `缺少步骤 ${stepId}`)
  return components.find(c => c.id === step!.componentId)!
}
const stepWith = (id: string, componentId: string, x: number, y: number, dependsOn: string[] = []): WorkflowStep => ({
  id, componentId, name: id, x, y, dependsOn, condition: 'ALWAYS',
})

test('四套真实预设校验通过，逐个复制为个人流程后仍可保存', () => {
  assert.equal(workflowPresets.length, 4)
  for (const source of workflowPresets) {
    assert.deepEqual(validateWorkflow(source), [], `${source.id} 预设应有效`)
    const copy = copyAsPersonal(source, () => `wf_${source.id}_copy`)
    assert.equal(copy.id, `wf_${source.id}_copy`)
    assert.equal(copy.version, 1)
    assert.notEqual(copy.steps, source.steps)
    assert.deepEqual(validateWorkflow(copy), [], `${source.id} 复制后应可保存`)
    copy.steps[0]!.prompt = '个人制作提示'
    assert.deepEqual(validateWorkflow(copy), [], `${source.id} 复制后编辑应可保存`)
    const next = nextVersionDraft(1, copy)
    assert.equal(next.version, 1)
    assert.deepEqual(validateWorkflow(next), [], `${source.id} 下一版草稿应可保存`)
    assert.deepEqual(validateWorkflow(source), [], '复制不应改动预设原件')
    assert.equal(source.steps[0]!.prompt === '个人制作提示', false)
  }
})

test('真实预设中的 NODE 到更晚专业步骤合法，并可继续补边保存', () => {
  const finance = preset('finance')
  // fin_n17(N17) → fin_review(N18) 与 fin_n24(N24) → fin_disclosure(N41) 在预设中本来就应合法。
  assert.deepEqual(finance.steps.find(s => s.id === 'fin_review')!.dependsOn, ['fin_n17'])
  assert.deepEqual(finance.steps.find(s => s.id === 'fin_disclosure')!.dependsOn, ['fin_n24'])
  assert.deepEqual(validateWorkflow(finance), [])

  const extraReview = {...stepWith('extra_review', 'common.review', 2600, 420), dependsOn: ['fin_n17']}
  const validReview = addDependency(finance.steps, components, 'fin_n17', 'extra_review')
  // extra_review 尚未在 steps 中，悬空应被拒绝。
  assert.equal(validReview.ok, false)
  assert.match(validReview.error ?? '', /不存在/)

  const withReview = {...finance, steps: [...finance.steps, {...stepWith('extra_review', 'common.review', 2600, 420), dependsOn: []}]}
  const reviewEdge = addDependency(withReview.steps, components, 'fin_n17', 'extra_review')
  assert.equal(reviewEdge.ok, true, reviewEdge.error)
  assert.deepEqual(validateWorkflow({...withReview, steps: reviewEdge.steps}), [], 'NODE → 更晚的人工审核应可保存')

  const withDisclosure = {...finance, steps: [...finance.steps, {...stepWith('extra_disclosure', 'finance.disclosure', 2600, 420), dependsOn: []}]}
  const disclosureEdge = addDependency(withDisclosure.steps, components, 'fin_n24', 'extra_disclosure')
  assert.equal(disclosureEdge.ok, true, disclosureEdge.error)
  assert.deepEqual(validateWorkflow({...withDisclosure, steps: disclosureEdge.steps}), [], 'NODE → 更晚的专业步骤应可保存')

  const tech = preset('tech')
  const withTest = {...tech, steps: [...tech.steps, {...stepWith('extra_xhs', 'platform.xhs.notes', 3300, 560), dependsOn: []}]}
  const techEdge = addDependency(withTest.steps, components, 'tech_n24', 'extra_xhs')
  assert.equal(techEdge.ok, true, techEdge.error)
  assert.deepEqual(validateWorkflow({...withTest, steps: techEdge.steps}), [])
})

test('拒绝倒序、自环、重复、悬空、成环与不合法制作节点边', () => {
  const finance = preset('finance')
  const base = [stepWith('a', 'common.review', 0, 0), stepWith('b', 'common.review', 250, 0), stepWith('c', 'common.review', 500, 0)]

  const reverse = addDependency(finance.steps, components, 'fin_n24', 'fin_n17')
  assert.equal(reverse.ok, false)
  assert.match(reverse.error ?? '', /顺序更晚/)
  const reverseValidate = {...finance, steps: finance.steps.map(s => s.id === 'fin_n17' ? {...s, dependsOn: [...s.dependsOn, 'fin_n24']} : s)}
  assert.ok(validateWorkflow(reverseValidate).some(e => e.includes('后锚点')))

  assert.equal(addDependency(base, components, 'a', 'a').ok, false)
  assert.equal(addDependency(base, components, 'a', 'missing').ok, false)
  const ab = addDependency(base, components, 'a', 'b')
  assert.equal(ab.ok, true)
  assert.equal(addDependency(ab.steps, components, 'a', 'b').ok, false)
  const abc = addDependency(ab.steps, components, 'b', 'c')
  assert.equal(abc.ok, true)
  const cycle = addDependency(abc.steps, components, 'c', 'a')
  assert.equal(cycle.ok, false)
  assert.match(cycle.error ?? '', /环/)

  // 制作节点只能指向顺序更晚的步骤：同一制作节点或更早的专业步骤都不行。
  const sameAnchor = [stepWith('pro_same', 'common.test', 0, 0), stepWith('n17', 'node.n17', 250, 0)]
  const nodeToSame = addDependency(sameAnchor, components, 'n17', 'pro_same')
  assert.equal(nodeToSame.ok, false)
  const earlierPro = [stepWith('n17', 'node.n17', 0, 0), stepWith('early', 'common.source', 250, 0)]
  assert.equal(addDependency(earlierPro, components, 'n17', 'early').ok, false)
})

test('财经指标与图表的直接依赖及条件一致性由 W01 与连线共同拒绝错误', () => {
  const finance = preset('finance')
  const badIndicatorExtra = addDependency(finance.steps, components, 'fin_source', 'fin_indicators')
  assert.equal(badIndicatorExtra.ok, false)
  assert.match(badIndicatorExtra.error ?? '', /指标计算/)
  const badIndicatorDuplicate = addDependency(finance.steps, components, 'fin_input', 'fin_indicators')
  assert.equal(badIndicatorDuplicate.ok, false)
  const badChartSource = addDependency(finance.steps, components, 'fin_input', 'fin_chart')
  assert.equal(badChartSource.ok, false)
  assert.match(badChartSource.error ?? '', /图表生成/)

  const indicatorExtra = {...finance, steps: finance.steps.map(s => s.id === 'fin_indicators' ? {...s, dependsOn: ['fin_input', 'fin_source']} : s)}
  assert.ok(validateWorkflow(indicatorExtra).some(e => e.includes('指标必须恰有一个直接依赖 market.input')))
  const indicatorMissing = {...finance, steps: finance.steps.map(s => s.id === 'fin_indicators' ? {...s, dependsOn: []} : s)}
  assert.ok(validateWorkflow(indicatorMissing).some(e => e.includes('指标必须恰有一个直接依赖 market.input')))
  const chartWrong = {...finance, steps: finance.steps.map(s => s.id === 'fin_chart' ? {...s, dependsOn: ['fin_input']} : s)}
  assert.ok(validateWorkflow(chartWrong).some(e => e.includes('图表必须恰有一个直接依赖 market.indicators')))
  const conditionMismatch = {...finance, steps: finance.steps.map(s => s.id === 'fin_input' ? {...s, condition: 'DOUYIN' as const} : s)}
  assert.ok(validateWorkflow(conditionMismatch).some(e => e.includes('条件必须相同')))
})

test('平台条件不适用无需强制填写来源，原因由运行记录', () => {
  const finance = preset('finance')
  const conditional = {...finance, steps: finance.steps.map(s => s.id === 'fin_source' ? {...s, condition: 'DOUYIN' as const, source: undefined} : s)}
  assert.deepEqual(validateWorkflow(conditional), [])
  // 预设本身带条件的步骤也无需为了保存补写来源。
  const narrative = preset('narrative')
  const douyin = narrative.steps.find(s => s.componentId === 'platform.douyin.hook')
  assert.ok(douyin && douyin.condition === 'DOUYIN' && !douyin.source)
  assert.deepEqual(validateWorkflow(narrative), [])
})

test('清空可选字段会真正移除旧属性，周期编辑可保存或清空恢复默认', () => {
  const finance = preset('finance')
  const node = finance.steps.find(s => s.id === 'fin_n17')!
  const withOverrides = [{...node, agentRole: 'writer', modelId: 'model_ref_1', prompt: '旧提示', source: '旧来源'}]
  const cleared = updateStep(withOverrides, 'fin_n17', {agentRole: undefined, modelId: undefined, prompt: undefined, source: undefined})[0]!
  for (const key of ['agentRole', 'modelId', 'prompt', 'source']) assert.equal(key in cleared, false, `${key} 应被移除`)
  assert.equal(cleared.id, 'fin_n17')

  const indicator = finance.steps.find(s => s.id === 'fin_indicators')!
  const period10 = updateStep(finance.steps, 'fin_indicators', {period: 10})
  assert.equal(period10.find(s => s.id === 'fin_indicators')!.period, 10)
  assert.deepEqual(validateWorkflow({...finance, steps: period10}), [])
  const periodCleared = updateStep(period10, 'fin_indicators', {period: undefined})
  assert.equal('period' in periodCleared.find(s => s.id === 'fin_indicators')!, false)
  assert.deepEqual(validateWorkflow({...finance, steps: periodCleared}), [])
  assert.ok(validateWorkflow({...finance, steps: updateStep(finance.steps, 'fin_indicators', {period: 1})}).some(e => e.includes('period')))
  assert.ok(validateWorkflow({...finance, steps: updateStep(finance.steps, 'fin_indicators', {period: 61})}).some(e => e.includes('period')))
  assert.ok(validateWorkflow({...finance, steps: updateStep(finance.steps, 'fin_input', {period: 5})}).some(e => e.includes('period')))
  assert.ok(indicator.componentId === 'market.indicators')
})

test('步骤 ID、移除清理、移动边界与基础图工具', () => {
  assert.equal(anchorOrder('N24'), 24)
  assert.equal(anchorOrder('bad'), null)
  const custom: WorkflowComponent[] = [
    {id: 'market.input', name: '行情输入', category: '财经', description: '', kind: 'INPUT', nodeId: 'N16', output: '行情', version: 1},
    {id: 'market.indicators', name: '指标计算', category: '财经', description: '', kind: 'PROGRAM', nodeId: 'N17', output: '指标', version: 1},
    {id: 'common.review', name: '人工确认', category: '通用', description: '', kind: 'REVIEW', nodeId: 'N18', output: '审核', version: 1},
    {id: 'node.n19', name: 'N19', category: '节点', description: '', kind: 'NODE', nodeId: 'N19', output: '产物', version: 1},
  ]
  const steps = [stepWith('market_input', 'market.input', 0, 0), stepWith('market_input_2', 'market.input', 10, 10)]
  assert.equal(uniqueStepId(steps, 'market.input'), 'market_input_3')
  assert.equal(uniqueStepId(steps, 'common.review'), 'common_review')
  const created = createStep(custom, steps, custom[1]!, {x: 480, y: -5})
  assert.equal(created.componentId, 'market.indicators')
  assert.equal(created.condition, 'ALWAYS')
  assert.equal(created.y, 0)
  assert.throws(() => createStep(custom, steps, {...custom[0]!, id: 'unknown'}, {x: 0, y: 0}))
  const added = addStep({id: 'wf_t', name: '测试', description: '', version: 1, baseTemplate: 'SCREENCAST', steps}, custom, custom[0]!, {x: 10, y: 20})
  assert.equal(added.flow.steps.length, 3)
  assert.equal(added.step.x, 10)

  const chain = [stepWith('a', 'market.input', 0, 0), stepWith('b', 'market.indicators', 250, 0, ['a']), stepWith('c', 'market.chart', 500, 0, ['a', 'b'])]
  const next = removeStep(chain, 'a')
  assert.deepEqual(next.map(s => s.id), ['b', 'c'])
  assert.deepEqual(next[0]!.dependsOn, [])
  assert.deepEqual(next[1]!.dependsOn, ['b'])
  assert.equal(clampCoord(-20), 0)
  assert.equal(clampCoord(12000), 10000)
  assert.equal(clampCoord(Number.NaN), 0)
  assert.equal(moveStepTo(chain, 'b', 99999, -5)[1]!.x, 10000)
  assert.equal(moveStepTo(chain, 'b', 99999, -5)[1]!.y, 0)
  assert.deepEqual(flowEdges(chain).map(e => e.id), ['a->b', 'a->c', 'b->c'])
  const removed = removeDependency(chain, 'a', 'c')
  assert.deepEqual(removed.find(s => s.id === 'c')!.dependsOn, ['b'])
  const flowA: WorkflowDefinition = {id: 'wf_t', name: '测试', description: '', version: 1, baseTemplate: 'SCREENCAST', steps: chain}
  assert.equal(sameFlow(flowA, cloneFlow(flowA)), true)
  assert.equal(flowMatches({id: 'wf_t', name: '财经流程', description: '', version: 1, baseTemplate: 'SCREENCAST', steps: []}, '财经'), true)
  assert.equal(flowMatches({id: 'wf_t', name: '财经流程', description: '', version: 1, baseTemplate: 'SCREENCAST', steps: []}, '历史'), false)
})

test('个人流程版本分组与下一版深拷贝', () => {
  const v1: WorkflowDefinition = {id: 'wf_x', name: '个人', description: '', version: 1, baseTemplate: 'SCREENCAST', steps: [stepWith('a', 'common.source', 0, 0)]}
  const v2: WorkflowDefinition = {...v1, version: 2, steps: [stepWith('a', 'common.source', 0, 0, [])]}
  const latest = latestPersonal([v1, v2, {...v1, version: 3}, preset('finance')])
  assert.equal(latest.length, 1)
  assert.equal(latest[0]!.id, 'wf_x')
  const draft = nextVersionDraft(3, v1)
  assert.equal(draft.version, 3)
  draft.steps[0]!.dependsOn.push('later')
  assert.deepEqual(v1.steps[0]!.dependsOn, [])
})

test('四套预设可在桌面和窄屏适配全部步骤，缩放不低于下限', () => {
  assert.ok(MIN_ZOOM <= 0.08)
  for (const flow of workflowPresets) {
    for (const [width, height, padding] of [[900, 620, 32], [340, 320, 16]] as const) {
      const view = fitView(flow.steps, width, height, padding)
      assert.ok(view.zoom >= MIN_ZOOM, `${flow.id} 缩放不应触底裁剪`)
      const minX = Math.min(...flow.steps.map(s => s.x))
      const minY = Math.min(...flow.steps.map(s => s.y))
      const maxX = Math.max(...flow.steps.map(s => s.x + CARD_WIDTH))
      const maxY = Math.max(...flow.steps.map(s => s.y + CARD_HEIGHT))
      assert.ok(minX * view.zoom + view.x >= -0.01, `${flow.id} 左侧不应被裁掉`)
      assert.ok(minY * view.zoom + view.y >= -0.01, `${flow.id} 顶部不应被裁掉`)
      assert.ok(maxX * view.zoom + view.x <= width + 0.01, `${flow.id} 右侧不应被裁掉`)
      assert.ok(maxY * view.zoom + view.y <= height + 0.01, `${flow.id} 底部不应被裁掉`)
    }
  }
})

test('新增落点留在可见区域且不重叠，空间不足时平移视图使新卡片可见', () => {
  const view: FlowView = {x: 0, y: 0, zoom: 0.5}
  const placed: WorkflowStep[] = []
  for (let i = 0; i < 4; i++) {
    const point = nextDropPosition(placed, view, 900, 500)
    assert.ok(point.x >= -view.x / view.zoom && point.x + CARD_WIDTH <= (900 - view.x) / view.zoom)
    assert.ok(point.y >= -view.y / view.zoom && point.y + CARD_HEIGHT <= (500 - view.y) / view.zoom)
    for (const other of placed) {
      assert.ok(point.x + CARD_WIDTH <= other.x || other.x + CARD_WIDTH <= point.x || point.y + CARD_HEIGHT <= other.y || other.y + CARD_HEIGHT <= point.y, '新增步骤不应与已有步骤重叠')
    }
    placed.push(stepWith(`s${i}`, 'common.source', point.x, point.y))
  }
  const narrowView: FlowView = {x: 0, y: 0, zoom: 2}
  const narrow = nextDropPosition([], narrowView, 300, 200)
  assert.ok(narrow.x >= 0 && narrow.y >= 0)
  const revealed = ensureStepVisible({x: 0, y: 0, zoom: 1}, {x: 1200, y: 800}, 600, 400)
  assert.ok((1200 + CARD_WIDTH) * revealed.zoom + revealed.x <= 600 - 18 + 0.01)
  assert.ok((800 + CARD_HEIGHT) * revealed.zoom + revealed.y <= 400 - 18 + 0.01)
  const inside = ensureStepVisible({x: 0, y: 0, zoom: 1}, {x: 50, y: 50}, 600, 400)
  assert.deepEqual(inside, {x: 0, y: 0, zoom: 1})
})

test('视图换算、缩放与键盘移动保持边界', () => {
  const view: FlowView = {x: 40, y: 20, zoom: 1.5}
  const point = screenToCanvas({x: 340, y: 220}, {left: 100, top: 100, width: 600, height: 400}, view)
  assert.deepEqual(point, {x: 133.33333333333334, y: 66.66666666666667})
  assert.equal(clampZoom(0.01), MIN_ZOOM)
  assert.equal(clampZoom(99), 1.8)
  const zoomed = zoomAt(view, 3, {x: 200, y: 150})
  assert.equal(zoomed.zoom, 1.8)
  assert.ok(zoomed.x < view.x && zoomed.y < view.y)
  assert.deepEqual(keyboardMove({x: 100, y: 100}, 'ArrowRight'), {x: 116, y: 100})
  assert.deepEqual(keyboardMove({x: 100, y: 100}, 'ArrowUp', true), {x: 100, y: 50})
  assert.equal(keyboardMove({x: 100, y: 100}, 'Enter'), null)
  assert.equal(componentOf(preset('finance'), 'fin_n17').id, 'node.n17')
})

test('模型选项只包含支持语言能力的已登记档案，失效原值保留可见并可清除', () => {
  const models = [
    {id: 'm_reason', name: '推理模型', capabilities: ['TEXT_REASONING', 'IMAGE']},
    {id: 'm_vision', name: '图像模型', capabilities: ['IMAGE']},
    {id: 'm_none', name: '无能力档案'},
  ]
  const options = selectableReasoningModels(models)
  assert.deepEqual(options, [{id: 'm_reason', name: '推理模型'}])
  assert.deepEqual(modelReferenceState(undefined, options), {value: '', invalid: false, label: ''})
  assert.equal(modelReferenceState('m_reason', options).invalid, false)
  const missing = modelReferenceState('model_deleted', options)
  assert.equal(missing.invalid, true)
  assert.equal(missing.value, 'model_deleted')
  assert.match(missing.label, /model_deleted/)
  const lostCapability = modelReferenceState('m_vision', options)
  assert.equal(lostCapability.invalid, true)
  assert.equal(lostCapability.value, 'm_vision')
  assert.notEqual(lostCapability.value, '')

  const finance = preset('finance')
  const nodeStep = finance.steps.find(s => s.id === 'fin_n17')!
  const cleared = updateStep([{...nodeStep, modelId: 'model_deleted'}], 'fin_n17', {modelId: undefined})[0]!
  assert.equal('modelId' in cleared, false)
  const flowWithCleared = {...finance, steps: finance.steps.map(s => s.id === 'fin_n17' ? cleared : s)}
  assert.deepEqual(validateWorkflow(flowWithCleared), [])
})

test('专家选项按目录与现有校验限制，失效原角色保留可见并可清除', () => {
  const agents = catalogData.agents.map(a => ({id: a.id, name: a.name}))
  const nodeRoles: Record<string, string> = Object.fromEntries(catalogData.nodes.map(n => [n.id, n.agentRole]))
  assert.equal(nodeRoles.N17, 'FACT_CHECK')
  assert.equal(nodeRoles.N28, 'TTS_QA')
  assert.equal(nodeRoles.N36, 'VISUAL_QA')
  assert.equal(nodeRoles.N37, 'VIDEO_QA')

  assert.deepEqual(agentRoleOptions('N17', nodeRoles.N17, agents).map(a => a.id), ['FACT_CHECK'])
  assert.deepEqual(agentRoleOptions('N28', nodeRoles.N28, agents).map(a => a.id), ['TTS_QA'])
  assert.deepEqual(agentRoleOptions('N36', nodeRoles.N36, agents).map(a => a.id), ['VISUAL_QA'])
  assert.deepEqual(agentRoleOptions('N37', nodeRoles.N37, agents).map(a => a.id), ['VIDEO_QA'])
  assert.equal(agentRoleOptions('N22', nodeRoles.N22, agents).length, agents.length)
  assert.deepEqual(agentRoleOptions('N17', undefined, agents), [])
  assert.equal(isRestrictedAgentRole('N17', nodeRoles.N17), true)
  assert.equal(isRestrictedAgentRole('N22', nodeRoles.N22), false)

  const n28Options = agentRoleOptions('N28', nodeRoles.N28, agents)
  assert.deepEqual(roleReferenceState(undefined, n28Options), {value: '', invalid: false, label: ''})
  assert.equal(roleReferenceState('TTS_QA', n28Options).invalid, false)
  const invalidRole = roleReferenceState('WRITER', n28Options)
  assert.equal(invalidRole.invalid, true)
  assert.equal(invalidRole.value, 'WRITER')
  assert.match(invalidRole.label, /WRITER/)
  assert.equal(roleReferenceState('GHOST', agents).invalid, true)

  const finance = preset('finance')
  const badN17 = {...finance, steps: finance.steps.map(s => s.id === 'fin_n17' ? {...s, agentRole: 'WRITER'} : s)}
  assert.ok(validateWorkflow(badN17).some(e => e.includes('N17')))
  const okN17 = {...finance, steps: finance.steps.map(s => s.id === 'fin_n17' ? {...s, agentRole: 'FACT_CHECK'} : s)}
  assert.deepEqual(validateWorkflow(okN17), [])

  const narrative = preset('narrative')
  const mediaStep = narrative.steps.find(s => s.componentId === 'node.n28')!
  const badMedia = {...narrative, steps: narrative.steps.map(s => s.componentId === 'node.n28' ? {...s, agentRole: 'VISUAL_QA'} : s)}
  assert.ok(validateWorkflow(badMedia).some(e => e.includes('媒体质检节点不能更换角色')))
  const okMedia = {...narrative, steps: narrative.steps.map(s => s.componentId === 'node.n28' ? {...s, agentRole: 'TTS_QA'} : s)}
  assert.deepEqual(validateWorkflow(okMedia), [])
  const cleared = updateStep([{...mediaStep, agentRole: 'WRITER'}], mediaStep.id, {agentRole: undefined})[0]!
  assert.equal('agentRole' in cleared, false)
})
