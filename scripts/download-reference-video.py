"""为参考视频任务下载一个免登录视频。输入链接通过标准输入传递。"""

import http.client
import ipaddress
import json
import re
import socket
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


LIMIT = 50 * 1024 * 1024
VIDEO_EXTENSIONS = {"mp4", "mov", "m4v", "mkv", "webm"}
PLATFORMS = {
    "bilibili.com": r"BiliBili.*",
    "b23.tv": r"BiliBili.*",
    "douyin.com": r"Douyin.*",
    "iesdouyin.com": r"Douyin.*",
    "tiktok.com": r"(?:TikTok.*|vm\.tiktok)",
    "youtube.com": r"Youtube",
    "youtu.be": r"Youtube",
}
SYSTEM_RESOLVE = socket.getaddrinfo


class DownloadError(Exception):
    pass


def public_address(address):
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def public_dns(host, port, *args, **kwargs):
    addresses = SYSTEM_RESOLVE(host, port, *args, **kwargs)
    if not addresses or any(not public_address(entry[4][0]) for entry in addresses):
        raise socket.gaierror("public destinations only")
    # 有些网络公布了 IPv6 地址但不能建立连接，优先尝试已验证的 IPv4。
    return sorted(addresses, key=lambda entry: entry[0] != socket.AF_INET)


def parse_url(url):
    try:
        parts = urlsplit(url)
        if (parts.scheme not in {"http", "https"} or not parts.hostname
                or parts.username is not None or parts.password is not None
                or parts.port not in (None, 443 if parts.scheme == "https" else 80)):
            raise ValueError
        return parts
    except ValueError as exc:
        raise DownloadError("请填写可公开访问的 HTTP 或 HTTPS 视频链接。") from exc


class PublicRedirects(HTTPRedirectHandler):
    def __init__(self, extractor=None):
        self.extractor = extractor

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = parse_url(newurl)
        if self.extractor and platform_rule(target.hostname) != self.extractor:
            raise DownloadError("平台分享链接跳转到了其他网站。")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def platform_rule(hostname):
    host = hostname.lower().rstrip(".")
    return next((rule for domain, rule in PLATFORMS.items() if
                 host == domain or host.endswith("." + domain)), None)


def platform_video_url(url, extractor):
    source = parse_url(url)
    if source.hostname in {"b23.tv", "v.douyin.com"}:
        opener = build_opener(ProxyHandler({}), PublicRedirects(extractor))
        with opener.open(url, timeout=12) as response:
            url = response.geturl()
        source = parse_url(url)
    if extractor == PLATFORMS["douyin.com"]:
        video = re.fullmatch(r"/(?:share/)?video/(\d+)/?", source.path)
        if video:
            return "https://www.douyin.com/video/" + video.group(1)
    return url


def download_direct(url):
    opener = build_opener(ProxyHandler({}), PublicRedirects())
    with opener.open(Request(url, headers={"Accept": "video/*, application/octet-stream"}), timeout=20) as response:
        content_type = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type and not (content_type.startswith("video/") or content_type in {
            "application/octet-stream", "application/mp4", "binary/octet-stream",
        }):
            raise DownloadError("此链接没有返回可直接下载的视频文件。")
        length = response.headers.get("Content-Length", "")
        expected = int(length) if length.isdecimal() else None
        if expected is not None and expected > LIMIT:
            raise DownloadError("链接视频超过 50 MB。请尝试较短的视频。")
        extension = Path(parse_url(response.geturl()).path).suffix.lower().lstrip(".")
        target = Path("source." + (extension if extension in VIDEO_EXTENSIONS else "mp4"))
        size = 0
        try:
            with target.open("xb") as output:
                while chunk := response.read(256 * 1024):
                    size += len(chunk)
                    if size > LIMIT:
                        raise DownloadError("链接视频超过 50 MB。请尝试较短的视频。")
                    output.write(chunk)
            if expected is not None and size != expected:
                raise http.client.IncompleteRead(b"", expected - size)
        except (OSError, http.client.HTTPException, DownloadError):
            target.unlink(missing_ok=True)
            raise
    return {"file": target.name}


def download_direct_with_retry(url):
    try:
        return download_direct(url)
    except HTTPError:
        raise
    except (OSError, http.client.HTTPException):
        return download_direct(url)


class QuietLogger:
    def debug(self, message):
        pass

    warning = error = debug


def download_platform(url, extractor):
    try:
        from yt_dlp import YoutubeDL
        from yt_dlp.utils import DownloadError as YtDlpError
        from yt_dlp.utils import match_filter_func
    except ImportError as exc:
        raise DownloadError("请重新运行 scripts/install-rea-video.ps1 安装平台链接支持。") from exc

    class PublicYoutubeDL(YoutubeDL):
        def build_request_director(self, handlers, preferences=None):
            # 使用 Python 套接字发出请求，经过 public_dns 校验后的地址才会用于连接。
            return super().build_request_director(
                (handler for handler in handlers if handler.RH_KEY == "Urllib")
            )

    files = {}

    def progress(status):
        if status.get("downloaded_bytes"):
            files[status["filename"]] = status["downloaded_bytes"]
        if sum(files.values()) > LIMIT:
            raise DownloadError("链接视频超过 50 MB。请尝试较短的视频。")

    protocol = r"[protocol~='^https?$']"
    with PublicYoutubeDL({
        "allowed_extractors": [extractor],
        "proxy": "",
        "enable_file_urls": False,
        "noplaylist": True,
        "playlist_items": "1",
        "match_filter": match_filter_func("!is_live & !was_live"),
        "format": f"b{protocol}[height<=720]/bv{protocol}[height<=720]+ba{protocol}/b{protocol}/bv{protocol}+ba{protocol}",
        "merge_output_format": "mp4/mkv",
        "outtmpl": "source.%(ext)s",
        "max_filesize": LIMIT,
        "progress_hooks": [progress],
        "socket_timeout": 15,
        "retries": 1,
        "extractor_retries": 1,
        "cachedir": False,
        "quiet": True,
        "no_warnings": True,
        "logger": QuietLogger(),
    }) as client:
        try:
            info = client.extract_info(url)
        except YtDlpError as exc:
            raise DownloadError("无法下载这条平台视频，可能需要登录或平台限制了下载。") from exc

    outputs = [path for path in Path.cwd().glob("source.*") if path.suffix[1:] in VIDEO_EXTENSIONS]
    if len(outputs) != 1:
        raise DownloadError("没有下载到单个可分析的视频，链接可能是合集、直播或超过 50 MB。")
    if not 0 < outputs[0].stat().st_size <= LIMIT:
        raise DownloadError("链接视频为空或超过 50 MB。")
    title = (info or {}).get("title")
    return {"file": outputs[0].name, "title": re.sub(r"[\x00-\x1f\x7f]", "", title)[:180] if title else None}


def main():
    try:
        url = sys.stdin.readline(4096).strip()
        source = parse_url(url)
        # 在直接下载、平台 API、媒体地址和每次跳转连接前校验实际解析结果。
        socket.getaddrinfo = public_dns
        platform = platform_rule(source.hostname)
        extension = Path(source.path).suffix.lower().lstrip(".")
        if platform and extension not in VIDEO_EXTENSIONS:
            result = download_platform(platform_video_url(url, platform), platform)
        else:
            result = download_direct_with_retry(url)
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except DownloadError as exc:
        message = str(exc)
    except (OSError, http.client.HTTPException, ValueError):
        message = "打不开这个公开视频链接。请检查链接是否有效，或试试其他视频链接。"
    print(json.dumps({"error": message}, ensure_ascii=False))
    return 1


if __name__ == "__main__":
    sys.exit(main())
