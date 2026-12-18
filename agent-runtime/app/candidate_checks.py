"""候选字段和可回查引文的结构检查。"""
import re

from jsonpointer import JsonPointerException, resolve_pointer

WORKFLOW_EVIDENCE_PATH = re.compile(r"/workflow/steps/(0|[1-9][0-9]*)/result/text")
WORKFLOW_EVIDENCE_KINDS = {"INPUT", "PROGRAM", "REVIEW"}


def missing_value(value):
    if isinstance(value, str):
        return not value.strip()
    return value is None or value == [] or value == {}


def _has_sources(sources):
    return isinstance(sources, list) and any(
        isinstance(source, str) and source.strip() for source in sources
    )


def _workflow_evidence_text(task_input, path):
    """仅返回已完成工作流步骤的当前结果正文；其余字段与历史记录不可引用。"""
    match = WORKFLOW_EVIDENCE_PATH.fullmatch(path)
    if not match or not isinstance(task_input, dict):
        return None
    workflow = task_input.get("workflow")
    if not isinstance(workflow, dict):
        return None
    steps = workflow.get("steps")
    if not isinstance(steps, list):
        return None
    digits = match.group(1)
    # 先按步骤数量限制下标位数，避免超长数字触发 Python 位数限制异常。
    if len(digits) > len(str(len(steps))):
        return None
    index = int(digits)
    if index >= len(steps):
        return None
    step = steps[index]
    if not isinstance(step, dict):
        return None
    kind = step.get("kind")
    if not isinstance(kind, str) or kind not in WORKFLOW_EVIDENCE_KINDS:
        return None
    result = step.get("result")
    if not isinstance(result, dict) or result.get("status") != "COMPLETED":
        return None
    revision = result.get("revision")
    if not isinstance(revision, int) or isinstance(revision, bool) or revision < 1:
        return None
    text = result.get("text")
    if not isinstance(text, str) or not text.strip():
        return None
    return text


def evidence_issue(ref_field, fields, sources, task_input):
    """验证引用是否指向本次输入中的文字；其含义由独立评审和人工判断。"""
    refs = fields.get(ref_field) if isinstance(fields, dict) else None
    if not isinstance(refs, list) or not refs or not _has_sources(sources):
        return f"请在 sources 注明材料出处，并在 {ref_field} 附上输入路径 path 和逐字引文 quote。"
    for index, ref in enumerate(refs, start=1):
        path = ref.get("path") if isinstance(ref, dict) else None
        quote = ref.get("quote") if isinstance(ref, dict) else None
        if not isinstance(path, str) or not isinstance(quote, str) or not quote.strip():
            return f"{ref_field} 第 {index} 条无法回查，请引用简报、节点草稿或产物、或已完成工作流步骤结果中的逐字原文，并给出相对任务输入的 JSON Pointer。"
        # 工作区 ID、流程状态和时间戳属于控制信息，不能充当实测记录。
        material_path = re.fullmatch(
            r"/(?:brief|currentNode/(?:draft|output)|dependencies/[^/]+/(?:draft|output))", path
        )
        source = None
        if material_path:
            try:
                source = resolve_pointer(task_input, path)
            except (JsonPointerException, TypeError, AttributeError):
                source = None
        elif path.startswith("/workflow/"):
            source = _workflow_evidence_text(task_input, path)
        if isinstance(source, str) and quote.strip() in source:
            continue
        return f"{ref_field} 第 {index} 条无法回查，请引用简报、节点草稿或产物、或已完成工作流步骤结果中的逐字原文，并给出相对任务输入的 JSON Pointer。"
    return None
