import copy
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("migrate_voice_test_project", ROOT / "scripts" / "migrate_voice_test_project.py")
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)

TARGET = "proj_wukong_1797609472743"
NOW = "2026-12-20T01:02:03Z"


def target_assets():
    return [
        {
            "id": "asset_take_3", "name": "失败配音.wav", "type": "audio/wav", "size": 30,
            "source": "MiMo 配音 run_failed/001.wav", "fileRef": "/api/v1/files/file_3",
            "projectId": TARGET, "sha256": "c" * 64, "createdAt": "2026-12-18T16:03:00Z",
        },
        {
            "id": "asset_take_1", "name": "完成配音一.wav", "type": "audio/wav", "size": 10,
            "source": "MiMo 配音 run_done/001.wav", "fileRef": "/api/v1/files/file_1",
            "projectId": TARGET, "sha256": "a" * 64, "createdAt": "2026-12-18T16:01:00Z",
        },
        {
            "id": "asset_take_5", "name": "原创声线样本.wav", "type": "audio/wav", "size": 50,
            "source": "原创声线样本", "fileRef": "/api/v1/files/file_5",
            "projectId": TARGET, "createdAt": "2026-12-18T16:05:00Z",
        },
        {
            "id": "asset_take_2", "name": "完成配音二.wav", "type": "audio/wav", "size": 20,
            "source": "MiMo 配音 run_done/002.wav", "fileRef": "/api/v1/files/file_2",
            "projectId": TARGET, "sha256": "b" * 64, "createdAt": "2026-12-18T16:02:00Z",
        },
        {
            "id": "asset_take_4", "name": "原剧参考片段.wav", "type": "audio/wav", "size": 40,
            "source": "原剧参考片段", "fileRef": "/api/v1/files/file_4",
            "projectId": TARGET, "sha256": "d" * 64, "createdAt": "2026-12-18T16:04:00Z",
        },
        {
            "id": "asset_other", "name": "其他作品.mp4", "type": "video/mp4", "size": 99,
            "source": "人工上传", "fileRef": "/api/v1/files/file_other",
            "projectId": "other_project", "sha256": "e" * 64, "createdAt": "2026-12-18T17:00:00Z",
        },
        {
            "id": "asset_free", "name": "未关联.png", "type": "image/png", "size": 5,
            "source": "人工上传", "fileRef": "/api/v1/files/file_free",
            "projectId": "", "createdAt": "2026-12-18T18:00:00Z",
        },
    ]


def workspace_state():
    return {
        "version": 7,
        "projects": [
            {
                "id": TARGET,
                "title": "花果山 · 孙悟空试音",
                "brief": "试音用途",
                "sample": False,
                "status": "ACTIVE",
                "createdAt": "2026-12-18T16:00:58Z",
                "voiceCast": [
                    {"speaker": "孙悟空", "roleId": "origin86_1797613519095", "name": "孙悟空", "version": "1.0.0"},
                    {"speaker": "旁白", "roleId": "narrator_one", "name": "古诗旁白", "version": "1.0.0"},
                ],
                "nodes": {"N28": {"status": "NOT_STARTED"}},
            },
            {"id": "other_project", "title": "保留的视频作品", "brief": "不要动", "createdAt": "2026-12-17T00:00:00Z", "nodes": {}},
        ],
        "assets": target_assets(),
        "models": [],
        "tasks": [],
        "ideas": [],
        "ledger": [],
    }


def run_rows():
    return [
        {
            "id": "run_done",
            "project_id": TARGET,
            "updated_at": "2026-12-18T16:10:00Z",
            "manifest_json": json.dumps({
                "id": "run_done", "projectId": TARGET, "status": "done",
                "lines": [
                    {"speaker": "孙悟空", "text": "师父。", "audio": "001.wav", "sha256": "1" * 64},
                    {"speaker": "旁白", "text": "夜色渐深。", "audio": "002.wav", "sha256": "2" * 64},
                ],
                "audio": "combined.wav", "completed": 2, "message": "配音已生成",
            }, ensure_ascii=False),
        },
        {
            "id": "run_old_done",
            "project_id": TARGET,
            "updated_at": "2026-12-18T16:05:00Z",
            "manifest_json": json.dumps({
                "id": "run_old_done", "projectId": TARGET, "status": "done",
                "lines": [{"speaker": "旧说话人", "text": "旧台词"}],
            }, ensure_ascii=False),
        },
        {
            "id": "run_failed",
            "project_id": TARGET,
            "updated_at": "2026-12-18T16:08:00Z",
            "manifest_json": json.dumps({
                "id": "run_failed", "projectId": TARGET, "status": "failed", "message": "第 2 段失败",
                "lines": [{"speaker": "孙悟空", "text": "师父。"}],
            }, ensure_ascii=False),
        },
    ]


class FakeCursor:
    def __init__(self, db):
        self.db = db
        self.rowcount = 0

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=None):
        normalized = " ".join(sql.split())
        self.db.executed.append((normalized, params))
        if normalized.startswith("SELECT payload, revision FROM workspace_document"):
            self.db.result = ("one", {"payload": self.db.payload, "revision": self.db.revision})
        elif normalized.startswith("SELECT id, project_id, manifest_json, updated_at FROM creator_dub_run"):
            self.db.result = ("all", list(self.db.run_rows))
        elif normalized.startswith("UPDATE workspace_document"):
            self.db.update_params = params
            self.rowcount = self.db.update_rowcount
            self.db.result = ("one", None)
        else:
            self.db.unknown.append(normalized)
            self.rowcount = 0
            self.db.result = ("one", None)

    def fetchone(self):
        kind, value = self.db.result
        if kind == "one":
            return value
        return value[0] if value else None

    def fetchall(self):
        kind, value = self.db.result
        return list(value) if isinstance(value, list) else []


class FakeDb:
    def __init__(self, state, revision=7, runs=None, update_rowcount=1):
        self.payload = json.dumps(state, ensure_ascii=False)
        self.revision = revision
        self.run_rows = list(runs or [])
        self.update_rowcount = update_rowcount
        self.executed = []
        self.unknown = []
        self.update_params = None
        self.committed = 0
        self.rollbacks = 0
        self.closed = 0
        self.result = None

    def cursor(self):
        return FakeCursor(self)

    def commit(self):
        self.committed += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        self.closed += 1


def test_pure_migration_moves_target_project_and_assets_without_mutating_input():
    state = workspace_state()
    before = copy.deepcopy(state)
    new_state = migration.migrate_workspace(state, TARGET, runs=run_rows(), migrated_at=NOW)
    assert state == before, "纯函数不能修改输入工作区"
    assert [item["id"] for item in new_state["projects"]] == ["other_project"]
    assert [item["id"] for item in new_state["assets"]] == ["asset_other", "asset_free"]
    assert new_state["version"] == 8
    assert len(new_state["voiceProjects"]) == 1
    project = new_state["voiceProjects"][0]
    assert project["id"] == TARGET
    assert project["title"] == "花果山 · 孙悟空试音"
    assert project["note"] == "试音用途"
    assert project["script"] == "孙悟空：师父。\n旁白：夜色渐深。"
    assert project["cast"] == before["projects"][0]["voiceCast"]
    assert project["migratedFrom"] == TARGET
    assert project["createdAt"] == "2026-12-18T16:00:58Z"
    assert project["updatedAt"] == NOW
    takes = project["takes"]
    assert [take["id"] for take in takes] == ["asset_take_1", "asset_take_2", "asset_take_3", "asset_take_4", "asset_take_5"]
    assert takes[0] == {
        "id": "asset_take_1", "name": "完成配音一.wav", "type": "audio/wav", "size": 10,
        "source": "MiMo 配音 run_done/001.wav", "fileRef": "/api/v1/files/file_1",
        "createdAt": "2026-12-18T16:01:00Z", "sha256": "a" * 64,
    }
    assert takes[-1]["name"] == "原创声线样本.wav"
    # 其他字段（模型、任务、账目等）保持原样。
    for key in ("models", "tasks", "ideas", "ledger"):
        assert new_state[key] == state[key]


def test_migration_is_idempotent_and_rejects_conflicts_or_missing_targets():
    state = workspace_state()
    migrated = migration.migrate_workspace(state, TARGET, runs=run_rows(), migrated_at=NOW)
    again = migration.migrate_workspace(migrated, TARGET, runs=run_rows(), migrated_at="2026-12-21T00:00:00Z")
    assert again == migrated
    plan = migration.plan_migration(migrated, TARGET, runs=run_rows(), migrated_at="2026-12-21T00:00:00Z")
    assert plan["changed"] is False and plan["idempotent"] is True
    assert plan["summary"]["alreadyMigrated"] is True
    with pytest.raises(migration.MigrationError, match="未找到视频作品"):
        migration.migrate_workspace(state, "missing_project", runs=run_rows(), migrated_at=NOW)
    both = copy.deepcopy(state)
    both["voiceProjects"] = [{"id": TARGET, "title": "已存在"}]
    with pytest.raises(migration.MigrationError, match="拒绝覆盖"):
        migration.migrate_workspace(both, TARGET, runs=run_rows(), migrated_at=NOW)


def test_missing_or_failed_runs_leave_script_empty_with_warning_and_default_cast():
    state = workspace_state()
    target = state["projects"][0]
    target.pop("voiceCast")
    failed_runs = [run_rows()[2], {"id": "bad", "project_id": TARGET, "manifest_json": "not-json"}]
    plan = migration.plan_migration(state, TARGET, runs=failed_runs, migrated_at=NOW)
    project = plan["state"]["voiceProjects"][0]
    assert project["script"] == ""
    assert project["cast"] == []
    assert project["takes"] and len(project["takes"]) == 5
    assert plan["warnings"]
    assert any("未找到可还原" in item for item in plan["warnings"])
    # 其他作品的 run 不参与还原。
    other_run = {
        "id": "run_other", "project_id": "other_project",
        "manifest_json": json.dumps({"id": "run_other", "projectId": "other_project", "status": "done",
                                     "lines": [{"speaker": "甲", "text": "乙"}]}, ensure_ascii=False),
    }
    plan_other = migration.plan_migration(state, TARGET, runs=[other_run], migrated_at=NOW)
    assert plan_other["state"]["voiceProjects"][0]["script"] == ""
    assert plan_other["summary"]["dubRunCount"] == 0


def test_cli_dry_run_reads_locked_workspace_and_never_writes_or_backs_up(tmp_path):
    state = workspace_state()
    db = FakeDb(state, revision=12, runs=run_rows())
    outputs = []
    plan = migration.run_migration(TARGET, apply=False, connect_fn=lambda: db, migrated_at=NOW,
                                   backup_dir=tmp_path / "backups", out=outputs.append)
    assert plan["changed"] is True and plan["idempotent"] is False
    assert db.update_params is None
    assert db.committed == 0
    assert db.rollbacks >= 1
    assert db.closed == 1
    assert not db.unknown
    sqls = [sql for sql, _ in db.executed]
    assert any("SELECT payload, revision FROM workspace_document WHERE id='local' FOR UPDATE" in sql for sql in sqls)
    assert any("FROM creator_dub_run WHERE project_id=%s" in sql for sql in sqls)
    assert not any(sql.startswith("UPDATE") for sql in sqls)
    text = "\n".join(outputs)
    assert "花果山 · 孙悟空试音" in text
    assert "试音素材：5 条" in text
    assert "配音 run：3 条" in text
    assert "dry-run" in text
    assert not (tmp_path / "backups").exists() or not list((tmp_path / "backups").iterdir())


def test_cli_apply_backs_up_old_data_updates_version_and_is_idempotent(tmp_path):
    state = workspace_state()
    db = FakeDb(state, revision=12, runs=run_rows())
    outputs = []
    backup_dir = tmp_path / "backups"
    plan = migration.run_migration(TARGET, apply=True, connect_fn=lambda: db, migrated_at=NOW,
                                   backup_dir=backup_dir, out=outputs.append)
    assert plan["changed"] is True
    assert db.committed == 1
    assert db.closed == 1
    assert db.update_params is not None
    update_sql, update_params = next((sql, params) for sql, params in db.executed if sql.startswith("UPDATE"))
    assert "revision=revision+1" in update_sql and "WHERE id='local' AND revision=%s" in update_sql
    assert update_params[1] == 12
    new_state = json.loads(update_params[0])
    assert new_state["version"] == 13
    assert "proj_wukong_1797609472743" not in [item["id"] for item in new_state["projects"]]
    assert len(new_state["voiceProjects"]) == 1
    assert [take["id"] for take in new_state["voiceProjects"][0]["takes"]] == [
        "asset_take_1", "asset_take_2", "asset_take_3", "asset_take_4", "asset_take_5"]
    assert [item["id"] for item in new_state["assets"]] == ["asset_other", "asset_free"]

    backups = list(backup_dir.glob(f"voice-project-migration-{TARGET}-*.json"))
    assert len(backups) == 1
    backup = json.loads(backups[0].read_text(encoding="utf-8"))
    assert backup["projectId"] == TARGET
    assert backup["oldPayload"] == state
    assert backup["oldProject"] == state["projects"][0]
    assert len(backup["oldAssets"]) == 5
    assert len(backup["dubRunSummary"]) == 3
    assert backup["dubRunSummary"][0]["id"] == "run_done"
    assert all("sha256" not in item and "content" not in item for item in backup["dubRunSummary"])
    # 不得触碰其他业务表或删除任何数据。
    all_sql = " ".join(sql for sql, _ in db.executed).upper()
    for forbidden in ("DELETE", "DROP", "TRUNCATE", "ALTER", "CREATOR_DUB_AUDIO", "CREATOR_DUB_RUN SET",
                      "VOICE_CHARACTER", "VOICE_AUDIO", "MEDIA_FILE", "CREATOR_MEDIA_CONTENT"):
        assert forbidden not in all_sql
    assert "已迁移视频作品" in "\n".join(outputs)
    assert "备份文件：" in "\n".join(outputs)

    # 二次执行幂等：作品不在 projects 且配音项目已存在时直接退出，不写库也不新增备份。
    db2 = FakeDb(new_state, revision=13, runs=[])
    outputs2 = []
    again = migration.run_migration(TARGET, apply=True, connect_fn=lambda: db2, migrated_at="2026-12-21T00:00:00Z",
                                    backup_dir=backup_dir, out=outputs2.append)
    assert again["idempotent"] is True
    assert db2.update_params is None
    assert db2.committed == 0
    assert len(list(backup_dir.glob("voice-project-migration-*.json"))) == 1
    assert "无需重复执行" in "\n".join(outputs2)


def test_cli_apply_rolls_back_when_workspace_revision_cas_fails(tmp_path):
    state = workspace_state()
    db = FakeDb(state, revision=12, runs=run_rows(), update_rowcount=0)
    with pytest.raises(migration.MigrationError, match="版本冲突"):
        migration.run_migration(TARGET, apply=True, connect_fn=lambda: db, migrated_at=NOW,
                                backup_dir=tmp_path / "backups", out=lambda _: None)
    assert db.committed == 0
    assert db.rollbacks >= 1
    assert db.closed == 1


def test_cli_arguments_require_project_id_and_default_to_dry_run(monkeypatch):
    calls = []
    monkeypatch.setattr(migration, "run_migration", lambda project_id, apply=False: calls.append((project_id, apply)))
    with pytest.raises(SystemExit):
        migration.main([])
    assert migration.main(["--project-id", "vp_demo"]) == 0
    assert migration.main(["--project-id", "vp_demo", "--apply"]) == 0
    assert calls == [("vp_demo", False), ("vp_demo", True)]
