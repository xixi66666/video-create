"""节点评审策略：注入逐项要求并校验评审 checkResults。"""
import re

RISKS = {"STANDARD", "HIGH"}
STATUSES = {"PASS", "REVISE", "UNVERIFIED"}

_PLACEHOLDER_EVIDENCE = {
    "待核验", "待核实", "待核查", "待核", "待确认", "待提供", "待补充", "待补", "待取证", "待补证",
    "待查", "待定", "待检查", "待复查", "未提供", "未核验", "未核实", "未确认", "未验证", "未实测",
    "未检查", "未提供证据", "未给出证据", "无证据", "暂无证据", "没有证据", "无可用证据", "暂无",
    "无", "没有", "证据缺失", "证据不足", "缺少证据", "无具体证据", "无法核验", "无法确认", "无法验证",
    "不适用", "未知", "不确定", "n/a", "na", "n.a.", "n.a", "tbd", "todo", "pending", "unverified",
    "none", "null", "empty", "unknown",
}
_EDGE_PUNCT = " \t\r\n\u3000。.,，;；:：!！?？、/／\\-—_~()（）[]【】{}<>《》「」『』\"'“”‘’"
_SPLIT_PUNCT = re.compile(r"[\s/／、,，;；|]+")


class ReviewPolicyError(ValueError):
    """可由模型修正的评审结构错误，Guard 识别该前缀并回传说明。"""

    def __init__(self, detail):
        super().__init__("评审结构不合法：" + detail)
        self.detail = detail


def validate_policy(policy):
    """校验节点 reviewPolicy 合同；仅新运行会固定该策略，旧节点无此字段。"""
    if not isinstance(policy, dict):
        raise ValueError("节点评审策略无效")
    risk = policy.get("risk")
    if not isinstance(risk, str) or risk not in RISKS:
        raise ValueError("节点评审策略风险级别无效")
    checks = policy.get("checks")
    if not isinstance(checks, list) or not 2 <= len(checks) <= 4:
        raise ValueError("节点评审策略 checks 须为 2 至 4 条")
    for check in checks:
        if not isinstance(check, dict) or any(
            not isinstance(check.get(key), str) or not check[key].strip()
            for key in ("criterion", "evidence", "repair")
        ):
            raise ValueError("节点评审策略检查项无效")
    consultants = policy.get("consultants")
    if not isinstance(consultants, list) or len(consultants) > 6:
        raise ValueError("节点评审策略 consultants 无效")
    for item in consultants:
        if not isinstance(item, dict) or any(
            not isinstance(item.get(key), str) or not item[key].strip()
            for key in ("role", "reason")
        ):
            raise ValueError("节点评审策略会诊建议无效")
    return policy


def node_policy(node):
    if not isinstance(node, dict):
        return None
    policy = node.get("reviewPolicy")
    if policy is None:
        return None
    return validate_policy(policy)


def policy_instructions(policy, *, reviewer, execution_mode=None, mode=None, node_id=None):
    """生成注入主责或独立评审的逐项要求，不替代人工判断。"""
    lines = [f"\n本次节点评审策略（reviewPolicy，风险 {policy['risk']}）："]
    if not reviewer:
        lines.append("主责提交候选前必须逐项回应下列检查项，在候选字段或正文中给出可核对证据与适用范围；无法证明的内容如实写明待核或未提供，不得声称已完成实测。")
    else:
        lines.append("独立评审必须逐项核查下列检查项，并在 submit_review 的 check_results 参数中逐项提交 checkResults 数组；index 从 0 开始，必须完整覆盖每个检查项且不得重复。")
    for index, check in enumerate(policy["checks"]):
        lines.append(f"{index}. 检查项：{check['criterion']}｜所需证据：{check['evidence']}｜不满足时修复：{check['repair']}")
    if reviewer:
        lines.append('checkResults 每项格式：{"index": 0, "status": "PASS|REVISE|UNVERIFIED", "evidence": "非空证据", "action": "整改要求"}。')
        lines.append("每项 evidence 必须非空；PASS 的 evidence 不得仅为待核验、未提供、无证据、待核、N/A 等占位内容；status 为 REVISE 或 UNVERIFIED 时必须填写非空 action 整改要求；任何检查项非 PASS 或处于未核验时，整体 verdict 不得为 PASS。缺证据或未核验不得判 PASS。")
        lines.append("服务端会按 index 从本次固定 reviewPolicy 补充 criterion 字符串作为追溯字段，不要自行回填或篡改 criterion。")
    consultants = policy.get("consultants") or []
    if consultants:
        lines.append("评审策略建议会诊角色（仅为建议，实际会诊以运行请求 consultationRoles 为准）：" +
                     "；".join(f"{item['role']}（{item['reason']}）" for item in consultants))
    if node_id == "N17":
        lines.append("N17 必须保留可回查的原始证据引用；缺少 evidenceRefs 或引文无法回查时不得通过。")
    if execution_mode == "PLAN_ONLY":
        if reviewer:
            lines.append("本次执行模式为 PLAN_ONLY：只评审制作方案或检查清单的完整性与可执行性，不把方案当作已经执行、已生成媒体或已完成原件签收；媒体实件仍由人工在工作台签收。")
        else:
            lines.append("本次执行模式为 PLAN_ONLY：只交付制作方案或检查清单，不得声称已经执行外部工具、生成媒体或完成原件签收。")
    if mode == "FIXTURE":
        lines.append("当前为 FIXTURE 测试模式：checkResults 必须明确标注为测试模型模拟，不得伪称实测或已核验。")
    return "\n".join(lines)


def placeholder_evidence(evidence):
    """判断证据整体是否只是明确占位；仅做整项/分隔词匹配，避免误伤含这些子串的真实说明。"""
    text = evidence.strip().lower()
    stripped = text.strip(_EDGE_PUNCT)
    if stripped in _PLACEHOLDER_EVIDENCE:
        return True
    # n/a 本身含斜杠，先作为整体保护，再按分隔符逐词判断。
    protected = re.sub(r"(?<![a-z0-9])n\s*[./／]\s*a\.?(?![a-z0-9])", " na ", stripped)
    parts = [part.strip(_EDGE_PUNCT) for part in _SPLIT_PUNCT.split(protected)]
    parts = [part for part in parts if part]
    return bool(parts) and all(part in _PLACEHOLDER_EVIDENCE for part in parts)


def validate_check_results(policy, check_results, verdict):
    """校验逐项结果完整、无重复、证据非空、非 PASS 有整改且与总评一致。"""
    checks = policy["checks"]
    expected = len(checks)
    if not isinstance(check_results, list):
        raise ReviewPolicyError("带 reviewPolicy 的运行必须在 submit_review 提交 checkResults 数组")
    if len(check_results) != expected:
        raise ReviewPolicyError(f"checkResults 必须完整覆盖 {expected} 个检查项，每项恰好提交一次")
    by_index = {}
    for item in check_results:
        if not isinstance(item, dict):
            raise ReviewPolicyError("checkResults 每项须为对象")
        index = item.get("index")
        if type(index) is not int or not 0 <= index < expected:
            raise ReviewPolicyError("checkResults 的 index 必须为从 0 开始的检查项下标")
        if index in by_index:
            raise ReviewPolicyError("checkResults 的 index 不得重复")
        status = item.get("status")
        if not isinstance(status, str) or status not in STATUSES:
            raise ReviewPolicyError("checkResults 的 status 必须为 PASS、REVISE 或 UNVERIFIED")
        evidence = item.get("evidence")
        if not isinstance(evidence, str) or not evidence.strip():
            raise ReviewPolicyError("checkResults 每项 evidence 必须为非空证据")
        if status == "PASS" and placeholder_evidence(evidence):
            raise ReviewPolicyError("PASS 的检查项 evidence 不能仅为待核验、未提供、无证据、待核或 N/A 等占位内容")
        action = item.get("action", "")
        if not isinstance(action, str):
            raise ReviewPolicyError("checkResults 每项 action 必须为文本")
        if status != "PASS" and not action.strip():
            raise ReviewPolicyError("非 PASS 的检查项必须填写非空 action 整改要求")
        by_index[index] = {"index": index, "status": status, "evidence": evidence, "action": action,
                           "criterion": checks[index]["criterion"]}
    if set(by_index) != set(range(expected)):
        raise ReviewPolicyError("checkResults 必须完整覆盖全部检查项且不得重复")
    if verdict == "PASS" and any(item["status"] != "PASS" for item in by_index.values()):
        raise ReviewPolicyError("存在非 PASS 或未核验的检查项，整体 verdict 不得为 PASS")
    return [by_index[index] for index in range(expected)]
