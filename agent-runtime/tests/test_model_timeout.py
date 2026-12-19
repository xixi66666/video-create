from app import models


def test_local_cpu_timeout_does_not_change_remote_timeout(monkeypatch):
    monkeypatch.setenv('CREATOR_ENABLE_LIVE_MODELS', 'true')
    monkeypatch.setenv('CREATOR_TEST_LOCAL_REF', 'YOUR_TOKEN_HERE')
    calls = []
    monkeypatch.setattr(models, 'ChatOpenAI', lambda **kwargs: calls.append(kwargs) or object())
    snapshot = {'protocol': 'CHAT_COMPLETIONS_COMPATIBLE', 'credentialRef': 'CREATOR_TEST_LOCAL_REF',
                'remoteModelId': 'test-model', 'baseUrl': 'http://127.0.0.1:1234/v1', 'parameters': {}}
    payload = {'mode': 'LIVE', 'limits': {'maxOutputTokens': 1200}}
    models.build_model(snapshot, 'POSITIONING', payload)
    assert calls[-1]['timeout'] == 90
    snapshot['baseUrl'] = 'https://provider.example.invalid/v1'
    models.build_model(snapshot, 'POSITIONING', payload)
    assert calls[-1]['timeout'] == 45


def test_go_headers_scoped_to_provider_and_run(monkeypatch):
    monkeypatch.setenv("CREATOR_ENABLE_LIVE_MODELS", "true")
    monkeypatch.setenv("CREATOR_TEST_LOCAL_REF", "test")
    monkeypatch.setattr(models, "ChatOpenAI", lambda **kwargs: kwargs)
    snapshot = {"protocol": "CHAT_COMPLETIONS_COMPATIBLE", "credentialRef": "CREATOR_TEST_LOCAL_REF",
                "remoteModelId": "test-model", "baseUrl": "https://opencode.ai/inference/go/openai/v1"}
    def client(run, role="WRITER"):
        return models.build_model(snapshot, role, {"mode": "LIVE", "id": run, "limits": {}})
    assert client("run_first")["timeout"] == 120
    headers = client("run_first")["default_headers"]
    assert headers["User-Agent"].startswith("creator-workbench/")
    assert headers == client("run_first", "REVIEWER")["default_headers"]
    assert "run_first" not in headers["x-opencode-session"]
    assert headers["x-opencode-session"] != client("run_next")["default_headers"]["x-opencode-session"]
    snapshot["baseUrl"] = "https://opencode.ai.example.invalid/inference/go/openai/v1"
    assert "default_headers" not in client("run_first")
