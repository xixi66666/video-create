param(
    [string]$Python = 'python',
    [string]$ResourceDir = 'D:\LTX-2',
    [string]$Manifest = ''
)
$ErrorActionPreference = 'Continue'
if (-not $Manifest) { $Manifest = Join-Path $PSScriptRoot 'weights.example.json' }
if (-not (Test-Path -LiteralPath $Manifest)) { throw "Manifest not found: $Manifest" }
$pythonCommand = Get-Command $Python -ErrorAction SilentlyContinue
if (-not $pythonCommand) { throw "Python not found: $Python" }
$pythonPath = $pythonCommand.Source
$versionParts = & $pythonPath -c 'import sys; print(sys.version_info[0], sys.version_info[1], sys.version_info[2])'
$version = ($versionParts -split "\s+") -join "."
if ($LASTEXITCODE -ne 0) { throw 'Python could not run' }
if ([version]$version -lt [version]'3.12.0') { throw "LTX 1.6.3 requires Python 3.12+; found $version" }
if (-not (Test-Path -LiteralPath $ResourceDir)) { throw "LTX resource directory not found: $ResourceDir" }

$package = & $pythonPath -c "import importlib.metadata as m; print(m.version('ltx-pipelines'))" 2>$null
$packageOk = ($LASTEXITCODE -eq 0 -and $package.Trim() -eq '1.6.3')
$modules = & $pythonPath -c "import importlib.util; print('ltx_core=' + str(bool(importlib.util.find_spec('ltx_core'))) + ' ltx_pipelines=' + str(bool(importlib.util.find_spec('ltx_pipelines'))))"
Write-Host "Python $version | ltx-pipelines $package | $modules"
$missing = @()
if (-not $packageOk) { $missing += "package:ltx-pipelines==1.6.3 (found $package)" }
if ($modules -notmatch 'ltx_core=True') { $missing += 'package:ltx_core' }
if ($modules -notmatch 'ltx_pipelines=True') { $missing += 'package:ltx_pipelines' }

$torch = & $pythonPath -c "import torch; print(torch.__version__); print('cuda=' + str(torch.cuda.is_available())); print('count=' + str(torch.cuda.device_count())); print('gpu=' + (torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'none'))" 2>$null
if ($LASTEXITCODE -ne 0 -or -not $torch) {
    $missing += 'runtime:PyTorch'
} else {
    $torchLines = @($torch)
    Write-Host "PyTorch $($torchLines[0]) $($torchLines[1]) $($torchLines[2]) $($torchLines[3])"
    if ($torchLines[1] -ne 'cuda=True' -or [int]($torchLines[2] -replace 'count=', '') -lt 1) {
        $missing += 'accelerator:CUDA unavailable (CPU-only environment; official LTX CUDA path not ready)'
    }
}

$manifestData = Get-Content -LiteralPath $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$modelList = if ($manifestData.media -and $manifestData.media.models) { $manifestData.media.models } else { $manifestData.models }
if (-not $modelList) { $missing += 'manifest:media.models' }
foreach ($model in @($modelList)) {
    if ($model.protocol -ne 'LTX_PIPELINE') { continue }
    Write-Host "Checking model $($model.id)"
    if (-not (Test-Path -LiteralPath $model.pythonExecutable)) { $missing += "pythonExecutable:$($model.pythonExecutable)" }
    if (-not (Test-Path -LiteralPath $model.resourceDir)) { $missing += "resourceDir:$($model.resourceDir)" }
    foreach ($entry in $model.modelFiles.PSObject.Properties) {
        if (-not (Test-Path -LiteralPath $entry.Value)) { $missing += "$($entry.Name):$($entry.Value)" }
    }
    $module = if ($model.pipeline -and $model.pipeline.module) { $model.pipeline.module } else { $model.remoteModelId }
    if (Test-Path -LiteralPath $model.pythonExecutable -PathType Leaf) {
        $probe = & $model.pythonExecutable -m $module --help 2>$null
        if ($LASTEXITCODE -ne 0 -or -not ($probe -match '--prompt') -or -not ($probe -match '--output-path')) {
            $missing += "pipeline:$module (official module --help failed)"
        }
    } else {
        $missing += "pipeline:$module (pythonExecutable missing)"
    }
}

if ($missing.Count) {
    Write-Warning ('LTX runtime is not ready. Missing: ' + ($missing -join '; '))
    exit 2
}
Write-Host 'LTX runtime registration is complete; no weight download or inference was performed.'
