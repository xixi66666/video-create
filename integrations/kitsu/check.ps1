param([string]$BaseUrl = 'http://127.0.0.1:8012')
$ErrorActionPreference = 'Stop'
$api = $BaseUrl.TrimEnd('/') + '/api'
$version = Invoke-RestMethod -Uri $api -Method Get -TimeoutSec 10
Write-Host "Kitsu/Zou API reachable version=$($version.version) url=$api"
if ($version.version -and $version.version -ne '1.1.8') {
    Write-Warning "Zou API 报告 $($version.version)，本项目固定配对 Zou 1.1.8 / Kitsu 1.0.83。"
}
Write-Host '正式自托管请使用已安装的 Zou/Kitsu 与 PostgreSQL、Redis、FFmpeg；本检查不接收或输出令牌。'
