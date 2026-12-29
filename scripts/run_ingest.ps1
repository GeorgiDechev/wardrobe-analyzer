<#
.SYNOPSIS
    1-click Windows 11 Cold-Start ingest for Wardrobe Analyzer (Layer A CLI).
.DESCRIPTION
    Deduplicates raw photos in data\raw_inbox\, strips EXIF, converts to WebP
    (<= 1024px), and classifies garments fail-closed via the configured Vision provider.
#>
[CmdletBinding()]
param(
    [ValidateSet("local", "cloud", "mock")]
    [string]$Provider,

    [switch]$RetryNeedsReview,

    [switch]$DryRun,

    [switch]$RemoveBg,

    [switch]$VerboseLog
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONUTF8 = "1"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $RepoRoot
try {
    $VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
    $PythonExe = if (Test-Path $VenvPython) { $VenvPython } else { "python" }

    $CliArgs = @("-m", "cli.main")
    if ($VerboseLog) {
        $CliArgs += "--verbose"
    }
    $CliArgs += "ingest"
    if ($Provider) {
        $CliArgs += @("--provider", $Provider)
    }
    if ($RetryNeedsReview) {
        $CliArgs += "--retry-needs-review"
    }
    if ($DryRun) {
        $CliArgs += "--dry-run"
    }
    if ($RemoveBg) {
        $CliArgs += "--remove-bg"
    }

    Write-Host "[wardrobe-analyzer] Running ingest: $PythonExe $($CliArgs -join ' ')" -ForegroundColor Cyan
    & $PythonExe @CliArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Ingest command failed with exit code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
}
