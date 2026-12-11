param(
    [string]$Target = '',
    [switch]$CheckOnly,
    [switch]$SkipBuild,
    [string]$Ffmpeg = '',
    [string]$Ffprobe = '',
    [int]$Port = 5679
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
if (-not $Target) { $Target = Join-Path $projectRoot '.runtime-check\huobao' }
$expected = '5.0.5'
$commit = 'c624e5b91ea1645ad6fd8737e7167dec4c99d60e'

function Require-Command($name, $hint) {
    $command = Get-Command $name -ErrorAction SilentlyContinue
    if (-not $command) { throw "缺少 $name。$hint" }
    return $command.Source
}

$node = Require-Command node.exe '请安装 Node.js 22.6+。'
$npm = Require-Command npm.cmd '请安装 Node.js 22.6+。'
$git = Require-Command git.exe '请安装 Git 以获取官方 v5.0.5 源码。'
$nodeVersionText = (& $node --version).Trim().TrimStart('v')
$nodeVersion = [version]$nodeVersionText
if ($nodeVersion -lt [version]'22.6.0') { throw "Node.js version is $nodeVersionText; 22.6+ is required" }
if (-not $env:HUOBAO_ACCESS_TOKEN) { throw '请先在服务器环境设置 HUOBAO_ACCESS_TOKEN；不要把口令写入脚本或仓库。' }
if (Test-Path -LiteralPath $Target) {
    $actual = (& $git -C $Target rev-parse HEAD).Trim()
    if ($actual -ne $commit) { throw "目标目录不是官方 v5.0.5 源码（$actual）。请换用新的隔离目录。" }
} else {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Target) | Out-Null
    & $git clone --depth 1 --branch "v$expected" https://github.com/chatfire-AI/huobao-drama.git $Target
    if ($LASTEXITCODE -ne 0) { throw '获取火宝官方源码失败。' }
}
$backend = Join-Path $Target 'backend'
$frontend = Join-Path $Target 'frontend'
function Install-PublicDependencies([string]$Directory, [bool]$IgnoreScripts) {
    $lock = Join-Path $Directory 'package-lock.json'
    $backup = Join-Path $Directory 'package-lock.creator-original.json'
    if (Test-Path -LiteralPath $backup) { Copy-Item -LiteralPath $backup -Destination $lock -Force }
    if (-not (Test-Path -LiteralPath $lock)) { throw "package-lock.json is missing in $Directory" }
    Copy-Item -LiteralPath $lock -Destination $backup -Force
    $rewriteScript = Join-Path $PSScriptRoot 'rewrite-public-lock.mjs'
    try {
        & $node $rewriteScript $lock | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Failed to prepare a temporary public package-lock copy' }
        $arguments = @('ci', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org')
        if ($IgnoreScripts) { $arguments += '--ignore-scripts' }
        Push-Location $Directory
        try { & $npm @arguments } finally { Pop-Location }
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed in $Directory; official source is present, retry in an authorized isolated environment" }
    } finally {
        if (Test-Path -LiteralPath $backup) {
            Copy-Item -LiteralPath $backup -Destination $lock -Force
            Remove-Item -LiteralPath $backup -Force
        }
    }
}
if (-not $SkipBuild) {

    Push-Location $frontend
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $frontend 'node_modules\.package-lock.json'))) {
            Install-PublicDependencies $frontend $true
        }
        & $npm run generate
        if ($LASTEXITCODE -ne 0) { throw 'Huobao frontend build failed' }
    } finally { Pop-Location }
    Push-Location $backend
    try {
        if (-not (Test-Path -LiteralPath (Join-Path $backend 'node_modules\.package-lock.json'))) {
            Install-PublicDependencies $backend $false
        }
        & $npm run bundle
        if ($LASTEXITCODE -ne 0) { throw 'Huobao backend build failed' }
    } finally { Pop-Location }
}
# ffmpeg-static / ffprobe-static 是官方 backend 的可选依赖；先安装再解析，不依赖 PATH。
function Resolve-Bundled($module, $explicit, $label) {
    if ($explicit) {
        if (-not (Test-Path -LiteralPath $explicit)) { throw "显式配置的 $label 不存在：$explicit" }
        return (Resolve-Path -LiteralPath $explicit).Path
    }
    Push-Location $backend
    try {
        $value = (& $node -e "try{const m=require('$module');console.log(process.argv[1]==='ffprobe-static'?(m&&m.path):m)}catch(e){process.exit(1)}" $module 2>$null)
    } finally { Pop-Location }
    if ($LASTEXITCODE -ne 0 -or -not $value) { throw "缺少官方后端可选依赖 $module 的可执行文件；请在有授权环境 npm ci，或显式设置 $label。" }
    $resolved = ($value | Select-Object -Last 1).Trim()
    if (-not (Test-Path -LiteralPath $resolved)) { throw "官方依赖 $module 返回的 $label 不存在：$resolved" }
    return (Resolve-Path -LiteralPath $resolved).Path
}
$ffmpegPath = Resolve-Bundled 'ffmpeg-static' $Ffmpeg 'FFMPEG_BIN'
$ffprobePath = Resolve-Bundled 'ffprobe-static' $Ffprobe 'FFPROBE_BIN'
$env:FFMPEG_BIN = $ffmpegPath
$env:FFPROBE_BIN = $ffprobePath
$env:HUOBAO_VERSION = $expected
$env:PORT = [string]$Port
$env:HUOBAO_DATA_DIR = Join-Path $Target 'data'
$env:SQLITE_PATH = Join-Path $env:HUOBAO_DATA_DIR 'huobao.sqlite3'
$env:WORKSPACE_PATH = Join-Path $env:HUOBAO_DATA_DIR 'workspace'
$env:FRONTEND_DIST = Join-Path $frontend '.output\public'
# 隔离：不读取当前目录可能存在的真实 .env，也不启用自动更新/桌面模式。
$isolatedEnv = Join-Path $Target 'isolated.env'
Set-Content -LiteralPath $isolatedEnv -Value '' -Encoding ascii
$env:DOTENV_CONFIG_PATH = $isolatedEnv
$env:HUOBAO_DESKTOP = ''
$env:HUOBAO_WATCHTOWER_URL = ''
$env:MYSQL_AUTO_IMPORT = 'false'
if (-not (Test-Path -LiteralPath $env:HUOBAO_DATA_DIR)) { New-Item -ItemType Directory -Force -Path $env:HUOBAO_DATA_DIR | Out-Null }
$hook = Join-Path $PSScriptRoot 'loopback-hook.mjs'
$hookUri = ([System.Uri]::new((Resolve-Path -LiteralPath $hook).Path)).AbsoluteUri
$entry = Join-Path $backend 'dist\entry\server.mjs'
Write-Host "Huobao v$expected source=$commit data=$env:HUOBAO_DATA_DIR port=$Port ffmpeg=$ffmpegPath"
Write-Host '官方 Node 服务通过 loopback-hook 强制监听 127.0.0.1；不复制原版 UI，访问令牌仍由 HUOBAO_ACCESS_TOKEN 控制。'
if ($CheckOnly) { exit 0 }
Push-Location $backend
try { & $node --import $hookUri $entry } finally { Pop-Location }
