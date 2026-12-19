$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$recordPath = Join-Path $projectRoot '.run\processes.json'
if (-not (Test-Path -LiteralPath $recordPath)) { Write-Output 'No recorded processes.'; exit 0 }

function Get-ProcessSnapshot {
    $snapshot = @{}
    foreach ($item in @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue)) {
        if ($null -eq $item.CreationDate) { continue }
        $snapshot[[int]$item.ProcessId] = [pscustomobject]@{
            ProcessId = [int]$item.ProcessId
            ParentProcessId = [int]$item.ParentProcessId
            ExecutablePath = [string]$item.ExecutablePath
            CreationTicks = [long]$item.CreationDate.ToUniversalTime().Ticks
        }
    }
    return $snapshot
}

function Test-SnapshotProcess($entry) {
    $current = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId=' + $entry.ProcessId) -ErrorAction SilentlyContinue
    if (-not $current) { return $false }
    if ([int]$current.ParentProcessId -ne $entry.ParentProcessId) { return $false }
    if ([string]$current.ExecutablePath -ne $entry.ExecutablePath) { return $false }
    if ($null -eq $current.CreationDate) { return $false }
    return ([long]$current.CreationDate.ToUniversalTime().Ticks -eq $entry.CreationTicks)
}

function Get-DescendantProcesses($snapshot, [int]$rootId) {
    $descendants = New-Object System.Collections.ArrayList
    $queue = New-Object System.Collections.Queue
    $seen = @{}
    $created = @{}
    $seen[$rootId] = $true
    $created[$rootId] = [long]$snapshot[$rootId].CreationTicks
    $queue.Enqueue($rootId)
    while ($queue.Count -gt 0) {
        $parentId = [int]$queue.Dequeue()
        $parentCreated = [long]$created[$parentId]
        foreach ($entry in @($snapshot.Values)) {
            if ($entry.ParentProcessId -ne $parentId) { continue }
            if ($entry.ProcessId -le 4 -or $seen.ContainsKey($entry.ProcessId)) { continue }
            if ($entry.CreationTicks -lt $parentCreated) { continue }
            $seen[$entry.ProcessId] = $true
            $created[$entry.ProcessId] = $entry.CreationTicks
            [void]$descendants.Add($entry)
            $queue.Enqueue($entry.ProcessId)
        }
    }
    return $descendants.ToArray()
}

$rawRecords = Get-Content -LiteralPath $recordPath -Raw -Encoding UTF8 | ConvertFrom-Json
$records = @()
if ($null -ne $rawRecords) { $records = @($rawRecords) }
foreach ($record in $records) {
    if ($null -eq $record -or $null -eq $record.pid) { continue }
    $recordPid = 0
    if (-not [int]::TryParse([string]$record.pid, [ref]$recordPid)) { continue }
    $process = Get-Process -Id $recordPid -ErrorAction SilentlyContinue
    if (-not $process) { continue }
    $matches = $false
    try {
        $matches = ($process.Path -eq [string]$record.executable) -and ([long]$process.StartTime.ToUniversalTime().Ticks -eq [long]$record.startTicks)
    } catch { $matches = $false }
    if (-not $matches) { continue }
    $snapshot = Get-ProcessSnapshot
    if ($snapshot.ContainsKey($recordPid)) {
        $descendants = @(Get-DescendantProcesses $snapshot $recordPid)
        [array]::Reverse($descendants)
        foreach ($entry in $descendants) {
            if (-not (Test-SnapshotProcess $entry)) { continue }
            try {
                Stop-Process -Id $entry.ProcessId -Force -ErrorAction Stop
                Write-Output ('Stopped owned process ' + $entry.ProcessId)
            } catch { }
        }
    }
    try {
        if (-not $process.HasExited) {
            Stop-Process -Id $process.Id -Force -ErrorAction Stop
            Write-Output ('Stopped owned process ' + $process.Id)
        }
    } catch { }
}
Write-Output 'Stopped matching recorded processes only.'
