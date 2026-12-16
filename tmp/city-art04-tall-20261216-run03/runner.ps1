$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$env:CITYART02_SOURCE_ROOT = Join-Path $repo 'tmp/city-art04-hud-20261216-run01/source-worktree'
$env:CITYART02_WEB_ROOT = Join-Path $env:CITYART02_SOURCE_ROOT 'client/build/web-mobile'
$env:CITYART02_OUT = Join-Path $PSScriptRoot 'runtime'
$env:CITYART02_FIXTURE_PATH = Join-Path $repo 'tmp/city-art02-layouts-20261215-run02/north.actual.json'
if (Test-Path -LiteralPath $env:CITYART02_OUT) { throw 'Refusing to overwrite runtime evidence.' }
New-Item -ItemType Directory -Path $env:CITYART02_OUT | Out-Null
node --version | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'node-version.txt') -Encoding ascii
node (Join-Path $PSScriptRoot 'verify-tall.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $PSScriptRoot 'runner.log')
$nodeExit = $LASTEXITCODE
$nodeExit | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'node-exit-code.txt') -Encoding ascii
exit $nodeExit
