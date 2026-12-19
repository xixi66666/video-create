import copy
import json
import re
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.expert_practice import (
    MANUAL_FIELDS,
    format_practice_manual,
    practice_instructions,
    practice_manual,
    review_manual_instructions,
)
from app.main import create_app
from app.models import FixtureModel
from app.profiles import load_profiles

ROOT = Path(__file__).resolve().parents[2]
NODES = json.loads((ROOT / "specs/nodes.json").read_text(encoding="utf-8"))["nodes"]
AGENTS = json.loads((ROOT / "specs/agents.json").read_text(encoding="utf-8"))["agents"]
ROLE_IDS = [agent["id"] for agent in AGENTS]
TOKEN = "isolated-expert-practice-token"
SENTINEL = "EXPERTS_SYSTEM_SENTINEL_7a3f 不应进入系统层"
TOOL_TOKEN = re.compile(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)+")


def fixture_node_for(role):
    nodes = [node for node in NODES if node["agentRole"] == role]
    assert nodes, role
    if role == "FACT_CHECK":
        return next(node for node in nodes if node["id"] == "N16")
    return next((node for node in nodes if node.get("executorKind") == "AGENT"), nodes[0])


def request_for(run_id, node, consultations=(), comparison=False, brief=None):
    return {
        "id": run_id,
        "projectId": "test-expert-practice",
        "mode": "FIXTURE",
        "node": node,
        "input": {"brief": brief or (f"岗位实操链路测试 {SENTINEL}"), "dependencies": {}},
        "models": {},
        "inputFingerprint": "test-expert-practice",
        "executionMode": "GENERATE_TEXT" if node.get("executorKind") == "AGENT" else "PLAN_ONLY",
        "limits": {"maxModelCalls": 60, "maxTotalTokens": 10000, "maxOutputTokens": 1200,
                   "maxSeconds": 120, "maxReworks": 0},
        "fixtureRework": False,
        "consultationRoles": list(consultations),
        "consultationComparison": comparison,
    }


def wait(client, run_id):
    for _ in range(400):
        result = client.get(f"/runs/{run_id}").json()
        if result["status"] in {"WAITING_ACCEPTANCE", "FAILED", "UNKNOWN", "REWORK_EXHAUSTED"}:
            return result
        time.sleep(.05)
    raise AssertionError(result)


def capture_prompts(monkeypatch):
    captures = {}
    original = FixtureModel._generate

    def capture(self, messages, stop=None, run_manager=None, **kwargs):
        bucket = captures.setdefault(self.role, {"systems": [], "data": []})
        for message in messages:
            content = getattr(message, "content", None)
            if getattr(message, "type", None) == "system":
                bucket["systems"].append(str(content))
            elif isinstance(content, str):
                bucket["data"].append(content)
        return original(self, messages, stop=stop, run_manager=run_manager, **kwargs)

    monkeypatch.setattr(FixtureModel, "_generate", capture)
    return captures


def run_fixture(tmp_path, monkeypatch, run_id, node, consultations=(), comparison=False):
    captures = capture_prompts(monkeypatch)
    body = request_for(run_id, node, consultations=consultations, comparison=comparison)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"])
        assert run["status"] == "WAITING_ACCEPTANCE", run
    return captures, run


def manual_markers(role):
    manual = load_profiles()[role]["evaluation"]["practiceManual"]
    return [
        "【岗位实操手册",
        manual["decisionSteps"][0],
        manual["acceptance"][0],
        manual["qualifiedExample"],
        manual["failureExample"],
        manual["rework"],
        manual["toolUse"],
    ]


def assert_sentinel_only_in_data(captures):
    for role, bucket in captures.items():
        assert SENTINEL not in "\n".join(bucket["systems"]), role
    assert any(SENTINEL in content for bucket in captures.values() for content in bucket["data"])


def test_every_business_role_has_complete_distinct_practice_manual_without_new_tools_or_certification():
    profiles = load_profiles()
    assert len(ROLE_IDS) == len(set(ROLE_IDS)) == 22
    assert set(ROLE_IDS) == {profile["id"] for profile in profiles.values()} - {"SUPERVISOR", "REVIEWER"}
    signatures = {key: set() for key in ("decisionSteps", "acceptance", "qualifiedExample", "failureExample", "rework")}
    for role in ROLE_IDS:
        profile = profiles[role]
        manual = practice_manual(profile)
        assert manual is not None, role
        assert set(manual) == set(MANUAL_FIELDS), role
        assert 3 <= len(manual["decisionSteps"]) <= 5, role
        assert 3 <= len(manual["acceptance"]) <= 5, role
        for key in ("qualifiedExample", "failureExample", "rework", "toolUse"):
            assert isinstance(manual[key], str) and len(manual[key].strip()) >= 20, (role, key)
        assert set(manual["tools"]) <= set(profile["tools"]), role
        # 手册提到的既有工具名必须包含在该角色已经声明的工具权限内，不引入新工具。
        text = json.dumps(manual, ensure_ascii=False)
        referenced = set(TOOL_TOKEN.findall(text))
        assert referenced <= set(profile["tools"]), (role, referenced - set(profile["tools"]))
        assert profile["domainVerified"] is False and profile["lifecycle"] == "CONFIGURED", role
        assert "官方认证" not in text and "已通过领域认证" not in text, role
        signatures["decisionSteps"].add(tuple(manual["decisionSteps"]))
        signatures["acceptance"].add(tuple(manual["acceptance"]))
        for key in ("qualifiedExample", "failureExample", "rework"):
            signatures[key].add(manual[key])
    assert all(len(values) == 22 for values in signatures.values())
    for role in ("AUDIO", "TTS_QA"):
        manual = profiles[role]["evaluation"]["practiceManual"]
        assert "角色不像" in json.dumps(manual, ensure_ascii=False), role
    assert practice_manual(profiles["SUPERVISOR"]) is None
    assert practice_manual(profiles["REVIEWER"]) is None


def test_manual_rendering_is_static_and_legacy_snapshot_falls_back_to_old_practice():
    profiles = load_profiles()
    profile = profiles["AUDIO"]
    main_text = practice_instructions(profile)
    review_text = review_manual_instructions(profile)
    assert main_text == practice_instructions(profile)
    for key in ("decisionSteps", "acceptance", "qualifiedExample", "failureExample", "rework", "toolUse"):
        value = profile["evaluation"]["practiceManual"][key]
        for item in value if isinstance(value, list) else [value]:
            assert item in main_text and item in review_text
    assert "独立评审核对" in review_text and "只读" in review_text
    assert "不授予你执行主责步骤" in review_text

    legacy = copy.deepcopy(profile)
    legacy["evaluation"].pop("practiceManual")
    assert practice_manual(legacy) is None
    old_practice = legacy["evaluation"]["practice"]
    expected = ("\n岗位判断方法\n" + old_practice["method"]
                + "\n假设案例，仅用于说明方法\n" + old_practice["example"]
                + "\n交付前复核\n" + old_practice["review"])
    assert practice_instructions(legacy) == expected
    assert review_manual_instructions(legacy) == ""
    assert "岗位实操手册" not in practice_instructions(legacy)

    malformed = copy.deepcopy(profile)
    malformed["evaluation"]["practiceManual"]["tools"] = ["read_file", 1]
    assert practice_manual(malformed) is None
    assert practice_instructions(malformed) == expected
    assert review_manual_instructions(malformed) == ""

    undeclared = copy.deepcopy(profile)
    undeclared["evaluation"]["practiceManual"]["tools"] = ["not_declared_tool"]
    assert practice_manual(undeclared) is None
    assert practice_instructions(undeclared) == expected
    assert review_manual_instructions(undeclared) == ""


@pytest.mark.parametrize("role", ROLE_IDS)
def test_fixture_prompt_chain_every_role_injects_manual_into_main_and_reviewer_only(tmp_path, monkeypatch, role):
    node = fixture_node_for(role)
    captures, run = run_fixture(tmp_path, monkeypatch, f"run_expert_practice_{role.lower()}", node)
    assert len(run["artifacts"]) >= 2
    main_system = "\n".join(captures[role]["systems"])
    reviewer_system = "\n".join(captures["REVIEWER"]["systems"])
    for marker in manual_markers(role):
        assert marker in main_system, (role, marker[:30])
        assert marker in reviewer_system, (role, marker[:30])
    assert "SUPERVISOR" in captures
    assert "岗位实操手册" not in "\n".join(captures["SUPERVISOR"]["systems"])
    assert "岗位实操手册" not in "\n".join(captures["REVIEWER"]["data"])
    assert_sentinel_only_in_data(captures)
    # 新增手册只进入静态提示，不修改角色包声明或工具注册范围。
    profile = load_profiles()[role]
    directory = role.lower().replace("_", "-") + "-skill"
    raw_profile = json.loads((ROOT / "agent-runtime" / "profiles" / directory / "profile.json").read_text(encoding="utf-8"))
    assert profile["tools"] == raw_profile["tools"] and set(profile["tools"]) == set(raw_profile["tools"])


def test_fixture_consultation_chain_uses_each_role_manual_and_actual_main_for_reviewer(tmp_path, monkeypatch):
    role = "TOPIC_RESEARCH"
    consultants = ["FACT_CHECK", "WRITER", "AUDIO"]
    node = next(node for node in NODES if node["id"] == "N08")
    captures, run = run_fixture(tmp_path, monkeypatch, "run_expert_practice_consult", node,
                               consultations=consultants, comparison=True)
    candidate = next(artifact["content"] for artifact in run["artifacts"] if artifact["kind"] == "CANDIDATE")
    assert [item["role"] for item in candidate["consultations"]] == consultants

    profiles = load_profiles()
    for captured_role in (role, *consultants):
        system_text = "\n".join(captures[captured_role]["systems"])
        for marker in manual_markers(captured_role):
            assert marker in system_text, (captured_role, marker[:30])
        for other in [x for x in (role, *consultants) if x != captured_role]:
            assert profiles[other]["evaluation"]["practiceManual"]["failureExample"] not in system_text
    reviewer_system = "\n".join(captures["REVIEWER"]["systems"])
    for marker in manual_markers(role):
        assert marker in reviewer_system
    assert profiles["FACT_CHECK"]["evaluation"]["practiceManual"]["failureExample"] not in reviewer_system
    assert profiles["WRITER"]["evaluation"]["practiceManual"]["failureExample"] not in reviewer_system
    assert profiles[role]["evaluation"]["practice"]["review"] in reviewer_system
    assert_sentinel_only_in_data(captures)


def test_workflow_role_override_uses_effective_main_role_for_worker_and_reviewer(tmp_path, monkeypatch):
    node = copy.deepcopy(next(node for node in NODES if node["id"] == "N08"))
    node["agentRole"] = "AUDIO"
    captures, run = run_fixture(tmp_path, monkeypatch, "run_expert_practice_override", node)
    assert run["status"] == "WAITING_ACCEPTANCE"
    worker_system = "\n".join(captures["AUDIO"]["systems"])
    reviewer_system = "\n".join(captures["REVIEWER"]["systems"])
    for marker in manual_markers("AUDIO"):
        assert marker in worker_system and marker in reviewer_system
    for marker in manual_markers("TOPIC_RESEARCH"):
        if marker.startswith("【"):
            continue
        assert marker not in worker_system and marker not in reviewer_system
    profiles = load_profiles()
    assert profiles["AUDIO"]["evaluation"]["practice"]["review"] in reviewer_system
    assert profiles["TOPIC_RESEARCH"]["evaluation"]["practice"]["review"] not in reviewer_system
    assert_sentinel_only_in_data(captures)


def test_old_profile_snapshot_without_manual_still_runs_with_legacy_practice(tmp_path, monkeypatch):
    legacy_profiles = copy.deepcopy(load_profiles())
    for profile in legacy_profiles.values():
        evaluation = profile.get("evaluation")
        if isinstance(evaluation, dict):
            evaluation.pop("practiceManual", None)
    monkeypatch.setattr("app.main.load_profiles", lambda: legacy_profiles)
    captures = capture_prompts(monkeypatch)
    node = next(node for node in NODES if node["id"] == "N35")
    body = request_for("run_expert_practice_legacy", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"])
        assert run["status"] == "WAITING_ACCEPTANCE", run
    audio_system = "\n".join(captures["AUDIO"]["systems"])
    reviewer_system = "\n".join(captures["REVIEWER"]["systems"])
    old_practice = legacy_profiles["AUDIO"]["evaluation"]["practice"]
    assert old_practice["method"] in audio_system and "岗位实操手册" not in audio_system
    assert old_practice["review"] in reviewer_system and "岗位实操手册" not in reviewer_system
    assert "主责岗位的复核问题" in reviewer_system
