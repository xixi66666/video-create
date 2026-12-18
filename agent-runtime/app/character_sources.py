"""智能个人素材库：可信搜索线索与授权直链音视频的受限下载。

搜索复用 research_tools，受 CREATOR_RESEARCH_ENABLED 约束且不调用付费搜索提供方；
直链下载另需 CREATOR_CHARACTER_DOWNLOAD_ENABLED=true 与
CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS（逗号分隔的精确主机名）。
"""
import hashlib
import http.client
import ipaddress
import json
import math
import os
import re
import ssl
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit, urlunsplit

from . import research_tools

SEARCH_KINDS = {"voice", "portrait"}
MAX_QUERY = 300
MAX_URL = 2048
MAX_RIGHTS_NOTE = 1000
MAX_RESULTS = 10
MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
MAX_EXTRACT_SECONDS = 24 * 60 * 60
DOWNLOAD_TIMEOUT = 60.0
DOWNLOAD_SWITCH = "CREATOR_CHARACTER_DOWNLOAD_ENABLED"
DOWNLOAD_ALLOWED_HOSTS = "CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS"
SEARCH_NOTE = "搜索结果是未核验线索；其他网页仅作候选，不会自动下载；仅允许列表内公开 HTTPS 音视频直链可在确认授权后提取。"
PLAYLIST_SUFFIXES = (".m3u", ".m3u8", ".pls", ".xspf", ".mpd", ".ism", ".isml", ".f4m")
PLAYLIST_TYPES = {
    "application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl",
    "audio/x-mpegurl", "video/x-mpegurl", "application/dash+xml",
}
HOST_PATTERN = re.compile(r"[a-z0-9.-]+")
IPV4_LIKE = re.compile(r"\d{1,3}(\.\d{1,3}){3}")


class CharacterSourceError(ValueError):
    """可安全展示给操作者的错误，不包含凭据或目标敏感参数。"""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _has_control(value):
    return any(ord(char) < 32 or ord(char) == 127 for char in value)


def _clean_text(value, limit):
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())[:limit]


def _private_hostname(host):
    return (host in {"localhost", "localhost.localdomain"} or "." not in host
            or host.endswith((".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet")))


def _candidate_url(value):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if (not value or len(value) > MAX_URL or _has_control(value) or any(char.isspace() for char in value)
            or "\\" in value):
        return None
    try:
        parts = urlsplit(value)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        return None
    scheme = parts.scheme.lower()
    if scheme not in {"http", "https"} or not host or parts.fragment:
        return None
    if parts.username is not None or parts.password is not None:
        return None
    if port not in (None, 80 if scheme == "http" else 443):
        return None
    if (not HOST_PATTERN.fullmatch(host) or host.startswith(".") or host.endswith(".")
            or ".." in host or _private_hostname(host) or IPV4_LIKE.fullmatch(host)
            or any(not label or label.startswith("-") or label.endswith("-") for label in host.split("."))):
        return None
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        return None
    return urlunsplit((scheme, host, parts.path or "/", parts.query, ""))


def search_characters(query, kind, confirmed):
    if confirmed is not True:
        raise CharacterSourceError("请先确认由你主动发起本次外部素材搜索", 403)
    if kind not in SEARCH_KINDS:
        raise CharacterSourceError("素材类型须为声音或肖像", 400)
    if not isinstance(query, str) or _has_control(query):
        raise CharacterSourceError("搜索关键词须为 1–300 字且不能包含控制字符", 400)
    query = query.strip()
    if not query or len(query) > MAX_QUERY:
        raise CharacterSourceError("搜索关键词须为 1–300 字且不能包含控制字符", 400)
    if os.getenv("CREATOR_RESEARCH_ENABLED", "false").lower() != "true":
        raise CharacterSourceError("研究工具未启用，无法搜索外部素材线索", 503)
    if os.getenv("CREATOR_RESEARCH_PROVIDER", "").strip().lower() == "deepseek":
        raise CharacterSourceError("素材库搜索不使用付费搜索提供方，请配置部署者可信搜索服务", 503)
    try:
        response = research_tools.search_research_sources.invoke({"query": query})
    except research_tools.ResearchError as exc:
        message = str(exc)
        status = 503 if "未启用" in message or "未配置" in message else 400
        raise CharacterSourceError(message, status) from None
    except Exception:
        raise CharacterSourceError("可信搜索请求失败，请检查研究工具配置", 503) from None
    results = response.get("results") if isinstance(response, dict) else None
    if not isinstance(results, list):
        raise CharacterSourceError("可信搜索响应不符合约定", 503)
    items, seen = [], set()
    for item in results:
        if len(items) >= MAX_RESULTS:
            break
        if not isinstance(item, dict):
            continue
        url = _candidate_url(item.get("url"))
        if not url or url in seen:
            continue
        title = item.get("title")
        snippet = item.get("snippet")
        if not isinstance(title, str) or not isinstance(snippet, str):
            continue
        items.append({"title": _clean_text(title, 500), "url": url, "snippet": _clean_text(snippet, 2000)})
        seen.add(url)
    return {"results": items, "note": SEARCH_NOTE}


def validate_authorization(rights_note, voice_allowed):
    if voice_allowed is not True:
        raise CharacterSourceError("请先确认已获得该素材用于声音角色的授权", 403)
    if not isinstance(rights_note, str):
        raise CharacterSourceError("请填写素材权利说明", 400)
    if any((ord(char) < 32 and char not in "\r\n\t") or ord(char) == 127 for char in rights_note):
        raise CharacterSourceError("权利说明不能包含控制字符", 400)
    note = " ".join(rights_note.split())
    if not note or len(note) > MAX_RIGHTS_NOTE:
        raise CharacterSourceError("权利说明须为 1–1000 字", 400)
    return note


def _finite_seconds(value):
    if isinstance(value, bool):
        raise CharacterSourceError("时间范围无效：须为有限数字秒数", 400)
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise CharacterSourceError("时间范围无效：须为有限数字秒数", 400) from None
    if not math.isfinite(number):
        raise CharacterSourceError("时间范围无效：须为有限数字秒数", 400)
    return number


def validate_extract_times(data):
    start = seconds = None
    if data.get("start") is not None:
        start = _finite_seconds(data.get("start"))
        if start < 0 or start >= MAX_EXTRACT_SECONDS:
            raise CharacterSourceError("时间范围无效：起点须在 0 至 86400 秒内", 400)
    if data.get("seconds") is not None:
        seconds = _finite_seconds(data.get("seconds"))
        if seconds < 10 or seconds > MAX_EXTRACT_SECONDS:
            raise CharacterSourceError("时间范围无效：处理时长须在 10 至 86400 秒内", 400)
    if (start or 0.0) + (seconds or 0.0) > MAX_EXTRACT_SECONDS:
        raise CharacterSourceError("时间范围无效：起止范围不能超过 86400 秒", 400)
    return start, seconds


def safe_source_url(source):
    if not isinstance(source, str) or not source.strip() or _has_control(source) or "\\" in source:
        raise CharacterSourceError("来源链接无效，无法保存授权记录", 400)
    source = source.strip()
    if any(char.isspace() for char in source):
        raise CharacterSourceError("来源链接无效，无法保存授权记录", 400)
    try:
        parts = urlsplit(source)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        raise CharacterSourceError("来源链接无效，无法保存授权记录", 400) from None
    if (parts.scheme.lower() != "https" or not host or parts.username is not None
            or parts.password is not None or port not in (None, 443)
            or not HOST_PATTERN.fullmatch(host) or host.startswith(".") or host.endswith(".")
            or ".." in host or _private_hostname(host) or IPV4_LIKE.fullmatch(host)):
        raise CharacterSourceError("来源链接无效，无法保存授权记录", 400)
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise CharacterSourceError("来源链接无效，无法保存授权记录", 400)
    return urlunsplit(("https", host, parts.path or "/", "", ""))


def build_provenance(source, rights_note):
    note = validate_authorization(rights_note, True)
    return {
        "source": {"url": safe_source_url(source)},
        "rightsNote": note,
        "voiceAllowed": True,
        "authorizedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def apply_manifest_provenance(role_dir, provenance, original):
    if not isinstance(provenance, dict):
        raise CharacterSourceError("授权记录无效，无法保存角色", 400)
    note = validate_authorization(provenance.get("rightsNote"), provenance.get("voiceAllowed"))
    source_url = safe_source_url((provenance.get("source") or {}).get("url")
                                 if isinstance(provenance.get("source"), dict) else None)
    authorized_at = provenance.get("authorizedAt")
    if not isinstance(authorized_at, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", authorized_at):
        raise CharacterSourceError("授权时间无效，无法保存角色", 400)
    if not isinstance(original, (bytes, bytearray)) or not original:
        raise CharacterSourceError("缺少授权素材原件，无法保存来源记录", 400)
    role_dir = Path(role_dir)
    manifest_path = role_dir / "manifest.json"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise CharacterSourceError("提取结果缺少角色清单，无法保存授权记录", 400) from None
    if not isinstance(manifest, dict) or manifest.get("character_id") != role_dir.name:
        raise CharacterSourceError("角色清单与目录不一致，无法保存授权记录", 400)
    manifest["source"] = {"url": source_url}
    manifest["rightsNote"] = note
    manifest["voiceAllowed"] = True
    manifest["authorizedAt"] = authorized_at
    manifest["originalSha256"] = hashlib.sha256(bytes(original)).hexdigest()
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=role_dir, delete=False) as temp:
            temp_path = Path(temp.name)
            json.dump(manifest, temp, ensure_ascii=False, indent=2)
        os.replace(temp_path, manifest_path)
    except OSError:
        raise CharacterSourceError("角色清单写入失败，无法保存授权记录", 400) from None
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def _download_config():
    if os.getenv(DOWNLOAD_SWITCH, "false").lower() != "true":
        raise CharacterSourceError("素材直链下载未开启，请先配置下载开关", 503)
    hosts = {item.strip().lower() for item in os.getenv(DOWNLOAD_ALLOWED_HOSTS, "").split(",") if item.strip()}
    if not hosts:
        raise CharacterSourceError("未配置素材直链下载允许的主机", 503)
    return hosts


def _download_url(source, hosts):
    if not isinstance(source, str) or not source.strip() or len(source) > MAX_URL or _has_control(source):
        raise CharacterSourceError("请输入有效的 HTTPS 音视频直链", 400)
    source = source.strip()
    if any(char.isspace() for char in source) or "\\" in source:
        raise CharacterSourceError("请输入有效的 HTTPS 音视频直链", 400)
    try:
        parts = urlsplit(source)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        raise CharacterSourceError("请输入有效的 HTTPS 音视频直链", 400) from None
    if (parts.scheme.lower() != "https" or not host or parts.username is not None
            or parts.password is not None or port not in (None, 443) or parts.fragment
            or not HOST_PATTERN.fullmatch(host) or host.startswith(".") or host.endswith(".")
            or ".." in host):
        raise CharacterSourceError("仅支持无登录凭据、无片段的公开 HTTPS 音视频直链", 400)
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise CharacterSourceError("不允许直接访问 IP 地址", 400)
    if _private_hostname(host):
        raise CharacterSourceError("不允许访问本机或内网域名", 400)
    if host not in hosts:
        raise CharacterSourceError("目标主机不在下载允许列表", 403)
    path = unquote(parts.path or "").lower()
    if any(path.endswith(suffix) for suffix in PLAYLIST_SUFFIXES):
        raise CharacterSourceError("不能读取播放列表或流媒体清单，请使用自包含音视频直链", 400)
    return parts, host


def _resolve_public(host):
    try:
        return research_tools._public_address(host)
    except research_tools.ResearchError as exc:
        raise CharacterSourceError(str(exc), 400) from None


def check_extract_source(source):
    hosts = _download_config()
    parts, host = _download_url(source, hosts)
    _resolve_public(host)
    return parts, host


def _playlist_content(head):
    text = head.lstrip().lower()
    return (text.startswith((b"#extm3u", b"#extinf", b"[playlist]", b"<playlist", b"<?xml"))
            or b"<mpd" in text[:64] or b"#ext-x-" in text)


def _html_content(head):
    text = head.lstrip().lower()
    return text.startswith((b"<!doctype html", b"<html", b"<head", b"<body", b"<script", b"<!--"))


def _mpeg_audio_or_aac(head):
    if len(head) < 2 or head[0] != 0xFF or (head[1] & 0xE0) != 0xE0:
        return False
    layer = (head[1] >> 1) & 0x03
    if layer == 0:
        if len(head) < 3:
            return False
        return ((head[2] >> 2) & 0x0F) != 0x0F
    if len(head) < 4 or ((head[1] >> 3) & 0x03) == 0x01:
        return False
    bitrate = (head[2] >> 4) & 0x0F
    rate = (head[2] >> 2) & 0x03
    return bitrate not in (0, 15) and rate != 3


def _looks_like_media(head):
    if head.startswith(b"ID3") or head.startswith((b"OggS", b"fLaC", b"\x1a\x45\xdf\xa3")):
        return True
    if len(head) >= 12 and head.startswith(b"RIFF") and head[8:12] in {b"WAVE", b"AVI "}:
        return True
    if len(head) >= 12 and head.startswith(b"FORM") and head[8:12] in {b"AIFF", b"AIFC"}:
        return True
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return True
    if head.startswith(b"\x30\x26\xb2\x75\x8e\x66\xcf\x11\xa6\xd9\x00\xaa\x00\x62\xce\x6c"):
        return True
    if _mpeg_audio_or_aac(head):
        return True
    if len(head) >= 189 and head[0] == 0x47 and head[188] == 0x47 and (len(head) < 377 or head[376] == 0x47):
        return True
    return False


def validate_media_bytes(data):
    head = bytes(data[:512])
    if _playlist_content(head):
        raise CharacterSourceError("不能读取播放列表或流媒体清单，请使用自包含音视频直链", 400)
    if _html_content(head):
        raise CharacterSourceError("仅支持直接返回音视频文件的直链，网页链接仅作候选", 400)
    if not _looks_like_media(head):
        raise CharacterSourceError("文件内容不是受支持的自包含音视频格式", 400)


def _check_content_type(content_type):
    if not content_type:
        raise CharacterSourceError("响应缺少音视频类型，无法确认是直链媒体", 400)
    if content_type in PLAYLIST_TYPES or "mpegurl" in content_type or content_type.endswith("+xml"):
        raise CharacterSourceError("不能读取播放列表或流媒体清单，请使用自包含音视频直链", 400)
    if not (content_type.startswith(("audio/", "video/"))
            or content_type in {"application/ogg", "application/x-matroska"}):
        raise CharacterSourceError("仅支持直接返回音视频文件的直链，网页链接仅作候选", 400)


def _fetch_media(host, address, parts):
    connection = research_tools._PinnedHTTPSConnection(host, address, DOWNLOAD_TIMEOUT)
    deadline = time.monotonic() + DOWNLOAD_TIMEOUT
    try:
        path = urlunsplit(("", "", parts.path or "/", parts.query, ""))
        connection.request("GET", path, headers={
            "Accept": "audio/*,video/*", "Accept-Encoding": "identity",
            "User-Agent": "CreatorCharacterLibrary/1.0",
        })
        response = connection.getresponse()
        if response.status != 200:
            raise CharacterSourceError("目标返回非 200 状态；不跟随重定向", 400)
        if response.getheader("Content-Encoding", "identity").lower() not in ("", "identity"):
            raise CharacterSourceError("不支持压缩响应", 400)
        raw_length = response.getheader("Content-Length")
        expected = None
        if raw_length:
            try:
                expected = int(raw_length)
            except ValueError:
                raise CharacterSourceError("响应长度不合法", 400) from None
            if expected < 0 or expected > MAX_DOWNLOAD_BYTES:
                raise CharacterSourceError("音视频文件超过大小上限", 413)
        content_type = response.getheader("Content-Type", "").split(";", 1)[0].strip().lower()
        _check_content_type(content_type)
        data = bytearray()
        checked = False
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise CharacterSourceError("下载超时，请稍后重试", 504)
            sock = getattr(connection, "sock", None)
            if sock:
                sock.settimeout(left)
            chunk = response.read1(min(65536, MAX_DOWNLOAD_BYTES + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > MAX_DOWNLOAD_BYTES:
                raise CharacterSourceError("音视频文件超过大小上限", 413)
            if not checked and len(data) >= 512:
                validate_media_bytes(data)
                checked = True
        raw = bytes(data)
        if not raw:
            raise CharacterSourceError("下载内容为空", 400)
        validate_media_bytes(raw)
        if expected is not None and len(raw) != expected:
            raise CharacterSourceError("响应长度与声明不一致", 400)
        return raw
    except CharacterSourceError:
        raise
    except research_tools.ResearchError as exc:
        raise CharacterSourceError(str(exc), 400) from None
    except (OSError, http.client.HTTPException, ssl.SSLError, UnicodeError):
        raise CharacterSourceError("下载失败或超时，请检查目标是否可公开访问", 504) from None
    finally:
        connection.close()


def download_media(source):
    hosts = _download_config()
    parts, host = _download_url(source, hosts)
    address = _resolve_public(host)
    return _fetch_media(host, address, parts)
