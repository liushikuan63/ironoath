$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$source = Join-Path $repo 'tmp/city-art03-1440x900-20261214-run01-build/source-worktree'
$env:CITYART02_SOURCE_ROOT = $source
$env:CITYART02_WEB_ROOT = Join-Path $source 'client/build/web-mobile'
$env:CITYART02_OUT = Join-Path $repo 'tmp/city-art02-layouts-20261215-run08/north'
$env:CITYART02_FIXTURE_PATH = Join-Path $repo 'tmp/city-art02-layouts-20261215-run02/north.actual.json'
$report = Join-Path $env:CITYART02_OUT 'report.actual.json'
$screenshot = Join-Path $env:CITYART02_OUT 'city-art04-edge-hit-1440x900.png'
if ((Test-Path $report) -or (Test-Path $screenshot) -or (Test-Path (Join-Path $env:CITYART02_OUT 'failure-state.png'))) { throw 'Refusing to overwrite run08 artifacts.' }
node --version | Set-Content -LiteralPath (Join-Path $env:CITYART02_OUT 'node-version.txt') -Encoding ascii
node 'tmp/city-art02-layouts-20261215-run08/verify-city-art04-edge-hit.mjs' 2>&1 | Tee-Object -FilePath (Join-Path $env:CITYART02_OUT 'runner.log')
$nodeExit = $LASTEXITCODE
[IO.File]::WriteAllText((Join-Path $env:CITYART02_OUT 'node-exit-code.txt'), ($nodeExit.ToString() + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
exit $nodeExit
