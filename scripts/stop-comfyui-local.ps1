param(
    [ValidateRange(1024, 65535)][int]$Port,
    [switch]$IfIdle
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'comfyui-local-process.ps1')
if (-not (Test-Path -LiteralPath $comfyRecordPath)) { if (-not $IfIdle) { Write-Output 'No recorded ComfyUI process.' }; return }
$lock = Lock-ComfyLifecycle
try {
    if (-not (Test-Path -LiteralPath $comfyRecordPath)) { return }
    if (-not $Port) {
        $records = Get-Content -LiteralPath $comfyRecordPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $Port = @($records)[0].port
    }
    if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Invalid port in ComfyUI process record.' }
    $owned = @(Get-OwnedComfyProcesses $Port)
    $listenerId = Get-ComfyListener $Port
    if ($listenerId -and $listenerId -notin $owned.Id) { throw 'The listener does not match the recorded ComfyUI process.' }
    if ($owned.Count) {
        if (-not $listenerId) { throw 'The recorded ComfyUI listener is unavailable.' }
        $queue = Invoke-RestMethod "http://127.0.0.1:$Port/queue" -TimeoutSec 3
        if ($queue.queue_running -isnot [array] -or $queue.queue_pending -isnot [array]) { throw 'Cannot verify the ComfyUI queue.' }
        if ($queue.queue_running.Count -or $queue.queue_pending.Count) {
            if ($IfIdle) { return }
            throw 'ComfyUI has running or queued jobs; no process was stopped.'
        }
        # Stop the listener first so the Windows Python venv launcher can exit with it.
        foreach ($process in $owned | Sort-Object { $_.Id -ne $listenerId }) {
            if (-not $process.HasExited) {
                $process.Kill()
                if (-not $process.WaitForExit(3000)) { throw 'A recorded ComfyUI process did not exit.' }
                Write-Output ('Stopped recorded ComfyUI process ' + $process.Id)
            }
        }
    }
    Remove-Item -LiteralPath $comfyRecordPath
} finally { $lock.Dispose() }
