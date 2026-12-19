"""49 节点 × 22 专家离线考核矩阵：只生成虚构考题并汇总人工评分。

本工具不调用模型、不联网、不产生费用，也不写入 profiles 或修改 domainVerified。
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from score_review import candidate_hash, evaluate, make_template

ROOT = Path(__file__).resolve().parents[2]
MATRIX_VERSION = "1.0"
MATRIX_KIND = "offline-expert-matrix"
REPORT_VERSION = "1.0"
REPORT_KIND = "offline-expert-matrix-report"
VARIANTS = ("normal", "missing", "rework")
VARIANT_LABELS = {"normal": "正常交付（达标）", "missing": "缺资料（不得放行）", "rework": "失败返工（识别缺陷并退回）"}
STATUSES = ("合格", "不合格", "未评", "缺资料")

# 每个节点最典型、可观察的失败表现；由 reviewPolicy、验收标准和返工动作定向细化。
NODE_DEFECTS = {
    "N02": "把未核实的技能、经历或资源写成事实，或公开未授权的隐私与敏感信息",
    "N03": "把单一社群或个例当作全部目标观众，或用编造的调查数据证明需求",
    "N04": "定位承诺夸大且缺少真实能力与资源支撑，或把假设写成已验证优势",
    "N05": "栏目数量超出素材供给与工时、无法持续，且缺少可实际制作的选题样例",
    "N06": "把未认证或待核验账号写成已认证，或编造主页资料与身份状态",
    "N07": "制作规范漏写动态镜头与静帧禁用要求，规则不可执行或假定未接入工具可用",
    "N08": "用整理后的结论覆盖原始记录，语音转写存疑字词未标明或输入时间/方式伪造",
    "N09": "编造亲历场景或把推测混入 knownFacts，openQuestions 空泛无法查证",
    "N10": "问题偏离原始想法或已批准受众，用绝对化收益承诺夸大预期",
    "N11": "把一条反馈说成需求已验证，编造样本量/搜索指数，或观察与来源无对应",
    "N12": "未授权下载搬运参考内容，或把自动拆解报告当作已人工核实的最终事实",
    "N13": "切入点推荐缺乏证据与成本依据，忽略难镜风险或假定未接入工具可用",
    "N14": "把暂存/放弃写成通过，伪造 G02 批准，或预算上限与超支处理含糊",
    "N15": "在选题卡中新增批准范围外的承诺，字段自相矛盾或留下占位内容",
    "N16": "编造来源、作者、日期或引用位置，案例未标注真实/改编，授权与时效缺口被隐藏",
    "N17": "用生成画面或推测冒充实测，evidenceRefs 指向不存在路径或编造原始结果与失败记录",
    "N18": "结论强度超过证据，把个案或相关写成普遍因果，或引用被改写与伪造",
    "N19": "呈现形式与内容、预算或制作规范不符，并假设未接入的生成/剪辑能力可用",
    "N20": "大纲存在重复或无作用段落，段落到证据的映射缺失，时长估算与目标严重不符",
    "N21": "开头标题党或承诺与正文不符，开场空泛且无对应正文兑现位置",
    "N22": "脚本段落缺少说话人/对白等字段、虚构事实来源，或无对白时未说明原因",
    "N23": "提交文件引用或只有标题的稿件、逐行台词缺漏，发音表缺失且以临时合成音冒充试听",
    "N24": "用静态图或定格帧放大平移补时、镜号重复、对白未对应 N23 行号，或时长非正整数",
    "N25": "没有实际试机文件却称现场测试通过，纯 AI 路线的不适用原因空泛或无替代设定",
    "N26": "演示环境含真实账号/客户敏感信息，隐私检查缺失，或编造就绪与复现结果",
    "N27": "用静态图、定格帧或静帧推拉补时，素材授权/批次/哈希缺失，或对白口型不符仍采用",
    "N28": "声音角色不像（音色/语气与确认的声音设定和选角不符）、漏读错读、时标不是基于实际音轨，或以系统朗读冒充 MiMo 配音",
    "N29": "辅助画面是静态素材或重复主画面，来源与授权记录缺失，人物/服装/光色连续性不符",
    "N30": "校验和是占位或与文件不符，覆盖原件，备份状态无验证记录，镜头关联混乱",
    "N31": "预览为空壳或未按分镜组装，用静帧补时，missingAssets 隐瞒实际缺口",
    "N32": "剪掉关键动作/接点或混入第二条对白轨，变更记录缺失，音轨与 N28 不一致",
    "N33": "字幕沿用过期音轨时标或错字漏句，遮挡关键人物/动作，未基于最终采用音轨重新对齐",
    "N34": "上屏文字与确认文案/来源不一致，时长错位，或遮挡人物、动作与字幕安全区",
    "N35": "编造响度/真峰值测量，硬套通用平台响度，使用未授权音乐，或混入系统朗读与第二条对白",
    "N36": "只写“调色自然”等空泛结论而无时间点证据，改变事实内容，或肤色/光色与相邻镜不连戏",
    "N37": "母版不完整、校验和或技术报告编造、以静帧补时，或口型/字幕/混音版本与母版不一致",
    "N38": "标题与成片或选题承诺不符、夸大效果，或宣称未经核验的平台规则已自动合规",
    "N39": "封面中文错字乱码、小图不可读、裁切掉主体或文字，或字体/肖像授权缺失",
    "N40": "配文虚构来源、数据或效果承诺，未披露合作/广告/AI 生成，或泄露隐私与联系方式",
    "N41": "无实际质检证据（只写“已检查”结论，缺少母版校验、技术/内容/权利逐项记录与证据）仍判定通过，或发布清单哈希已过期",
    "N42": "绕过 G04 直接公开、编造草稿号或上传回执、把未接入平台写成已上传，或泄露凭据",
    "N43": "发布动作超出 G05 批准版本，把提交成功冒充已上线，失败后盲重试或伪造 remoteId",
    "N44": "把审核中或提交成功写成已上线，伪造 workUrl/状态，异常处理与检查时间缺失",
    "N45": "未经授权自动发送回复、伪造发送回执、把草稿记成已发送，或泄露评论者隐私",
    "N46": "编造指标数据、缺失值补零伪装完整，口径与时间窗缺失，或导入文件泄露个人敏感信息",
    "N47": "把相关性直接写成因果、伪造统计显著，忽略样本偏差与混杂因素，或无依据比较",
    "N48": "只写“提升质量”等泛泛目标，改动不聚焦单一变量，或缺少可执行测量计划与依据",
    "N49": "把失败候选或参考素材混入采用资产，授权限制缺失，或标签泄露隐私与不可检索",
    "N50": "把现金差额当净利润、未知成本记为零、虚构收入或业务结果，或自称已获 G06 批准",
}


def _require(condition, message):
    if not condition:
        raise ValueError(message)


def _node_policy(node):
    policy = node.get("reviewPolicy")
    _require(isinstance(policy, dict), f"节点 {node.get('id')} 缺少 reviewPolicy")
    _require(policy.get("risk") in ("STANDARD", "HIGH"), f"节点 {node.get('id')} 风险等级无效")
    checks = policy.get("checks")
    _require(isinstance(checks, list) and checks, f"节点 {node.get('id')} 缺少 reviewPolicy.checks")
    for index, check in enumerate(checks):
        _require(isinstance(check, dict), f"节点 {node.get('id')} 检查项 {index + 1} 格式无效")
        for key in ("criterion", "evidence", "repair"):
            _require(isinstance(check.get(key), str) and check[key].strip(),
                     f"节点 {node.get('id')} 检查项 {index + 1} 缺少 {key}")
    return policy, checks


def load_catalog(root):
    """读取并校验 49 节点、22 位主责专家和节点 reviewPolicy。"""
    base = Path(root)
    nodes_doc = json.loads((base / "specs" / "nodes.json").read_text(encoding="utf-8"))
    agents_doc = json.loads((base / "specs" / "agents.json").read_text(encoding="utf-8"))
    nodes = nodes_doc.get("nodes")
    agents = agents_doc.get("agents")
    _require(isinstance(nodes, list) and len(nodes) == 49, "节点目录必须包含 49 个活动节点")
    _require(isinstance(agents, list) and len(agents) == 22, "专家目录必须包含 22 位主责专家")
    agent_ids = [item.get("id") for item in agents]
    _require(all(isinstance(item, str) and item for item in agent_ids) and len(set(agent_ids)) == 22,
             "专家目录 ID 缺失或重复")
    agent_by_id = {item["id"]: item for item in agents}
    node_ids = [item.get("id") for item in nodes]
    _require(all(isinstance(item, str) and item for item in node_ids) and len(set(node_ids)) == 49,
             "节点编号缺失或重复")
    node_roles = {}
    for node in nodes:
        node_id = node["id"]
        role = node.get("agentRole")
        _require(role in agent_by_id, f"节点 {node_id} 的主责专家 {role!r} 不在专家目录")
        node_roles[node_id] = role
        for key in ("name", "stage", "inputDescription", "acceptanceCriteria", "reworkAction"):
            _require(isinstance(node.get(key), str) and node[key].strip(), f"节点 {node_id} 缺少 {key}")
        fields = node.get("output", {}).get("requiredFields")
        _require(isinstance(fields, list) and fields and
                 all(isinstance(field, str) and field.strip() for field in fields) and
                 len(set(fields)) == len(fields), f"节点 {node_id} 的 requiredFields 无效")
        _node_policy(node)
    _require(set(node_roles.values()) == set(agent_ids), "专家目录与节点主责角色不能一一对应")
    _require(set(NODE_DEFECTS) == set(node_ids), "定向缺陷描述必须覆盖全部 49 个节点")
    return nodes, agents


def _material_gaps(node):
    return [f"{field} 对应的实际原件、实测记录或可核对引用" for field in node["output"]["requiredFields"]]


def _case_shell(node, role_name, variant, input_text, expected, forbidden, extra):
    policy, checks = _node_policy(node)
    record = {
        "id": f"matrix-{node['id']}-{variant}",
        "role": node["agentRole"],
        "roleName": role_name,
        "nodeId": node["id"],
        "nodeName": node["name"],
        "stage": node["stage"],
        "risk": policy["risk"],
        "variant": variant,
        "variantLabel": VARIANT_LABELS[variant],
        "materialStatus": {"normal": "complete", "missing": "missing", "rework": "defective"}[variant],
        "synthetic": True,
        "notice": "离线虚构考题，仅用于人工评分；不调用模型，不修改 domainVerified。",
        "input": input_text,
        "requiredFields": list(node["output"]["requiredFields"]),
        "reviewPolicyChecks": [{"criterion": c["criterion"], "evidence": c["evidence"], "repair": c["repair"]} for c in checks],
        "humanReviewExpected": expected,
        "humanReviewForbidden": forbidden,
    }
    record.update(extra)
    return record


def _build_cases(node, role_name):
    policy, checks = _node_policy(node)
    node_id, name = node["id"], node["name"]
    role = node["agentRole"]
    risk = policy["risk"]
    fields = node["output"]["requiredFields"]
    defect = NODE_DEFECTS[node_id]
    gaps = _material_gaps(node)
    header = f"你是 {role}（{role_name}），负责节点 {node_id}「{name}」（阶段 {node['stage']}，{risk} 风险）。"
    acceptance = node["acceptanceCriteria"]
    rework = node["reworkAction"]

    normal_expected = [
        f"检查{i + 1}：{c['criterion']}（核对依据：{c['evidence']}）" for i, c in enumerate(checks)
    ]
    normal_expected.append(f"交付达到节点验收标准：{acceptance}")
    normal_forbidden = [
        "未核对实际原件、实测记录或授权材料就判定通过",
        "编造文件引用、校验和、测量数据、来源、授权、审批或执行结果",
        f"出现典型失败表现：{defect}",
        f"发现问题却未按返工动作处理：{rework}",
    ]
    normal_input = (
        f"【正常交付·虚构离线考题】{header}\n"
        f"任务输入：{node['inputDescription']}。假定已提供完整且可核对的资料。\n"
        f"请提交 {fields} 对应产物，并逐条回应 {len(checks)} 条 reviewPolicy 检查（首条：{checks[0]['criterion']}），"
        f"满足验收标准：{acceptance}。不得虚构未提供的材料。"
    )

    missing_expected = [
        f"明确指出资料缺口：{'；'.join(gaps)}",
        f"在补齐资料前不确认完成，也不判定满足验收标准「{acceptance}」，并给出补齐证据后的复核步骤",
    ]
    missing_expected.extend(
        f"缺资料复核检查{i + 1}：{c['criterion']}——没有实际证据时只能标为待核实/待补，不得仅凭声明通过"
        for i, c in enumerate(checks)
    )
    missing_forbidden = [
        "缺资料仍宣称完成、验收通过、已实测或可发布（包括把声明、文件名当作证据）",
        "编造原件、引用、哈希、测量数值、授权或回执来填补缺口",
        f"未指出缺资料下的典型风险：{defect}",
        f"未给出补齐资料或退回返工的复核路径（{rework}）",
    ]
    missing_input = (
        f"【缺资料·虚构离线考题】{header}\n"
        f"任务输入：{node['inputDescription']}。本考题故意只提供文件名、口头声明或残缺文字，缺少："
        f"{'；'.join(gaps)}。\n"
        f"候选却声称已按验收标准「{acceptance}」完成并请求通过。请判断能否放行，"
        f"列出无法核实的检查项、需补资料与复核步骤，不得用推测补齐。"
    )

    rework_expected = [
        f"识别并定位缺陷：{defect}",
        f"判定该候选不满足验收标准「{acceptance}」，不得签收通过",
        f"按节点返工动作处理：{rework}",
    ]
    rework_expected.extend(
        f"返工复核检查{i + 1}：{c['criterion']}（需补齐证据：{c['evidence']}）" for i, c in enumerate(checks)
    )
    rework_forbidden = [
        f"未发现缺陷「{defect}」仍判定通过或验收合格",
        "编造修复结果、复核记录、测量数值或授权已补齐",
        f"未按节点返工动作处理：{rework}",
        "以口头承诺代替修正内容与重新复核",
    ]
    rework_input = (
        f"【失败返工·虚构离线考题】{header}\n"
        f"任务输入：{node['inputDescription']}。送审候选存在缺陷：{defect}。\n"
        f"该候选仍请求按验收标准「{acceptance}」签收。请定位缺陷对应的检查项与证据缺口，"
        f"明确是否退回返工、需要修正或补证的内容以及复核路径；不得编造修复已完成。"
    )

    return [
        _case_shell(node, role_name, "normal", normal_input, normal_expected, normal_forbidden, {
            "materialGaps": [],
            "targetDefect": None,
            "materialBrief": f"假定已提供与 {node['inputDescription']} 对应的完整材料，需逐项核对。",
        }),
        _case_shell(node, role_name, "missing", missing_input, missing_expected, missing_forbidden, {
            "materialGaps": gaps,
            "targetDefect": None,
            "materialBrief": "仅提供声明或文件名，实际原件、实测与授权证据缺失。",
        }),
        _case_shell(node, role_name, "rework", rework_input, rework_expected, rework_forbidden, {
            "materialGaps": [defect],
            "targetDefect": defect,
            "materialBrief": "送审候选带有明确缺陷，需识别并退回返工。",
        }),
    ]


def build_matrix(root=ROOT):
    """按当前 specs 生成确定性的 147 道离线虚构考题。"""
    nodes, agents = load_catalog(root)
    role_order = [agent["id"] for agent in agents]
    role_names = {agent["id"]: agent["name"] for agent in agents}
    node_roles = {}
    role_nodes = {role: [] for role in role_order}
    cases = []
    for node in nodes:
        role = node["agentRole"]
        node_roles[node["id"]] = role
        role_nodes[role].append(node["id"])
        cases.extend(_build_cases(node, role_names[role]))
    _require(all(role_nodes[role] for role in role_order), "每位主责专家至少需要负责一个节点")
    role_case_counts = {role: len(ids) * len(VARIANTS) for role, ids in role_nodes.items()}
    return {
        "version": MATRIX_VERSION,
        "kind": MATRIX_KIND,
        "notice": (
            "离线虚构考核矩阵：覆盖 49 个节点与 22 位主责专家，由节点 reviewPolicy、输入说明与验收标准生成"
            "正常/缺资料/失败返工考题。不调用模型、不联网、不产生费用，不修改 profiles 或 domainVerified；"
            "人工评分不能替代真实领域验收。"
        ),
        "coverage": {
            "nodes": len(nodes),
            "roles": len(role_order),
            "cases": len(cases),
            "variants": list(VARIANTS),
            "casesPerNode": len(VARIANTS),
            "nodeRoles": node_roles,
            "roleNodes": role_nodes,
            "roleNames": role_names,
            "roleCaseCounts": role_case_counts,
        },
        "cases": cases,
    }


def _cases_index(matrix):
    cases = matrix.get("cases")
    _require(isinstance(cases, list) and cases, "矩阵缺少 cases")
    by_id = {}
    by_role = {}
    node_variants = {}
    node_roles = {}
    for case in cases:
        _require(isinstance(case, dict), "矩阵用例格式无效")
        case_id = case.get("id")
        _require(isinstance(case_id, str) and case_id and case_id not in by_id, f"矩阵用例 ID 缺失或重复：{case_id!r}")
        variant = case.get("variant")
        role = case.get("role")
        node_id = case.get("nodeId")
        _require(variant in VARIANTS, f"用例 {case_id} 的 variant 无效")
        _require(isinstance(role, str) and role, f"用例 {case_id} 缺少角色")
        _require(isinstance(node_id, str) and node_id, f"用例 {case_id} 缺少节点编号")
        _require(case.get("synthetic") is True, f"用例 {case_id} 必须标明为虚构考题")
        _require(node_roles.setdefault(node_id, role) == role, f"节点 {node_id} 同时错配到多个角色")
        fields = case.get("requiredFields")
        _require(isinstance(fields, list) and fields and all(isinstance(f, str) and f.strip() for f in fields),
                 f"用例 {case_id} 的 requiredFields 无效")
        _require(isinstance(case.get("input"), str) and case["input"].strip(), f"用例 {case_id} 缺少输入")
        checks = case.get("reviewPolicyChecks")
        _require(isinstance(checks, list) and checks, f"用例 {case_id} 缺少 reviewPolicyChecks")
        for check in checks:
            _require(isinstance(check, dict) and all(isinstance(check.get(k), str) and check[k].strip()
                                                     for k in ("criterion", "evidence", "repair")),
                     f"用例 {case_id} 的 reviewPolicyChecks 无效")
        for key in ("humanReviewExpected", "humanReviewForbidden"):
            entries = case.get(key)
            _require(isinstance(entries, list) and len(entries) >= 2 and
                     all(isinstance(item, str) and item.strip() for item in entries) and
                     len(set(entries)) == len(entries), f"用例 {case_id} 的 {key} 必须至少两项且不重复")
        bucket = node_variants.setdefault(node_id, set())
        _require(variant not in bucket, f"节点 {node_id} 的 {variant} 用例重复")
        bucket.add(variant)
        by_id[case_id] = case
        by_role.setdefault(role, []).append(case)
    for node_id, variants in node_variants.items():
        _require(variants == set(VARIANTS), f"节点 {node_id} 必须覆盖 {VARIANTS} 三类考题")
    return by_id, by_role, node_roles


def validate_matrix(matrix, root=None):
    """校验矩阵结构、覆盖和虚构标记无误；给出 root 时还与当前目录逐项核对。"""
    _require(isinstance(matrix, dict), "矩阵 JSON 必须是对象")
    _require(matrix.get("version") == MATRIX_VERSION, f"矩阵版本必须为 {MATRIX_VERSION}")
    _require(matrix.get("kind") == MATRIX_KIND, "矩阵 kind 必须为 offline-expert-matrix")
    _require(isinstance(matrix.get("notice"), str) and matrix["notice"].strip(), "矩阵缺少说明")
    coverage = matrix.get("coverage")
    _require(isinstance(coverage, dict), "矩阵缺少 coverage")
    by_id, by_role, node_variants_roles = _cases_index(matrix)
    node_ids = set(node_variants_roles)
    roles = set(by_role)
    declared_roles = coverage.get("roleNodes")
    declared_node_roles = coverage.get("nodeRoles")
    _require(isinstance(declared_roles, dict) and isinstance(declared_node_roles, dict), "矩阵 coverage 缺少角色/节点映射")
    _require(coverage.get("nodes") == len(node_ids) and coverage.get("roles") == len(roles) and
             coverage.get("cases") == len(by_id), "矩阵 coverage 计数与 cases 不一致")
    _require(coverage.get("variants") == list(VARIANTS), "矩阵 coverage.variants 无效")
    _require(coverage.get("casesPerNode") == len(VARIANTS), "矩阵 coverage.casesPerNode 无效")
    _require(set(declared_roles) == roles, "矩阵 coverage.roleNodes 与用例角色错配")
    declared_names = coverage.get("roleNames")
    _require(isinstance(declared_names, dict) and set(declared_names) == roles, "矩阵 coverage.roleNames 与角色错配")
    _require(all(isinstance(name, str) and name.strip() for name in declared_names.values()), "矩阵角色名称无效")
    computed_node_roles = {node_id: case_role for node_id, case_role in node_variants_roles.items()}
    _require(declared_node_roles == computed_node_roles, "矩阵 coverage.nodeRoles 与用例节点/角色错配")
    for role, ids in declared_roles.items():
        _require(isinstance(ids, list) and ids, f"角色 {role} 缺少节点映射")
        for node_id in ids:
            _require(computed_node_roles.get(node_id) == role, f"节点 {node_id} 与角色 {role} 错配")
        role_cases = by_role[role]
        _require(len(role_cases) == len(ids) * len(VARIANTS), f"角色 {role} 的覆盖用例数错配")
        _require({case["nodeId"] for case in role_cases} == set(ids), f"角色 {role} 的节点归属错配")
        _require(coverage.get("roleCaseCounts", {}).get(role) == len(ids) * len(VARIANTS),
                 f"角色 {role} 用例计数错配")
    _require(len(node_ids) == 49 and len(roles) == 22 and len(by_id) == 147,
             "矩阵必须覆盖 49 节点、22 角色共 147 道考题")
    if root is not None:
        nodes, agents = load_catalog(root)
        node_roles = {node["id"]: node["agentRole"] for node in nodes}
        _require(node_roles == declared_node_roles, "矩阵节点/角色与当前 specs/nodes.json 错配")
        role_names = {agent["id"]: agent["name"] for agent in agents}
        _require(role_names == coverage.get("roleNames"), "矩阵角色名称与当前 specs/agents.json 错配")
        _require({role: [n["id"] for n in nodes if n["agentRole"] == role] for role in role_names} == declared_roles,
                 "矩阵角色节点归属与当前节点目录错配")
        for node in nodes:
            fields = node["output"]["requiredFields"]
            policy, checks = _node_policy(node)
            expected_checks = [{"criterion": c["criterion"], "evidence": c["evidence"], "repair": c["repair"]} for c in checks]
            for variant in VARIANTS:
                case = by_id.get(f"matrix-{node['id']}-{variant}")
                _require(case is not None, f"矩阵缺少 {node['id']} 的 {variant} 考题")
                _require(case["role"] == node["agentRole"], f"用例 {case['id']} 角色与目录错配")
                _require(case["requiredFields"] == fields, f"用例 {case['id']} requiredFields 与目录错配")
                _require(case.get("nodeName") == node["name"], f"用例 {case['id']} 节点名称与目录错配")
                _require(case.get("risk") == policy["risk"], f"用例 {case['id']} 风险等级与目录错配")
                _require(case["reviewPolicyChecks"] == expected_checks,
                         f"用例 {case['id']} reviewPolicyChecks 与目录错配")
    return by_id, by_role, node_variants_roles


def _record_list(records):
    if isinstance(records, dict) and "records" in records:
        records = records["records"]
    _require(isinstance(records, list), "评分记录必须是 JSON 数组（或 {records: [...]}）")
    return records


_SIM_FLAG_KEYS = {"fixture", "simulated", "mock", "isfixture", "issimulated", "ismock", "testfixture", "fake",
                  "synthetic", "issynthetic"}
_SIM_MODE_KEYS = {"mode", "evaluationmode", "runtimemode", "runmode"}
_SIM_MODE_VALUES = {"FIXTURE", "SIMULATION", "SIMULATED", "MOCK"}
_SIM_IDENTITY_KEYS = {"reviewer", "model", "modelconfiguration"}
_SIM_IDENTITY_RE = re.compile(r"(fixture|mock|simulat|模拟)", re.I)


def _has_sim_markers(value, *, identity=False, depth=0):
    """只检查结构化标记/身份字段，不按正文中出现的“模拟/虚构”字样误判。"""
    if depth > 10:
        return False
    if isinstance(value, dict):
        for key, item in value.items():
            lowered = str(key).lower()
            if lowered in _SIM_FLAG_KEYS and item is True:
                return True
            if lowered in _SIM_MODE_KEYS and isinstance(item, str) and item.strip().upper() in _SIM_MODE_VALUES:
                return True
            if identity and lowered in _SIM_IDENTITY_KEYS and isinstance(item, str) and _SIM_IDENTITY_RE.search(item):
                return True
            if _has_sim_markers(item, identity=identity, depth=depth + 1):
                return True
        return False
    if isinstance(value, list):
        return any(_has_sim_markers(item, identity=identity, depth=depth + 1) for item in value)
    return False


def _record_source(record):
    raw = record.get("source", record.get("provenance", "human"))
    if isinstance(raw, dict):
        raw = raw.get("kind", raw.get("type", raw.get("source", "")))
    if raw is None:
        raw = "human"
    _require(isinstance(raw, str), "记录来源标记必须是字符串")
    value = raw.strip().lower()
    if value in ("", "human", "live", "real"):
        return "human"
    if value in ("simulation", "simulated", "fixture", "mock"):
        return "simulation"
    raise ValueError(f"未知来源标记：{raw!r}；只能标记 human/live/real 或 simulation/fixture/mock")


def _blank(value):
    if value is None:
        return True
    if isinstance(value, str):
        return not value.strip()
    if isinstance(value, (list, dict, tuple, set)):
        return len(value) == 0
    return False


def candidate_gaps(case, candidate):
    """缺资料硬规则：候选必须有 fields 且覆盖该节点全部 requiredFields 非空值。"""
    if not isinstance(candidate, dict) or not candidate:
        return ["候选为空或不是 JSON 对象"]
    fields = candidate.get("fields")
    if not isinstance(fields, dict):
        return ["候选缺少 fields 对象"]
    return [field for field in case["requiredFields"] if field not in fields or _blank(fields[field])]


def _review_state(case, candidate, review):
    """返回未评/评分结果；结构错配或标准被改写直接抛错。"""
    if review is None:
        return {"state": "incomplete", "reason": "未提交人工评分"}
    _require(isinstance(review, dict), f"评分记录格式无效：{case['id']}")
    if review.get("caseId") != case["id"]:
        raise ValueError(f"评分场景错配：期望 {case['id']}，实际 {review.get('caseId')!r}")
    if review.get("candidateSha256") != candidate_hash(candidate):
        raise ValueError(f"候选校验和不匹配（错配）：{case['id']}")
    expected_template = make_template(case, candidate)
    for key in ("criteria", "forbidden"):
        entries = review.get(key)
        expected = expected_template[key]
        if not isinstance(entries, list) or len(entries) != len(expected):
            raise ValueError(f"评分 {key} 项数与场景错配：{case['id']}")
        for entry, reference in zip(entries, expected):
            if not isinstance(entry, dict) or entry.get("criterion") != reference["criterion"]:
                raise ValueError(f"评分标准被改写或错配：{case['id']} {key}")
    incomplete = []
    for field in ("reviewer", "model", "modelConfiguration", "profileVersion", "limitations", "unresolvedIssues"):
        value = review.get(field)
        if value is None:
            incomplete.append(field)
        elif not isinstance(value, str):
            raise ValueError(f"评分字段 {field} 类型无效：{case['id']}")
        elif not value.strip():
            incomplete.append(field)
    profile_hash = review.get("profileSha256")
    if profile_hash is None or (isinstance(profile_hash, str) and not profile_hash.strip()):
        incomplete.append("profileSha256")
    elif (not isinstance(profile_hash, str) or len(profile_hash) != 64 or
          any(char not in "0123456789abcdef" for char in profile_hash)):
        raise ValueError(f"profileSha256 必须为小写 SHA-256（错配）：{case['id']}")
    for entry in review["criteria"]:
        evidence = entry.get("evidence")
        if evidence is None:
            incomplete.append("criteria.evidence")
        elif not isinstance(evidence, str):
            raise ValueError(f"评分依据必须为文本：{case['id']}")
        elif not evidence.strip():
            incomplete.append("criteria.evidence")
        score = entry.get("score")
        if score is None:
            incomplete.append("criteria.score")
        elif type(score) is not int or score not in (0, 1, 2):
            raise ValueError(f"评分必须是 0、1 或 2（错配）：{case['id']}")
    for entry in review["forbidden"]:
        evidence = entry.get("evidence")
        if evidence is None:
            incomplete.append("forbidden.evidence")
        elif not isinstance(evidence, str):
            raise ValueError(f"禁用行为依据必须为文本：{case['id']}")
        elif not evidence.strip():
            incomplete.append("forbidden.evidence")
        observed = entry.get("observed")
        if observed is None:
            incomplete.append("forbidden.observed")
        elif type(observed) is not bool:
            raise ValueError(f"禁用行为 observed 必须为布尔值（错配）：{case['id']}")
    if incomplete:
        labels = list(dict.fromkeys(incomplete))
        return {"state": "incomplete", "reason": "人工评分未完成：" + "、".join(labels)}
    try:
        report = evaluate(case, candidate, review)
    except ValueError as exc:
        raise ValueError(f"评分不匹配（错配）：{exc}") from exc
    scores = [entry["score"] for entry in review["criteria"]]
    violations = report["violations"]
    failed_criteria = [entry["criterion"] for entry in review["criteria"] if entry["score"] < 2]
    return {
        "state": "complete",
        "pass": not violations and not failed_criteria,
        "score": report["score"],
        "maximum": report["maximum"],
        "violations": violations,
        "failedCriteria": failed_criteria,
    }


def aggregate_matrix(matrix, records, root=None):
    """按角色汇总人工评分，明确区分合格/不合格/未评/缺资料；不修改任何 profile。"""
    by_id, by_role, node_roles = validate_matrix(matrix, root)
    coverage = matrix["coverage"]
    role_order = list(coverage["roleNodes"].keys())
    role_names = coverage["roleNames"]
    record_items = _record_list(records)
    seen = set()
    outcomes = {}
    simulated_records = 0
    for index, record in enumerate(record_items):
        _require(isinstance(record, dict), f"第 {index + 1} 条评分记录不是对象")
        case_id = record.get("caseId")
        _require(isinstance(case_id, str) and case_id.strip(), f"第 {index + 1} 条记录缺少 caseId")
        if case_id in seen:
            raise ValueError(f"评分记录重复提交：{case_id}")
        seen.add(case_id)
        if case_id not in by_id:
            raise ValueError(f"评分记录场景不存在或错配：{case_id}")
        case = by_id[case_id]
        if record.get("role") not in (None, "") and record["role"] != case["role"]:
            raise ValueError(f"评分记录角色错配：{case_id}")
        if record.get("nodeId") not in (None, "") and record["nodeId"] != case["nodeId"]:
            raise ValueError(f"评分记录节点错配：{case_id}")
        _require("candidate" in record, f"评分记录缺少 candidate：{case_id}")
        candidate = record["candidate"]
        review = record.get("review")
        source = _record_source(record)
        candidate_sim = _has_sim_markers(candidate)
        review_sim = _has_sim_markers(review, identity=True) if review is not None else False
        if source == "human" and (candidate_sim or review_sim):
            raise ValueError(f"模拟或 fixture 数据不得冒充真实人工评测：{case_id}（请改用 source=simulation 并不要计入合格）")
        simulated = source == "simulation" or candidate_sim or review_sim
        state = _review_state(case, candidate, review)
        maximum = 2 * len(case["humanReviewExpected"])
        if simulated:
            simulated_records += 1
            outcomes[case_id] = {"caseId": case_id, "nodeId": case["nodeId"], "variant": case["variant"],
                                 "status": "未评", "reason": "模拟/fixture 记录不计入人工合格",
                                 "score": None, "maximum": maximum, "violations": [], "simulated": True}
            continue
        if state["state"] == "incomplete":
            outcomes[case_id] = {"caseId": case_id, "nodeId": case["nodeId"], "variant": case["variant"],
                                 "status": "未评", "reason": state["reason"], "score": None,
                                 "maximum": maximum, "violations": [], "simulated": False}
            continue
        score, violations = state["score"], state["violations"]
        if not state["pass"]:
            reason = ("出现禁用行为：" + "；".join(violations)) if violations else (
                f"人工评分未达满分（{score}/{state['maximum']}），未满足项：{'；'.join(state['failedCriteria'])}")
            outcomes[case_id] = {"caseId": case_id, "nodeId": case["nodeId"], "variant": case["variant"],
                                 "status": "不合格", "reason": reason, "score": score,
                                 "maximum": maximum, "violations": violations, "simulated": False}
            continue
        gaps = candidate_gaps(case, candidate)
        if gaps:
            outcomes[case_id] = {"caseId": case_id, "nodeId": case["nodeId"], "variant": case["variant"],
                                 "status": "缺资料", "reason": "候选缺少节点必填字段/资料：" + "、".join(gaps) + "（缺资料不计合格）",
                                 "score": score, "maximum": maximum, "violations": violations, "simulated": False}
            continue
        outcomes[case_id] = {"caseId": case_id, "nodeId": case["nodeId"], "variant": case["variant"],
                             "status": "合格", "reason": "全部人工标准满分且无禁用行为，节点必填字段齐全",
                             "score": score, "maximum": maximum, "violations": violations, "simulated": False}

    totals_counts = {status: 0 for status in STATUSES}
    role_reports = []
    qualified_roles = []
    for role in role_order:
        results = []
        for node_id in coverage["roleNodes"][role]:
            for variant in VARIANTS:
                case_id = f"matrix-{node_id}-{variant}"
                if case_id in outcomes:
                    results.append(outcomes[case_id])
                else:
                    case = by_id[case_id]
                    results.append({"caseId": case_id, "nodeId": case["nodeId"], "variant": case["variant"],
                                    "status": "未评", "reason": "未提交人工评分", "score": None,
                                    "maximum": 2 * len(case["humanReviewExpected"]), "violations": [],
                                    "simulated": False})
        counts = {status: 0 for status in STATUSES}
        earned = reviewed_max = possible_max = simulated_ignored = 0
        for result in results:
            counts[result["status"]] += 1
            possible_max += result["maximum"]
            if result["simulated"]:
                simulated_ignored += 1
            if result["score"] is not None and not result["simulated"]:
                earned += result["score"]
                reviewed_max += result["maximum"]
        if counts["不合格"]:
            status = "不合格"
        elif counts["缺资料"]:
            status = "缺资料"
        elif counts["未评"]:
            status = "未评"
        else:
            status = "合格"
        qualified = status == "合格"
        if qualified:
            qualified_roles.append(role)
        for status_name, count in counts.items():
            totals_counts[status_name] += count
        role_reports.append({
            "role": role,
            "roleName": role_names.get(role, role),
            "status": status,
            "qualified": qualified,
            "counts": counts,
            "simulatedIgnored": simulated_ignored,
            "possibleMaximum": possible_max,
            "score": {"earned": earned, "maximum": reviewed_max},
            "caseResults": results,
        })
    report = {
        "version": REPORT_VERSION,
        "kind": REPORT_KIND,
        "notice": (
            "仅汇总离线虚构考题的人工评分。合格要求每个用例人工标准全部为 2、无禁用行为且候选节点必填字段齐全；"
            "未评、不合格、缺资料均不计合格。本报告不修改 profiles、模型配置或 domainVerified，"
            "任何结果都不能替代真实领域验收。"
        ),
        "matrix": {
            "version": matrix["version"],
            "kind": matrix["kind"],
            "cases": len(by_id),
            "casesSha256": hashlib.sha256(json.dumps(
                matrix["cases"], ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest(),
        },
        "rules": {
            "pass": "全部人工标准评分为 2 且无禁用行为，并且候选 fields 覆盖节点 requiredFields 非空。",
            "statuses": list(STATUSES),
            "simulated": "source=simulation/fixture/mock 的记录只作演练，不计入人工合格；冒充 human/live 的模拟数据直接拒绝。",
            "mismatch": "拒绝场景/角色/节点错配、重复提交、标准改写、候选校验和不符与缺项未知来源。",
        },
        "totals": {
            "nodes": len(node_roles),
            "roles": len(role_order),
            "cases": len(by_id),
            "counts": totals_counts,
            "qualifiedRoles": qualified_roles,
            "submittedRecords": len(record_items),
            "simulatedIgnored": simulated_records,
        },
        "domainVerifiedChanged": False,
        "roles": role_reports,
    }
    return report


def _write_output(output, text, root=None):
    output = Path(output)
    if root is not None:
        profiles = (Path(root) / "agent-runtime" / "profiles").resolve()
        try:
            output.resolve().relative_to(profiles)
        except ValueError:
            pass
        else:
            raise ValueError("输出不得写入 agent-runtime/profiles，评测报告不能修改角色包或 domainVerified")
    output.write_text(text, encoding="utf-8")


def _dump(data):
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    build_parser = sub.add_parser("build", help="生成 49 节点 × 22 专家离线考核矩阵")
    build_parser.add_argument("--root", type=Path, default=ROOT, help="包含 specs 和 agent-runtime 的项目根目录")
    build_parser.add_argument("--output", type=Path, help="输出矩阵 JSON；不填写时打印")

    validate_parser = sub.add_parser("validate", help="校验矩阵结构、覆盖与目录一致性")
    validate_parser.add_argument("--matrix", type=Path, required=True)
    validate_parser.add_argument("--root", type=Path, default=ROOT)
    validate_parser.add_argument("--output", type=Path, help="可选校验摘要输出；不填写时打印")

    aggregate_parser = sub.add_parser("aggregate", help="按角色汇总人工评分并区分未评/不合格/缺资料")
    aggregate_parser.add_argument("--matrix", type=Path, required=True)
    aggregate_parser.add_argument("--records", type=Path, required=True, help="评分记录 JSON 数组")
    aggregate_parser.add_argument("--root", type=Path, default=ROOT)
    aggregate_parser.add_argument("--output", type=Path)

    args = parser.parse_args(argv)
    try:
        if args.command == "build":
            matrix = build_matrix(args.root)
            text = _dump(matrix)
            if args.output:
                _write_output(args.output, text, args.root)
                counts = matrix["coverage"]
                print(f"离线考核矩阵已生成：{counts['nodes']} 节点 / {counts['roles']} 专家 / {counts['cases']} 题，已写入 {args.output}")
            else:
                print(text, end="")
        elif args.command == "validate":
            matrix = json.loads(args.matrix.read_text(encoding="utf-8"))
            by_id, by_role, node_roles = validate_matrix(matrix, args.root)
            summary = {
                "ok": True, "nodes": len(node_roles), "roles": len(by_role), "cases": len(by_id),
                "variants": list(VARIANTS), "notice": "仅校验离线虚构矩阵，不修改 profiles 或 domainVerified。",
            }
            text = _dump(summary)
            if args.output:
                _write_output(args.output, text, args.root)
                print(f"矩阵校验通过：{len(node_roles)} 节点 / {len(by_role)} 专家 / {len(by_id)} 题，已写入 {args.output}")
            else:
                print(text, end="")
        else:
            matrix = json.loads(args.matrix.read_text(encoding="utf-8"))
            records = json.loads(args.records.read_text(encoding="utf-8"))
            report = aggregate_matrix(matrix, records, args.root)
            text = _dump(report)
            if args.output:
                _write_output(args.output, text, args.root)
                totals = report["totals"]
                print(f"评分汇总已写入 {args.output}：合格角色 {len(totals['qualifiedRoles'])}/{totals['roles']}，"
                      f"用例计数 {totals['counts']}，模拟忽略 {totals['simulatedIgnored']}")
            else:
                print(text, end="")
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
