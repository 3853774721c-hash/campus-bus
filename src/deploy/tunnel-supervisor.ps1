# tunnel-supervisor.ps1 v4.1 - Cloudflare quick tunnel guardian (5-min backoff on failure)
$ErrorActionPreference = 'SilentlyContinue'
$root = 'C:\CampusBusServer'
$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Path $logs -Force | Out-Null
$urlFile  = Join-Path $root 'public-url.txt'
$cf       = Join-Path $root 'tools\cloudflared.exe'
$outLog   = Join-Path $logs 'tunnel-out.log'
$errLog   = Join-Path $logs 'tunnel-err.log'
$supLog   = Join-Path $logs 'tunnel-supervisor.log'
$refresh  = Join-Path $root 'service\refresh-poster.ps1'
$PUBLIC_RE = 'https://[a-z0-9-]+\.trycloudflare\.com'
$LOCAL_URL = 'http://127.0.0.1:8765'

function Log($msg) {
  $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $msg
  Add-Content -Path $supLog -Value $line -Encoding UTF8
}
function Test-Health([string]$base) {
  if (-not $base) { return $false }
  try {
    $r = Invoke-WebRequest ($base.TrimEnd('/') + '/api/health') -UseBasicParsing -TimeoutSec 8
    return ($r.StatusCode -eq 200 -and $r.Content -match '"ok":\s*true')
  } catch { return $false }
}
function Get-CfProc { return @(Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" | Where-Object { $_.CommandLine -match 'tunnel' }) }
function Get-TunnelUrl {
  if (-not (Test-Path $errLog)) { return '' }
  $m = Select-String -Path $errLog -Pattern $PUBLIC_RE -AllMatches | Select-Object -Last 1
  if ($m) { return $m.Matches[0].Value }
  return ''
}
function Refresh-Poster {
  Log ('refresh poster for ' + (Get-Content $urlFile -ErrorAction SilentlyContinue))
  & powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File $refresh 2>&1 | Out-Null
}
function Stop-Tunnel {
  Get-CfProc | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
}
function Start-Tunnel {
  Stop-Tunnel
  Remove-Item $outLog, $errLog -Force -ErrorAction SilentlyContinue
  Start-Process -FilePath $cf -ArgumentList 'tunnel','--no-autoupdate','--url',$LOCAL_URL -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  $newUrl = ''
  for ($i = 0; $i -lt 40; $i++) { Start-Sleep -Milliseconds 750; $newUrl = Get-TunnelUrl; if ($newUrl) { break } }
  if (-not $newUrl) { Log 'tunnel start failed (no url in 30s; will retry in 5 min)'; return '' }
  Set-Content -Path $urlFile -Value $newUrl -Encoding ASCII
  Log ('tunnel up: ' + $newUrl)
  $ok = $false
  for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Seconds 1; if (Test-Health $newUrl) { $ok = $true; break } }
  if ($ok) { Log 'public health ok' } else { Log 'public health FAILED' }
  Refresh-Poster
  return $newUrl
}

Log ('supervisor v4.1 started, local=' + (Test-Health $LOCAL_URL))
$fails = 0
while ($true) {
  if (-not (Test-Health $LOCAL_URL)) { Log 'local service down'; Start-Sleep -Seconds 30; continue }
  if (-not (Get-CfProc)) {
    $fails = 0
    $r = Start-Tunnel
    if (-not $r) { Start-Sleep -Seconds 300; continue }
    Start-Sleep -Seconds 10
    continue
  }
  $url = Get-TunnelUrl
  if (-not $url) { Log 'tunnel alive but no url -> restart'; Stop-Tunnel; Start-Sleep -Seconds 5; continue }
  $saved = ''
  if (Test-Path $urlFile) { $saved = (Get-Content $urlFile -Raw).Trim() }
  if ($saved -ne $url) { Set-Content -Path $urlFile -Value $url -Encoding ASCII; Log ('url file updated: ' + $url); Refresh-Poster }
  if (Test-Health $url) { $fails = 0 } else {
    $fails++
    Log ('public health fail x' + $fails + ' ' + $url)
    if ($fails -ge 3) { Log 'restarting tunnel'; Stop-Tunnel; $fails = 0 }
  }
  Start-Sleep -Seconds 20
}