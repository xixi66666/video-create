# 后端 JAR 快照：仅定义函数，dot source 时不创建目录、不输出内容、不启动服务。
function New-WorkbenchBackendSnapshot {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$JarPath,
        [Parameter(Mandatory = $true)][string]$RunRoot
    )

    $ErrorActionPreference = 'Stop'
    if ([string]::IsNullOrWhiteSpace($JarPath)) { throw 'JarPath 不能为空。' }
    if ([string]::IsNullOrWhiteSpace($RunRoot)) { throw 'RunRoot 不能为空。' }

    $sourcePath = [System.IO.Path]::GetFullPath($JarPath)
    $runRootPath = [System.IO.Path]::GetFullPath($RunRoot)
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
        throw "后端 JAR 缺失或不是文件：$sourcePath"
    }
    if (-not ('System.IO.Compression.ZipFile' -as [type])) {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
    }

    $requiredEntries = @(
        'BOOT-INF/classes/cn/creator/workbench/WorkbenchApplication.class',
        'BOOT-INF/classes/cn/creator/workbench/service/ExpertAutomationSettings.class'
    )
    $sourceHashBefore = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash
    $snapshotDirectory = Join-Path $runRootPath 'backend-jars'
    New-Item -ItemType Directory -Path $snapshotDirectory -Force | Out-Null

    $baseName = [System.IO.Path]::GetFileNameWithoutExtension($sourcePath)
    $uniqueName = [DateTime]::UtcNow.ToString('yyyyMMddHHmmssfff') + '-' + [Guid]::NewGuid().ToString('N')
    $snapshotPath = Join-Path $snapshotDirectory ($baseName + '-' + $uniqueName + '.jar')
    $tempPath = Join-Path $snapshotDirectory ($baseName + '-' + $uniqueName + '.partial')
    $tempPending = $false
    try {
        if (Test-Path -LiteralPath $snapshotPath) {
            throw "快照路径已存在，拒绝覆盖：$snapshotPath"
        }
        $tempPending = $true
        Copy-Item -LiteralPath $sourcePath -Destination $tempPath -ErrorAction Stop

        $snapshotHash = (Get-FileHash -LiteralPath $tempPath -Algorithm SHA256).Hash
        $sourceHashAfter = (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash
        if ($sourceHashBefore -ne $snapshotHash -or $sourceHashBefore -ne $sourceHashAfter) {
            throw "后端 JAR 在复制前后哈希不一致或源文件已发生变化：$sourcePath"
        }

        foreach ($pathToCheck in @($sourcePath, $tempPath)) {
            $archive = $null
            try {
                $archive = [System.IO.Compression.ZipFile]::OpenRead($pathToCheck)
            } catch {
                throw "后端 JAR 已损坏或不是有效 ZIP：$pathToCheck。$($_.Exception.Message)"
            }
            try {
                foreach ($required in $requiredEntries) {
                    $found = $false
                    foreach ($entry in $archive.Entries) {
                        if ($entry.FullName -ceq $required) { $found = $true; break }
                    }
                    if (-not $found) {
                        throw "后端 JAR 缺少必需类：$required（$pathToCheck）"
                    }
                }
            } finally {
                $archive.Dispose()
            }
        }

        Move-Item -LiteralPath $tempPath -Destination $snapshotPath -ErrorAction Stop
        $tempPending = $false
        return $snapshotPath
    } finally {
        if ($tempPending -and (Test-Path -LiteralPath $tempPath)) {
            Remove-Item -LiteralPath $tempPath -Force -ErrorAction SilentlyContinue
        }
    }
}
