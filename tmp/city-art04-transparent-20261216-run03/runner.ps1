$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $repo
$env:CITYART02_SOURCE_ROOT = Join-Path $repo 'tmp/city-art03-1440x900-20261214-run01-build/source-worktree'
$env:CITYART02_WEB_ROOT = Join-Path $env:CITYART02_SOURCE_ROOT 'client/build/web-mobile'
$env:CITYART02_OUT = Join-Path $PSScriptRoot 'north'
$env:CITYART02_FIXTURE_PATH = Join-Path $repo 'tmp/city-art02-layouts-20261215-run02/north.actual.json'
New-Item -ItemType Directory -Path $env:CITYART02_OUT -ErrorAction Stop | Out-Null
$asset = Join-Path $repo 'client/assets/resources/ui/generated/buildings/building-main-city-v1.png'
Add-Type -AssemblyName System.Drawing
$bitmap = [System.Drawing.Bitmap]::FromFile($asset)
$alpha = $bitmap.GetPixel(120,80).A
$width = $bitmap.Width; $height = $bitmap.Height; $bitmap.Dispose()
if ($width -ne 512 -or $height -ne 512 -or $alpha -ne 0) { throw "sprite alpha sample changed: size=$width x $height alpha=$alpha" }
$sample = [pscustomobject]@{ assetPath='client/assets/resources/ui/generated/buildings/building-main-city-v1.png'; assetSha256=(Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant(); width=$width; height=$height; x=120; y=80; alpha=$alpha }
$sample | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $env:CITYART02_OUT 'sprite-transparent-pixel.actual.json') -Encoding utf8
node --version | Set-Content -LiteralPath (Join-Path $env:CITYART02_OUT 'node-version.txt') -Encoding ascii
node (Join-Path $PSScriptRoot 'verify-transparent.mjs') 2>&1 | Tee-Object -FilePath (Join-Path $env:CITYART02_OUT 'runner.log')
$nodeExit = $LASTEXITCODE
$nodeExit | Set-Content -LiteralPath (Join-Path $env:CITYART02_OUT 'node-exit-code.txt') -Encoding ascii
exit $nodeExit
