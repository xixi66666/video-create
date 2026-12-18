import hashlib
import json
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import character_sources, research_tools, voice_console, voice_dubbing


class FakeResponse:
    def __init__(self, payload, status=200, headers=None, fail=None):
        self.payload = payload
        self.status = status
        self.headers = headers if headers is not None else {"Content-Type": "audio/wav"}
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


class FakeTool:
    def invoke(self, args):
        raise AssertionError("不应调用搜索工具")


class InlinePool:
    def __init__(self):
        self.submitted = 0

    def submit(self, fn, *args, **kwargs):
        self.submitted += 1
        fn(*args, **kwargs)


WAV_BYTES = (b"RIFF" + (36).to_bytes(4, "little") + b"WAVEfmt " + b"\x10\x00\x00\x00"
             + b"\x01\x00\x01\x00" + (44100).to_bytes(4, "little")
             + b"\x88\x58\x01\x00\x02\x00\x10\x00data" + (0).to_bytes(4, "little"))
MP4_BYTES = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 32


@pytest.fixture(autouse=True)
def isolate(tmp_path, monkeypatch):
    (tmp_path / "library").mkdir()
    monkeypatch.setattr(voice_console.local_voice_config, "CONFIG_PATH", tmp_path / "model.local")
    monkeypatch.setattr(voice_console, "LIBRARY", (tmp_path / "library").resolve())
    monkeypatch.setattr(voice_console, "JOBS", {})
    for key in ("CREATOR_RESEARCH_ENABLED", "CREATOR_RESEARCH_ALLOWED_HOSTS", "CREATOR_RESEARCH_SEARCH_URL",
                "CREATOR_RESEARCH_PROVIDER", "DEEPSEEK_API_KEY", "CREATOR_CHARACTER_DOWNLOAD_ENABLED",
                "CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS", "CREATOR_WORKSPACE_REMOTE_REQUIRED",
                "CREATOR_VOICE_DB_HOST", "CREATOR_VOICE_DB_PORT", "CREATOR_VOICE_DB_USER",
                "CREATOR_VOICE_DB_PASSWORD", "CREATOR_VOICE_DB_NAME", "MIMO_API_KEY"):
        monkeypatch.delenv(key, raising=False)


@pytest.fixture
def search_ready(monkeypatch):
    monkeypatch.setenv("CREATOR_RESEARCH_ENABLED", "true")
    monkeypatch.setenv("CREATOR_RESEARCH_ALLOWED_HOSTS", "search.example")
    monkeypatch.setenv("CREATOR_RESEARCH_SEARCH_URL", "https://search.example/find")


@pytest.fixture
def download_env(monkeypatch):
    monkeypatch.setenv("CREATOR_CHARACTER_DOWNLOAD_ENABLED", "true")
    monkeypatch.setenv("CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS", "media.example")


def install_search(monkeypatch, payload, status=200):
    response = FakeResponse(json.dumps(payload).encode("utf-8"), status=status,
                            headers={"Content-Type": "application/json"})
    connection = FakeConnection(response)
    monkeypatch.setattr(research_tools, "_public_address", lambda host: "93.184.216.34")
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection",
                        lambda host, address, timeout: connection)
    return connection


def install_download(monkeypatch, response):
    connection = FakeConnection(response)
    monkeypatch.setattr(research_tools, "_public_address", lambda host: "93.184.216.34")
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection",
                        lambda host, address, timeout: connection)
    return connection


def test_search_requires_explicit_confirmation(monkeypatch, search_ready):
    monkeypatch.setattr(research_tools, "search_research_sources", FakeTool())
    for confirmed in (None, False, "true", 1):
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "character_search", "query": "温柔女声", "kind": "voice",
                                  "confirmed": confirmed})
        assert error.value.status_code == 403
        assert "确认" in error.value.detail


def test_search_disabled_does_not_connect(monkeypatch):
    monkeypatch.setattr(research_tools, "search_research_sources", FakeTool())
    monkeypatch.setattr(research_tools.socket, "getaddrinfo", lambda *a, **k: pytest.fail("禁用时不应访问网络"))
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "character_search", "query": "温柔女声", "kind": "voice", "confirmed": True})
    assert error.value.status_code == 503
    assert "未启用" in error.value.detail


def test_search_never_calls_paid_provider(monkeypatch, search_ready):
    monkeypatch.setenv("CREATOR_RESEARCH_PROVIDER", "deepseek")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-private-key")
    monkeypatch.setattr(research_tools, "search_research_sources", FakeTool())
    monkeypatch.setattr(research_tools.httpx, "Client", lambda **kwargs: pytest.fail("不应调用付费搜索"))
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "character_search", "query": "温柔女声", "kind": "voice", "confirmed": True})
    assert error.value.status_code == 503
    assert "付费" in error.value.detail
    assert "test-private-key" not in error.value.detail


def test_search_filters_dangerous_urls_dedupes_and_keeps_kind(monkeypatch, search_ready):
    payload = {"results": [
        {"title": "  温柔\n女声  ", "url": "HTTPS://Media.Example:443/voice?id=1", "snippet": "  可试听\n片段 "},
        {"title": "重复", "url": "https://media.example/voice?id=1", "snippet": "重复"},
        {"title": "片段", "url": "https://media.example/voice?id=1#frag", "snippet": "x"},
        {"title": "脚本", "url": "javascript:alert(1)", "snippet": "x"},
        {"title": "文件", "url": "file:///etc/passwd", "snippet": "x"},
        {"title": "凭据", "url": "https://user:pass@media.example/a", "snippet": "x"},
        {"title": "内网IP", "url": "http://127.0.0.1/a", "snippet": "x"},
        {"title": "本机", "url": "http://localhost/a", "snippet": "x"},
        {"title": "端口", "url": "https://media.example:8443/a", "snippet": "x"},
        {"title": "候选网页", "url": "http://example.org/page", "snippet": "网页线索"},
    ]}
    for bad in ("https://media.example\\evil/a", "https://printer.local/a", "https://129.0.0.1/a", 42):
        assert character_sources._candidate_url(bad) is None
    connection = install_search(monkeypatch, payload)
    for kind in ("voice", "portrait"):
        connection.response.offset = 0
        result = voice_console.action({"action": "character_search", "query": "温柔 女声 & 素材",
                                       "kind": kind, "confirmed": True})
        assert [item["url"] for item in result["results"]] == [
            "https://media.example/voice?id=1", "http://example.org/page"]
        assert result["results"][0] == {"title": "温柔 女声", "url": "https://media.example/voice?id=1",
                                        "snippet": "可试听 片段"}
        assert "未核验" in result["note"]
        assert "不会自动下载" in result["note"]
    assert connection.calls[0][1] == "/find?q=%E6%B8%A9%E6%9F%94+%E5%A5%B3%E5%A3%B0+%26+%E7%B4%A0%E6%9D%90"
    assert connection.closed


def test_search_rejects_invalid_kind_and_query(monkeypatch, search_ready):
    monkeypatch.setattr(research_tools, "search_research_sources", FakeTool())
    for data in ({"query": "x", "kind": "video", "confirmed": True},
                 {"query": "", "kind": "voice", "confirmed": True},
                 {"query": "x" * 301, "kind": "voice", "confirmed": True},
                 {"query": "x\n", "kind": "voice", "confirmed": True}):
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "character_search", **data})
        assert error.value.status_code == 400


def test_search_contract_error_does_not_leak_credentials(monkeypatch, search_ready):
    install_search(monkeypatch, {"results": [42]})
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": "character_search", "query": "test", "kind": "portrait", "confirmed": True})
    assert error.value.status_code == 400
    assert "不符合约定" in error.value.detail


def test_download_requires_switch_allowlist_and_authorization(monkeypatch):
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.download_media("https://media.example/a.wav")
    assert error.value.status == 503
    monkeypatch.setenv("CREATOR_CHARACTER_DOWNLOAD_ENABLED", "true")
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.download_media("https://media.example/a.wav")
    assert error.value.status == 503
    monkeypatch.setenv("CREATOR_CHARACTER_DOWNLOAD_ALLOWED_HOSTS", "media.example")
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.download_media("https://evil.example/a.wav")
    assert error.value.status == 403
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.validate_authorization("已取得授权", False)
    assert error.value.status == 403
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.validate_authorization("已取得授权", "true")
    assert error.value.status == 403
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.validate_authorization("   ", True)
    assert error.value.status == 400
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.validate_authorization("x" * 1001, True)
    assert error.value.status == 400
    assert character_sources.validate_authorization("  已取得\n书面授权  ", True) == "已取得 书面授权"


def test_download_rejects_unsafe_urls_before_dns(monkeypatch, download_env):
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("非法来源不能解析"))
    unsafe = [
        "http://media.example/a.wav", "https://user:pass@media.example/a.wav",
        "https://media.example:8443/a.wav", "https://media.example/a.wav#frag",
        "https://127.0.0.1/a.wav", "https://media.example./a.wav", "https://media..example/a.wav",
        "https://evil.example/a.wav", "https://media.example/list.m3u8",
        "https://media.example/list.M3U8?token=1", "https://media.example/x%2em3u8",
        "https://media.example/play.pls", "ftp://media.example/a.wav", "not-a-url",
        "https://media.example/a\\b.wav", "https://media.example/a b.wav",
        "https://media.example/a.wav\n", "https://media.example/a.wav " + "x" * 2050,
    ]
    for url in unsafe:
        with pytest.raises(character_sources.CharacterSourceError):
            character_sources.download_media(url)
    with pytest.raises(character_sources.CharacterSourceError):
        character_sources.validate_authorization(None, True)
    with pytest.raises(character_sources.CharacterSourceError):
        character_sources.validate_authorization("授权\x00备注", True)


def test_download_rejects_private_or_mixed_dns_before_connect(monkeypatch, download_env):
    def answer(ip):
        return (2, 1, 6, "", (ip, 443))
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection",
                        lambda *a, **k: pytest.fail("私网地址不能建立连接"))
    for records in ([answer("93.184.216.34"), answer("127.0.0.1")], [answer("10.0.0.8")],
                    [answer("169.254.169.254")], [answer("::1")]):
        monkeypatch.setattr(research_tools.socket, "getaddrinfo", lambda *a, **k: records)
        with pytest.raises(character_sources.CharacterSourceError) as error:
            character_sources.download_media("https://media.example/a.wav")
        assert "非公网" in str(error.value) or "没有可用地址" in str(error.value)


def test_download_rejects_redirect_oversize_types_playlists_and_closes(monkeypatch, download_env):
    cases = [
        (FakeResponse(b"", status=302), "非 200"),
        (FakeResponse(b"x", headers={"Content-Type": "audio/wav", "Content-Length": str(20 * 1024 * 1024 + 1)}), "大小上限"),
        (FakeResponse(b"x", headers={"Content-Type": "text/html"}), "仅支持直接返回音视频文件"),
        (FakeResponse(b"#EXTM3U\n", headers={"Content-Type": "audio/x-mpegurl"}), "播放列表"),
        (FakeResponse(b"#EXTM3U\n#EXTINF:1,\n", headers={"Content-Type": "audio/mpeg"}), "播放列表"),
        (FakeResponse(b"<?xml version='1.0'?><MPD></MPD>", headers={"Content-Type": "audio/mpeg"}), "播放列表"),
        (FakeResponse(b"<html><body>x</body></html>", headers={"Content-Type": "audio/wav"}), "网页链接"),
        (FakeResponse(b"\x00" * 100, headers={"Content-Type": "audio/wav", "Content-Length": "100"}), "不是受支持"),
        (FakeResponse(WAV_BYTES, headers={"Content-Type": "audio/wav", "Content-Encoding": "gzip"}), "压缩"),
        (FakeResponse(WAV_BYTES, headers={"Content-Type": "audio/wav", "Content-Length": "100"}), "长度"),
        (FakeResponse(WAV_BYTES, headers={"Content-Type": "audio/wav", "Content-Length": "abc"}), "长度不合法"),
    ]
    for response, expected in cases:
        connection = install_download(monkeypatch, response)
        with pytest.raises(character_sources.CharacterSourceError) as error:
            character_sources.download_media("https://media.example/a.wav")
        assert expected in str(error.value)
        assert connection.closed


def test_download_enforces_streaming_byte_cap(monkeypatch, download_env):
    monkeypatch.setattr(character_sources, "MAX_DOWNLOAD_BYTES", 64)
    payload = WAV_BYTES + b"x" * 40
    connection = install_download(monkeypatch, FakeResponse(payload, headers={"Content-Type": "audio/wav"}))
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.download_media("https://media.example/a.wav")
    assert error.value.status == 413
    assert "大小上限" in str(error.value)
    assert connection.closed


def test_download_validates_magic_formats_and_pins_connection(monkeypatch, download_env):
    valid = [
        WAV_BYTES, MP4_BYTES, b"ID3\x04\x00\x00\x00\x00\x00\x00" + b"\x00" * 8,
        b"OggS\x00\x02" + b"\x00" * 12, b"fLaC\x00\x00\x00\x22" + b"\x00" * 8,
        b"\x1a\x45\xdf\xa3\x01\x00\x00\x00" + b"\x00" * 8,
        b"RIFF\x24\x00\x00\x00AVI " + b"\x00" * 12,
        b"FORM\x00\x00\x00\x10AIFF" + b"\x00" * 12,
        b"\xff\xfb\x90\x64" + b"\x00" * 12,
        b"\xff\xf1\x50\x80" + b"\x00" * 12,
        b"\x47" + b"\x00" * 187 + b"\x47" + b"\x00" * 187,
    ]
    for data in valid:
        assert character_sources.validate_media_bytes(data) is None
    for data in (b"", b"<html>", b"#EXTM3U\n", b"\x00" * 40, b"<MPD></MPD>"):
        with pytest.raises(character_sources.CharacterSourceError):
            character_sources.validate_media_bytes(data)
    calls = []
    def factory(host, address, timeout):
        connection = FakeConnection(FakeResponse(WAV_BYTES, headers={
            "Content-Type": "audio/wav; charset=binary", "Content-Length": str(len(WAV_BYTES))}))
        calls.append((host, address, timeout, connection))
        return connection
    monkeypatch.setattr(research_tools, "_public_address", lambda host: "93.184.216.34")
    monkeypatch.setattr(research_tools, "_PinnedHTTPSConnection", factory)
    assert character_sources.download_media("https://media.example:443/voice.wav?token=abc") == WAV_BYTES
    host, address, timeout, connection = calls[0]
    assert (host, address) == ("media.example", "93.184.216.34")
    assert timeout == character_sources.DOWNLOAD_TIMEOUT
    assert connection.calls[0][0:2] == ("GET", "/voice.wav?token=abc")
    assert connection.calls[0][2]["Accept-Encoding"] == "identity"
    assert connection.closed


def test_download_timeout_and_transport_errors_are_safe(monkeypatch, download_env):
    with monkeypatch.context() as patch:
        ticks = iter([0.0, 1000.0])
        patch.setattr(character_sources.time, "monotonic", lambda: next(ticks))
        connection = install_download(patch, FakeResponse(WAV_BYTES))
        with pytest.raises(character_sources.CharacterSourceError) as error:
            character_sources.download_media("https://media.example/a.wav")
        assert "超时" in str(error.value)
        assert connection.closed
    connection = install_download(monkeypatch, FakeResponse(WAV_BYTES, fail=TimeoutError("secret-detail")))
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.download_media("https://media.example/a.wav")
    assert "secret-detail" not in str(error.value)
    assert connection.closed
    connection = install_download(monkeypatch, FakeResponse(WAV_BYTES))
    connection.error = OSError("secret-detail")
    connection.response = None
    with pytest.raises(character_sources.CharacterSourceError) as error:
        character_sources.download_media("https://media.example/a.wav")
    assert "secret-detail" not in str(error.value)
    assert connection.closed


@pytest.fixture
def handoff(monkeypatch, download_env):
    pool = InlinePool()
    calls = {"subprocess": [], "import": [], "manifest": None}
    monkeypatch.setattr(voice_console, "POOL", pool)
    monkeypatch.setattr(voice_console, "roles", lambda: [])
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: True)
    monkeypatch.setenv("MIMO_API_KEY", "mimo-secret")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "deepseek-secret")
    monkeypatch.setenv("OPENAI_API_KEY", "openai-secret")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "anthropic-secret")
    monkeypatch.setenv("CUSTOM_API_KEY", "custom-secret")
    monkeypatch.setenv("OTHER_PROVIDER_KEY", "other-secret")
    monkeypatch.setenv("SOME_SECRET", "some-secret")
    monkeypatch.setenv("HF_TOKEN", "hf-secret")
    monkeypatch.setenv("CREATOR_VOICE_DB_PASSWORD", "db-password-secret")
    monkeypatch.setenv("CREATOR_RUNTIME_TOKEN", "runtime-token-secret")

    def fake_import(role):
        calls["import"].append(role)
        calls["manifest"] = json.loads((Path(role) / "manifest.json").read_text(encoding="utf-8"))

    monkeypatch.setattr(voice_console.voice_database, "import_role", fake_import)

    def fake_run(cmd, **kwargs):
        recorded = {"cmd": list(cmd), "env": dict(kwargs["env"])}
        for arg in cmd:
            if str(arg).replace("\\", "/").endswith("/upload.media"):
                with open(arg, "rb") as handle:
                    recorded["upload"] = handle.read()
        role_dir = Path(kwargs["env"]["VOICELIB_HOME"]) / cmd[3]
        role_dir.mkdir(parents=True, exist_ok=True)
        (role_dir / "manifest.json").write_text(json.dumps({
            "character_id": cmd[3], "source": {"file": "upload.media"}, "separator": None,
            "clips": [{"start": 0, "end": 10, "original": "01-original.wav",
                       "vocals": "01-vocals.wav", "sha1": "fingerprint"}],
        }, ensure_ascii=False), encoding="utf-8")
        calls["subprocess"].append(recorded)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(voice_console.subprocess, "run", fake_run)
    return pool, calls


def test_child_env_strips_unneeded_api_keys(monkeypatch):
    monkeypatch.setenv("MIMO_API_KEY", "mimo-secret")
    for name in ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "CUSTOM_API_KEY", "OTHER_PROVIDER_KEY",
                 "SOME_SECRET", "HF_TOKEN", "CREATOR_VOICE_DB_PASSWORD", "CREATOR_RUNTIME_TOKEN"):
        monkeypatch.setenv(name, "secret-value")
    extract_env = voice_console._child_env("library", ["extract", "new_voice", "upload.media"])
    assert extract_env["VOICELIB_HOME"] == "library"
    assert extract_env["PYTHONIOENCODING"] == "utf-8"
    for name in ("MIMO_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "CUSTOM_API_KEY",
                 "OTHER_PROVIDER_KEY", "SOME_SECRET", "HF_TOKEN", "CREATOR_VOICE_DB_PASSWORD",
                 "CREATOR_RUNTIME_TOKEN"):
        assert name not in extract_env
    speak_env = voice_console._child_env("library", ["speak", "new_voice"])
    assert speak_env["MIMO_API_KEY"] == "mimo-secret"
    for name in ("DEEPSEEK_API_KEY", "OPENAI_API_KEY", "CUSTOM_API_KEY", "OTHER_PROVIDER_KEY",
                 "SOME_SECRET", "HF_TOKEN", "CREATOR_VOICE_DB_PASSWORD", "CREATOR_RUNTIME_TOKEN"):
        assert name not in speak_env


def test_character_extract_hands_verified_bytes_to_upload_and_mysql(monkeypatch, handoff, download_env):
    pool, calls = handoff
    connection = install_download(monkeypatch, FakeResponse(
        WAV_BYTES, headers={"Content-Type": "audio/wav", "Content-Length": str(len(WAV_BYTES))}))
    assert character_sources.safe_source_url(
        "https://media.example:443/voice.wav?sig=query-secret#frag") == "https://media.example/voice.wav"
    with pytest.raises(character_sources.CharacterSourceError):
        character_sources.safe_source_url("https://user:pass@media.example/voice.wav")
    result = voice_console.action({
        "action": "character_extract", "role": "new_voice",
        "source": "https://media.example:443/voice.wav?sig=secret-token",
        "rightsNote": "已取得创作者书面授权，仅用于本项目声音角色", "voiceAllowed": True,
        "start": 5, "seconds": 10,
    })
    assert set(result) == {"id", "role", "status", "message"}
    assert result["role"] == "new_voice"
    assert result["status"] == "done"
    assert pool.submitted == 1
    assert connection.closed
    assert connection.calls[0][1] == "/voice.wav?sig=secret-token"
    assert len(calls["subprocess"]) == 1
    recorded = calls["subprocess"][0]
    assert "__UPLOAD__" not in recorded["cmd"]
    assert "https://" not in " ".join(map(str, recorded["cmd"]))
    assert "secret-token" not in " ".join(map(str, recorded["cmd"]))
    assert recorded["cmd"][recorded["cmd"].index("--start") + 1] == "5.0"
    assert recorded["cmd"][recorded["cmd"].index("--seconds") + 1] == "10.0"
    assert recorded["upload"] == WAV_BYTES
    assert recorded["env"]["VOICELIB_HOME"] != str(voice_console.LIBRARY)
    for name in ("MIMO_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY",
                 "CUSTOM_API_KEY", "OTHER_PROVIDER_KEY", "SOME_SECRET", "HF_TOKEN",
                 "CREATOR_VOICE_DB_PASSWORD", "CREATOR_RUNTIME_TOKEN"):
        assert name not in recorded["env"]
    for secret in ("mimo-secret", "deepseek-secret", "openai-secret", "anthropic-secret",
                   "custom-secret", "other-secret", "some-secret", "hf-secret",
                   "db-password-secret", "runtime-token-secret"):
        assert secret not in recorded["env"].values()
    assert len(calls["import"]) == 1
    assert calls["import"][0].name == "new_voice"
    manifest = calls["manifest"]
    assert manifest["character_id"] == "new_voice"
    assert manifest["source"] == {"url": "https://media.example/voice.wav"}
    assert manifest["rightsNote"] == "已取得创作者书面授权，仅用于本项目声音角色"
    assert manifest["voiceAllowed"] is True
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", manifest["authorizedAt"])
    assert manifest["originalSha256"] == hashlib.sha256(WAV_BYTES).hexdigest()
    assert manifest["clips"][0]["sha1"] == "fingerprint"
    manifest_text = json.dumps(manifest, ensure_ascii=False)
    for forbidden in ("secret-token", "upload.media", str(voice_console.LIBRARY), "sig=", "query-secret", "#frag"):
        assert forbidden not in manifest_text
    assert "secret-token" not in json.dumps(result, ensure_ascii=False)
    assert "已取得创作者书面授权" not in json.dumps(result, ensure_ascii=False)


def test_character_extract_rejects_invalid_time_range(monkeypatch, handoff, download_env):
    pool, calls = handoff
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("时间非法时不应解析或下载"))
    cases = [
        {"start": -1}, {"start": "NaN"}, {"start": float("nan")}, {"start": "Infinity"},
        {"start": float("inf")}, {"start": 86400}, {"start": 1e9}, {"start": True}, {"start": "abc"},
        {"seconds": 9}, {"seconds": 0}, {"seconds": -10}, {"seconds": "NaN"}, {"seconds": float("inf")},
        {"seconds": 86401}, {"seconds": "1e400"}, {"start": 86000, "seconds": 1000},
    ]
    for times in cases:
        with pytest.raises(HTTPException) as error:
            voice_console.action({
                "action": "character_extract", "role": "new_voice",
                "source": "https://media.example/voice.wav", "rightsNote": "已取得授权",
                "voiceAllowed": True, **times,
            })
        assert error.value.status_code == 400
        assert "时间范围" in error.value.detail
    assert pool.submitted == 0
    assert calls["subprocess"] == []


def test_character_extract_import_failure_marks_job_failed_without_leaks(monkeypatch, handoff, download_env):
    pool, calls = handoff
    install_download(monkeypatch, FakeResponse(
        WAV_BYTES, headers={"Content-Type": "audio/wav", "Content-Length": str(len(WAV_BYTES))}))
    captured = {}

    def failing_import(role):
        captured["manifest"] = json.loads((Path(role) / "manifest.json").read_text(encoding="utf-8"))
        raise RuntimeError("db failed secret-token db-password-secret 已取得创作者书面授权")

    monkeypatch.setattr(voice_console.voice_database, "import_role", failing_import)
    result = voice_console.action({
        "action": "character_extract", "role": "new_voice",
        "source": "https://media.example/voice.wav?sig=secret-token",
        "rightsNote": "已取得创作者书面授权", "voiceAllowed": True,
    })
    assert result["status"] == "failed"
    assert "声音角色入库失败" in result["message"]
    job_text = json.dumps(voice_console.JOBS[result["id"]], ensure_ascii=False)
    for forbidden in ("secret-token", "db-password-secret", "mimo-secret", "runtime-token-secret",
                      "已取得创作者书面授权", "media.example", "upload.media"):
        assert forbidden not in result["message"]
        assert forbidden not in job_text
    assert captured["manifest"]["source"] == {"url": "https://media.example/voice.wav"}
    assert captured["manifest"]["originalSha256"] == hashlib.sha256(WAV_BYTES).hexdigest()
    assert captured["manifest"]["rightsNote"] == "已取得创作者书面授权"
    assert pool.submitted == 1


def test_character_extract_import_http_failure_uses_safe_detail(monkeypatch, handoff, download_env):
    pool, calls = handoff
    install_download(monkeypatch, FakeResponse(
        WAV_BYTES, headers={"Content-Type": "audio/wav", "Content-Length": str(len(WAV_BYTES))}))
    def failing_import(role):
        raise HTTPException(503, "声音数据库连接失败，请检查本机连接配置")
    monkeypatch.setattr(voice_console.voice_database, "import_role", failing_import)
    result = voice_console.action({
        "action": "character_extract", "role": "new_voice",
        "source": "https://media.example/voice.wav",
        "rightsNote": "已取得授权", "voiceAllowed": True,
    })
    assert result["status"] == "failed"
    assert result["message"] == "声音数据库连接失败，请检查本机连接配置"
    assert "secret" not in json.dumps(voice_console.JOBS[result["id"]], ensure_ascii=False)
    assert pool.submitted == 1


def test_character_extract_requires_database_before_any_download(monkeypatch, download_env):
    pool = InlinePool()
    monkeypatch.setattr(voice_console, "POOL", pool)
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: False)
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("无库时不应解析或下载"))
    monkeypatch.setattr(voice_console.subprocess, "run", lambda *a, **k: pytest.fail("无库时不应启动提取"))
    with pytest.raises(HTTPException) as error:
        voice_console.action({
            "action": "character_extract", "role": "new_voice",
            "source": "https://media.example/voice.wav",
            "rightsNote": "已取得授权", "voiceAllowed": True,
        })
    assert error.value.status_code == 503
    assert "数据库" in error.value.detail
    assert pool.submitted == 0


def test_character_extract_requires_authorization_before_job(monkeypatch, handoff, download_env):
    pool, calls = handoff
    monkeypatch.setattr(research_tools, "_public_address", lambda host: pytest.fail("无授权时不应解析或下载"))
    base = {"action": "character_extract", "role": "new_voice",
            "source": "https://media.example/voice.wav", "rightsNote": "已取得授权", "voiceAllowed": True}
    for override, status in (({"voiceAllowed": False}, 403), ({"voiceAllowed": "true"}, 403),
                             ({"voiceAllowed": None}, 403), ({"rightsNote": "  "}, 400),
                             ({"rightsNote": None}, 400), ({"role": "Bad-Role"}, 400)):
        with pytest.raises(HTTPException) as error:
            voice_console.action({**base, **override})
        assert error.value.status_code == status
    assert pool.submitted == 0
    assert calls["subprocess"] == []


def test_character_extract_rejects_private_or_disallowed_source_without_job(monkeypatch, handoff):
    pool, calls = handoff
    def answer(ip):
        return (2, 1, 6, "", (ip, 443))
    monkeypatch.setattr(research_tools.socket, "getaddrinfo", lambda *a, **k: [answer("127.0.0.1")])
    monkeypatch.setattr(voice_console.subprocess, "run", lambda *a, **k: pytest.fail("恶意来源不应提取"))
    base = {"action": "character_extract", "role": "new_voice",
            "rightsNote": "已取得授权", "voiceAllowed": True}
    with pytest.raises(HTTPException) as error:
        voice_console.action({**base, "source": "https://media.example/voice.wav"})
    assert error.value.status_code == 400
    assert "非公网" in error.value.detail
    with pytest.raises(HTTPException) as error:
        voice_console.action({**base, "source": "https://evil.example/voice.wav"})
    assert error.value.status_code == 403
    with pytest.raises(HTTPException) as error:
        voice_console.action({**base, "source": "http://media.example/voice.wav"})
    assert error.value.status_code == 400
    with pytest.raises(HTTPException) as error:
        voice_console.action({**base, "source": "https://media.example/live.m3u8"})
    assert error.value.status_code == 400
    assert pool.submitted == 0
    assert calls["subprocess"] == []


def test_character_extract_download_failure_fails_job_without_extraction(monkeypatch, handoff, download_env):
    pool, calls = handoff
    connection = install_download(monkeypatch, FakeResponse(b"", status=302))
    result = voice_console.action({
        "action": "character_extract", "role": "new_voice",
        "source": "https://media.example/voice.wav",
        "rightsNote": "已取得授权", "voiceAllowed": True,
    })
    assert result["status"] == "failed"
    assert "重定向" in result["message"] or "非 200" in result["message"]
    assert pool.submitted == 1
    assert connection.closed
    assert calls["subprocess"] == []
    assert calls["import"] == []
    assert voice_console.JOBS[result["id"]]["status"] == "failed"


def local_voice_roles():
    return [
        {"id": "narrator", "name": "古诗旁白", "version": "1.0.0", "selected": 1, "clips": [], "samples": []},
        {"id": "hero", "name": "青年", "version": "1.0.0", "selected": 1, "clips": [], "samples": []},
    ]


def write_local_voice(role_id, version, name="旁白"):
    role_dir = voice_console.LIBRARY / role_id
    role_dir.mkdir(parents=True, exist_ok=True)
    (role_dir / "character.json").write_text(json.dumps({
        "character_id": role_id, "name": name, "version": version, "candidate": 1,
    }, ensure_ascii=False), encoding="utf-8")
    return role_dir


def write_previous_run(tmp_path, cast, project_id="project-1"):
    folder = tmp_path / "dubs" / project_id / "oldrun"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "manifest.json").write_text(json.dumps({
        "id": "oldrun", "projectId": project_id, "status": "done", "cast": cast, "lines": [],
    }, ensure_ascii=False), encoding="utf-8")


@pytest.fixture
def dubbing_env(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_dubbing, "STORAGE", tmp_path / "dubs")
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: False)
    monkeypatch.setenv("MIMO_API_KEY", "test-mimo-key")
    submitted = []

    class QuietPool:
        def submit(self, fn, *args, **kwargs):
            submitted.append((fn, args, kwargs))

    monkeypatch.setattr(voice_console, "POOL", QuietPool())
    return tmp_path, submitted


def test_blocked_voice_pairs_absent_valid_and_malformed():
    assert voice_console.parse_blocked_voice_pairs({}) == set()
    assert voice_console.parse_blocked_voice_pairs({"blockedVoicePairs": []}) == set()
    assert voice_console.parse_blocked_voice_pairs({"blockedVoicePairs": [
        {"roleId": "voice_one", "version": "1.0.0"},
        {"roleId": "voice_one", "version": "1.0.0"},
    ]}) == {("voice_one", "1.0.0")}
    malformed = [
        None, "narrator", {}, 1, [None], ["narrator"], [42],
        [{"roleId": "narrator"}], [{"version": "1.0.0"}],
        [{"roleId": 1, "version": "1.0.0"}], [{"roleId": "narrator", "version": 1}],
        [{"roleId": "", "version": "1.0.0"}], [{"roleId": "narrator", "version": ""}],
        [{"roleId": "narrator", "version": "1.0.0", "extra": True}],
        [{"roleId": "nar rator", "version": "1.0.0"}],
        [{"roleId": "narrator", "version": "1.0.0\n"}],
    ]
    for blocked in malformed:
        with pytest.raises(HTTPException) as error:
            voice_console.action({"action": "dub_start", "blockedVoicePairs": blocked})
        assert error.value.status_code == 400
        assert "blockedVoicePairs" in error.value.detail


@pytest.mark.parametrize("action_name", ["speak", "dub_start", "dub_auto_start"])
def test_malformed_blocked_voice_pairs_rejected_before_action(monkeypatch, action_name):
    monkeypatch.setattr(voice_console, "roles", lambda: pytest.fail("畸形名单不应读取角色库"))
    monkeypatch.setattr(voice_console, "start_job", lambda *a, **k: pytest.fail("畸形名单不应启动任务"))
    with pytest.raises(HTTPException) as error:
        voice_console.action({"action": action_name, "role": "voice_one", "text": "你好",
                              "blockedVoicePairs": [{"roleId": "narrator"}]})
    assert error.value.status_code == 400
    assert "blockedVoicePairs" in error.value.detail


def test_dub_auto_start_does_not_restore_blocked_previous_cast(monkeypatch, dubbing_env):
    tmp_path, submitted = dubbing_env
    monkeypatch.setattr(voice_console, "roles", lambda: local_voice_roles())
    write_previous_run(tmp_path, [{"speaker": "旁白", "roleId": "narrator", "version": "1.0.0",
                                   "name": "古诗旁白"}])
    job = voice_console.action({
        "action": "dub_auto_start", "projectId": "project-1",
        "script": "旁白：天亮了。",
        "blockedVoicePairs": [{"roleId": "narrator", "version": "1.0.0"}],
    })
    assert job["status"] == "queued"
    runs = voice_dubbing.list_runs("project-1")
    run = next(item for item in runs if item["id"] == job["id"])
    assert run["cast"][0]["roleId"] == "hero"
    assert run["lines"][0]["roleId"] == "hero"
    assert len(submitted) == 1


def test_dub_auto_start_ignores_blocked_supplied_cast_and_version_mismatch(monkeypatch, dubbing_env):
    _, submitted = dubbing_env
    monkeypatch.setattr(voice_console, "roles", lambda: local_voice_roles())
    job = voice_console.action({
        "action": "dub_auto_start", "projectId": "project-1",
        "lines": [{"speaker": "旁白", "text": "天亮了。"}],
        "cast": [{"speaker": "旁白", "roleId": "narrator", "version": "1.0.0", "name": "古诗旁白"}],
        "blockedVoicePairs": [{"roleId": "narrator", "version": "1.0.0"}],
    })
    runs = voice_dubbing.list_runs("project-1")
    run = next(item for item in runs if item["id"] == job["id"])
    assert run["cast"][0]["roleId"] == "hero"
    voice_console.JOBS.clear()
    job2 = voice_console.action({
        "action": "dub_auto_start", "projectId": "project-2",
        "script": "旁白：天亮了。",
        "blockedVoicePairs": [{"roleId": "narrator", "version": "0.9.0"}],
    })
    runs = voice_dubbing.list_runs("project-2")
    run2 = next(item for item in runs if item["id"] == job2["id"])
    assert run2["cast"][0]["roleId"] == "narrator"
    assert len(submitted) == 2


def test_dub_start_rejects_blocked_cast_and_accepts_other_available(monkeypatch, dubbing_env):
    _, submitted = dubbing_env
    monkeypatch.setattr(voice_console, "roles", lambda: local_voice_roles())
    lines = [{"speaker": "旁白", "text": "天亮了。"}]
    with pytest.raises(HTTPException) as error:
        voice_console.action({
            "action": "dub_start", "projectId": "project-1", "lines": lines,
            "cast": [{"speaker": "旁白", "roleId": "narrator", "version": "1.0.0"}],
            "blockedVoicePairs": [{"roleId": "narrator", "version": "1.0.0"}],
        })
    assert error.value.status_code == 409
    assert "禁用" in error.value.detail or "撤销" in error.value.detail
    assert submitted == []
    assert voice_dubbing.list_runs("project-1") == []
    job = voice_console.action({
        "action": "dub_start", "projectId": "project-1", "lines": lines,
        "cast": [{"speaker": "旁白", "roleId": "hero", "version": "1.0.0"}],
        "blockedVoicePairs": [{"roleId": "narrator", "version": "1.0.0"}],
    })
    assert job["status"] == "queued"
    runs = voice_dubbing.list_runs("project-1")
    assert runs[0]["lines"][0]["roleId"] == "hero"
    voice_console.JOBS.clear()
    job2 = voice_console.action({
        "action": "dub_start", "projectId": "project-2", "lines": lines,
        "cast": [{"speaker": "旁白", "roleId": "narrator", "version": "1.0.0"}],
        "blockedVoicePairs": [{"roleId": "narrator", "version": "0.9.0"}],
    })
    assert job2["status"] == "queued"
    assert voice_dubbing.list_runs("project-2")[0]["lines"][0]["roleId"] == "narrator"
    assert len(submitted) == 2


@pytest.mark.parametrize("action_name", ["dub_start", "dub_auto_start"])
def test_dubbing_fails_clearly_when_no_voice_available(monkeypatch, dubbing_env, action_name):
    _, submitted = dubbing_env
    monkeypatch.setattr(voice_console, "roles", lambda: [local_voice_roles()[0]])
    data = {
        "action": action_name, "projectId": "project-1",
        "blockedVoicePairs": [{"roleId": "narrator", "version": "1.0.0"}],
    }
    if action_name == "dub_start":
        data.update({"lines": [{"speaker": "旁白", "text": "天亮了。"}],
                     "cast": [{"speaker": "旁白", "roleId": "narrator", "version": "1.0.0"}]})
    else:
        data["script"] = "旁白：天亮了。"
    with pytest.raises(HTTPException) as error:
        voice_console.action(data)
    assert error.value.status_code == 409
    assert "无可用" in error.value.detail or "没有可用" in error.value.detail
    assert submitted == []
    assert voice_dubbing.list_runs("project-1") == []


def test_speak_blocks_disabled_current_version_before_job(monkeypatch):
    write_local_voice("voice_one", "1.0.0")
    monkeypatch.setenv("MIMO_API_KEY", "test-mimo-key")
    calls = []

    def fake_start(role_id, args, **kwargs):
        calls.append((role_id, list(args), kwargs))
        return {"id": "job-1", "role": role_id, "status": "queued", "message": "等待处理"}

    monkeypatch.setattr(voice_console, "start_job", fake_start)
    with pytest.raises(HTTPException) as error:
        voice_console.action({
            "action": "speak", "role": "voice_one", "text": "你好",
            "blockedVoicePairs": [{"roleId": "voice_one", "version": "1.0.0"}],
        })
    assert error.value.status_code == 409
    assert "禁用" in error.value.detail or "撤销" in error.value.detail
    assert calls == []
    result = voice_console.action({
        "action": "speak", "role": "voice_one", "text": "你好",
        "blockedVoicePairs": [{"roleId": "voice_one", "version": "0.9.0"}],
    })
    assert result["id"] == "job-1"
    assert calls[-1][2]["blocked_voice_pairs"] == {("voice_one", "0.9.0")}
    assert calls[-1][1][:3] == ["speak", "voice_one", "--text"]
    result2 = voice_console.action({"action": "speak", "role": "voice_one", "text": "你好"})
    assert result2["id"] == "job-1"
    assert calls[-1][2]["blocked_voice_pairs"] == set()


def test_speak_blocks_disabled_pair_in_database_mode(monkeypatch):
    class FakeDb:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    calls = []
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: True)
    monkeypatch.setattr(voice_console.voice_database, "connect", lambda: FakeDb())
    monkeypatch.setattr(voice_console.voice_database, "get_record",
                        lambda db, role_id: {"selected_candidate": 1, "version": "2.0.0"})
    monkeypatch.setenv("MIMO_API_KEY", "test-mimo-key")
    monkeypatch.setattr(voice_console, "start_job",
                        lambda role_id, args, **kwargs: calls.append((role_id, args, kwargs))
                        or {"id": "job-2", "role": role_id, "status": "queued", "message": "等待处理"})
    with pytest.raises(HTTPException) as error:
        voice_console.action({
            "action": "speak", "role": "voice_one", "text": "你好",
            "blockedVoicePairs": [{"roleId": "voice_one", "version": "2.0.0"}],
        })
    assert error.value.status_code == 409
    assert calls == []
    result = voice_console.action({
        "action": "speak", "role": "voice_one", "text": "你好",
        "blockedVoicePairs": [{"roleId": "voice_one", "version": "1.0.0"}],
    })
    assert result["id"] == "job-2"
    assert len(calls) == 1
    assert calls[0][2]["blocked_voice_pairs"] == {("voice_one", "1.0.0")}


def test_speak_start_job_rechecks_blocked_pair_before_subprocess(monkeypatch):
    role_dir = write_local_voice("voice_one", "1.0.0")
    monkeypatch.setattr(voice_console, "POOL", InlinePool())
    monkeypatch.setattr(voice_console.subprocess, "run", lambda *a, **k: pytest.fail("禁用对不应发起合成"))
    result = voice_console.start_job(
        "voice_one", ["speak", "voice_one", "--text", "你好", "--out", str(role_dir / "out.wav")],
        blocked_voice_pairs={("voice_one", "1.0.0")},
    )
    assert result["status"] == "failed"
    assert "禁用" in result["message"] or "撤销" in result["message"]
    calls = []

    def fake_run(cmd, **kwargs):
        calls.append(list(cmd))
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(voice_console.subprocess, "run", fake_run)
    result = voice_console.start_job(
        "voice_one", ["speak", "voice_one", "--text", "你好", "--out", str(role_dir / "out.wav")],
        blocked_voice_pairs={("voice_one", "0.9.0")},
    )
    assert result["status"] == "done"
    assert len(calls) == 1


def test_speak_start_job_remote_rechecks_materialized_version(monkeypatch):
    monkeypatch.setattr(voice_console.voice_database, "enabled", lambda: True)
    monkeypatch.setattr(voice_console, "POOL", InlinePool())
    monkeypatch.setattr(voice_console.subprocess, "run", lambda *a, **k: pytest.fail("禁用对不应发起合成"))

    def fake_materialize(role_id, library):
        role = library / role_id
        role.mkdir(parents=True)
        (role / "character.json").write_text(json.dumps({
            "character_id": role_id, "name": "旁白", "version": "1.0.0", "candidate": 1,
        }), encoding="utf-8")
        return role

    monkeypatch.setattr(voice_console.voice_database, "materialize", fake_materialize)
    monkeypatch.setattr(voice_console.voice_database, "save_sample",
                        lambda *a, **k: pytest.fail("禁用对不应保存样本"))
    result = voice_console.start_job(
        "voice_one", ["speak", "voice_one", "--text", "你好", "--out", "placeholder.wav"],
        blocked_voice_pairs={("voice_one", "1.0.0")},
    )
    assert result["status"] == "failed"
    assert "禁用" in result["message"] or "撤销" in result["message"]
