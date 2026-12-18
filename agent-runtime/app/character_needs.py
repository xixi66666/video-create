"""N23 角色需求（characterNeeds）合同、校验与协作指导。"""
import re

CHARACTER_NEEDS_FIELD = "characterNeeds"
CHARACTER_NEED_FIELDS = (
    "speaker", "ageGroup", "voiceTraits", "faceShape", "appearance", "evidence", "uncertainties",
)
_STRING_FIELDS = ("ageGroup", "faceShape", "appearance")
_ARRAY_FIELDS = ("voiceTraits", "uncertainties")
_SPOKEN_LINE = re.compile(r"([^：:]{1,100})[：:]\s*(.+)")
_EPISODE_HEADING = re.compile(r"第\s*[0-9一二三四五六七八九十百零]+\s*集(?:[：:、 .\-].*)?")
_LINE_BREAK = re.compile(r"\r\n|[\n\r\u0085\u2028\u2029\v\f]")
# 与 Java ProductionScript 保持同向：只拒绝整行或字段整体为明确占位/文件指针的内容。
_POINTER = re.compile(
    r"(?i)(?:(?:待补(?:充)?|待填写|占位(?:符)?|同上|tbd|todo|placeholder)[。.!！…\s]*|"
    r"(?:(?:请)?(?:详见|参见|见|参考)|see|refer to)\s*[:：]?\s*"
    r"(?:附件|上文|下文|原稿|原文|脚本|正文|分镜|台词|[\w./\\-]+\.(?:json|txt|md|srt|docx?)|https?://).*|"
    r"[\w./\\-]+\.(?:json|txt|md|srt|docx?)(?:\s+.*)?|"
    r"/api/v1/files/\S+|https?://\S+)"
)


class CharacterNeedsError(ValueError):
    """可由模型修正的角色需求结构错误；不包含运行状态或凭据。"""


def _is_pointer(value):
    return bool(_POINTER.fullmatch(value.strip()))


def parse_spoken_lines(script):
    """按 N23 合同解析 spokenScript，返回按出现顺序排列的台词行。"""
    if not isinstance(script, str):
        raise CharacterNeedsError("N23 spokenScript 须为文本")
    rows = []
    for position, raw in enumerate(_LINE_BREAK.split(script), start=1):
        line = raw.strip()
        if not line or _EPISODE_HEADING.fullmatch(line):
            continue
        match = _SPOKEN_LINE.fullmatch(line)
        if not match or _is_pointer(line):
            raise CharacterNeedsError(f"N23 spokenScript 第 {position} 行须填写「说话人：台词正文」")
        speaker, text = match.group(1).strip(), match.group(2).strip()
        if not speaker or len(speaker) > 100 or _is_pointer(speaker) or _is_pointer(text):
            raise CharacterNeedsError(f"N23 spokenScript 第 {position} 行的说话人或台词无效")
        rows.append({"line": position, "speaker": speaker, "text": text})
    return rows


def spoken_texts(script):
    """返回说话人到其全部台词正文列表的映射（保持首次出现顺序）。"""
    texts = {}
    for row in parse_spoken_lines(script):
        texts.setdefault(row["speaker"], []).append(row["text"])
    return texts


def validate_character_needs(character_needs, spoken_script):
    """校验 N23 顶层 characterNeeds；合法返回 None，不合法抛出 CharacterNeedsError。"""
    texts = spoken_texts(spoken_script)
    if not isinstance(character_needs, list):
        raise CharacterNeedsError("characterNeeds 须为数组")
    seen = set()
    for index, item in enumerate(character_needs, start=1):
        label = f"characterNeeds 第 {index} 条"
        if not isinstance(item, dict):
            raise CharacterNeedsError(f"{label}须为对象")
        missing_keys = [key for key in CHARACTER_NEED_FIELDS if key not in item]
        extra_keys = sorted(str(key) for key in item if key not in CHARACTER_NEED_FIELDS)
        if missing_keys or extra_keys:
            details = []
            if missing_keys:
                details.append("缺少字段 " + "、".join(missing_keys))
            if extra_keys:
                details.append("越界字段 " + "、".join(extra_keys))
            raise CharacterNeedsError(
                f"{label}字段不符：" + "；".join(details) + "。只允许 " + "、".join(CHARACTER_NEED_FIELDS))
        speaker = item["speaker"]
        if not isinstance(speaker, str) or not speaker.strip():
            raise CharacterNeedsError(f"{label}的 speaker 须为非空字符串")
        if speaker not in texts:
            raise CharacterNeedsError(f"{label}的 speaker「{speaker}」与 spokenScript 说话人不匹配")
        if speaker in seen:
            raise CharacterNeedsError(f"{label}的 speaker「{speaker}」重复")
        seen.add(speaker)
        for key in _STRING_FIELDS:
            if not isinstance(item[key], str):
                raise CharacterNeedsError(f"{label}的 {key} 须为字符串，未知时使用空串")
        for key in _ARRAY_FIELDS:
            value = item[key]
            if not isinstance(value, list):
                raise CharacterNeedsError(f"{label}的 {key} 须为字符串数组，未知时使用空数组")
            if any(not isinstance(entry, str) or not entry.strip() for entry in value):
                raise CharacterNeedsError(f"{label}的 {key} 每项须为非空字符串，未知时使用空数组")
        evidence = item["evidence"]
        if not isinstance(evidence, str) or not evidence:
            raise CharacterNeedsError(f"{label}的 evidence 须为该说话人台词原文片段")
        if not any(evidence in text for text in texts[speaker]):
            raise CharacterNeedsError(
                f"{label}的 evidence 不是「{speaker}」在 spokenScript 中的台词原文片段，不得捏造或错配")
    absent = [speaker for speaker in texts if speaker not in seen]
    if absent:
        raise CharacterNeedsError("characterNeeds 缺少说话人：" + "、".join(absent))
    return None


def character_needs_issue(fields):
    """检查 N23 候选 fields；缺省 characterNeeds 视为旧稿兼容，返回问题说明或 None。"""
    if not isinstance(fields, dict) or CHARACTER_NEEDS_FIELD not in fields:
        return None
    try:
        validate_character_needs(fields.get(CHARACTER_NEEDS_FIELD), fields.get("spokenScript"))
    except CharacterNeedsError as exc:
        return str(exc)
    return None


def missing_n23_required_fields(fields, required, ref_field=None):
    """N23 必填检查：保留空数组字段与无对白空 spokenScript 的合同兼容。"""
    if not isinstance(fields, dict):
        return list(required)
    missing = []
    no_dialogue = isinstance(fields.get("noDialogueReason"), str) and bool(fields["noDialogueReason"].strip())
    for key in required:
        if key not in fields:
            missing.append(key)
            continue
        if key == ref_field:
            continue
        value = fields[key]
        if key == "spokenScript":
            if not isinstance(value, str) or (not value.strip() and not no_dialogue):
                missing.append(key)
        elif key in {"pronunciationGuide", "previewRefs"}:
            # Java 与前端模板允许这两个数组为空，仅拒绝缺省或类型/占位不符的明显空值。
            if value is None or (isinstance(value, str) and not value.strip()):
                missing.append(key)
            elif isinstance(value, dict) and not value:
                missing.append(key)
            elif not isinstance(value, (list, str)):
                missing.append(key)
        elif isinstance(value, str):
            if not value.strip():
                missing.append(key)
        elif value is None or value == [] or value == {}:
            missing.append(key)
    return missing


def extraction_instructions(task_input=None, *, mode=None):
    """生成注入 N23 主责专家的角色需求提取指导；可结合 N22 上下文。"""
    lines = [
        "\n本次节点为 N23，除既有交付字段外，请把角色需求提取为 fields 的顶层可选字段 characterNeeds"
        "（与 spokenScript 同级，不要把 characterNeeds 写入 spokenScript 正文）。",
        "characterNeeds 须为数组：对 spokenScript 中出现的每个不同 speaker 恰好提交一条，"
        "不得遗漏、重复或加入未出现于 spokenScript 的说话人；全片无对白（spokenScript 为空并填写 noDialogueReason）时提交空数组 []。",
        "每条只允许且必须包含七个字段：speaker、ageGroup、voiceTraits、faceShape、appearance、evidence、uncertainties，"
        "不得增加任何越界字段。speaker、ageGroup、faceShape、appearance、evidence 为字符串，voiceTraits、uncertainties 为字符串数组；"
        "ageGroup、faceShape、appearance 与两个数组未知时分别使用空串 \"\" 或空数组 []，不要猜测或编造。",
        "speaker 必须与 spokenScript 中同名说话人完全一致。evidence 必须是该说话人在 spokenScript 中某句台词的原文逐字片段，"
        "不能改写、拼接或引用其他说话人的台词。",
        "可读取 read_inputs 中的 N22 上下文了解人物、场景与表演背景，但 characterNeeds 只能依据本次 spokenScript 推导，"
        "不能把无依据的推断写成事实；不确定之处写入 uncertainties 或留空。",
        "历史没有 characterNeeds 的旧稿仍然兼容；本次新候选请按上述结构提交，提交工具会拒绝错配、捏造证据和越界字段。",
    ]
    if isinstance(task_input, dict):
        dependencies = task_input.get("dependencies")
        n22 = dependencies.get("N22") if isinstance(dependencies, dict) else None
        has_n22 = isinstance(n22, dict) and any(
            isinstance(n22.get(key), str) and n22.get(key).strip() for key in ("output", "draft"))
        if has_n22:
            lines.append("当前输入已提供 N22 脚本上下文（dependencies.N22），可结合其已提供内容理解角色背景；仍以本次 spokenScript 原文为证据来源。")
        else:
            lines.append("若输入提供 N22 上下文（dependencies.N22），可用于理解角色背景；未提供或未完成时不得臆造。")
    if mode == "FIXTURE":
        lines.append("当前为 FIXTURE 测试模式：characterNeeds 若由测试模型生成，须使用可识别的模拟数据并标明 FIXTURE/测试模拟，不得伪称真实。")
    return "\n".join(lines)


def review_instructions(*, mode=None):
    """生成注入 N23 独立评审的角色需求核对指导。"""
    lines = [
        "\n本次节点为 N23。若候选 fields 包含顶层 characterNeeds，请核对它是数组，"
        "对 spokenScript 中每个 speaker 恰好一条且无遗漏、重复或额外说话人；"
        "每条只含约定的七个字段且类型正确，未知值为空串或空数组；"
        "evidence 为该说话人在 spokenScript 中的台词原文逐字片段，未捏造或错配；全片无对白时应为空数组。",
        "旧稿或候选未包含 characterNeeds 时保持兼容，不得仅因缺字段判错，也不得代写或虚构该字段。",
    ]
    if mode == "FIXTURE":
        lines.append("当前为 FIXTURE 测试模式：模拟数据须明确标记，不得当作真实角色判断。")
    return "\n".join(lines)
