param(
    [string]$ComfyHome,
    [string]$PythonExecutable = '',
    [string]$ModelDirectory = '',
    [ValidateRange(1024, 65535)][int]$Port = 8192,
    [switch]$ConfigureOnly,
    [switch]$Registered
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'comfyui-local-process.ps1')
New-Item -ItemType Directory -Force -Path $comfyRunRoot | Out-Null
$lock = Lock-ComfyLifecycle
try {
    $owned = @(Get-OwnedComfyProcesses $Port)
    $listenerId = Get-ComfyListener $Port
    if ($Registered) {
        $config = Get-Content -LiteralPath $comfyConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($config.port -ne $Port) { throw 'The registered ComfyUI port does not match the workbench.' }
        $main = $config.main
        $PythonExecutable = $config.python
        $ModelDirectory = $config.models
    } else {
        if (-not $ComfyHome) { throw 'Pass -ComfyHome with the local ComfyUI installation directory.' }
        $main = Join-Path $ComfyHome 'main.py'
        if (-not $PythonExecutable) { $PythonExecutable = Join-Path $ComfyHome '.venv-rocm\Scripts\python.exe' }
        if (-not $ModelDirectory) { $ModelDirectory = Join-Path $ComfyHome 'models' }
    }
    if ($listenerId -and $listenerId -notin $owned.Id) { throw "Port $Port is already in use by another process." }
    $main = (Resolve-Path -LiteralPath $main).Path
    $PythonExecutable = (Resolve-Path -LiteralPath $PythonExecutable).Path
    $ModelDirectory = (Resolve-Path -LiteralPath $ModelDirectory).Path
    if (-not $Registered) {
        Write-ComfyJson $comfyConfigPath ([pscustomobject]@{main=$main; python=$PythonExecutable; models=$ModelDirectory; port=$Port})
    }
    if ($ConfigureOnly) { Write-Output "Registered ComfyUI on port $Port for on-demand startup."; return }
    if ($listenerId) {
        $stats = Invoke-RestMethod "http://127.0.0.1:$Port/system_stats" -TimeoutSec 3
        if (-not $stats.system.comfyui_version) { throw 'The recorded instance did not report a ComfyUI version.' }
        Write-Output "Ready: http://127.0.0.1:$Port/"
        return
    }
    if ($owned.Count) { throw 'A recorded ComfyUI process is still running without a listener.' }
    foreach ($dir in @('models', 'user', 'input', 'output', 'temp', 'cache')) { New-Item -ItemType Directory -Force -Path (Join-Path $comfyRunRoot $dir) | Out-Null }
    $modelsYaml = Join-Path $comfyRunRoot 'models.yaml'
    $modelPathYaml = ($ModelDirectory -replace '\\', '/') | ConvertTo-Json -Compress
    @('creator_local:', "  base_path: $modelPathYaml", '  diffusion_models: diffusion_models', '  text_encoders: text_encoders', '  vae: vae', '  checkpoints: checkpoints', '  model_patches: model_patches') | Set-Content -LiteralPath $modelsYaml -Encoding UTF8
    $env:PYTHONDONTWRITEBYTECODE = '1'
    $env:PYTHONNOUSERSITE = '1'
    $env:PYTHONPATH = ''
    $env:TEMP = Join-Path $comfyRunRoot 'temp'
    $env:TMP = $env:TEMP
    $env:HF_HOME = Join-Path $comfyRunRoot 'cache\huggingface'
    $env:TORCH_HOME = Join-Path $comfyRunRoot 'cache\torch'
    $env:XDG_CACHE_HOME = Join-Path $comfyRunRoot 'cache'
    $database = 'sqlite:///' + ((Join-Path $comfyRunRoot 'user\comfyui.db') -replace '\\', '/')
    $basePython = (& $PythonExecutable -B -c 'import sys; print(sys._base_executable)')
    if ($LASTEXITCODE -ne 0 -or -not $basePython) { throw 'The registered Python executable failed to start.' }
    $argsList = @('"'+$main+'"', '--base-directory', '"'+$comfyRunRoot+'"', '--extra-model-paths-config', '"'+$modelsYaml+'"', '--listen', '127.0.0.1', '--port', "$Port", '--reserve-vram', '3', '--database-url', '"'+$database+'"', '--disable-all-custom-nodes', '--disable-api-nodes', '--disable-auto-launch')
    $launcher = Start-Process -FilePath $PythonExecutable -ArgumentList $argsList -WorkingDirectory $comfyRunRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $comfyRunRoot 'stdout.log') -RedirectStandardError (Join-Path $comfyRunRoot 'stderr.log') -PassThru
    try {
        Write-ComfyJson $comfyRecordPath (Get-ComfyProcessRecord $launcher $Port)
        $elapsed = [Diagnostics.Stopwatch]::StartNew()
        while ($elapsed.Elapsed.TotalSeconds -lt 120 -and -not $launcher.HasExited) {
            Start-Sleep -Seconds 1
            $listenerId = Get-ComfyListener $Port
            if (-not $listenerId) { continue }
            $worker = if ($listenerId -eq $launcher.Id) { $launcher }
                else { Get-LaunchedComfyWorker $launcher $basePython | Where-Object Id -eq $listenerId }
            if (-not $worker) { throw 'Listener identity does not match the launched Python process.' }
            try { $stats = Invoke-RestMethod "http://127.0.0.1:$Port/system_stats" -TimeoutSec 2 } catch { continue }
            if ($stats.system.comfyui_version) {
                $records = @($worker, $launcher) | Sort-Object Id -Unique | ForEach-Object { Get-ComfyProcessRecord $_ $Port }
                Write-ComfyJson $comfyRecordPath $records
                Write-Output "Ready: http://127.0.0.1:$Port/"
                return
            }
        }
        throw 'ComfyUI did not become ready; inspect .run/comfyui-video/stderr.log.'
    } catch {
        foreach ($process in @(Get-LaunchedComfyWorker $launcher $basePython) + @($launcher)) {
            if (-not $process.HasExited) { $process.Kill() }
        }
        throw
    }
} finally { $lock.Dispose() }
