# 用 Codex 只读生成设计稿，供 DSH 实现。
# 只读运行：Codex 不得改文件；产物落在 .handoff/<slug>/ 下。
# 用法：
#   pwsh -File scripts/agents/codex-design.ps1 -Brief "要实现什么" -Slug "my-task"
#   pwsh -File scripts/agents/codex-design.ps1 -BriefFile docs/brief.md -Slug "my-task"
param(
    [string]$Brief,
    [string]$BriefFile,
    [string]$Slug,
    [string]$Model = 'gpt-6.3-astra',
    [string]$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
    [string]$Codex = (Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Source),
    [int]$TimeoutSeconds = 900
)

$ErrorActionPreference = 'Stop'

if (-not $Codex -or -not (Test-Path $Codex)) { throw "找不到 codex 可执行文件: $Codex" }
if ($BriefFile) { $Brief = Get-Content -Raw -Path $BriefFile -Encoding UTF8 }
if (-not $Brief) { throw "必须提供 -Brief 或 -BriefFile" }
if (-not $Slug) { $Slug = 'design-' + (Get-Date -Format 'yyyyMMdd-HHmmss') }

$outDir = Join-Path $Repo ".handoff\$Slug"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$designPath = Join-Path $outDir 'design.md'
$metaPath = Join-Path $outDir 'meta.json'
$eventsPath = Join-Path $outDir 'events.jsonl'

$prompt = @"
你是本次任务的设计者，不负责写实现代码。

## 任务
$Brief

## 硬性约束
- 只读：不要修改、创建或删除仓库里的任何文件，也不要执行有副作用的命令。
- 以仓库现有代码为准；引用文件时给出相对路径和行号。
- 实现将由另一个 Agent 完成，它看不到你我的对话，只能读你写下的内容。

## 输出格式（Markdown，直接写正文，不要包裹代码块）
1. 目标与范围：这次要解决什么，明确不做什么。
2. 现状：相关文件、类、方法、数据结构，附路径与行号。
3. 方案：分步骤，每步写清改哪个文件、加什么方法、签名与数据结构。
4. 数据与契约：字段、校验规则、错误信息文案。
5. 边界与失败处理：空值、版本冲突、并发、回滚。
6. 测试与验收：具体命令、应覆盖的用例、预期结果。
7. 风险与未决问题：需要人拍板的事项单独列出。
8. 给实现者的清单：编号任务，每条一句话、可勾选。
"@

$started = Get-Date
Write-Host "调用 Codex（$Model，只读）..." -ForegroundColor Cyan
$prompt | & $Codex exec -m $Model -s read-only -C $Repo --skip-git-repo-check `
    --json -o $designPath - 2>&1 | Tee-Object -FilePath $eventsPath | Out-Null
$exit = $LASTEXITCODE
$elapsed = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)

if ($exit -ne 0) { Write-Warning "codex exec 退出码 $exit（耗时 ${elapsed}s）" }
if (-not (Test-Path $designPath) -or [string]::IsNullOrWhiteSpace((Get-Content -Raw -Path $designPath -Encoding UTF8))) {
    # 把常见失败原因直接翻出来，避免只看到"退出码 1"
    $hint = ''
    if (Test-Path $eventsPath) {
        $raw = Get-Content -Raw -Path $eventsPath -Encoding UTF8
        if ($raw -match 'usage limit') {
            $hint = 'Codex 账号额度已用完（usage limit）。等配额重置后再跑，或换模型。'
            if ($raw -match 'try again at ([0-9: ]+[AP]M)') { $hint += " 提示的重置时间：$($Matches[1])。" }
        }
        elseif ($raw -match 'not logged in|login') { $hint = 'Codex 未登录，先执行 codex login。' }
        elseif ($raw -match 'model .* not found|unknown model') { $hint = '模型不可用，用 paseo provider models codex 查看当前账号能用的模型。' }
    }
    if ($hint) { Write-Host $hint -ForegroundColor Yellow }
    throw "Codex 没有产出 design.md（退出码 $exit）$hint"
}

$design = Get-Content -Raw -Path $designPath -Encoding UTF8
$sha = (Get-FileHash -Path $designPath -Algorithm SHA256).Hash.ToLower()
$meta = [ordered]@{
    slug       = $Slug
    model      = $Model
    codex      = $Codex
    repo       = $Repo
    startedAt  = $started.ToString('o')
    elapsedSec = $elapsed
    exitCode   = $exit
    chars      = $design.Length
    sha256     = $sha
    design     = $designPath
    events     = $eventsPath
}
$meta | ConvertTo-Json -Depth 4 | Set-Content -Path $metaPath -Encoding UTF8

Write-Host "设计稿: $designPath（$($design.Length) 字，${elapsed}s，sha256=$($sha.Substring(0,12))）" -ForegroundColor Green
Write-Host "元数据: $metaPath"
