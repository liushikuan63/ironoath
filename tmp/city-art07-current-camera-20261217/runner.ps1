param([Parameter(Mandatory=$true)][ValidateSet('run01','run02','run03','run04','run05','run06')][string]$RunDirectory,[Parameter(Mandatory=$true)][ValidateSet(360,600)][int]$Height)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$run = Join-Path $PSScriptRoot $RunDirectory
if ((Get-ChildItem -LiteralPath $run -Force).Count -ne 0) { throw 'Refusing to overwrite existing runtime evidence.' }
$env:CITY_ART07_OUT = Join-Path (Join-Path $PSScriptRoot $RunDirectory) 'runtime'
$env:CITY_ART07_WIDTH = '960'
$env:CITY_ART07_HEIGHT = [string]$Height
& 'D:\Java\nodejs\node20.13.0\node.exe' --version | Set-Content -LiteralPath (Join-Path $run 'node-version.txt') -Encoding ascii
& 'D:\Java\nodejs\node20.13.0\node.exe' (Join-Path $PSScriptRoot 'verify-current-camera.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $run 'runner.log')
$nodeExit = $LASTEXITCODE
$nodeExit | Set-Content -LiteralPath (Join-Path $run 'node-exit-code.txt') -Encoding ascii
exit $nodeExit
