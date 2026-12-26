"""运行中工作台 JAR 快照隔离与启动入口回归测试（Windows PowerShell 5.1）。"""
import json
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
POWERSHELL = shutil.which("powershell") if os.name == "nt" else None

pytestmark = pytest.mark.skipif(
    os.name != "nt" or not POWERSHELL,
    reason="需要 Windows PowerShell 5.1",
)

SNAPSHOT_SCRIPT = ROOT / "scripts" / "backend-snapshot.ps1"
ENTRYPOINTS = (
    ("start-local.ps1", "fixture"),
    ("start-local-deepseek.ps1", "deepseek"),
    ("start-local-opencode.ps1", "opencode"),
)
REQUIRED_ENTRIES = (
    "BOOT-INF/classes/cn/creator/workbench/WorkbenchApplication.class",
    "BOOT-INF/classes/cn/creator/workbench/service/ExpertAutomationSettings.class",
)

SOURCE_HARNESS = r'''
param([string]$ScriptPath, [string]$ProbeDir)
$ErrorActionPreference = 'Stop'
$before = @(Get-ChildItem -LiteralPath $ProbeDir -Force -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } | Sort-Object)
$out = @(. $ScriptPath)
$after = @(Get-ChildItem -LiteralPath $ProbeDir -Force -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } | Sort-Object)
[ordered]@{
    outputCount = $out.Count
    functionExists = [bool](Get-Command New-WorkbenchBackendSnapshot -ErrorAction SilentlyContinue)
    before = @($before)
    after = @($after)
} | ConvertTo-Json -Compress -Depth 4
'''

INVOKE_HARNESS = r'''
param([string]$ScriptPath, [string]$JarPath, [string]$RunRoot)
$ErrorActionPreference = 'Stop'
$result = [ordered]@{
    ok = $false
    path = $null
    outputCount = 0
    dotOutputCount = 0
    dotOutput = @()
    extra = @()
    error = $null
}
try {
    $dot = @(. $ScriptPath)
    $result.dotOutputCount = $dot.Count
    $result.dotOutput = @($dot | ForEach-Object { [string]$_ })
    $value = @(New-WorkbenchBackendSnapshot -JarPath $JarPath -RunRoot $RunRoot)
    $result.outputCount = $value.Count
    if ($value.Count -gt 0) {
        $result.path = [string]$value[0]
        if ($value.Count -gt 1) {
            $result.extra = @($value | Select-Object -Skip 1 | ForEach-Object { [string]$_ })
        }
    }
    $result.ok = $true
} catch {
    $result.error = $_.Exception.Message
}
$result | ConvertTo-Json -Compress -Depth 4
'''

START_HARNESS = r'''
param([string]$Root, [string]$Mode)
$ErrorActionPreference = 'Stop'
$global:counter = 0
$global:launches = @()
$global:stopped = @()

function global:Start-Process {
    param(
        $FilePath,
        $ArgumentList,
        $WorkingDirectory,
        $WindowStyle,
        $RedirectStandardOutput,
        $RedirectStandardError,
        [switch]$PassThru
    )
    $global:counter++
    $flat = @()
    foreach ($item in @($ArgumentList)) {
        if ($null -eq $item) { continue }
        if ($item -is [array]) {
            foreach ($part in $item) { $flat += [string]$part }
        } else {
            $flat += [string]$item
        }
    }
    $jar = $null
    for ($index = 0; $index -lt $flat.Count; $index++) {
        if ($flat[$index] -eq '-jar' -and ($index + 1) -lt $flat.Count) {
            $jar = $flat[$index + 1].Trim('"')
        }
    }
    if (-not $jar) {
        $joined = $flat -join ' '
        if ($joined -match '(?i)-jar\s+"?([^"]+)"?') { $jar = $Matches[1].Trim('"') }
    }
    $global:launches += [pscustomobject]@{
        FilePath = [string]$FilePath
        JarPath = if ($jar) { [string]$jar } else { $null }
        Arguments = @($flat)
    }
    return [pscustomobject]@{
        Id = $global:counter
        Path = $FilePath
        StartTime = [datetime]::UtcNow
        HasExited = $false
    }
}

function global:Stop-Process {
    param($InputObject, [switch]$Force)
    if ($InputObject) { $global:stopped += $InputObject.Id }
}

function global:Invoke-RestMethod {
    param($Uri, $TimeoutSec)
    return @{ data = @{ status = 'UP'; online = $true; liveModelsEnabled = $true } }
}

function global:Start-Sleep {
    param($Milliseconds)
}

if ($Mode -ne 'fixture') {
    Add-Type -TypeDefinition 'namespace CreatorWorkbench { public static class CredentialReader { public static string Read(string target) { return "test-key"; } } }'
}

$env:CREATOR_DB_URL = 'jdbc:mysql://example.invalid:3306/test?sslMode=REQUIRED'
$env:CREATOR_DB_USER = 'test-user'
$env:CREATOR_DB_PASSWORD = 'test-password'
$env:CREATOR_RUNTIME_TOKEN = 'existing-token'
$env:CREATOR_ENABLE_LIVE_MODELS = 'existing-flag'
$env:DEEPSEEK_API_KEY = 'local-test-value'
$env:OPENCODE_API_KEY = 'local-test-value'

$failed = $false
$errorText = $null
try {
    if ($Mode -eq 'fixture') {
        & (Join-Path $Root 'scripts/start-local.ps1') -JavaHome (Join-Path $Root 'java') | Out-Null
    } elseif ($Mode -eq 'deepseek') {
        & (Join-Path $Root 'scripts/start-local-deepseek.ps1') -EnableLive -ApprovedModelId 'test-model' -JavaHome (Join-Path $Root 'java') | Out-Null
    } else {
        & (Join-Path $Root 'scripts/start-local-opencode.ps1') -EnableLive -ApprovedModelId 'test-model' -JavaHome (Join-Path $Root 'java') | Out-Null
    }
} catch {
    $failed = $true
    $errorText = $_.Exception.Message
}

[ordered]@{
    failed = $failed
    error = $errorText
    launches = @($global:launches)
    stopped = @($global:stopped)
} | ConvertTo-Json -Compress -Depth 6
'''


def write_jar(path, *, marker=b"fixture", entries=REQUIRED_ENTRIES):
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for entry in entries:
            archive.writestr(entry, marker + b":" + entry.encode("utf-8"))
    return path.read_bytes()


def run_powershell_harness(harness_source, tmp_path, args, *, cwd):
    harness = tmp_path / "harness.ps1"
    harness.write_text(harness_source, encoding="utf-8-sig")
    command = [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(harness)]
    for name, value in args:
        command.extend([f"-{name}", str(value)])
    completed = subprocess.run(
        command,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=60,
    )
    return completed


def parse_last_json(completed):
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    assert lines, f"no output: {completed.stderr}"
    return json.loads(lines[-1])


def invoke_snapshot(tmp_path, jar_path, run_root):
    completed = run_powershell_harness(
        INVOKE_HARNESS,
        tmp_path,
        [("ScriptPath", SNAPSHOT_SCRIPT), ("JarPath", jar_path), ("RunRoot", run_root)],
        cwd=tmp_path,
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr
    return parse_last_json(completed)


def snapshot_jars(run_root):
    directory = Path(run_root) / "backend-jars"
    if not directory.is_dir():
        return []
    return sorted(directory.glob("*.jar"))


def test_backend_snapshot_dot_source_has_no_side_effects(tmp_path):
    probe = tmp_path / "probe dir"
    probe.mkdir()
    (probe / "sentinel.txt").write_text("keep", encoding="utf-8")

    completed = run_powershell_harness(
        SOURCE_HARNESS,
        tmp_path,
        [("ScriptPath", SNAPSHOT_SCRIPT), ("ProbeDir", probe)],
        cwd=probe,
    )

    assert completed.returncode == 0, completed.stdout + completed.stderr
    lines = [line for line in completed.stdout.splitlines() if line.strip()]
    assert len(lines) == 1, completed.stdout
    result = json.loads(lines[0])
    assert result["outputCount"] == 0, result
    assert result["functionExists"] is True, result
    assert result["before"] == result["after"], result
    assert sorted(path.name for path in probe.iterdir()) == ["sentinel.txt"]


def test_snapshot_is_unique_under_run_root_with_spaces(tmp_path):
    work = tmp_path / "work bench"
    jar = work / "backend target" / "creator workbench 0.2.0.jar"
    original_bytes = write_jar(jar, marker=b"first-package")
    run_root = work / ".run root"

    first = invoke_snapshot(tmp_path, jar, run_root)
    assert first["ok"] is True, first
    assert first["error"] is None, first
    assert first["dotOutputCount"] == 0, first
    assert first["outputCount"] == 1, first
    assert first["extra"] == [], first
    assert jar.read_bytes() == original_bytes

    first_path = Path(first["path"])
    assert first_path.is_absolute(), first_path
    assert first_path.suffix.lower() == ".jar", first_path
    assert first_path.parent.resolve() == (run_root / "backend-jars").resolve()
    assert first_path.is_file()
    assert first_path.read_bytes() == original_bytes

    second = invoke_snapshot(tmp_path, jar, run_root)
    assert second["ok"] is True, second
    assert second["outputCount"] == 1, second
    second_path = Path(second["path"])
    assert second_path.is_absolute(), second_path
    assert second_path.parent.resolve() == (run_root / "backend-jars").resolve()
    assert second_path.is_file()
    assert second_path.read_bytes() == original_bytes
    assert first_path.resolve() != second_path.resolve(), (first_path, second_path)
    assert first_path.read_bytes() == original_bytes
    assert first_path.parent.resolve() == second_path.parent.resolve()
    assert {first_path.resolve(), second_path.resolve()} == {
        path.resolve() for path in snapshot_jars(run_root)
    }


def test_replacing_original_jar_keeps_old_snapshot_and_matches_new(tmp_path):
    jar = tmp_path / "backend target" / "workbench 0.2.0.jar"
    run_root = tmp_path / ".run root"
    old_bytes = write_jar(jar, marker=b"old-package")
    old_result = invoke_snapshot(tmp_path, jar, run_root)
    assert old_result["ok"] is True, old_result
    old_snapshot = Path(old_result["path"])
    assert old_snapshot.read_bytes() == old_bytes

    new_bytes = write_jar(jar, marker=b"new-package", entries=REQUIRED_ENTRIES)
    assert new_bytes != old_bytes
    assert jar.read_bytes() == new_bytes
    assert old_snapshot.read_bytes() == old_bytes
    with zipfile.ZipFile(old_snapshot) as archive:
        assert set(REQUIRED_ENTRIES).issubset(set(archive.namelist()))

    new_result = invoke_snapshot(tmp_path, jar, run_root)
    assert new_result["ok"] is True, new_result
    new_snapshot = Path(new_result["path"])
    assert new_snapshot.resolve() != old_snapshot.resolve()
    assert new_snapshot.read_bytes() == new_bytes
    assert old_snapshot.read_bytes() == old_bytes
    with zipfile.ZipFile(new_snapshot) as archive:
        assert set(REQUIRED_ENTRIES).issubset(set(archive.namelist()))


@pytest.mark.parametrize("kind", ["missing", "not-zip", "truncated-zip"])
def test_snapshot_rejects_missing_or_bad_jar(tmp_path, kind):
    jar = tmp_path / "space dir" / "broken package.jar"
    run_root = tmp_path / "run root"
    if kind == "not-zip":
        jar.parent.mkdir(parents=True)
        jar.write_bytes(b"not a zip package")
    elif kind == "truncated-zip":
        data = write_jar(jar, marker=b"truncated-package")
        jar.write_bytes(data[: max(8, len(data) // 2)])

    result = invoke_snapshot(tmp_path, jar, run_root)

    assert result["ok"] is False, result
    assert result["path"] is None, result
    assert result["error"], result
    assert snapshot_jars(run_root) == []


@pytest.mark.parametrize("omitted", REQUIRED_ENTRIES)
def test_snapshot_rejects_jar_missing_required_class(tmp_path, omitted):
    jar = tmp_path / "space dir" / "missing class package.jar"
    run_root = tmp_path / "run root"
    entries = tuple(entry for entry in REQUIRED_ENTRIES if entry != omitted)
    write_jar(jar, marker=b"missing-class", entries=entries)

    result = invoke_snapshot(tmp_path, jar, run_root)

    assert result["ok"] is False, result
    assert result["path"] is None, result
    assert result["error"], result
    assert snapshot_jars(run_root) == []


def prepare_start_root(tmp_path, script_name):
    root = tmp_path / "work bench"
    scripts_dir = root / "scripts"
    scripts_dir.mkdir(parents=True)

    source = (ROOT / "scripts" / script_name).read_text(encoding="utf-8-sig")
    port_check = "if ((Test-LocalPort 5178) -or (Test-LocalPort 8088) -or (Test-LocalPort 8090))"
    preflight = "& $runtimePython -c 'import deepagents, langgraph, fastapi, uvicorn'"
    assert port_check in source
    assert preflight in source
    assert "-and (Test-LocalPort 5178)" in source
    source = source.replace(port_check, "if ($false)")
    source = source.replace(preflight, "$global:LASTEXITCODE = 0")
    source = source.replace("-and (Test-LocalPort 5178)", "-and $true")
    (scripts_dir / script_name).write_text(source, encoding="utf-8-sig")

    shutil.copy2(ROOT / "scripts" / "workspace-database.ps1", scripts_dir / "workspace-database.ps1")
    assert SNAPSHOT_SCRIPT.is_file(), "scripts/backend-snapshot.ps1 尚未落地"
    shutil.copy2(SNAPSHOT_SCRIPT, scripts_dir / "backend-snapshot.ps1")
    (scripts_dir / "sync-catalog.mjs").write_text("process.exit(0);", encoding="utf-8")

    for directory in (
        "backend/target",
        "frontend/node_modules/vite/bin",
        "agent-runtime/.venv/Scripts",
        "java/bin",
    ):
        (root / directory).mkdir(parents=True, exist_ok=True)
    write_jar(root / "backend/target/creator-workbench-0.2.0.jar", marker=b"startup-package")
    (root / "frontend/node_modules/vite/bin/vite.js").write_text("", encoding="utf-8")
    (root / "agent-runtime/.venv/Scripts/python.exe").write_text("", encoding="utf-8")
    (root / "java/bin/java.exe").write_text("", encoding="utf-8")
    (root / "java/release").write_text('JAVA_VERSION="21"', encoding="utf-8")
    return root


@pytest.mark.parametrize(("script_name", "mode"), ENTRYPOINTS)
def test_start_local_entrypoints_launch_from_snapshot(tmp_path, script_name, mode):
    root = prepare_start_root(tmp_path, script_name)
    original_jar = root / "backend/target/creator-workbench-0.2.0.jar"
    original_bytes = original_jar.read_bytes()

    completed = run_powershell_harness(
        START_HARNESS,
        tmp_path,
        [("Root", root), ("Mode", mode)],
        cwd=tmp_path,
    )

    assert completed.returncode == 0, completed.stdout + completed.stderr
    result = parse_last_json(completed)
    assert result["failed"] is False, result
    assert result["stopped"] == [], result

    jar_launches = [
        launch for launch in result["launches"] if launch.get("JarPath")
    ]
    assert len(jar_launches) == 1, result["launches"]
    launched = Path(jar_launches[0]["JarPath"])
    assert launched.is_absolute(), launched
    assert launched.suffix.lower() == ".jar", launched
    assert launched.resolve() != original_jar.resolve()
    assert launched.parent.resolve() == (root / ".run/backend-jars").resolve()
    assert launched.is_file()
    assert launched.read_bytes() == original_bytes
    assert original_jar.read_bytes() == original_bytes
