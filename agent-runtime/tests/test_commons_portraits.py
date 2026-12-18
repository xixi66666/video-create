import base64
import copy
import hashlib
import json
import socket
import struct
import zlib
from urllib.parse import parse_qs, quote, urlsplit

import pytest
from fastapi import HTTPException

from app import commons_portraits, research_tools, voice_console


class FakeResponse:
    def __init__(self, payload, status=200, headers=None, fail=None):
        self.payload = payload
        self.status = status
        self.headers = headers if headers is not None else {}
        self.offset = 0
        self.fail = fail

    def getheader(self, name, default=None):
        return self.headers.get(name, default)

    def read1(self, count):
        if self.fail:
            raise self.fail
        data = self.payload[self.offset:self.offset + count]
        self.offset += len(data)
        return data


class FakeConnection:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.sock = None
        self.calls = []
        self.closed = False

    def request(self, method, path, headers):
        self.calls.append((method, path, dict(headers)))
        if self.error:
            raise self.error

    def getresponse(self):
        return self.response

    def close(self):
        self.closed = True


@pytest.fixture(autouse=True)
def isolate(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_console.local_voice_config, "CONFIG_PATH", tmp_path / "model.local")
    for key in ("CREATOR_COMMONS_PORTRAITS_ENABLED", "CREATOR_RESEARCH_ENABLED",
                "CREATOR_RESEARCH_ALLOWED_HOSTS", "CREATOR_RESEARCH_SEARCH_URL",
                "CREATOR_RESEARCH_PROVIDER", "DEEPSEEK_API_KEY", "MIMO_API_KEY",
                "CREATOR_VOICE_DB_HOST", "CREATOR_VOICE_DB_PORT", "CREATOR_VOICE_DB_USER",
                "CREATOR_VOICE_DB_PASSWORD", "CREATOR_VOICE_DB_NAME"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("CREATOR_COMMONS_PORTRAITS_ENABLED", "true")


def make_png(width=4, height=3):
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))
    raw = b"".join(b"\x00" + b"\x00\x00\x00" * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw))
            + chunk(b"IEND", b""))


def png_header(width, height):
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF))
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IEND", b""))


def make_jpeg(width=4, height=3):
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    sof = (b"\xff\xc0" + struct.pack(">H", 17) + b"\x08" + struct.pack(">HH", height, width)
           + b"\x03" + b"\x01\x11\x00\x02\x11\x00\x03\x11\x00")
    sos = b"\xff\xda" + struct.pack(">H", 12) + b"\x03\x01\x00\x02\x11\x03\x11\x00\x3f\x00"
    return b"\xff\xd8" + app0 + sof + sos + b"\x00" + b"\xff\xd9"


JPEG_BYTES = make_jpeg(4, 3)
PNG_BYTES = make_png(4, 3)
UPLOAD_JPEG = ("https://upload.wikimedia.org/wikipedia/commons/1/12/"
               "Marble_male_portrait_bust_MET_DP333739.jpg?utm_source=commons.wikimedia.org"
               "&utm_campaign=imageinfo&utm_content=original")


def metadata(license_code="cc0", short="CC0", usage=None,
             artist='<a href="javascript:alert(2)">Roman Sculptor</a><script>alert(1)</script>',
             credit="Met Museum", description='<div class="description">Roman; <b>Portrait bust</b></div>',
             attr="false"):
    if usage is None:
        usage = ("Creative Commons Zero, Public Domain Dedication" if license_code == "cc0"
                 else "Public domain")
    data = {
        "License": {"value": license_code},
        "LicenseShortName": {"value": short},
        "UsageTerms": {"value": usage},
        "AttributionRequired": {"value": attr},
        "Credit": {"value": credit},
        "ImageDescription": {"value": description},
        "ObjectName": {"value": "Marble male portrait bust"},
    }
    if artist is not None:
        data["Artist"] = {"value": artist}
    return data


def page(page_id=61206306, title="File:Marble male portrait bust MET DP333739.jpg",
         url=UPLOAD_JPEG, size=1234, mime="image/jpeg", width=4, height=3,
         meta=None, index=None, ns=6):
    info = {"url": url, "size": size, "mime": mime, "width": width, "height": height,
            "extmetadata": meta if meta is not None else metadata()}
    item = {"pageid": page_id, "ns": ns, "title": title, "imageinfo": [info]}
    if index is not None:
        item["index"] = index
    return item


def api_response(payload):
    return FakeResponse(json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                        headers={"Content-Type": "application/json; charset=utf-8"})


def install(monkeypatch, *connections):
    queue = list(connections)
    created = []

    def factory(host, address, timeout):
        if not queue:
            pytest.fail("不应发起额外网络连接")
        connection = queue.pop(0)
        created.append((host, address, timeout, connection))
        return connection

    monkeypatch.setattr(research_tools, "_public_address", lambda host: "93.184.216.34")
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection", factory)
    return created


def test_commons_search_requires_confirmation_kind_query_and_switch(monkeypatch):
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("校验失败不应解析"))
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection", lambda *a: pytest.fail("校验失败不应连接"))
    for confirmed in (None, False, "true", 1):
        with pytest.raises(HTTPException) as error:
            voice_console.action({
                "action": "character_search", "query": "portrait bust marble",
                "kind": "portrait", "confirmed": confirmed, "provider": "commons",
            })
        assert error.value.status_code == 403
        assert "确认" in error.value.detail
    for kind in ("voice", None, "image"):
        with pytest.raises(HTTPException) as error:
            voice_console.action({
                "action": "character_search", "query": "portrait bust marble",
                "kind": kind, "confirmed": True, "provider": "commons",
            })
        assert error.value.status_code == 400
        assert "肖像" in error.value.detail
    for query in ("", "   ", "x" * 301, "portrait\nbust", None):
        with pytest.raises(HTTPException) as error:
            voice_console.action({
                "action": "character_search", "query": query,
                "kind": "portrait", "confirmed": True, "provider": "commons",
            })
        assert error.value.status_code == 400
    monkeypatch.delenv("CREATOR_COMMONS_PORTRAITS_ENABLED", raising=False)
    with pytest.raises(HTTPException) as error:
        voice_console.action({
            "action": "character_search", "query": "portrait bust marble",
            "kind": "portrait", "confirmed": True, "provider": "commons",
        })
    assert error.value.status_code == 503
    assert "CREATOR_COMMONS_PORTRAITS_ENABLED" in error.value.detail


def test_character_search_routes_provider_and_keeps_original_entry(monkeypatch):
    monkeypatch.setattr(commons_portraits, "search_portraits",
                        lambda *a: pytest.fail("未知提供方不应调用 Commons"))
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "character_search", "query": "x", "kind": "portrait",
                              "confirmed": True, "provider": "other"})
    assert error.value.status_code == 400
    assert "提供方" in error.value.detail
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "character_search", "query": "x", "kind": "portrait",
                              "confirmed": True, "provider": ""})
    assert error.value.status_code == 400
    called = []
    monkeypatch.setattr(voice_console.character_sources, "search_characters",
                        lambda query, kind, confirmed: called.append((query, kind, confirmed)) or {
                            "results": [], "note": "原有搜索入口"})
    result = voice_console.action({"action": "character_search", "query": "x", "kind": "portrait",
                                   "confirmed": True})
    assert result["note"] == "原有搜索入口"
    assert called == [("x", "portrait", True)]


def test_commons_search_request_and_result_shape(monkeypatch):
    first = page(page_id=61206306, index=1)
    second = page(page_id=61206307, index=2, title="File:Public domain bust (cropped).jpg",
                  url="https://upload.wikimedia.org/wikipedia/commons/a/ab/Public_domain_bust.jpg?utm_source=x",
                  mime="image/png", width=8, height=6,
                  meta=metadata(license_code="pd", short="Public domain", artist=None,
                                credit="<i>Unknown photographer</i>", description="Public domain <b>bust</b>"))
    api = FakeConnection(api_response({"batchcomplete": True, "query": {"pages": [second, first]}}))
    calls = install(monkeypatch, api)
    result = voice_console.action({
        "action": "character_search", "query": "portrait bust marble",
        "kind": "portrait", "confirmed": True, "provider": "commons",
    })
    assert [item["pageId"] for item in result["results"]] == [61206306, 61206307]
    assert set(result["results"][0]) == {"title", "url", "snippet", "pageId", "license", "author"}
    assert result["results"][0] == {
        "title": "Marble male portrait bust MET DP333739.jpg",
        "url": "https://commons.wikimedia.org/wiki/File:Marble_male_portrait_bust_MET_DP333739.jpg",
        "snippet": "Roman; Portrait bust",
        "pageId": 61206306,
        "license": "CC0 1.0",
        "author": "Roman Sculptor",
    }
    assert result["results"][1]["license"] == "Public domain"
    assert result["results"][1]["author"] == "Unknown photographer"
    assert result["results"][1]["snippet"] == "Public domain bust"
    assert result["results"][1]["url"] == (
        "https://commons.wikimedia.org/wiki/File:Public_domain_bust_%28cropped%29.jpg")
    assert "CC0" in result["note"] and "署名" in result["note"] and "肖像" in result["note"]
    assert len(calls) == 1
    host, address, timeout, connection = calls[0]
    assert (host, address) == ("commons.wikimedia.org", "93.184.216.34")
    assert timeout == commons_portraits.API_TIMEOUT
    assert connection.closed
    method, path, headers = connection.calls[0]
    assert method == "GET"
    parsed = urlsplit(path)
    assert parsed.path == "/w/api.php"
    params = parse_qs(parsed.query)
    assert params["action"] == ["query"]
    assert params["formatversion"] == ["2"]
    assert params["generator"] == ["search"]
    assert params["gsrsearch"] == ["portrait bust marble filetype:bitmap"]
    assert params["gsrnamespace"] == ["6"]
    assert params["prop"] == ["imageinfo"]
    assert params["iiprop"] == ["url|size|mime|extmetadata"]
    assert headers["Accept"] == "application/json"
    assert headers["Accept-Encoding"] == "identity"
    assert headers["User-Agent"].startswith("CreatorCommonsPortrait/")
    assert "Authorization" not in headers and "Cookie" not in headers


def test_commons_search_filters_unsafe_or_disallowed_pages_and_dedupes(monkeypatch):
    valid = page(page_id=1, title="File:Marble bust one.jpg",
                 url="https://upload.wikimedia.org/wikipedia/commons/1/12/Marble_bust_one.jpg",
                 index=1)
    duplicate = page(page_id=1, title="File:Marble bust duplicate.jpg",
                     url="https://upload.wikimedia.org/wikipedia/commons/2/23/Marble_bust_duplicate.jpg",
                     index=2)
    cc_by = page(page_id=2, meta=metadata(license_code="cc-by-sa-4.0", short="CC BY-SA 4.0"), index=3)
    attr_required = page(page_id=3, meta=metadata(attr="true"), index=4)
    gif = page(page_id=4, mime="image/gif", index=5)
    too_big = page(page_id=5, size=commons_portraits.MAX_IMAGE_BYTES + 1, index=6)
    too_wide = page(page_id=6, width=commons_portraits.MAX_DIMENSION + 1, index=7)
    too_many_pixels = page(page_id=7, width=8000, height=5001, index=8)
    bad_host = page(page_id=8, url="https://evil.example/wikipedia/commons/1/12/x.jpg", index=9)
    bad_path = page(page_id=9, url="https://upload.wikimedia.org/wikipedia/commons/1/12/../../x.jpg", index=10)
    http_url = page(page_id=10, url="http://upload.wikimedia.org/wikipedia/commons/1/12/x.jpg", index=11)
    missing_info = page(page_id=11, index=12)
    missing_info.pop("imageinfo")
    bad_page = page(page_id=0, index=13)
    payload = {"query": {"pages": [duplicate, valid, cc_by, attr_required, gif, too_big, too_wide,
                                   too_many_pixels, bad_host, bad_path, http_url, missing_info, bad_page]}}
    connection = FakeConnection(api_response(payload))
    install(monkeypatch, connection)
    result = commons_portraits.search_portraits("portrait bust marble", "portrait", True)
    assert [item["pageId"] for item in result["results"]] == [1]
    assert result["results"][0]["title"] == "Marble bust one.jpg"
    assert connection.closed


def test_commons_search_caps_results_at_ten(monkeypatch):
    pages = [page(page_id=100 + number, title=f"File:Bust {number}.jpg",
                  url=f"https://upload.wikimedia.org/wikipedia/commons/1/12/Bust_{number}.jpg",
                  index=number) for number in range(12)]
    connection = FakeConnection(api_response({"query": {"pages": pages}}))
    install(monkeypatch, connection)
    result = commons_portraits.search_portraits("portrait bust marble", "portrait", True)
    assert len(result["results"]) == commons_portraits.MAX_RESULTS
    assert [item["pageId"] for item in result["results"]] == list(range(100, 110))


def test_metadata_cleaning_and_license_rules():
    raw = ('<div><script>alert(1)</script><a href="javascript:alert(2)">Artist</a>'
           ' \u202e\u200bName</div>\x00\x1f')
    assert commons_portraits._clean_metadata(raw, 100) == "Artist Name"
    assert commons_portraits._clean_metadata("x" * 50, 10) == "x" * 10
    assert commons_portraits._clean_metadata(None, 10) == ""
    assert commons_portraits._allowed_license(metadata()) == "CC0 1.0"
    assert commons_portraits._allowed_license(metadata("pd", "Public domain")) == "Public domain"
    assert commons_portraits._allowed_license(metadata("pd-usgov", "PD-USGov")) == "Public domain"
    assert commons_portraits._allowed_license(metadata("cc-by-sa-4.0", "CC BY-SA 4.0")) is None
    assert commons_portraits._allowed_license(metadata("cc0", "CC BY 4.0")) is None
    assert commons_portraits._allowed_license(metadata("pd", "Public domain", attr="true")) is None
    assert commons_portraits._allowed_license({}) is None
    assert commons_portraits._allowed_license(metadata("cc0", "CC0", usage="Creative Commons Attribution")) is None


@pytest.mark.parametrize("url,expected", [
    ("https://upload.wikimedia.org/wikipedia/commons/1/12/File.jpg?utm_source=x&utm_campaign=y",
     ("upload.wikimedia.org", "/wikipedia/commons/1/12/File.jpg")),
    ("https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/File.png/400px-File.png?utm_source=x",
     ("thumb.wikimedia.org", "/wikipedia/commons/thumb/a/ab/File.png/400px-File.png")),
    ("https://upload.wikimedia.org/wikipedia/commons/1/12/File%20Name.jpg#frag",
     ("upload.wikimedia.org", "/wikipedia/commons/1/12/File%20Name.jpg")),
])
def test_image_url_validation_accepts_and_strips_tracking(url, expected):
    assert commons_portraits._validate_image_url(url) == expected


@pytest.mark.parametrize("url", [
    "http://upload.wikimedia.org/wikipedia/commons/1/12/File.jpg",
    "https://user:pass@upload.wikimedia.org/wikipedia/commons/1/12/File.jpg",
    "https://upload.wikimedia.org:8443/wikipedia/commons/1/12/File.jpg",
    "https://upload.wikimedia.org.evil/wikipedia/commons/1/12/File.jpg",
    "https://evil.example/wikipedia/commons/1/12/File.jpg",
    "https://commons.wikimedia.org/wiki/File:Test.jpg",
    "https://upload.wikimedia.org/images/File.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/1/12/../../etc/passwd",
    "https://upload.wikimedia.org/wikipedia/commons/1/12/%2e%2e",
    "https://upload.wikimedia.org/wikipedia/commons/1/12/a%2fb.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/1/12/",
    "https://upload.wikimedia.org/wikipedia/commons/zz/12/File.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/1/12/File with space.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/File.jpg/400px-File.jpg",
    "https://thumb.wikimedia.org/wikipedia/commons/1/12/File.jpg",
    "https://upload.wikimedia.org/wikipedia/commons/1/12/File.jpg\\evil",
    "javascript:alert(1)",
    None,
    42,
])
def test_image_url_validation_rejects_disallowed_targets(url):
    with pytest.raises(commons_portraits.CommonsPortraitError):
        commons_portraits._validate_image_url(url)


def test_commons_api_failures_are_safe_and_close_connections(monkeypatch):
    cases = [
        (FakeResponse(b"", status=302, headers={"Content-Type": "application/json"}), 400, "重定向"),
        (FakeResponse(json.dumps({"error": {"code": "badvalue", "info": "secret-detail"}}).encode(),
                      headers={"Content-Type": "application/json"}), 503, "接口返回错误"),
        (FakeResponse(b"<html>bad</html>", headers={"Content-Type": "text/html"}), 503, "响应类型"),
        (FakeResponse(b"{bad", headers={"Content-Type": "application/json"}), 503, "不符合约定"),
        (FakeResponse(b"x" * (commons_portraits.MAX_API_BYTES + 1),
                      headers={"Content-Type": "application/json"}), 413, "大小限制"),
        (FakeResponse(b"{}", headers={"Content-Type": "application/json", "Content-Encoding": "gzip"}),
         400, "压缩"),
        (FakeResponse(b"{}", headers={"Content-Type": "application/json", "Content-Length": "999999999"}),
         413, "大小限制"),
        (FakeResponse(b"{}", headers={"Content-Type": "application/json", "Content-Length": "abc"}),
         503, "长度不合法"),
        (FakeResponse(b"{}", status=500, headers={"Content-Type": "application/json"}), 502, "上游 HTTP 500"),
        (FakeResponse(b"{}", status=503, headers={"Content-Type": "application/json"}), 502, "上游 HTTP 503"),
        (FakeResponse(b"", status=429, headers={"Content-Type": "text/plain"}), 429, "限流"),
        (FakeResponse(json.dumps({"error": {"code": "ratelimited", "info": "secret-detail"}}).encode(),
                      headers={"Content-Type": "application/json"}), 429, "限流"),
        (FakeResponse(json.dumps({"error": {"code": "maxlag", "info": "secret-detail"}}).encode(),
                      headers={"Content-Type": "application/json"}), 429, "maxlag"),
    ]
    for response, status, expected in cases:
        connection = FakeConnection(response)
        install(monkeypatch, connection)
        with pytest.raises(commons_portraits.CommonsPortraitError) as error:
            commons_portraits.search_portraits("portrait bust marble", "portrait", True)
        assert error.value.status == status
        assert expected in str(error.value)
        assert "secret-detail" not in str(error.value)
        assert "imageBase64" not in str(error.value)
        assert len(connection.calls) == 1
        if expected == "接口返回错误":
            assert "badvalue" in str(error.value)
        assert connection.closed
    connection = FakeConnection(FakeResponse(b"{}", headers={"Content-Type": "application/json"}),
                                error=OSError("secret-detail"))
    install(monkeypatch, connection)
    with pytest.raises(commons_portraits.CommonsPortraitError) as error:
        commons_portraits.search_portraits("portrait bust marble", "portrait", True)
    assert error.value.status == 504
    assert "secret-detail" not in str(error.value)
    assert connection.closed


def test_commons_api_timeout_and_private_dns_are_safe(monkeypatch):
    connection = FakeConnection(FakeResponse(b"{}", headers={"Content-Type": "application/json"}))
    original_public = research_tools._public_address
    install(monkeypatch, connection)
    ticks = iter([0.0, 1000.0])
    monkeypatch.setattr(commons_portraits.time, "monotonic", lambda: next(ticks))
    with pytest.raises(commons_portraits.CommonsPortraitError) as error:
        commons_portraits.search_portraits("portrait bust marble", "portrait", True)
    assert error.value.status == 504
    assert "超时" in str(error.value)
    assert connection.closed
    monkeypatch.setattr(commons_portraits.time, "monotonic", lambda: 0.0)
    monkeypatch.setattr(research_tools, "_public_address", original_public)

    def answer(ip):
        return (socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443))

    monkeypatch.setattr(research_tools.socket, "getaddrinfo",
                        lambda *a, **k: [answer("93.184.216.34"), answer("127.0.0.1")])
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection",
                        lambda *a, **k: pytest.fail("私网地址不能建立连接"))
    with pytest.raises(commons_portraits.CommonsPortraitError) as error:
        commons_portraits.search_portraits("portrait bust marble", "portrait", True)
    assert error.value.status == 503
    assert "非公网" in str(error.value)


def test_portrait_fetch_requires_confirmation_page_id_and_switch(monkeypatch):
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("校验失败不应解析"))
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection", lambda *a: pytest.fail("校验失败不应连接"))
    for confirmed in (None, False, "true", 1):
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": confirmed})
        assert error.value.status_code == 403
        assert "确认" in error.value.detail
    for page_id in (None, True, "61206306", 0, -1, 1.5, 2_000_000_001, [1]):
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "portrait_fetch", "pageId": page_id, "confirmed": True})
        assert error.value.status_code == 400
        assert "编号" in error.value.detail
    monkeypatch.delenv("CREATOR_COMMONS_PORTRAITS_ENABLED", raising=False)
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
    assert error.value.status_code == 503
    assert "CREATOR_COMMONS_PORTRAITS_ENABLED" in error.value.detail


@pytest.mark.parametrize("mime,title,url,raw", [
    ("image/jpeg", "File:Marble male portrait bust MET DP333739.jpg", UPLOAD_JPEG, JPEG_BYTES),
    ("image/png", "File:Marble portrait bust.png",
     "https://upload.wikimedia.org/wikipedia/commons/a/ab/Marble_portrait_bust.png?utm_source=x",
     PNG_BYTES),
])
def test_portrait_fetch_reverifies_metadata_and_returns_verified_image(monkeypatch, mime, title, url, raw):
    info = page(page_id=61206306, title=title, url=url, size=len(raw), mime=mime, width=4, height=3)
    api = FakeConnection(api_response({"query": {"pages": [info]}}))
    image = FakeConnection(FakeResponse(raw, headers={
        "Content-Type": mime, "Content-Length": str(len(raw))}))
    calls = install(monkeypatch, api, image)
    result = voice_console.action({
        "action": "portrait_fetch", "pageId": 61206306, "confirmed": True,
        "url": "https://evil.example/private.jpg", "sourceUrl": "https://evil.example/private.jpg",
    })
    assert set(result) == {"imageBase64", "mime", "sourceUrl", "license", "author", "title", "sha256"}
    assert base64.b64decode(result["imageBase64"], validate=True) == raw
    assert result["mime"] == mime
    assert result["sha256"] == hashlib.sha256(raw).hexdigest()
    assert result["license"] == "CC0 1.0"
    assert result["author"] == "Roman Sculptor"
    assert result["title"] == title[5:].replace("_", " ")
    assert result["sourceUrl"] == (
        "https://commons.wikimedia.org/wiki/" + quote(title.replace(" ", "_"), safe="/:"))
    assert "?" not in result["sourceUrl"] and "utm_" not in result["sourceUrl"]
    assert "evil.example" not in json.dumps(result, ensure_ascii=False)
    assert [host for host, address, timeout, connection in calls] == (
        ["commons.wikimedia.org", "upload.wikimedia.org"])
    for host, address, timeout, connection in calls:
        assert address == "93.184.216.34"
        assert connection.closed
    api_connection = calls[0][3]
    assert parse_qs(urlsplit(api_connection.calls[0][1]).query)["pageids"] == ["61206306"]
    image_connection = calls[1][3]
    method, path, headers = image_connection.calls[0]
    assert method == "GET"
    assert path == urlsplit(url).path
    assert "?" not in path and "utm_" not in path
    assert headers["Accept"] == "image/jpeg,image/png"
    assert headers["Accept-Encoding"] == "identity"
    assert headers["User-Agent"].startswith("CreatorCommonsPortrait/")
    assert "Authorization" not in headers and "Cookie" not in headers


def test_portrait_fetch_rejects_disallowed_metadata_before_download(monkeypatch):
    base = page(page_id=61206306, size=len(JPEG_BYTES), width=4, height=3)
    cases = []
    missing = copy.deepcopy(base)
    missing["missing"] = True
    cases.append(({"query": {"pages": [missing]}}, 404, "不存在"))
    other = copy.deepcopy(base)
    other["pageid"] = 61206307
    cases.append(({"query": {"pages": [other]}}, 404, "不存在"))
    cc_by = copy.deepcopy(base)
    cc_by["imageinfo"][0]["extmetadata"] = metadata("cc-by-sa-4.0", "CC BY-SA 4.0")
    cases.append(({"query": {"pages": [cc_by]}}, 403, "许可"))
    oversize = copy.deepcopy(base)
    oversize["imageinfo"][0]["size"] = commons_portraits.MAX_IMAGE_BYTES + 1
    cases.append(({"query": {"pages": [oversize]}}, 413, "2 MB"))
    huge_pixels = copy.deepcopy(base)
    huge_pixels["imageinfo"][0]["width"] = commons_portraits.MAX_DIMENSION + 1
    cases.append(({"query": {"pages": [huge_pixels]}}, 413, "像素"))
    gif = copy.deepcopy(base)
    gif["imageinfo"][0]["mime"] = "image/gif"
    cases.append(({"query": {"pages": [gif]}}, 400, "JPEG"))
    bad_host = copy.deepcopy(base)
    bad_host["imageinfo"][0]["url"] = "https://evil.example/wikipedia/commons/1/12/x.jpg"
    cases.append(({"query": {"pages": [bad_host]}}, 400, "主机"))
    bad_path = copy.deepcopy(base)
    bad_path["imageinfo"][0]["url"] = "https://upload.wikimedia.org/images/x.jpg"
    cases.append(({"query": {"pages": [bad_path]}}, 400, "路径"))
    bad_ns = copy.deepcopy(base)
    bad_ns["ns"] = 0
    cases.append(({"query": {"pages": [bad_ns]}}, 400, "File"))
    bad_title = copy.deepcopy(base)
    bad_title["title"] = "Not a file"
    cases.append(({"query": {"pages": [bad_title]}}, 400, "标题"))
    bad_size = copy.deepcopy(base)
    bad_size["imageinfo"][0]["size"] = True
    cases.append(({"query": {"pages": [bad_size]}}, 400, "信息无效"))
    for payload, status, expected in cases:
        connection = FakeConnection(api_response(payload))
        install(monkeypatch, connection)
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
        assert error.value.status_code == status
        assert expected in error.value.detail
        assert connection.closed


def test_portrait_fetch_rejects_bad_download_responses_and_limits(monkeypatch):
    def run_case(headers, payload, expected_status, expected_text, page_kwargs=None, raw=None):
        info = page(page_id=61206306, size=len(raw if raw is not None else JPEG_BYTES),
                    **{"width": 4, "height": 3, **(page_kwargs or {})})
        api = FakeConnection(api_response({"query": {"pages": [info]}}))
        image = FakeConnection(FakeResponse(payload if payload is not None else JPEG_BYTES, headers=headers))
        install(monkeypatch, api, image)
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
        assert error.value.status_code == expected_status
        assert expected_text in error.value.detail
        assert api.closed and image.closed

    info = page(page_id=61206306, size=len(JPEG_BYTES), width=4, height=3)
    api = FakeConnection(api_response({"query": {"pages": [info]}}))
    image = FakeConnection(FakeResponse(b"", status=302, headers={"Content-Type": "image/jpeg"}))
    install(monkeypatch, api, image)
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
    assert error.value.status_code == 400 and "重定向" in error.value.detail
    assert api.closed and image.closed

    run_case({"Content-Type": "image/jpeg", "Content-Encoding": "gzip"}, JPEG_BYTES, 400, "压缩")
    run_case({"Content-Type": "text/html"}, JPEG_BYTES, 400, "JPEG")
    run_case({"Content-Type": "image/png"}, JPEG_BYTES, 400, "类型")
    run_case({"Content-Type": "image/jpeg", "Content-Length": str(commons_portraits.MAX_IMAGE_BYTES + 1)},
             JPEG_BYTES, 413, "2 MB")
    run_case({"Content-Type": "image/jpeg", "Content-Length": str(len(JPEG_BYTES) + 1)},
             JPEG_BYTES, 400, "长度与文件信息不一致")
    run_case({"Content-Type": "image/jpeg"}, JPEG_BYTES[:-1], 400, "长度与文件信息不一致")
    run_case({"Content-Type": "image/jpeg"}, JPEG_BYTES, 400, "像素尺寸与文件信息不一致",
             page_kwargs={"width": 5, "height": 3})
    run_case({"Content-Type": "image/jpeg"}, PNG_BYTES, 400, "图片类型与文件信息不一致",
             page_kwargs={"width": 4, "height": 3}, raw=PNG_BYTES)
    run_case({"Content-Type": "image/jpeg"}, b"<html>not image</html>", 400, "不是受支持",
             page_kwargs={"width": 4, "height": 3}, raw=b"<html>not image</html>")
    with monkeypatch.context() as patch:
        patch.setattr(commons_portraits, "MAX_IMAGE_BYTES", 16)
        info = page(page_id=61206306, size=10, width=4, height=3)
        api = FakeConnection(api_response({"query": {"pages": [info]}}))
        image = FakeConnection(FakeResponse(JPEG_BYTES, headers={"Content-Type": "image/jpeg"}))
        install(patch, api, image)
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
        assert error.value.status_code == 413 and "2 MB" in error.value.detail
        assert api.closed and image.closed
    info = page(page_id=61206306, size=len(JPEG_BYTES), width=4, height=3)
    api = FakeConnection(api_response({"query": {"pages": [info]}}))
    image = FakeConnection(error=OSError("secret-detail"))
    install(monkeypatch, api, image)
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
    assert error.value.status_code == 504
    assert "secret-detail" not in error.value.detail
    assert api.closed and image.closed


@pytest.mark.parametrize("upstream_status,expected_status,expected_text", [
    (429, 429, "限流"),
    (500, 502, "上游 HTTP 500"),
    (502, 502, "上游 HTTP 502"),
    (503, 502, "上游 HTTP 503"),
])
def test_portrait_fetch_separates_rate_limit_and_upstream_5xx_without_retry(
        monkeypatch, upstream_status, expected_status, expected_text):
    info = page(page_id=61206306, size=len(JPEG_BYTES), width=4, height=3)
    api = FakeConnection(api_response({"query": {"pages": [info]}}))
    image = FakeConnection(FakeResponse(b"", status=upstream_status, headers={"Content-Type": "text/plain"}))
    install(monkeypatch, api, image)
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
    assert error.value.status_code == expected_status
    assert expected_text in error.value.detail
    if upstream_status == 429:
        assert "已停止请求" in error.value.detail
    assert "imageBase64" not in error.value.detail
    assert "base64" not in error.value.detail.lower()
    assert api.closed and image.closed
    assert len(image.calls) == 1


def test_portrait_fetch_api_rate_limit_stops_before_image(monkeypatch):
    api = FakeConnection(FakeResponse(b"", status=429, headers={"Content-Type": "text/plain"}))
    install(monkeypatch, api)
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "portrait_fetch", "pageId": 61206306, "confirmed": True})
    assert error.value.status_code == 429
    assert "限流" in error.value.detail
    assert "已停止请求" in error.value.detail
    assert "base64" not in error.value.detail.lower()
    assert api.closed
    assert len(api.calls) == 1


def test_portrait_fetch_download_timeout_is_safe(monkeypatch):
    connection = FakeConnection(FakeResponse(JPEG_BYTES, headers={"Content-Type": "image/jpeg"}))
    install(monkeypatch, connection)
    ticks = iter([0.0, 1000.0])
    monkeypatch.setattr(commons_portraits.time, "monotonic", lambda: next(ticks))
    with pytest.raises(commons_portraits.CommonsPortraitError) as error:
        commons_portraits._download_image("upload.wikimedia.org",
                                          "/wikipedia/commons/1/12/Marble_male_portrait_bust_MET_DP333739.jpg",
                                          "image/jpeg", len(JPEG_BYTES))
    assert error.value.status == 504
    assert "超时" in str(error.value)
    assert connection.closed


def test_verify_image_checks_type_structure_pixels_and_caps():
    assert commons_portraits.verify_image(JPEG_BYTES) == ("image/jpeg", 4, 3)
    assert commons_portraits.verify_image(PNG_BYTES) == ("image/png", 4, 3)
    bad_crc = bytearray(PNG_BYTES)
    bad_crc[20] ^= 0xFF
    invalid = [
        b"", b"<html>", b"\x00" * 32, PNG_BYTES[:-1], bytes(bad_crc), PNG_BYTES + b"x",
        b"\xff\xd8\xff\xd9", JPEG_BYTES[:-2], b"\xff\xd8\x00\x00", b"\xff\xd8\xff\xc0\x00\x02\xff\xd9",
    ]
    for data in invalid:
        with pytest.raises(commons_portraits.CommonsPortraitError):
            commons_portraits.verify_image(data)
    for width, height in ((commons_portraits.MAX_DIMENSION + 1, 1),
                          (8000, 5001)):
        with pytest.raises(commons_portraits.CommonsPortraitError) as error:
            commons_portraits.verify_image(png_header(width, height))
        assert error.value.status == 413
    with pytest.raises(commons_portraits.CommonsPortraitError):
        commons_portraits.verify_image("not-bytes")


def test_cli_requires_confirm_without_network(monkeypatch, capsys):
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("未确认不应解析"))
    assert commons_portraits.main(["--query", "portrait bust marble"]) == 2
    output = json.loads(capsys.readouterr().out)
    assert output["ok"] is False
    assert "confirm" in output["error"]
