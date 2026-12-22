"""把误建为视频作品的配音试音项目迁移为独立配音项目（workspace_document.voiceProjects）。

默认只打印摘要（dry-run），不修改数据库；确认后加 --apply，在单个事务内加锁、
备份旧 payload 并通过乐观版本更新写回。只修改 workspace_document 一行 JSON，
不删除 media_file、creator_media_content、creator_dub_run、creator_dub_audio、
voice_character 或 voice_audio 中任何行。
"""
import argparse
import copy
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
BACKUP_DIR = ROOT / ".run" / "backups"
ID_PATTERN = re.compile(r"^[a-zA-Z0-9_-]{1,90}$")


class MigrationError(Exception):
    """迁移数据或数据库前提不满足。"""


def _now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _manifest_of(run):
    if not isinstance(run, dict):
        return None
    raw = run.get("manifest_json")
    if isinstance(raw, str):
        try:
            manifest = json.loads(raw)
        except ValueError:
            return None
    elif isinstance(run.get("manifest"), dict):
        manifest = run["manifest"]
    elif "status" in run or "lines" in run:
        manifest = run
    else:
        return None
    if not isinstance(manifest, dict):
        return None
    result = dict(manifest)
    if result.get("projectId") is None and isinstance(run.get("project_id"), str):
        result["projectId"] = run["project_id"]
    if result.get("id") is None and isinstance(run.get("id"), str) and "manifest_json" in run:
        result["id"] = run["id"]
    return result


def _run_timestamp(run):
    if not isinstance(run, dict):
        return ""
    for key in ("updated_at", "updatedAt"):
        value = run.get(key)
        if value:
            return str(value)
    manifest = _manifest_of(run) or {}
    for key in ("updatedAt", "updated_at"):
        value = manifest.get(key)
        if value:
            return str(value)
    return ""


def script_from_runs(runs, project_id):
    """从该作品最近的已完成配音清单还原“说话人：正文”多行文本；无记录时返回空串并给出警告。"""
    warnings = []
    if not runs:
        warnings.append("没有配音记录可还原项目台词，项目台词保留为空字符串")
        return "", warnings, None
    ordered = list(runs)
    if any(_run_timestamp(item) for item in ordered):
        ordered = sorted(ordered, key=_run_timestamp, reverse=True)
    for index, run in enumerate(ordered, 1):
        manifest = _manifest_of(run)
        if manifest is None:
            warnings.append(f"第 {index} 条配音记录 manifest 无法解析，已跳过")
            continue
        if manifest.get("projectId") not in (None, project_id):
            continue
        if manifest.get("status") != "done":
            continue
        lines = manifest.get("lines")
        if not isinstance(lines, list) or not lines:
            warnings.append(f"配音记录 {manifest.get('id', index)} 缺少可用台词，已跳过")
            continue
        rows = []
        invalid = False
        for line in lines:
            if not isinstance(line, dict):
                invalid = True
                break
            speaker = line.get("speaker")
            text = line.get("text")
            if not isinstance(speaker, str) or not speaker.strip() or not isinstance(text, str) or not text.strip():
                invalid = True
                break
            rows.append((speaker.strip(), text.strip()))
        if invalid or not rows:
            warnings.append(f"配音记录 {manifest.get('id', index)} 的台词格式无效，已跳过")
            continue
        script = "\n".join(f"{speaker}：{text}" for speaker, text in rows)
        return script, warnings, manifest.get("id")
    warnings.append("未找到可还原的已完成配音台词，项目台词保留为空字符串")
    return "", warnings, None


def _asset_take(asset):
    take = {
        "id": asset.get("id"),
        "name": asset.get("name", ""),
        "type": asset.get("type", ""),
        "size": asset.get("size", 0),
        "source": asset.get("source", ""),
        "fileRef": asset.get("fileRef", ""),
        "createdAt": asset.get("createdAt", ""),
    }
    if asset.get("sha256") is not None:
        take["sha256"] = asset["sha256"]
    return take


def takes_from_assets(assets, project_id):
    rows = []
    for index, asset in enumerate(assets):
        if not isinstance(asset, dict) or asset.get("projectId") != project_id:
            continue
        rows.append((str(asset.get("createdAt") or ""), index, _asset_take(asset)))
    rows.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in rows]


def dub_run_summaries(runs, project_id=None):
    summaries = []
    for index, run in enumerate(runs or []):
        manifest = _manifest_of(run) or {}
        if project_id is not None and manifest.get("projectId") not in (None, project_id):
            continue
        updated = run.get("updated_at") if isinstance(run, dict) else None
        lines = manifest.get("lines")
        summaries.append({
            "id": manifest.get("id") or (run.get("id") if isinstance(run, dict) else None),
            "projectId": manifest.get("projectId"),
            "status": manifest.get("status"),
            "message": manifest.get("message"),
            "completed": manifest.get("completed"),
            "lineCount": len(lines) if isinstance(lines, list) else 0,
            "updatedAt": str(updated) if updated is not None else None,
        })
    return summaries


def plan_migration(state, project_id, runs=None, migrated_at=None):
    """纯函数：返回迁移计划、新工作区副本与摘要；不修改输入对象，不访问数据库。"""
    if not isinstance(state, dict):
        raise MigrationError("工作区数据须为对象")
    if not isinstance(project_id, str) or not ID_PATTERN.fullmatch(project_id):
        raise MigrationError("作品 ID 无效")
    projects = state.get("projects")
    if not isinstance(projects, list):
        raise MigrationError("工作区缺少作品列表")
    voice_projects = state.get("voiceProjects")
    if voice_projects is None:
        voice_projects = []
    if not isinstance(voice_projects, list):
        raise MigrationError("voiceProjects 数据结构无效")
    project = next((item for item in projects if isinstance(item, dict) and item.get("id") == project_id), None)
    existing = next((item for item in voice_projects if isinstance(item, dict) and item.get("id") == project_id), None)
    runs = list(runs or [])
    if project is None:
        if existing is not None:
            takes = existing.get("takes") if isinstance(existing.get("takes"), list) else []
            summary = {
                "projectId": project_id,
                "title": existing.get("title", ""),
                "takesCount": len(takes),
                "assetIds": [take.get("id") for take in takes if isinstance(take, dict)],
                "dubRunCount": len(dub_run_summaries(runs, project_id)),
                "alreadyMigrated": True,
                "versionBefore": state.get("version"),
                "versionAfter": state.get("version"),
            }
            return {"changed": False, "idempotent": True, "state": copy.deepcopy(state),
                    "summary": summary, "warnings": []}
        raise MigrationError(f"未找到视频作品：{project_id}")
    if existing is not None:
        raise MigrationError(f"配音项目已存在同名 ID，拒绝覆盖：{project_id}")
    assets = state.get("assets")
    if assets is None:
        assets = []
    if not isinstance(assets, list):
        raise MigrationError("素材列表数据结构无效")
    timestamp = migrated_at or _now()
    script, warnings, source_run = script_from_runs(runs, project_id)
    takes = takes_from_assets(assets, project_id)
    cast_value = project.get("voiceCast")
    cast = copy.deepcopy(cast_value) if isinstance(cast_value, list) else []
    version_raw = state.get("version", 0)
    try:
        version_before = int(version_raw)
    except (TypeError, ValueError):
        version_before = 0
    version_after = version_before + 1
    new_project = {
        "id": project_id,
        "title": project.get("title", ""),
        "note": project.get("brief", ""),
        "script": script,
        "cast": cast,
        "takes": takes,
        "migratedFrom": project_id,
        "createdAt": project.get("createdAt") or timestamp,
        "updatedAt": timestamp,
    }
    old_assets = [copy.deepcopy(asset) for asset in assets
                  if isinstance(asset, dict) and asset.get("projectId") == project_id]
    new_state = copy.deepcopy(state)
    new_state["projects"] = [item for item in copy.deepcopy(projects)
                             if not (isinstance(item, dict) and item.get("id") == project_id)]
    new_state["assets"] = [item for item in copy.deepcopy(assets)
                           if not (isinstance(item, dict) and item.get("projectId") == project_id)]
    new_state["voiceProjects"] = [new_project] + copy.deepcopy(voice_projects)
    new_state["version"] = version_after
    matched_runs = dub_run_summaries(runs, project_id)
    summary = {
        "projectId": project_id,
        "title": new_project["title"],
        "note": new_project["note"],
        "takesCount": len(takes),
        "assetIds": [take.get("id") for take in takes],
        "dubRunCount": len(matched_runs),
        "doneDubRunCount": sum(1 for item in matched_runs if item.get("status") == "done"),
        "scriptLineCount": len(script.splitlines()) if script else 0,
        "scriptSourceRunId": source_run,
        "castCount": len(cast),
        "projectsBefore": len(projects),
        "projectsAfter": len(new_state["projects"]),
        "assetsRemoved": len(old_assets),
        "versionBefore": version_before,
        "versionAfter": version_after,
        "alreadyMigrated": False,
    }
    return {"changed": True, "idempotent": False, "state": new_state, "summary": summary, "warnings": warnings}


def migrate_workspace(state, project_id, runs=None, migrated_at=None):
    """纯函数入口：将给定工作区 dict 中的目标视频作品迁为配音项目，返回新 dict。"""
    return plan_migration(state, project_id, runs=runs, migrated_at=migrated_at)["state"]


migrate_voice_project = migrate_workspace
migrate_state = migrate_workspace
migrate = migrate_workspace


def _load_voice_config():
    runtime = str(ROOT / "agent-runtime")
    if runtime not in sys.path:
        sys.path.insert(0, runtime)
    try:
        from app.local_voice_config import load
        load(include_mimo=False)
    except Exception:
        raise MigrationError("读取本机数据库配置失败，请检查 model.local 与 Windows 凭据管理器") from None


def connect_database():
    _load_voice_config()
    try:
        from app import voice_database
        return voice_database.connect()
    except Exception:
        raise MigrationError("连接远端工作区数据库失败，请检查本机数据库配置与网络") from None


def write_backup(backup_dir, project_id, timestamp, old_state, old_project, old_assets, runs):
    folder = Path(backup_dir) if backup_dir else BACKUP_DIR
    folder.mkdir(parents=True, exist_ok=True)
    safe_id = re.sub(r"[^A-Za-z0-9_-]", "_", project_id)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    path = folder / f"voice-project-migration-{safe_id}-{stamp}.json"
    payload = {
        "projectId": project_id,
        "createdAt": timestamp,
        "oldPayload": old_state,
        "oldProject": old_project,
        "oldAssets": old_assets,
        "dubRunSummary": dub_run_summaries(runs, project_id),
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return path


def run_migration(project_id, apply=False, connect_fn=None, migrated_at=None, backup_dir=None, out=print):
    """执行一次 dry-run 或 apply；connect_fn 可注入隔离测试用假数据库连接。"""
    if not isinstance(project_id, str) or not ID_PATTERN.fullmatch(project_id):
        raise MigrationError("作品 ID 无效")
    db = connect_fn() if connect_fn is not None else connect_database()
    try:
        with db.cursor() as cur:
            cur.execute("SELECT payload, revision FROM workspace_document WHERE id='local' FOR UPDATE")
            row = cur.fetchone()
            if not row:
                raise MigrationError("工作区文档不存在")
            if isinstance(row, dict):
                raw_payload, old_revision = row.get("payload"), row.get("revision")
            else:
                raw_payload, old_revision = row[0], row[1]
            old_revision = int(old_revision)
            try:
                old_state = json.loads(raw_payload)
            except (TypeError, ValueError):
                raise MigrationError("工作区 payload 不是有效 JSON") from None
            if not isinstance(old_state, dict):
                raise MigrationError("工作区 payload 须为 JSON 对象")
            cur.execute("SELECT id, project_id, manifest_json, updated_at FROM creator_dub_run "
                        "WHERE project_id=%s ORDER BY updated_at DESC, id DESC", (project_id,))
            rows = cur.fetchall() or []
            runs = []
            for item in rows:
                if isinstance(item, dict):
                    runs.append(item)
                else:
                    runs.append({"id": item[0], "project_id": item[1], "manifest_json": item[2],
                                 "updated_at": item[3]})
            timestamp = migrated_at or _now()
            plan = plan_migration(old_state, project_id, runs=runs, migrated_at=timestamp)
            if plan["idempotent"]:
                try:
                    db.rollback()
                except Exception:
                    pass
                out(f"作品 {project_id} 已迁移为配音项目（{plan['summary'].get('title', '')}），无需重复执行。")
                return plan
            summary = plan["summary"]
            if not apply:
                try:
                    db.rollback()
                except Exception:
                    pass
                out(f"将迁移视频作品：{summary['title']}（{project_id}）")
                out(f"试音素材：{summary['takesCount']} 条；配音 run：{summary['dubRunCount']} 条"
                    f"（已完成 {summary['doneDubRunCount']} 条）；还原台词 {summary['scriptLineCount']} 句")
                for warning in plan["warnings"]:
                    out("警告：" + warning)
                out("dry-run：未修改数据库；确认后使用 --apply 执行。")
                return plan
            old_project = next((item for item in old_state.get("projects", [])
                                if isinstance(item, dict) and item.get("id") == project_id), None)
            old_assets = [asset for asset in old_state.get("assets", [])
                          if isinstance(asset, dict) and asset.get("projectId") == project_id]
            backup_path = write_backup(backup_dir, project_id, timestamp, old_state, old_project, old_assets, runs)
            new_state = plan["state"]
            # 工作区 JSON 内的 version 与数据库 revision 保持同一语义。
            new_state["version"] = old_revision + 1
            new_payload = json.dumps(new_state, ensure_ascii=False)
            cur.execute("UPDATE workspace_document SET payload=%s, revision=revision+1, "
                        "updated_at=CURRENT_TIMESTAMP WHERE id='local' AND revision=%s",
                        (new_payload, old_revision))
            if cur.rowcount != 1:
                db.rollback()
                raise MigrationError("更新工作区文档失败（版本冲突），已回滚")
            db.commit()
            out(f"已迁移视频作品 {summary['title']}（{project_id}）为配音项目："
                f"试音素材 {summary['takesCount']} 条，配音 run {summary['dubRunCount']} 条。")
            for warning in plan["warnings"]:
                out("警告：" + warning)
            out(f"备份文件：{backup_path}")
            return plan
    except Exception:
        try:
            db.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            db.close()
        except Exception:
            pass


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-id", required=True, help="要迁移的视频作品 ID；迁移后配音项目沿用该 ID")
    parser.add_argument("--apply", action="store_true", help="实际写回远端工作区；默认仅 dry-run")
    args = parser.parse_args(argv)
    try:
        run_migration(args.project_id, apply=args.apply)
    except MigrationError as exc:
        print(f"失败：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
