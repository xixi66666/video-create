"""本机声音角色库与异步采集任务。"""
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import HTTPException
from . import character_sources, commons_portraits, local_voice_config, voice_database, voice_dubbing

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = Path(os.getenv("VOICELIB_HOME") or ROOT / ".voice-data").expanduser().resolve()
JOBS = {}
LOCK = threading.Lock()
POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voice-console")
ROLE_PATTERN = re.compile(r"^[a-z][a-z0-9_]{2,31}$")


def role_path(role_id):
    if not isinstance(role_id, str) or not ROLE_PATTERN.fullmatch(role_id):
        raise HTTPException(400, "角色 ID 须为 3–32 位小写字母、数字或下划线")
    path = LIBRARY / role_id
    if path.resolve().parent != LIBRARY:
        raise HTTPException(400, "角色路径无效")
    return path


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(404, "角色数据不存在或无法读取") from None


def _local_samples(role):
    folder = role / "samples"
    if not folder.is_dir():
        return []
    items = []
    for path in folder.glob("*.wav"):
        if not path.is_file():
            continue
        created = None
        stamp = 0
        try:
            info = path.stat()
            stamp = info.st_mtime_ns
            created = datetime.fromtimestamp(info.st_mtime).isoformat()
        except (OSError, OverflowError, ValueError):
            pass
        sample = {"file": path.name}
        if created is not None:
            sample["createdAt"] = created
        items.append((created is not None, stamp, path.name, sample))
    items.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return [item[3] for item in items]


def roles():
    if voice_database.enabled():
        return voice_database.list_roles()
    if not LIBRARY.exists():
        return []
    items = []
    for path in sorted(LIBRARY.iterdir()):
        if not path.is_dir() or not ROLE_PATTERN.fullmatch(path.name):
            continue
        try:
            manifest = read_json(path / "manifest.json")
            if manifest.get("character_id") != path.name:
                continue
            card = read_json(path / "character.json") if (path / "character.json").is_file() else None
            items.append({"id": path.name, "name": card.get("name", path.name) if card else manifest.get("name", path.name),
                          "version": card.get("version") if card else None, "selected": card.get("candidate") if card else None,
                          "clips": manifest.get("clips", []),
                          "samples": _local_samples(path)})
        except HTTPException:
            continue
    return items


def audio(role_id, kind, name):
    role = role_path(role_id)
    if voice_database.enabled():
        with voice_database.connect() as db:
            row = voice_database.get_record(db, role_id)
            manifest = voice_database.parse_manifest(row)
            if kind == "sample":
                if not isinstance(name, str) or Path(name).name != name or not name.lower().endswith(".wav"):
                    raise HTTPException(400, "音频名称无效")
                filename = name
            else:
                if kind not in {"original", "vocals"} or not isinstance(name, int) or not 1 <= name <= len(manifest.get("clips", [])):
                    raise HTTPException(400, "候选编号无效")
                filename = f"{name:02}-{kind}.wav"
                if manifest["clips"][name - 1].get(kind) != filename:
                    raise HTTPException(400, "候选文件记录无效")
            content = voice_database.get_audio(db, role_id, filename)
        return {"audioBase64": base64.b64encode(content).decode("ascii")}
    manifest = read_json(role / "manifest.json")
    if kind == "sample":
        if not isinstance(name, str) or Path(name).name != name or not name.lower().endswith(".wav"):
            raise HTTPException(400, "音频名称无效")
        path = role / "samples" / name
    else:
        if kind not in {"original", "vocals"} or not isinstance(name, int) or not 1 <= name <= len(manifest.get("clips", [])):
            raise HTTPException(400, "候选编号无效")
        filename = manifest["clips"][name - 1].get(kind)
        if filename != f"{name:02}-{kind}.wav":
            raise HTTPException(400, "候选文件记录无效")
        path = role / filename
    if not path.is_file() or not path.resolve().is_relative_to(role.resolve()):
        raise HTTPException(404, "音频文件不存在")
    if path.stat().st_size > 12 * 1024 * 1024:
        raise HTTPException(413, "音频过大，请使用本地文件播放")
    return {"audioBase64": base64.b64encode(path.read_bytes()).decode("ascii")}


def python_command():
    configured = os.getenv("VOICELIB_PYTHON")
    if configured:
        return configured
    python = ROOT / ".venv-voice" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    return str(python) if python.is_file() else sys.executable


def parse_blocked_voice_pairs(data):
    if "blockedVoicePairs" not in data:
        return set()
    raw = data.get("blockedVoicePairs")
    if not isinstance(raw, list) or len(raw) > 1000:
        raise HTTPException(400, "禁用声音名单（blockedVoicePairs）格式无效，须为 {roleId, version} 对象数组")
    pairs = set()
    for item in raw:
        if not isinstance(item, dict) or set(item) != {"roleId", "version"}:
            raise HTTPException(400, "禁用声音名单（blockedVoicePairs）格式无效，须为 {roleId, version} 对象数组")
        role_id, version = item.get("roleId"), item.get("version")
        if (not isinstance(role_id, str) or not role_id or len(role_id) > 64
                or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in role_id)
                or not isinstance(version, str) or not version or len(version) > 100
                or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in version)):
            raise HTTPException(400, "禁用声音名单（blockedVoicePairs）格式无效，须为 {roleId, version} 对象数组")
        pairs.add((role_id, version))
    return pairs


def voice_pair_blocked(role_id, version, blocked_pairs):
    return isinstance(role_id, str) and isinstance(version, str) and (role_id, version) in (blocked_pairs or set())


def _child_env(library, args):
    env = dict(os.environ, VOICELIB_HOME=str(library), PYTHONIOENCODING="utf-8")
    for key in ("CREATOR_VOICE_DB_HOST", "CREATOR_VOICE_DB_PORT", "CREATOR_VOICE_DB_USER",
                "CREATOR_VOICE_DB_PASSWORD", "CREATOR_VOICE_DB_NAME", "CREATOR_RUNTIME_TOKEN"):
        env.pop(key, None)
    keep_mimo = args[0] == "speak"
    for key in list(env):
        upper = key.upper()
        if ("API_KEY" in upper or "APIKEY" in upper or "SECRET" in upper or "TOKEN" in upper
                or "PASSWORD" in upper or "PASSWD" in upper or "ACCESS_KEY" in upper
                or upper.endswith("_KEY")):
            if keep_mimo and upper == "MIMO_API_KEY":
                continue
            env.pop(key, None)
    return env


def start_job(role_id, args, upload=None, download=None, require_remote=False, provenance=None,
              blocked_voice_pairs=None):
    role_path(role_id)
    with LOCK:
        if any(j["status"] in ("queued", "running") for j in JOBS.values()):
            raise HTTPException(409, "已有配音任务正在处理，请等待完成")
        job_id = uuid.uuid4().hex
        JOBS[job_id] = {"id": job_id, "role": role_id, "status": "queued", "message": "等待处理"}

    def run():
        JOBS[job_id].update(status="running", message="正在处理，请稍候")
        try:
            speak = args[0] == "speak"
            remote = voice_database.enabled()
            if require_remote and not remote:
                raise ValueError("未配置远端声音数据库，无法保存角色")
            if remote and args[0] == "select":
                voice_database.select(role_id, int(args[2]), args[4])
                JOBS[job_id].update(status="done", message="处理完成")
                return
            LIBRARY.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=LIBRARY) as tmp:
                temporary_library = Path(tmp) / "library"
                temporary_library.mkdir()
                cmd = [python_command(), str(ROOT / "voicelib" / "voice.py"), *args]
                if remote and speak:
                    role = voice_database.materialize(role_id, temporary_library)
                    output = role / "samples" / (uuid.uuid4().hex + ".wav")
                    cmd[cmd.index("--out") + 1] = str(output)
                payload = download() if download is not None else upload
                if payload is not None:
                    source = Path(tmp) / "upload.media"
                    source.write_bytes(payload)
                    cmd = [str(source) if arg == "__UPLOAD__" else arg for arg in cmd]
                if provenance is not None and (not isinstance(payload, (bytes, bytearray)) or not payload):
                    raise ValueError("缺少授权素材原件，无法保存来源记录")
                if speak and blocked_voice_pairs:
                    card_path = (role / "character.json") if remote else (LIBRARY / role_id / "character.json")
                    try:
                        card = json.loads(card_path.read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        raise ValueError("角色参考音频不存在或数据无效") from None
                    if not isinstance(card, dict) or voice_pair_blocked(role_id, card.get("version"), blocked_voice_pairs):
                        raise ValueError("该声音角色版本已被禁用或授权已撤销，请重新选角")
                env = _child_env(temporary_library if remote else LIBRARY, args)
                result = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                                        errors="replace", timeout=7200, env=env)
                if result.returncode:
                    if speak:
                        raise ValueError("试听生成失败，请检查本机配音环境和 MiMo 配置后重试")
                    message = (result.stderr or result.stdout).strip().splitlines()
                    raise ValueError(message[-1][:350] if message else "任务失败，请检查本机配音环境")
                if remote and args[0] == "extract":
                    if provenance is not None:
                        character_sources.apply_manifest_provenance(temporary_library / role_id, provenance, payload)
                        try:
                            voice_database.import_role(temporary_library / role_id)
                        except HTTPException as exc:
                            detail = exc.detail if isinstance(exc.detail, str) else "声音角色入库失败，请检查远端数据库后重试"
                            raise ValueError(detail[:350]) from None
                        except Exception:
                            raise ValueError("声音角色入库失败，请检查远端数据库后重试") from None
                    else:
                        voice_database.import_role(temporary_library / role_id)
                if remote and speak:
                    try:
                        voice_database.save_sample(role_id, output.name, output.read_bytes())
                    except Exception:
                        raise ValueError("试听保存失败，请检查远端声音数据库后重试") from None
                if speak:
                    sample_file = Path(cmd[cmd.index("--out") + 1]).name
                    JOBS[job_id].update(status="done", message="处理完成", sampleFile=sample_file)
                else:
                    JOBS[job_id].update(status="done", message="处理完成")
        except Exception as exc:
            if args[0] == "speak" and not isinstance(exc, (HTTPException, ValueError)):
                message = "试听生成失败，请检查本机配音环境后重试"
            else:
                message = str(exc)[:350]
            JOBS[job_id].pop("sampleFile", None)
            JOBS[job_id].update(status="failed", message=message)
    POOL.submit(run)
    return JOBS[job_id]


def character_extract(data):
    role_id = data.get("role", "")
    role_path(role_id)
    rights_note = character_sources.validate_authorization(data.get("rightsNote"), data.get("voiceAllowed"))
    start, seconds = character_sources.validate_extract_times(data)
    if not voice_database.enabled():
        raise HTTPException(503, "未配置远端声音数据库，素材库角色必须保存到数据库")
    if any(item["id"] == role_id for item in roles()):
        raise HTTPException(409, "角色 ID 已存在，请更换")
    source = data.get("source", "")
    character_sources.check_extract_source(source)
    provenance = character_sources.build_provenance(source, rights_note)
    args = ["extract", role_id, "__UPLOAD__"]
    if start is not None:
        args += ["--start", str(start)]
    if seconds is not None:
        args += ["--seconds", str(seconds)]
    if data.get("clean"):
        args.append("--clean")
    return start_job(role_id, args, download=lambda: character_sources.download_media(source),
                     require_remote=True, provenance=provenance)


def character_search(data):
    provider = data.get("provider")
    if provider is None:
        try:
            return character_sources.search_characters(data.get("query"), data.get("kind"), data.get("confirmed"))
        except character_sources.CharacterSourceError as exc:
            raise HTTPException(exc.status, str(exc)) from None
    if provider == "commons":
        try:
            return commons_portraits.search_portraits(data.get("query"), data.get("kind"), data.get("confirmed"))
        except commons_portraits.CommonsPortraitError as exc:
            raise HTTPException(exc.status, str(exc)) from None
    raise HTTPException(400, "不支持的素材搜索提供方")


def action(data):
    local_voice_config.load()
    action_name = data.get("action")
    blocked_pairs = parse_blocked_voice_pairs(data)
    if action_name in {"dub_list", "dub_audio", "dub_start", "dub_auto_start"} and os.getenv("CREATOR_WORKSPACE_REMOTE_REQUIRED") == "true" and not voice_database.enabled():
        raise HTTPException(503, "未配置作品配音的远端数据库，无法读取或保存音轨")
    if action_name == "character_search":
        return character_search(data)
    if action_name == "character_extract":
        try:
            return character_extract(data)
        except character_sources.CharacterSourceError as exc:
            raise HTTPException(exc.status, str(exc)) from None
    if action_name == "portrait_fetch":
        try:
            return commons_portraits.fetch_portrait(data.get("pageId"), data.get("confirmed"))
        except commons_portraits.CommonsPortraitError as exc:
            raise HTTPException(exc.status, str(exc)) from None
    role_id = data.get("role", "")
    if action_name == "list":
        return {"roles": roles(), "mimoConfigured": bool(os.getenv("MIMO_API_KEY")),
                "storage": "mysql" if voice_database.enabled() else "local"}
    if action_name == "job":
        job = JOBS.get(data.get("id"))
        if not job:
            raise HTTPException(404, "任务不存在，服务可能已重启")
        return dict(job)
    if action_name == "dub_list":
        runs = voice_dubbing.list_runs(data.get("projectId"))
        for record in runs:
            if record["status"] in ("queued", "running") and record["id"] not in JOBS:
                record.update(status="interrupted", message="服务已重启，任务中断；请检查已完成的段落后重新生成")
        return {"runs": runs}
    if action_name == "dub_audio":
        return voice_dubbing.get_audio(data.get("projectId"), data.get("id"), data.get("name"))
    if action_name in {"dub_start", "dub_auto_start"}:
        if not os.getenv("MIMO_API_KEY"):
            raise HTTPException(503, "未配置 MiMo 凭据")
        available = [item for item in roles()
                     if not voice_pair_blocked(item.get("id"), item.get("version"), blocked_pairs)]
        if blocked_pairs and not any(item.get("id") and item.get("selected") and item.get("version")
                                     for item in available):
            raise HTTPException(409, "声音库无可用声音（没有可用的已定档声音角色），无法自动配音"
                                if action_name == "dub_auto_start"
                                else "声音库无可用声音（没有可用的已定档声音角色），无法配音")
        if action_name == "dub_auto_start":
            parsed = data.get("lines") if data.get("lines") is not None else voice_dubbing.parse_script(data.get("script"))
            if not isinstance(parsed, list) or any(not isinstance(line, dict) or not isinstance(line.get('speaker'), str) or not isinstance(line.get('text'), str) for line in parsed):
                raise HTTPException(400, "自动配音台词格式无效")
            previous = next((r.get("cast", []) for r in voice_dubbing.list_runs(data.get("projectId"))
                             if r.get("status") == "done" and r.get("cast")), [])
            existing = {entry.get("speaker"): entry for entry in previous if isinstance(entry, dict)}
            supplied = data.get("cast", [])
            if not isinstance(supplied, list):
                raise HTTPException(400, "已有选角格式无效")
            existing.update({entry.get("speaker"): entry for entry in supplied if isinstance(entry, dict)})
            cast = voice_dubbing.auto_cast(parsed, available, list(existing.values()))
            data = {**data, "lines": parsed, "cast": cast}
        else:
            cast_items = data.get("cast")
            if isinstance(cast_items, list) and any(
                    isinstance(entry, dict)
                    and voice_pair_blocked(entry.get("roleId"), entry.get("version"), blocked_pairs)
                    for entry in cast_items):
                raise HTTPException(409, "选角包含已禁用或已撤销授权的角色版本，请重新选角")
        project_id, lines = voice_dubbing.prepare(data, available)
        with LOCK:
            if any(j["status"] in ("queued", "running") for j in JOBS.values()):
                raise HTTPException(409, "已有配音任务正在处理，请等待完成")
            folder, record = voice_dubbing.create(project_id, lines)
            if action_name == "dub_auto_start":
                record['cast'] = cast
                voice_dubbing.write_manifest(folder, record)
            job_id = record["id"]
            JOBS[job_id] = {"id": job_id, "role": "", "status": "queued", "message": "等待处理"}

        def dub_run():
            JOBS[job_id].update(status="running", message="正在生成配音")
            try:
                result = voice_dubbing.run(folder, record, python_command(), LIBRARY,
                                           lambda message: JOBS[job_id].update(message=message))
                JOBS[job_id].update(status=result["status"], message=result["message"])
            except Exception:
                JOBS[job_id].update(status="failed", message="配音保存失败，请检查远端数据库后重试")

        POOL.submit(dub_run)
        return dict(JOBS[job_id])
    if action_name == "audio":
        return audio(role_id, data.get("kind"), data.get("name"))
    if action_name == "rename":
        name = data.get("name")
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 100:
            raise HTTPException(400, "角色名称须为 1–100 个字符")
        role = role_path(role_id)
        with LOCK:
            if any(j["role"] == role_id and j["status"] in ("queued", "running") for j in JOBS.values()):
                raise HTTPException(409, "该角色正在处理任务，请稍后修改名称")
            if voice_database.enabled():
                return voice_database.rename(role_id, name.strip())
            manifest = read_json(role / "manifest.json")
            if manifest.get("character_id") != role_id:
                raise HTTPException(400, "角色数据不匹配")
            card_path = role / "character.json"
            target = card_path if card_path.is_file() else role / "manifest.json"
            record = read_json(target)
            if record.get("character_id") != role_id:
                raise HTTPException(400, "角色数据不匹配")
            record["name"] = name.strip()
            temp_path = None
            try:
                with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=role, delete=False) as temp:
                    temp_path = Path(temp.name)
                    json.dump(record, temp, ensure_ascii=False, indent=2)
                os.replace(temp_path, target)
            finally:
                if temp_path is not None:
                    temp_path.unlink(missing_ok=True)
        return {"id": role_id, "name": record["name"]}
    if action_name == "extract":
        role = role_path(role_id)
        existing = any(v["id"] == role_id for v in roles()) if voice_database.enabled() else role.exists()
        if existing:
            raise HTTPException(409, "角色 ID 已存在，请更换")
        source = data.get("source", "")
        upload = None
        encoded = data.get("fileBase64")
        if encoded:
            try:
                upload = base64.b64decode(encoded, validate=True)
            except (ValueError, TypeError):
                raise HTTPException(400, "上传文件格式无效") from None
            if not upload or len(upload) > 20 * 1024 * 1024:
                raise HTTPException(413, "上传文件须小于 20 MB")
            source = "__UPLOAD__"
        elif not isinstance(source, str) or len(source) > 2048 or urlsplit(source).scheme not in {"http", "https"} or not urlsplit(source).hostname:
            raise HTTPException(400, "请输入有效的音视频链接或上传文件")
        args = ["extract", role_id, source]
        for key, flag in (("start", "--start"), ("seconds", "--seconds")):
            if data.get(key) is not None:
                try:
                    value = float(data[key])
                except (ValueError, TypeError):
                    raise HTTPException(400, "时间范围无效") from None
                args += [flag, str(value)]
        if data.get("clean"):
            args.append("--clean")
        return start_job(role_id, args, upload)
    if action_name == "select":
        number, name = data.get("number"), data.get("name")
        if not isinstance(number, int) or not isinstance(name, str) or not name.strip() or len(name) > 100:
            raise HTTPException(400, "请填写角色名称并选择候选")
        return start_job(role_id, ["select", role_id, str(number), "--name", name.strip()])
    if action_name == "speak":
        text = data.get("text", "")
        if not isinstance(text, str) or not text.strip() or len(text) > 3000:
            raise HTTPException(400, "请输入不超过 3000 字的台词")
        if not os.getenv("MIMO_API_KEY"):
            raise HTTPException(503, "未配置 MIMO_API_KEY，请配置后重启本机服务")
        role = role_path(role_id)
        if voice_database.enabled():
            with voice_database.connect() as db:
                record = voice_database.get_record(db, role_id)
                if not record["selected_candidate"]:
                    raise HTTPException(400, "请先选定角色参考音频")
                if voice_pair_blocked(role_id, record.get("version"), blocked_pairs):
                    raise HTTPException(409, "该声音角色版本已被禁用或授权已撤销，请重新选角")
            output = Path("placeholder.wav")
        else:
            card_path = role / "character.json"
            if not card_path.is_file():
                raise HTTPException(400, "请先选定角色参考音频")
            if blocked_pairs:
                card = read_json(card_path)
                if not isinstance(card, dict) or voice_pair_blocked(role_id, card.get("version"), blocked_pairs):
                    raise HTTPException(409, "该声音角色版本已被禁用或授权已撤销，请重新选角")
            samples = role / "samples"
            samples.mkdir(exist_ok=True)
            output = samples / (uuid.uuid4().hex + ".wav")
        style = data.get("style", "")
        if not isinstance(style, str) or len(style) > 500:
            raise HTTPException(400, "语气要求不能超过 500 字")
        return start_job(role_id, ["speak", role_id, "--text", text, "--style", style, "--out", str(output)],
                         blocked_voice_pairs=blocked_pairs)
    raise HTTPException(400, "不支持的操作")
