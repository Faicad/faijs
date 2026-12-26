<#
.SYNOPSIS
  Publish @faicad/faijs and @faicad/faijs-all (lockstep version) safely to npm.

.DESCRIPTION
  D8 / P3-4 publish safety contract (2026-12-23 plan):
    1. `-SkipCI` on a real publish skips the local CI gate by explicit user request (warns,
       does not throw).
       Full CI runs via `node scripts/ci.mjs --profile=publish` (collect-failures static
       gates + clean topological build + dist/font/asset guards + tests with external
       watchdog & stderr zero tolerance + L4 pack-smoke).
    2. Every tarball passes `Assert-Tarball`: deny patterns (incl `.faijs`), `package.json`,
       `LICENSE`, core font `dist/assets/fonts/OpenSans-Regular.ttf`, every non-wildcard
       `exports`/`main`/`types`/`bin` target, and umbrella bundled/CLI entry points.
    3. Real publish NEVER goes straight to `latest`:
         - each package version is immutable on npm, so an already-published exact version
           is never overwritten (idempotent resume): we simply ensure `next` points at it;
         - new versions are published with `--tag next`;
         - then `scripts/publish-registry-verify.mjs` installs BOTH exact published versions
           from the registry into an isolated temp consumer and runs the SAME consumer smoke
           contract as L4 (BREP/STEP/default-font text/umbrella/CLI);
         - ONLY after registry smoke passes are BOTH packages promoted to `latest` via
           `npm dist-tag add`, and promotion is verified on the registry (non-zero exit on
           failure — never warn-only).
    4. Git release commit + annotated tag `v<Version>` and publish record are produced ONLY
       after `latest` promotion succeeds. Tag/commit stay local until explicitly pushed.

  Recovery runbook (partial publish / partial promotion):
    - Core on `next` at $Version, umbrella failed before publish:
        Re-run `publish-all.ps1` (core version already on registry is skipped from upload and
        kept at `next`; umbrella uploads to `next`; registry verify then promotes both).
    - Registry smoke failed:
        `latest` is NOT promoted. Fix forward with a NEW patch version via `npm run set-version`
        (npm versions are immutable; never try to unpublish-and-reuse a version). Core/umbrella
        remain available on `next` at the failed version for inspection.
    - Partial `dist-tag` promotion network failure:
        Both published tarballs are immutable on `next`. Run:
        `node scripts/publish-registry-verify.mjs --version=<Version>` to re-verify and
        idempotently converge `latest` on both packages.

.PARAMETER DryRun
  Run lockstep + (unless -SkipCI) full CI + clean build + tarball assertions; publish nothing.

.PARAMETER Tag
  Retained for CLI compatibility. Initial staging tag for real publish is always `next`
  (direct-to-latest publishing is intentionally not supported); promoted tag is `latest`.

.PARAMETER SkipCI
  Skip the local CI gate. On a real publish this warns only (explicit user request).

.PARAMETER SkipBuild
  Skip clean root build (only when caller just ran a clean build).

.EXAMPLE
  .\scripts\publish-all.ps1 -DryRun -SkipCI   # fast local dry-run validation (never publishes)
  .\scripts\publish-all.ps1 -SkipCI           # real release, skipping the local CI gate on request
#>

param(
  [switch]$DryRun,
  [string]$Tag = 'next',
  [switch]$SkipCI,
  [switch]$SkipBuild,
  [switch]$Provenance,
  [string]$Otp,
  [int]$From = 1
)

$ErrorActionPreference = 'Stop'

# Skip-CI guard: -SkipCI on a real publish is allowed by explicit user request, warn only.
if ($SkipCI -and -not $DryRun) {
  Write-Warning "-SkipCI on a real publish: skipping the local CI gate (publish profile) by explicit request."
}
if (-not $DryRun -and $Tag -ne 'next' -and $Tag -ne 'latest') {
  Write-Warning "Initial staging tag is fixed to 'next' for real publish (D8); ignoring -Tag '$Tag'. 'latest' is only set after registry smoke verification."
}

if ($env:NPM_CLI_NODE -and $env:NPM_CLI_PATH) {
  $npm = { & $env:NPM_CLI_NODE $env:NPM_CLI_PATH @args }
} elseif ($IsWindows -or $env:OS -eq 'Windows_NT') {
  $npmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $npmCmd) { $npmCmd = Get-Command npm -ErrorAction SilentlyContinue }
  if (-not $npmCmd) { throw 'npm not found on PATH' }
  $npmExe = $npmCmd.Source
  $npm = { & $npmExe @args }
} else {
  $npm = { & npm @args }
}
$nodeExe = (Get-Command node -ErrorAction Stop).Source

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$NpmRegistry = 'https://registry.npmjs.org/'

function Run-Npm {
  param([string]$Dir, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Cmd)
  Push-Location $Dir
  try { & $npm @Cmd ; if ($LASTEXITCODE -ne 0) { throw "npm exit code $LASTEXITCODE" } }
  finally { Pop-Location }
}

$Packages = @(
  @{ Name = '@faicad/faijs';     Path = 'packages/core';     IsUmbrella = $false },
  @{ Name = '@faicad/faijs-all'; Path = 'packages/faijs-all'; IsUmbrella = $true }
)

# Step 1: family version lockstep (hard gate)
Write-Host "-> [1/6] checking family version lockstep ..." -ForegroundColor Cyan
& $nodeExe (Join-Path $PSScriptRoot 'check-lockstep.mjs')
if ($LASTEXITCODE -ne 0) { throw "lockstep check failed; aborting publish" }
& $nodeExe (Join-Path $PSScriptRoot 'check-kernel-version.mjs')
if ($LASTEXITCODE -ne 0) { throw "kernel version preflight failed; run npm ci" }
$Version = (Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json).config.faijsVersion
if (-not $Version) { throw 'root package.json config.faijsVersion is missing; run `node scripts/set-version.mjs <version>`' }
Write-Host "   OK [1/6] version lockstep passed: version = $Version" -ForegroundColor Green

# Step 2: full CI via unified runner (collect-failures, pack-smoke, publish checks)
if (-not $SkipCI) {
  Write-Host "-> [2/6] running full CI via scripts/ci.mjs --profile=publish ..." -ForegroundColor Cyan
  & $nodeExe (Join-Path $PSScriptRoot 'ci.mjs') '--profile=publish'
  if ($LASTEXITCODE -ne 0) { throw "CI failed (exit $LASTEXITCODE); aborting publish" }
  Write-Host "   OK [2/6] CI passed" -ForegroundColor Green
} else {
  Write-Host "-> [2/6] -DryRun -SkipCI: skipping CI for local dry-run only" -ForegroundColor Yellow
}

# Clean topological root build (cleans dist, copies font assets, builds umbrella last)
if (-not $SkipBuild) {
  Write-Host "-> [3/6] clean topological root build ..." -ForegroundColor Cyan
  Run-Npm $RepoRoot run build
}

# P3-5 hard gate: install LOCAL packed tarballs into an isolated consumer and run
# the shared consumer smoke contract BEFORE any real publish or dry-run packing.
Write-Host "-> [3.5/6] downstream tarball contract smoke ..." -ForegroundColor Cyan
& $nodeExe (Join-Path $PSScriptRoot 'test-downstream-smoke.mjs')
if ($LASTEXITCODE -ne 0) { throw "downstream smoke failed (exit $LASTEXITCODE); aborting publish" }
Write-Host "   OK [3.5/6] downstream tarball smoke passed" -ForegroundColor Green

# E2: tarball deny patterns + positive export/asset assertions
$DenyPatterns = @(
  '(^|/)src/', '(^|/)tests?/', '(^|/)__tests__/', '(^|/)out/',
  '(^|/)fixtures/', '(^|/)scripts/', 'out-', 'probe-', 'node_modules/',
  '\.test\.', '\.spec\.', '\.faijs$', '\.brp$', '\.step$', '\.log$'
)
function Collect-ExportTargetStrings {
  param($Val)
  $result = @()
  if ($Val -is [string]) { return @($Val) }
  if ($Val -is [System.Management.Automation.PSCustomObject]) {
    foreach ($prop in $Val.PSObject.Properties) { $result += Collect-ExportTargetStrings $prop.Value }
  }
  return $result
}
function Assert-Tarball {
  param([string]$JsonText, [string]$PkgName, [string]$PkgDir, [switch]$IsUmbrella)
  $m = [regex]::Match($JsonText, '\[.*\]|\{.*\}', [System.Text.RegularExpressions.RegexOptions]::Singleline)
  if (-not $m.Success) { throw "Cannot parse npm pack output as JSON: $JsonText" }
  $data = $m.Value | ConvertFrom-Json
  if ($data -is [System.Array]) {
    $data = $data[0]
  } elseif (-not ($data.PSObject.Properties.Name -contains 'files')) {
    # npm 12 emits `{ "<pkg-name>": { ... } }` when an explicit path arg is passed
    $firstProp = $data.PSObject.Properties | Select-Object -First 1
    if (-not $firstProp) { throw "[$PkgName] npm pack JSON contained no package entries" }
    $data = $firstProp.Value
  }
  $files = @($data.files | ForEach-Object { ([string]$_.path) -replace '^package/', '' -replace '^\./', '' })

  $bad = @()
  foreach ($f in $files) {
    foreach ($d in $DenyPatterns) { if ($f -match $d) { $bad += $f ; break } }
  }
  if ($bad.Count -gt 0) { throw "[$PkgName] tarball contains forbidden files (R-N2 leak/volume risk): $($bad -join ', ')" }
  if (-not ($files -contains 'package.json')) { throw "[$PkgName] tarball missing package.json" }
  if (-not ($files -contains 'LICENSE')) { throw "[$PkgName] tarball missing LICENSE" }

  $pj = Get-Content (Join-Path $PkgDir 'package.json') -Raw | ConvertFrom-Json
  $targets = @()
  if ($pj.exports) { $targets += Collect-ExportTargetStrings $pj.exports }
  if ($pj.main) { $targets += [string]$pj.main }
  if ($pj.types) { $targets += [string]$pj.types }
  if ($pj.bin) {
    foreach ($bprop in $pj.bin.PSObject.Properties) { $targets += [string]$bprop.Value }
  }
  $missing = @()
  foreach ($t in $targets) {
    if (-not $t -or $t.Contains('*')) { continue }
    $rel = $t -replace '^\./', ''
    if (-not ($files -contains $rel)) { $missing += $t }
  }
  if ($missing.Count -gt 0) { throw "[$PkgName] tarball missing declared exports/main/bin targets: $($missing -join ', ')" }

  if ($IsUmbrella) {
    foreach ($short in @('faijs-mesh','faijs-viewer','faijs-gears','faijs-fasteners','sheetmetal','cam')) {
      $rel = "dist-bundled/$short/index.js"
      if (-not ($files -contains $rel)) { throw "[$PkgName] umbrella tarball missing $rel" }
    }
    if (-not ($files -contains 'index.d.ts')) { throw "[$PkgName] umbrella tarball missing index.d.ts" }
  } else {
    $fontRel = 'dist/assets/fonts/OpenSans-Regular.ttf'
    if (-not ($files -contains $fontRel)) { throw "[$PkgName] tarball missing default font $fontRel" }
  }
  Write-Host "   OK [E2] tarball assertions passed ($($files.Count) files, $([math]::Round($data.unpackedSize/1024, 1)) KB)" -ForegroundColor Green
}

$record = [ordered]@{
  version     = $Version
  dryRun      = [bool]$DryRun
  publishedAt = (Get-Date -Format 'yyyy-MM-ddTHH:mm:sszzz')
  registry    = $NpmRegistry
  stagingTag  = 'next'
  promoteTag  = 'latest'
  packages    = @()
}

# Pre-check non-clean git tree for real publish (release commit only bundles known version files)
foreach ($p in $Packages) {
  $dir = Join-Path $RepoRoot $p.Path
  $isUmbrella = [bool]$p.IsUmbrella
  Write-Host "-> [3/6] pack & assert $($p.Name) ..." -ForegroundColor Cyan
  Push-Location $dir
  try {
    # Capture stdout ONLY (verbose npm logs go to stderr and would corrupt JSON).
    $packJson = & $npm pack --dry-run --json --ignore-scripts . | Out-String
    $packExit = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if ($packExit -ne 0) { throw "[$($p.Name)] npm pack failed (exit $packExit):`n$packJson" }
  Assert-Tarball $packJson $p.Name $dir -IsUmbrella:$isUmbrella

  if (-not $DryRun) {
    # Check if immutable version already exists on registry (idempotent resume).
    Push-Location $RepoRoot
    try {
      $existingOut = & $npm view "$($p.Name)@$Version" version --registry $NpmRegistry --json 2>$null | Out-String
      $viewExit = $LASTEXITCODE
    } finally {
      Pop-Location
    }
    $alreadyPublished = ($viewExit -eq 0 -and $existingOut -match [regex]::Escape($Version))
    if ($alreadyPublished) {
      Write-Host "   $($p.Name)@$Version already immutable on registry; ensuring tag 'next' points to it ..." -ForegroundColor DarkGray
      Push-Location $RepoRoot
      try {
        & $npm dist-tag add "$($p.Name)@$Version" next --registry $NpmRegistry | Out-Null
        $dtExit = $LASTEXITCODE
      } finally {
        Pop-Location
      }
      if ($dtExit -ne 0) { throw "[$($p.Name)] failed to set staging tag 'next' to $Version (exit $dtExit)" }
    } else {
      # ALWAYS stage to 'next', never direct to 'latest'.
      $pubArgs = @('publish', '--access', 'public', '--tag', 'next', '--registry', $NpmRegistry)
      if ($Provenance) { $pubArgs += '--provenance' }
      if ($Otp) { $pubArgs += @('--otp', $Otp) }
      Write-Host "   -> npm publish --tag next ($($p.Name)@$Version) ..." -ForegroundColor DarkGray
      Push-Location $dir
      try {
        & $npm @pubArgs
        $pubExit = $LASTEXITCODE
      } finally {
        Pop-Location
      }
      if ($pubExit -ne 0) { throw "[$($p.Name)] publish to 'next' failed (exit $pubExit)" }
    }
  }

  $record.packages += [ordered]@{ name = $p.Name; version = $Version; dryRun = [bool]$DryRun; stagingTag = 'next' }
}

# Fast L4 tarball structure cross-check after build/pack
if ($DryRun) {
  & $nodeExe (Join-Path $PSScriptRoot 'pack-smoke.mjs') '--structure-only'
  if ($LASTEXITCODE -ne 0) { throw "pack-smoke --structure-only failed (exit $LASTEXITCODE)" }
}

# Step 4: registry install + shared smoke verification BEFORE promoting latest (hard gate, never warn-only)
if (-not $DryRun) {
  Write-Host "-> [4/6] verifying published packages from registry & promoting next -> latest ..." -ForegroundColor Cyan
  & $nodeExe (Join-Path $PSScriptRoot 'publish-registry-verify.mjs') "--version=$Version"
  if ($LASTEXITCODE -ne 0) {
    throw "E_PUBLISH_REGISTRY_VERIFY_FAILED: registry verification / latest promotion failed (exit $LASTEXITCODE). See recovery runbook in script header."
  }
  Write-Host "   OK [4/6] both packages installed from registry, smoke passed, and latest verified" -ForegroundColor Green
}

# Step 5: commit version files + annotated tag ONLY after release (or dry-run skip) succeeded
$VersionFiles = @('package.json', 'package-lock.json', 'cdn/versions.json') + @($Packages | ForEach-Object { Join-Path $_.Path 'package.json' }) + @(Get-ChildItem (Join-Path $RepoRoot 'packages') -Directory | ForEach-Object { Join-Path 'packages' (Join-Path $_.Name 'package.json') })
if (-not $DryRun) {
  Write-Host "-> [5/6] committing release $Version and tagging v$Version (local only) ..." -ForegroundColor Cyan
  foreach ($f in $VersionFiles) {
    if (Test-Path (Join-Path $RepoRoot $f)) { & git add -- $f }
  }
  if ($LASTEXITCODE -ne 0) { throw "git add version files failed (exit $LASTEXITCODE)" }
  $staged = & git diff --cached --name-only
  if ($LASTEXITCODE -ne 0) { throw "git diff --cached failed (exit $LASTEXITCODE)" }
  if ($staged) {
    & git commit -m "chore(release): v$Version"
    if ($LASTEXITCODE -ne 0) { throw "release commit failed (exit $LASTEXITCODE)" }
  } else {
    Write-Host "   version files already committed; nothing to commit" -ForegroundColor DarkGray
  }
  $tagName = "v$Version"
  $existing = & git rev-parse -q --verify "refs/tags/$tagName" 2>$null
  if ($LASTEXITCODE -eq 0 -and $existing) {
    Write-Warning "tag $tagName already exists; keeping it (not re-tagging)"
  } else {
    & git tag -a $tagName -m "Release $Version"
    if ($LASTEXITCODE -ne 0) { throw "git tag $tagName failed (exit $LASTEXITCODE)" }
    Write-Host "   OK created tag $tagName (local only; push with: git push origin $tagName)" -ForegroundColor Green
  }
  $record.gitTag = $tagName
}

# Step 6: publish record under gitignored out/ directory
$outDir = Join-Path $RepoRoot 'out'
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir -Force | Out-Null }
$recordPath = Join-Path $outDir ("publish-record-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$record | ConvertTo-Json -Depth 5 | Set-Content $recordPath -Encoding UTF8
Write-Host "OK [6/6] publish record: $recordPath" -ForegroundColor Green
if ($DryRun) { Write-Host "(DRY-RUN: nothing was published.)" -ForegroundColor Yellow }
