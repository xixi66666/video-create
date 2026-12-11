"""LTX-2 1.6.3 官方原生管线的自托管执行适配器。

只允许登记过的官方 pipeline 模块和固定模型文件；工作台不能提交任意命令、路径或
未登记参数。权重由运行端按上游许可提供，本项目不打包权重。
"""
from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path

PROTOCOL = "LTX_PIPELINE"
PROVIDER = "SELF_HOSTED_LTX"
PIPELINE_VERSION = "1.6.3"
MAX_PROMPT_CHARS = 10_000
MAX_IMAGE_BYTES = 4_700_000
MAX_AUDIO_BYTES = 50 * 1024 * 1024
MAX_VIDEO_BYTES = 50 * 1024 * 1024
_MODULE = re.compile(r"ltx_pipelines\.[a-z0-9_]{1,80}")
_ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
_ASPECTS = ("16:9", "4:3", "1:1", "3:4", "9:16")
_TWO_STAGE = ("distilled", "ti2vid_two_stages", "ti2vid_two_stages_hq", "a2vid_two_stage")
_EXEC_CACHE: dict[tuple, tuple[float, bool, str]] = {}
_EXEC_LOCK = threading.Lock()


class ProviderError(Exception):
    def __init__(self, message, *, rejected=False):
        super().__init__(message)
        self.rejected = rejected


def _aspect_value(value):
    left, right = value.split(":", 1)
    return float(left) / float(right)


def _same_aspect(width, height, aspect):
    expected = _aspect_value(aspect)
    actual = width / height
    return abs(actual - expected) / expected <= 0.015


@dataclass(frozen=True)
class LtxModel:
    id: str
    name: str
    protocol: str
    remote_id: str
    version: str
    module: str
    mode: str
    python: str
    resource_dir: str
    work_dir: str
    model_files: dict
    resolutions: tuple
    durations: tuple
    frame_rate: float
    quantization: str
    offload: str
    cents_per_second: int

    @classmethod
    def from_config(cls, config):
        pipeline = config["pipeline"]
        files = config["modelFiles"]
        resolutions = pipeline["resolutions"]
        durations = pipeline["durations"]
        module = pipeline["module"]
        two_stage = any(name in module for name in _TWO_STAGE)
        divisor = 64 if two_stage else 32
        if not (
            _ID.fullmatch(config["id"])
            and 0 < len(config["name"].strip()) <= 80
            and config.get("protocol") == PROTOCOL
            and isinstance(config.get("enabled"), bool)
            and _MODULE.fullmatch(config["remoteModelId"])
            and _MODULE.fullmatch(module)
            and pipeline.get("version") == PIPELINE_VERSION
            and config["remoteModelId"] == module
            and pipeline.get("mode") in ("TEXT_TO_VIDEO", "IMAGE_TO_VIDEO", "AUDIO_TO_VIDEO")
            and isinstance(config.get("pythonExecutable"), str)
            and Path(config["pythonExecutable"]).is_absolute()
            and isinstance(config.get("resourceDir"), str)
            and Path(config["resourceDir"]).is_absolute()
            and isinstance(config.get("workDir"), str)
            and Path(config["workDir"]).is_absolute()
            and isinstance(files, dict) and files
            and all(isinstance(k, str) and isinstance(v, str) and Path(v).is_absolute() for k, v in files.items())
            and isinstance(resolutions, list) and resolutions
            and all(isinstance(r, dict) and type(r.get("width")) is int and type(r.get("height")) is int
                    and r.get("aspectRatio") in _ASPECTS
                    and r["width"] % divisor == 0 and r["height"] % divisor == 0
                    and _same_aspect(r["width"], r["height"], r["aspectRatio"])
                    for r in resolutions)
            and isinstance(durations, list) and durations
            and all(type(d) is int and 1 <= d <= 30 for d in durations)
            and isinstance(pipeline.get("frameRate"), (int, float)) and 1 <= pipeline["frameRate"] <= 120
            and pipeline.get("quantization", "") in ("", "fp8-cast", "fp8-scaled-mm")
            and pipeline.get("offload", "none") in ("none", "cpu", "disk")
            and type(config.get("maxCentsPerSecond", 0)) is int
            and config.get("maxCentsPerSecond", 0) == 0
        ):
            raise ValueError("media.models 中 LTX 模型档案无效")
        return cls(
            config["id"], config["name"].strip(), config["protocol"], config["remoteModelId"],
            PIPELINE_VERSION, module, pipeline["mode"], config["pythonExecutable"],
            config["resourceDir"], config["workDir"], dict(files),
            tuple((r["width"], r["height"], r["aspectRatio"]) for r in resolutions),
            tuple(durations), float(pipeline["frameRate"]),
            pipeline.get("quantization", ""), pipeline.get("offload", "none"), 0,
        )

    def credentials(self):
        return None

    def required_file_keys(self):
        keys = {"transformerPath", "textEncoderPath", "videoVaePath", "spatialUpsamplerPath"}
        if self.mode == "AUDIO_TO_VIDEO":
            keys.add("audioVaePath")
        return keys

    def missing(self):
        missing = []
        if not Path(self.python).is_file():
            missing.append("pythonExecutable")
        if not Path(self.resource_dir).is_dir():
            missing.append("resourceDir")
        for key in sorted(self.required_file_keys()):
            value = self.model_files.get(key)
            if not value or not Path(value).is_file():
                missing.append(key)
        if not Path(self.work_dir).is_dir():
            try:
                Path(self.work_dir).mkdir(parents=True, exist_ok=True)
            except OSError:
                missing.append("workDir")
        ok, detail = execution_status(self)
        if not ok:
            missing.append("officialPipeline" + (":" + detail if detail else ""))
        return missing

    def public(self):
        return {
            "id": self.id, "name": self.name, "protocol": self.protocol,
            "remoteModelId": self.remote_id, "pipelineModule": self.module,
            "pipelineVersion": self.version, "pipelineMode": self.mode,
            "mediaKind": "VIDEO", "maxCount": 1, "supportsSeed": True, "supportsCancel": True,
            "maxPromptChars": MAX_PROMPT_CHARS, "maxReferenceBytes": MAX_IMAGE_BYTES,
            "maxAudioReferenceBytes": MAX_AUDIO_BYTES,
            "referenceRoles": ([] if self.mode == "TEXT_TO_VIDEO"
                               else ["FIRST_FRAME"] if self.mode == "IMAGE_TO_VIDEO" else ["AUDIO"]),
            "durationSeconds": list(self.durations),
            "aspectRatios": [r[2] for r in self.resolutions],
            "resolutions": [{"width": w, "height": h, "aspectRatio": a} for w, h, a in self.resolutions],
            "frameRate": self.frame_rate, "maxCentsPerSecond": 0,
            "requiredModelFiles": sorted(self.required_file_keys()),
            "readiness": "OK" if not self.missing() else "MISSING",
        }


def _clean_env():
    env = {"PATH": os.environ.get("PATH", ""), "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
           "PYTHONUTF8": "1", "PYTHONUNBUFFERED": "1"}
    for key in ("CUDA_PATH", "CUDA_HOME", "LD_LIBRARY_PATH", "PYTHONPATH", "VIRTUAL_ENV",
                "HF_HOME", "TORCH_HOME"):
        if os.environ.get(key):
            env[key] = os.environ[key]
    return env


def accelerator_status(model):
    """不加载模型，只确认官方 CUDA 档案有可用的 PyTorch 加速设备。"""
    if not Path(model.python).is_file():
        return False, "Python 不可执行"
    script = (
        "import torch;"
        "print('cuda=' + str(torch.cuda.is_available()));"
        "print('count=' + str(torch.cuda.device_count()));"
        "print('name=' + (torch.cuda.get_device_name(0) if torch.cuda.is_available() else ''))"
    )
    try:
        probe = subprocess.run(
            [model.python, "-c", script],
            cwd=model.resource_dir, env=_clean_env(), capture_output=True, text=True,
            timeout=60, shell=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False, "PyTorch CUDA 设备检查超时或无法启动"
    if probe.returncode != 0:
        return False, "PyTorch 或 CUDA 不可用"
    lines = [line.strip() for line in probe.stdout.splitlines()]
    cuda = next((line[5:] for line in lines if line.startswith("cuda=")), "")
    count = next((line[6:] for line in lines if line.startswith("count=")), "0")
    name = next((line[5:] for line in lines if line.startswith("name=")), "")
    if cuda != "True" or not count.isdigit() or int(count) < 1 or not name:
        return False, "PyTorch CUDA 加速设备不可用（官方 LTX CUDA 档案未就绪）"
    return True, ""


def execution_status(model):
    """Cached proof that the official package/module and CUDA device are executable."""
    key = (model.id, model.python, model.module, model.resource_dir, model.version)
    now = time.monotonic()
    with _EXEC_LOCK:
        cached = _EXEC_CACHE.get(key)
        if cached and now - cached[0] < 300:
            return cached[1], cached[2]
    result = (False, "Python 不可执行")
    if Path(model.python).is_file():
        try:
            version = subprocess.run(
                [model.python, "-c", "import importlib.metadata as m; print(m.version('ltx-pipelines'))"],
                cwd=model.resource_dir, env=_clean_env(), capture_output=True, text=True,
                timeout=60, shell=False,
            )
            if version.returncode != 0 or version.stdout.strip() != model.version:
                result = (False, "ltx-pipelines 版本不是 " + model.version)
            else:
                help_text = subprocess.run(
                    [model.python, "-m", model.module, "--help"],
                    cwd=model.resource_dir, env=_clean_env(), capture_output=True, text=True,
                    timeout=60, shell=False,
                )
                if help_text.returncode != 0:
                    result = (False, "官方模块不可执行")
                elif "--prompt" not in help_text.stdout or "--output-path" not in help_text.stdout:
                    result = (False, "官方模块参数不符")
                else:
                    result = accelerator_status(model)
        except (OSError, subprocess.SubprocessError):
            result = (False, "官方模块检查超时或无法启动")
    with _EXEC_LOCK:
        _EXEC_CACHE[key] = (now, result[0], result[1])
    return result


class LtxPipeline:
    """Builds only registered official ltx-pipelines CLI invocations."""

    def __init__(self, http=None, runner=None):
        self.http = http
        self.runner = runner

    def prepare(self, model, prompt, duration, aspect_ratio, seed, image, audio=None):
        if not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
            raise ProviderError("LTX 提示词长度无效")
        if type(duration) is not int or duration not in model.durations:
            raise ProviderError("LTX 任务时长不在登记范围")
        if seed is not None and (type(seed) is not int or not 0 <= seed <= 2147483647):
            raise ProviderError("LTX 随机种子须为 0 至 2147483647 的整数")
        if model.mode == "AUDIO_TO_VIDEO":
            if audio is None:
                raise ProviderError("音频驱动模式必须提供一条 AUDIO 参考")
            if image is not None:
                raise ProviderError("音频驱动模式不接受首帧参考")
        if model.mode == "IMAGE_TO_VIDEO" and image is None:
            raise ProviderError("图生视频模式必须提供一条 FIRST_FRAME 参考")
        if model.mode == "TEXT_TO_VIDEO" and (image is not None or audio is not None):
            raise ProviderError("文生视频模式不接受参考素材")
        resolution = next((r for r in model.resolutions if r[2] == aspect_ratio), None)
        if resolution is None:
            raise ProviderError("所选 LTX 模型不支持该画幅")
        missing = model.missing()
        if missing:
            raise ProviderError("LTX 运行端缺少依赖：" + ", ".join(missing))
        width, height, _ = resolution
        frames = int(round(duration * model.frame_rate)) + 1
        while frames % 8 != 1:
            frames += 1
        return {
            "prompt": prompt, "seed": seed, "durationSeconds": duration,
            "numFrames": frames, "width": width, "height": height,
            "frameRate": model.frame_rate, "aspectRatio": aspect_ratio,
            "mode": model.mode, "image": image, "audio": audio,
        }

    def submit(self, model, spec, job_id):
        if not _ID.fullmatch(job_id):
            raise ProviderError("任务编号无效")
        job_dir = Path(model.work_dir) / "jobs" / job_id
        job_dir.mkdir(parents=True, exist_ok=True)
        output = job_dir / "output.mp4"
        meta = job_dir / "job.json"
        image_path = audio_path = None
        if spec.get("image") is not None:
            image_path = job_dir / "first-frame.png"
            image_path.write_bytes(spec["image"])
        if spec.get("audio") is not None:
            audio_path = job_dir / "conditioning-audio"
            audio_path.write_bytes(spec["audio"])
        args = self._args(model, spec, output, image_path, audio_path)
        _write_json(meta, {
            "id": job_id, "output": output.name, "durationMs": spec["durationSeconds"] * 1000,
            "width": spec["width"], "height": spec["height"], "frameRate": spec["frameRate"],
            "mode": spec["mode"], "seed": spec["seed"], "pipelineVersion": model.version,
            "createdAt": int(time.time()),
        })
        if self.runner is not None:
            external = self.runner(model, args, job_id, str(output))
            _write_json(job_dir / "exit.json", {"returncode": 0, "pid": None,
                                                "identity": "simulated", "finishedAt": int(time.time())})
            return external
        log = job_dir / "pipeline.log"
        command = [model.python, "-m", model.module] + args
        try:
            with open(log, "ab") as handle:
                process = subprocess.Popen(
                    command, cwd=model.resource_dir, env=_clean_env(),
                    stdout=handle, stderr=subprocess.STDOUT,
                    stdin=subprocess.DEVNULL, shell=False,
                )
        except OSError:
            raise ProviderError("LTX 官方管线启动失败，请核对 Python 与资源目录", rejected=True) from None
        identity = process_identity(process.pid)
        if not identity:
            _terminate(process.pid, None)
            raise ProviderError("无法确认 LTX 进程身份，已终止启动", rejected=False) from None
        try:
            _write_json(job_dir / "pid.json", {"pid": process.pid, "identity": identity})
        except OSError:
            _terminate(process.pid, identity)
            raise ProviderError("LTX 进程身份未能持久化，已终止启动", rejected=False) from None
        threading.Thread(target=_wait_process, args=(process, job_dir, identity), daemon=True).start()
        return f"pid:{process.pid}:{identity}"

    def _args(self, model, spec, output, image_path, audio_path):
        args = ["--prompt", spec["prompt"]]
        if spec.get("seed") is not None:
            args.extend(("--seed", str(spec["seed"])))
        args.extend(("--height", str(spec["height"]), "--width", str(spec["width"]),
                     "--frame-rate", str(spec["frameRate"]), "--output-path", str(output)))
        flags = {
            "transformerPath": "--transformer-path", "textEncoderPath": "--text-encoder-path",
            "videoVaePath": "--video-vae-path", "audioVaePath": "--audio-vae-path",
            "durationHeadPath": "--duration-head-path",
            "spatialUpsamplerPath": "--spatial-upsampler-path",
        }
        for key, flag in flags.items():
            value = model.model_files.get(key)
            if value and Path(value).is_file():
                args.extend((flag, value))
        if model.mode == "AUDIO_TO_VIDEO":
            args.extend(("--audio-path", str(audio_path), "--audio-max-duration",
                         str(spec["durationSeconds"])))
        else:
            args.extend(("--num-frames", str(spec["numFrames"])))
        if image_path is not None:
            args.extend(("--image", str(image_path), "0", "1.0"))
        if model.quantization:
            args.extend(("--quantization", model.quantization))
        if model.offload != "none":
            args.extend(("--offload", model.offload))
        return args

    def query(self, model, job_id, external_id):
        job_dir = Path(model.work_dir) / "jobs" / job_id
        meta = _read_json(job_dir / "job.json")
        output = job_dir / "output.mp4"
        if meta.get("pipelineVersion") and meta.get("pipelineVersion") != model.version:
            return {"id": job_id, "state": "UNKNOWN",
                    "message": "LTX pipeline version changed after submission; reconcile the original job"}
        exit_record = _read_json(job_dir / "exit.json")
        if exit_record:
            if exit_record.get("returncode") == 0 and _valid_mp4(output):
                return {
                    "id": job_id, "state": "SUCCEEDED", "costCents": 0,
                    "estimatedCostCents": 0,
                    "outputs": [{
                        "id": "main", "fileName": f"{job_id}.mp4", "mediaType": "video/mp4",
                        "durationMs": meta.get("durationMs", 0),
                        "sha256": _sha256(output),
                    }],
                }
            message = _log_tail(job_dir) or "LTX 管线进程退出，未完成视频输出"
            return {"id": job_id, "state": "FAILED", "message": message}
        pid, identity = _parse_external(external_id)
        if pid and identity:
            if not _identity_alive(pid, identity):
                return {"id": job_id, "state": "UNKNOWN",
                        "message": "LTX 进程已不可见且未留下受控退出记录，请对账原任务"}
            return {"id": job_id, "state": "RUNNING"}
        if pid:
            return {"id": job_id, "state": "UNKNOWN",
                    "message": "原任务缺少进程身份记录，不能确认状态或取消"}
        return {"id": job_id, "state": "UNKNOWN",
                "message": "执行端编号无法识别，请核对原任务"}

    def cancel(self, model, job_id, external_id):
        job_dir = Path(model.work_dir) / "jobs" / job_id
        exit_record = _read_json(job_dir / "exit.json")
        if exit_record:
            return {"id": job_id, "state": "CANCELLED" if exit_record.get("returncode") != 0 else "SUCCEEDED"}
        pid, identity = _parse_external(external_id)
        if not pid or not identity:
            return {"id": job_id, "state": "UNKNOWN", "message": "原任务缺少进程身份，未执行取消"}
        if not _identity_alive(pid, identity):
            return {"id": job_id, "state": "UNKNOWN", "message": "原 LTX 进程已不可见，未执行取消"}
        _terminate(pid, identity)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if not _identity_alive(pid, identity):
                return {"id": job_id, "state": "CANCELLED"}
            time.sleep(0.1)
        return {"id": job_id, "state": "UNKNOWN", "message": "取消请求已发出但进程未确认退出，请对账"}

    def read_output(self, model, job_id):
        if not _ID.fullmatch(job_id):
            raise ProviderError("任务编号无效")
        output = Path(model.work_dir) / "jobs" / job_id / "output.mp4"
        if not output.is_file():
            raise ProviderError("原任务还没有可回收的视频")
        data = output.read_bytes()
        if len(data) > MAX_VIDEO_BYTES:
            raise ProviderError("LTX 输出超过 50MB 素材上限")
        if len(data) < 12 or data[4:8] != b"ftyp":
            raise ProviderError("LTX 输出不是有效 MP4")
        return data


def _wait_process(process, job_dir, identity):
    try:
        code = process.wait()
        _write_json(job_dir / "exit.json", {
            "returncode": code, "pid": process.pid, "identity": identity,
            "finishedAt": int(time.time()),
        })
    except OSError:
        _write_json(job_dir / "exit.json", {
            "returncode": -1, "pid": process.pid, "identity": identity,
            "finishedAt": int(time.time()),
        })


def _read_json(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value), encoding="utf-8")
    temporary.replace(path)


def _valid_mp4(path):
    try:
        if not path.is_file() or path.stat().st_size < 12:
            return False
        with path.open("rb") as handle:
            return handle.read(12)[4:8] == b"ftyp"
    except OSError:
        return False


def _parse_external(external_id):
    if not isinstance(external_id, str):
        return None, None
    match = re.fullmatch(r"pid:(\d{1,10}):([0-9a-f]{1,32})", external_id)
    if not match:
        match = re.fullmatch(r"pid:(\d{1,10})", external_id)
        return (int(match.group(1)), None) if match else (None, None)
    return int(match.group(1)), match.group(2)


def process_identity(pid):
    if not pid or pid <= 0:
        return None
    if sys.platform == "win32":
        process = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not process:
            return None
        try:
            created = ctypes.c_ulonglong()
            exited = ctypes.c_ulonglong()
            kernel = ctypes.c_ulonglong()
            user = ctypes.c_ulonglong()
            if not ctypes.windll.kernel32.GetProcessTimes(process, ctypes.byref(created),
                                                         ctypes.byref(exited), ctypes.byref(kernel),
                                                         ctypes.byref(user)):
                return None
            return f"{created.value:x}"
        finally:
            ctypes.windll.kernel32.CloseHandle(process)
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="ascii").split()
        return f"{int(stat[21]):x}"
    except (OSError, ValueError, IndexError):
        return None


def _identity_alive(pid, identity):
    if not pid or not identity or pid <= 0:
        return False
    current = process_identity(pid)
    if current is None or current != identity:
        return False
    if sys.platform == "win32":
        process = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not process:
            return False
        try:
            code = ctypes.c_ulong()
            if not ctypes.windll.kernel32.GetExitCodeProcess(process, ctypes.byref(code)):
                return False
            return code.value == 259
        finally:
            ctypes.windll.kernel32.CloseHandle(process)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _terminate(pid, identity):
    if not pid or pid <= 0:
        return
    if identity is not None and not _identity_alive(pid, identity):
        return
    if sys.platform == "win32":
        process = ctypes.windll.kernel32.OpenProcess(0x0001, False, pid)
        if not process:
            return
        try:
            ctypes.windll.kernel32.TerminateProcess(process, 1)
        finally:
            ctypes.windll.kernel32.CloseHandle(process)
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass


def _log_tail(job_dir):
    try:
        data = (job_dir / "pipeline.log").read_bytes()[-1200:]
        text = data.decode("utf-8", "replace").strip()
        return text[-500:]
    except OSError:
        return ""


def _sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
