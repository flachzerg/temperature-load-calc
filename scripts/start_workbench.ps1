<#
.SYNOPSIS
One-click Windows launcher for the Cabin Thermal-Load Workbench.

.DESCRIPTION
Switches to the repository root, builds the frontend automatically if dist/
is missing, picks an available loopback port (avoiding Windows excluded port
ranges such as 8765 under Hyper-V/WSL2), starts the local server, and opens
the default browser.
#>
param(
    [int]$Port = 18765,
    [switch]$NoBrowser,
    [switch]$RebuildFrontend,
    [string[]]$PluginModule = @()
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

$DistIndex = Join-Path $RepoRoot "temperature_load\web\dist\index.html"
if ($RebuildFrontend -or -not (Test-Path $DistIndex)) {
    Write-Host "[workbench] Building frontend bundle..." -ForegroundColor Cyan
    pnpm --dir (Join-Path $RepoRoot "frontend") run build
    if ($LASTEXITCODE -ne 0) {
        throw "Frontend build failed with exit code $LASTEXITCODE."
    }
}

$ServerArgs = @("-m", "temperature_load", "serve", "--port", "$Port")
if ($NoBrowser) {
    $ServerArgs += "--no-browser"
}
foreach ($Module in $PluginModule) {
    if ($Module) {
        $ServerArgs += @("--plugin-module", $Module)
    }
}

$VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
Write-Host "[workbench] Starting Cabin Thermal-Load Workbench (Ctrl+C to stop)..." -ForegroundColor Green
if (Test-Path $VenvPython) {
    & $VenvPython @ServerArgs
} else {
    & uv run --no-sync python @ServerArgs
}
exit $LASTEXITCODE
