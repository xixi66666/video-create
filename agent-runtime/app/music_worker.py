"""本机 ACE-Step 1.5 音乐生成适配 Worker（无状态 FastAPI 服务）。

工作台只提交固定的四个业务参数；本服务将它们转发给本机 ACE-Step 1.5
REST API（默认 http://127.0.0.1:8001），并把异步结果转换为简单协议：
GET /health、POST /jobs、GET /jobs/{id}、GET /jobs/{id}/audio。

服务不在本地持久化任务，任务编号直接使用 ACE-Step 返回的 task_id；
不接受请求方提供的任意 URL，不跟随重定向，音频只从固定 ACE-Step 源取回。
"""
from __future__ import annotations

from contextlib import asynccontextmanager
import json
import os
import re
from typing import Any, Optional
from urllib.parse import parse_qsl, urlencode, urlsplit

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
import httpx
from starlette.concurrency import run_in_threadpool

MAX_PROMPT_CHARS = 1000
MAX_LYRICS_CHARS = 3000
MIN_DURATION_SECONDS = 10
MAX_DURATION_SECONDS = 180
MAX_AUDIO_BYTES = 50 * 1024 * 1024
MAX_REQUEST_BYTES = 64 * 1024
MAX_JSON_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_RESULT_CHARS = 1_000_000
MAX_ID_CHARS = 128

DEFAULT_ACE_STEP_URL = "http://127.0.0.1:8001"
DEFAULT_WORKER_HOST = "127.0.0.1"
DEFAULT_WORKER_PORT = 8197
ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{1,128}")
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
ALLOWED_JOB_KEYS = frozenset({"prompt", "lyrics", "instrumental", "duration"})
ALLOWED_AUDIO_TYPES = frozenset({"audio/mpeg", "audio/mp3"})

CONNECT_TIMEOUT = 2.0
HEALTH_TIMEOUT = 2.0
SUBMIT_TIMEOUT = 4.0
QUERY_TIMEOUT = 4.0
AUDIO_TIMEOUT = 15.0


class WorkerError(Exception):
    """可直接映射为 HTTP 非 2xx 响应的业务或上游错误。"""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = int(status_code)
        self.message = str(message)


def _clean_message(value: Any, fallback: str, limit: int = 300) -> str:
    """去除控制字符并限制长度，避免把上游日志或敏感内容原样透出。"""
    if not isinstance(value, str):
        return fallback
    characters = []
    for character in value:
        code = ord(character)
        characters.append(" " if code < 0x20 or code == 0x7F else character)
    text = " ".join("".join(characters).split())
    return text[:limit] if text else fallback


def normalize_base_url(value: Any) -> str:
    """只接受无路径、无凭据的本机回环 http(s) 地址。"""
    if not isinstance(value, str) or not value.strip():
        raise ValueError("ACE-Step 地址必须是非空本机 http(s) URL")
    value = value.strip()
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        raise ValueError("ACE-Step 地址格式无效") from None
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").lower()
    if (
        scheme not in ("http", "https")
        or not host
        or parts.username is not None
        or parts.password is not None
        or parts.path not in ("", "/")
        or parts.query
        or parts.fragment
    ):
        raise ValueError("ACE-Step 地址须为无凭据、无路径和查询参数的本机 http(s) URL")
    if host not in LOOPBACK_HOSTS:
        raise ValueError("ACE-Step 地址必须是本机回环地址（127.0.0.1、localhost 或 ::1）")
    if port is not None and not 1 <= port <= 65535:
        raise ValueError("ACE-Step 地址端口无效")
    netloc = f"[{host}]" if ":" in host else host
    if port is not None:
        netloc = f"{netloc}:{port}"
    return f"{scheme}://{netloc}"


def _configured_base_url() -> str:
    for name in ("CREATOR_ACE_STEP_URL", "ACESTEP_API_URL", "ACE_STEP_URL"):
        value = os.getenv(name, "").strip()
        if value:
            return value
    return DEFAULT_ACE_STEP_URL


def _upstream_http_error(status_code: int, action: str) -> WorkerError:
    """上游 HTTP 错误分类：暂时故障 503 可重试，其余永久错误 4xx。"""
    if status_code == 429:
        return WorkerError(503, f"ACE-Step 1.5 {action}队列繁忙，请稍后重试")
    if status_code == 408:
        return WorkerError(503, f"ACE-Step 1.5 {action}超时，请稍后重试")
    if 500 <= status_code <= 599:
        return WorkerError(503, f"ACE-Step 1.5 {action}暂时失败（HTTP {status_code}）")
    if status_code == 413:
        return WorkerError(413, f"ACE-Step 1.5 {action}超过大小上限")
    if status_code == 404:
        return WorkerError(404, f"ACE-Step 1.5 {action}找不到目标")
    if status_code in (401, 403):
        return WorkerError(422, "ACE-Step 1.5 鉴权失败，请检查 ACESTEP_API_KEY")
    return WorkerError(422, f"ACE-Step 1.5 {action}被拒绝（HTTP {status_code}）")


def _looks_like_mp3(data: bytes) -> bool:
    """只接受带 ID3 标签头或 MPEG 帧同步头的字节，避免 HTML/文本冒充音频。"""
    if len(data) < 3:
        return False
    if data[:3] == b"ID3":
        return True
    return data[0] == 0xFF and (data[1] & 0xE0) == 0xE0


def _parse_result_entries(value: Any) -> Optional[list]:
    """安全解析 ACE-Step 的 result 字段（JSON 字符串或列表）。"""
    if isinstance(value, list):
        return value
    if not isinstance(value, str) or not value.strip():
        return None
    if len(value) > MAX_RESULT_CHARS:
        raise WorkerError(413, "ACE-Step 1.5 结果超过大小上限")
    try:
        parsed = json.loads(value)
    except (ValueError, RecursionError):
        return None
    return parsed if isinstance(parsed, list) else None


def _failure_message(entries: Any) -> str:
    if isinstance(entries, list):
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            for key in ("error", "status_message"):
                value = entry.get(key)
                if isinstance(value, str) and value.strip():
                    return _clean_message(value, "音乐生成失败")
    return "音乐生成失败"


class AceStepClient:
    """ACE-Step 1.5 legacy REST API 的固定源适配客户端。"""

    def __init__(self, http: httpx.Client, base_url: Optional[str] = None, api_key: Optional[str] = None):
        self.http = http
        self.base_url = normalize_base_url(base_url if base_url is not None else _configured_base_url())
        self._api_key = api_key

    def _auth_key(self) -> str:
        key = self._api_key if self._api_key is not None else os.getenv("ACESTEP_API_KEY", "")
        if key and any(ord(ch) < 0x20 or ord(ch) > 0x7E for ch in key):
            raise WorkerError(422, "ACESTEP_API_KEY 配置无效")
        return key

    def _headers(self, *, json_body: bool = False, auth: bool = True) -> dict:
        headers = {"Accept": "application/json"}
        if json_body:
            headers["Content-Type"] = "application/json"
        if auth:
            key = self._auth_key()
            if key:
                headers["Authorization"] = f"Bearer {key}"
        return headers

    def _json_request(
        self,
        method: str,
        path: str,
        *,
        payload: Optional[dict] = None,
        timeout: float,
        auth: bool = True,
    ) -> Any:
        url = self.base_url + path
        try:
            response = self.http.request(
                method,
                url,
                json=payload if payload is not None else None,
                headers=self._headers(json_body=payload is not None, auth=auth),
                follow_redirects=False,
                timeout=httpx.Timeout(timeout, connect=CONNECT_TIMEOUT),
            )
        except httpx.TimeoutException:
            raise WorkerError(503, "ACE-Step 1.5 请求超时") from None
        except httpx.HTTPError:
            raise WorkerError(503, "无法连接本机 ACE-Step 1.5") from None
        if 300 <= response.status_code < 400:
            raise WorkerError(422, "ACE-Step 1.5 返回重定向，已拒绝跟随")
        if not 200 <= response.status_code < 300:
            raise _upstream_http_error(response.status_code, "请求")
        if len(response.content) > MAX_JSON_RESPONSE_BYTES:
            raise WorkerError(413, "ACE-Step 1.5 响应过大")
        try:
            body = response.json()
        except (ValueError, RecursionError):
            raise WorkerError(422, "ACE-Step 1.5 返回了无效 JSON") from None
        if not isinstance(body, dict) or type(body.get("code")) is not int or body.get("code") != 200:
            raise WorkerError(422, "ACE-Step 1.5 响应格式无效")
        return body.get("data")

    def health(self) -> tuple[bool, str]:
        try:
            data = self._json_request("GET", "/health", timeout=HEALTH_TIMEOUT, auth=False)
        except WorkerError as error:
            return False, f"ACE-Step 1.5 未就绪：{error.message}"
        if not isinstance(data, dict) or data.get("status") != "ok":
            return False, "ACE-Step 1.5 健康检查未通过"
        if data.get("models_initialized") is True:
            return True, "ACE-Step 1.5 已就绪"
        return True, "ACE-Step 1.5 可达，模型将在首个任务时加载"

    def submit(self, prompt: str, lyrics: str, instrumental: bool, duration: int) -> str:
        # 默认只走 DiT：显式关闭 thinking 与两个 CoT 开关，避免 ACE-Step
        # 自动按默认 0.6B 模型或 vllm 后端初始化/下载 5Hz LM。
        body = {
            "prompt": prompt,
            "lyrics": "" if instrumental else lyrics,
            "thinking": False,
            "use_cot_caption": False,
            "use_cot_language": False,
            "vocal_language": "zh",
            "audio_format": "mp3",
            "audio_duration": duration,
            "batch_size": 1,
        }
        data = self._json_request("POST", "/release_task", payload=body, timeout=SUBMIT_TIMEOUT)
        task_id = data.get("task_id") if isinstance(data, dict) else None
        if not isinstance(task_id, str) or not ID_PATTERN.fullmatch(task_id):
            raise WorkerError(422, "ACE-Step 1.5 未返回有效任务编号")
        return task_id

    def query(self, task_id: str) -> dict:
        data = self._json_request(
            "POST", "/query_result", payload={"task_id_list": [task_id]}, timeout=QUERY_TIMEOUT
        )
        if not isinstance(data, list):
            raise WorkerError(422, "ACE-Step 1.5 查询结果格式无效")
        matched = None
        for item in data:
            if isinstance(item, dict) and item.get("task_id") == task_id:
                if matched is not None:
                    raise WorkerError(422, "ACE-Step 1.5 返回重复任务条目")
                matched = item
        if matched is None:
            raise WorkerError(404, "ACE-Step 1.5 找不到该任务")
        status = matched.get("status")
        if type(status) is not int or status not in (0, 1, 2):
            raise WorkerError(422, "ACE-Step 1.5 任务状态无效")
        entries = _parse_result_entries(matched.get("result"))
        if status == 0:
            if entries is None:
                raise WorkerError(422, "ACE-Step 1.5 运行中结果格式无效")
            if not entries:
                raise WorkerError(404, "ACE-Step 1.5 找不到该任务")
            return {"state": "RUNNING", "message": "音乐生成中", "entries": entries}
        if status == 1:
            if entries is None:
                raise WorkerError(422, "ACE-Step 1.5 成功结果格式无效")
            return {"state": "SUCCEEDED", "message": "音乐已生成", "entries": entries}
        return {"state": "FAILED", "message": _failure_message(entries), "entries": entries or []}

    def _same_origin(self, file_parts) -> bool:
        base_parts = urlsplit(self.base_url)
        try:
            file_port = file_parts.port
        except ValueError:
            return False
        base_port = base_parts.port
        file_scheme = file_parts.scheme.lower()
        base_scheme = base_parts.scheme.lower()
        file_host = (file_parts.hostname or "").lower()
        base_host = (base_parts.hostname or "").lower()
        if file_scheme != base_scheme or file_host != base_host:
            return False
        default_port = 443 if file_scheme == "https" else 80
        return (file_port if file_port is not None else default_port) == (
            base_port if base_port is not None else default_port
        )

    def audio_download_url(self, file_ref: str) -> str:
        """把 ACE-Step 结果中的音频引用收敛到固定源的 /v1/audio。"""
        if not isinstance(file_ref, str) or not file_ref or len(file_ref) > 8192:
            raise WorkerError(422, "ACE-Step 1.5 音频地址无效")
        if any(ord(ch) <= 0x20 or ord(ch) == 0x7F or ch == "\\" for ch in file_ref):
            raise WorkerError(422, "ACE-Step 1.5 音频地址无效")
        try:
            parts = urlsplit(file_ref)
        except ValueError:
            raise WorkerError(422, "ACE-Step 1.5 音频地址无效") from None
        if parts.fragment:
            raise WorkerError(422, "ACE-Step 1.5 音频地址无效")
        if parts.scheme or parts.netloc:
            if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
                raise WorkerError(422, "ACE-Step 1.5 音频地址无效")
            if parts.username is not None or parts.password is not None:
                raise WorkerError(422, "ACE-Step 1.5 音频地址无效")
            if not self._same_origin(parts):
                raise WorkerError(422, "ACE-Step 1.5 音频地址不在固定源内")
        if parts.path != "/v1/audio":
            raise WorkerError(422, "ACE-Step 1.5 音频地址不是固定下载端点")
        pairs = parse_qsl(parts.query, keep_blank_values=True)
        if len(pairs) != 1 or pairs[0][0] != "path":
            raise WorkerError(422, "ACE-Step 1.5 音频地址参数无效")
        path_value = pairs[0][1]
        if not path_value or len(path_value) > 4096:
            raise WorkerError(422, "ACE-Step 1.5 音频路径无效")
        if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in path_value):
            raise WorkerError(422, "ACE-Step 1.5 音频路径无效")
        if ".." in re.split(r"[\\/]+", path_value):
            raise WorkerError(422, "ACE-Step 1.5 音频路径无效")
        if not path_value.lower().endswith(".mp3"):
            raise WorkerError(422, "ACE-Step 1.5 未返回 MP3 音频路径")
        return f"{self.base_url}/v1/audio?{urlencode({'path': path_value})}"

    def download_audio(self, url: str) -> bytes:
        headers = {"Accept": "audio/mpeg", "Accept-Encoding": "identity"}
        key = self._auth_key()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        try:
            with self.http.stream(
                "GET",
                url,
                headers=headers,
                follow_redirects=False,
                timeout=httpx.Timeout(AUDIO_TIMEOUT, connect=CONNECT_TIMEOUT),
            ) as response:
                if 300 <= response.status_code < 400:
                    raise WorkerError(422, "ACE-Step 1.5 音频地址返回重定向，已拒绝跟随")
                if response.status_code != 200:
                    raise _upstream_http_error(response.status_code, "音频下载")
                content_type = (response.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
                if content_type not in ALLOWED_AUDIO_TYPES:
                    raise WorkerError(422, "ACE-Step 1.5 未返回 MP3 音频")
                content_length = response.headers.get("content-length")
                if isinstance(content_length, str) and content_length.strip().isdigit():
                    if int(content_length.strip()) > MAX_AUDIO_BYTES:
                        raise WorkerError(413, "ACE-Step 1.5 音频超过 50 MiB 上限")
                data = bytearray()
                for chunk in response.iter_bytes():
                    if len(data) + len(chunk) > MAX_AUDIO_BYTES:
                        raise WorkerError(413, "ACE-Step 1.5 音频超过 50 MiB 上限")
                    data.extend(chunk)
                if not data:
                    raise WorkerError(422, "ACE-Step 1.5 返回了空音频")
                audio = bytes(data)
                if not _looks_like_mp3(audio):
                    raise WorkerError(422, "ACE-Step 1.5 返回的音频不是有效 MP3")
                return audio
        except WorkerError:
            raise
        except httpx.TimeoutException:
            raise WorkerError(503, "ACE-Step 1.5 音频下载超时") from None
        except (httpx.HTTPError, httpx.StreamError):
            raise WorkerError(503, "无法连接本机 ACE-Step 1.5") from None


def _require_task_id(value: Any) -> str:
    if not isinstance(value, str) or not ID_PATTERN.fullmatch(value):
        raise WorkerError(422, "任务编号须为 1 至 128 位字母、数字、下划线或短横线")
    return value


def _reject_json_constant(value: str):
    raise ValueError("invalid JSON constant: " + value)


def parse_job_request(raw: bytes) -> dict:
    """严格校验 POST /jobs 的四个参数。"""
    if not isinstance(raw, (bytes, bytearray)) or not raw:
        raise WorkerError(400, "请求体须为 JSON 对象")
    if len(raw) > MAX_REQUEST_BYTES:
        raise WorkerError(413, "请求体过大")
    try:
        body = json.loads(bytes(raw), parse_constant=_reject_json_constant)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise WorkerError(400, "请求体不是有效 JSON") from None
    if not isinstance(body, dict):
        raise WorkerError(422, "请求体须为 JSON 对象")
    if set(body) - ALLOWED_JOB_KEYS:
        raise WorkerError(422, "仅支持 prompt、lyrics、instrumental、duration 四个参数")
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise WorkerError(422, "prompt 必填且不能为空")
    if len(prompt) > MAX_PROMPT_CHARS:
        raise WorkerError(422, "prompt 最长 1000 字符")
    if "\x00" in prompt:
        raise WorkerError(422, "prompt 包含无效字符")
    instrumental = body.get("instrumental")
    if type(instrumental) is not bool:
        raise WorkerError(422, "instrumental 须为布尔值")
    duration = body.get("duration")
    if type(duration) is not int or not MIN_DURATION_SECONDS <= duration <= MAX_DURATION_SECONDS:
        raise WorkerError(422, "duration 须为 10 至 180 的整数秒")
    if "lyrics" in body:
        lyrics = body["lyrics"]
        if not isinstance(lyrics, str):
            raise WorkerError(422, "lyrics 须为字符串")
    elif instrumental:
        lyrics = ""
    else:
        raise WorkerError(422, "非纯音乐必须提供 lyrics")
    if len(lyrics) > MAX_LYRICS_CHARS:
        raise WorkerError(422, "lyrics 最长 3000 字符")
    if "\x00" in lyrics:
        raise WorkerError(422, "lyrics 包含无效字符")
    if instrumental:
        if lyrics != "":
            raise WorkerError(422, "纯音乐时 lyrics 必须为空")
    elif not lyrics.strip():
        raise WorkerError(422, "非纯音乐时 lyrics 必填且不能为空")
    return {"prompt": prompt, "lyrics": lyrics, "instrumental": instrumental, "duration": duration}


def _single_audio_file(entries: Any) -> str:
    if not isinstance(entries, list) or not entries:
        raise WorkerError(422, "ACE-Step 1.5 成功结果缺少音频")
    files = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        value = entry.get("file")
        if value is None or value == "":
            continue
        if not isinstance(value, str):
            raise WorkerError(422, "ACE-Step 1.5 音频地址无效")
        files.append(value)
    if len(files) != 1:
        raise WorkerError(422, "ACE-Step 1.5 未返回唯一音频文件")
    return files[0]


class MusicWorker:
    """无状态音乐任务外观：每次查询都直接访问 ACE-Step。"""

    def __init__(self, client: AceStepClient):
        self.client = client

    def health(self) -> dict:
        ready, message = self.client.health()
        return {"ready": ready, "message": message}

    def submit(self, raw: bytes) -> dict:
        job = parse_job_request(raw)
        task_id = self.client.submit(
            job["prompt"], job["lyrics"], job["instrumental"], job["duration"]
        )
        return {"id": task_id}

    def status(self, task_id: str) -> dict:
        result = self.client.query(_require_task_id(task_id))
        return {"status": result["state"], "message": result["message"]}

    def audio(self, task_id: str) -> bytes:
        result = self.client.query(_require_task_id(task_id))
        if result["state"] == "RUNNING":
            raise WorkerError(409, "音乐尚未生成完成")
        if result["state"] == "FAILED":
            raise WorkerError(409, "原音乐任务已失败，不能获取音频")
        file_ref = _single_audio_file(result["entries"])
        return self.client.download_audio(self.client.audio_download_url(file_ref))


def create_app(client: Optional[AceStepClient] = None) -> FastAPI:
    owned_http = None
    if client is None:
        base_url = normalize_base_url(_configured_base_url())
        owned_http = httpx.Client(
            follow_redirects=False,
            trust_env=False,
            timeout=httpx.Timeout(QUERY_TIMEOUT, connect=CONNECT_TIMEOUT),
        )
        client = AceStepClient(owned_http, base_url=base_url)
    worker = MusicWorker(client)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            yield
        finally:
            if owned_http is not None:
                owned_http.close()

    app = FastAPI(
        title="Creator Music Worker",
        version="0.1",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.music_worker = worker

    @app.exception_handler(WorkerError)
    async def worker_error_handler(_request: Request, error: WorkerError):
        return JSONResponse({"detail": error.message}, status_code=error.status_code)

    @app.get("/health")
    def health(request: Request):
        return request.app.state.music_worker.health()

    @app.post("/jobs")
    async def create_job(request: Request):
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > MAX_REQUEST_BYTES:
                raise WorkerError(413, "请求体过大")
            raw.extend(chunk)
        return await run_in_threadpool(request.app.state.music_worker.submit, bytes(raw))

    @app.get("/jobs/{job_id}")
    def job_status(job_id: str, request: Request):
        return request.app.state.music_worker.status(job_id)

    @app.get("/jobs/{job_id}/audio")
    def job_audio(job_id: str, request: Request):
        audio = request.app.state.music_worker.audio(job_id)
        return Response(content=audio, media_type="audio/mpeg")

    return app


def main() -> None:
    import uvicorn

    host = (os.getenv("CREATOR_MUSIC_WORKER_HOST", "").strip() or DEFAULT_WORKER_HOST)
    if host not in LOOPBACK_HOSTS:
        raise SystemExit("CREATOR_MUSIC_WORKER_HOST 只能是本机回环地址")
    port_text = os.getenv("CREATOR_MUSIC_WORKER_PORT", "").strip() or str(DEFAULT_WORKER_PORT)
    try:
        port = int(port_text)
    except ValueError:
        raise SystemExit("CREATOR_MUSIC_WORKER_PORT 无效") from None
    if not 1 <= port <= 65535:
        raise SystemExit("CREATOR_MUSIC_WORKER_PORT 无效")
    uvicorn.run(app, host=host, port=port, log_level="warning", access_log=False)


app = create_app()


if __name__ == "__main__":
    main()
