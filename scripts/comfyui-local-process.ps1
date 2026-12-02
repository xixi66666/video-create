$comfyRunRoot = Join-Path (Split-Path -Parent $PSScriptRoot) '.run\comfyui-video'
$comfyRecordPath = Join-Path $comfyRunRoot 'process.json'
$comfyConfigPath = Join-Path $comfyRunRoot 'launch.json'

function Lock-ComfyLifecycle {
    [IO.File]::Open((Join-Path $comfyRunRoot 'lifecycle.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
}

function Write-ComfyJson([string]$Path, $Value) {
    $tempPath = "$Path.tmp"
    [IO.File]::WriteAllText($tempPath, ($Value | ConvertTo-Json))
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tempPath, $Path, [NullString]::Value) }
    else { [IO.File]::Move($tempPath, $Path) }
}

function Get-ComfyListener([int]$Port) {
    $pattern = '^\s*TCP\s+127\.0\.0\.1:' + $Port + '\s+\S+\s+LISTENING\s+(\d+)\s*$'
    $line = netstat.exe -ano -p tcp | Select-String $pattern | Select-Object -First 1
    if ($line) { [int]$line.Matches[0].Groups[1].Value }
}

function Get-OwnedComfyProcesses([int]$Port) {
    if (-not (Test-Path -LiteralPath $comfyRecordPath)) { return }
    $records = Get-Content -LiteralPath $comfyRecordPath -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($record in $records) {
        $process = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
        if ($process -and -not $process.HasExited -and $process.Path -eq $record.executable -and
                $process.StartTime.ToUniversalTime().Ticks -eq $record.startTicks) {
            if ($record.port -ne $Port) { throw 'The recorded ComfyUI process uses another port.' }
            $process
        }
    }
}

function Get-ComfyProcessRecord($Process, [int]$Port) {
    [pscustomobject]@{pid=$Process.Id; executable=$Process.Path; startTicks=$Process.StartTime.ToUniversalTime().Ticks; port=$Port}
}

function Get-LaunchedComfyWorker($Launcher, [string]$BasePython) {
    Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $Launcher.Id) | ForEach-Object {
        $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
        if ($process -and $process.Path -eq $BasePython -and $process.StartTime -ge $Launcher.StartTime) { $process }
    }
}
