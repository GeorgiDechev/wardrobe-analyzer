<#
.SYNOPSIS
    1-click Windows 11 export of wardrobe_bundle.json, WebP media, and 1-file ZIP pack for the phone PWA.
.DESCRIPTION
    Atomically generates data\exports\wardrobe_bundle.json (with canonical SHA-256
    checksum), copies normalized WebP garment photos to data\exports\media_webp\,
    and creates a single-file data\exports\wardrobe_phone_pack.zip for 1-tap Android import.
#>
[CmdletBinding()]
param(
    [string]$OutDir = "data\exports",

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
    $CliArgs += @("export", "--out-dir", $OutDir)

    Write-Host "[wardrobe-analyzer] Exporting bundle for phone PWA: $OutDir" -ForegroundColor Cyan
    & $PythonExe @CliArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Export command failed with exit code $LASTEXITCODE."
    }

    $PackZipPath = Join-Path $OutDir "wardrobe_phone_pack.zip"
    Write-Host "[wardrobe-analyzer] Export complete. Transfer the single file '$PackZipPath' to your phone and import it in PWA -> 'Данни' -> 'Импортирай пакет от PC (.zip)'." -ForegroundColor Green
}
finally {
    Pop-Location
}
