$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$env:CITYART02_SOURCE_ROOT = Join-Path $repo 'tmp/city-art03-1440x900-20261214-run01-build/source-worktree'
$env:CITYART02_WEB_ROOT = Join-Path $env:CITYART02_SOURCE_ROOT 'client/build/web-mobile'
$env:CITYART02_OUT = Join-Path $PSScriptRoot 'north'
$env:CITYART02_FIXTURE_PATH = Join-Path $repo 'tmp/city-art04-wall-overlap-20261216-run04/wall-overlap-http-fixture.actual.json'
New-Item -ItemType Directory -Path $env:CITYART02_OUT -ErrorAction Stop | Out-Null
node --version | Set-Content -LiteralPath (Join-Path $env:CITYART02_OUT 'node-version.txt') -Encoding ascii
node (Join-Path $PSScriptRoot 'verify-wall-overlap.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $env:CITYART02_OUT 'runner.log')
$nodeExit = $LASTEXITCODE
$nodeExit | Set-Content -LiteralPath (Join-Path $env:CITYART02_OUT 'node-exit-code.txt') -Encoding ascii
exit $nodeExit
