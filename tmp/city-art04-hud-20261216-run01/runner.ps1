$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$source = Join-Path $repo 'tmp/city-art04-hud-20261216-run01/source-worktree'
$env:CITYART02_SOURCE_ROOT = $source
$env:CITYART02_WEB_ROOT = Join-Path $source 'client/build/web-mobile'
$env:CITYART02_OUT = Join-Path $repo 'tmp/city-art04-hud-20261216-run01/runtime'
$env:CITYART02_FIXTURE_PATH = Join-Path $repo 'tmp/city-art02-layouts-20261215-run02/north.actual.json'
if (Test-Path -LiteralPath (Join-Path $env:CITYART02_OUT 'report.actual.json')) { throw 'Refusing to overwrite runtime evidence.' }
node --version | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'node-version.txt') -Encoding ascii
node 'tmp/city-art04-hud-20261216-run01/verify-hud-hit.mjs' 2>&1 | Tee-Object -FilePath (Join-Path $PSScriptRoot 'runtime.log')
$nodeExit = $LASTEXITCODE
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'runtime.exit-code.txt'), ($nodeExit.ToString() + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
exit $nodeExit