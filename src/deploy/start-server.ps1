# Campus Bus server: start (idempotent). ASCII-only on purpose (works with any console encoding).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$exe  = Join-Path $root 'bin\campus_bus.exe'
$web  = Join-Path $root 'web'
$data = Join-Path $web 'data\ncuh-campus.json'
$log  = Join-Path $root 'logs\server.log'
$err  = Join-Path $root 'logs\server-error.log'
$svclog = Join-Path $root 'logs\service.log'

function Test-Health {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8765/api/health' -TimeoutSec 3
    return ($r.StatusCode -eq 200 -and $r.Content -match '"ok":true')
  } catch { return $false }
}

function Start-TunnelSupervisor {
  $sup = Join-Path $PSScriptRoot 'tunnel-supervisor.ps1'
  if (-not (Test-Path $sup)) { return }
  $running = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*tunnel-supervisor.ps1*' }
  if ($running) { return }
  Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',('"' + $sup + '"') -WindowStyle Hidden | Out-Null
}

if (Test-Health) {
  Write-Host '[start] already running: http://127.0.0.1:8765/'
  Start-TunnelSupervisor
  exit 0
}

$p = Get-Process campus_bus -ErrorAction SilentlyContinue
if ($p) { $p | Stop-Process -Force; Start-Sleep -Milliseconds 700 }

if (-not (Test-Path $exe)) { Write-Host "[start] missing $exe" -ErrorAction Continue; exit 2 }
if (-not (Test-Path $data)) { Write-Host "[start] missing data file, starting without --data" -ErrorAction Continue }

$args = @('--port','8765','--host','0.0.0.0','--web-root',$web,'--no-browser')
if (Test-Path $data) { $args += @('--data',$data) }

Start-Process -FilePath $exe -ArgumentList $args -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput $log -RedirectStandardError $err | Out-Null

for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 400
  if (Test-Health) {
    Add-Content $svclog ("[{0}] started pid health ok" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
    Write-Host '[start] ok: http://127.0.0.1:8765/'
    Start-TunnelSupervisor
    exit 0
  }
}
Add-Content $svclog ("[{0}] start FAILED" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
Write-Host '[start] failed, see logs\server-error.log'
exit 1
