# -*- coding: utf-8 -*-
"""离线文档与设计规格检查；只用标准库，不调用 API。"""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
ERRORS = []


def check(condition, message):
    if not condition:
        ERRORS.append(message)


def load(relative):
    try:
        return json.loads((ROOT / relative).read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        ERRORS.append('{}: {}'.format(relative, exc))
        return {}


def acyclic(graph):
    visiting, done = set(), set()
    def visit(key):
        if key in visiting:
            return False
        if key in done:
            return True
        visiting.add(key)
        if any(not visit(dep) for dep in graph.get(key, []) if dep in graph):
            return False
        visiting.remove(key)
        done.add(key)
        return True
    return all(visit(key) for key in graph)


def main():
    for folder in ['specs','examples']:
        for p in (ROOT/folder).rglob('*.json'):
            load(str(p.relative_to(ROOT)))
    registry = load('specs/nodes.json')
    nodes = registry.get('nodes', [])
    ids = [n.get('id') for n in nodes]
    expected = ['N{:02d}'.format(i) for i in range(2,51)]
    check(ids == expected and registry.get('nodeCount') == 49, 'exactly active N02..N50 required')
    check(len(set(n.get('name') for n in nodes)) == 49, '49 unique names required')
    node_map = {n.get('id'):n for n in nodes}
    agents = load('specs/agents.json').get('agents', [])
    agent_ids = {a.get('id') for a in agents}
    caps = load('specs/capabilities.json').get('capabilities', [])
    cap_ids = {c.get('id') for c in caps}
    check(len(agent_ids) == len(agents) == 22, '22 unique agent roles required')
    check(len(cap_ids) == len(caps) == 25, '25 unique capability groups required')
    required = ['id','ordinal','name','stage','responsibility','scope','dependsOn','agentRole',
                'recommendedCapabilities','executorKind','applicability','inputDescription',
                'output','acceptanceCriteria','humanAction','reworkAction','manualFallback','implementationStatus']
    for n in nodes:
        key = n.get('id','?')
        check(all(k in n for k in required), key + ': incomplete contract')
        check(n.get('agentRole') in agent_ids, key + ': unknown agent')
        check(set(n.get('recommendedCapabilities',[])) <= cap_ids, key + ': unknown capability')
        check(n.get('responsibility') in ['A','B','C'], key + ': bad responsibility')
        check(set(n.get('dependsOn',[])) <= set(ids), key + ': unknown dependency')
        check(n.get('implementationStatus') == 'DESIGNED', key + ': false implementation status')
        check(bool(n.get('output',{}).get('requiredFields')), key + ': missing output fields')

    # reviewPolicy：当前活动节点均须提供；schema 保持可选以兼容历史无策略节点，运行时按缺省策略处理。
    schema_registry = load('specs/schemas/nodes.schema.json')
    try:
        node_schema = schema_registry['properties']['nodes']['items']
        policy_schema = node_schema['properties']['reviewPolicy']
        check('reviewPolicy' not in node_schema.get('required', []), 'reviewPolicy must stay optional for historical nodes')
        check(policy_schema.get('properties', {}).get('risk', {}).get('enum') == ['STANDARD', 'HIGH'],
              'reviewPolicy schema risk enum mismatch')
        check(policy_schema.get('properties', {}).get('checks', {}).get('minItems') == 2
              and policy_schema.get('properties', {}).get('checks', {}).get('maxItems') == 4,
              'reviewPolicy schema checks must be 2..4')
        schema_roles = set(policy_schema.get('properties', {}).get('consultants', {}).get('items', {})
                           .get('properties', {}).get('role', {}).get('enum', []))
        check(schema_roles == agent_ids, 'reviewPolicy schema consultant roles must match agents')
        check(set(node_schema.get('properties', {}).get('agentRole', {}).get('enum', [])) == agent_ids,
              'node agentRole schema enum must match agents')
    except (KeyError, TypeError, AttributeError):
        check(False, 'nodes schema reviewPolicy contract incomplete')
    seen_criteria, seen_checks, seen_reasons = set(), set(), set()
    for n in nodes:
        key = n.get('id', '?')
        policy = n.get('reviewPolicy')
        check(isinstance(policy, dict), key + ': reviewPolicy required')
        if not isinstance(policy, dict):
            continue
        check(set(policy) == {'risk', 'checks', 'consultants'}, key + ': reviewPolicy fields invalid')
        risk = policy.get('risk')
        check(risk in {'STANDARD', 'HIGH'}, key + ': bad review risk')
        checks = policy.get('checks')
        check(isinstance(checks, list) and 2 <= len(checks) <= 4, key + ': review checks must be 2..4')
        if isinstance(checks, list):
            for index, item in enumerate(checks):
                label = key + ': check ' + str(index)
                check(isinstance(item, dict) and set(item) == {'criterion', 'evidence', 'repair'},
                      label + ' fields invalid')
                if not isinstance(item, dict):
                    continue
                for field in ('criterion', 'evidence', 'repair'):
                    value = item.get(field)
                    check(isinstance(value, str) and len(value.strip()) >= 8, label + ' empty ' + field)
                criterion = item.get('criterion', '')
                if isinstance(criterion, str) and criterion.strip():
                    check(criterion.strip() not in seen_criteria, label + ' duplicate criterion across nodes')
                    seen_criteria.add(criterion.strip())
                triple = tuple(str(item.get(field, '')) for field in ('criterion', 'evidence', 'repair'))
                check(triple not in seen_checks, label + ' duplicate check')
                seen_checks.add(triple)
        consultants = policy.get('consultants')
        expected_consultants = {'STANDARD': 1, 'HIGH': 2}.get(risk)
        check(isinstance(consultants, list) and len(consultants) == expected_consultants,
              key + ': ' + str(risk) + ' requires ' + str(expected_consultants) + ' consultant(s)')
        if isinstance(consultants, list):
            roles = []
            for item in consultants:
                check(isinstance(item, dict) and set(item) == {'role', 'reason'}, key + ': consultant fields invalid')
                if not isinstance(item, dict):
                    continue
                role, reason = item.get('role'), item.get('reason')
                check(role in agent_ids, key + ': unknown consultant role ' + str(role))
                check(role != n.get('agentRole'), key + ': consultant must differ from primary role')
                check(role not in roles, key + ': duplicate consultant role')
                roles.append(role)
                check(isinstance(reason, str) and len(reason.strip()) >= 8, key + ': empty consultant reason')
                if isinstance(reason, str) and reason.strip():
                    check(reason.strip() not in seen_reasons, key + ': duplicate consultant reason')
                    seen_reasons.add(reason.strip())
        policy_text = ' '.join(str(item.get(field, '')) for item in (checks if isinstance(checks, list) else [])
                               if isinstance(item, dict) for field in ('criterion', 'evidence', 'repair'))
        if key in {'N07', 'N24', 'N27', 'N29', 'N37'}:
            check('可见运动' in policy_text and any(word in policy_text for word in ('静态图', '静帧', '定格')),
                  key + ': dynamic-shot review rule required')
        if key in {'N23', 'N28', 'N35'}:
            check('MiMo' in policy_text, key + ': MiMo dubbing review rule required')
        if key in {'N02', 'N26', 'N45', 'N46'}:
            check('隐私' in policy_text, key + ': privacy review rule required')
        if key in {'N12', 'N16', 'N27', 'N29', 'N35', 'N41', 'N49'}:
            check('授权' in policy_text, key + ': authorization review rule required')
        if key in {'N17', 'N46', 'N50'}:
            check(any(word in policy_text for word in ('实测', '原始', '真实账目')),
                  key + ': data authenticity review rule required')
        if key in {'N24', 'N25', 'N26', 'N28', 'N37'}:
            check(any(word in policy_text for word in ('不适用', '放行', '跳过', '豁免', '不误拦')),
                  key + ': anti-false-positive review rule required')
    graph = {n['id']:list(n.get('dependsOn',[])) for n in nodes}
    check(acyclic(graph), 'node dependency cycle')
    gates = load('specs/gates.json').get('gates',[])
    check([g.get('id') for g in gates] == ['G01','G02','G03','G04','G05','G06'], 'six ordered gates required')
    for g in gates:
        refs = g.get('after',[]) + g.get('watches',[]) + g.get('blocks',[])
        check(set(refs) <= set(ids), 'unknown gate node')
        check(g.get('actor') == 'HUMAN' and g.get('versionBound') is True, 'gate must bind human and version')
        graph[g['id']] = g.get('after',[])
        for key in g.get('blocks',[]):
            graph.setdefault(key,[]).append(g['id'])
    check(acyclic(graph), 'gate dependency cycle')
    check(any(g.get('id') == 'G05' and 'N43' in g.get('blocks',[]) for g in gates), 'publish must require G05')
    templates = load('specs/workflow-templates.json').get('templates',[])
    check(len(templates) == 3, 'three production templates required')
    template_ids = {t.get('id') for t in templates}
    for t in templates:
        check(t.get('nodeIds') == expected, t.get('id','?') + ': all nodes must remain visible')
        check(set(t.get('overrides',{})) <= set(ids), 'unknown template node')

    # 工作流共享组件与预设：复用活动节点、角色、模板与有向无环图校验。
    library = load('specs/workflow-library.json')
    check(library.get('schemaVersion') == 1, 'workflow library schemaVersion 1 required')
    components = library.get('components', [])
    preset_list = library.get('presets', [])
    check(isinstance(components, list) and len(components) > 0, 'workflow components required')
    check(isinstance(preset_list, list) and len(preset_list) > 0, 'workflow presets required')
    allowed_kinds = {'INPUT', 'PROGRAM', 'REVIEW', 'NODE'}
    component_map, component_ids, node_anchors = {}, set(), set()
    required_fields = ['id','name','category','description','kind','nodeId','output','version']
    for c in components:
        key = c.get('id', '?')
        check(all(k in c for k in required_fields), key + ': incomplete workflow component')
        check(isinstance(c.get('id'), str) and bool(c.get('id')) and c.get('id') not in component_ids,
              key + ': duplicate or invalid component id')
        component_ids.add(c.get('id'))
        component_map[c.get('id')] = c
        check(c.get('kind') in allowed_kinds, key + ': invalid component kind')
        check(c.get('nodeId') in node_map, key + ': unknown anchor node')
        check(c.get('version') == 1, key + ': component version must be 1')
        for field in ['name','category','description','output']:
            check(isinstance(c.get(field), str) and bool(c.get(field, '').strip()), key + ': empty ' + field)
        if c.get('kind') == 'NODE':
            check(c.get('nodeId') not in node_anchors, key + ': duplicate NODE anchor')
            node_anchors.add(c.get('nodeId'))
    for cid, kind, anchor in [('market.input','INPUT','N16'),('market.indicators','PROGRAM','N17'),('market.chart','PROGRAM','N24')]:
        c = component_map.get(cid, {})
        check(c.get('kind') == kind and c.get('nodeId') == anchor, cid + ': finance component contract mismatch')
    for cid, kind in [('common.source','INPUT'),('common.review','REVIEW'),('common.role','INPUT'),
                      ('common.art','INPUT'),('common.test','INPUT'),('history.crosscheck','REVIEW')]:
        c = component_map.get(cid, {})
        check(c.get('kind') == kind, cid + ': required professional component missing')
    for anchor in ['N12','N16','N17','N18','N22','N23','N24','N27','N28','N31','N36','N37','N41']:
        check(anchor in node_anchors, anchor + ': required NODE component missing')
    check([p.get('id') for p in preset_list] == ['finance','narrative','tech','history'], 'four ordered presets required')
    check(len(components) == len(component_map), 'duplicate workflow component id')

    safe_id = re.compile(r'^[A-Za-z][A-Za-z0-9_-]{0,63}$')
    model_ref = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$')
    forbidden = {'__proto__','constructor','prototype'}
    condition_values = {'ALWAYS','DOUYIN','XIAOHONGSHU'}
    finance_components = {'market.input','market.indicators','market.chart'}
    for p in preset_list:
        pid = p.get('id','?')
        check(p.get('version') == 1, pid + ': preset version must start at 1')
        check(p.get('baseTemplate') in template_ids and p.get('baseTemplate') in {'SCREENCAST','REAL_PERSON','AI_STORY'},
              pid + ': unknown base template')
        check(isinstance(p.get('name'), str) and 1 <= len(p.get('name','')) <= 80, pid + ': bad preset name')
        check(isinstance(p.get('description'), str) and len(p.get('description','')) <= 500, pid + ': description too long')
        steps = p.get('steps', [])
        check(isinstance(steps, list) and 1 <= len(steps) <= 60, pid + ': steps must be 1..60')
        step_map, seen_ids, seen_anchors, graph = {}, set(), set(), {}
        for s in steps:
            sid = s.get('id','?')
            check(isinstance(s.get('id'), str) and safe_id.match(str(s.get('id'))) and s.get('id') not in forbidden,
                  pid + '/' + sid + ': unsafe step id')
            check(s.get('id') not in seen_ids, pid + ': duplicate step id ' + sid)
            seen_ids.add(s.get('id'))
            step_map[s.get('id')] = s
            component = component_map.get(s.get('componentId'))
            check(component is not None, pid + '/' + sid + ': unknown component')
            if component is None:
                component = {}
            check(isinstance(s.get('name'), str) and 1 <= len(s.get('name','')) <= 80, pid + '/' + sid + ': bad name')
            for coord in ['x','y']:
                value = s.get(coord)
                check(isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 10000,
                      pid + '/' + sid + ': coordinate out of range')
            deps = s.get('dependsOn')
            check(isinstance(deps, list) and len(set(deps)) == len(deps), pid + '/' + sid + ': duplicate dependsOn')
            graph[s.get('id')] = deps if isinstance(deps, list) else []
            if s.get('condition') is not None:
                check(s.get('condition') in condition_values, pid + '/' + sid + ': invalid condition')
                check(component.get('kind') != 'NODE', pid + '/' + sid + ': NODE cannot set condition')
            if s.get('prompt') is not None:
                check(isinstance(s.get('prompt'), str) and len(s.get('prompt')) <= 2000, pid + '/' + sid + ': prompt too long')
            if s.get('source') is not None:
                check(isinstance(s.get('source'), str) and len(s.get('source')) <= 300, pid + '/' + sid + ': source too long')
            if s.get('period') is not None:
                check(s.get('componentId') == 'market.indicators', pid + '/' + sid + ': period only for indicators')
                check(isinstance(s.get('period'), int) and not isinstance(s.get('period'), bool)
                      and 2 <= s.get('period') <= 60, pid + '/' + sid + ': period must be 2..60')
            if component.get('kind') == 'NODE':
                role = s.get('agentRole')
                check(role is None or role == '' or role in agent_ids, pid + '/' + sid + ': unknown agent role')
                model = s.get('modelId')
                check(model is None or model == '' or (isinstance(model, str) and model_ref.match(model)),
                      pid + '/' + sid + ': invalid model reference')
                anchor_id = component.get('nodeId')
                check(anchor_id not in seen_anchors, pid + ': duplicate NODE anchor in workflow ' + str(anchor_id))
                seen_anchors.add(anchor_id)
            else:
                check(not s.get('agentRole'), pid + '/' + sid + ': only NODE can override role')
                check(not s.get('modelId'), pid + '/' + sid + ': only NODE can override model')
        for s in steps:
            sid = s.get('id')
            component = component_map.get(s.get('componentId'), {})
            anchor = int(str(component.get('nodeId','N00'))[1:])
            for dep_id in s.get('dependsOn', []) if isinstance(s.get('dependsOn'), list) else []:
                check(dep_id != sid, pid + '/' + sid + ': self dependency')
                dep = step_map.get(dep_id)
                if dep is None:
                    check(False, pid + '/' + sid + ': dangling dependency ' + str(dep_id))
                    continue
                dep_component = component_map.get(dep.get('componentId'), {})
                dep_anchor = int(str(dep_component.get('nodeId','N00'))[1:])
                check(dep_anchor <= anchor, pid + '/' + sid + ': edge points from later anchor to earlier anchor')
                if dep_component.get('kind') == 'NODE':
                    check(dep_anchor < anchor, pid + '/' + sid + ': NODE edge must target a later anchor')
        check(acyclic(graph), pid + ': workflow dependency cycle')
        for s in steps:
            deps = s.get('dependsOn', []) if isinstance(s.get('dependsOn'), list) else []
            direct = [step_map[d] for d in deps if d in step_map]
            if s.get('componentId') == 'market.indicators':
                check(len(direct) == 1 and direct[0].get('componentId') == 'market.input',
                      pid + '/' + s.get('id','?') + ': indicators require exactly one market.input dependency')
            if s.get('componentId') == 'market.chart':
                check(len(direct) == 1 and direct[0].get('componentId') == 'market.indicators',
                      pid + '/' + s.get('id','?') + ': chart requires exactly one market.indicators dependency')
        finance_steps = [s for s in steps if s.get('componentId') in finance_components]
        if len(finance_steps) > 1:
            first_condition = finance_steps[0].get('condition') or 'ALWAYS'
            check(all((s.get('condition') or 'ALWAYS') == first_condition for s in finance_steps),
                  pid + ': finance steps must share the same condition')
        # 预设画布按卡片 210x100 排布，避免重叠并保持可读列行间距。
        for i in range(len(steps)):
            for j in range(i + 1, len(steps)):
                a, b = steps[i], steps[j]
                dx = abs(a.get('x',0) - b.get('x',0))
                dy = abs(a.get('y',0) - b.get('y',0))
                check(not (dx < 210 and dy < 100), pid + ': overlapping steps ' + str(a.get('id')) + '/' + str(b.get('id')))
                if dx == 0:
                    check(dy >= 152, pid + ': same-column row gap below 152')
                else:
                    check(dx >= 275, pid + ': column gap below 275')
        if pid == 'finance':
            input_steps = [s for s in steps if s.get('componentId') == 'market.input']
            check(bool(input_steps) and any(not s.get('dependsOn') for s in input_steps),
                  'finance: market.input must be able to start without fixed nodes')
            check(any(s.get('componentId') == 'market.indicators' and step_map.get((s.get('dependsOn') or [''])[0], {}).get('componentId') == 'market.input'
                      for s in steps), 'finance: indicators must follow input')
            check(any(s.get('componentId') == 'market.chart' for s in steps), 'finance: chart step required')
            def ancestors(sid):
                found, stack = set(), list(step_map.get(sid, {}).get('dependsOn', []))
                while stack:
                    item = stack.pop()
                    if item in found or item not in step_map:
                        continue
                    found.add(item)
                    stack.extend(step_map[item].get('dependsOn', []))
                return found
            script_ids = [s.get('id') for s in steps if s.get('componentId') == 'node.n22']
            board_ids = [s.get('id') for s in steps if s.get('componentId') == 'node.n24']
            check(bool(script_ids) and any(any(step_map.get(a, {}).get('componentId') == 'market.indicators' for a in ancestors(sid)) for sid in script_ids),
                  'finance: script must trace back to indicators')
            check(bool(board_ids) and any(any(step_map.get(a, {}).get('componentId') == 'market.chart' for a in ancestors(sid)) for sid in board_ids),
                  'finance: storyboard must trace back to chart')
        if pid == 'narrative':
            text = '\n'.join([p.get('name',''), p.get('description','')] + [str(s.get(k,'')) for s in steps for k in ['name','prompt','source']])
            check('《山君》' in text and '7714615876758162715' in text, 'narrative: Shanjun reference standard required')
            check('其他作品' in text or '其他参考' in text, 'narrative: alternative reference entry required')
            check(any(s.get('componentId') == 'reference.select' for s in steps), 'narrative: reference selection step required')

    config = load('examples/model-config.example.json')
    providers = {p.get('id'):p for p in config.get('providers',[])}
    models = {m.get('id'):m for m in config.get('models',[])}
    presets = {p.get('id'):p for p in config.get('presets',[])}
    for p in providers.values():
        check(p.get('enabled') is False, 'sample provider must be disabled')
        check('.invalid' in p.get('baseUrl',''), 'sample endpoint must be non-operational')
        check(p.get('credentialRef','').startswith('secret://'), 'credentialRef required')
    for m in models.values():
        check(m.get('providerId') in providers, 'unknown provider')
        check(set(m.get('capabilities',[])) <= cap_ids, 'unknown model capability')
        check(not m.get('verifiedCapabilities'), 'sample capabilities are not tested')
        check(m.get('enabled') is False, 'sample model must be disabled')
    for p in presets.values():
        check(p.get('modelId') in models, 'unknown preset model')
    routing = config.get('routing',{})
    def verify_binding(cap, binding):
        check(cap in cap_ids, 'unknown binding capability')
        check(binding.get('modelId') in models, 'unknown binding model')
        if binding.get('presetId'):
            preset = presets.get(binding['presetId'],{})
            check(preset.get('modelId') == binding.get('modelId'), 'binding preset/model mismatch')
    for cap, binding in routing.get('defaults',{}).items():
        verify_binding(cap,binding)
    for agent, bindings in routing.get('agentDefaults',{}).items():
        check(agent in agent_ids, 'unknown role binding')
        for cap, binding in bindings.items():
            verify_binding(cap,binding)
    fallbacks = routing.get('fallbacks',{})
    for key, targets in fallbacks.items():
        check(key in models and all(x in models for x in targets), 'unknown fallback model')
    check(acyclic(fallbacks), 'fallback cycle')
    check(config.get('execution',{}).get('networkEnabled') is False, 'sample network must remain off')
    project = load('examples/project.example.json')
    check(project.get('workflowTemplateId') in {t['id'] for t in templates}, 'unknown template')
    for key, bindings in project.get('nodeOverrides',{}).items():
        check(key in node_map, 'unknown override node')
        for cap, binding in bindings.items():
            check(cap in cap_ids and binding.get('modelId') in models, 'invalid override binding')
            if binding.get('presetId'):
                check(binding['presetId'] in presets, 'unknown override preset')
    sample = load('examples/node-result.example.json')
    definition = node_map.get(sample.get('nodeId'),{}).get('output',{})
    artifact = sample.get('artifact',{})
    check(artifact.get('type') == definition.get('artifactType'), 'output artifact type mismatch')
    check(set(definition.get('requiredFields',[])) <= set(artifact.get('payload',{})), 'required output field missing')
    failure = load('examples/node-failure.example.json')
    check(failure.get('status') == 'FAILED' and 'artifact' not in failure, 'failure must not fabricate successful artifact')
    check(bool(failure.get('error',{}).get('code')), 'failure requires error code')
    tool = load('examples/comfyui-registration.example.json')
    check(tool.get('implementationStatus') == 'DOCUMENTED' and tool.get('enabled') is False, 'tool must remain unimplemented')
    check(not tool.get('capabilitiesVerified'), 'tool sample cannot claim verification')

    # 仅检查 Schema 文档基本完整性；并未执行完整 JSON Schema 标准验证。
    schemas = list((ROOT/'specs/schemas').glob('*.json'))
    check(len(schemas) >= 3, 'three design schemas required')
    for p in schemas:
        schema = load(str(p.relative_to(ROOT)))
        check('$schema' in schema and 'type' in schema, 'incomplete schema: '+p.name)
    result_schema = load('specs/schemas/node-result.schema.json')
    check('artifact' not in result_schema.get('required',[]), 'failure envelope cannot require artifact')
    check(len(result_schema.get('allOf',[])) == 51, 'success/failure and active-node result mapping required')
    for md in list(ROOT.glob('*.md'))+list((ROOT/'docs').rglob('*.md')):
        text = md.read_text(encoding='utf-8')
        check('\ufffd' not in text, 'replacement character: '+md.name)
        for target in re.findall(r'\]\(([^)]+)\)',text):
            target = target.strip('<>').split('#')[0]
            if target and '://' not in target:
                check((md.parent/target).exists(), 'broken link: '+md.name+' -> '+target)
    catalog = ROOT/'docs/02-node-catalog.md'
    if catalog.exists():
        check(re.findall(r'^### (N\d{2}) ',catalog.read_text(encoding='utf-8'),re.MULTILINE) == expected, 'catalog must list 49 active nodes once')
    else:
        check(False,'catalog missing')
    if ERRORS:
        for error in ERRORS:
            print('FAIL: '+error)
        return 1
    print('PASS: 49 active nodes, 22 roles, 25 capability groups, 6 gates, 3 complete templates')
    print('PASS: dependency DAGs, references, offline examples, JSON and local links')
    print('NOTE: no application or external integration tests were performed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
