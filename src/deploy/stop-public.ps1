# stop-public.ps1 - 关闭公网隧道
$Root = Split-Path -Parent $PSScriptRoot
Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force
$f = Join-Path $Root "public-url.txt"
if (Test-Path $f) { Remove-Item $f -Force }
Write-Host "[public] 公网隧道已关闭"
