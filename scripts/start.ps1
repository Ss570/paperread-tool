# Windows (PowerShell): build and serve the frontend at http://127.0.0.1:8000.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Push-Location (Join-Path $Root "frontend")
try {
    if (-not (Test-Path node_modules)) {
        npm.cmd ci
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}
$DataDir = if ($env:PAPERREAD_DATA) { $env:PAPERREAD_DATA } else { Join-Path $Root "data" }
uv run --locked --project (Join-Path $Root "backend") paperread serve --data-dir $DataDir @args
exit $LASTEXITCODE
