# start-public.ps1 - 开启公网隧道（Cloudflare Quick Tunnel，免账号，临时域名）
# 用法: service\start-public.ps1   或用根目录 start-public.bat
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Root = Split-Path -Parent $PSScriptRoot  # 兼容 deploy/ 目录调用
$exe  = Join-Path $Root "tools\cloudflared.exe"
$port = 8765

if (-not (Test-Path (Join-Path $Root "tools"))) { New-Item -ItemType Directory -Force -Path (Join-Path $Root "tools") | Out-Null }
if (-not (Test-Path $exe)) {
  Write-Host "[public] 未找到 cloudflared，正在下载（约 55MB，仅首次）..."
  $url = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"
  Invoke-WebRequest $url -OutFile $exe -TimeoutSec 600
}
$logDir = Join-Path $Root "logs"
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
$outLog = Join-Path $logDir "tunnel-out.log"
$errLog = Join-Path $logDir "tunnel-err.log"

try { $h = Invoke-RestMethod ("http://127.0.0.1:" + $port + "/api/health") -TimeoutSec 5 } catch {
  Write-Host "[public] 本机服务未运行（127.0.0.1:$port）。请先运行 start-campus-bus.bat"; exit 1
}

Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 400
Start-Process -FilePath $exe `
  -ArgumentList "tunnel","--url","http://127.0.0.1:"+$port,"--no-autoupdate" `
  -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog

$publicUrl = $null
for ($i = 0; $i -lt 80; $i++) {
  Start-Sleep -Milliseconds 500
  if (Test-Path $errLog) {
    $m = Select-String -Path $errLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($m) { $publicUrl = $m.Matches[0].Value; break }
  }
}
if (-not $publicUrl) {
  Write-Host "[public] 隧道启动失败，请查看 logs\tunnel-err.log"
  exit 1
}
Set-Content -Path (Join-Path $Root "public-url.txt") -Value $publicUrl -Encoding ASCII
Write-Host "[public] 公网地址: $publicUrl"
for ($i = 0; $i -lt 10; $i++) {
  try { $hh = Invoke-RestMethod ($publicUrl + "/api/health") -TimeoutSec 15; Write-Host "[public] 健康检查: $($hh | ConvertTo-Json -Compress)"; break } catch { Start-Sleep -Seconds 2 }
}
Write-Host "[public] 已开启（电脑需保持开机）。关闭: stop-public.bat"
