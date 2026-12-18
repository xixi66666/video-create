import pytest
from fastapi.testclient import TestClient

from app.candidate_checks import evidence_issue
from app.main import create_app
from app.models import FixtureModel
from test_runtime import NODES, TOKEN, request, wait


INDICATOR_TEXT = (
    '{"symbol":"TEST","period":5,"indicators":{"ma5":12.34,"rsi":56.7},"source":"虚构测试数据"}'
)


def workflow_step(kind="INPUT", **result_overrides):
    result = {"status": "COMPLETED", "revision": 2, "text": "记录 A：冷启动 1.4 秒。", "updatedAt": "2026-01-01T00:00:00Z"}
    result.update(result_overrides)
    if kind == "INPUT":
        component_id, component_name = "common.test", "实测材料"
    elif kind == "PROGRAM":
        component_id, component_name = "market.indicators", "指标计算"
    else:
        component_id, component_name = "common.review", "人工确认"
    return {
        "id": "step-0",
        "componentId": component_id,
        "componentVersion": 1,
        "componentName": component_name,
        "kind": kind,
        "nodeId": "N17",
        "name": "输入材料",
        "prompt": "提示词不能作为证据",
        "result": result,
    }


def indicator_step(**result_overrides):
    result = {"status": "COMPLETED", "revision": 1, "text": INDICATOR_TEXT}
    result.update(result_overrides)
    return {
        "id": "ind-0",
        "componentId": "market.indicators",
        "componentVersion": 1,
        "componentName": "指标计算",
        "kind": "PROGRAM",
        "nodeId": "N17",
        "name": "指标计算",
        "period": 5,
        "result": result,
    }


def task_input(step=None, steps=None, **workflow_overrides):
    if steps is None:
        steps = [step or workflow_step()]
    workflow = {
        "workflow": {
            "id": "wf_finance",
            "name": "财经工作流",
            "version": 1,
            "description": "隔离测试工作流",
            "baseTemplate": "finance",
        },
        "nodeId": "N17",
        "steps": steps,
    }
    workflow.update(workflow_overrides)
    return {"brief": "实测 1.4 秒", "workflow": workflow}


def issue_for(path, quote, data, sources=("测试记录",), ref_field="evidenceRefs"):
    fields = {ref_field: [{"path": path, "quote": quote}]}
    return evidence_issue(ref_field, fields, list(sources) if isinstance(sources, tuple) else sources, data)


@pytest.mark.parametrize("kind", ["INPUT", "PROGRAM", "REVIEW"])
def test_completed_professional_workflow_step_can_be_quoted(kind):
    data = task_input(workflow_step(kind=kind))
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", data) is None


def test_oversized_index_is_rejected_without_numeric_exception():
    data = task_input()
    for digits in ("9" * 5000, "1" * 10000):
        assert issue_for(f"/workflow/steps/{digits}/result/text", "冷启动 1.4 秒", data) is not None


def test_valid_nonzero_multi_digit_index_can_be_quoted():
    steps = [workflow_step() for _ in range(10)] + [indicator_step(), workflow_step(kind="REVIEW")]
    data = task_input(steps=steps)
    assert issue_for("/workflow/steps/10/result/text", '"ma5":12.34', data) is None
    assert issue_for("/workflow/steps/11/result/text", "冷启动 1.4 秒", data) is None
    assert issue_for("/workflow/steps/012/result/text", "冷启动 1.4 秒", data) is not None
    assert issue_for("/workflow/steps/12/result/text", "冷启动 1.4 秒", data) is not None


def test_program_indicator_json_quote_matches_and_wrong_quote_is_rejected():
    data = task_input(indicator_step())
    path = "/workflow/steps/0/result/text"
    assert issue_for(path, '"ma5":12.34', data) is None
    assert issue_for(path, "12.34", data) is None
    assert issue_for(path, '"ma5":99.99', data) is not None
    assert issue_for(path, '{"symbol":"REAL"', data) is not None


def test_workflow_quote_must_be_nonempty_verbatim_and_sources_required():
    data = task_input()
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", data, sources=[]) is not None
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", data, sources=None) is not None
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", data, sources="测试记录") is not None
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", data, sources=[None, 3, "  "]) is not None
    for quote in ("冷启动 2 秒", " ", "", None, True, ["冷启动 1.4 秒"]):
        assert issue_for("/workflow/steps/0/result/text", quote, data) is not None


@pytest.mark.parametrize("path", [
    "/workflow/steps/-1/result/text",
    "/workflow/steps/01/result/text",
    "/workflow/steps/00/result/text",
    "/workflow/steps/+1/result/text",
    "/workflow/steps/ 0/result/text",
    "/workflow/steps/a/result/text",
    "/workflow/steps//result/text",
    "/workflow/steps/1/result/text",
    "/workflow/steps/0/result/status",
    "/workflow/steps/0/result/revision",
    "/workflow/steps/0/result/dependencies",
    "/workflow/steps/0/result",
    "/workflow/steps/0/result/text/extra",
    "/workflow/steps/0/prompt",
    "/workflow/steps/0/name",
    "/workflow/workflow/id",
    "/workflowHistory/step-0/0/text",
    "/workflow/steps/0/result/text ",
])
def test_only_exact_current_workflow_result_text_path_is_allowed(path):
    assert issue_for(path, "冷启动 1.4 秒", task_input()) is not None


@pytest.mark.parametrize("overrides", [
    {"status": "SKIPPED"},
    {"status": "NEEDS_REVALIDATION"},
    {"status": "completed"},
    {"status": None},
    {"status": True},
    {"status": "COMPLETED "},
    {"revision": 0},
    {"revision": -1},
    {"revision": 1.5},
    {"revision": "2"},
    {"revision": True},
    {"revision": False},
    {"revision": None},
    {"text": ""},
    {"text": "   \n"},
    {"text": None},
    {"text": 123},
    {"text": ["记录 A：冷启动 1.4 秒。"]},
    {"text": {"value": "记录 A：冷启动 1.4 秒。"}},
])
def test_completed_step_requires_positive_integer_revision_and_nonempty_text(overrides):
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", task_input(workflow_step(**overrides))) is not None


@pytest.mark.parametrize("kind", [None, "", "input", "NODE", "OUTPUT", "SYSTEM", 1, True, ["INPUT"]])
def test_only_input_program_review_kinds_are_allowed(kind):
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", task_input(workflow_step(kind=kind))) is not None


@pytest.mark.parametrize("mutate", [
    lambda step: step.pop("result"),
    lambda step: step.update(result=None),
    lambda step: step.update(result=[]),
    lambda step: step.update(result="记录 A：冷启动 1.4 秒。"),
    lambda step: step.pop("kind"),
])
def test_malformed_workflow_step_is_rejected(mutate):
    step = workflow_step()
    mutate(step)
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", task_input(step)) is not None


@pytest.mark.parametrize("data", [
    None,
    [],
    "输入",
    {},
    {"workflow": None},
    {"workflow": []},
    {"workflow": "workflow"},
    {"workflow": {"steps": None}},
    {"workflow": {"steps": {}}},
    {"workflow": {"steps": "steps"}},
    {"workflow": {"steps": [None]}},
    {"workflow": {"steps": ["step"]}},
])
def test_malformed_workflow_input_is_rejected_without_exception(data):
    assert issue_for("/workflow/steps/0/result/text", "冷启动 1.4 秒", data) is not None


@pytest.mark.parametrize("fields,sources", [
    (None, ["记录"]),
    ([], ["记录"]),
    ("fields", ["记录"]),
    ({"evidenceRefs": "记录"}, ["记录"]),
    ({"evidenceRefs": [None]}, ["记录"]),
    ({"evidenceRefs": [{"path": "/workflow/steps/0/result/text"}]}, ["记录"]),
    ({"evidenceRefs": [{"path": 1, "quote": "冷启动 1.4 秒"}]}, ["记录"]),
    ({"evidenceRefs": [{"path": "/brief", "quote": "1.4 秒"}]}, [None]),
])
def test_wrong_field_and_ref_types_are_reported(fields, sources):
    assert evidence_issue("evidenceRefs", fields, sources, {"brief": "实测 1.4 秒"})


@pytest.mark.parametrize("path,quote", [
    ("/brief", "1.4 秒"),
    ("/currentNode/draft", "草稿原文"),
    ("/dependencies/N16/output", "依赖原文"),
])
def test_existing_material_paths_remain_compatible_without_workflow(path, quote):
    data = {
        "brief": "实测 1.4 秒",
        "currentNode": {"draft": "草稿原文", "output": "产物原文"},
        "dependencies": {"N16": {"draft": "依赖草稿", "output": "依赖原文"}},
    }
    assert issue_for(path, quote, data) is None


def test_existing_control_and_invalid_paths_stay_rejected():
    data = {"id": "project-123", "brief": "实测 1.4 秒"}
    assert issue_for("/id", "project-123", data) is not None
    assert issue_for("/missing", "1.4 秒", data) is not None
    assert issue_for("/brief", "2.7 秒", data) is not None


def test_isolated_fixture_run_accepts_workflow_evidence_ref(tmp_path, monkeypatch):
    body = request("run_workflow_evidence_0001")
    body.update(node=next(node for node in NODES if node["id"] == "N17"), fixtureRework=False)
    body["input"]["brief"] = "测试创作想法"
    body["input"]["workflow"] = {
        "workflow": {"id": "wf_finance", "name": "财经工作流", "version": 1, "baseTemplate": "finance"},
        "nodeId": "N17",
        "steps": [workflow_step(), indicator_step()],
    }
    original = FixtureModel._generate

    def generate(self, messages, *args, **kwargs):
        result = original(self, messages, *args, **kwargs)
        for call in result.generations[0].message.tool_calls:
            if call["name"] == "submit_candidate":
                call["args"]["fields"]["evidenceRefs"] = [
                    {"path": "/workflow/steps/1/result/text", "quote": '"ma5":12.34'}
                ]
                call["args"]["sources"] = ["测试用工作流指标结果"]
        return result

    monkeypatch.setattr(FixtureModel, "_generate", generate)
    with TestClient(create_app(tmp_path, TOKEN), headers={"X-Creator-Token": TOKEN}) as client:
        assert client.post("/runs", json=body).status_code == 202
        run = wait(client, body["id"], {"WAITING_ACCEPTANCE", "FAILED", "REWORK_EXHAUSTED"})
        assert run["status"] == "WAITING_ACCEPTANCE", run
    candidate = next(a["content"] for a in run["artifacts"] if a["kind"] == "CANDIDATE")
    assert "evidenceIssue" not in candidate
    assert candidate["fields"]["evidenceRefs"] == [
        {"path": "/workflow/steps/1/result/text", "quote": '"ma5":12.34'}
    ]
