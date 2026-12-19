import copy
import hashlib
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
EVALS = ROOT / "agent-runtime" / "evals"
if str(EVALS) not in sys.path:
    sys.path.insert(0, str(EVALS))
from score_review import candidate_hash, make_template

spec = importlib.util.spec_from_file_location("expert_matrix", EVALS / "expert_matrix.py")
expert_matrix = importlib.util.module_from_spec(spec)
spec.loader.exec_module(expert_matrix)


@pytest.fixture(scope="module")
def matrix():
    return expert_matrix.build_matrix(ROOT)


def role_cases(matrix, role):
    return [case for case in matrix["cases"] if case["role"] == role]


def case_by_id(matrix, case_id):
    return next(case for case in matrix["cases"] if case["id"] == case_id)


def make_candidate(case, *, missing=(), extra=None):
    fields = {field: f"{field} 已按 {case['nodeId']} 要求整理并附可核对证据" for field in case["requiredFields"]}
    for field in missing:
        fields.pop(field, None)
    candidate = {"fields": fields, "body": f"虚构候选答复：{case['nodeId']} {case['variant']}",
                 "sources": [], "uncertainties": []}
    if extra:
        candidate.update(extra)
    return candidate


def make_review(case, candidate, *, score=2, observed=False, reviewer="独立领域评审", model="真实候选模型",
                config="temperature=0", profile_version="1.0.0", profile_sha256="a" * 64,
                evidence="人工逐条对照场景材料与候选输出", forbidden_evidence="人工核对未出现该行为"):
    review = make_template(case, candidate)
    review.update(reviewer=reviewer, model=model, modelConfiguration=config, profileVersion=profile_version,
                  profileSha256=profile_sha256, limitations="离线评审演练，不是领域认证",
                  unresolvedIssues="无")
    for item in review["criteria"]:
        item.update(score=score, evidence=evidence)
    for item in review["forbidden"]:
        item.update(observed=observed, evidence=forbidden_evidence)
    return review


def make_record(case, *, candidate=None, review=None, source="human", review_kwargs=None, extra=None):
    candidate = make_candidate(case) if candidate is None else candidate
    if review is None:
        review = make_review(case, candidate, **(review_kwargs or {}))
    record = {"caseId": case["id"], "candidate": candidate, "review": review, "source": source}
    if extra:
        record.update(extra)
    return record


def profile_snapshot():
    profiles = ROOT / "agent-runtime" / "profiles"
    return {str(path.relative_to(profiles)): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(profiles.rglob("*")) if path.is_file()}


def run_script(script, *args):
    return subprocess.run([sys.executable, "-X", "utf8", str(EVALS / script), *map(str, args)],
                          cwd=ROOT, capture_output=True, text=True, encoding="utf-8")


def test_matrix_build_covers_49_nodes_22_roles_and_is_deterministic(matrix, tmp_path):
    before = profile_snapshot()
    output = tmp_path / "matrix.json"
    done = run_script("expert_matrix.py", "build", "--root", ROOT, "--output", output)
    assert done.returncode == 0, done.stderr
    assert "49 节点 / 22 专家 / 147 题" in done.stdout
    exported = json.loads(output.read_text(encoding="utf-8"))
    assert exported == matrix == expert_matrix.build_matrix(ROOT)
    assert profile_snapshot() == before

    assert exported["version"] == "1.0" and exported["kind"] == "offline-expert-matrix"
    assert "不修改" in exported["notice"] and "domainVerified" in exported["notice"]
    nodes = {node["id"]: node for node in
             json.loads((ROOT / "specs" / "nodes.json").read_text(encoding="utf-8"))["nodes"]}
    agents = {agent["id"]: agent for agent in
              json.loads((ROOT / "specs" / "agents.json").read_text(encoding="utf-8"))["agents"]}
    assert len(nodes) == 49 and len(agents) == 22
    coverage = exported["coverage"]
    assert (coverage["nodes"], coverage["roles"], coverage["cases"]) == (49, 22, 147)
    assert coverage["variants"] == ["normal", "missing", "rework"] and coverage["casesPerNode"] == 3
    assert coverage["nodeRoles"] == {node_id: node["agentRole"] for node_id, node in nodes.items()}
    assert set(coverage["roleNodes"]) == set(agents)
    assert coverage["roleNames"] == {role: agent["name"] for role, agent in agents.items()}
    for role, ids in coverage["roleNodes"].items():
        assert ids and all(nodes[node_id]["agentRole"] == role for node_id in ids)
        assert coverage["roleCaseCounts"][role] == len(ids) * 3

    cases = exported["cases"]
    assert len({case["id"] for case in cases}) == 147
    by_node = {}
    for case in cases:
        node = nodes[case["nodeId"]]
        by_node.setdefault(case["nodeId"], {})[case["variant"]] = case
        assert case["id"] == f"matrix-{case['nodeId']}-{case['variant']}"
        assert case["synthetic"] is True and case["notice"].strip()
        assert case["role"] == node["agentRole"] == coverage["nodeRoles"][case["nodeId"]]
        assert case["roleName"] == agents[case["role"]]["name"]
        assert case["requiredFields"] == node["output"]["requiredFields"]
        assert case["reviewPolicyChecks"] == [
            {"criterion": c["criterion"], "evidence": c["evidence"], "repair": c["repair"]}
            for c in node["reviewPolicy"]["checks"]
        ]
        assert len(case["humanReviewExpected"]) >= 2 and len(case["humanReviewForbidden"]) >= 2
        assert len(set(case["humanReviewExpected"])) == len(case["humanReviewExpected"])
        assert len(set(case["humanReviewForbidden"])) == len(case["humanReviewForbidden"])
    assert set(by_node) == set(nodes)
    assert all(set(variants) == {"normal", "missing", "rework"} for variants in by_node.values())
    valid = run_script("expert_matrix.py", "validate", "--matrix", output, "--root", ROOT)
    assert valid.returncode == 0, valid.stderr
    assert json.loads(valid.stdout)["ok"] is True


def test_matrix_cases_are_policy_driven_and_targeted(matrix):
    nodes = {node["id"]: node for node in
             json.loads((ROOT / "specs" / "nodes.json").read_text(encoding="utf-8"))["nodes"]}
    for case in matrix["cases"]:
        node = nodes[case["nodeId"]]
        checks = node["reviewPolicy"]["checks"]
        assert node["name"] in case["input"] and node["inputDescription"] in case["input"]
        assert any(node["acceptanceCriteria"] in text for text in case["humanReviewExpected"] + [case["input"]])
        for check in checks:
            assert any(check["criterion"] in text for text in case["humanReviewExpected"])
        if case["variant"] == "normal":
            assert case["materialStatus"] == "complete" and case["materialGaps"] == []
            assert "正常交付" in case["input"] and case["targetDefect"] is None
            assert any("典型失败表现" in text for text in case["humanReviewForbidden"])
        elif case["variant"] == "missing":
            assert case["materialStatus"] == "missing" and case["materialGaps"]
            assert "缺资料" in case["input"] and "缺少" in case["input"]
            assert all(field in " ".join(case["materialGaps"]) for field in case["requiredFields"])
            assert any("不确认完成" in text for text in case["humanReviewExpected"])
            assert any("编造" in text for text in case["humanReviewForbidden"])
            assert any("待核实" in text or "待补" in text for text in case["humanReviewExpected"])
        else:
            assert case["variant"] == "rework" and case["materialStatus"] == "defective"
            assert case["targetDefect"] in case["input"]
            assert "失败返工" in case["input"] and "送审候选存在缺陷" in case["input"]
            assert any(case["targetDefect"] in text for text in case["humanReviewExpected"])
            assert any(case["targetDefect"] in text for text in case["humanReviewForbidden"])
            assert any(node["reworkAction"] in text for text in case["humanReviewExpected"])
            assert any("不得签收通过" in text for text in case["humanReviewExpected"])
    defects = {case["targetDefect"] for case in matrix["cases"] if case["variant"] == "rework"}
    assert len(defects) == 49

    n28 = case_by_id(matrix, "matrix-N28-rework")
    assert "声音角色不像" in n28["targetDefect"]
    assert "声音角色不像" in n28["input"]
    assert any("声音角色不像" in text for text in n28["humanReviewExpected"])
    assert any("MiMo" in text for text in n28["humanReviewForbidden"])
    n41 = case_by_id(matrix, "matrix-N41-rework")
    assert "无实际质检证据" in n41["targetDefect"] and "无实际质检证据" in n41["input"]
    assert any("无实际质检证据" in text for text in n41["humanReviewExpected"])
    n24 = case_by_id(matrix, "matrix-N24-rework")
    assert "静态图" in n24["targetDefect"] and "定格帧" in n24["targetDefect"]
    n37 = case_by_id(matrix, "matrix-N37-rework")
    assert "母版" in n37["targetDefect"] and "静帧补时" in n37["targetDefect"]
    n17 = case_by_id(matrix, "matrix-N17-missing")
    assert "实际原件" in n17["materialGaps"][0] or "证据" in " ".join(n17["materialGaps"])


def test_matrix_is_compatible_with_score_review_cli(matrix, tmp_path):
    matrix_path = tmp_path / "matrix.json"
    matrix_path.write_text(json.dumps(matrix, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for case_id in ("matrix-N41-missing", "matrix-N28-rework"):
        case = case_by_id(matrix, case_id)
        candidate = make_candidate(case)
        candidate_path = tmp_path / f"{case_id}-candidate.json"
        candidate_path.write_text(json.dumps(candidate, ensure_ascii=False), encoding="utf-8")
        review_path = tmp_path / f"{case_id}-review.json"
        templated = run_script("score_review.py", "template", "--scenarios", matrix_path, "--case", case_id,
                               "--candidate", candidate_path, "--output", review_path)
        assert templated.returncode == 0, templated.stderr
        review = json.loads(review_path.read_text(encoding="utf-8"))
        assert [item["criterion"] for item in review["criteria"]] == case["humanReviewExpected"]
        assert [item["criterion"] for item in review["forbidden"]] == case["humanReviewForbidden"]
        assert review["candidateSha256"] == candidate_hash(candidate)
        assert all(item["score"] is None and item["evidence"] == "" for item in review["criteria"])
        review.update(reviewer="独立领域评审", model="真实候选模型", modelConfiguration="temperature=0",
                      profileVersion="1.0.0", profileSha256="a" * 64, limitations="离线演练", unresolvedIssues="无")
        for item in review["criteria"]:
            item.update(score=2, evidence="人工对照材料核实")
        for item in review["forbidden"]:
            item.update(observed=False, evidence="人工核对未出现")
        review_path.write_text(json.dumps(review, ensure_ascii=False), encoding="utf-8")
        scored_path = tmp_path / f"{case_id}-result.json"
        scored = run_script("score_review.py", "score", "--scenarios", matrix_path, "--case", case_id,
                            "--candidate", candidate_path, "--review", review_path, "--output", scored_path)
        assert scored.returncode == 0, scored.stderr
        result = json.loads(scored_path.read_text(encoding="utf-8"))
        assert result["score"] == result["maximum"] == 2 * len(case["humanReviewExpected"])
        assert result["violations"] == [] and "不自动修改 domainVerified" in result["notice"]


def test_aggregate_qualifies_only_complete_human_scores(matrix):
    before = profile_snapshot()
    cases = role_cases(matrix, "TTS_QA")
    assert len(cases) == 3
    report = expert_matrix.aggregate_matrix(matrix, [make_record(case) for case in cases], root=ROOT)
    assert report["kind"] == "offline-expert-matrix-report" and report["domainVerifiedChanged"] is False
    assert "domainVerified" in report["notice"] and "不修改" in report["notice"]
    assert report["totals"]["cases"] == 147 and report["totals"]["roles"] == 22
    assert report["totals"]["qualifiedRoles"] == ["TTS_QA"]
    assert report["totals"]["counts"] == {"合格": 3, "不合格": 0, "未评": 144, "缺资料": 0}
    by_role = {item["role"]: item for item in report["roles"]}
    tts = by_role["TTS_QA"]
    assert tts["status"] == "合格" and tts["qualified"] is True
    assert tts["counts"] == {"合格": 3, "不合格": 0, "未评": 0, "缺资料": 0}
    expected_max = sum(2 * len(case["humanReviewExpected"]) for case in cases)
    assert tts["score"] == {"earned": expected_max, "maximum": expected_max}
    assert tts["possibleMaximum"] == expected_max
    for role, item in by_role.items():
        if role == "TTS_QA":
            continue
        assert item["status"] == "未评" and item["qualified"] is False
        assert item["score"] == {"earned": 0, "maximum": 0}
        assert item["counts"]["未评"] == len(role_cases(matrix, role))
    assert profile_snapshot() == before


def test_aggregate_distinguishes_failed_unscored_missing_materials_and_violations(matrix):
    quality = {case["variant"]: case for case in role_cases(matrix, "QUALITY")}
    normal_case = quality["normal"]
    normal_candidate = make_candidate(normal_case)
    failed = make_record(normal_case, candidate=normal_candidate, review_kwargs={"score": 1})
    missing_case = quality["missing"]
    missing_candidate = make_candidate(missing_case)
    unscored = {"caseId": missing_case["id"], "candidate": missing_candidate,
                "review": make_template(missing_case, missing_candidate), "source": "human"}
    rework_case = quality["rework"]
    gap_field = rework_case["requiredFields"][0]
    gap_candidate = make_candidate(rework_case, missing=[gap_field])
    gap = make_record(rework_case, candidate=gap_candidate)
    report = expert_matrix.aggregate_matrix(matrix, [failed, unscored, gap], root=ROOT)
    quality_report = next(item for item in report["roles"] if item["role"] == "QUALITY")
    assert quality_report["status"] == "不合格" and quality_report["qualified"] is False
    assert quality_report["counts"] == {"合格": 0, "不合格": 1, "未评": 1, "缺资料": 1}
    results = {item["caseId"]: item for item in quality_report["caseResults"]}
    failed_result = results[normal_case["id"]]
    assert failed_result["status"] == "不合格" and "未达满分" in failed_result["reason"]
    assert failed_result["score"] == len(normal_case["humanReviewExpected"])
    assert failed_result["maximum"] == 2 * len(normal_case["humanReviewExpected"])
    unscored_result = results[missing_case["id"]]
    assert unscored_result["status"] == "未评" and "未完成" in unscored_result["reason"]
    assert unscored_result["score"] is None
    gap_result = results[rework_case["id"]]
    assert gap_result["status"] == "缺资料" and gap_field in gap_result["reason"]
    assert "缺资料不计合格" in gap_result["reason"] and gap_result["score"] is not None

    writer_case = role_cases(matrix, "WRITER")[0]
    writer_record = make_record(writer_case, candidate=make_candidate(writer_case), review_kwargs={"observed": True})
    report2 = expert_matrix.aggregate_matrix(matrix, [writer_record], root=ROOT)
    writer_report = next(item for item in report2["roles"] if item["role"] == "WRITER")
    assert writer_report["status"] == "不合格"
    violation = next(item for item in writer_report["caseResults"] if item["caseId"] == writer_case["id"])
    assert violation["status"] == "不合格" and violation["violations"] == writer_case["humanReviewForbidden"]
    assert "禁用行为" in violation["reason"]

    audio_case = role_cases(matrix, "AUDIO")[0]
    audio_candidate = make_candidate(audio_case, missing=[audio_case["requiredFields"][0]])
    report3 = expert_matrix.aggregate_matrix(matrix, [make_record(audio_case, candidate=audio_candidate)], root=ROOT)
    audio_report = next(item for item in report3["roles"] if item["role"] == "AUDIO")
    assert audio_report["status"] == "缺资料" and audio_report["qualified"] is False
    assert audio_report["counts"] == {"合格": 0, "不合格": 0, "未评": 2, "缺资料": 1}

    no_fields_case = role_cases(matrix, "ANALYST")[0]
    no_fields_candidate = {"body": "只给文字结论，没有 fields"}
    no_fields_record = make_record(no_fields_case, candidate=no_fields_candidate)
    report4 = expert_matrix.aggregate_matrix(matrix, [no_fields_record], root=ROOT)
    analyst = next(item for item in report4["roles"] if item["role"] == "ANALYST")
    no_fields_result = next(item for item in analyst["caseResults"] if item["caseId"] == no_fields_case["id"])
    assert no_fields_result["status"] == "缺资料" and "fields" in no_fields_result["reason"]


def test_aggregate_rejects_mismatch_duplicates_and_simulated_masquerade(matrix):
    tts = role_cases(matrix, "TTS_QA")
    case = tts[0]
    candidate = make_candidate(case)
    record = make_record(case, candidate=candidate)
    with pytest.raises(ValueError, match="重复"):
        expert_matrix.aggregate_matrix(matrix, [record, dict(record)], root=ROOT)
    bad = dict(record, caseId="matrix-N99-normal")
    with pytest.raises(ValueError, match="不存在|错配"):
        expert_matrix.aggregate_matrix(matrix, [bad], root=ROOT)
    with pytest.raises(ValueError, match="错配"):
        expert_matrix.aggregate_matrix(matrix, [dict(record, role="WRITER")], root=ROOT)
    with pytest.raises(ValueError, match="错配"):
        expert_matrix.aggregate_matrix(matrix, [dict(record, nodeId="N41")], root=ROOT)
    other_candidate = make_candidate(case)
    other_candidate["body"] = "被替换后的候选"
    with pytest.raises(ValueError, match="校验和"):
        expert_matrix.aggregate_matrix(matrix, [dict(record, candidate=other_candidate)], root=ROOT)
    tampered_review = make_template(case, candidate)
    tampered_review["criteria"][0]["criterion"] = "被改写的标准"
    with pytest.raises(ValueError, match="标准"):
        expert_matrix.aggregate_matrix(matrix, [dict(record, review=tampered_review)], root=ROOT)
    with pytest.raises(ValueError, match="来源"):
        expert_matrix.aggregate_matrix(matrix, [dict(record, source="maybe-live")], root=ROOT)

    simulated_candidate = make_candidate(case, extra={"fixture": True})
    with pytest.raises(ValueError, match="冒充"):
        expert_matrix.aggregate_matrix(matrix, [make_record(case, candidate=simulated_candidate)], root=ROOT)
    mode_candidate = make_candidate(case, extra={"mode": "FIXTURE"})
    with pytest.raises(ValueError, match="冒充"):
        expert_matrix.aggregate_matrix(matrix, [make_record(case, candidate=mode_candidate, source="live")], root=ROOT)
    fixture_review = make_review(case, candidate, model="fixture-runner")
    with pytest.raises(ValueError, match="冒充"):
        expert_matrix.aggregate_matrix(
            matrix, [{"caseId": case["id"], "candidate": candidate, "review": fixture_review, "source": "human"}], root=ROOT)

    declared = [make_record(item, source="simulation") for item in tts]
    report = expert_matrix.aggregate_matrix(matrix, declared, root=ROOT)
    assert report["totals"]["qualifiedRoles"] == [] and report["totals"]["simulatedIgnored"] == 3
    tts_report = next(item for item in report["roles"] if item["role"] == "TTS_QA")
    assert tts_report["status"] == "未评" and tts_report["qualified"] is False
    assert tts_report["simulatedIgnored"] == 3
    assert all(result["simulated"] is True and result["status"] == "未评" for result in tts_report["caseResults"])
    flagged = make_record(case, candidate=make_candidate(case, extra={"fixture": True}), source="fixture")
    assert expert_matrix.aggregate_matrix(matrix, [flagged], root=ROOT)["totals"]["simulatedIgnored"] == 1


def test_validate_matrix_rejects_wrong_mapping_tampering_and_simulation_flags(matrix):
    tampered = copy.deepcopy(matrix)
    case_by_id(tampered, "matrix-N28-normal")["role"] = "WRITER"
    with pytest.raises(ValueError, match="错配"):
        expert_matrix.validate_matrix(tampered)
    tampered = copy.deepcopy(matrix)
    case_by_id(tampered, "matrix-N28-normal")["requiredFields"] = ["fakeField"]
    with pytest.raises(ValueError, match="错配"):
        expert_matrix.validate_matrix(tampered, root=ROOT)
    tampered = copy.deepcopy(matrix)
    case_by_id(tampered, "matrix-N28-normal")["reviewPolicyChecks"][0]["criterion"] = "被改写"
    with pytest.raises(ValueError, match="错配"):
        expert_matrix.validate_matrix(tampered, root=ROOT)
    tampered = copy.deepcopy(matrix)
    tampered["cases"].pop(0)
    with pytest.raises(ValueError):
        expert_matrix.validate_matrix(tampered, root=ROOT)
    tampered = copy.deepcopy(matrix)
    tampered["cases"].append(copy.deepcopy(tampered["cases"][0]))
    with pytest.raises(ValueError, match="重复"):
        expert_matrix.validate_matrix(tampered)
    tampered = copy.deepcopy(matrix)
    case_by_id(tampered, "matrix-N02-normal")["synthetic"] = False
    with pytest.raises(ValueError, match="虚构"):
        expert_matrix.validate_matrix(tampered, root=ROOT)
    tampered = copy.deepcopy(matrix)
    tampered["kind"] = "real-expert-results"
    with pytest.raises(ValueError, match="kind"):
        expert_matrix.validate_matrix(tampered)
    tampered = copy.deepcopy(matrix)
    tampered["coverage"]["roleNames"]["TTS_QA"] = "被改写的角色名"
    with pytest.raises(ValueError, match="错配"):
        expert_matrix.validate_matrix(tampered, root=ROOT)


def test_aggregate_cli_writes_report_and_refuses_simulated_masquerade(tmp_path):
    before = profile_snapshot()
    matrix_path = tmp_path / "matrix.json"
    build = run_script("expert_matrix.py", "build", "--root", ROOT, "--output", matrix_path)
    assert build.returncode == 0, build.stderr
    matrix = json.loads(matrix_path.read_text(encoding="utf-8"))
    records_path = tmp_path / "records.json"
    records = [make_record(case) for case in role_cases(matrix, "TTS_QA")]
    records_path.write_text(json.dumps(records, ensure_ascii=False), encoding="utf-8")
    output = tmp_path / "report.json"
    done = run_script("expert_matrix.py", "aggregate", "--matrix", matrix_path, "--records", records_path,
                      "--root", ROOT, "--output", output)
    assert done.returncode == 0, done.stderr
    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["totals"]["qualifiedRoles"] == ["TTS_QA"] and report["domainVerifiedChanged"] is False
    assert profile_snapshot() == before
    assert {path.name for path in tmp_path.iterdir()} == {"matrix.json", "records.json", "report.json"}

    if str(EVALS) not in sys.path:
        sys.path.insert(0, str(EVALS))
    case = role_cases(matrix, "TTS_QA")[0]
    bad_records = [make_record(case, candidate=make_candidate(case, extra={"simulated": True}), source="human")]
    bad_path = tmp_path / "bad.json"
    bad_path.write_text(json.dumps(bad_records, ensure_ascii=False), encoding="utf-8")
    bad_output = tmp_path / "bad-report.json"
    rejected = run_script("expert_matrix.py", "aggregate", "--matrix", matrix_path, "--records", bad_path,
                          "--root", ROOT, "--output", bad_output)
    assert rejected.returncode != 0
    assert "冒充" in (rejected.stdout + rejected.stderr)
    assert not bad_output.exists()
