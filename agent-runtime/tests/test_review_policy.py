"""节点 reviewPolicy 与逐项 checkResults 的离线验证；FIXTURE 结果仅为模拟。"""
import copy

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from app.main import create_app
from app.models import FixtureModel
from app.review_policy import node_policy, validate_check_results, validate_policy
from test_runtime import NODES, TOKEN, request, wait

POLICY = {
    "risk": "STANDARD",
    "checks": [
        {"criterion": "结论有可回查证据", "evidence": "候选字段或正文中的输入引文与来源", "repair": "补充逐字引文与来源说明"},
        {"criterion": "不确定性单列", "evidence": "候选 uncertainties 列出待核项与验证方法", "repair": "补充待核事项及下一步核验方式"},
    ],
    "consultants": [{"role": "FACT_CHECK", "reason": "核对证据来源与适用范围"}],
}


def node_with_policy(node_id="N08", policy=POLICY):
    node = copy.deepcopy(next(item for item in NODES if item["id"] == node_id))
    node["reviewPolicy"] = copy.deepcopy(policy)
    return node


def body_for(run_id, node, rework=False, execution_mode="GENERATE_TEXT"):
    body = request(run_id)
    body["node"] = node
    body["fixtureRework"] = rework
    body["executionMode"] = execution_mode
    return body


def tool_result(name, args, call_id):
    message = AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])
    message.usage_metadata = {"input_tokens": 10, "output_tokens": 10, "total_tokens": 20}
    return ChatResult(generations=[ChatGeneration(message=message)])


def test_policy_requirements_are_injected_into_worker_and_reviewer(tmp_path, monkeypatch):
    seen = {}
    original = FixtureModel._generate

    def capture(self, messages, *args, **kwargs):
        system = "\n".join(str(message.content) for message in messages if message.type == "system")
        seen.setdefault(self.role, []).append(system)
        return original(self, messages, *args, **kwargs)

    monkeypatch.setattr(FixtureModel, "_generate", capture)
    node = node_with_policy("N08")
    body = body_for("run_policy_prompts", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        assert wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})["status"] == "WAITING_ACCEPTANCE"
    for role in (node["agentRole"], "REVIEWER"):
        prompt = seen[role][-1]
        for check in POLICY["checks"]:
            for key in ("criterion", "evidence", "repair"):
                assert check[key] in prompt
    worker_prompt = seen[node["agentRole"]][-1]
    reviewer_prompt = seen["REVIEWER"][-1]
    assert "逐项回应" in worker_prompt and "不得声称已完成实测" in worker_prompt
    assert "checkResults" in reviewer_prompt
    assert "缺证据或未核验不得判 PASS" in reviewer_prompt
    assert "FIXTURE 测试模式" in reviewer_prompt
    assert "FACT_CHECK" in reviewer_prompt
    assert "不要自行回填或篡改 criterion" in reviewer_prompt


def test_fixture_review_has_ordered_simulated_check_results_and_rework(tmp_path):
    node = node_with_policy("N08")
    first = body_for("run_policy_rework", node, rework=True)
    body = body_for("run_policy_pass", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        review_artifact = next(a for a in run["artifacts"] if a["kind"] == "REVIEW")
        review = review_artifact["content"]
        results = review["checkResults"]
        assert [item["index"] for item in results] == [0, 1]
        assert all(set(item) == {"index", "status", "evidence", "action", "criterion"} for item in results)
        assert all(item["status"] == "PASS" for item in results)
        assert review["verdict"] == "PASS" and review["fixture"] is True
        for item, check in zip(results, POLICY["checks"]):
            assert item["criterion"] == check["criterion"]
            assert check["criterion"] in item["evidence"]
            assert "FIXTURE" in item["evidence"] and "模拟" in item["evidence"]
            assert "FIXTURE" in item["action"] and "模拟" in item["action"]
        events = client.get(f"/runs/{body['id']}/events").json()
        finished = [e for e in events if e["kind"] == "REVIEW_FINISHED"]
        assert finished[-1]["data"]["checkResults"] == results

        assert client.post("/runs", json=first).status_code == 202
        reworked = wait(client, first["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert reworked["status"] == "WAITING_ACCEPTANCE", reworked
        reviews = [a["content"] for a in reworked["artifacts"] if a["kind"] == "REVIEW"]
        assert [r["verdict"] for r in reviews] == ["REVISE", "PASS"]
        assert reviews[0]["checkResults"][0]["status"] == "REVISE"
        assert reviews[0]["checkResults"][0]["action"].strip()
        assert all(item["status"] == "PASS" for item in reviews[1]["checkResults"])


@pytest.mark.parametrize("policy,message", [
    (None, "无效"),
    ({**POLICY, "risk": "LOW"}, "风险"),
    ({**POLICY, "risk": ["STANDARD"]}, "风险"),
    ({**POLICY, "risk": {"level": "HIGH"}}, "风险"),
    ({**POLICY, "risk": 1}, "风险"),
    ({**POLICY, "checks": POLICY["checks"][:1]}, "2 至 4"),
    ({**POLICY, "checks": POLICY["checks"] * 3}, "2 至 4"),
    ({**POLICY, "checks": [{"criterion": " ", "evidence": "证据", "repair": "修复"}, POLICY["checks"][1]]}, "检查项"),
    ({**POLICY, "consultants": [{"role": "FACT_CHECK", "reason": ""}]}, "会诊"),
])
def test_invalid_review_policy_is_rejected(policy, message):
    with pytest.raises(ValueError, match=message):
        validate_policy(policy)


def test_invalid_review_policy_rejected_before_run_creation(tmp_path):
    node = node_with_policy("N08")
    node["reviewPolicy"]["checks"] = node["reviewPolicy"]["checks"][:1]
    body = body_for("run_bad_policy", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 400
        assert client.get(f"/runs/{body['id']}").status_code == 404


def test_validate_check_results_accepts_complete_ordered_or_unordered_set():
    ordered = [
        {"index": 0, "status": "PASS", "evidence": "引用 A", "action": ""},
        {"index": 1, "status": "PASS", "evidence": "列出待核项", "action": "无需整改"},
    ]
    expected = [
        {**ordered[0], "criterion": POLICY["checks"][0]["criterion"]},
        {**ordered[1], "criterion": POLICY["checks"][1]["criterion"]},
    ]
    assert validate_check_results(POLICY, ordered, "PASS") == expected
    reversed_results = [{**ordered[1], "criterion": "模型伪造标准"}, ordered[0]]
    assert validate_check_results(POLICY, reversed_results, "PASS") == expected
    revise = [
        {"index": 0, "status": "REVISE", "evidence": "缺少引文", "action": "补充逐字引文"},
        {"index": 1, "status": "UNVERIFIED", "evidence": "未能核对", "action": "人工核对后重提"},
    ]
    assert validate_check_results(POLICY, revise, "REVISE") == [
        {**revise[0], "criterion": POLICY["checks"][0]["criterion"]},
        {**revise[1], "criterion": POLICY["checks"][1]["criterion"]},
    ]


@pytest.mark.parametrize("placeholder", [
    "待核验", "待核实", "待核", "未提供", "无证据", "暂无证据", "未提供证据", "N/A", "n/a", "N/A。",
    "（待核验）", "[未提供]", "TBD", "待核验/N/A", "无", "证据不足",
])
def test_pass_with_placeholder_only_evidence_is_rejected(placeholder):
    results = [
        {"index": 0, "status": "PASS", "evidence": placeholder, "action": ""},
        {"index": 1, "status": "PASS", "evidence": "候选正文列出输入引文与来源", "action": ""},
    ]
    with pytest.raises(ValueError, match="占位"):
        validate_check_results(POLICY, results, "PASS")


@pytest.mark.parametrize("evidence", [
    "已核对输入原文，未提供额外录音不影响本检查项结论",
    "待核验项已在 uncertainties 单列，当前结论依据输入记录",
    "N/A 只用于说明不适用之外的检查，本次引文见候选正文",
    "无证据缺失，引文与来源一致",
    "结论对应 N16 草稿第 2 段逐字引文",
])
def test_pass_with_real_evidence_containing_placeholder_words_is_accepted(evidence):
    results = [
        {"index": 0, "status": "PASS", "evidence": evidence, "action": ""},
        {"index": 1, "status": "PASS", "evidence": "候选 uncertainties 单列待核项", "action": ""},
    ]
    checked = validate_check_results(POLICY, results, "PASS")
    assert checked[0]["evidence"] == evidence
    assert checked[1]["evidence"] == "候选 uncertainties 单列待核项"


def test_non_pass_placeholder_evidence_is_allowed_with_repenalty_action():
    results = [
        {"index": 0, "status": "UNVERIFIED", "evidence": "待核验", "action": "补充原始记录后重新核对"},
        {"index": 1, "status": "REVISE", "evidence": "无证据", "action": "补充 uncertainties 与证据来源"},
    ]
    assert validate_check_results(POLICY, results, "REVISE")[0]["status"] == "UNVERIFIED"


@pytest.mark.parametrize("results,verdict,fragment", [
    (None, "PASS", "checkResults"),
    ({"index": 0}, "PASS", "checkResults"),
    ([], "PASS", "完整覆盖"),
    ([{"index": 0, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "完整覆盖"),
    ([{"index": 0, "status": "PASS", "evidence": "证据", "action": ""},
      {"index": 0, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "重复"),
    ([{"index": -1, "status": "PASS", "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "index"),
    ([{"index": True, "status": "PASS", "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "index"),
    ([{"index": 0, "status": "OK", "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "status"),
    ([{"index": 0, "status": ["PASS"], "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "status"),
    ([{"index": 0, "status": {"value": "PASS"}, "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "status"),
    ([{"index": 0, "status": 1, "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "status"),
    ([{"index": 0, "status": "PASS", "evidence": "  ", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "evidence"),
    ([{"index": 0, "status": "PASS", "evidence": "证据", "action": ""},
      {"index": 1, "status": "PASS", "evidence": None, "action": ""}], "PASS", "evidence"),
    ([{"index": 0, "status": "REVISE", "evidence": "缺证据", "action": "  "},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "REVISE", "action"),
    ([{"index": 0, "status": "UNVERIFIED", "evidence": "未核验", "action": ""},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "REVISE", "action"),
    ([{"index": 0, "status": "UNVERIFIED", "evidence": "未核验", "action": "人工核对"},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "不得为 PASS"),
    ([{"index": 0, "status": "REVISE", "evidence": "缺证据", "action": "补充证据"},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "不得为 PASS"),
    ([{"index": 0, "status": "PASS", "evidence": "证据", "action": 1},
      {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "action"),
    (["not-a-dict", {"index": 1, "status": "PASS", "evidence": "证据", "action": ""}], "PASS", "对象"),
])
def test_invalid_check_results_are_rejected(results, verdict, fragment):
    with pytest.raises(ValueError, match=fragment):
        validate_check_results(POLICY, results, verdict)


def test_reviewer_bad_check_results_are_blocked_then_corrected(tmp_path, monkeypatch):
    original = FixtureModel._generate
    errors = []
    node = node_with_policy("N08")

    def generate(self, messages, *args, **kwargs):
        used = [m for m in messages if isinstance(m, ToolMessage)]
        replies = [m for m in used if m.name == "submit_review"]
        if self.role == "REVIEWER" and sum(m.name == "read_file" for m in used) >= 2:
            errors[:] = [(m.status, str(m.content)) for m in replies]
            if not replies:
                args = {"verdict": "PASS", "issues": [], "summary": "测试评审", "check_results": [
                    {"index": 0, "status": "PASS", "evidence": "证据", "action": ""},
                    {"index": 0, "status": "PASS", "evidence": "证据", "action": ""}]}
                return tool_result("submit_review", args, "bad-check-results")
            if replies and all(m.status == "error" for m in replies):
                policy = self.node["reviewPolicy"]
                args = {"verdict": "PASS", "issues": [], "summary": "测试评审", "check_results": [
                    {"index": i, "status": "PASS", "evidence": "FIXTURE测试模型模拟：修正后的证据。", "action": ""}
                    for i in range(len(policy["checks"]))]}
                return tool_result("submit_review", args, "corrected-check-results")
            return ChatResult(generations=[ChatGeneration(message=AIMessage(content="已提交"))])
        return original(self, messages, *args, **kwargs)

    monkeypatch.setattr(FixtureModel, "_generate", generate)
    body = body_for("run_policy_corrected", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        review = next(a["content"] for a in run["artifacts"] if a["kind"] == "REVIEW")
        assert review["verdict"] == "PASS" and [i["index"] for i in review["checkResults"]] == [0, 1]
        events = client.get(f"/runs/{body['id']}/events").json()
        assert any(e["kind"] == "TOOL_BLOCKED" and e["role"] == "REVIEWER" and e["data"]["reason"] == "VALIDATION" for e in events)
    assert errors and errors[0][0] == "error" and "重复" in errors[0][1]


def test_reviewer_without_valid_check_results_cannot_finish_review(tmp_path, monkeypatch):
    original = FixtureModel._generate
    node = node_with_policy("N08")

    def generate(self, messages, *args, **kwargs):
        used = [m for m in messages if isinstance(m, ToolMessage)]
        replies = [m for m in used if m.name == "submit_review"]
        if self.role == "REVIEWER" and sum(m.name == "read_file" for m in used) >= 2:
            if not replies:
                return tool_result("submit_review", {"verdict": "PASS", "issues": [], "summary": "测试评审"}, "missing-check-results")
            return ChatResult(generations=[ChatGeneration(message=AIMessage(content="无法提交评审"))])
        return original(self, messages, *args, **kwargs)

    monkeypatch.setattr(FixtureModel, "_generate", generate)
    body = body_for("run_policy_missing", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert run["status"] == "FAILED", run
        assert not any(a["kind"] == "REVIEW" for a in run["artifacts"])
        events = client.get(f"/runs/{body['id']}/events").json()
        blocked = [e for e in events if e["kind"] == "TOOL_BLOCKED" and e["role"] == "REVIEWER"]
        assert blocked and blocked[0]["data"]["reason"] == "VALIDATION"


def test_model_supplied_criterion_is_overwritten_from_fixed_policy(tmp_path, monkeypatch):
    original = FixtureModel._generate

    def forge(self, messages, *args, **kwargs):
        result = original(self, messages, *args, **kwargs)
        for call in result.generations[0].message.tool_calls:
            if call["name"] == "submit_review" and "check_results" in call["args"]:
                for index, item in enumerate(call["args"]["check_results"]):
                    item["criterion"] = f"模型伪造标准 {index}"
        return result

    monkeypatch.setattr(FixtureModel, "_generate", forge)
    body = body_for("run_policy_forged_criterion", node_with_policy("N08"))
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        review = next(a["content"] for a in run["artifacts"] if a["kind"] == "REVIEW")
        assert [item["criterion"] for item in review["checkResults"]] == [
            check["criterion"] for check in POLICY["checks"]
        ]


def test_submit_review_accepts_camel_case_check_results_alias(tmp_path, monkeypatch):
    original = FixtureModel._generate

    def alias(self, messages, *args, **kwargs):
        result = original(self, messages, *args, **kwargs)
        for call in result.generations[0].message.tool_calls:
            if call["name"] == "submit_review" and "check_results" in call["args"]:
                call["args"]["checkResults"] = call["args"].pop("check_results")
        return result

    monkeypatch.setattr(FixtureModel, "_generate", alias)
    body = body_for("run_policy_alias", node_with_policy("N08"))
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        review = next(a["content"] for a in run["artifacts"] if a["kind"] == "REVIEW")
        assert [item["index"] for item in review["checkResults"]] == [0, 1]


def test_legacy_node_without_policy_keeps_old_review_protocol(tmp_path):
    node = copy.deepcopy(next(item for item in NODES if item["id"] == "N08"))
    node.pop("reviewPolicy", None)
    assert node_policy(node) is None
    body = body_for("run_legacy_review", node)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
        review = next(a["content"] for a in run["artifacts"] if a["kind"] == "REVIEW")
        assert review["verdict"] == "PASS" and "checkResults" not in review


def test_n17_forced_evidence_check_and_plan_only_media_boundary_remain(tmp_path, monkeypatch):
    n17 = node_with_policy("N17")
    blocked = body_for("run_policy_n17_blocked", n17)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=blocked).status_code == 202
        run = wait(client, blocked["id"], {"WAITING_ACCEPTANCE", "REWORK_EXHAUSTED", "FAILED"})
        assert run["status"] == "REWORK_EXHAUSTED", run
        review = [a["content"] for a in run["artifacts"] if a["kind"] == "REVIEW"][-1]
        assert review["modelVerdict"] == "PASS" and review["verdict"] == "REVISE"
        assert len(review["checkResults"]) == len(POLICY["checks"])

        prompt_seen = {}
        original = FixtureModel._generate

        def capture(self, messages, *args, **kwargs):
            if self.role in {"FACT_CHECK", "TTS_QA", "REVIEWER"}:
                prompt_seen[self.role] = "\n".join(str(m.content) for m in messages if m.type == "system")
            result = original(self, messages, *args, **kwargs)
            for call in result.generations[0].message.tool_calls:
                if self.role == "FACT_CHECK" and call["name"] == "submit_candidate":
                    call["args"]["fields"]["evidenceRefs"] = [{"path": "/dependencies/N16/draft", "quote": "冷启动 1.4 秒"}]
                    call["args"]["sources"] = ["记录 A"]
            return result

        monkeypatch.setattr(FixtureModel, "_generate", capture)
        n17_pass = body_for("run_policy_n17_pass", n17)
        n17_pass["input"]["dependencies"] = {"N16": {"draft": "记录 A：冷启动 1.4 秒。"}}
        assert client.post("/runs", json=n17_pass).status_code == 202
        passed = wait(client, n17_pass["id"], {"WAITING_ACCEPTANCE", "FAILED", "REWORK_EXHAUSTED"})
        assert passed["status"] == "WAITING_ACCEPTANCE", passed

        n28 = node_with_policy("N28")
        media_body = body_for("run_policy_n28_plan", n28, execution_mode="PLAN_ONLY")
        assert client.post("/runs", json=media_body).status_code == 202
        media_run = wait(client, media_body["id"], {"WAITING_ACCEPTANCE", "FAILED"})
        assert media_run["status"] == "WAITING_ACCEPTANCE", media_run
        media_review = next(a["content"] for a in media_run["artifacts"] if a["kind"] == "REVIEW")
        assert media_review["verdict"] == "PASS"
        assert (media_review["reviewScope"], media_review["mediaStatus"]) == ("TEXT_CANDIDATE", "NO_ORIGINAL")
        assert all(item["status"] == "PASS" for item in media_review["checkResults"])
        assert "逐项回应" in prompt_seen["FACT_CHECK"]
        assert "PLAN_ONLY" in prompt_seen["TTS_QA"] and "不得声称已经执行" in prompt_seen["TTS_QA"]
        assert "PLAN_ONLY" in prompt_seen["REVIEWER"] and "媒体实件仍由人工" in prompt_seen["REVIEWER"]
