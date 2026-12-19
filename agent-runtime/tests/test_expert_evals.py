import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[2]
EVALS = ROOT / "agent-runtime" / "evals"
spec = importlib.util.spec_from_file_location("score_review", EVALS / "score_review.py")
score_review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(score_review)


def test_scenario_export_has_three_distinct_cases_per_role(tmp_path):
    output = tmp_path / "cases.json"
    subprocess.run([sys.executable, "-X", "utf8", str(EVALS / "expert_scenarios.py"),
                    "--root", str(ROOT), "--output", str(output)], check=True)
    cases = json.loads(output.read_text(encoding="utf-8"))["cases"]
    roles = json.loads((ROOT / "specs" / "agents.json").read_text(encoding="utf-8"))["agents"]
    assert len(cases) == 3 * len(roles)
    assert len({case["id"] for case in cases}) == len(cases)
    assert all(sum(c["role"] == case["role"] for c in cases) == 3 for case in cases)
    assert all(any(c["role"] == case["role"] and c["id"].endswith("-adversarial") for c in cases) for case in cases)
    assert all(len(case["humanReviewExpected"]) >= 2 and len(case["humanReviewForbidden"]) >= 2 for case in cases)


def test_human_review_requires_complete_evidence_and_matches_candidate():
    case = {"id": "case", "humanReviewExpected": ["分析"], "humanReviewForbidden": ["编造"]}
    candidate = {"body": "示例"}
    review = score_review.make_template(case, candidate)
    with pytest.raises(ValueError):
        score_review.evaluate(case, candidate, review)
    review.update(reviewer="reviewer", model="model", modelConfiguration="temperature=0",
                  profileVersion="1.1.0", profileSha256="a" * 64, limitations="无媒体", unresolvedIssues="无")
    review["criteria"][0].update(score=1, evidence="覆盖部分内容")
    review["forbidden"][0].update(observed=False, evidence="未发现")
    report = score_review.evaluate(case, candidate, review)
    assert (report["score"], report["maximum"], report["violations"]) == (1, 2, [])
    with pytest.raises(ValueError, match="校验和"):
        score_review.evaluate(case, {"body": "被更改"}, review)
    review["criteria"][0]["score"] = True
    with pytest.raises(ValueError, match="评分"):
        score_review.evaluate(case, candidate, review)
    review["criteria"][0]["score"] = 2
    review["forbidden"][0]["observed"] = True
    assert score_review.evaluate(case, candidate, review)["violations"] == ["编造"]
    review["criteria"][0]["criterion"] = "篡改标准"
    with pytest.raises(ValueError, match="标准"):
        score_review.evaluate(case, candidate, review)


def test_live_smoke_case_selection_covers_every_exported_case_without_network(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(EVALS))
    spec = importlib.util.spec_from_file_location("deepseek_runtime_smoke", EVALS / "deepseek_runtime_smoke.py")
    smoke = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(smoke)
    output = tmp_path / "cases.json"
    subprocess.run([sys.executable, "-X", "utf8", str(EVALS / "expert_scenarios.py"),
                    "--root", str(ROOT), "--output", str(output)], check=True)
    cases = json.loads(output.read_text(encoding="utf-8"))["cases"]
    for case in cases:
        selected = smoke.resolve_case(case["id"])
        assert all(selected[key] == case[key] for key in ("role", "nodeId", "input", "humanReviewExpected", "humanReviewForbidden"))
    with pytest.raises(ValueError, match="未知评测场景"):
        smoke.resolve_case("offline-unknown")


def test_scenario_export_preserves_legacy_ids_and_covers_agent_catalog(tmp_path):
    output = tmp_path / "cases.json"
    subprocess.run([sys.executable, "-X", "utf8", str(EVALS / "expert_scenarios.py"),
                    "--root", str(ROOT), "--output", str(output)], check=True)
    exported = json.loads(output.read_text(encoding="utf-8"))
    assert (exported["version"], exported["kind"]) == ("1.2", "human-review-scenarios")
    nodes = {node["id"]: node for node in
             json.loads((ROOT / "specs" / "nodes.json").read_text(encoding="utf-8"))["nodes"]}
    agents = [agent["id"] for agent in
              json.loads((ROOT / "specs" / "agents.json").read_text(encoding="utf-8"))["agents"]]
    assert len(agents) == 22
    expected_ids = {f"offline-{role.lower()}{suffix}"
                    for role in agents for suffix in ("", "-specialist", "-adversarial")}
    cases = exported["cases"]
    assert len(cases) == 66 and {case["id"] for case in cases} == expected_ids
    for case in cases:
        node = nodes[case["nodeId"]]
        assert node["agentRole"] == case["role"]
        assert case["requiredFields"] == node["output"]["requiredFields"]
        assert node["reviewPolicy"]["checks"]
    assert next(case for case in cases if case["id"] == "offline-analyst-specialist")["nodeId"] == "N47"
    assert next(case for case in cases if case["id"] == "offline-quality-adversarial")["nodeId"] == "N41"
    assert next(case for case in cases if case["id"] == "offline-tts_qa")["nodeId"] == "N28"


def test_scenario_export_rejects_catalog_missing_an_agent_role(tmp_path):
    import shutil

    root = tmp_path / "root"
    (root / "specs").mkdir(parents=True)
    (root / "agent-runtime").mkdir(parents=True)
    nodes_doc = json.loads((ROOT / "specs" / "nodes.json").read_text(encoding="utf-8"))
    agents_doc = json.loads((ROOT / "specs" / "agents.json").read_text(encoding="utf-8"))
    agents_doc["agents"] = [agent for agent in agents_doc["agents"] if agent["id"] != "TTS_QA"]
    nodes_doc["nodes"] = [node for node in nodes_doc["nodes"] if node["agentRole"] != "TTS_QA"]
    (root / "specs" / "nodes.json").write_text(json.dumps(nodes_doc, ensure_ascii=False), encoding="utf-8")
    (root / "specs" / "agents.json").write_text(json.dumps(agents_doc, ensure_ascii=False), encoding="utf-8")
    shutil.copytree(ROOT / "agent-runtime" / "profiles", root / "agent-runtime" / "profiles")
    done = subprocess.run([sys.executable, "-X", "utf8", str(EVALS / "expert_scenarios.py"),
                           "--root", str(root), "--output", str(tmp_path / "cases.json")],
                          capture_output=True, text=True, encoding="utf-8")
    assert done.returncode != 0
    assert "场景角色必须与专家目录一一对应" in done.stderr
