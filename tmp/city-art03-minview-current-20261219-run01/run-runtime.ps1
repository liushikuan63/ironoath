$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$runtimeDir = Join-Path $PSScriptRoot 'runtime'
if (Test-Path -LiteralPath (Join-Path $runtimeDir 'report.actual.json')) { throw 'Refusing to overwrite existing runtime report' }
New-Item -ItemType Directory -Path $runtimeDir | Out-Null
Set-Location -LiteralPath $repoRoot
$node = 'D:\Java\nodejs\node20.13.0\node.exe'
$env:CITYART02_SOURCE_ROOT = Join-Path $repoRoot 'tmp/city-art02-multilayout-overlap-20261217/source-worktree-run06'
$env:CITYART02_WEB_ROOT = Join-Path $env:CITYART02_SOURCE_ROOT 'client/build/web-mobile'
$env:CITYART02_FIXTURE_PATH = Join-Path $repoRoot 'tmp/city-art02-layouts-20261215-run02/north.actual.json'
$env:CITYART02_OUT = $runtimeDir
$scriptPath = Join-Path $PSScriptRoot 'verify-five-types-default-960x360.mjs'
Set-Content -LiteralPath (Join-Path $runtimeDir 'command.txt') -Value "$node $scriptPath" -Encoding utf8
& $node --version | Set-Content -LiteralPath (Join-Path $runtimeDir 'node-version.txt') -Encoding utf8
(Get-FileHash -LiteralPath $env:CITYART02_FIXTURE_PATH -Algorithm SHA256).Hash | Set-Content -LiteralPath (Join-Path $runtimeDir 'fixture-sha256.txt') -Encoding ascii
& $node $scriptPath *> (Join-Path $runtimeDir 'verifier.stdout.log')
$runnerExitCode = $LASTEXITCODE
Set-Content -LiteralPath (Join-Path $runtimeDir 'exit-code.txt') -Value $runnerExitCode -Encoding ascii
exit $runnerExitCode
