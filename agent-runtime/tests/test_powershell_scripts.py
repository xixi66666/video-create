"""Windows PowerShell 5.1 脚本编码与停止逻辑回归测试。"""
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
POWERSHELL = shutil.which("powershell") if os.name == "nt" else None

pytestmark = pytest.mark.skipif(
    os.name != "nt" or not POWERSHELL,
    reason="需要 Windows PowerShell 5.1",
)

if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    _kernel32.OpenProcess.restype = wintypes.HANDLE
    _kernel32.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
    _kernel32.GetExitCodeProcess.restype = wintypes.BOOL
    _kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    _kernel32.CloseHandle.restype = wintypes.BOOL

    def pid_alive(pid):
        handle = _kernel32.OpenProcess(0x1000, False, int(pid))
        if not handle:
            return False
        try:
            code = wintypes.DWORD()
            if not _kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                return False
            return code.value == 259
        finally:
            _kernel32.CloseHandle(handle)
else:
    def pid_alive(pid):
        return False


def wait_until(predicate, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.1)
    return predicate()


def process_record(pid):
    command = (
        f"$p = Get-Process -Id {int(pid)}; "
        "[pscustomobject]@{pid=$p.Id; executable=$p.Path; "
        "startTicks=$p.StartTime.ToUniversalTime().Ticks} | ConvertTo-Json -Compress"
    )
    completed = subprocess.run(
        [POWERSHELL, "-NoProfile", "-Command", command],
        check=True, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
    )
    return json.loads(completed.stdout.strip().splitlines()[-1])


def kill_tree(pid):
    if not pid:
        return
    subprocess.run(["taskkill", "/PID", str(int(pid)), "/T", "/F"], capture_output=True, timeout=30)


def test_all_scripts_parse_without_errors():
    scripts = sorted((ROOT / "scripts").glob("*.ps1"))
    assert scripts
    root_literal = str(ROOT / "scripts").replace("'", "''")
    command = (
        "$result = [ordered]@{}; "
        f"Get-ChildItem -LiteralPath '{root_literal}' -Filter *.ps1 | Sort-Object Name | ForEach-Object {{ "
        "$tokens = $null; $errors = $null; "
        "[void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$tokens, [ref]$errors); "
        "$result[$_.Name] = @($errors).Count }; "
        "$result | ConvertTo-Json -Compress"
    )
    completed = subprocess.run(
        [POWERSHELL, "-NoProfile", "-Command", command],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    assert completed.returncode == 0, completed.stderr
    counts = json.loads(completed.stdout.strip().splitlines()[-1])
    assert set(counts) == {path.name for path in scripts}
    assert all(count == 0 for count in counts.values()), counts


def test_stop_local_stops_owned_tree_and_skips_unrelated_process(tmp_path):
    scripts_dir = tmp_path / "scripts"
    run_dir = tmp_path / ".run"
    scripts_dir.mkdir()
    run_dir.mkdir()
    shutil.copy2(ROOT / "scripts" / "stop-local.ps1", scripts_dir / "stop-local.ps1")

    parent_script = tmp_path / "parent.ps1"
    parent_script.write_text(
        "param([string]$ChildPidFile)\n"
        "$child = Start-Process -FilePath $env:ComSpec -ArgumentList @('/c', 'ping -n 300 127.0.0.1 > nul') "
        "-WindowStyle Hidden -PassThru\n"
        "Set-Content -LiteralPath $ChildPidFile -Value $child.Id -Encoding ASCII\n"
        "Start-Sleep -Seconds 300\n",
        encoding="ascii",
    )
    comspec = os.environ.get("ComSpec", "cmd.exe")
    child_pid_file = tmp_path / "child.pid"
    parent = None
    decoy = None
    child_pid = None
    try:
        parent = subprocess.Popen(
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(parent_script),
             "-ChildPidFile", str(child_pid_file)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        decoy = subprocess.Popen(
            [comspec, "/c", "ping -n 300 127.0.0.1 > nul"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        assert wait_until(lambda: child_pid_file.is_file() and child_pid_file.read_text().strip(), 15)
        child_pid = int(child_pid_file.read_text().strip())
        assert wait_until(lambda: pid_alive(child_pid) and pid_alive(parent.pid), 10)

        parent_info = process_record(parent.pid)
        decoy_info = process_record(decoy.pid)
        records = [
            parent_info,
            {"pid": decoy_info["pid"], "executable": decoy_info["executable"],
             "startTicks": int(decoy_info["startTicks"]) + 1},
        ]
        (run_dir / "processes.json").write_text(json.dumps(records), encoding="utf-8")

        completed = subprocess.run(
            [POWERSHELL, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
             str(scripts_dir / "stop-local.ps1")],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        )
        assert completed.returncode == 0, completed.stderr
        assert wait_until(lambda: not pid_alive(parent.pid), 10), completed.stdout
        assert wait_until(lambda: not pid_alive(child_pid), 10), completed.stdout
        assert pid_alive(decoy.pid)
    finally:
        for pid in (child_pid, parent.pid if parent else None, decoy.pid if decoy else None):
            kill_tree(pid)
        for process in (parent, decoy):
            if process is not None:
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    pass
