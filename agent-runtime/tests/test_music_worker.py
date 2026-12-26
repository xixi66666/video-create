"""本机 ACE-Step 1.5 音乐 Worker 的隔离模拟测试。"""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time
from urllib.parse import quote
import urllib.request

from fastapi.testclient import TestClient
import httpx
import pytest

from app import music_worker
from app.music_worker import AceStepClient, create_app, normalize_base_url

BASE_URL = "http://127.0.0.1:8001"
TASK_ID = "550e8400-e29b-41d4-a716-446655440000"
MP3 = b"ID3\x04\x00\x00\x00\x00\x00\x00fixture-mp3-audio"
SONG_JOB = {"prompt": "古风影视配乐，古筝与笛子", "lyrics": "山高水长，月色如霜", "instrumental": False, "duration": 30}
INST_JOB = {"prompt": "古风纯音乐，舒缓悠远", "lyrics": "", "instrumental": True, "duration": 45}


@pytest.fixture(autouse=True)
def _isolate_environment(monkeypatch):
    for name in ("ACESTEP_API_KEY", "CREATOR_ACE_STEP_URL", "ACESTEP_API_URL", "ACE_STEP_URL"):
        monkeypatch.delenv(name, raising=False)


def envelope(data, code=200, error=None):
    return {"data": data, "code": code, "error": error, "timestamp": 0, "extra": None}


def ok(data):
    return httpx.Response(200, json=envelope(data))


def query_response(status, entries, *, task_id=TASK_ID, result_text=None):
    result = result_text if result_text is not None else json.dumps(entries, ensure_ascii=False)
    return ok([{"task_id": task_id, "result": result, "status": status, "progress_text": ""}])


def audio_ref(path):
    return f"/v1/audio?path={quote(path, safe='')}"


@contextmanager
def open_worker(handler):
    upstream = httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=False, trust_env=False)
    app = create_app(AceStepClient(upstream, base_url=BASE_URL))
    try:
        with TestClient(app) as client:
            yield client, upstream
    finally:
        upstream.close()


def test_song_submit_maps_four_parameters_to_ace_step():
    calls = []

    def handler(request):
        calls.append(request)
        assert request.method == "POST"
        assert request.url == httpx.URL(BASE_URL + "/release_task")
        assert "authorization" not in request.headers
        body = json.loads(request.content)
        assert body == {
            "prompt": SONG_JOB["prompt"],
            "lyrics": SONG_JOB["lyrics"],
            "thinking": False,
            "use_cot_caption": False,
            "use_cot_language": False,
            "vocal_language": "zh",
            "audio_format": "mp3",
            "audio_duration": 30,
            "batch_size": 1,
        }
        return ok({"task_id": TASK_ID, "status": "queued", "queue_position": 1})

    with open_worker(handler) as (client, _):
        response = client.post("/jobs", json=SONG_JOB)
    assert response.status_code == 200
    assert response.json() == {"id": TASK_ID}
    assert len(calls) == 1


@pytest.mark.parametrize("payload", [INST_JOB, {k: v for k, v in INST_JOB.items() if k != "lyrics"}])
def test_instrumental_sends_empty_lyrics_and_allows_omitted_field(payload):
    bodies = []

    def handler(request):
        bodies.append(json.loads(request.content))
        return ok({"task_id": TASK_ID, "status": "queued", "queue_position": 1})

    with open_worker(handler) as (client, _):
        response = client.post("/jobs", json=payload)
    assert response.status_code == 200
    assert response.json() == {"id": TASK_ID}
    assert bodies[0]["lyrics"] == ""
    assert bodies[0]["audio_duration"] == 45
    assert bodies[0]["thinking"] is False
    assert bodies[0]["use_cot_caption"] is False
    assert bodies[0]["use_cot_language"] is False


def test_submit_disables_thinking_and_all_cot_lm_triggers_by_default():
    bodies = []

    def handler(request):
        bodies.append(json.loads(request.content))
        return ok({"task_id": TASK_ID, "status": "queued", "queue_position": 1})

    with open_worker(handler) as (client, _):
        assert client.post("/jobs", json=SONG_JOB).status_code == 200
        assert client.post("/jobs", json=INST_JOB).status_code == 200
    assert len(bodies) == 2
    for body in bodies:
        assert body["thinking"] is False
        assert body["use_cot_caption"] is False
        assert body["use_cot_language"] is False
        assert body.get("sample_mode") is not True
        assert body.get("use_format") is not True
        assert body.get("analysis_only") is not True
        assert body.get("extract_codes_only") is not True
        assert body["batch_size"] == 1
        assert body["audio_format"] == "mp3"
        assert body["vocal_language"] == "zh"
    assert [body["lyrics"] for body in bodies] == [SONG_JOB["lyrics"], ""]
    assert [body["audio_duration"] for body in bodies] == [30, 45]


@pytest.mark.parametrize(
    "override",
    [
        {"prompt": None},
        {"prompt": ""},
        {"prompt": "   "},
        {"prompt": "a" * 1001},
        {"prompt": 123},
        {"lyrics": "歌词" * 1501},
        {"lyrics": None},
        {"lyrics": 123},
        {"instrumental": "true"},
        {"instrumental": 0},
        {"instrumental": True, "lyrics": "不该出现的歌词"},
        {"instrumental": True, "lyrics": "   "},
        {"duration": 9},
        {"duration": 181},
        {"duration": 30.0},
        {"duration": "30"},
        {"duration": True},
        {"url": "http://evil.example/"},
        {"model": "other-model"},
    ],
)
def test_invalid_job_is_rejected_without_calling_upstream(override):
    called = []

    def handler(request):
        called.append(request)
        return ok({"task_id": TASK_ID})

    payload = {**SONG_JOB, **override}
    with open_worker(handler) as (client, _):
        response = client.post("/jobs", json=payload)
    assert response.status_code == 422, response.text
    assert called == []


@pytest.mark.parametrize(
    "payload",
    [
        {k: v for k, v in SONG_JOB.items() if k != "lyrics"},
        {**SONG_JOB, "lyrics": ""},
        {**SONG_JOB, "lyrics": "   "},
        {k: v for k, v in SONG_JOB.items() if k != "prompt"},
        {k: v for k, v in SONG_JOB.items() if k != "instrumental"},
        {k: v for k, v in SONG_JOB.items() if k != "duration"},
    ],
)
def test_missing_required_fields_are_rejected(payload):
    called = []

    def handler(request):
        called.append(request)
        return ok({"task_id": TASK_ID})

    with open_worker(handler) as (client, _):
        response = client.post("/jobs", json=payload)
    assert response.status_code == 422
    assert called == []


def test_boundary_values_are_accepted():
    payloads = [
        {**SONG_JOB, "prompt": "题" * 1000, "lyrics": "词" * 3000, "duration": 10},
        {**INST_JOB, "duration": 180},
    ]
    accepted = []

    def handler(request):
        accepted.append(json.loads(request.content))
        return ok({"task_id": TASK_ID})

    with open_worker(handler) as (client, _):
        for payload in payloads:
            response = client.post("/jobs", json=payload)
            assert response.status_code == 200, response.text
    assert len(accepted) == 2
    assert len(accepted[0]["prompt"]) == 1000
    assert len(accepted[0]["lyrics"]) == 3000
    assert accepted[0]["audio_duration"] == 10
    assert accepted[1]["audio_duration"] == 180


@pytest.mark.parametrize(
    ("raw", "status"),
    [
        (b"", 400),
        (b"{", 400),
        (b"[]", 422),
        (b'{"prompt":"a","prompt":"b"}', 422),
        (b'{"prompt":NaN,"lyrics":"","instrumental":true,"duration":30}', 400),
    ],
)
def test_invalid_json_bodies_are_non_2xx(raw, status):
    called = []

    def handler(request):
        called.append(request)
        return ok({"task_id": TASK_ID})

    with open_worker(handler) as (client, _):
        response = client.post("/jobs", content=raw, headers={"Content-Type": "application/json"})
    assert response.status_code == status
    assert called == []


def test_oversized_request_body_is_rejected():
    called = []

    def handler(request):
        called.append(request)
        return ok({"task_id": TASK_ID})

    huge = b'{"prompt":"' + b"a" * (music_worker.MAX_REQUEST_BYTES + 1) + b'"}'
    with open_worker(handler) as (client, _):
        response = client.post("/jobs", content=huge, headers={"Content-Type": "application/json"})
    assert response.status_code == 413
    assert called == []


def test_health_reports_readiness_without_data_wrapper():
    def healthy(request):
        assert request.url == httpx.URL(BASE_URL + "/health")
        assert "authorization" not in request.headers
        return ok({"status": "ok", "service": "ACE-Step API", "models_initialized": True})

    with open_worker(healthy) as (client, _):
        response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"ready", "message"}
    assert body["ready"] is True
    assert "ACE-Step 1.5" in body["message"]

    def lazy_models(request):
        return ok({"status": "ok", "models_initialized": False})

    with open_worker(lazy_models) as (client, _):
        body = client.get("/health").json()
    assert body["ready"] is True
    assert set(body) == {"ready", "message"}


@pytest.mark.parametrize(
    "handler",
    [
        lambda request: ok({"status": "error"}),
        lambda request: ok(None),
        lambda request: httpx.Response(500, json={"detail": "boom"}),
        lambda request: httpx.Response(200, json=envelope({"status": "ok"}, code=500)),
        lambda request: httpx.Response(200, content=b"not json"),
        lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused", request=request)),
        lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("timeout", request=request)),
        lambda request: httpx.Response(302, headers={"Location": "http://evil.example/health"}),
    ],
)
def test_health_reports_not_ready_when_upstream_fails(handler):
    calls = []

    def recording(request):
        calls.append(request)
        return handler(request)

    with open_worker(recording) as (client, _):
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["ready"] is False
    assert isinstance(response.json()["message"], str) and response.json()["message"]
    assert len(calls) == 1


def test_submit_poll_audio_flow_with_bearer_key(monkeypatch):
    monkeypatch.setenv("ACESTEP_API_KEY", "fixture-secret-key")
    state = {"phase": "running", "path": "/tmp/api_audio/fixture.mp3"}
    calls = []

    def handler(request):
        calls.append(request)
        assert request.headers.get("authorization") == "Bearer fixture-secret-key"
        if request.url.path == "/release_task":
            return ok({"task_id": TASK_ID, "status": "queued", "queue_position": 1})
        if request.url.path == "/query_result":
            assert json.loads(request.content) == {"task_id_list": [TASK_ID]}
            if state["phase"] == "running":
                return query_response(0, [{"file": "", "status": 0, "stage": "running"}])
            return query_response(1, [{"file": audio_ref(state["path"]), "status": 1}])
        if request.url.path == "/v1/audio":
            assert request.method == "GET"
            assert request.url.host == "127.0.0.1" and request.url.port == 8001
            assert request.url.params["path"] == state["path"]
            return httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=MP3)
        raise AssertionError("unexpected upstream request " + str(request.url))

    with open_worker(handler) as (client, _):
        submitted = client.post("/jobs", json=SONG_JOB)
        assert submitted.status_code == 200 and submitted.json() == {"id": TASK_ID}
        running = client.get(f"/jobs/{TASK_ID}")
        assert running.status_code == 200
        assert running.json() == {"status": "RUNNING", "message": "音乐生成中"}
        not_ready = client.get(f"/jobs/{TASK_ID}/audio")
        assert not_ready.status_code == 409
        state["phase"] = "succeeded"
        done = client.get(f"/jobs/{TASK_ID}")
        assert done.status_code == 200
        assert done.json() == {"status": "SUCCEEDED", "message": "音乐已生成"}
        audio = client.get(f"/jobs/{TASK_ID}/audio")
    assert audio.status_code == 200
    assert audio.headers["content-type"] == "audio/mpeg"
    assert audio.content == MP3
    assert [call.url.path for call in calls].count("/release_task") == 1
    assert [call.url.path for call in calls].count("/v1/audio") == 1
    assert "fixture-secret-key" not in running.text
    assert "fixture-secret-key" not in done.text


def test_failed_job_reports_failed_and_blocks_audio_download():
    calls = []

    def handler(request):
        calls.append(request)
        if request.url.path == "/query_result":
            return query_response(2, [{"file": "", "status": 2, "error": "CUDA\x00 out\nof memory"}])
        raise AssertionError("unexpected upstream request " + str(request.url))

    with open_worker(handler) as (client, _):
        status = client.get(f"/jobs/{TASK_ID}")
        audio = client.get(f"/jobs/{TASK_ID}/audio")
    assert status.status_code == 200
    payload = status.json()
    assert set(payload) == {"status", "message"}
    assert payload["status"] == "FAILED"
    assert "CUDA out of memory" in payload["message"]
    assert audio.status_code == 409
    assert [call.url.path for call in calls] == ["/query_result", "/query_result"]


def test_failed_job_with_unparseable_result_still_reports_failed():
    def handler(request):
        return query_response(2, None, result_text="not-json")

    with open_worker(handler) as (client, _):
        status = client.get(f"/jobs/{TASK_ID}")
    assert status.status_code == 200
    assert status.json()["status"] == "FAILED"
    assert status.json()["message"] == "音乐生成失败"


def test_unknown_or_invalid_task_ids_are_non_2xx():
    calls = []

    def handler(request):
        calls.append(request)
        assert request.url.path == "/query_result"
        requested = json.loads(request.content)["task_id_list"][0]
        if requested == TASK_ID:
            return query_response(0, [])
        if requested == "a" * 128:
            return ok([])
        return query_response(0, [{"file": "", "status": 0}], task_id=requested)

    with open_worker(handler) as (client, _):
        assert client.get(f"/jobs/{TASK_ID}").status_code == 404
        assert client.get(f"/jobs/{TASK_ID}/audio").status_code == 404
        assert client.get("/jobs/" + "a" * 128).status_code == 404
        before = len(calls)
        for invalid in ("bad.id", "bad%20id", "a" * 129, "中文"):
            assert client.get(f"/jobs/{invalid}").status_code == 422
            assert client.get(f"/jobs/{invalid}/audio").status_code == 422
        assert len(calls) == before


@pytest.mark.parametrize(
    ("handler", "expected"),
    [
        (lambda request: httpx.Response(500, json={"detail": "boom"}), 503),
        (lambda request: httpx.Response(502, json={"detail": "bad gateway"}), 503),
        (lambda request: httpx.Response(504, json={"detail": "gateway timeout"}), 503),
        (lambda request: httpx.Response(408, json={"detail": "timeout"}), 503),
        (lambda request: httpx.Response(429, json={"detail": "busy"}), 503),
        (lambda request: httpx.Response(401, json={"detail": "bad key"}), 422),
        (lambda request: httpx.Response(403, json={"detail": "forbidden"}), 422),
        (lambda request: httpx.Response(400, json={"detail": "bad"}), 422),
        (lambda request: httpx.Response(404, json={"detail": "missing"}), 404),
        (lambda request: httpx.Response(413, json={"detail": "too large"}), 413),
        (lambda request: httpx.Response(302, headers={"Location": "http://evil.example/"}), 422),
        (lambda request: httpx.Response(200, content=b"not json"), 422),
        (lambda request: ok(None), 422),
        (lambda request: ok("not-a-list"), 422),
        (lambda request: ok([{"task_id": TASK_ID, "result": "[]", "status": 0},
                             {"task_id": TASK_ID, "result": "[]", "status": 0}]), 422),
        (lambda request: ok([{"task_id": TASK_ID, "result": "[]", "status": "1"}]), 422),
        (lambda request: ok([{"task_id": TASK_ID, "result": "[]", "status": 9}]), 422),
        (lambda request: ok([{"task_id": TASK_ID, "result": "not-json", "status": 0}]), 422),
        (lambda request: ok([{"task_id": TASK_ID, "result": "not-json", "status": 1}]), 422),
        (lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused", request=request)), 503),
        (lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("timeout", request=request)), 503),
    ],
)
def test_status_query_error_status_mapping(handler, expected):
    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}")
    assert response.status_code == expected
    assert isinstance(response.json().get("detail"), str)


@pytest.mark.parametrize(
    ("upstream", "expected"),
    [
        (lambda request: httpx.Response(500, json={"detail": "boom"}), 503),
        (lambda request: httpx.Response(503, json={"detail": "unavailable"}), 503),
        (lambda request: httpx.Response(408, json={"detail": "timeout"}), 503),
        (lambda request: httpx.Response(429, json={"detail": "busy"}), 503),
        (lambda request: httpx.Response(401, json={"detail": "bad key"}), 422),
        (lambda request: httpx.Response(403, json={"detail": "forbidden"}), 422),
        (lambda request: httpx.Response(400, json={"detail": "bad"}), 422),
        (lambda request: httpx.Response(404, json={"detail": "missing"}), 404),
        (lambda request: httpx.Response(413, json={"detail": "too large"}), 413),
        (lambda request: httpx.Response(302, headers={"Location": "http://evil.example/"}), 422),
        (lambda request: httpx.Response(200, content=b"not json"), 422),
        (lambda request: ok({"task_id": "bad id"}), 422),
        (lambda request: ok({"task_id": "a" * 129}), 422),
        (lambda request: ok({"task_id": None}), 422),
        (lambda request: ok(None), 422),
        (lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused", request=request)), 503),
        (lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("timeout", request=request)), 503),
    ],
)
def test_failed_submissions_status_mapping(upstream, expected):
    with open_worker(upstream) as (client, _):
        response = client.post("/jobs", json=SONG_JOB)
    assert response.status_code == expected
    assert isinstance(response.json().get("detail"), str)


def test_oversized_upstream_json_and_result_are_413():
    def huge_json(request):
        return httpx.Response(
            200,
            headers={"Content-Type": "application/json"},
            content=b"x" * (music_worker.MAX_JSON_RESPONSE_BYTES + 1),
        )

    with open_worker(huge_json) as (client, _):
        assert client.get(f"/jobs/{TASK_ID}").status_code == 413
        assert client.post("/jobs", json=SONG_JOB).status_code == 413

    oversized_result = "x" * (music_worker.MAX_RESULT_CHARS + 1)

    def huge_result(request):
        return query_response(1, None, result_text=oversized_result)

    with open_worker(huge_result) as (client, _):
        assert client.get(f"/jobs/{TASK_ID}").status_code == 413


def test_invalid_api_key_configuration_is_permanent_422(monkeypatch):
    called = []
    monkeypatch.setenv("ACESTEP_API_KEY", "bad\nkey")

    def handler(request):
        called.append(request)
        return ok({"task_id": TASK_ID})

    with open_worker(handler) as (client, _):
        response = client.post("/jobs", json=SONG_JOB)
    assert response.status_code == 422
    assert called == []


@pytest.mark.parametrize(
    "file_ref",
    [
        "http://evil.example/v1/audio?path=/tmp/a.mp3",
        "http://127.0.0.1:8001.evil.example/v1/audio?path=/tmp/a.mp3",
        "http://127.0.0.1:8002/v1/audio?path=/tmp/a.mp3",
        "https://127.0.0.1:8001/v1/audio?path=/tmp/a.mp3",
        "http://user@127.0.0.1:8001/v1/audio?path=/tmp/a.mp3",
        "//evil.example/v1/audio?path=/tmp/a.mp3",
        "/v1/audio?path=/tmp/a.wav",
        "/v1/audio?path=/tmp/../secret.mp3",
        "/v1/audio?path=..%2Fsecret.mp3",
        "/v1/audio?path=/tmp/a.mp3&extra=1",
        "/v1/audio?path=",
        "/v1/audio",
        "/v2/audio?path=/tmp/a.mp3",
        "/v1/audio?path=/tmp/a.mp3#fragment",
        "http://127.0.0.1:8001/v2/audio?path=/tmp/a.mp3",
        "",
    ],
)
def test_audio_references_outside_fixed_source_or_invalid_are_rejected(file_ref):
    fetched = []

    def handler(request):
        if request.url.path == "/query_result":
            return query_response(1, [{"file": file_ref, "status": 1}])
        fetched.append(request)
        raise AssertionError("must not fetch " + str(request.url))

    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}/audio")
    assert response.status_code == 422
    assert fetched == []


@pytest.mark.parametrize(
    "file_ref_override",
    [
        lambda path: f"http://127.0.0.1:8001/v1/audio?path={quote(path, safe='')}",
        lambda path: audio_ref(path),
    ],
)
def test_same_origin_absolute_and_relative_audio_references_are_canonicalized(file_ref_override):
    windows_path = r"C:\fixtures\api_audio\fixture.mp3"
    fetched = []

    def handler(request):
        if request.url.path == "/query_result":
            return query_response(1, [{"file": file_ref_override(windows_path), "status": 1}])
        if request.url.path == "/v1/audio":
            fetched.append(request)
            assert request.url.host == "127.0.0.1" and request.url.port == 8001
            assert request.url.params["path"] == windows_path
            return httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=MP3)
        raise AssertionError("unexpected " + str(request.url))

    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}/audio")
    assert response.status_code == 200
    assert response.content == MP3
    assert len(fetched) == 1


@pytest.mark.parametrize(
    "query_result_entries",
    [
        [],
        [{"file": ""}],
        [{"file": "/tmp/a.mp3"}],
        [{"file": "/v1/audio?path=/tmp/a.mp3"}, {"file": "/v1/audio?path=/tmp/b.mp3"}],
        [{"file": 123}],
        "not-a-list",
    ],
)
def test_audio_success_requires_unique_audio_file(query_result_entries):
    def handler(request):
        if request.url.path == "/query_result":
            if isinstance(query_result_entries, (list, dict)):
                return query_response(1, query_result_entries)
            return query_response(1, None, result_text=json.dumps(query_result_entries))
        raise AssertionError("must not download " + str(request.url))

    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}/audio")
    assert response.status_code == 422


def test_audio_redirect_is_not_followed():
    calls = []

    def handler(request):
        calls.append(request)
        if request.url.path == "/query_result":
            return query_response(1, [{"file": audio_ref("/tmp/api_audio/a.mp3"), "status": 1}])
        if request.url.path == "/v1/audio":
            return httpx.Response(302, headers={"Location": "http://evil.example/stolen.mp3"})
        raise AssertionError("must not follow redirect " + str(request.url))

    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}/audio")
    assert response.status_code == 422
    assert [call.url.path for call in calls] == ["/query_result", "/v1/audio"]


@pytest.mark.parametrize(
    ("audio_response", "expected"),
    [
        (lambda request: httpx.Response(302, headers={"Location": "http://evil.example/x.mp3"}), 422),
        (lambda request: httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"<html>"), 422),
        (lambda request: httpx.Response(200, headers={"Content-Type": "application/json"}, content=b"{}"), 422),
        (lambda request: httpx.Response(200, headers={"Content-Type": "application/octet-stream"}, content=MP3), 422),
        (lambda request: httpx.Response(200, content=MP3), 422),
        (lambda request: httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=b"<html>not-mp3"), 422),
        (lambda request: httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=b"x" * 16), 422),
        (lambda request: httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=b""), 422),
        (lambda request: httpx.Response(400, json={"detail": "bad"}), 422),
        (lambda request: httpx.Response(401, json={"detail": "bad key"}), 422),
        (lambda request: httpx.Response(403, json={"detail": "forbidden"}), 422),
        (lambda request: httpx.Response(404, json={"detail": "not found"}), 404),
        (lambda request: httpx.Response(408, json={"detail": "timeout"}), 503),
        (lambda request: httpx.Response(413, json={"detail": "too large"}), 413),
        (lambda request: httpx.Response(429, json={"detail": "busy"}), 503),
        (lambda request: httpx.Response(500, json={"detail": "boom"}), 503),
        (lambda request: httpx.Response(502, json={"detail": "bad gateway"}), 503),
        (lambda request: httpx.Response(503, json={"detail": "unavailable"}), 503),
        (lambda request: httpx.Response(504, json={"detail": "gateway timeout"}), 503),
        (lambda request: (_ for _ in ()).throw(httpx.ConnectError("refused", request=request)), 503),
        (lambda request: (_ for _ in ()).throw(httpx.ReadTimeout("timeout", request=request)), 503),
    ],
)
def test_audio_download_error_status_mapping(audio_response, expected):
    def handler(request):
        if request.url.path == "/query_result":
            return query_response(1, [{"file": audio_ref("/tmp/api_audio/a.mp3"), "status": 1}])
        if request.url.path == "/v1/audio":
            return audio_response(request)
        raise AssertionError("unexpected " + str(request.url))

    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}/audio")
    assert response.status_code == expected


@pytest.mark.parametrize(
    "audio_bytes",
    [MP3, b"\xff\xfb\x90\x00" + b"\x00" * 12],
)
def test_valid_id3_and_mpeg_frame_sync_mp3_are_accepted(audio_bytes):
    def handler(request):
        if request.url.path == "/query_result":
            return query_response(1, [{"file": audio_ref("/tmp/api_audio/a.mp3"), "status": 1}])
        if request.url.path == "/v1/audio":
            return httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=audio_bytes)
        raise AssertionError("unexpected " + str(request.url))

    with open_worker(handler) as (client, _):
        response = client.get(f"/jobs/{TASK_ID}/audio")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == audio_bytes


def test_audio_size_limit_uses_declared_length_and_stream_count(monkeypatch):
    monkeypatch.setattr(music_worker, "MAX_AUDIO_BYTES", 16)
    exact = b"ID3" + b"x" * 13
    oversized = b"ID3" + b"x" * 14

    def make_handler(audio_response):
        def handler(request):
            if request.url.path == "/query_result":
                return query_response(1, [{"file": audio_ref("/tmp/api_audio/a.mp3"), "status": 1}])
            if request.url.path == "/v1/audio":
                return audio_response(request)
            raise AssertionError("unexpected " + str(request.url))
        return handler

    with open_worker(make_handler(
        lambda request: httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=exact)
    )) as (client, _):
        assert client.get(f"/jobs/{TASK_ID}/audio").content == exact

    with open_worker(make_handler(
        lambda request: httpx.Response(200, headers={"Content-Type": "audio/mpeg"}, content=oversized)
    )) as (client, _):
        assert client.get(f"/jobs/{TASK_ID}/audio").status_code == 413

    with open_worker(make_handler(
        lambda request: httpx.Response(
            200, headers={"Content-Type": "audio/mpeg", "Content-Length": "17"}, content=b"ID3"
        )
    )) as (client, _):
        assert client.get(f"/jobs/{TASK_ID}/audio").status_code == 413

    assert music_worker.MAX_AUDIO_BYTES == 16
    monkeypatch.undo()
    assert music_worker.MAX_AUDIO_BYTES == 50 * 1024 * 1024


def test_base_url_configuration_is_loopback_only(monkeypatch):
    assert normalize_base_url("http://127.0.0.1:8001/") == "http://127.0.0.1:8001"
    assert normalize_base_url("http://localhost:8001") == "http://localhost:8001"
    assert normalize_base_url("http://[::1]:8001") == "http://[::1]:8001"
    for invalid in (
        "",
        "ftp://127.0.0.1:8001",
        "http://example.com:8001",
        "http://127.0.0.1.evil.example:8001",
        "http://user:pass@127.0.0.1:8001",
        "http://127.0.0.1:8001/path",
        "http://127.0.0.1:8001/?query=1",
        "http://127.0.0.1:8001/#fragment",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:0",
    ):
        with pytest.raises(ValueError):
            normalize_base_url(invalid)

    monkeypatch.setenv("CREATOR_ACE_STEP_URL", "http://example.com:8001")
    with pytest.raises(ValueError):
        create_app()


def test_default_multiple_upstream_redirects_are_never_followed():
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(302, headers={"Location": "http://evil.example/next"})

    with open_worker(handler) as (client, _):
        assert client.post("/jobs", json=SONG_JOB).status_code == 422
        assert client.get(f"/jobs/{TASK_ID}").status_code == 422
    assert len(calls) == 2
    assert all(call.url.host == "127.0.0.1" for call in calls)


POWERSHELL = shutil.which("powershell") if os.name == "nt" else None


@pytest.mark.skipif(os.name != "nt" or not POWERSHELL, reason="需要 Windows PowerShell")
@pytest.mark.parametrize(
    "url",
    ["http://example.com:8001", "http://127.0.0.1.evil.example:8001", "file:///D:/AI/ACE-Step-1.5"],
)
def test_start_script_rejects_non_loopback_url_before_any_probe(tmp_path, url):
    script = Path(__file__).resolve().parents[2] / "scripts/start-ace-music.ps1"
    completed = subprocess.run(
        [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script),
         "-AceStepUrl", url, "-PythonExecutable", str(tmp_path / "missing-python.exe")],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
    )
    assert completed.returncode != 0
    assert "loopback" in (completed.stdout + completed.stderr).lower()
    assert "missing-python" not in (completed.stdout + completed.stderr)


def _free_tcp_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _wait_http_ok(url, timeout=8):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                if response.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
    return False


def _tcp_open(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.5)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def _fake_ace_process_count(port):
    command = (
        "$hits = @(Get-CimInstance Win32_Process | Where-Object { "
        "$_.Name -like 'python*' -and $_.CommandLine -like '*acestep.api_server*' -and "
        "$_.CommandLine -like '*--port " + str(int(port)) + "*' }); "
        "Write-Output $hits.Count"
    )
    completed = subprocess.run(
        [POWERSHELL, "-NoProfile", "-Command", command],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
    )
    assert completed.returncode == 0, completed.stderr
    return int(completed.stdout.strip().splitlines()[-1])


def _kill_fake_ace_port(port):
    command = (
        "Get-CimInstance Win32_Process | Where-Object { "
        "$_.Name -like 'python*' -and $_.CommandLine -like '*acestep.api_server*' -and "
        "$_.CommandLine -like '*--port " + str(int(port)) + "*' } | ForEach-Object { "
        "Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
    )
    subprocess.run(
        [POWERSHELL, "-NoProfile", "-Command", command],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
    )


@pytest.mark.skipif(os.name != "nt" or not POWERSHELL, reason="需要 Windows PowerShell")
def test_start_script_health_probe_does_not_follow_redirects(tmp_path):
    target_hits = []
    redirect_hits = []

    class TargetHandler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            target_hits.append(self.path)
            body = b'{"data":{"status":"ok","service":"ACE-Step API"},"code":200}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    class RedirectHandler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            redirect_hits.append(self.path)
            self.send_response(302)
            self.send_header("Location", target_url)
            self.end_headers()

    target = ThreadingHTTPServer(("127.0.0.1", 0), TargetHandler)
    target_url = f"http://127.0.0.1:{target.server_port}/health"
    redirect = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
    threads = [
        threading.Thread(target=target.serve_forever, daemon=True),
        threading.Thread(target=redirect.serve_forever, daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        worker_port = _free_tcp_port()
        stub = tmp_path / "worker_stub.cmd"
        stub.write_text("@exit /b 0\r\n", encoding="ascii")
        script = Path(__file__).resolve().parents[2] / "scripts/start-ace-music.ps1"
        completed = subprocess.run(
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script),
             "-AceStepUrl", f"http://127.0.0.1:{redirect.server_port}",
             "-PythonExecutable", str(stub), "-Port", str(worker_port)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )
        combined = completed.stdout + completed.stderr
        assert completed.returncode == 0, combined
        assert redirect_hits == ["/health"]
        assert target_hits == []
        assert "not reachable" in combined.lower()
        assert not _tcp_open(worker_port)
    finally:
        for server in (redirect, target):
            server.shutdown()
            server.server_close()


@pytest.mark.skipif(os.name != "nt" or not POWERSHELL, reason="需要 Windows PowerShell")
def test_start_script_cleans_spawned_process_tree_and_discards_output(tmp_path):
    ports = set()
    while len(ports) < 3:
        ports.add(_free_tcp_port())
    api_port, worker_port, decoy_port = sorted(ports)

    fake_home = tmp_path / "ace-home"
    for name in ("acestep-v15-turbo", "vae", "Qwen3-Embedding-0.6B"):
        weight_dir = fake_home / "checkpoints" / name
        weight_dir.mkdir(parents=True, exist_ok=True)
        (weight_dir / "config.json").write_text("{}", encoding="utf-8")
    package = fake_home / "acestep"
    package.mkdir()
    (package / "__init__.py").write_text("", encoding="utf-8")
    (package / "api_server.py").write_text(
        "import argparse\n"
        "import json\n"
        "import sys\n"
        "from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer\n"
        "parser = argparse.ArgumentParser()\n"
        "parser.add_argument('--host', default='127.0.0.1')\n"
        "parser.add_argument('--port', type=int, default=8001)\n"
        "parser.add_argument('--no-init', action='store_true')\n"
        "args, _ = parser.parse_known_args()\n"
        "print('FAKE_ACE_SECRET_OUTPUT')\n"
        "sys.stderr.write('FAKE_ACE_SECRET_ERROR\\n')\n"
        "class Handler(BaseHTTPRequestHandler):\n"
        "    def log_message(self, *args):\n"
        "        pass\n"
        "    def do_GET(self):\n"
        "        if self.path == '/health':\n"
        "            body = json.dumps({'data': {'status': 'ok', 'service': 'ACE-Step API'}, 'code': 200}).encode()\n"
        "            self.send_response(200)\n"
        "            self.send_header('Content-Type', 'application/json')\n"
        "            self.send_header('Content-Length', str(len(body)))\n"
        "            self.end_headers()\n"
        "            self.wfile.write(body)\n"
        "        else:\n"
        "            self.send_response(404)\n"
        "            self.end_headers()\n"
        "ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()\n",
        encoding="utf-8",
    )
    stub = tmp_path / "worker_stub.cmd"
    stub.write_text("@exit /b 0\r\n", encoding="ascii")
    script = Path(__file__).resolve().parents[2] / "scripts/start-ace-music.ps1"

    base_python = getattr(sys, "_base_executable", "") or sys.executable
    if not os.path.isfile(base_python):
        base_python = sys.executable
    decoy = subprocess.Popen(
        [base_python, "-m", "acestep.api_server", "--host", "127.0.0.1",
         "--port", str(decoy_port), "--no-init"],
        cwd=str(fake_home), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    completed = None
    try:
        assert _wait_http_ok(f"http://127.0.0.1:{decoy_port}/health")
        completed = subprocess.run(
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script),
             "-StartAceStep", "-AceStepUrl", f"http://127.0.0.1:{api_port}",
             "-AceStepHome", str(fake_home), "-AceStepPython", sys.executable,
             "-PythonExecutable", str(stub), "-Port", str(worker_port),
             "-AceStepStartTimeoutSeconds", "30"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        )
        combined = completed.stdout + completed.stderr
        assert completed.returncode == 0, combined
        assert "Starting local ACE-Step 1.5" in completed.stdout
        assert "ACE-Step 1.5 is ready" in completed.stdout
        assert "Stopped the local ACE-Step API process tree started by this script." in completed.stdout
        assert "FAKE_ACE_SECRET_OUTPUT" not in combined
        assert "FAKE_ACE_SECRET_ERROR" not in combined
        assert not _tcp_open(api_port)
        assert _fake_ace_process_count(api_port) == 0
        assert decoy.poll() is None
        assert _wait_http_ok(f"http://127.0.0.1:{decoy_port}/health", timeout=3)
        assert _tcp_open(decoy_port)
    finally:
        _kill_fake_ace_port(api_port)
        subprocess.run(["taskkill", "/PID", str(decoy.pid), "/T", "/F"],
                       capture_output=True, timeout=15)
        try:
            decoy.wait(timeout=5)
        except subprocess.TimeoutExpired:
            decoy.kill()
        _kill_fake_ace_port(decoy_port)
