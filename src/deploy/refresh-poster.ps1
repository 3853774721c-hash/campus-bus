# refresh-poster.ps1 - regenerate QR code -> poster PNG -> poster PDF after public URL changes
$ErrorActionPreference = 'SilentlyContinue'
$py   = 'C:\Users\USER\AppData\Local\Programs\Python\Python312\python.exe'
$node = 'C:\Users\USER\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$docs = 'D:\campus-bus\campus-bus\docs'
$ts = Get-Date -Format 'HH:mm:ss'
if ((Test-Path $py) -and (Test-Path (Join-Path $docs 'tools\make-qr-public.py'))) {
  $o = & $py (Join-Path $docs 'tools\make-qr-public.py') 2>&1
  Write-Host "[$ts] qr: $o"
}
if ((Test-Path $node) -and (Test-Path (Join-Path $docs 'tools\make-poster-simple.cjs'))) {
  $o = & $node (Join-Path $docs 'tools\make-poster-simple.cjs') 2>&1
  Write-Host "[$ts] poster: $o"
}
if ((Test-Path $py) -and (Test-Path (Join-Path $docs 'tools\make-poster-pdf.py'))) {
  $o = & $py (Join-Path $docs 'tools\make-poster-pdf.py') 2>&1
  Write-Host "[$ts] pdf: $o"
}