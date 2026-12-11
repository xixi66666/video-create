import base64
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.media_worker import MediaWorker, create_app, load_models
from app.volcengine_video import PROTOCOL, VideoModel, VolcengineVideo, signed_headers

JOB_ID = "draw_fixture_0"
IMAGE = (Path(__file__).resolve().parents[2] / "frontend/tests/fixtures/reference.png").read_bytes()
VIDEO = b"\x00\x00\x00\x0cftypisom"


class Ledger:
    def __init__(self):
        self.rows = {}

    def check(self):
        pass

    def get(self, job_id):
        return self.rows.get(job_id)

    def claim(self, job_id, signature, model, estimate):
        if job_id in self.rows:
            return False
        self.rows[job_id] = dict(
            id=job_id, request_hash=signature, model_id=model.id, protocol=model.protocol,
            remote_model_id=model.remote_id, estimated_cost_cents=estimate,
            state="SUBMITTING", external_id=None, message=None,
        )
        return True

    def submitted(self, job_id, external_id):
        self.rows[job_id].update(state="RUNNING", external_id=external_id)

    def failed(self, job_id, state, message):
        self.rows[job_id].update(state=state, message=message)


@pytest.fixture
def model(monkeypatch):
    monkeypatch.setenv("TEST_MEDIA_AK", "fixture-access")
    monkeypatch.setenv("TEST_MEDIA_SK", "fixture-secret")
    monkeypatch.setenv("CREATOR_MEDIA_EXECUTOR_TOKEN", "fixture-worker-token")
    return VideoModel("jimeng", "即梦测试档案", PROTOCOL, "ti2v_v30_pro_jimeng",
                      "TEST_MEDIA_AK", "TEST_MEDIA_SK", 100, ("media.example.test",))


def open_worker(model, ledger, handler):
    adapter = VolcengineVideo(httpx.Client(transport=httpx.MockTransport(handler)))
    worker = MediaWorker({model.id: model}, {model.protocol: adapter}, ledger)
    return TestClient(create_app(worker), headers={"Authorization": "Bearer fixture-worker-token"})


def job(model, *, image=False):
    references = []
    if image:
        references.append({
            "role": "FIRST_FRAME", "candidateId": "first-frame",
            "dataBase64": base64.b64encode(IMAGE).decode("ascii"),
            "sha256": hashlib.sha256(IMAGE).hexdigest(),
        })
    return {
        "id": JOB_ID, "protocol": "creator-media-v1", "mediaKind": "VIDEO",
        "authorizeProviderCall": True, "batch": {"generationSource": "MEDIA_API", "modelSnapshot": model.public()},
        "prompt": "人物掀开窗帘", "seed": 123, "maxCostCents": 500, "references": references,
        "parameters": {"durationSeconds": 5, **({} if image else {"aspectRatio": "9:16"})},
    }


def test_signature_matches_fixed_volcengine_vector():
    headers = signed_headers(
        "Action=CVSync2AsyncSubmitTask&Version=2022-08-31",
        b'{"req_key":"ti2v_v30_pro_jimeng","prompt":"river","frames":121}',
        "fixture-access", "fixture-secret", datetime(2025, 12, 6, tzinfo=timezone.utc),
    )
    assert headers["authorization"].endswith("Signature=6668cd90c0f4241cc2144f1f994b8792b300dfce338557be48e20bf07fcff766")


def test_first_frame_submit_poll_recover_and_download(model):
    ledger = Ledger()
    calls = []
    states = iter(("in_queue", "generating", "done", "done"))
    submitted_job = job(model, image=True)

    def provider(request):
        if request.method == "GET":
            assert request.url.host == "media.example.test"
            assert "authorization" not in request.headers
            return httpx.Response(200, headers={"Content-Type": "video/mp4"}, content=VIDEO)
        assert request.headers["authorization"].startswith("HMAC-SHA256 Credential=fixture-access/")
        assert request.headers["x-content-sha256"] == hashlib.sha256(request.content).hexdigest()
        assert request.url.params["Version"] == "2022-08-31"
        action = request.url.params["Action"]
        calls.append(action)
        body = json.loads(request.content)
        if action == "CVSync2AsyncSubmitTask":
            assert ledger.get(JOB_ID)["state"] == "SUBMITTING"
            assert body == {"req_key": model.remote_id, "prompt": submitted_job["prompt"], "frames": 121,
                            "seed": 123, "binary_data_base64": [base64.b64encode(IMAGE).decode("ascii")]}
            return httpx.Response(200, json={"code": 10000, "data": {"task_id": "123456"}})
        assert body == {"req_key": model.remote_id, "task_id": "123456"}
        return httpx.Response(200, json={"code": 10000, "data": {
            "status": next(states), "video_url": "https://media.example.test/export.mp4?fixture=signature",
        }})

    with open_worker(model, ledger, provider) as client:
        assert client.get("/v1/health", headers={"Authorization": "Bearer invalid"}).status_code == 401
        health = client.get("/v1/health")
        assert health.json()["profiles"][0]["remoteModelId"] == model.remote_id
        assert "TEST_MEDIA_AK" not in health.text
        assert client.post("/v1/jobs", json=submitted_job).json()["externalId"] == "123456"
        assert client.get(f"/v1/jobs/{JOB_ID}").json()["state"] == "QUEUED"
    # 新 Worker 实例复用已提交记录，恢复只查询原供应商任务。
    with open_worker(model, ledger, provider) as client:
        assert client.post("/v1/jobs", json=submitted_job).json()["state"] == "RUNNING"
        assert client.post("/v1/jobs", json={**submitted_job, "prompt": "其他动作"}).status_code == 409
        assert client.post(f"/v1/jobs/{JOB_ID}/cancel").status_code == 409
        assert client.get(f"/v1/jobs/{JOB_ID}").json()["state"] == "RUNNING"
        status = client.get(f"/v1/jobs/{JOB_ID}")
        assert status.json()["state"] == "SUCCEEDED"
        assert status.json()["costCents"] is None
        assert status.json()["estimatedCostCents"] == 500
        assert "signature" not in status.text
        response = client.get(f"/v1/jobs/{JOB_ID}/outputs/main")
        assert response.content == VIDEO and response.headers["Content-Type"] == "video/mp4"
    assert calls.count("CVSync2AsyncSubmitTask") == 1


def test_timeout_and_invalid_requests_never_resubmit(model):
    ledger = Ledger()
    calls = []

    def provider(request):
        calls.append(request)
        assert json.loads(request.content)["aspect_ratio"] == "9:16"
        raise httpx.ReadTimeout("fixture timeout", request=request)

    body = job(model)
    with open_worker(model, ledger, provider) as client:
        for override in ({"authorizeProviderCall": False}, {"maxCostCents": 499},
                         {"parameters": {"durationSeconds": 2, "aspectRatio": "9:16"}},
                         {"references": [{"role": "LAST_FRAME"}]}):
            assert client.post("/v1/jobs", json={**body, **override}).status_code == 422
        assert calls == [] and not ledger.rows
        assert client.post("/v1/jobs", json=body).json()["state"] == "UNKNOWN"
        assert client.get(f"/v1/jobs/{JOB_ID}").json()["state"] == "UNKNOWN"
        assert client.post("/v1/jobs", json=body).json()["state"] == "UNKNOWN"
        assert len(calls) == 1


def test_collection_rejects_output_host_outside_configuration(model):
    def provider(request):
        assert request.method == "POST"
        if request.url.params["Action"] == "CVSync2AsyncSubmitTask":
            return httpx.Response(200, json={"code": 10000, "data": {"task_id": "123456"}})
        return httpx.Response(200, json={"code": 10000, "data": {
            "status": "done", "video_url": "https://media.example.test.invalid/fixture.mp4",
        }})

    with open_worker(model, Ledger(), provider) as client:
        assert client.post("/v1/jobs", json=job(model)).status_code == 200
        assert client.get(f"/v1/jobs/{JOB_ID}/outputs/main").status_code == 502


def test_binary_input_route_is_idempotent_and_rejects_changed_content(tmp_path, monkeypatch):
    monkeypatch.setenv("CREATOR_MEDIA_EXECUTOR_TOKEN", "fixture-worker-token")
    worker = MediaWorker({}, {}, Ledger(), input_root=tmp_path / "inputs")
    with TestClient(create_app(worker), headers={"Authorization": "Bearer fixture-worker-token"}) as client:
        first = client.post("/v1/jobs/draw_fixture_0/inputs/ref_0", content=b"first")
        assert first.status_code == 200
        assert first.json()["sha256"] == hashlib.sha256(b"first").hexdigest()
        assert client.post("/v1/jobs/draw_fixture_0/inputs/ref_0", content=b"first").status_code == 200
        assert client.post("/v1/jobs/draw_fixture_0/inputs/ref_0", content=b"other").status_code == 409
        assert client.post("/v1/jobs/draw_fixture_0/inputs/ref_0", content=b"").status_code == 422


def test_example_can_be_enabled_but_live_worker_starts_closed(tmp_path, model, monkeypatch):
    example = Path(__file__).resolve().parents[2] / "examples/media-models.example.json"
    data = json.loads(example.read_text(encoding="utf-8"))
    local = tmp_path / "model.local"
    local.write_text(json.dumps(data), encoding="utf-8")
    assert load_models(local) == {}
    data["media"]["models"][0]["enabled"] = True
    local.write_text(json.dumps(data), encoding="utf-8")
    assert next(iter(load_models(local).values())).remote_id == "ti2v_v30_pro_jimeng"
    monkeypatch.delenv("CREATOR_ENABLE_LIVE_MEDIA", raising=False)
    with TestClient(create_app(), headers={"Authorization": "Bearer fixture-worker-token"}) as client:
        assert client.get("/v1/health").json()["profiles"] == []
