# Campus Bus server: status
$root = Split-Path -Parent $PSScriptRoot
$p = Get-Process campus_bus -ErrorAction SilentlyContinue
if ($p) {
  Write-Host ("[process] campus_bus.exe PID {0}" -f ($p.Id -join ','))
} else {
  Write-Host '[process] not running'
}
try {
  $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8765/api/health' -TimeoutSec 3
  Write-Host ("[health ] {0}" -f $r.Content)
  Write-Host '[url    ] http://127.0.0.1:8765/'
  $ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -notlike '2.0.0.*' -and $_.PrefixLength -ge 24 } |
        Select-Object -First 1).IPAddress
  if ($ip) { Write-Host ("[lan    ] http://{0}:8765/" -f $ip) }
} catch {
  Write-Host '[health ] unreachable'
}