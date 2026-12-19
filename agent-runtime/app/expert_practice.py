"""业务专家岗位实操手册的静态渲染。

手册来自本次运行已固定的角色包快照（profile.evaluation.practiceManual），只在
系统提示中呈现该快照内固定方法；不读取任务输入、候选、评审或运行时环境，不改变
工具权限、生命周期或领域认证状态。旧快照缺少新字段时沿用原有 practice 提示。
"""
import re

MANUAL_TEXT_FIELDS = ("qualifiedExample", "failureExample", "rework", "toolUse")
MANUAL_LIST_FIELDS = ("decisionSteps", "acceptance")
MANUAL_FIELDS = (*MANUAL_LIST_FIELDS, *MANUAL_TEXT_FIELDS, "tools")
_ROLE_ID = re.compile(r"^[A-Z][A-Z0-9_]{1,63}$")
_ROLE_NAME_MAX = 100
_TOOL_NAME = re.compile(r"^[a-z][a-z0-9_]{1,63}$")


def _clean_role_id(value):
    return value if isinstance(value, str) and _ROLE_ID.fullmatch(value) else ""


def _clean_role_name(value):
    if not isinstance(value, str):
        return ""
    text = " ".join(value.split()).strip()
    return text[:_ROLE_NAME_MAX]


def _valid_string_list(value):
    return (isinstance(value, list) and 1 <= len(value) <= 40
            and all(isinstance(item, str) and item.strip() and len(item) <= 2000 for item in value))


def practice_manual(profile):
    """返回快照中结构完整的岗位实操手册；旧快照或无效结构返回 None。"""
    if not isinstance(profile, dict):
        return None
    evaluation = profile.get("evaluation")
    manual = evaluation.get("practiceManual") if isinstance(evaluation, dict) else None
    if manual is None:
        manual = profile.get("practiceManual")
    if not isinstance(manual, dict) or not set(manual) == set(MANUAL_FIELDS):
        return None
    if any(not _valid_string_list(manual.get(key)) for key in MANUAL_LIST_FIELDS):
        return None
    if any(not (isinstance(manual.get(key), str) and manual[key].strip() and len(manual[key]) <= 4000)
           for key in MANUAL_TEXT_FIELDS):
        return None
    tools = manual.get("tools")
    if (not isinstance(tools, list) or not tools or len(tools) > 40
            or any(not isinstance(tool, str) or not _TOOL_NAME.fullmatch(tool) for tool in tools)):
        return None
    profile_tools = profile.get("tools")
    if (not isinstance(profile_tools, list) or not all(isinstance(tool, str) for tool in profile_tools)
            or not set(tools) <= set(profile_tools)):
        return None
    return manual


def legacy_practice_instructions(profile):
    """旧版岗位方法提示，保持与升级前快照相同的文本结构。"""
    if not isinstance(profile, dict):
        return ""
    evaluation = profile.get("evaluation")
    practice = evaluation.get("practice") if isinstance(evaluation, dict) else None
    if not isinstance(practice, dict):
        return ""
    method, example, review = practice.get("method"), practice.get("example"), practice.get("review")
    if not all(isinstance(value, str) and value.strip() for value in (method, example, review)):
        return ""
    return ("\n岗位判断方法\n" + method
            + "\n假设案例，仅用于说明方法\n" + example
            + "\n交付前复核\n" + review)


def _manual_header(profile, *, reviewer):
    role_id = _clean_role_id(profile.get("id"))
    role_name = _clean_role_name(profile.get("name"))
    label = f"{role_id} {role_name}".strip() or "本岗位"
    if reviewer:
        return (f"\n【岗位实操手册·独立评审核对（{label}，只读）】\n"
                "以下为本次主责岗位快照中的静态实操手册，仅供独立评审对照候选；"
                "不授予你执行主责步骤、调用主责工具、读取未提供文件或代写候选的权限。"
                "手册与其中范例只是判断标准，不是任务事实证据，也不代表领域认证；"
                "不得因 FIXTURE、占位或未提供证据而判 PASS。")
    return (f"\n【岗位实操手册（{label}，静态方法参考）】\n"
            "以下方法固定保存于本次角色包快照，按真实主责角色提供；仅为岗位判断标准与假设示例，"
            "不是领域认证、真实项目证据、授权证明或节点验收结果。动态任务内容只通过输入/数据层读取，"
            "不得把示例当作真实材料；仅使用当前角色包声明且运行时注册的工具。")


def format_practice_manual(profile, *, reviewer=False):
    """把快照中的岗位实操手册渲染成静态提示；不读取任何动态任务内容。"""
    manual = practice_manual(profile)
    if manual is None:
        return ""
    tools = "、".join(manual["tools"])
    lines = [
        _manual_header(profile, reviewer=reviewer),
        "决策步骤：",
        *[f"{index}. {step}" for index, step in enumerate(manual["decisionSteps"], start=1)],
        "专业验收：",
        *[f"- {item}" for item in manual["acceptance"]],
        "合格范例（假设示例，仅说明方法，不代表真实项目已通过）：",
        manual["qualifiedExample"],
        "失败反例（出现即须返工；不得据此通过）：",
        manual["failureExample"],
        "返工要求：",
        manual["rework"],
        "工具权限与检测边界：",
        manual["toolUse"],
        f"手册引用的既有工具：{tools}。它们仅说明本岗位方法可能使用的既有能力，不新增工具或权限；"
        "未注册、未启用或调用失败时按对应条目标待核验，不得假称已检测或已执行。",
    ]
    if reviewer:
        lines.append("评审要求：在 summary、issues 或 reviewPolicy 的 checkResults 中对照上述决策步骤、专业验收、"
                     "合格范例与失败反例逐项核对候选，指出具体字段、句段、数值或时间位置；出现失败反例、"
                     "缺失证据或越权声明时必须要求返工，不得代写候选、补造证据或以模拟内容冒充真实。")
    return "\n".join(lines)


def practice_instructions(profile):
    """主责与会诊专家系统提示：保留旧快照原方法，并在新快照追加岗位实操手册。"""
    return legacy_practice_instructions(profile) + format_practice_manual(profile, reviewer=False)


def review_manual_instructions(profile):
    """独立评审系统提示：仅针对实际主责岗位快照读取只读实操手册。"""
    return format_practice_manual(profile, reviewer=True)
