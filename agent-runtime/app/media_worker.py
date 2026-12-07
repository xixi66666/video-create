"""独立媒体 Worker 的 HTTP 入口，供工作台调用。"""
import base64
import binascii
from contextlib import asynccontextmanager
import hashlib
import hmac
import json
import logging
import os
import re

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
import httpx
import pymysql
from starlette.concurrency import run_in_threadpool

from .local_voice_config import CONFIG_PATH, load as load_database_config
from .media_worker_store import MediaWorkerStore
from .volcengine_video import (
    ASPECT_RATIOS, DURATIONS, MAX_IMAGE_BYTES, MAX_PROMPT_CHARS, PROTOCOL, ProviderError,
    VideoModel, VolcengineVideo,
)

ADAPTERS = {PROTOCOL: VolcengineVideo}
MAX_REQUEST_BYTES = 8 * 1024 * 1024


class MediaWorker:
    def __init__(self, models, adapters, store):
        self.models = models
        self.adapters = adapters
        self.store = store

    def health(self):
        profiles = []
        message = "未启用可调用的媒体模型，请核对 model.local 与凭据环境变量"
        for model in self.models.values():
            try:
                model.credentials()
            except ProviderError:
                continue
            profiles.append(model.public())
        if profiles:
            self.store.check()
            message = "媒体 Worker 已就绪，可提交云端生成"
        return {
            "protocol": "creator-media-v1", "mediaKinds": ["VIDEO"] if profiles else [],
            "supportsSeed": bool(profiles), "referenceRoles": ["FIRST_FRAME"] if profiles else [],
            "profiles": profiles, "message": message,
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
        if not isinstance(selected, dict) or batch.get("generationSource") != "MEDIA_API":
            raise HTTPException(422, "请在批次中选择已登记的 API 模型")
        model_id = selected.get("id")
        model = self.models.get(model_id) if isinstance(model_id, str) else None
        if not model or selected.get("protocol") != model.protocol or selected.get("remoteModelId") != model.remote_id:
            raise HTTPException(422, "API 模型已停用或配置有变化，请核对批次")
        if job.get("mediaKind") != "VIDEO" or job.get("authorizeProviderCall") is not True:
            raise HTTPException(422, "视频生成须明确确认云端调用")
        try:
            model.credentials()
        except ProviderError as error:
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
            raise ProviderError("原任务的 API 模型不可用，请恢复对应配置")
        return model, self.adapters[model.protocol].query(model, row["external_id"])

    def status(self, job_id):
        row = self.require(job_id)
        result = {"id": job_id, "externalId": row["external_id"]}
        if row["state"] == "FAILED":
            return {**result, "state": "FAILED", "message": row["message"]}
        if not row["external_id"]:
            return {**result, "state": "UNKNOWN",
                    "message": row["message"] or "即梦受理结果未知，未取得供应商任务编号"}
        try:
            _, data = self.query(row)
        except ProviderError as error:
            if error.rejected:
                self.store.failed(job_id, "FAILED", str(error))
                return {**result, "state": "FAILED", "message": str(error)}
            return {**result, "state": "RUNNING", "message": str(error)}
        state = data.get("status")
        if state in ("expired", "not_found"):
            message = "即梦原任务已过期或查不到，请按供应商任务编号核对"
            self.store.failed(job_id, "FAILED", message)
            return {**result, "state": "FAILED", "message": message}
        if state == "done" and isinstance(data.get("video_url"), str) and data["video_url"]:
            return {**result, "state": "SUCCEEDED", "costCents": None,
                    "estimatedCostCents": row["estimated_cost_cents"],
                    "outputs": [{"id": "main", "fileName": f"{job_id}.mp4", "mediaType": "video/mp4",
                                 "verification": "WORKBENCH"}]}
        if state in ("in_queue", "generating"):
            return {**result, "state": "QUEUED" if state == "in_queue" else "RUNNING"}
        return {**result, "state": "UNKNOWN", "message": "即梦返回的原任务状态或视频地址缺失"}

    def output(self, job_id, output_id):
        row = self.require(job_id)
        if output_id != "main" or not row["external_id"] or row["state"] == "FAILED":
            raise HTTPException(404, "原任务没有可回收的视频")
        try:
            model, result = self.query(row)
            if result.get("status") != "done" or not result.get("video_url"):
                raise ProviderError("即梦原任务的视频暂不可回收")
            return self.adapters[model.protocol].download(model, result["video_url"])
        except ProviderError as error:
            raise HTTPException(502, str(error)) from None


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


def load_models(path):
    if not path.is_file():
        return {}
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig")).get("media", {})
        models = {}
        for entry in config.get("models", []):
            if entry.get("enabled") is not True:
                continue
            model = VideoModel.from_config(entry)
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

    @app.get("/v1/jobs/{job_id}")
    def status(job_id: str, request: Request):
        return request.app.state.worker.status(job_id)

    @app.post("/v1/jobs/{job_id}/cancel")
    def cancel(job_id: str, request: Request):
        request.app.state.worker.require(job_id)
        raise HTTPException(409, "当前 API 不支持撤销已提交的生成任务")

    @app.get("/v1/jobs/{job_id}/outputs/{output_id}")
    def output(job_id: str, output_id: str, request: Request):
        return Response(request.app.state.worker.output(job_id, output_id), media_type="video/mp4")

    return app


app = create_app()
