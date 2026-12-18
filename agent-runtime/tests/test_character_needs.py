import copy
import json
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from app.character_needs import (
    CHARACTER_NEEDS_FIELD,
    CharacterNeedsError,
    character_needs_issue,
    extraction_instructions,
    missing_n23_required_fields,
    parse_spoken_lines,
    review_instructions,
    validate_character_needs,
)
from app.main import create_app
from app.models import FixtureModel, fixture_n23_fields

ROOT = Path(__file__).resolve().parents[2]
NODES = json.loads((ROOT / "specs/nodes.json").read_text(encoding="utf-8"))["nodes"]
N23 = next(node for node in NODES if node["id"] == "N23")
TOKEN = "isolated-character-needs-token"


def wait(client, run, status):
    for _ in range(300):
        body = client.get(f"/runs/{run}").json()
        if body["status"] in status:
            return body
        time.sleep(.05)
    raise AssertionError(body)


def n23_request(run, fixture_rework=False):
    n22_output = json.dumps({
        "segments": [{
            "id": "S01",
            "action": "测试角色甲转身。",
            "dialogue": [{"speaker": "测试角色甲", "text": "这是 FIXTURE 测试模型模拟的第一句台词，不代表真实内容。"}],
            "transition": "切黑",
        }],
        "claims": [],
        "sourceRefs": ["FIXTURE 测试模拟"],
        "estimatedDurationMs": 1000,
    }, ensure_ascii=False)
    return {
        "id": run,
        "projectId": "test-character-needs",
        "mode": "FIXTURE",
        "node": N23,
        "input": {
            "brief": "角色需求提取测试",
            "dependencies": {"N22": {"status": "COMPLETED", "revision": 1, "output": n22_output}},
        },
        "models": {},
        "inputFingerprint": "test-character-needs",
        "executionMode": "GENERATE_TEXT",
        "limits": {"maxModelCalls": 60, "maxTotalTokens": 10000, "maxOutputTokens": 1200,
                   "maxSeconds": 60, "maxReworks": 1},
        "fixtureRework": fixture_rework,
    }


def test_fixture_n23_fields_are_explicit_simulation_and_valid():
    fields = fixture_n23_fields()
    assert set(N23["output"]["requiredFields"]) <= fields.keys()
    assert CHARACTER_NEEDS_FIELD in fields
    assert isinstance(fields["pronunciationGuide"], list) and isinstance(fields["previewRefs"], list)
    assert fields["timingEstimate"] > 0
    assert "FIXTURE" in fields["spokenScript"] and "测试模型" in fields["spokenScript"]
    validate_character_needs(fields["characterNeeds"], fields["spokenScript"])
    assert [item["speaker"] for item in fields["characterNeeds"]] == ["测试角色甲", "测试角色乙"]
    for item in fields["characterNeeds"]:
        assert set(item) == {
            "speaker", "ageGroup", "voiceTraits", "faceShape", "appearance", "evidence", "uncertainties",
        }
    second = fields["characterNeeds"][1]
    assert second["ageGroup"] == "" and second["voiceTraits"] == [] and second["faceShape"] == ""
    assert second["appearance"] == "" and second["uncertainties"]
    assert "FIXTURE" in fields["characterNeeds"][0]["ageGroup"]
    assert "FIXTURE" in fields["characterNeeds"][0]["uncertainties"][0]


def test_parse_spoken_lines_matches_n23_heading_and_colon_rules():
    script = "\r\n第1集：FIXTURE 出发\r\n\r\n甲：第一句\r\n乙: 第二句\r\n甲：第三句\r\n"
    rows = parse_spoken_lines(script)
    assert [(row["speaker"], row["text"]) for row in rows] == [
        ("甲", "第一句"), ("乙", "第二句"), ("甲", "第三句"),
    ]
    assert parse_spoken_lines("") == []
    assert parse_spoken_lines("第1集：只有标题") == []
    for invalid in ("甲：待补充", "甲：见 foo.json", "没有冒号", "：只有台词", "甲：", "甲\n乙：台词"):
        with pytest.raises(CharacterNeedsError):
            parse_spoken_lines(invalid)


def test_character_needs_accepts_substring_evidence_and_unknown_empty_fields():
    script = "第1集：试读\n甲：你好，今天去哪里？\n乙：去河边。\n甲：好，走吧。"
    needs = [
        {"speaker": "甲", "ageGroup": "", "voiceTraits": [], "faceShape": "", "appearance": "",
         "evidence": "今天去哪里", "uncertainties": []},
        {"speaker": "乙", "ageGroup": "青年", "voiceTraits": ["轻快"], "faceShape": "", "appearance": "",
         "evidence": "去河边。", "uncertainties": ["未确认年龄"]},
    ]
    validate_character_needs(needs, script)
    assert validate_character_needs(list(reversed(copy.deepcopy(needs))), script) is None
    assert character_needs_issue({"spokenScript": script, "characterNeeds": needs}) is None
    assert character_needs_issue({"spokenScript": script}) is None
    assert character_needs_issue({"spokenScript": "", "characterNeeds": []}) is None
    # 缺字段的旧稿兼容，不因无 characterNeeds 报错；有字段但台词格式错误时应提示。
    assert character_needs_issue({"spokenScript": "无冒号", "characterNeeds": []}) is not None


def test_character_needs_rejects_mismatch_fabrication_and_out_of_bounds():
    script = "甲：第一句。\n甲：第二句。\n乙：另一句。"
    base = [
        {"speaker": "甲", "ageGroup": "", "voiceTraits": [], "faceShape": "", "appearance": "",
         "evidence": "第一句", "uncertainties": []},
        {"speaker": "乙", "ageGroup": "", "voiceTraits": [], "faceShape": "", "appearance": "",
         "evidence": "另一句", "uncertainties": []},
    ]
    validate_character_needs(base, script)

    def item(index=0, **changes):
        value = copy.deepcopy(base[index])
        value.update(changes)
        return value

    cases = [
        ("not-list", None, script, "须为数组"),
        ("not-list", {}, script, "须为数组"),
        ("item-type", ["不是对象"], script, "须为对象"),
        ("extra-field", [item(roleId="voice_1"), base[1]], script, "越界字段"),
        ("missing-field", [{k: v for k, v in base[0].items() if k != "uncertainties"}, base[1]], script, "缺少字段"),
        ("missing-speaker", [base[0]], script, "缺少说话人"),
        ("extra-speaker", [*base, item(speaker="丙")], script, "不匹配"),
        ("duplicate-speaker", [*base, base[0]], script, "重复"),
        ("speaker-space", [item(speaker="甲 "), base[1]], script, "不匹配"),
        ("empty-with-dialogue", [], script, "缺少说话人"),
        ("no-dialogue-entry", [base[0]], "", "不匹配"),
        ("no-dialogue-not-list", ["角色"], "", "须为对象"),
        ("evidence-fabricated", [item(evidence="捏造的台词"), base[1]], script, "不得捏造或错配"),
        ("evidence-other-speaker", [item(evidence="另一句"), base[1]], script, "不得捏造或错配"),
        ("evidence-across-lines", [item(evidence="第一句。第二句。"), base[1]], script, "不得捏造或错配"),
        ("evidence-empty", [item(evidence=""), base[1]], script, "原文片段"),
        ("evidence-type", [item(evidence=["第一句"]), base[1]], script, "原文片段"),
        ("age-type", [item(ageGroup=["青年"]), base[1]], script, "须为字符串"),
        ("voice-type", [item(voiceTraits="清亮"), base[1]], script, "须为字符串数组"),
        ("voice-element", [item(voiceTraits=["清亮", 1]), base[1]], script, "非空字符串"),
        ("voice-blank", [item(voiceTraits=[" "]), base[1]], script, "非空字符串"),
        ("uncertainty-type", [item(uncertainties="未知"), base[1]], script, "须为字符串数组"),
        ("face-type", [item(faceShape=None), base[1]], script, "须为字符串"),
        ("appearance-type", [item(appearance=3), base[1]], script, "须为字符串"),
    ]
    for label, value, script_text, message in cases:
        with pytest.raises(CharacterNeedsError, match=message):
            validate_character_needs(value, script_text)
    assert validate_character_needs([], "") is None


def test_n23_required_helper_and_guidance_keep_no_dialogue_and_legacy_compatible():
    required = N23["output"]["requiredFields"]
    dialogue = {"spokenScript": "甲：第一句。", "pronunciationGuide": [], "timingEstimate": 1, "previewRefs": []}
    assert missing_n23_required_fields(dialogue, required) == []
    no_dialogue = {"spokenScript": "", "noDialogueReason": "全片无对白", "pronunciationGuide": [],
                   "timingEstimate": 2, "previewRefs": []}
    assert missing_n23_required_fields(no_dialogue, required) == []
    without_reason = dict(no_dialogue)
    without_reason.pop("noDialogueReason")
    assert missing_n23_required_fields(without_reason, required) == ["spokenScript"]
    missing_arrays = {"spokenScript": "甲：台词", "timingEstimate": 1}
    assert missing_n23_required_fields(missing_arrays, required) == ["pronunciationGuide", "previewRefs"]

    guide = extraction_instructions({"dependencies": {"N22": {"output": "{}"}}}, mode="FIXTURE")
    for token in ("characterNeeds", "N22", "dependencies.N22", "evidence", "越界字段", "空数组", "FIXTURE", "旧稿"):
        assert token in guide
    assert "当前输入已提供 N22" in guide
    review = review_instructions(mode="FIXTURE")
    assert "characterNeeds" in review and "旧稿" in review and "FIXTURE" in review


def test_fixture_n23_run_injects_guidance_and_persists_character_needs(tmp_path, monkeypatch):
    prompts = {}
    original = FixtureModel._generate

    def capture(self, messages, stop=None, run_manager=None, **kwargs):
        for message in messages:
            if getattr(message, "type", None) == "system":
                prompts.setdefault(self.role, set()).add(str(message.content))
        return original(self, messages, stop=stop, run_manager=run_manager, **kwargs)

    monkeypatch.setattr(FixtureModel, "_generate", capture)
    body = n23_request("run_character_needs_fixture_0001")
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED", "UNKNOWN"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        candidate = next(a["content"] for a in run["artifacts"] if a["kind"] == "CANDIDATE")
        fields = candidate["fields"]
        assert candidate["fixture"] is True
        assert set(N23["output"]["requiredFields"]) <= set(fields)
        assert fields["characterNeeds"] == fixture_n23_fields()["characterNeeds"]
        validate_character_needs(fields["characterNeeds"], fields["spokenScript"])
        assert "FIXTURE" in fields["spokenScript"] and "测试模型模拟" in fields["spokenScript"]
        assert any("FIXTURE" in text for text in candidate["uncertainties"])
        assert any("characterNeeds" in text and "N22" in text and "dependencies.N22" in text
                   and "evidence" in text for text in prompts.get("WRITER", ()))
        assert any("characterNeeds" in text and "旧稿" in text for text in prompts.get("REVIEWER", ()))
        assert client.post(f"/runs/{body['id']}/decision", json={"decision": "ACCEPT"}).status_code == 200
        accepted = wait(client, body["id"], {"ACCEPTED", "FAILED"})
        assert accepted["status"] == "ACCEPTED"
        saved = next(a["content"] for a in accepted["artifacts"] if a["kind"] == "CANDIDATE")
        assert saved["fields"]["characterNeeds"] == fields["characterNeeds"]


def test_fixture_n23_candidate_without_character_needs_remains_compatible(tmp_path, monkeypatch):
    original = FixtureModel._generate

    def without_needs(self, messages, stop=None, run_manager=None, **kwargs):
        result = original(self, messages, stop=stop, run_manager=run_manager, **kwargs)
        if self.role == "WRITER" and self.node.get("id") == "N23":
            for call in result.generations[0].message.tool_calls:
                if call["name"] == "submit_candidate":
                    call["args"]["fields"] = {
                        key: value for key, value in call["args"]["fields"].items() if key != CHARACTER_NEEDS_FIELD
                    }
        return result

    monkeypatch.setattr(FixtureModel, "_generate", without_needs)
    body = n23_request("run_character_needs_legacy_0001")
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED", "UNKNOWN"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        candidate = next(a["content"] for a in run["artifacts"] if a["kind"] == "CANDIDATE")
        assert CHARACTER_NEEDS_FIELD not in candidate["fields"]
        assert candidate["fields"]["spokenScript"]
        validate_character_needs(fixture_n23_fields()["characterNeeds"], candidate["fields"]["spokenScript"])


def test_fixture_n23_no_dialogue_and_empty_character_needs(tmp_path, monkeypatch):
    original = FixtureModel._generate

    def no_dialogue(self, messages, stop=None, run_manager=None, **kwargs):
        result = original(self, messages, stop=stop, run_manager=run_manager, **kwargs)
        if self.role == "WRITER" and self.node.get("id") == "N23":
            for call in result.generations[0].message.tool_calls:
                if call["name"] == "submit_candidate":
                    call["args"]["fields"] = {
                        "spokenScript": "",
                        "noDialogueReason": "FIXTURE 测试模型模拟：全片无对白。",
                        "pronunciationGuide": [],
                        "timingEstimate": 6,
                        "previewRefs": [],
                        "characterNeeds": [],
                    }
        return result

    monkeypatch.setattr(FixtureModel, "_generate", no_dialogue)
    body = n23_request("run_character_needs_nodialogue_0001")
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED", "UNKNOWN"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        candidate = next(a["content"] for a in run["artifacts"] if a["kind"] == "CANDIDATE")
        assert candidate["fields"]["spokenScript"] == ""
        assert candidate["fields"]["characterNeeds"] == []
        assert candidate["fields"]["noDialogueReason"].startswith("FIXTURE")
        validate_character_needs(candidate["fields"]["characterNeeds"], candidate["fields"]["spokenScript"])


def test_fixture_n23_invalid_character_needs_rejected_then_model_corrects(tmp_path, monkeypatch):
    original = FixtureModel._generate
    feedback = []

    def bad_then_correct(self, messages, stop=None, run_manager=None, **kwargs):
        used = [m.name for m in messages if isinstance(m, ToolMessage)]
        submitted = [m for m in messages if isinstance(m, ToolMessage) and m.name == "submit_candidate"]
        if self.role == "WRITER" and self.node.get("id") == "N23" and "read_inputs" in used:
            feedback[:] = [(m.status, str(m.content)) for m in submitted]
            if len(submitted) < 3:
                fields = copy.deepcopy(fixture_n23_fields())
                if len(submitted) == 0:
                    fields["characterNeeds"][0]["roleId"] = "voice_1"
                elif len(submitted) == 1:
                    fields["characterNeeds"][0]["evidence"] = "捏造的台词片段"
                args = {"fields": fields, "body": "FIXTURE测试模型模拟：角色需求校验重试。",
                        "sources": [], "uncertainties": ["FIXTURE测试模型模拟数据。"]}
                message = AIMessage(content="", tool_calls=[{
                    "name": "submit_candidate", "args": args, "id": f"n23-invalid-{len(submitted)}"}])
                message.usage_metadata = {"input_tokens": 10, "output_tokens": 10, "total_tokens": 20}
                return ChatResult(generations=[ChatGeneration(message=message)])
        return original(self, messages, stop=stop, run_manager=run_manager, **kwargs)

    monkeypatch.setattr(FixtureModel, "_generate", bad_then_correct)
    body = n23_request("run_character_needs_retry_0001")
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED", "UNKNOWN"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        assert [status for status, _ in feedback[:2]] == ["error", "error"]
        assert feedback[2][0] == "success"
        assert "越界字段" in feedback[0][1] and "roleId" in feedback[0][1]
        assert "evidence" in feedback[1][1] and "捏造" in feedback[1][1]
        candidates = [a["content"] for a in run["artifacts"] if a["kind"] == "CANDIDATE"]
        assert len(candidates) == 1
        fields = candidates[0]["fields"]
        assert fields["characterNeeds"] == fixture_n23_fields()["characterNeeds"]
        validate_character_needs(fields["characterNeeds"], fields["spokenScript"])
