<#
.SYNOPSIS
    1-click Windows 11 local background removal for garment photos in data\media_webp\.
.DESCRIPTION
    Idempotently removes backgrounds locally using optional rembg + onnxruntime,
    preserving original opaque WebP copies in data\media_originals\ without altering
    SQLite IDs, file_sha256, image_rel_path, or bundle_sha256.
#>
[CmdletBinding()]
param(
    [switch]$Force,

    [string]$GarmentId = "",

    [string]$DataDir = "data",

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
    $CliArgs += @("remove-bg", "--data-dir", $DataDir)
    if ($Force) {
        $CliArgs += "--force"
    }
    if ($GarmentId -and $GarmentId.Trim().Length -gt 0) {
        $CliArgs += @("--id", $GarmentId.Trim())
    }

    Write-Host "[wardrobe-analyzer] Running local background removal: $PythonExe $($CliArgs -join ' ')" -ForegroundColor Cyan
    & $PythonExe @CliArgs
    if ($LASTEXITCODE -ne 0) {
        throw "remove-bg command failed with exit code $LASTEXITCODE."
    }

    Write-Host "[wardrobe-analyzer] Background removal complete. Run .\scripts\export_to_phone.ps1 to pack updated WebP images for your phone." -ForegroundColor Green
}
finally {
    Pop-Location
}
