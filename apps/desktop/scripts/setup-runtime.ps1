# Opens VoxSub directly on Settings -> Runtime setup.
# Nothing is downloaded until you review the listed URLs and paths in the app
# and tick the confirmation checkbox.
#
# Packaged:  powershell -ExecutionPolicy Bypass -File "<install>\resources\scripts\setup-runtime.ps1"
# Repo:      powershell -ExecutionPolicy Bypass -File "apps\desktop\scripts\setup-runtime.ps1"

param(
    [string]$AppPath = ''
)

$ErrorActionPreference = 'Stop'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:VOXSUB_OPEN_SETUP = '1'

$appDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

if (-not $AppPath) {
    # Installed layout: <install>\VoxSub.exe
    $installed = Join-Path $appDir '..\..\VoxSub.exe'
    if (Test-Path -LiteralPath $installed) {
        $AppPath = (Resolve-Path -LiteralPath $installed).Path
    }
    # Packaged layout on some electron-builder targets: <install>\VoxSubApp.exe
    if (-not $AppPath) {
        $installedApp = Join-Path $appDir '..\..\VoxSubApp.exe'
        if (Test-Path -LiteralPath $installedApp) { $AppPath = (Resolve-Path -LiteralPath $installedApp).Path }
    }
    # Development checkout: use the local Electron runtime against apps\desktop.
    if (-not $AppPath) {
        $devElectron = Join-Path $PSScriptRoot '..\node_modules\electron\dist\electron.exe'
        if (Test-Path -LiteralPath $devElectron) { $AppPath = (Resolve-Path -LiteralPath $devElectron).Path }
    }
}

if (-not $AppPath -or -not (Test-Path -LiteralPath $AppPath)) {
    Write-Error '找不到 VoxSub.exe。请用 -AppPath 指定程序路径，或直接打开 VoxSub → 设置 → 运行环境。'
    exit 1
}

if ($AppPath -match '(?i)electron\.exe$') {
    Start-Process -FilePath $AppPath -ArgumentList @('.', '--no-sandbox') -WorkingDirectory $appDir | Out-Null
} else {
    Start-Process -FilePath $AppPath -ArgumentList @('--no-sandbox') | Out-Null
}

Write-Host 'VoxSub 已打开：设置 → 运行环境。'
Write-Host '在界面中核对下载地址与保存位置并勾选确认后，才会开始下载。'
