"""候选字段和可回查引文的结构检查。"""
import re

from jsonpointer import JsonPointerException, resolve_pointer


def missing_value(value):
    if isinstance(value, str):
        return not value.strip()
    return value is None or value == [] or value == {}


def evidence_issue(ref_field, fields, sources, task_input):
    """验证引用是否指向本次输入中的文字；其含义由独立评审和人工判断。"""
    refs = fields.get(ref_field)
    if not isinstance(refs, list) or not refs or not any(s.strip() for s in sources):
        return f"请在 sources 注明材料出处，并在 {ref_field} 附上输入路径 path 和逐字引文 quote。"
    for index, ref in enumerate(refs, start=1):
        path = ref.get("path") if isinstance(ref, dict) else None
        quote = ref.get("quote") if isinstance(ref, dict) else None
        # 工作区 ID、流程状态和时间戳属于控制信息，不能充当实测记录。
        material_path = isinstance(path, str) and re.fullmatch(
            r"/(?:brief|currentNode/(?:draft|output)|dependencies/[^/]+/(?:draft|output))", path
        )
        if material_path and isinstance(quote, str) and quote.strip():
            try:
                source = resolve_pointer(task_input, path)
            except JsonPointerException:
                source = None
            if isinstance(source, str) and quote.strip() in source:
                continue
        return f"{ref_field} 第 {index} 条无法回查，请引用简报或节点草稿、产物中的逐字原文，并给出相对任务输入的 JSON Pointer。"
    return None
