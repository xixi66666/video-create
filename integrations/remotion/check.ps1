param(
    [string]$ProjectRoot = (Join-Path $PSScriptRoot '..\..')
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $ProjectRoot).Path
$remotion = Join-Path $root 'integrations\remotion'
$failures = New-Object System.Collections.Generic.List[string]

function Check([bool]$condition, [string]$message) {
    if ($condition) { Write-Output "OK   $message" }
    else { $failures.Add($message); Write-Output "FAIL $message" }
}

$node = Get-Command node -ErrorAction SilentlyContinue
Check ($null -ne $node) 'Node.js 可执行文件'
$cli = Join-Path $remotion 'node_modules\@remotion\cli\remotion-cli.js'
Check (Test-Path -LiteralPath $cli -PathType Leaf) 'Remotion CLI 已安装（npm ci）'
$entry = Join-Path $remotion 'src\index.jsx'
Check (Test-Path -LiteralPath $entry -PathType Leaf) '入口文件 src/index.jsx'
$manifest = Join-Path $remotion 'templates.json'
Check (Test-Path -LiteralPath $manifest -PathType Leaf) '模板清单 templates.json'
if (Test-Path -LiteralPath $manifest -PathType Leaf) {
    try {
        $parsed = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
        $templates = @($parsed.templates)
        Check ($templates.Count -gt 0) '模板清单非空'
        foreach ($template in $templates) {
            Check (-not [string]::IsNullOrWhiteSpace([string]$template.id)) "模板 $($template.id) 有 id"
            Check (-not [string]::IsNullOrWhiteSpace([string]$template.compositionId)) "模板 $($template.id) 有 compositionId"
            Check ([int]$template.width -ge 64 -and [int]$template.height -ge 64) "模板 $($template.id) 画幅有效"
            Check ([int]$template.fps -ge 1 -and [int]$template.durationInFrames -ge 1) "模板 $($template.id) 帧率与时长有效"
            foreach ($param in @($template.params)) {
                $bad = ($param.key -notmatch '^[A-Za-z][A-Za-z0-9_]{0,40}$')
                Check (-not $bad) "模板 $($template.id) 参数 $($param.key) 合法"
            }
        }
    } catch {
        Check $false '模板清单 JSON 可解析'
    }
}
if ($failures.Count -gt 0) {
    Write-Error ("Remotion 检查未通过：" + ($failures -join '；'))
    exit 1
}
Write-Output 'Remotion 检查通过（仅检查配置与文件，未执行真实渲染）。'
