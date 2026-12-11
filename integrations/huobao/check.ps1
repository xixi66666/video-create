param([string]$BaseUrl = 'http://127.0.0.1:5679')
$ErrorActionPreference = 'Stop'
$url = $BaseUrl.TrimEnd('/') + '/api/v1/health'
$health = Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 10
if ($health.status -ne 'ok') { throw '火宝健康检查未通过。' }
if ($health.version -and $health.version -ne '5.0.5') { throw "火宝版本不匹配：$($health.version)，期望 5.0.5。" }
Write-Host "Huobao health OK version=$($health.version) url=$url"
$listeners = @(Get-NetTCPConnection -LocalPort ([int]([uri]$BaseUrl).Port) -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress)
if ($listeners.Count -and ($listeners | Where-Object { $_ -notin @('127.0.0.1','::1') })) { throw "火宝监听地址不是回环：$($listeners -join ', ')" }
Write-Host "Huobao listeners=$($listeners -join ', ')"
if (-not $env:HUOBAO_ACCESS_TOKEN) { Write-Warning '未设置 HUOBAO_ACCESS_TOKEN；非健康检查接口会被拒绝或处于非受控状态。' }
