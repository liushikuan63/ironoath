$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$source = Join-Path $PSScriptRoot 'source-worktree-run04'
$env:CITYART02_SOURCE_ROOT = $source
$env:CITYART02_WEB_ROOT = Join-Path $source 'client/build/web-mobile'
$env:CITYART02_OUT = Join-Path $PSScriptRoot 'runtime-run05'
$env:CITYART02_FIXTURE_PATH = Join-Path $repo 'tmp/city-art02-layouts-20261215-run02/north.actual.json'
if (Test-Path -LiteralPath (Join-Path $env:CITYART02_OUT 'report.actual.json')) { throw 'Refusing to overwrite runtime evidence.' }
New-Item -ItemType Directory -Path $env:CITYART02_OUT -Force | Out-Null
& 'D:/Java/nodejs/node20.13.0/node.exe' (Join-Path $PSScriptRoot 'verify-gate.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $PSScriptRoot 'runtime-run05.log')
$nodeExit = $LASTEXITCODE
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'runtime-run05.exit-code.txt'), ($nodeExit.ToString() + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
exit $nodeExit
