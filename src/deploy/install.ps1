# Campus Bus server: one-shot installer (run as Administrator).
#   powershell -ExecutionPolicy Bypass -File deploy\install.ps1
# Copies this package to C:\CampusBusServer, registers autostart + firewall, starts the server.
param(
  [string]$Target = 'C:\CampusBusServer',
  [int]$Port = 8765
)
$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $PSScriptRoot
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host '[install] please run as Administrator'; exit 1 }

Write-Host "[install] source     : $src"
Write-Host "[install] target dir : $Target"
if (Test-Path $Target) {
  Get-Process campus_bus -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Milliseconds 500
  Remove-Item $Target -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $Target | Out-Null
# copy everything except logs/ and service/ (service scripts are copied to <target>\service)
robocopy $src $Target /E /NFL /NDL /NJH /NJS /XD logs service .git build | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $Target 'service') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $Target 'logs') | Out-Null
Copy-Item (Join-Path $PSScriptRoot '*.ps1') (Join-Path $Target 'service') -Force
Copy-Item (Join-Path $PSScriptRoot 'DEPLOY.md') (Join-Path $Target 'DEPLOY.md') -Force
# launchers
[IO.File]::WriteAllText((Join-Path $Target 'start-campus-bus.bat'), "@echo off`r`ncd /d `"%~dp0`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0service\start-server.ps1`"`r`nstart `"`" `"http://127.0.0.1:$Port/`"`r`n", [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $Target 'stop-campus-bus.bat'), "@echo off`r`ncd /d `"%~dp0`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0service\stop-server.ps1`"`r`npause`r`n", [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $Target 'status-campus-bus.bat'), "@echo off`r`ncd /d `"%~dp0`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0service\status.ps1`"`r`npause`r`n", [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $Target 'start-public.bat'), "@echo off`r`ncd /d `"%~dp0`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0service\start-public.ps1`"`r`npause`r`n", [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $Target 'stop-public.bat'), "@echo off`r`ncd /d `"%~dp0`"`r`npowershell -NoProfile -ExecutionPolicy Bypass -File `"%~dp0service\stop-public.ps1`"`r`npause`r`n", [Text.Encoding]::ASCII)
# firewall
$rule = 'CampusBusServer ' + $Port
$exists = netsh advfirewall firewall show rule name="$rule" 2>$null | Select-String -SimpleMatch $rule
if (-not $exists) { netsh advfirewall firewall add rule name="$rule" dir=in action=allow protocol=TCP localport=$Port | Out-Null }
# autostart on logon
$action = "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Target\service\start-server.ps1`""
schtasks /Create /TN "CampusBusServer" /TR $action /SC ONLOGON /RL LIMITED /F | Out-Null
# start
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Target 'service\start-server.ps1')
$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
       Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -notlike '2.0.0.*' -and $_.PrefixLength -ge 24 } |
       Select-Object -First 1).IPAddress
Write-Host ''
Write-Host '[install] done.'
Write-Host "[install] local : http://127.0.0.1:$Port/"
if ($ip) { Write-Host "[install] LAN   : http://$ip`:$Port/" }
Write-Host "[install] stop  : $Target\stop-campus-bus.bat"
exit 0