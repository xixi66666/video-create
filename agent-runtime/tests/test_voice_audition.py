import json
import os
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

from app import voice_console


class InlinePool:
    def __init__(self):
        self.submitted = 0

    def submit(self, fn, *args, **kwargs):
        self.submitted += 1
        fn(*args, **kwargs)


class FakeCursor:
    def __init__(self, result_sets, statements):
        self.result_sets = list(result_sets)
        self.statements = statements
        self.current = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql, params=None):
        self.statements.append((sql, params))
        self.current = self.result_sets.pop(0) if self.result_sets else []

    def fetchall(self):
        return self.current


class FakeDb:
    def __init__(self, result_sets, statements):
        self.cursor_instance = FakeCursor(result_sets, statements)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def cursor(self):
        return self.cursor_instance


@pytest.fixture(autouse=True)
def isolate_env(tmp_path, monkeypatch):
    library = tmp_path / "library"
    library.mkdir()
    monkeypatch.setattr(voice_console.local_voice_config, "CONFIG_PATH", tmp_path / "model.local")
    monkeypatch.setattr(voice_console.local_voice_config, "load", lambda: None)
    monkeypatch.setattr(voice_console, "LIBRARY", library.resolve())
    monkeypatch.setattr(voice_console, "JOBS", {})
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: False)
    monkeypatch.setattr(voice_console, "POOL", InlinePool())
    monkeypatch.setenv("MIMO_API_KEY", "test-mimo-key")
    for key in ("CREATOR_VOICE_DB_HOST", "CREATOR_VOICE_DB_PORT", "CREATOR_VOICE_DB_USER",
                "CREATOR_VOICE_DB_PASSWORD", "CREATOR_VOICE_DB_NAME", "CREATOR_VOICE_DB_SSL_CA"):
        monkeypatch.delenv(key, raising=False)


def write_local_voice(role_id="voice_one", version="1.0.0"):
    role = voice_console.LIBRARY / role_id
    role.mkdir(parents=True, exist_ok=True)
    manifest = {"character_id": role_id, "clips": [{"vocals": "01-vocals.wav", "sha1": "fingerprint"}]}
    card = {"character_id": role_id, "name": "旁白", "version": version, "candidate": 1,
            "reference": "01-vocals.wav", "sha1": "fingerprint"}
    (role / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    (role / "character.json").write_text(json.dumps(card, ensure_ascii=False), encoding="utf-8")
    return role


def output_writer(payload=b"RIFF-sample"):
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append(list(cmd))
        output = Path(cmd[cmd.index("--out") + 1])
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(payload)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    return fake_run, calls


def install_remote_speak(monkeypatch, save_sample):
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: True)
    monkeypatch.setattr(voice_console.voice_database, "connect", lambda: FakeDb([], []))
    monkeypatch.setattr(voice_console.voice_database, "get_record",
                        lambda db, role_id: {"selected_candidate": 1, "version": "1.0.0"})

    def fake_materialize(role_id, library):
        role = library / role_id
        role.mkdir(parents=True)
        (role / "character.json").write_text(json.dumps({
            "character_id": role_id, "name": "旁白", "version": "1.0.0", "candidate": 1,
        }, ensure_ascii=False), encoding="utf-8")
        (role / "samples").mkdir()
        return role

    monkeypatch.setattr(voice_console.voice_database, "materialize", fake_materialize)
    monkeypatch.setattr(voice_console.voice_database, "save_sample", save_sample)


def test_speak_success_returns_exact_sample_file_and_job_keeps_its_own(tmp_path, monkeypatch):
    role = write_local_voice()
    fake_run, calls = output_writer()
    monkeypatch.setattr(voice_console.subprocess, "run", fake_run)
    job = voice_console.action({"action": "speak", "role": "voice_one", "text": "你好"})
    assert job["status"] == "done"
    out = Path(calls[0][calls[0].index("--out") + 1])
    assert job["sampleFile"] == out.name
    assert job["sampleFile"].endswith(".wav") and Path(job["sampleFile"]).name == job["sampleFile"]
    assert (role / "samples" / job["sampleFile"]).read_bytes() == b"RIFF-sample"
    assert voice_console.action({"action": "job", "id": job["id"]})["sampleFile"] == job["sampleFile"]

    second = voice_console.action({"action": "speak", "role": "voice_one", "text": "再见"})
    assert second["status"] == "done" and second["sampleFile"] != job["sampleFile"]
    assert voice_console.action({"action": "job", "id": job["id"]})["sampleFile"] == job["sampleFile"]
    samples = voice_console.action({"action": "list"})["roles"][0]["samples"]
    assert {item["file"] for item in samples} == {job["sampleFile"], second["sampleFile"]}
    assert all(item["createdAt"] and datetime.fromisoformat(item["createdAt"]) for item in samples)


def test_speak_failure_has_no_sample_file_and_hides_sensitive_feedback(tmp_path, monkeypatch):
    role = write_local_voice()
    samples = role / "samples"
    samples.mkdir()
    existing = samples / "existing.wav"
    existing.write_bytes(b"RIFF-old")
    secret = "mimo-secret-token-value"
    monkeypatch.setenv("MIMO_API_KEY", secret)

    def failing_run(cmd, **kwargs):
        return SimpleNamespace(returncode=1, stdout="", stderr=(
            f"Traceback key={secret} path={voice_console.LIBRARY}\\voice_one\\samples existing.wav"
        ))

    monkeypatch.setattr(voice_console.subprocess, "run", failing_run)
    job = voice_console.action({"action": "speak", "role": "voice_one", "text": "失败"})
    assert job["status"] == "failed"
    assert job["message"] and "失败" in job["message"]
    for forbidden in (secret, str(voice_console.LIBRARY), "Traceback", "existing.wav"):
        assert forbidden not in job["message"]
    polled = voice_console.action({"action": "job", "id": job["id"]})
    assert polled["status"] == "failed"
    assert set(polled) == {"id", "role", "status", "message"}
    listed = voice_console.action({"action": "list"})["roles"][0]["samples"]
    assert [item["file"] for item in listed] == ["existing.wav"]


def test_speak_unexpected_error_is_sanitized(monkeypatch):
    write_local_voice()
    secret = "runtime-secret-token"
    monkeypatch.setenv("MIMO_API_KEY", secret)

    def broken_run(cmd, **kwargs):
        raise OSError(f"cannot start {voice_console.LIBRARY} with {secret}")

    monkeypatch.setattr(voice_console.subprocess, "run", broken_run)
    job = voice_console.action({"action": "speak", "role": "voice_one", "text": "失败"})
    assert job["status"] == "failed"
    assert "sampleFile" not in job
    for forbidden in (secret, str(voice_console.LIBRARY), "OSError"):
        assert forbidden not in job["message"]


def test_local_list_sorts_samples_newest_first_and_keeps_old_files(tmp_path, monkeypatch):
    role = write_local_voice()
    samples = role / "samples"
    samples.mkdir()
    stamps = {"old.wav": 1_700_000_000, "middle.wav": 1_700_000_100, "new.wav": 1_700_000_200}
    for name, timestamp in stamps.items():
        path = samples / name
        path.write_bytes(b"RIFF")
        os.utime(path, (timestamp, timestamp))
    (samples / "notes.txt").write_text("ignore", encoding="utf-8")
    listed = voice_console.action({"action": "list"})["roles"][0]["samples"]
    assert [item["file"] for item in listed] == ["new.wav", "middle.wav", "old.wav"]
    assert all(datetime.fromisoformat(item["createdAt"]).tzinfo is None for item in listed)


def test_database_list_sorts_samples_newest_first_without_guessing_timezone(monkeypatch):
    statements = []
    role_rows = [{
        "character_id": "voice_one", "name": "旁白", "version": "1.0.0", "selected_candidate": 1,
        "manifest_json": json.dumps({"character_id": "voice_one", "clips": []}),
    }]
    sample_rows = [
        {"character_id": "voice_one", "file_name": "legacy.wav"},
        {"character_id": "voice_one", "file_name": "old.wav", "created_at": datetime(2026, 12, 18, 9, 0, 0)},
        {"character_id": "voice_one", "file_name": "new.wav", "created_at": datetime(2026, 12, 19, 10, 30, 5)},
        {"character_id": "voice_one", "file_name": "missing.wav", "created_at": None},
    ]
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: True)
    monkeypatch.setattr(voice_console.voice_database, "connect",
                        lambda: FakeDb([role_rows, sample_rows], statements))
    samples = voice_console.action({"action": "list"})["roles"][0]["samples"]
    files = [item["file"] for item in samples]
    assert files[:2] == ["new.wav", "old.wav"]
    assert set(files[2:]) == {"legacy.wav", "missing.wav"}
    assert samples[0]["createdAt"] == "2026-12-19T10:30:05"
    assert samples[1]["createdAt"] == "2026-12-18T09:00:00"
    assert datetime.fromisoformat(samples[0]["createdAt"]).tzinfo is None
    for item in samples[2:]:
        assert set(item) == {"file"}
    sample_query = [sql for sql, _ in statements if "FROM voice_audio" in sql][0]
    assert "created_at DESC" in sample_query


def test_remote_speak_reports_saved_sample_file(monkeypatch):
    write_local_voice()
    saved = []

    def save_sample(role_id, filename, raw):
        saved.append((role_id, filename, raw))

    install_remote_speak(monkeypatch, save_sample)
    fake_run, calls = output_writer(b"RIFF-remote")
    monkeypatch.setattr(voice_console.subprocess, "run", fake_run)
    job = voice_console.action({"action": "speak", "role": "voice_one", "text": "你好"})
    assert job["status"] == "done"
    assert len(saved) == 1
    role_id, filename, raw = saved[0]
    assert role_id == "voice_one" and raw == b"RIFF-remote"
    out = Path(calls[0][calls[0].index("--out") + 1])
    assert filename == out.name and filename != "placeholder.wav"
    assert job["sampleFile"] == filename
    assert voice_console.action({"action": "job", "id": job["id"]})["sampleFile"] == filename


def test_remote_speak_save_failure_has_no_sample_file_and_hides_error(monkeypatch):
    write_local_voice()

    def failing_save(*args, **kwargs):
        raise RuntimeError("db-password-secret save failed")

    install_remote_speak(monkeypatch, failing_save)
    fake_run, _ = output_writer()
    monkeypatch.setattr(voice_console.subprocess, "run", fake_run)
    job = voice_console.action({"action": "speak", "role": "voice_one", "text": "保存失败"})
    assert job["status"] == "failed"
    assert "sampleFile" not in job
    assert "db-password-secret" not in job["message"]
    assert "保存" in job["message"] or "数据库" in job["message"]
    polled = voice_console.action({"action": "job", "id": job["id"]})
    assert polled["status"] == "failed" and set(polled) == {"id", "role", "status", "message"}


def test_remote_speak_failure_does_not_save_or_report_sample(monkeypatch):
    write_local_voice()
    saved = []
    install_remote_speak(monkeypatch, lambda *args: saved.append(args))
    secret = "mimo-secret-token"
    monkeypatch.setenv("MIMO_API_KEY", secret)

    def failing_run(cmd, **kwargs):
        return SimpleNamespace(returncode=1, stdout="", stderr=f"失败：MiMo HTTP 401 key={secret}")

    monkeypatch.setattr(voice_console.subprocess, "run", failing_run)
    job = voice_console.action({"action": "speak", "role": "voice_one", "text": "失败"})
    assert job["status"] == "failed"
    assert saved == []
    assert "sampleFile" not in job
    assert secret not in job["message"]
