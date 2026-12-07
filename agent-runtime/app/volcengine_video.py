"""火山引擎视觉 OpenAPI 异步视频协议。"""
import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import re
from time import monotonic
from urllib.parse import urlsplit

import httpx

PROTOCOL = "VOLCENGINE_VISUAL_VIDEO"
HOST = "visual.volcengineapi.com"
API_VERSION = "2022-08-31"
SCOPE = "cn-north-1/cv/request"
ASPECT_RATIOS = ("16:9", "4:3", "1:1", "3:4", "9:16", "21:9")
DURATIONS = (5, 10)
MAX_PROMPT_CHARS = 800
MAX_IMAGE_BYTES = 4_700_000
MAX_VIDEO_BYTES = 50 * 1024 * 1024


class ProviderError(Exception):
    def __init__(self, message, *, rejected=False):
        super().__init__(message)
        self.rejected = rejected


@dataclass(frozen=True)
class VideoModel:
    id: str
    name: str
    protocol: str
    remote_id: str
    access_key_ref: str
    secret_key_ref: str
    cents_per_second: int
    output_domains: tuple[str, ...]

    @classmethod
    def from_config(cls, config):
        refs = config["credentialRef"]
        domains = config["outputDomains"]
        price = config["maxCentsPerSecond"]
        if not (
            re.fullmatch(r"[A-Za-z0-9_-]{1,90}", config["id"])
            and 0 < len(config["name"].strip()) <= 80
            and config["protocol"] == PROTOCOL
            and re.fullmatch(r"[A-Za-z0-9_-]{1,200}", config["remoteModelId"])
            and set(refs) == {"accessKeyId", "secretAccessKey"}
            and all(re.fullmatch(r"[A-Z][A-Z0-9_]{1,79}", ref) for ref in refs.values())
            and type(price) is int and 0 < price <= 10_000_000
            and isinstance(domains, list) and 0 < len(domains) <= 16
            and all(re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+", domain)
                    and len(domain) <= 253 for domain in domains)
        ):
            raise ValueError("media.models 配置无效")
        return cls(config["id"], config["name"].strip(), config["protocol"], config["remoteModelId"],
                   refs["accessKeyId"], refs["secretAccessKey"], price, tuple(domains))

    def credentials(self):
        access_key = os.getenv(self.access_key_ref, "")
        secret_key = os.getenv(self.secret_key_ref, "")
        if not re.fullmatch(r"[A-Za-z0-9+=_-]{1,256}", access_key) or not secret_key.strip():
            raise ProviderError("视频模型缺少有效的环境变量凭据")
        return access_key, secret_key

    def public(self):
        return {
            "id": self.id, "name": self.name, "protocol": self.protocol, "remoteModelId": self.remote_id,
            "mediaKind": "VIDEO", "maxCount": 1, "supportsSeed": True, "supportsCancel": False,
            "maxPromptChars": MAX_PROMPT_CHARS, "maxReferenceBytes": MAX_IMAGE_BYTES,
            "referenceRoles": ["FIRST_FRAME"], "durationSeconds": list(DURATIONS),
            "aspectRatios": list(ASPECT_RATIOS), "maxCentsPerSecond": self.cents_per_second,
        }


def signed_headers(query, body, access_key, secret_key, timestamp):
    date = timestamp.strftime("%Y%m%dT%H%M%SZ")
    short_date = date[:8]
    payload_hash = hashlib.sha256(body).hexdigest()
    headers = {
        "content-type": "application/json", "host": HOST,
        "x-content-sha256": payload_hash, "x-date": date,
    }
    signed = ";".join(headers)
    canonical_headers = "".join(f"{key}:{value}\n" for key, value in headers.items())
    canonical = "\n".join(("POST", "/", query, canonical_headers, signed, payload_hash))
    scope = f"{short_date}/{SCOPE}"
    to_sign = "\n".join(("HMAC-SHA256", date, scope, hashlib.sha256(canonical.encode()).hexdigest()))
    key = secret_key.encode()
    for part in scope.split("/"):
        key = hmac.digest(key, part.encode(), "sha256")
    signature = hmac.digest(key, to_sign.encode(), "sha256").hex()
    headers["authorization"] = (
        f"HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed}, Signature={signature}"
    )
    return headers


class VolcengineVideo:
    def __init__(self, http):
        self.http = http

    @staticmethod
    def prepare(model, prompt, duration, aspect_ratio, seed, image):
        body = {"req_key": model.remote_id, "prompt": prompt, "frames": 24 * duration + 1}
        if image is not None:
            body["binary_data_base64"] = [base64.b64encode(image).decode("ascii")]
        else:
            body["aspect_ratio"] = aspect_ratio
        if seed is not None:
            body["seed"] = seed
        return body

    def submit(self, model, body):
        data = self._call(model, "CVSync2AsyncSubmitTask", body)
        task_id = data.get("task_id")
        if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", task_id):
            raise ProviderError("即梦响应缺少任务编号，需核对原请求")
        return task_id

    def query(self, model, task_id):
        return self._call(model, "CVSync2AsyncGetResult", {"req_key": model.remote_id, "task_id": task_id})

    def _call(self, model, action, payload):
        query = f"Action={action}&Version={API_VERSION}"
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
        access_key, secret_key = model.credentials()
        try:
            headers = signed_headers(query, body, access_key, secret_key, datetime.now(timezone.utc))
            response = self.http.post(f"https://{HOST}/?{query}", content=body, headers=headers)
        except httpx.HTTPError:
            raise ProviderError("即梦接口连接中断，请核对原任务") from None
        try:
            result = response.json()
        except ValueError:
            result = {}
        if not isinstance(result, dict):
            result = {}
        code = result.get("code")
        if response.is_success and code == 10000 and isinstance(result.get("data"), dict):
            return result["data"]
        metadata = result.get("ResponseMetadata")
        request_id = result.get("request_id") or (metadata.get("RequestId") if isinstance(metadata, dict) else None)
        suffix = f"，请求编号 {request_id}" if isinstance(request_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,96}", request_id) else ""
        if response.status_code in (401, 403):
            reason = "鉴权或模型开通失败"
        elif response.status_code == 429 or code in (50429, 50430):
            reason = "请求频率或并发达到限制"
        elif code in (50411, 50412, 50413, 50516, 50518, 50519, 50522):
            reason = "输入或输出未通过即梦审核"
        else:
            reason = "请求失败"
        status = response.status_code
        detail = f"HTTP {status}" + (f" / {code}" if type(code) is int else "")
        rejected = (action == "CVSync2AsyncSubmitTask" and 400 <= status < 500 and status != 408
                    or type(code) is int and code in (50411, 50412, 50413, 50516, 50518, 50519, 50522))
        raise ProviderError(f"即梦{reason}（{detail}{suffix}）", rejected=rejected)

    def download(self, model, raw_url):
        try:
            url = urlsplit(raw_url)
            host = url.hostname
            allowed = host and any(host == domain or host.endswith("." + domain) for domain in model.output_domains)
            if url.scheme != "https" or not allowed or url.port not in (None, 443) or url.username is not None or url.fragment:
                raise ValueError
        except (AttributeError, TypeError, ValueError):
            raise ProviderError("即梦回传的视频地址未通过域名核对") from None
        try:
            deadline = monotonic() + 45
            with self.http.stream("GET", raw_url) as response:
                response.raise_for_status()
                media_type = response.headers.get("Content-Type", "").split(";")[0].lower()
                if media_type not in {"video/mp4", "application/octet-stream"}:
                    raise ProviderError("即梦回传的原件类型不是 MP4")
                content = bytearray()
                for chunk in response.iter_bytes():
                    if monotonic() > deadline:
                        raise ProviderError("即梦视频下载超时，可重新查询原任务")
                    if len(content) + len(chunk) > MAX_VIDEO_BYTES:
                        raise ProviderError("即梦视频超过 50 MB 回收上限")
                    content.extend(chunk)
        except (httpx.HTTPError, httpx.InvalidURL):
            raise ProviderError("即梦视频下载失败，可重新查询原任务") from None
        if content[4:8] != b"ftyp":
            raise ProviderError("即梦回传的原件不是有效 MP4")
        return bytes(content)
