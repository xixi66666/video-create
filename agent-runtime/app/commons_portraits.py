"""Wikimedia Commons 公开肖像图片的受限搜索与只读获取。

默认关闭，仅在显式选择 provider='commons' 或调用 portrait_fetch 且 confirmed=true 时联网。
只访问 commons.wikimedia.org、upload.wikimedia.org 与 thumb.wikimedia.org，仅接受
CC0 或明确公有领域、不超过 2 MB 的 JPEG/PNG 图片。
"""
import base64
import hashlib
import html
import http.client
import json
import os
import re
import ssl
import sys
import time
import zlib
from html.parser import HTMLParser
from urllib.parse import quote, unquote, urlencode, urlsplit

from . import research_tools

SWITCH = "CREATOR_COMMONS_PORTRAITS_ENABLED"
API_HOST = "commons.wikimedia.org"
API_PATH = "/w/api.php"
IMAGE_HOSTS = {"upload.wikimedia.org", "thumb.wikimedia.org"}
SOURCE_PAGE_PREFIX = "https://commons.wikimedia.org/wiki/"
MAX_QUERY = 300
MAX_URL = 2048
MAX_PATH = 1024
MAX_RESULTS = 10
SEARCH_LIMIT = 20
MAX_IMAGE_BYTES = 2 * 1024 * 1024
MAX_API_BYTES = 512 * 1024
MAX_DIMENSION = 10000
MAX_PIXELS = 40_000_000
API_TIMEOUT = 8.0
IMAGE_TIMEOUT = 15.0
USER_AGENT = "CreatorCommonsPortrait/1.0 (local creator workbench; anonymous read-only)"
ALLOWED_TYPES = {"image/jpeg", "image/png"}
METADATA_FIELDS = ("LicenseShortName|License|UsageTerms|Artist|Credit|ImageDescription|"
                   "Copyrighted|AttributionRequired|ObjectName")
SEARCH_NOTE = (
    "候选来自 Wikimedia Commons 公开文件，仅列出 CC0 或明确公有领域且不超过 2 MB 的 JPEG/PNG；"
    "已去除追踪参数并清理元数据。使用前请查看来源页并保留来源与署名，不得暗示作者或模特认可；"
    "CC0/公有领域不自动授予肖像、声音克隆、商标或其他第三方权利，也不会自动导入、授权或提交生成。"
)
PATH_SEGMENT = re.compile(r"(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})+")
HEX1 = re.compile(r"[0-9a-f]")
HEX2 = re.compile(r"[0-9a-f]{2}")
PD_CODE = re.compile(r"pd(?:-[a-z0-9][a-z0-9.-]{0,39})?")
SOF_MARKERS = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
INVISIBLE = {0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x202A, 0x202B, 0x202C,
             0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069}


class CommonsPortraitError(ValueError):
    """可安全展示给操作者的错误，不包含凭据、追踪参数或原始 HTML。"""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class _MetadataText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "noscript", "template", "svg"}:
            self.skip += 1
        elif not self.skip and tag in {"br", "p", "div", "li", "tr", "td", "th",
                                       "h1", "h2", "h3", "h4", "h5", "h6", "table", "tbody"}:
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "noscript", "template", "svg"}:
            if self.skip:
                self.skip -= 1
        elif not self.skip and tag in {"p", "div", "li", "tr", "td", "th",
                                       "h1", "h2", "h3", "h4", "h5", "h6", "table", "tbody"}:
            self.parts.append(" ")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def _has_control(value):
    return any(ord(char) < 32 or ord(char) == 127 for char in value)


def _ensure_enabled():
    if os.getenv(SWITCH, "false").strip().lower() != "true":
        raise CommonsPortraitError(
            "Commons 肖像图片功能未开启，请先配置开关 CREATOR_COMMONS_PORTRAITS_ENABLED", 503)


def _validate_confirmed(confirmed):
    if confirmed is not True:
        raise CommonsPortraitError("请先确认由你主动发起本次 Wikimedia Commons 公开图片请求", 403)


def _validate_query(query):
    if not isinstance(query, str) or _has_control(query):
        raise CommonsPortraitError("搜索关键词须为 1–300 字且不能包含控制字符", 400)
    query = query.strip()
    if not query or len(query) > MAX_QUERY:
        raise CommonsPortraitError("搜索关键词须为 1–300 字且不能包含控制字符", 400)
    return query


def _clean_metadata(value, limit):
    if not isinstance(value, str):
        return ""
    text = html.unescape(value)
    parser = _MetadataText()
    try:
        parser.feed(text)
        parser.close()
        text = "".join(parser.parts)
    except Exception:
        text = re.sub(r"<[^>]*>", " ", text)
    cleaned = []
    for char in text:
        code = ord(char)
        if code < 32 or code == 127:
            cleaned.append(" ")
        elif code in INVISIBLE:
            continue
        else:
            cleaned.append(char)
    return " ".join("".join(cleaned).split())[:limit]


def _meta_value(metadata, key):
    if not isinstance(metadata, dict):
        return ""
    entry = metadata.get(key)
    if isinstance(entry, dict):
        value = entry.get("value")
        return value if isinstance(value, str) else ""
    return entry if isinstance(entry, str) else ""


def _allowed_license(metadata):
    code = _clean_metadata(_meta_value(metadata, "License"), 80).lower()
    short = _clean_metadata(_meta_value(metadata, "LicenseShortName"), 120)
    short_l = short.lower()
    usage = _clean_metadata(_meta_value(metadata, "UsageTerms"), 200).lower()
    attr_required = _clean_metadata(_meta_value(metadata, "AttributionRequired"), 20).lower()
    if attr_required == "true":
        return None
    if short_l.startswith(("cc by", "cc-by")) or "attribution-share" in short_l or code.startswith("cc-by"):
        return None
    if code == "cc0":
        if short_l and not ("cc0" in short_l or "public domain dedication" in short_l or "zero" in short_l):
            return None
        if usage and not ("public domain" in usage or "cc0" in usage or "zero" in usage):
            return None
        return "CC0 1.0"
    if PD_CODE.fullmatch(code):
        if short_l and ("cc by" in short_l or ("copyright" in short_l and "public domain" not in short_l)):
            return None
        return "Public domain"
    return None


def _author_from_metadata(metadata):
    artist = _clean_metadata(_meta_value(metadata, "Artist"), 300)
    if artist:
        return artist
    credit = _clean_metadata(_meta_value(metadata, "Credit"), 300)
    if credit:
        return credit
    return "未提供署名"


def _display_title(title):
    if not isinstance(title, str) or not title.startswith("File:") or len(title) > 512 or _has_control(title):
        raise CommonsPortraitError("Wikimedia Commons 文件标题无效", 400)
    name = _clean_metadata(title[5:].replace("_", " "), 300)
    if not name:
        raise CommonsPortraitError("Wikimedia Commons 文件标题无效", 400)
    return name


def _source_page_url(title):
    if (not isinstance(title, str) or not title.startswith("File:") or len(title) > 512
            or _has_control(title) or any(char.isspace() and char != " " for char in title)):
        raise CommonsPortraitError("Wikimedia Commons 来源页地址无效", 400)
    url = SOURCE_PAGE_PREFIX + quote(title.replace(" ", "_"), safe="/:")
    if len(url) > MAX_URL or _has_control(url):
        raise CommonsPortraitError("Wikimedia Commons 来源页地址无效", 400)
    return url


def _valid_path_segment(segment):
    if not segment or len(segment) > 255 or segment in {".", ".."}:
        return False
    if not PATH_SEGMENT.fullmatch(segment):
        return False
    decoded = unquote(segment)
    if not decoded or decoded in {".", ".."} or any(char in decoded for char in "/\\"):
        return False
    return not _has_control(decoded)


def _validate_image_url(raw_url):
    if not isinstance(raw_url, str) or not raw_url.strip() or len(raw_url) > MAX_URL or _has_control(raw_url):
        raise CommonsPortraitError("Commons 图片地址无效", 400)
    raw_url = raw_url.strip()
    if any(char.isspace() for char in raw_url) or "\\" in raw_url:
        raise CommonsPortraitError("Commons 图片地址无效", 400)
    try:
        parts = urlsplit(raw_url)
        host = (parts.hostname or "").lower()
        port = parts.port
    except ValueError:
        raise CommonsPortraitError("Commons 图片地址无效", 400) from None
    if (parts.scheme.lower() != "https" or host not in IMAGE_HOSTS or parts.username is not None
            or parts.password is not None or port not in (None, 443)):
        raise CommonsPortraitError("Commons 图片地址不在允许的 Wikimedia 主机内", 400)
    path = parts.path or ""
    if (not path.startswith("/wikipedia/commons/") or len(path) > MAX_PATH
            or not path.isascii() or any(ord(char) < 33 or ord(char) == 127 for char in path)):
        raise CommonsPortraitError("Commons 图片路径不在允许范围内", 400)
    segments = path.split("/")
    if host == "upload.wikimedia.org":
        if (len(segments) != 6 or not HEX1.fullmatch(segments[3]) or not HEX2.fullmatch(segments[4])
                or not _valid_path_segment(segments[5])):
            raise CommonsPortraitError("Commons 图片路径不在允许范围内", 400)
    else:
        if (len(segments) != 8 or segments[3] != "thumb" or not HEX1.fullmatch(segments[4])
                or not HEX2.fullmatch(segments[5]) or not _valid_path_segment(segments[6])
                or not _valid_path_segment(segments[7])):
            raise CommonsPortraitError("Commons 图片路径不在允许范围内", 400)
    return host, path


def _parse_page(page):
    if not isinstance(page, dict):
        raise CommonsPortraitError("Wikimedia Commons 响应不符合约定", 503)
    page_id = page.get("pageid")
    if isinstance(page_id, bool) or not isinstance(page_id, int) or page_id <= 0:
        raise CommonsPortraitError("Wikimedia Commons 文件编号无效", 400)
    if page.get("missing") or page.get("invalid"):
        raise CommonsPortraitError("该 Commons 文件不存在或不可用", 404)
    if page.get("ns") != 6:
        raise CommonsPortraitError("仅支持 Wikimedia Commons 的 File 图片文件", 400)
    title = page.get("title")
    if not isinstance(title, str) or not title.startswith("File:"):
        raise CommonsPortraitError("Wikimedia Commons 文件标题无效", 400)
    source_url = _source_page_url(title)
    title_text = _display_title(title)
    infos = page.get("imageinfo")
    if not isinstance(infos, list) or not infos or not isinstance(infos[0], dict):
        raise CommonsPortraitError("Wikimedia Commons 图片缺少文件信息", 400)
    info = infos[0]
    mime = info.get("mime")
    if not isinstance(mime, str) or mime not in ALLOWED_TYPES:
        raise CommonsPortraitError("仅支持 JPEG 或 PNG 图片", 400)
    size, width, height = info.get("size"), info.get("width"), info.get("height")
    if any(isinstance(value, bool) or not isinstance(value, int) for value in (size, width, height)):
        raise CommonsPortraitError("Wikimedia Commons 图片大小或像素信息无效", 400)
    if size <= 0 or width <= 0 or height <= 0:
        raise CommonsPortraitError("Wikimedia Commons 图片大小或像素信息无效", 400)
    if size > MAX_IMAGE_BYTES:
        raise CommonsPortraitError("图片超过 2 MB 大小上限", 413)
    if width > MAX_DIMENSION or height > MAX_DIMENSION or width * height > MAX_PIXELS:
        raise CommonsPortraitError("图片像素尺寸超过安全上限", 413)
    metadata = info.get("extmetadata") if isinstance(info.get("extmetadata"), dict) else {}
    license_name = _allowed_license(metadata)
    if not license_name:
        raise CommonsPortraitError("该图片许可不在允许范围内（仅支持 CC0 或明确公有领域）", 403)
    host, path = _validate_image_url(info.get("url"))
    author = _author_from_metadata(metadata)
    snippet = (_clean_metadata(_meta_value(metadata, "ImageDescription"), 500)
               or _clean_metadata(_meta_value(metadata, "ObjectName"), 300)
               or "Wikimedia Commons 公开图片")
    return {
        "pageId": page_id,
        "title": title_text,
        "url": source_url,
        "snippet": snippet,
        "license": license_name,
        "author": author,
        "_host": host,
        "_path": path,
        "_mime": mime,
        "_size": size,
        "_width": width,
        "_height": height,
    }


def _public_item(candidate):
    return {
        "title": candidate["title"],
        "url": candidate["url"],
        "snippet": candidate["snippet"],
        "pageId": candidate["pageId"],
        "license": candidate["license"],
        "author": candidate["author"],
    }


def _resolve_public(host):
    try:
        return research_tools._public_address(host)
    except research_tools.ResearchError as exc:
        raise CommonsPortraitError(f"无法访问公开主机 {host}：{exc}", 503) from None


def _api_request(params):
    path = API_PATH + "?" + urlencode(params)
    if len(API_HOST) + len(path) > MAX_URL:
        raise CommonsPortraitError("Wikimedia Commons 请求地址过长", 400)
    address = _resolve_public(API_HOST)
    connection = research_tools._PinnedHTTPSConnection(API_HOST, address, API_TIMEOUT)
    deadline = time.monotonic() + API_TIMEOUT
    try:
        connection.request("GET", path, headers={
            "Accept": "application/json", "Accept-Encoding": "identity", "User-Agent": USER_AGENT,
        })
        response = connection.getresponse()
        if response.status != 200:
            if response.status == 429:
                raise CommonsPortraitError(
                    "Wikimedia Commons 接口触发限流（HTTP 429），已停止请求，请稍后重试", 429)
            if 500 <= response.status <= 599:
                raise CommonsPortraitError(
                    f"Wikimedia Commons 服务暂时不可用（上游 HTTP {response.status}）", 502)
            raise CommonsPortraitError("Wikimedia Commons 返回非 200 状态；不跟随重定向", 400)
        if response.getheader("Content-Encoding", "identity").lower() not in ("", "identity"):
            raise CommonsPortraitError("Wikimedia Commons 不支持压缩响应", 400)
        raw_length = response.getheader("Content-Length")
        if raw_length:
            try:
                expected = int(raw_length)
            except ValueError:
                raise CommonsPortraitError("Wikimedia Commons 响应长度不合法", 503) from None
            if expected < 0 or expected > MAX_API_BYTES:
                raise CommonsPortraitError("Wikimedia Commons 响应超过大小限制", 413)
        content_type = response.getheader("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            raise CommonsPortraitError("Wikimedia Commons 响应类型不受支持", 503)
        data = bytearray()
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise CommonsPortraitError("Wikimedia Commons 请求超时", 504)
            sock = getattr(connection, "sock", None)
            if sock:
                sock.settimeout(left)
            chunk = response.read1(min(16384, MAX_API_BYTES + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > MAX_API_BYTES:
                raise CommonsPortraitError("Wikimedia Commons 响应超过大小限制", 413)
        try:
            payload = json.loads(bytes(data).decode("utf-8"))
        except (ValueError, UnicodeError):
            raise CommonsPortraitError("Wikimedia Commons 响应不符合约定", 503) from None
        if not isinstance(payload, dict):
            raise CommonsPortraitError("Wikimedia Commons 响应不符合约定", 503)
        return payload
    except CommonsPortraitError:
        raise
    except research_tools.ResearchError as exc:
        raise CommonsPortraitError(str(exc), 503) from None
    except (OSError, http.client.HTTPException, ssl.SSLError, UnicodeError):
        raise CommonsPortraitError("连接 Wikimedia Commons 失败或超时", 504) from None
    finally:
        connection.close()


def _api_error_code(payload):
    error = payload.get("error")
    code = error.get("code") if isinstance(error, dict) else None
    if isinstance(code, str):
        return re.sub(r"[^A-Za-z0-9_.-]", "", code)[:80]
    return ""


def _api_error_message(payload):
    code = _api_error_code(payload)
    if code:
        return f"Wikimedia Commons 接口返回错误（{code}）"
    return "Wikimedia Commons 接口返回错误"


def _pages_from_payload(payload):
    if not isinstance(payload, dict):
        raise CommonsPortraitError("Wikimedia Commons 响应不符合约定", 503)
    if "error" in payload:
        code = _api_error_code(payload)
        lowered = code.lower()
        if "ratelimit" in lowered or lowered in {"maxlag", "toomanyrequests", "throttled"}:
            raise CommonsPortraitError(
                f"Wikimedia Commons 接口触发限流（{code or 'ratelimited'}），已停止请求，请稍后重试", 429)
        raise CommonsPortraitError(_api_error_message(payload), 503)
    query = payload.get("query")
    if not isinstance(query, dict):
        return []
    pages = query.get("pages")
    if isinstance(pages, dict):
        pages = list(pages.values())
    if not isinstance(pages, list):
        raise CommonsPortraitError("Wikimedia Commons 响应不符合约定", 503)

    def order(item):
        index = item.get("index")
        return index if isinstance(index, int) and not isinstance(index, bool) else 10 ** 9

    return sorted([item for item in pages if isinstance(item, dict)], key=order)


def search_portraits(query, kind, confirmed):
    _validate_confirmed(confirmed)
    if kind != "portrait":
        raise CommonsPortraitError("Commons 仅支持肖像（portrait）图片搜索", 400)
    query = _validate_query(query)
    _ensure_enabled()
    payload = _api_request({
        "action": "query", "format": "json", "formatversion": "2",
        "generator": "search", "gsrsearch": f"{query} filetype:bitmap",
        "gsrnamespace": "6", "gsrlimit": str(SEARCH_LIMIT),
        "prop": "imageinfo", "iiprop": "url|size|mime|extmetadata",
        "iiextmetadatafilter": METADATA_FIELDS,
    })
    items, seen_pages, seen_urls = [], set(), set()
    for page in _pages_from_payload(payload):
        if len(items) >= MAX_RESULTS:
            break
        try:
            candidate = _parse_page(page)
        except CommonsPortraitError:
            continue
        if candidate["pageId"] in seen_pages or candidate["url"] in seen_urls:
            continue
        seen_pages.add(candidate["pageId"])
        seen_urls.add(candidate["url"])
        items.append(_public_item(candidate))
    return {"results": items, "note": SEARCH_NOTE}


def _find_page(payload, page_id):
    for page in _pages_from_payload(payload):
        if page.get("pageid") == page_id and not page.get("missing") and not page.get("invalid"):
            return page
    raise CommonsPortraitError("该 Commons 文件不存在或已删除", 404)


def _download_image(host, path, expected_mime, expected_size):
    address = _resolve_public(host)
    connection = research_tools._PinnedHTTPSConnection(host, address, IMAGE_TIMEOUT)
    deadline = time.monotonic() + IMAGE_TIMEOUT
    try:
        connection.request("GET", path, headers={
            "Accept": "image/jpeg,image/png", "Accept-Encoding": "identity", "User-Agent": USER_AGENT,
        })
        response = connection.getresponse()
        if response.status != 200:
            if response.status == 429:
                raise CommonsPortraitError(
                    "Wikimedia Commons 图片服务触发限流（HTTP 429），已停止请求，请稍后重试", 429)
            if 500 <= response.status <= 599:
                raise CommonsPortraitError(
                    f"Wikimedia Commons 图片服务暂时不可用（上游 HTTP {response.status}）", 502)
            raise CommonsPortraitError("图片返回非 200 状态；不跟随重定向", 400)
        if response.getheader("Content-Encoding", "identity").lower() not in ("", "identity"):
            raise CommonsPortraitError("不支持压缩响应", 400)
        raw_length = response.getheader("Content-Length")
        if raw_length:
            try:
                declared = int(raw_length)
            except ValueError:
                raise CommonsPortraitError("响应长度不合法", 400) from None
            if declared < 0 or declared > MAX_IMAGE_BYTES:
                raise CommonsPortraitError("图片超过 2 MB 大小上限", 413)
            if declared != expected_size:
                raise CommonsPortraitError("响应长度与文件信息不一致", 400)
        content_type = response.getheader("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type not in ALLOWED_TYPES:
            raise CommonsPortraitError("仅支持 JPEG 或 PNG 图片", 400)
        if content_type != expected_mime:
            raise CommonsPortraitError("图片类型与文件信息不一致", 400)
        data = bytearray()
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                raise CommonsPortraitError("图片下载超时，请稍后重试", 504)
            sock = getattr(connection, "sock", None)
            if sock:
                sock.settimeout(left)
            chunk = response.read1(min(65536, MAX_IMAGE_BYTES + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
            if len(data) > MAX_IMAGE_BYTES:
                raise CommonsPortraitError("图片超过 2 MB 大小上限", 413)
        raw = bytes(data)
        if not raw:
            raise CommonsPortraitError("图片内容为空", 400)
        if len(raw) != expected_size:
            raise CommonsPortraitError("响应长度与文件信息不一致", 400)
        return raw
    except CommonsPortraitError:
        raise
    except research_tools.ResearchError as exc:
        raise CommonsPortraitError(str(exc), 503) from None
    except (OSError, http.client.HTTPException, ssl.SSLError, UnicodeError):
        raise CommonsPortraitError("图片下载失败或超时，请检查网络后重试", 504) from None
    finally:
        connection.close()


def _parse_png(raw):
    if len(raw) < 33 or raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise CommonsPortraitError("PNG 图片结构无效", 400)
    pos, width, height, saw_iend = 8, None, None, False
    while pos + 12 <= len(raw):
        length = int.from_bytes(raw[pos:pos + 4], "big")
        chunk_type = raw[pos + 4:pos + 8]
        if pos + 12 + length > len(raw) or not re.fullmatch(rb"[A-Za-z]{4}", chunk_type):
            raise CommonsPortraitError("PNG 图片结构无效", 400)
        data = raw[pos + 8:pos + 8 + length]
        crc = int.from_bytes(raw[pos + 8 + length:pos + 12 + length], "big")
        if zlib.crc32(chunk_type + data) & 0xFFFFFFFF != crc:
            raise CommonsPortraitError("PNG 图片校验失败", 400)
        if width is None:
            if chunk_type != b"IHDR" or length != 13:
                raise CommonsPortraitError("PNG 图片缺少有效尺寸信息", 400)
            width = int.from_bytes(data[0:4], "big")
            height = int.from_bytes(data[4:8], "big")
            bit_depth, color_type, compression, filtering, interlace = data[8:13]
            if color_type == 0:
                allowed_depths = {1, 2, 4, 8, 16}
            elif color_type == 3:
                allowed_depths = {1, 2, 4, 8}
            elif color_type in (2, 4, 6):
                allowed_depths = {8, 16}
            else:
                allowed_depths = set()
            if (width <= 0 or height <= 0 or bit_depth not in allowed_depths
                    or compression != 0 or filtering != 0 or interlace not in (0, 1)):
                raise CommonsPortraitError("PNG 图片尺寸或格式信息无效", 400)
        if chunk_type == b"IEND":
            if length != 0:
                raise CommonsPortraitError("PNG 图片结构无效", 400)
            saw_iend = True
            pos += 12 + length
            break
        pos += 12 + length
    if width is None or not saw_iend:
        raise CommonsPortraitError("PNG 图片结构不完整", 400)
    if pos != len(raw):
        raise CommonsPortraitError("PNG 图片包含多余数据", 400)
    return "image/png", width, height


def _parse_jpeg(raw):
    if len(raw) < 4 or raw[:2] != b"\xff\xd8":
        raise CommonsPortraitError("JPEG 图片结构无效", 400)
    pos, width, height = 2, None, None
    while pos < len(raw):
        if raw[pos] != 0xFF:
            raise CommonsPortraitError("JPEG 图片结构无效", 400)
        while pos < len(raw) and raw[pos] == 0xFF:
            pos += 1
        if pos >= len(raw):
            raise CommonsPortraitError("JPEG 图片结构无效", 400)
        marker = raw[pos]
        pos += 1
        if marker == 0xD9:
            break
        if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
            continue
        if pos + 2 > len(raw):
            raise CommonsPortraitError("JPEG 图片结构无效", 400)
        segment_length = int.from_bytes(raw[pos:pos + 2], "big")
        if segment_length < 2 or pos + segment_length > len(raw):
            raise CommonsPortraitError("JPEG 图片结构无效", 400)
        if marker in SOF_MARKERS:
            if segment_length < 8:
                raise CommonsPortraitError("JPEG 图片尺寸信息无效", 400)
            precision = raw[pos + 2]
            height = int.from_bytes(raw[pos + 3:pos + 5], "big")
            width = int.from_bytes(raw[pos + 5:pos + 7], "big")
            components = raw[pos + 7]
            if precision not in (8, 12, 16) or width <= 0 or height <= 0 or components <= 0:
                raise CommonsPortraitError("JPEG 图片尺寸信息无效", 400)
        if marker == 0xDA:
            if width is None:
                raise CommonsPortraitError("JPEG 图片缺少尺寸信息", 400)
            break
        pos += segment_length
    if width is None or height is None:
        raise CommonsPortraitError("JPEG 图片缺少尺寸信息或结构无效", 400)
    if not raw.endswith(b"\xff\xd9"):
        raise CommonsPortraitError("JPEG 图片不完整", 400)
    return "image/jpeg", width, height


def verify_image(data):
    if not isinstance(data, (bytes, bytearray)):
        raise CommonsPortraitError("图片内容无效", 400)
    raw = bytes(data)
    if not raw:
        raise CommonsPortraitError("图片内容为空", 400)
    if raw.startswith(b"\xff\xd8"):
        mime, width, height = _parse_jpeg(raw)
    elif raw.startswith(b"\x89PNG\r\n\x1a\n"):
        mime, width, height = _parse_png(raw)
    else:
        raise CommonsPortraitError("图片内容不是受支持的 JPEG 或 PNG", 400)
    if width > MAX_DIMENSION or height > MAX_DIMENSION or width * height > MAX_PIXELS:
        raise CommonsPortraitError("图片像素尺寸超过安全上限", 413)
    return mime, width, height


def fetch_portrait(page_id, confirmed):
    _validate_confirmed(confirmed)
    if (isinstance(page_id, bool) or not isinstance(page_id, int)
            or page_id <= 0 or page_id > 2_000_000_000):
        raise CommonsPortraitError("Commons 文件编号须为正整数", 400)
    _ensure_enabled()
    payload = _api_request({
        "action": "query", "format": "json", "formatversion": "2",
        "pageids": str(page_id), "prop": "imageinfo",
        "iiprop": "url|size|mime|extmetadata", "iiextmetadatafilter": METADATA_FIELDS,
    })
    page = _find_page(payload, page_id)
    candidate = _parse_page(page)
    raw = _download_image(candidate["_host"], candidate["_path"], candidate["_mime"], candidate["_size"])
    mime, width, height = verify_image(raw)
    if mime != candidate["_mime"]:
        raise CommonsPortraitError("图片类型与文件信息不一致", 400)
    if width != candidate["_width"] or height != candidate["_height"]:
        raise CommonsPortraitError("图片像素尺寸与文件信息不一致", 400)
    return {
        "imageBase64": base64.b64encode(raw).decode("ascii"),
        "mime": mime,
        "sourceUrl": candidate["url"],
        "license": candidate["license"],
        "author": candidate["author"],
        "title": candidate["title"],
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def main(argv=None):
    import argparse
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="匿名只读验证 Wikimedia Commons 肖像搜索与取图")
    parser.add_argument("--query", default="portrait bust marble")
    parser.add_argument("--page-id", type=int, default=None)
    parser.add_argument("--confirm", action="store_true")
    args = parser.parse_args(argv)
    if not args.confirm:
        print(json.dumps({"ok": False, "error": "需要 --confirm 明确确认后才联网"}, ensure_ascii=False))
        return 2
    try:
        results = search_portraits(args.query, "portrait", True)["results"]
        if args.page_id is not None:
            page_id = args.page_id
        elif results:
            page_id = results[0]["pageId"]
        else:
            raise CommonsPortraitError("搜索未返回符合条件的公开图片，未进行取图", 404)
        data = fetch_portrait(page_id, True)
        raw = base64.b64decode(data["imageBase64"], validate=True)
        mime, width, height = verify_image(raw)
        if hashlib.sha256(raw).hexdigest() != data["sha256"]:
            raise CommonsPortraitError("图片 SHA-256 校验不一致", 500)
        print(json.dumps({
            "ok": True,
            "query": args.query,
            "resultCount": len(results),
            "results": [
                {"pageId": item["pageId"], "title": item["title"], "url": item["url"],
                 "license": item["license"], "author": item["author"]}
                for item in results
            ],
            "selected": {
                "pageId": page_id, "title": data["title"], "sourceUrl": data["sourceUrl"],
                "license": data["license"], "author": data["author"], "mime": mime,
                "width": width, "height": height, "bytes": len(raw),
                "sha256": data["sha256"], "imageBase64Length": len(data["imageBase64"]),
            },
        }, ensure_ascii=False, indent=2))
        return 0
    except CommonsPortraitError as exc:
        print(json.dumps({"ok": False, "status": exc.status, "error": str(exc)}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
