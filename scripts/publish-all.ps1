<#
.SYNOPSIS
  Publish all publishable faijs monorepo packages to npm (fixed lockstep version).

.DESCRIPTION
  Topological order, per package: family version lockstep check -> (optional) full CI
  -> (build) -> npm pack --dry-run white-list assertion (E2) -> npm publish
  -> npm view verification -> git tag v<Version> (local only) -> emit a publish record.

  Publish scope:
    @faicad/faijs (core) -> @faicad/faijs-mesh
    -> @faicad/faijs-viewer -> @faicad/cq-compat-compare
    -> @faicad/faijs-gears -> @faicad/faijs-fasteners -> @faicad/sheetmetal
    -> @faicad/faijs-all (umbrella)

.PARAMETER DryRun
  Only run checks/build/pack-assert; do NOT actually publish (recommended default;
  real publish needs an npm account + 2FA).

.PARAMETER Tag
  npm dist-tag, default "latest". For first release use "next", promote after smoke.

.PARAMETER SkipCI
  Skip "npm run ci" (use for local dry-run verification).

.PARAMETER SkipBuild
  Skip per-package build (use when already built manually).

.PARAMETER Provenance
  Add --provenance (needs an OIDC CI environment; not for local).

.EXAMPLE
  .\scripts\publish-all.ps1 -DryRun -SkipCI        # local dry run, no publish
  .\scripts\publish-all.ps1 -Tag next             # first release to "next" tag
#>

param(
  [switch]$DryRun,
  [string]$Tag = 'latest',
  [switch]$SkipCI,
  [switch]$SkipBuild,
  [switch]$Provenance,
  [string]$Otp,
  [int]$From = 1
)

$ErrorActionPreference = 'Stop'

# Resolve npm invoker (default "npm"; sandbox/CI may override via env vars to a
# managed node + npm-cli.js). Windows note: resolve to npm.cmd, not the
# PowerShell shim (npm.ps1) — invoking `& npm run build` from pwsh with only the
# node dir on PATH can land on the .ps1 shim which drops script args, printing
# the npm help text instead of running the script.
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

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

function Run-Npm {
  param([string]$Dir, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Cmd)
  Push-Location $Dir
  try { & $npm @Cmd 2>&1 | ForEach-Object { Write-Host $_ } ; if ($LASTEXITCODE -ne 0) { throw "npm exit code $LASTEXITCODE" } }
  finally { Pop-Location }
}

# Publishable packages in topological order. @faicad/cq-compat-compare is
# published (2026-10-05) so that the standalone faijs-cadquery repo can depend
# on it via registry. @faicad/faijs-cadquery and @faicad/faijs-freecad have been
# split into standalone repos (2026-10-05) and are no longer published from
# this monorepo. @faicad/cq-compat-sketch was merged into @faicad/faijs-cadquery
# (and its assembly layer with it, 2026-10-02) and is deliberately withheld.
# The family publishes under ONE lockstep version (step 1 below): a package
# that needs a different version line cannot live in this list.
#
# 2026-12-20 publish-scope reduction: only @faicad/faijs and @faicad/faijs-all
# are published from now on. The other family members (mesh, viewer, gears,
# fasteners, sheetmetal, cam, cli) are no longer re-published (moved to
# NEVER_PUBLISHED in scripts/lockstep-lib.mjs) — their dist is bundled into
# faijs-all's dist-bundled/ directory by the umbrella build (build.mjs), so
# external consumers get the full family API from a single @faicad/faijs-all
# install without needing the individual sub-packages on the registry.
# @faicad/faijs-all is the umbrella package — published last; its build copies
# all sub-package dists into dist-bundled/ and the CLI dist into dist-cli/.
$Packages = @(
  @{ Name = '@faicad/faijs';           Path = 'packages/core';        IsUmbrella = $false },
  @{ Name = '@faicad/faijs-all';       Path = 'packages/faijs-all';   IsUmbrella = $true; ForceBuild = $true }
)

# Step 1: family lockstep (hard constraint) — one shared version + coherent
# @faicad/* ranges. check-lockstep.mjs asserts both: every publishable package
# equals the root config.faijsVersion, and every inter-package registry range
# points at that version line (a stale range like "^0.14.0" would make the CDN
# build resolve an old package and break the graph). Fail BEFORE publishing.
Write-Host "-> [1/6] checking family version lockstep ..." -ForegroundColor Cyan
node (Join-Path $PSScriptRoot 'check-lockstep.mjs')
if ($LASTEXITCODE -ne 0) { throw "lockstep check failed; aborting publish" }
$Version = (Get-Content (Join-Path $RepoRoot 'package.json') -Raw | ConvertFrom-Json).config.faijsVersion
if (-not $Version) { throw 'root package.json config.faijsVersion is missing; run `node scripts/set-version.mjs <version>`' }
Write-Host "   OK [1/6] version lockstep passed: all packages = $Version" -ForegroundColor Green

# Step 2: full CI (optional).
# The repo CI entry is scripts/ci.ps1 (documented in AGENTS.md); the root
# package.json has no "ci" script, so invoke the script directly instead of
# `npm run ci` (which would fail with "Missing script: ci").
if (-not $SkipCI) {
  Write-Host "-> [2/6] running repo CI ..." -ForegroundColor Cyan
  $ciPs1 = Join-Path $RepoRoot 'scripts/ci.ps1'
  $ciSh = Join-Path $RepoRoot 'scripts/ci.sh'
  $pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
  if ($pwshCmd) {
    & $pwshCmd.Source -NoProfile -File $ciPs1
  } elseif (Test-Path $ciSh) {
    & sh $ciSh
  } else {
    throw 'CI entry not found: neither scripts/ci.ps1 (requires pwsh) nor scripts/ci.sh'
  }
  if ($LASTEXITCODE -ne 0) { throw "CI failed (exit $LASTEXITCODE); aborting publish" }
  Write-Host "   OK CI passed" -ForegroundColor Green
}

# E2: tarball white-list assertion.
$DenyPatterns = @(
  '(^|/)src/', '(^|/)tests?/', '(^|/)__tests__/', '(^|/)out/',
  '(^|/)fixtures/', '(^|/)scripts/', 'out-', 'probe-', 'node_modules/',
  '\.test\.', '\.spec\.', '\.fai\.js$', '\.brp$', '\.step$', '\.log$'
)
function Assert-Tarball {
  param([string]$JsonText, [string]$PkgName, [switch]$IsUmbrella)
  $m = [regex]::Match($JsonText, '\[.*\]|\{.*\}', [System.Text.RegularExpressions.RegexOptions]::Singleline)
  if (-not $m.Success) { throw "Cannot parse npm pack output as JSON: $JsonText" }
  $data = $m.Value | ConvertFrom-Json
  if ($data -is [System.Array]) { $data = $data[0] }
  $files = $data.files.path

  $bad = @()
  foreach ($f in $files) {
    foreach ($d in $DenyPatterns) { if ($f -match $d) { $bad += $f ; break } }
  }
  if ($bad.Count -gt 0) { throw "[$PkgName] tarball contains forbidden files (R-N2 leak/volume risk): $($bad -join ', ')" }
  if (-not ($files -contains 'package.json')) { throw "[$PkgName] tarball missing package.json" }
  if ($IsUmbrella) {
    # Umbrella package ships index.js + index.d.ts directly, plus the bundled
    # `faijs` CLI (dist-cli/, copied from packages/cli/dist by its build).
    if (-not ($files -contains 'index.js')) { throw "[$PkgName] umbrella tarball missing index.js" }
    if (-not ($files -contains 'dist-cli/bin.js')) { throw "[$PkgName] umbrella tarball missing dist-cli/bin.js (run its build)" }
  } else {
    if (-not ($files -match '^dist/')) { throw "[$PkgName] tarball has no dist/ content (empty? build first)" }
  }
  Write-Host "   OK [E2] white-list passed ($($files.Count) files, $([math]::Round($data.unpackedSize/1024, 1)) KB)" -ForegroundColor Green
}

# Step 3: build + pack-assert + (publish + verify).
$record = [ordered]@{
  version     = $Version
  dryRun      = [bool]$DryRun
  publishedAt = (Get-Date -UFormat '%Y-%m-%dT%H:%M:%S%z')
  packages    = @()
}

foreach ($p in $Packages) {
  if ($Packages.IndexOf($p) -lt ($From - 1)) {
    Write-Host "-- skipping $($p.Name) (-From $From)" -ForegroundColor DarkGray
    continue
  }
  $dir = Join-Path $RepoRoot $p.Path
  $isUmbrella = [bool]$p.IsUmbrella
  Write-Host "-> [3/6] processing $($p.Name) ..." -ForegroundColor Cyan

  if (-not $SkipBuild -and ((-not $isUmbrella) -or $p.ForceBuild)) {
    Write-Host "   -> build ..." -ForegroundColor DarkGray
    Run-Npm $dir run build
  }

  Write-Host "   -> pack --dry-run ..." -ForegroundColor DarkGray
  # Must run pack from inside the package dir with '.' — running `npm pack <path>`
  # from the workspace root makes npm parse the path as a package *spec* (any '/'
  # triggers GitHub shorthand resolution and a bogus `git ls-remote`).
  Push-Location $dir
  try {
    # GOTCHA: do NOT merge stderr (2>&1) into $packJson — with
    # NPM_CONFIG_LOGLEVEL=verbose, npm writes verbose log lines to stderr while
    # the JSON streams on stdout, and the interleaved lines corrupt the JSON
    # parse mid-files[]. Capture stdout only; on failure npm's error text still
    # surfaces on the console and $packExit is non-zero.
    $packJson = & $npm pack --dry-run --json . | Out-String
    $packExit = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  if ($packExit -ne 0) { throw "[$($p.Name)] npm pack failed (exit $packExit):`n$packJson" }
  Assert-Tarball $packJson $p.Name -IsUmbrella:$isUmbrella

  if (-not $DryRun) {
    $pubArgs = @('publish', '--access', 'public')
    if ($Tag -ne 'latest') { $pubArgs += '--tag'; $pubArgs += $Tag }
    if ($Provenance) { $pubArgs += '--provenance' }
    $pubArgs += '--registry'; $pubArgs += 'https://registry.npmjs.org/'
    if ($Otp) { $pubArgs += '--otp'; $pubArgs += $Otp }
    Write-Host "   -> publish (tag=$Tag) ..." -ForegroundColor DarkGray
    Push-Location $dir
    try {
      # Same $LASTEXITCODE trap as Run-Npm: pipe into Out-String, not a cmdlet.
      $pubOut = & $npm @pubArgs 2>&1 | Out-String
      if ($pubOut) { Write-Host $pubOut.TrimEnd() }
    } finally {
      Pop-Location
    }
    if ($LASTEXITCODE -ne 0) { throw "[$($p.Name)] publish failed" }
    # Verification is deferred: the npm CDN takes minutes to serve fresh docs,
    # and blocking the loop here aborts the remaining packages. All packages
    # are published first; verification runs at the end (Step 4) and only
    # warns — it must never abort an already-completed publish run.
  }

  $record.packages += [ordered]@{ name = $p.Name; version = $Version; dryRun = [bool]$DryRun }
}

# Step 4: post-publish verification (AFTER all packages are published; warn-only).
# The npm CDN takes minutes to serve fresh docs for newly published versions —
# both the packument and the version-specific endpoint. By now (all packages
# published) propagation has had time to settle, and a remaining lag is still
# not a publish failure, so mismatches only warn. curl.exe is used because
# Invoke-RestMethod hangs >90s under .NET HttpClient on these endpoints.
if (-not $DryRun) {
  Write-Host "-> [4/6] verifying published packages ..." -ForegroundColor Cyan
  foreach ($p in $Packages) {
    if ($Packages.IndexOf($p) -lt ($From - 1)) { continue }
    $encoded = [uri]::EscapeDataString($p.Name)
    $verUrl = "https://registry.npmjs.org/$encoded/$Version"
    $published = $null
    for ($attempt = 1; $attempt -le 5; $attempt++) {
      $json = & curl.exe -s --max-time 30 -H 'Accept-Encoding: identity' $verUrl 2>$null
      if ($LASTEXITCODE -eq 0 -and $json) {
        try {
          $resp = $json | ConvertFrom-Json
          if ($resp.name -eq $p.Name -and $resp.version -eq $Version) { $published = $Version; break }
        } catch { }
      }
      Start-Sleep -Seconds 5
    }
    if ($published -eq $Version) {
      Write-Host "   OK verified $($p.Name)@$Version" -ForegroundColor Green
    } else {
      Write-Warning "[$($p.Name)] could not verify $Version on the registry yet (CDN lag); publish itself reported success. Check later: npm view $($p.Name) version"
    }
  }
}

# Step 5: commit the version bump + git tag. A real release must leave the repo
# traceable: the set-version output (package.json / lock / cdn versions) is
# committed as "chore(release): v<Version>" and the commit is tagged with an
# annotated `v<Version>` tag. DryRun does neither. Only the known version files
# are committed — unrelated dirty files are left untouched (reported as a
# warning). The tag/commit stay local; pushing is a separate explicit git push.
# If the tag already exists (re-run after a partial failure), keep it and warn.
$VersionFiles = @('package.json', 'package-lock.json', 'cdn/versions.json') + @($Packages | ForEach-Object { Join-Path $_.Path 'package.json' })
if (-not $DryRun) {
  Write-Host "-> [5/6] committing release $Version and tagging v$Version ..." -ForegroundColor Cyan
  foreach ($f in $VersionFiles) {
    if (Test-Path (Join-Path $RepoRoot $f)) { & git add -- $f }
  }
  if ($LASTEXITCODE -ne 0) { throw "git add version files failed (exit $LASTEXITCODE)" }
  $staged = & git diff --cached --name-only
  if ($LASTEXITCODE -ne 0) { throw "git diff --cached failed (exit $LASTEXITCODE)" }
  if ($staged) {
    & git commit -m "chore(release): v$Version"
    if ($LASTEXITCODE -ne 0) { throw "release commit failed (exit $LASTEXITCODE)" }
    Write-Host "   OK committed version bump ($($staged.Count) files)" -ForegroundColor Green
  } else {
    Write-Host "   version files already committed; nothing to commit" -ForegroundColor DarkGray
  }
  $dirty = & git status --porcelain
  if ($dirty) { Write-Warning "unrelated uncommitted changes left untouched: $(($dirty -split "`n").Count) path(s)" }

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

# Step 6: publish record.
$recordPath = Join-Path $RepoRoot "out-publish-$(Get-Date -UFormat '%Y%m%d-%H%M%S').json"
$record | ConvertTo-Json -Depth 5 | Set-Content $recordPath
Write-Host "OK [6/6] publish record: $recordPath" -ForegroundColor Green
if ($DryRun) { Write-Host "(DRY-RUN: not published. Remove -DryRun after npm account + 2FA are ready.)" -ForegroundColor Yellow }
