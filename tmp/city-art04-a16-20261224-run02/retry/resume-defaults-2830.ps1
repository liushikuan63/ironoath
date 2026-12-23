#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Candidate,
    [string]$Writer = '01a28c8e-1796-7300-89a6-0ca63c8d9426',
    [string]$DevelopmentHead,
    [switch]$DryRun
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = (Get-Location).ProviderPath
$release = 'D:\tmp\ironoath-release-20261205'
if ($repo -ne $release) { throw "Run from $release" }
$root = (Get-Item -LiteralPath $Candidate).FullName
if ((Split-Path $root) -ne $PSScriptRoot -or (Split-Path $root -Leaf) -cnotmatch '^c[0-9]+$' -or
    (Get-Item -LiteralPath $root).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
    throw "Expected a candidate directory immediately under $PSScriptRoot"
}
$source = Join-Path $PSScriptRoot 'build-a16'
$web = Join-Path $source 'client/build/web-mobile'
$baseline = Join-Path $repo 'tmp/city-art04-a16-20261223-run02'
$isolatedHead = '37015cd8bb06da1cdd3454f90cc987f57afff97d'
$node = 'D:\Java\nodejs\node20.13.0\node.exe'
$sourcePaths = [ordered]@{
    CITY_ANCHOR_SHA = 'game/city/CitySceneAnchors.ts'
    CITY_VIEW_SHA = 'scene/CityPanelView.ts'
    CITY_GUIDE_SHA = 'scene/GuideView.ts'
    CITY_BOOTSTRAP_SHA = 'scene/GameBootstrap.ts'
    CITY_LAYOUT_SHA = 'game/ui/GuideLayout.ts'
    CITY_CATALOG_SHA = 'scene/ArtCatalog.ts'
    CITY_PANEL_SHA = 'game/city/CityPanel.ts'
    CITY_ART_SHA = 'game/art/ArtFamilies.ts'
}
$artifactPaths = @('index.html', 'application.js', 'assets/main/index.js', 'assets/main/config.json',
    'assets/resources/config.json', 'assets/internal/config.json')
$runners = @{ art = 'a16-opaque136.mjs'; wing = 'a16-wing137.mjs' }
$runnerHashes = @{
    art = '0fbc8b610dc793e4c931e3444da1f33324cf6e4130e3bb131c51bc44dd2b0cdc'
    wing = 'd9bcf2d416b80721db96e55013e0943dc20c6c3a07a1aad26cf7835aea979f67'
}
$layouts = @(
    @{ Name='starter'; Runner='art'; Clicks=15; Positive=7; Screens=3
       Fixture='tmp/city-art02-new-account-20261214-run06/new-account-http-fixture.actual.json'
       Hash='f31f9b08ddc4ebf8d5af145ef8bfc8ec033bc88f0bb769a8bf6e20205196c77e' }
    @{ Name='north'; Runner='art'; Clicks=74; Positive=50; Screens=8
       Fixture='tmp/city-art02-layouts-20261215-run02/north.actual.json'
       Hash='f02e325c83616d248d755d6dd4ab8ae82aafe913c1ce49245a71687b108b24f2' }
    @{ Name='south'; Runner='wing'; Clicks=40; Positive=32; Screens=9
       Fixture='tmp/city-art02-layouts-20261215-run02/south.actual.json'
       Hash='8bbffb93668003c675f0e25b57492cd5e6ee74301371b65a9274f990986ac4ae' }
    @{ Name='mixed'; Runner='wing'; Clicks=40; Positive=32; Screens=9
       Fixture='tmp/city-art02-layouts-20261215-run02/mixed.actual.json'
       Hash='5e1ce807342632b85092ac1a1784bfac8e2f6ffe2e0201aadf684097e3560fad' }
)
function Get-GitValue([string]$Directory, [string[]]$Arguments) {
    $result = & git --no-optional-locks -C $Directory @Arguments
    if ($LASTEXITCODE -ne 0) { throw "git $Arguments failed in $Directory" }
    return $result
}
function Assert-Owner {
    $queue = Get-Content -LiteralPath (Join-Path $repo '.qoder-work-queue.md') -TotalCount 2 -Encoding utf8
    $branch = Get-GitValue $repo @('branch','--show-current')
    if ($queue[0] -notmatch '^\[CURRENT #' -or $queue[1] -notmatch '^唯一writer\s+([\da-f-]{36})，([^。]+)。' -or
        $Matches[1] -ne $Writer -or $Matches[2] -ne $branch) { throw 'Current queue writer or branch mismatch' }
    if ((Get-GitValue $repo @('rev-parse','HEAD')) -ne $DevelopmentHead) { throw 'Development HEAD mismatch' }
    if ((Get-GitValue $source @('rev-parse','HEAD')) -ne $isolatedHead) { throw 'Isolated build HEAD mismatch' }
}
function Assert-Hash([string]$File, [string]$Expected) {
    if ($Expected -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Expected) {
        throw "SHA256 mismatch: $File"
    }
}
function Read-Manifest([string]$Name, [int]$Count) {
    $rows = Get-Content -LiteralPath (Join-Path $root $Name) -Raw -Encoding utf8 | ConvertFrom-Json
    if ($rows.Count -ne $Count) { throw "Expected $Count rows in $Name" }
    $map = @{}
    foreach ($row in $rows) { $map.Add($row.Path, $row.Hash.ToLowerInvariant()) }
    return $map
}
if (!$DevelopmentHead) { $DevelopmentHead = Get-GitValue $repo @('rev-parse','HEAD') }
Assert-Owner
if (!(Test-Path -LiteralPath $node -PathType Leaf)) { throw "Missing $node" }
$wrapperExit = (Get-Content -LiteralPath "$root/wrapper.exit" -Raw).Trim()
$wrapper = Get-Content -LiteralPath "$root/wrapper.log" -Raw -Encoding utf8
$creator = Get-Content -LiteralPath "$root/creator.log" -Raw -Encoding utf8
if ($wrapperExit -ne '0' -or $wrapper -match '\[FAIL\]' -or $wrapper -notmatch 'debug: false / showFPS: false' -or
    $wrapper -notmatch 'client/build/web-mobile.+missing or invalid = 0\b' -or $wrapper -notmatch 'CocosCreator 退出码=(0|36)\b') {
    throw 'Bad build wrapper receipt'
}
$cocosExit = $Matches[1]
if (!$creator.Contains("project: $source\client") -or !$creator.Contains('Build with Cocos Creator 3.8.7') -or
    !$creator.Contains('build Task (web-mobile) Finished') -or $creator -match 'missing or invalid' -or
    (Get-Content -LiteralPath "$web/application.js" -Raw) -match 'this\.showFPS = true') {
    throw 'Bad Cocos release build receipt'
}
$inputs = Read-Manifest 'inputs.json' 8
$bundle = Read-Manifest 'bundle.json' 6
$environment = @{
    CITYART02_SOURCE_ROOT = $source
    CITYART02_WEB_ROOT = $web
    CITY_WRAPPER_EXIT = $wrapperExit
    CITY_COCOS_EXIT = $cocosExit
    GIT_OPTIONAL_LOCKS = '0'
}
$bound = @{}
foreach ($variable in $sourcePaths.Keys) {
    $relative = 'client/assets/scripts/' + $sourcePaths[$variable]
    $isolated = Join-Path $source $relative
    $environment[$variable] = $inputs[$isolated]
    $bound[$isolated] = $inputs[$isolated]
    $bound[(Join-Path $repo $relative)] = $inputs[$isolated]
}
foreach ($path in $artifactPaths) { $bound[(Join-Path $web $path)] = $bundle[$path] }
foreach ($kind in $runners.Keys) { $bound[(Join-Path $baseline $runners[$kind])] = $runnerHashes[$kind] }
foreach ($layout in $layouts) { $bound[(Join-Path $repo $layout.Fixture)] = $layout.Hash }
foreach ($name in 'inputs.json','bundle.json','wrapper.log','wrapper.exit','creator.log') {
    $path = Join-Path $root $name
    $bound[$path] = (Get-FileHash -LiteralPath $path).Hash
}
function Assert-Inputs {
    Assert-Owner
    foreach ($line in (Get-GitValue $source @('status','--porcelain'))) {
        if ($line -notmatch '^ M client/assets/scripts/(.+)$' -or $Matches[1] -cnotin $sourcePaths.Values) {
            throw "Unexpected isolated build change: $line"
        }
    }
    foreach ($file in $bound.Keys) { Assert-Hash $file $bound[$file] }
}
$retryName = 'retry-' + [datetime]::UtcNow.ToString('yyyyMMdd-HHmmssfff')
$cases = foreach ($height in 360,540,600) {
    foreach ($layout in $layouts) {
        if ($height -ne 600 -or $layout.Name -eq 'starter') { continue }
        $directory = Join-Path $root "$retryName/$height-$($layout.Name)-$($layout.Runner)"
        foreach ($target in $directory,"$directory.log","$directory.exit","$directory.txt") {
            if (Test-Path -LiteralPath $target) { throw "Existing evidence: $target" }
        }
        [pscustomobject]@{ Height=$height; Layout=$layout; Directory=$directory }
    }
}
Assert-Inputs
Write-Output "Verified candidate=$root writer=$Writer development=$DevelopmentHead isolated=$isolatedHead"
Write-Output "inputs=8 bundle=6 wrapper=$wrapperExit cocos=$cocosExit runners=2 fixtures=4 cases=$($cases.Count)"
if ($DryRun) { Write-Output 'DryRun: preflight only, 0 browser cases executed'; return }

function Invoke-Capture($Case) {
    $layout = $Case.Layout
    $folder = $Case.Directory
    $start = [Diagnostics.ProcessStartInfo]::new($node)
    $start.WorkingDirectory = $repo
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    $start.StandardErrorEncoding = [Text.Encoding]::UTF8
    $start.ArgumentList.Add((Join-Path $baseline $runners[$layout.Runner]))
    foreach ($key in $environment.Keys) { $start.Environment[$key] = $environment[$key] }
    $start.Environment['CITYART02_FIXTURE_PATH'] = Join-Path $repo $layout.Fixture
    $start.Environment['CITYART02_OUT'] = $folder
    $start.Environment['CITY_H'] = [string]$Case.Height
    # Reserve each case before starting Node. Preserve partial evidence on failure.
    $log = [IO.File]::Open("$folder.log", 'CreateNew', 'Write', 'Read')
    try {
        $child = [Diagnostics.Process]::Start($start)
        try {
            $output = $child.StandardOutput.ReadToEndAsync()
            $errors = $child.StandardError.ReadToEndAsync()
            $child.WaitForExit()
            $exitCode = $child.ExitCode
            $stdout = $output.GetAwaiter().GetResult()
            $stderr = $errors.GetAwaiter().GetResult()
            if ($exitCode -ne 0) { $stdout += $stderr }
            $bytes = [Text.Encoding]::UTF8.GetBytes($stdout)
            $log.Write($bytes, 0, $bytes.Length)
            [IO.File]::WriteAllText("$folder.exit", [string]$exitCode)
            if ($exitCode -ne 0) { throw "Node exited $exitCode, see $folder.log" }
            if ($stderr) { Write-Warning $stderr }
        } finally { $child.Dispose() }
    } finally { $log.Dispose() }
}
function Assert-Capture($Case) {
    $layout = $Case.Layout
    $folder = $Case.Directory
    $zoom = if ($Case.Height -eq 360) { 0.6 } else { 0.95 }
    $report = Get-Content -Raw -LiteralPath "$folder/report.actual.json" | ConvertFrom-Json
    $clicks = Get-Content -Raw -LiteralPath "$folder/clicks.json" | ConvertFrom-Json
    $images = @(Get-ChildItem -LiteralPath $folder -File -Filter '*.png')
    if ($report.exit -ne 0 -or $report.sourceAudit.currentSourceHead -ne $DevelopmentHead -or
        $report.sourceAudit.isolatedBuildHead -ne $isolatedHead -or $report.sourceAudit.fixtureSha256 -ne $layout.Hash -or
        $report.sourceAudit.runnerSha256 -ne $runnerHashes[$layout.Runner] -or $report.viewport.width -ne 960 -or
        $report.viewport.height -ne $Case.Height -or $report.state.zoom -ne $zoom -or $images.Count -ne $layout.Screens -or
        $clicks.Count -ne $layout.Clicks -or @($clicks | Where-Object { $_.ok -ne $true }).Count -or
        @($clicks | Where-Object { $null -ne $_.expected }).Count -ne $layout.Positive) {
        throw "Evidence mismatch: $folder"
    }
    Assert-Hash "$folder/city.png" $report.screenshot.sha256
    Write-Output "PASS $folder clicks=$($clicks.Count) images=$($images.Count)"
}
if ($cases.Count -ne 3) {throw 'incomplete retry set'}
$retry = New-Item -Path (Join-Path $root $retryName) -ItemType Directory -ErrorAction Stop
Write-Output "Capture directory: $retry"
$bundlePath = Join-Path $root 'bundle.json'
$retryBundle = Join-Path $retry.FullName 'bundle.json'
Copy-Item -LiteralPath $bundlePath -Destination $retryBundle
$bound[$retryBundle] = $bound[$bundlePath]
Assert-Inputs
foreach ($case in $cases) {
    Invoke-Capture $case
    Assert-Capture $case
    Assert-Inputs
}
Write-Output 'PASS 12 cases, 507 clicks (363 positive, 144 negative), 87 screenshots, local fixtures only'
