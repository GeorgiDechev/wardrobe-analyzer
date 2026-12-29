<#
.SYNOPSIS
    1-click Windows 11 merge of a phone Master Backup (.zip or .json) into local SQLite.
.DESCRIPTION
    Verifies SHA-256 integrity fail-closed, imports missing phone WebP photos
    (when a .zip archive is provided), persists v2 client_state in SQLite app_meta,
    and atomically updates config\target_profile.json (or -TargetProfile).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$BackupPath,

    [string]$DataDir = "data",

    [string]$TargetProfile = "",

    [switch]$RemoveBg,

    [switch]$VerboseLog
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONUTF8 = "1"

if (-not (Test-Path -Path $BackupPath -PathType Leaf)) {
    throw "Backup file not found: $BackupPath"
}
$ResolvedBackupPath = (Resolve-Path -Path $BackupPath).Path

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $RepoRoot
try {
    $VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
    $PythonExe = if (Test-Path $VenvPython) { $VenvPython } else { "python" }

    $CliArgs = @("-m", "cli.main")
    if ($VerboseLog) {
        $CliArgs += "--verbose"
    }
    $CliArgs += @("merge-backup", "--backup", $ResolvedBackupPath, "--data-dir", $DataDir)
    if ($TargetProfile -and $TargetProfile.Trim().Length -gt 0) {
        $CliArgs += @("--target-profile", $TargetProfile.Trim())
    }
    if ($RemoveBg) {
        $CliArgs += "--remove-bg"
    }

    Write-Host "[wardrobe-analyzer] Merging phone Master Backup: $ResolvedBackupPath" -ForegroundColor Cyan
    & $PythonExe @CliArgs
    if ($LASTEXITCODE -ne 0) {
        throw "merge-backup command failed with exit code $LASTEXITCODE."
    }

    Write-Host "[wardrobe-analyzer] Merge complete. You can now add new PC photos and run .\scripts\run_ingest.ps1 + .\scripts\export_to_phone.ps1 for the next batch." -ForegroundColor Green
}
finally {
    Pop-Location
}
