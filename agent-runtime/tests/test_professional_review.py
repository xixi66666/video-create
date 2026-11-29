import json

import pytest
from fastapi.testclient import TestClient

from app.candidate_checks import evidence_issue, missing_value
from app.main import create_app
from app.models import FixtureModel
from app.profiles import load_profiles
from test_runtime import NODES, ROOT, TOKEN, request, wait


def test_every_business_role_has_distinct_practice():
    roles = json.loads((ROOT / "specs/agents.json").read_text(encoding="utf-8"))["agents"]
    profiles = load_profiles()
    practices = [profiles[role["id"]]["evaluation"]["practice"] for role in roles]
    for key in ("method", "example", "review"):
        assert len({practice[key] for practice in practices if practice[key].strip()}) == len(roles)


def test_required_values_preserve_zero_and_false():
    assert not missing_value(0)
    assert not missing_value(False)
    assert all(missing_value(value) for value in (None, [], {}, "", "  "))


@pytest.mark.parametrize("refs,sources", [
    ([{"path": "/id", "quote": "project-123"}], ["项目编号"]),
    ([], ["记录"]), ("待提供", ["记录"]), ([{"path": "/brief", "quote": "1.4 秒"}], []),
    ([{"path": "/missing", "quote": "1.4 秒"}], ["记录"]),
    ([{"path": "/brief", "quote": "2.7 秒"}], ["记录"]),
    ([{"path": "/brief", "quote": "1.4 秒"}, {"path": "/wrong", "quote": "X"}], ["记录"]),
])
def test_untraceable_evidence_is_reported(refs, sources):
    assert evidence_issue("refs", {"refs": refs}, sources, {"brief": "实测 1.4 秒", "id": "project-123"})


def test_traceable_evidence_and_professional_review_reach_acceptance(tmp_path, monkeypatch):
    body = request("run_evidence_linked")
    body.update(node=next(node for node in NODES if node["id"] == "N17"), fixtureRework=False)
    body["input"]["dependencies"] = {"N16": {"draft": "记录 A：冷启动 1.4 秒。"}}
    review_question = load_profiles()["FACT_CHECK"]["evaluation"]["practice"]["review"]
    saw_question = set()
    original = FixtureModel._generate

    def generate(self, messages, *args, **kwargs):
        if any(review_question in str(msg.content) for msg in messages if msg.type == "system"):
            saw_question.add(self.role)
        result = original(self, messages, *args, **kwargs)
        for call in result.generations[0].message.tool_calls:
            if call["name"] == "submit_candidate":
                call["args"]["fields"]["evidenceRefs"] = [{"path": "/dependencies/N16/draft", "quote": "冷启动 1.4 秒"}]
                call["args"]["sources"] = ["测试用记录 A"]
        return result

    monkeypatch.setattr(FixtureModel, "_generate", generate)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED", "REWORK_EXHAUSTED"})
        assert run["status"] == "WAITING_ACCEPTANCE"
    assert {"FACT_CHECK", "REVIEWER"} <= saw_question
