# Campus Bus server: stop
$root = Split-Path -Parent $PSScriptRoot
$svclog = Join-Path $root 'logs\service.log'
$p = Get-Process campus_bus -ErrorAction SilentlyContinue
if ($p) {
  $p | Stop-Process -Force
  Add-Content $svclog ("[{0}] stopped pid {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), ($p.Id -join ','))
  Write-Host '[stop] stopped'
} else {
  Write-Host '[stop] not running'
}