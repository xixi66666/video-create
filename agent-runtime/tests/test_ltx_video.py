import hashlib
import base64
import json
import sys
from pathlib import Path

import pytest
import time

from app import ltx_video as ltx
from app.media_worker import MediaWorker, load_models


@pytest.fixture(autouse=True)
def _skip_official_execution_check(monkeypatch):
    monkeypatch.setattr(ltx, "execution_status", lambda model: (True, ""))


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

    def cancelled(self, job_id):
        self.rows[job_id].update(state="CANCELLED")


def config(tmp_path, *, mode="TEXT_TO_VIDEO", module="distilled"):
    tmp_path.mkdir(parents=True, exist_ok=True)
    files = {}
    for name in ("transformer", "textEncoder", "videoVae", "audioVae", "durationHead", "spatialUpsampler"):
        path = tmp_path / f"{name}.safetensors"
        path.write_bytes(b"fixture")
        files[name + "Path"] = str(path)
    resource = tmp_path / "ltx"
    resource.mkdir()
    work = tmp_path / "work"
    work.mkdir()
    return {
        "id": "ltx-fixture",
        "name": "LTX fixture",
        "enabled": True,
        "protocol": "LTX_PIPELINE",
        "remoteModelId": "ltx_pipelines." + module,
        "pipeline": {
            "module": "ltx_pipelines." + module,
            "version": "1.6.3",
            "mode": mode,
            "frameRate": 24,
            "resolutions": [
                {"width": 576, "height": 1024, "aspectRatio": "9:16"},
                {"width": 1024, "height": 576, "aspectRatio": "16:9"},
            ],
            "durations": [1],
            "quantization": "",
            "offload": "none",
        },
        "pythonExecutable": sys.executable,
        "resourceDir": str(resource),
        "workDir": str(work),
        "modelFiles": files,
        "maxCentsPerSecond": 0,
    }


def job(model, *, prompt="LTX 动态镜头"):
    return {
        "id": "draw_ltx_fixture_0",
        "protocol": "creator-media-v1",
        "mediaKind": "VIDEO",
        "authorizeProviderCall": True,
        "batch": {"generationSource": ltx.PROVIDER, "modelSnapshot": model.public()},
        "prompt": prompt,
        "seed": 7,
        "maxCostCents": 0,
        "references": [],
        "parameters": {"durationSeconds": 1, "aspectRatio": "9:16"},
    }


def model(tmp_path, *, mode="TEXT_TO_VIDEO", module="distilled"):
    return ltx.LtxModel.from_config(config(tmp_path, mode=mode, module=module))


def test_config_rejects_unknown_modules_and_arbitrary_paths(tmp_path):
    data = config(tmp_path)
    model = ltx.LtxModel.from_config(data)
    assert model.public()["pipelineVersion"] == "1.6.3"
    assert model.missing() == []
    data["remoteModelId"] = "ltx_pipelines.unknown"
    with pytest.raises(ValueError):
        ltx.LtxModel.from_config(data)
    data = config(tmp_path / "relative")
    data["pythonExecutable"] = "python"
    with pytest.raises(ValueError):
        ltx.LtxModel.from_config(data)


def test_accelerator_probe_rejects_cpu_only_and_blocks_readiness(tmp_path, monkeypatch):
    local = model(tmp_path)

    class Probe:
        def __init__(self, code, stdout=""):
            self.returncode = code
            self.stdout = stdout

    monkeypatch.setattr(ltx.subprocess, "run", lambda *args, **kwargs: Probe(0, "cuda=False\ncount=0\nname=\n"))
    assert ltx.accelerator_status(local) == (False, "PyTorch CUDA 加速设备不可用（官方 LTX CUDA 档案未就绪）")
    monkeypatch.setattr(ltx.subprocess, "run", lambda *args, **kwargs: Probe(0, "cuda=True\ncount=1\nname=Fixture GPU\n"))
    assert ltx.accelerator_status(local) == (True, "")
    monkeypatch.setattr(ltx, "execution_status", lambda _: (False, "PyTorch CUDA 加速设备不可用"))
    assert any(item.startswith("officialPipeline") for item in local.missing())


def test_prepare_builds_only_registered_official_arguments(tmp_path):
    local = model(tmp_path, mode="IMAGE_TO_VIDEO")
    adapter = ltx.LtxPipeline()
    image = b"\x89PNG\r\n\x1a\nfixture"
    spec = adapter.prepare(local, "prompt", 1, "9:16", 7, image)
    args = adapter._args(local, spec, Path("out.mp4"), Path("first.png"), None)
    assert "--transformer-path" in args and "--text-encoder-path" in args
    assert "--num-frames" in args and args[args.index("--num-frames") + 1] == "25"
    no_seed = adapter.prepare(local, "prompt", 1, "9:16", None, image)
    assert "--seed" not in adapter._args(local, no_seed, Path("out.mp4"), Path("first.png"), None)
    assert "--image" in args and "first.png" in args
    assert "--audio-path" not in args
    with pytest.raises(ltx.ProviderError):
        adapter.prepare(local, "prompt", 1, "9:16", 7, None)

    audio_model = model(tmp_path / "audio", mode="AUDIO_TO_VIDEO")
    audio_spec = adapter.prepare(audio_model, "prompt", 1, "9:16", 7, None, b"audio")
    audio_args = adapter._args(audio_model, audio_spec, Path("out.mp4"), None, Path("audio.wav"))
    assert "--audio-path" in audio_args and "--num-frames" not in audio_args


def test_worker_accepts_runs_and_collects_ltx_without_positive_cost(tmp_path):
    local = model(tmp_path)
    calls = []

    def runner(model, args, job_id, output):
        calls.append(args)
        Path(output).write_bytes(b"\x00\x00\x00\x0cftypisom")
        return "fixture-process"

    adapter = ltx.LtxPipeline(runner=runner)
    ledger = Ledger()
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: adapter}, ledger)
    assert worker.health()["profiles"][0]["protocol"] == "LTX_PIPELINE"
    submitted = worker.submit(job(local))
    assert submitted["state"] == "RUNNING"
    status = worker.status("draw_ltx_fixture_0")
    assert status["state"] == "SUCCEEDED"
    assert status["costCents"] == 0
    assert status["outputs"][0]["durationMs"] == 1000
    assert status["outputs"][0]["sha256"] == hashlib.sha256(b"\x00\x00\x00\x0cftypisom").hexdigest()
    assert worker.output("draw_ltx_fixture_0", "main") == b"\x00\x00\x00\x0cftypisom"
    assert len(calls) == 1
    assert worker.submit(job(local))["state"] == "RUNNING"
    with pytest.raises(Exception):
        worker.submit(job(local, prompt="changed"))
    assert len(calls) == 1


def test_worker_audio_reference_reaches_registered_a2v_pipeline(tmp_path):
    local = model(tmp_path, mode="AUDIO_TO_VIDEO")
    calls = []

    def runner(model, args, job_id, output):
        calls.append(args)
        Path(output).write_bytes(b"\x00\x00\x00\x0cftypisom")
        return "audio-process"

    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: ltx.LtxPipeline(runner=runner)}, Ledger())
    audio = b"fixture-audio"
    submitted = job(local)
    submitted["references"] = [{
        "role": "AUDIO", "dataBase64": base64.b64encode(audio).decode("ascii"),
        "sha256": hashlib.sha256(audio).hexdigest(),
    }]
    assert worker.submit(submitted)["state"] == "RUNNING"
    assert "--audio-path" in calls[0]
    assert "--num-frames" not in calls[0]
    assert worker.status("draw_ltx_fixture_0")["state"] == "SUCCEEDED"


def test_worker_reports_missing_weights_and_never_pretends_ready(tmp_path):
    local = model(tmp_path)
    Path(local.model_files["transformerPath"]).unlink()
    Path(local.model_files["spatialUpsamplerPath"]).unlink()
    ledger = Ledger()
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: ltx.LtxPipeline()}, ledger)
    health = worker.health()
    assert health["profiles"] == []
    assert set(health["missing"][local.id]) == {"transformerPath", "spatialUpsamplerPath"}
    with pytest.raises(Exception):
        worker.submit(job(local))


def test_example_loader_accepts_ltx_entry_but_stays_disabled(tmp_path):
    example = Path(__file__).resolve().parents[2] / "integrations/ltx/weights.example.json"
    data = json.loads(example.read_text(encoding="utf-8"))
    local = tmp_path / "model.local"
    local.write_text(json.dumps(data), encoding="utf-8")
    assert load_models(local) == {}
    data["media"]["models"][0]["enabled"] = True
    local.write_text(json.dumps(data), encoding="utf-8")
    loaded = load_models(local)
    assert loaded["ltx2-distilled-local"].protocol == ltx.PROTOCOL
    assert loaded["ltx2-distilled-local"].missing()



def _fake_module(tmp_path, name, body):
    package = tmp_path / "fake_pkg" / "ltx_pipelines"
    package.mkdir(parents=True, exist_ok=True)
    (package / "__init__.py").write_text("", encoding="utf-8")
    (package / f"{name}.py").write_text(body, encoding="utf-8")
    return str(tmp_path / "fake_pkg")


def _wait(worker, job_id, states, timeout=8):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = worker.status(job_id)
        if last.get("state") in states:
            return last
        time.sleep(0.05)
    return last


def test_real_subprocess_completion_is_reaped_and_not_busy_forever(tmp_path, monkeypatch):
    monkeypatch.setenv("PYTHONPATH", _fake_module(tmp_path, "distilled", """
import sys
from pathlib import Path
out = Path(sys.argv[sys.argv.index('--output-path') + 1])
out.write_bytes(b'\\x00\\x00\\x00\\x0cftypisom')
"""))
    local = model(tmp_path)
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: ltx.LtxPipeline()}, Ledger())
    assert worker.submit(job(local))["state"] == "RUNNING"
    status = _wait(worker, "draw_ltx_fixture_0", {"SUCCEEDED", "FAILED", "UNKNOWN"})
    assert status["state"] == "SUCCEEDED"
    assert status["outputs"][0]["sha256"]


def test_failed_subprocess_never_reports_success(tmp_path, monkeypatch):
    monkeypatch.setenv("PYTHONPATH", _fake_module(tmp_path, "distilled", """
import sys
sys.exit(3)
"""))
    local = model(tmp_path)
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: ltx.LtxPipeline()}, Ledger())
    assert worker.submit(job(local))["state"] == "RUNNING"
    status = _wait(worker, "draw_ltx_fixture_0", {"SUCCEEDED", "FAILED", "UNKNOWN"})
    assert status["state"] == "FAILED"


def test_wrong_process_identity_does_not_kill_or_cancel(tmp_path, monkeypatch):
    monkeypatch.setenv("PYTHONPATH", _fake_module(tmp_path, "distilled", """
import sys, time
from pathlib import Path
time.sleep(1.5)
out = Path(sys.argv[sys.argv.index('--output-path') + 1])
out.write_bytes(b'\\x00\\x00\\x00\\x0cftypisom')
"""))
    local = model(tmp_path)
    adapter = ltx.LtxPipeline()
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: adapter}, Ledger())
    submitted = worker.submit(job(local))
    wrong = submitted["externalId"].split(":")[0] + ":" + submitted["externalId"].split(":")[1] + ":deadbeef"
    result = adapter.cancel(local, "draw_ltx_fixture_0", wrong)
    assert result["state"] == "UNKNOWN"
    status = _wait(worker, "draw_ltx_fixture_0", {"SUCCEEDED", "FAILED", "UNKNOWN"})
    assert status["state"] == "SUCCEEDED"


def test_successful_cancel_requires_original_identity_and_never_claims_success(tmp_path, monkeypatch):
    monkeypatch.setenv("PYTHONPATH", _fake_module(tmp_path, "distilled", """
import sys, time
from pathlib import Path
time.sleep(5)
out = Path(sys.argv[sys.argv.index('--output-path') + 1])
out.write_bytes(b'\\x00\\x00\\x00\\x0cftypisom')
"""))
    local = model(tmp_path)
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: ltx.LtxPipeline()}, Ledger())
    submitted = worker.submit(job(local))
    time.sleep(0.2)
    cancelled = worker.cancel("draw_ltx_fixture_0")
    assert cancelled["state"] == "CANCELLED"
    assert worker.status("draw_ltx_fixture_0")["state"] == "CANCELLED"
    with pytest.raises(Exception):
        worker.output("draw_ltx_fixture_0", "main")


def test_binary_input_protocol_feeds_first_frame_without_base64(tmp_path):
    local = model(tmp_path, mode="IMAGE_TO_VIDEO")
    calls = []

    def runner(model, args, job_id, output):
        calls.append(args)
        Path(output).write_bytes(b"\x00\x00\x00\x0cftypisom")
        return "input-process"

    input_root = tmp_path / "inputs"
    worker = MediaWorker({local.id: local}, {ltx.PROTOCOL: ltx.LtxPipeline(runner=runner)},
                         Ledger(), input_root=input_root)
    image = b"\x89PNG\r\n\x1a\nfixture"
    uploaded = worker.upload_input("draw_ltx_fixture_0", "ref_0", image)
    assert uploaded["sha256"] == hashlib.sha256(image).hexdigest()
    submitted = job(local)
    submitted["references"] = [{"role": "FIRST_FRAME", "inputId": "ref_0",
                                "sha256": hashlib.sha256(image).hexdigest()}]
    assert worker.submit(submitted)["state"] == "RUNNING"
    assert worker.status("draw_ltx_fixture_0")["state"] == "SUCCEEDED"
