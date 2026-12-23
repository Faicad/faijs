#!/usr/bin/env pwsh
# Thin wrapper around scripts/ci.mjs (SSOT: scripts/quality-manifest.mjs).
# Usage:
#   pwsh -NoProfile scripts/ci.ps1                 # merge-queue profile
#   pwsh -NoProfile scripts/ci.ps1 pr-fast         # PR fast profile
#   pwsh -NoProfile scripts/ci.ps1 all             # merge-queue + log to ci.log (legacy mode)
#   pwsh -NoProfile scripts/ci.ps1 --profile=static
param(
    [Parameter(Position = 0)]
    [string]$Profile
)

$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$forward = @()
if ($PSBoundParameters.ContainsKey('Profile') -and $Profile) {
    if ($Profile -eq 'all') {
        $forward += '--profile=merge-queue'
        $forward += '--log-file=ci.log'
    } elseif ($Profile.StartsWith('-')) {
        $forward += $Profile
    } else {
        $forward += "--profile=$Profile"
    }
}
foreach ($a in $args) { $forward += [string]$a }

& node (Join-Path $root 'scripts/ci.mjs') @forward
exit $LASTEXITCODE
