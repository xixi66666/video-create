param(
    [string]$PythonExecutable = '',
    [ValidateRange(1024, 65535)][int]$Port = 8197,
    [string]$AceStepUrl = '',
    [switch]$StartAceStep,
    [string]$AceStepHome = '',
    [string]$AceStepPython = '',
    [ValidateRange(5, 600)][int]$AceStepStartTimeoutSeconds = 120
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeRoot = Join-Path $projectRoot 'agent-runtime'

function Resolve-LoopbackHttpUrl {
    param([string]$Value, [string]$Label)
    $raw = ''
    if ($null -ne $Value) { $raw = $Value.Trim() }
    if (-not $raw) { throw "$Label must not be empty." }
    $uri = $null
    try { $uri = [System.Uri]$raw } catch { throw "$Label must be an absolute loopback http(s) URL." }
    if (-not $uri.IsAbsoluteUri) { throw "$Label must be an absolute loopback http(s) URL." }
    if ($uri.Scheme -ne 'http' -and $uri.Scheme -ne 'https') {
        throw "$Label must use http or https on a loopback host; refusing to probe arbitrary URLs."
    }
    if ($uri.UserInfo) { throw "$Label must not include credentials." }
    if ($uri.AbsolutePath -ne '/') { throw "$Label must not include a path." }
    if ($uri.Query -or $uri.Fragment) { throw "$Label must not include a query or fragment." }
    if ($uri.Port -lt 1 -or $uri.Port -gt 65535) { throw "$Label has an invalid port." }
    $hostName = $uri.Host.ToLowerInvariant()
    $loopback = @('127.0.0.1', 'localhost', '::1', '[::1]')
    if ($loopback -notcontains $hostName) {
        throw "$Label must use a loopback host (127.0.0.1, localhost, or ::1); refusing to probe arbitrary URLs."
    }
    return $uri
}

function Get-AceStepHealth {
    param([string]$Url)
    try {
        $health = Invoke-RestMethod -Uri ($Url + '/health') -Method Get -TimeoutSec 2 -UseBasicParsing -MaximumRedirection 0 -ErrorAction Stop
        return ($null -ne $health -and $health.code -eq 200 -and $health.data -and
            $health.data.status -eq 'ok' -and $health.data.service -eq 'ACE-Step API')
    } catch {
        return $false
    }
}

function Test-LocalTcp {
    param([string]$HostName, [int]$PortValue)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync($HostName, $PortValue)
        return ($task.Wait(500) -and $client.Connected)
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Get-AceStepOwnedProcessIds {
    param([int]$RootPid, [DateTime]$StartedUtc, [int]$ApiPort)
    $cutoff = $StartedUtc.AddSeconds(-3)
    $latest = $StartedUtc.AddSeconds(120)
    $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
    $entries = @{}
    $children = @{}
    foreach ($proc in $all) {
        $procId = [int]$proc.ProcessId
        $created = $null
        try {
            if ($proc.CreationDate -is [DateTime]) { $created = $proc.CreationDate.ToUniversalTime() }
        } catch { }
        $entry = [pscustomobject]@{
            Id = $procId
            Parent = [int]$proc.ParentProcessId
            Created = $created
            CommandLine = [string]$proc.CommandLine
        }
        $entries[$procId] = $entry
        if (-not $children.ContainsKey($entry.Parent)) {
            $children[$entry.Parent] = New-Object System.Collections.ArrayList
        }
        [void]$children[$entry.Parent].Add($entry)
    }
    $ids = New-Object System.Collections.ArrayList
    $seen = @{}
    $queue = New-Object System.Collections.Queue
    $root = $entries[$RootPid]
    if ($null -ne $root -and $root.CommandLine -like '*acestep.api_server*' -and
        ($null -eq $root.Created -or ($root.Created -ge $cutoff -and $root.Created -le $latest))) {
        $seen[$RootPid] = $true
        [void]$ids.Add($RootPid)
        $queue.Enqueue($RootPid)
    }
    if ($children.ContainsKey($RootPid)) {
        foreach ($child in $children[$RootPid]) {
            if ($seen.ContainsKey($child.Id)) { continue }
            if ($null -ne $child.Created -and ($child.Created -lt $cutoff -or $child.Created -gt $latest)) { continue }
            if ($child.CommandLine -like '*acestep.api_server*') {
                $seen[$child.Id] = $true
                [void]$ids.Add($child.Id)
                $queue.Enqueue($child.Id)
            }
        }
    }
    while ($queue.Count -gt 0) {
        $parentId = [int]$queue.Dequeue()
        if (-not $children.ContainsKey($parentId)) { continue }
        foreach ($child in $children[$parentId]) {
            if ($seen.ContainsKey($child.Id)) { continue }
            if ($null -ne $child.Created -and $child.Created -lt $cutoff) { continue }
            $seen[$child.Id] = $true
            [void]$ids.Add($child.Id)
            $queue.Enqueue($child.Id)
        }
    }
    return @($ids.ToArray())
}

function Stop-AceStepOwnedTree {
    param([int]$RootPid, [DateTime]$StartedUtc, [int]$ApiPort, [string]$BindHostName)
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    while ($true) {
        $owned = @(Get-AceStepOwnedProcessIds -RootPid $RootPid -StartedUtc $StartedUtc -ApiPort $ApiPort)
        if ($owned.Count -eq 0) { break }
        [array]::Reverse($owned)
        foreach ($ownedId in $owned) {
            Stop-Process -Id $ownedId -Force -ErrorAction SilentlyContinue
        }
        if ([DateTime]::UtcNow -ge $deadline) { break }
        Start-Sleep -Milliseconds 200
    }
    $remaining = @(Get-AceStepOwnedProcessIds -RootPid $RootPid -StartedUtc $StartedUtc -ApiPort $ApiPort)
    if ($remaining.Count -gt 0) { return $false }
    if (Test-LocalTcp -HostName $BindHostName -Port $ApiPort) { return $false }
    return $true
}

if (-not $AceStepUrl) {
    if ($env:CREATOR_ACE_STEP_URL) { $AceStepUrl = $env:CREATOR_ACE_STEP_URL }
    else { $AceStepUrl = 'http://127.0.0.1:8001' }
}
$aceUri = Resolve-LoopbackHttpUrl -Value $AceStepUrl -Label 'AceStepUrl'
$baseUrl = $aceUri.Scheme + '://' + $aceUri.Authority
$acePort = $aceUri.Port
$bindHost = $aceUri.Host.ToLowerInvariant()

if (-not $PythonExecutable) {
    $PythonExecutable = Join-Path $runtimeRoot '.venv\Scripts\python.exe'
}
if (-not (Test-Path -LiteralPath $PythonExecutable -PathType Leaf)) {
    throw "Python runtime not found: $PythonExecutable. Install the agent runtime first."
}
$PythonExecutable = (Resolve-Path -LiteralPath $PythonExecutable).Path

$apiProcess = $null
$apiStarted = $false
$apiRootPid = 0
$apiStartedUtc = [DateTime]::UtcNow
$cleanupFailed = $false
$workerExit = 1
try {
    if ($StartAceStep) {
        if ($aceUri.Scheme -ne 'http') { throw 'Starting local ACE-Step API supports http loopback URLs only.' }
        if ($bindHost -eq 'localhost') {
            $bindHost = '127.0.0.1'
            $baseUrl = 'http://127.0.0.1:' + $acePort
        } elseif ($bindHost -eq '[::1]') {
            $bindHost = '::1'
        }
    }
    $env:CREATOR_ACE_STEP_URL = $baseUrl
    $env:CREATOR_MUSIC_WORKER_HOST = '127.0.0.1'
    $env:CREATOR_MUSIC_WORKER_PORT = "$Port"

    if (Test-LocalTcp -HostName '127.0.0.1' -Port $Port) {
        throw "Music worker port $Port is already in use; refusing to start a duplicate worker."
    }
    $apiReady = Get-AceStepHealth -Url $baseUrl
    if ($apiReady) {
        Write-Output "ACE-Step 1.5 is reachable at $baseUrl."
    } elseif ($StartAceStep) {
        Write-Output "ACE-Step 1.5 is not ready at $baseUrl; checking port $acePort."
        if (Test-LocalTcp -HostName $bindHost -Port $acePort) {
            $probeUntil = [DateTime]::UtcNow.AddSeconds(5)
            while (-not $apiReady -and [DateTime]::UtcNow -lt $probeUntil) {
                Start-Sleep -Milliseconds 300
                $apiReady = Get-AceStepHealth -Url $baseUrl
            }
            if (-not $apiReady) {
                throw "ACE-Step port $acePort is already in use by another listener or a non-ready service; refusing to start a duplicate."
            }
        }
    }

    if (-not $apiReady -and $StartAceStep) {
        if (-not $AceStepHome) {
            if ($env:CREATOR_ACE_STEP_HOME) { $AceStepHome = $env:CREATOR_ACE_STEP_HOME }
            else { $AceStepHome = 'D:\AI\ACE-Step-1.5' }
        }
        if (-not (Test-Path -LiteralPath $AceStepHome -PathType Container)) {
            throw "ACE-Step home not found: $AceStepHome."
        }
        $AceStepHome = (Resolve-Path -LiteralPath $AceStepHome).Path
        if (-not $AceStepPython) { $AceStepPython = Join-Path $AceStepHome '.venv-amd\Scripts\python.exe' }
        if (-not (Test-Path -LiteralPath $AceStepPython -PathType Leaf)) {
            throw "ACE-Step Python not found: $AceStepPython. Use the existing local environment or pass -AceStepPython."
        }
        $AceStepPython = (Resolve-Path -LiteralPath $AceStepPython).Path

        $checkpointDir = Join-Path $AceStepHome 'checkpoints'
        $ditName = 'acestep-v15-turbo'
        if ($env:ACESTEP_CONFIG_PATH) {
            $configured = $env:ACESTEP_CONFIG_PATH.Trim()
            if ($configured) {
                try {
                    $leaf = Split-Path -Leaf ($configured.TrimEnd([char[]]@('\', '/')))
                    if ($leaf) { $ditName = $leaf }
                } catch { }
            }
        }
        foreach ($required in @($ditName, 'vae', 'Qwen3-Embedding-0.6B')) {
            $weightDir = Join-Path $checkpointDir $required
            if (-not (Test-Path -LiteralPath $weightDir -PathType Container)) {
                throw "Local offline weights missing: $weightDir. Refusing to start ACE-Step to avoid downloads."
            }
            $firstFile = Get-ChildItem -LiteralPath $weightDir -Force -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $firstFile) {
                throw "Local offline weights are empty: $weightDir. Refusing to start ACE-Step to avoid downloads."
            }
        }

        $env:ACESTEP_NO_INIT = 'true'
        $env:ACESTEP_INIT_LLM = 'false'
        $env:ACESTEP_LM_MODEL_PATH = 'acestep-5Hz-lm-1.7B'
        $env:ACESTEP_LM_BACKEND = 'pt'
        $env:HF_HUB_OFFLINE = '1'
        $env:TRANSFORMERS_OFFLINE = '1'
        $apiArgs = @('-m', 'acestep.api_server', '--host', $bindHost, '--port', "$acePort", '--no-init')
        $apiStartedUtc = [DateTime]::UtcNow
        $apiProcess = Start-Process -FilePath $AceStepPython -ArgumentList $apiArgs -WorkingDirectory $AceStepHome -WindowStyle Hidden -RedirectStandardOutput 'NUL' -RedirectStandardError '\\.\NUL' -PassThru
        $apiStarted = $true
        $apiRootPid = [int]$apiProcess.Id
        Write-Output "Starting local ACE-Step 1.5 (DiT-only, offline weights) at $baseUrl; process output is discarded."
        $deadline = [DateTime]::UtcNow.AddSeconds($AceStepStartTimeoutSeconds)
        while ([DateTime]::UtcNow -lt $deadline) {
            $apiProcess.Refresh()
            if ($apiProcess.HasExited) {
                $ownedNow = @(Get-AceStepOwnedProcessIds -RootPid $apiRootPid -StartedUtc $apiStartedUtc -ApiPort $acePort)
                if ($ownedNow.Count -eq 0) {
                    throw "ACE-Step API exited before becoming ready; check the local AMD Python environment and offline weights."
                }
            }
            if (Get-AceStepHealth -Url $baseUrl) { $apiReady = $true; break }
            Start-Sleep -Milliseconds 500
        }
        if (-not $apiReady) {
            throw "Timed out waiting for ACE-Step API at $baseUrl. Run the documented foreground command to inspect startup output."
        }
        Write-Output "ACE-Step 1.5 is ready at $baseUrl. Local model weights stay offline; LM initialization is disabled."
    } elseif (-not $apiReady) {
        Write-Warning "ACE-Step 1.5 is not reachable at $baseUrl. The worker will start and report ready=false until ACE-Step is ready."
    }

    Push-Location $runtimeRoot
    try {
        Write-Output "Starting local music worker at http://127.0.0.1:$Port (Ctrl+C to stop)."
        & $PythonExecutable -m app.music_worker
        $workerExit = $LASTEXITCODE
    } finally {
        Pop-Location
    }
} finally {
    if ($apiStarted -and $apiRootPid -gt 0) {
        if (Stop-AceStepOwnedTree -RootPid $apiRootPid -StartedUtc $apiStartedUtc -ApiPort $acePort -BindHostName $bindHost) {
            Write-Output "Stopped the local ACE-Step API process tree started by this script."
        } else {
            $cleanupFailed = $true
            Write-Warning "ACE-Step process tree cleanup incomplete for the instance started by this script."
        }
    }
}
if ($cleanupFailed) {
    if ($workerExit -eq 0) { $workerExit = 1 }
}
if ($workerExit -ne 0) { exit $workerExit }
