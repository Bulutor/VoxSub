Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path 'node_modules\electron\dist\electron.exe')) {
  $env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
  npm install --no-audit --no-fund
}
if (-not (Test-Path 'dist\index.html')) {
  npm run build
}
& '.\node_modules\.bin\electron.cmd' . --no-sandbox
