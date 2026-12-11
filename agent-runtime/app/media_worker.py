"""独立媒体 Worker 的 HTTP 入口，供工作台调用。"""
import base64
import binascii
from contextlib import asynccontextmanager
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import tempfile

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
import httpx
import pymysql
from starlette.concurrency import run_in_threadpool

from . import ltx_video as ltx
from .local_voice_config import CONFIG_PATH, load as load_database_config
from .media_worker_store import MediaWorkerStore
from .volcengine_video import (
    ASPECT_RATIOS, DURATIONS, MAX_IMAGE_BYTES, MAX_PROMPT_CHARS, PROTOCOL, ProviderError,
    VideoModel, VolcengineVideo,
)

ADAPTERS = {PROTOCOL: VolcengineVideo, ltx.PROTOCOL: ltx.LtxPipeline}
MAX_REQUEST_BYTES = 8 * 1024 * 1024


LTX_ERRORS = (ProviderError, ltx.ProviderError)


class MediaWorker:
    def __init__(self, models, adapters, store, input_root=None):
        self.models = models
        self.adapters = adapters
        self.store = store
        self.input_root = Path(input_root or os.getenv("CREATOR_MEDIA_INPUT_DIR")
                              or Path(tempfile.gettempdir()) / "creator-media-inputs").resolve()
        self.input_root.mkdir(parents=True, exist_ok=True)

    def upload_input(self, job_id, input_id, data):
        job_id = require_job_id(job_id)
        if not isinstance(input_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", input_id):
            raise HTTPException(422, "invalid input id")
        if not isinstance(data, (bytes, bytearray)) or not data or len(data) > 50 * 1024 * 1024:
            raise HTTPException(422, "input payload must be 1 byte to 50 MB")
        target = (self.input_root / job_id / input_id).resolve()
        if self.input_root not in target.parents:
            raise HTTPException(422, "input path escape rejected")
        target.parent.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256(data).hexdigest()
        if target.is_file():
            existing = hashlib.sha256(target.read_bytes()).hexdigest()
            if existing != digest:
                raise HTTPException(409, "input id already holds different content")
            return {"id": input_id, "sha256": digest, "size": len(data)}
        temporary = target.with_suffix(".tmp")
        temporary.write_bytes(data)
        temporary.replace(target)
        return {"id": input_id, "sha256": digest, "size": len(data)}

    def health(self):
        profiles = []
        missing = {}
        message = "未配置可用的媒体模型，请核对 model.local 的凭据或运行端"
        for model in self.models.values():
            if model.protocol == ltx.PROTOCOL:
                absent = model.missing()
                if absent:
                    missing[model.id] = absent
                    continue
            else:
                try:
                    model.credentials()
                except ProviderError:
                    continue
            profiles.append(model.public())
        if profiles:
            self.store.check()
            message = "媒体 Worker 已就绪，可提交制作任务"
        roles = sorted({role for profile in profiles for role in profile.get("referenceRoles", [])})
        return {
            "protocol": "creator-media-v1", "mediaKinds": ["VIDEO"] if profiles else [],
            "supportsSeed": bool(profiles), "referenceRoles": roles,
            "profiles": profiles, "missing": missing, "message": message,
        }

    def submit(self, job):
        if not isinstance(job, dict) or job.get("protocol") != "creator-media-v1":
            raise HTTPException(422, "媒体任务协议无效")
        job_id = require_job_id(job.get("id"))
        signature = hashlib.sha256(json.dumps(job, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        existing = self.store.get(job_id)
        if existing:
            return self.replay(existing, signature)

        batch = job.get("batch")
        selected = batch.get("modelSnapshot") if isinstance(batch, dict) else None
        if not isinstance(selected, dict):
            raise HTTPException(422, "请在批次中选择已登记的模型")
        source = batch.get("generationSource")
        if source not in ("MEDIA_API", ltx.PROVIDER):
            raise HTTPException(422, "批次生成来源无效")
        model_id = selected.get("id")
        model = self.models.get(model_id) if isinstance(model_id, str) else None
        if not model or selected.get("protocol") != model.protocol or selected.get("remoteModelId") != model.remote_id:
            raise HTTPException(422, "模型已停用或配置有变化，请核对批次")
        if source == ltx.PROVIDER:
            if model.protocol != ltx.PROTOCOL:
                raise HTTPException(422, "自托管批次必须选择 LTX 官方管线")
            return self.submit_ltx(job_id, signature, job, model)
        if model.protocol == ltx.PROTOCOL:
            raise HTTPException(422, "LTX 批次必须使用自托管来源")
        if job.get("mediaKind") != "VIDEO" or job.get("authorizeProviderCall") is not True:
            raise HTTPException(422, "视频生成须明确确认云端调用")
        try:
            model.credentials()
        except LTX_ERRORS as error:
            raise HTTPException(422, str(error)) from None

        options = job.get("parameters")
        if not isinstance(options, dict) or set(options) - {"durationSeconds", "aspectRatio"}:
            raise HTTPException(422, "视频参数仅支持时长与画幅")
        duration = options.get("durationSeconds")
        if type(duration) is not int or duration not in DURATIONS:
            raise HTTPException(422, "视频时长须为 5 或 10 秒")
        estimate = model.cents_per_second * duration
        ceiling = job.get("maxCostCents")
        if type(ceiling) is not int or not estimate <= ceiling <= 100_000_000:
            raise HTTPException(422, "单条费用预留低于模型配置的上限")
        image = first_frame(job.get("references"))
        aspect = options.get("aspectRatio")
        if image is None and aspect not in ASPECT_RATIOS:
            raise HTTPException(422, "文生视频须选择支持的画幅")
        if image is not None and "aspectRatio" in options:
            raise HTTPException(422, "首帧图生视频的画幅由参考图确定")
        prompt = job.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
            raise HTTPException(422, "视频提示词须为 1 至 800 字")
        seed = job.get("seed")
        if "seed" in job and (type(seed) is not int or not 0 <= seed <= 2147483647):
            raise HTTPException(422, "随机种子须为 0 至 2147483647 的整数")

        adapter = self.adapters[model.protocol]
        body = adapter.prepare(model, prompt, duration, aspect, seed, image)
        if not self.store.claim(job_id, signature, model, estimate):
            return self.replay(self.require(job_id), signature)
        try:
            external_id = adapter.submit(model, body)
        except ProviderError as error:
            state = "FAILED" if error.rejected else "UNKNOWN"
            self.store.failed(job_id, state, str(error))
            return {"id": job_id, "state": state, "message": str(error)}
        self.store.submitted(job_id, external_id)
        return {"id": job_id, "state": "RUNNING", "externalId": external_id}

    def submit_ltx(self, job_id, signature, job, model):
        """验证并受理自托管 LTX 管线；不要求正费用，但仍须操作者显式确认。"""
        if job.get("mediaKind") != "VIDEO" or job.get("authorizeProviderCall") is not True:
            raise HTTPException(422, "LTX 任务须明确确认在本机/自托管运行端执行")
        options = job.get("parameters")
        if not isinstance(options, dict) or set(options) - {"durationSeconds", "aspectRatio", "frameRate"}:
            raise HTTPException(422, "LTX 参数仅支持登记过的时长、画幅与帧率")
        duration = options.get("durationSeconds")
        if type(duration) is not int or duration not in model.durations:
            raise HTTPException(422, "LTX 任务时长不在登记范围")
        ceiling = job.get("maxCostCents")
        if type(ceiling) is not int or not 0 <= ceiling <= 100_000_000:
            raise HTTPException(422, "自托管任务的费用预留无效")
        prompt = job.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT_CHARS:
            raise HTTPException(422, "LTX 提示词长度无效")
        seed = job.get("seed")
        if "seed" in job and (type(seed) is not int or not 0 <= seed <= 2147483647):
            raise HTTPException(422, "随机种子须为 0 至 2147483647 的整数")
        if options.get("frameRate") not in (None, model.frame_rate):
            raise HTTPException(422, "未登记的 LTX 帧率")
        image, audio = reference_materials(job_id, job.get("references"), self.input_root)
        aspect = options.get("aspectRatio") or model.resolutions[0][2]
        if aspect not in [item[2] for item in model.resolutions]:
            raise HTTPException(422, "未登记的 LTX 画幅")
        adapter = self.adapters[ltx.PROTOCOL]
        try:
            body = adapter.prepare(model, prompt, duration, aspect, seed, image, audio)
        except LTX_ERRORS as error:
            raise HTTPException(422, str(error)) from None
        if not self.store.claim(job_id, signature, model, 0):
            return self.replay(self.require(job_id), signature)
        try:
            external_id = adapter.submit(model, body, job_id)
        except LTX_ERRORS as error:
            state = "FAILED" if error.rejected else "UNKNOWN"
            self.store.failed(job_id, state, str(error))
            return {"id": job_id, "state": state, "message": str(error)}
        self.store.submitted(job_id, external_id)
        return {"id": job_id, "state": "RUNNING", "externalId": external_id}

    def require(self, job_id):
        row = self.store.get(require_job_id(job_id))
        if not row:
            raise HTTPException(404, "Worker 找不到原任务")
        return row

    @staticmethod
    def replay(row, signature):
        if row["request_hash"] != signature:
            raise HTTPException(409, "任务编号已绑定其他请求")
        state = "UNKNOWN" if row["state"] == "SUBMITTING" else row["state"]
        return {"id": row["id"], "state": state, "externalId": row["external_id"], "message": row["message"]}

    def query(self, row):
        model = self.models.get(row["model_id"])
        if not model or (model.protocol, model.remote_id) != (row["protocol"], row["remote_model_id"]):
            raise ProviderError("原任务的模型已不可用，请恢复对应运行端后对账")
        adapter = self.adapters[model.protocol]
        if model.protocol == ltx.PROTOCOL:
            return model, adapter.query(model, row["id"], row["external_id"])
        return model, adapter.query(model, row["external_id"])

    def status(self, job_id):
        row = self.require(job_id)
        result = {"id": job_id, "externalId": row["external_id"]}
        if row["state"] in ("FAILED", "CANCELLED"):
            return {**result, "state": row["state"], "message": row["message"]}
        if not row["external_id"]:
            return {**result, "state": "UNKNOWN",
                    "message": row["message"] or "任务已受理但运行端编号未知，请核对原任务"}
        if row["protocol"] == ltx.PROTOCOL:
            try:
                _, data = self.query(row)
            except LTX_ERRORS as error:
                state = "FAILED" if error.rejected else "UNKNOWN"
                self.store.failed(job_id, state, str(error))
                return {**result, "state": state, "message": str(error)}
            return data
        try:
            _, data = self.query(row)
        except ProviderError as error:
            if error.rejected:
                self.store.failed(job_id, "FAILED", str(error))
                return {**result, "state": "FAILED", "message": str(error)}
            return {**result, "state": "RUNNING", "message": str(error)}
        state = data.get("status")
        if state in ("expired", "not_found"):
            message = "云端原任务已过期或查不到，请按供应商原始编号核对"
            self.store.failed(job_id, "FAILED", message)
            return {**result, "state": "FAILED", "message": message}
        if state == "done" and isinstance(data.get("video_url"), str) and data["video_url"]:
            return {**result, "state": "SUCCEEDED", "costCents": None,
                    "estimatedCostCents": row["estimated_cost_cents"],
                    "outputs": [{"id": "main", "fileName": f"{job_id}.mp4", "mediaType": "video/mp4",
                                 "verification": "WORKBENCH"}]}
        if state in ("in_queue", "generating"):
            return {**result, "state": "QUEUED" if state == "in_queue" else "RUNNING"}
        return {**result, "state": "UNKNOWN", "message": "供应商返回的原任务状态或视频地址缺失"}

    def output(self, job_id, output_id):
        row = self.require(job_id)
        if output_id != "main" or not row["external_id"] or row["state"] in ("FAILED", "CANCELLED"):
            raise HTTPException(404, "原任务没有可回收的视频")
        try:
            model, result = self.query(row)
            if model.protocol == ltx.PROTOCOL:
                if result.get("state") != "SUCCEEDED":
                    raise ProviderError("原任务还没有可回收的 LTX 视频")
                return self.adapters[model.protocol].read_output(model, job_id)
            if result.get("status") != "done" or not result.get("video_url"):
                raise ProviderError("供应商原任务视频暂不可回收")
            return self.adapters[model.protocol].download(model, result["video_url"])
        except LTX_ERRORS as error:
            raise HTTPException(502, str(error)) from None

    def cancel(self, job_id):
        row = self.require(job_id)
        if row["protocol"] != ltx.PROTOCOL:
            raise HTTPException(409, "仅自托管 LTX 任务支持取消，原云端任务请继续查询")
        if row["state"] in ("SUCCEEDED", "CANCELLED", "FAILED"):
            return {"id": job_id, "state": row["state"]}
        try:
            result = self.adapters[ltx.PROTOCOL].cancel(self.models[row["model_id"]], job_id, row["external_id"])
        except LTX_ERRORS as error:
            raise HTTPException(409, str(error)) from None
        if result.get("state") == "CANCELLED":
            self.store.cancelled(job_id)
        return {"id": job_id, "state": result.get("state"), "message": result.get("message")}


def require_job_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"draw_[A-Za-z0-9_-]{8,85}", value):
        raise HTTPException(422, "无效的生成任务编号")
    return value


def first_frame(references):
    if not isinstance(references, list) or len(references) > 1:
        raise HTTPException(422, "最多提供一张首帧参考图")
    if not references:
        return None
    ref = references[0]
    if not isinstance(ref, dict) or ref.get("role") != "FIRST_FRAME":
        raise HTTPException(422, "即梦只接受首帧参考图")
    encoded = ref.get("dataBase64")
    if not isinstance(encoded, str) or len(encoded) > ((MAX_IMAGE_BYTES + 2) // 3) * 4:
        raise HTTPException(422, "首帧参考图须小于 4.7 MB")
    try:
        image = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise HTTPException(422, "首帧参考图编码无效") from None
    if not image.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
        raise HTTPException(422, "首帧参考图须为 PNG 或 JPEG")
    if len(image) > MAX_IMAGE_BYTES or hashlib.sha256(image).hexdigest() != ref.get("sha256"):
        raise HTTPException(422, "首帧参考图过大或原件校验失败")
    return image


def reference_materials(job_id, references, input_root):
    """Decode at most one FIRST_FRAME image and one AUDIO reference for LTX."""
    if not isinstance(references, list) or len(references) > 2:
        raise HTTPException(422, "LTX accepts at most one first frame and one audio reference")
    image = audio = None
    for ref in references:
        if not isinstance(ref, dict):
            raise HTTPException(422, "invalid LTX reference")
        role = ref.get("role")
        limit = MAX_IMAGE_BYTES if role == "FIRST_FRAME" else ltx.MAX_AUDIO_BYTES if role == "AUDIO" else 0
        if not limit:
            raise HTTPException(422, "invalid LTX reference role")
        encoded = ref.get("dataBase64")
        input_id = ref.get("inputId")
        if isinstance(input_id, str):
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", input_id):
                raise HTTPException(422, "invalid LTX input id")
            root = Path(input_root).resolve()
            target = (root / job_id / input_id).resolve()
            if root not in target.parents or not target.is_file():
                raise HTTPException(422, "LTX input file missing")
            data = target.read_bytes()
        else:
            if not isinstance(encoded, str) or len(encoded) > ((limit + 2) // 3) * 4:
                raise HTTPException(422, "LTX reference payload is too large")
            try:
                data = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error):
                raise HTTPException(422, "invalid LTX reference encoding") from None
        if len(data) > limit or hashlib.sha256(data).hexdigest() != ref.get("sha256"):
            raise HTTPException(422, "LTX reference size or hash check failed")
        if role == "FIRST_FRAME":
            if image is not None or not data.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")):
                raise HTTPException(422, "LTX first frame must be one PNG or JPEG")
            image = data
        else:
            if audio is not None:
                raise HTTPException(422, "LTX accepts only one audio reference")
            audio = data
    return image, audio


def load_models(path):
    if not path.is_file():
        return {}
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig")).get("media", {})
        models = {}
        for entry in config.get("models", []):
            if entry.get("enabled") is not True:
                continue
            protocol = entry.get("protocol")
            if protocol == PROTOCOL:
                model = VideoModel.from_config(entry)
            elif protocol == ltx.PROTOCOL:
                model = ltx.LtxModel.from_config(entry)
            else:
                raise ValueError("unsupported protocol")
            if model.id in models:
                raise ValueError
            models[model.id] = model
        return models
    except (AttributeError, OSError, TypeError, KeyError, ValueError):
        raise RuntimeError("model.local 的 media.models 无效，请核对模型档案与凭据引用") from None


def create_app(worker=None):
    @asynccontextmanager
    async def lifespan(app):
        live = os.getenv("CREATOR_ENABLE_LIVE_MEDIA") == "true"
        models = load_models(CONFIG_PATH) if live and worker is None else {}
        if models:
            load_database_config(include_mimo=False)
        # HTTPX 的 INFO 日志包含完整下载地址，地址中的签名只在内存中使用。
        logging.getLogger("httpx").setLevel(logging.WARNING)
        with httpx.Client(follow_redirects=False, timeout=httpx.Timeout(20, connect=5)) as http:
            app.state.worker = worker or MediaWorker(models, {name: adapter(http) for name, adapter in ADAPTERS.items()},
                                                     MediaWorkerStore())
            yield

    def authenticate(authorization: str = Header(default="")):
        token = os.getenv("CREATOR_MEDIA_EXECUTOR_TOKEN")
        if not token:
            raise HTTPException(503, "媒体 Worker 尚未配置内部令牌")
        if not hmac.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "媒体 Worker 鉴权失败")

    app = FastAPI(lifespan=lifespan, dependencies=[Depends(authenticate)], docs_url=None,
                  redoc_url=None, openapi_url=None)

    @app.exception_handler(pymysql.MySQLError)
    async def database_error(_request, _error):
        return JSONResponse({"detail": "媒体 Worker 的 MySQL 任务存储不可用"}, status_code=503)

    @app.get("/v1/health")
    def health(request: Request):
        return request.app.state.worker.health()

    @app.post("/v1/jobs")
    async def submit(request: Request):
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_REQUEST_BYTES:
                raise HTTPException(413, "媒体任务请求过大")
            body.extend(chunk)
        try:
            job = json.loads(body)
        except (ValueError, RecursionError):
            raise HTTPException(422, "媒体任务 JSON 无效") from None
        return await run_in_threadpool(request.app.state.worker.submit, job)

    @app.post("/v1/jobs/{job_id}/inputs/{input_id}")
    async def upload_input(job_id: str, input_id: str, request: Request):
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > 50 * 1024 * 1024:
                raise HTTPException(413, "input payload too large")
            body.extend(chunk)
        if not body:
            raise HTTPException(422, "empty input payload")
        return request.app.state.worker.upload_input(job_id, input_id, bytes(body))

    @app.get("/v1/jobs/{job_id}")
    def status(job_id: str, request: Request):
        return request.app.state.worker.status(job_id)

    @app.post("/v1/jobs/{job_id}/cancel")
    def cancel(job_id: str, request: Request):
        return request.app.state.worker.cancel(job_id)

    @app.get("/v1/jobs/{job_id}/outputs/{output_id}")
    def output(job_id: str, output_id: str, request: Request):
        return Response(request.app.state.worker.output(job_id, output_id), media_type="video/mp4")

    return app


app = create_app()
