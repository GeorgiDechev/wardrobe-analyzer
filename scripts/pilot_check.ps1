<#
.SYNOPSIS
    Cold-Start pilot readiness check before transferring exports to OnePlus 13 PWA.
.DESCRIPTION
    Runs `python -m cli.main stats` via `.venv`, verifies `data\exports\wardrobe_bundle.json`,
    checks `data\exports\wardrobe_phone_pack.zip` (1-file Android pack),
    counts WebP images in `data\exports\media_webp\`, and outputs a clear readiness summary.
#>
[CmdletBinding()]
param(
    [string]$DataDir = "data",

    [string]$ExportDir = "data\exports"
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

    Write-Host "[wardrobe-analyzer] Cold-Start Pilot Readiness Check" -ForegroundColor Cyan
    Write-Host "  Python:     $PythonExe"
    Write-Host "  DataDir:    $DataDir"
    Write-Host "  ExportDir:  $ExportDir"
    Write-Host ""

    $StatsRaw = & $PythonExe -m cli.main stats --data-dir $DataDir
    if ($LASTEXITCODE -ne 0) {
        throw "CLI stats command failed with exit code $LASTEXITCODE."
    }

    $Stats = ($StatsRaw -join [Environment]::NewLine) | ConvertFrom-Json

    $BundlePath = Join-Path $ExportDir "wardrobe_bundle.json"
    $BundleExists = Test-Path $BundlePath -PathType Leaf
    $PackZipPath = Join-Path $ExportDir "wardrobe_phone_pack.zip"
    $PackZipExists = Test-Path $PackZipPath -PathType Leaf
    $PackZipSizeBytes = if ($PackZipExists) { (Get-Item $PackZipPath).Length } else { 0 }
    $PackZipNonEmpty = $PackZipExists -and ($PackZipSizeBytes -gt 0)
    $PackZipSizeLabel = if (-not $PackZipExists) {
        "MISSING"
    }
    elseif ($PackZipSizeBytes -le 0) {
        "EMPTY (0 KB)"
    }
    elseif ($PackZipSizeBytes -ge 1MB) {
        "{0:N2} MB" -f ($PackZipSizeBytes / 1MB)
    }
    else {
        "{0:N1} KB" -f ($PackZipSizeBytes / 1KB)
    }
    $MediaDir = Join-Path $ExportDir "media_webp"
    $WebpFiles = @()
    if (Test-Path $MediaDir -PathType Container) {
        $WebpFiles = @(Get-ChildItem -Path $MediaDir -Filter "*.webp" -File)
    }
    $WebpCount = $WebpFiles.Count

    Write-Host "=== SQLite Inventory Stats ===" -ForegroundColor Yellow
    Write-Host ("  DB exists:       {0}" -f $Stats.db_exists)
    Write-Host ("  Total garments:  {0}" -f $Stats.total_garments)
    Write-Host ("  Status:          active={0}, declutter={1}, repair={2}, archive={3}" -f `
        $Stats.by_status.active, `
        $Stats.by_status.declutter, `
        $Stats.by_status.repair, `
        $Stats.by_status.archive)
    Write-Host ("  Review state:    ok={0}, needs_review={1}" -f `
        $Stats.by_review_state.ok, `
        $Stats.by_review_state.needs_review)

    $CategoryProps = @($Stats.by_category.PSObject.Properties)
    if ($CategoryProps.Count -gt 0) {
        $CategorySummary = ($CategoryProps | ForEach-Object { "{0}={1}" -f $_.Name, $_.Value }) -join ", "
        Write-Host ("  Categories:      {0}" -f $CategorySummary)
    }

    $ReasonProps = @($Stats.review_reasons.PSObject.Properties)
    if ($ReasonProps.Count -gt 0) {
        $ReasonSummary = ($ReasonProps | ForEach-Object { "{0}={1}" -f $_.Name, $_.Value }) -join ", "
        Write-Host ("  Review reasons:  {0}" -f $ReasonSummary)
    }

    Write-Host ""
    Write-Host "=== Export Bundle Check ===" -ForegroundColor Yellow
    Write-Host ("  Bundle file:     {0} ({1})" -f $BundlePath, $(if ($BundleExists) { "OK" } else { "MISSING" }))
    Write-Host ("  Phone ZIP pack:  {0} ({1})" -f $PackZipPath, $PackZipSizeLabel)
    Write-Host ("  WebP media dir:  {0} ({1} .webp files)" -f $MediaDir, $WebpCount)
    Write-Host ""

    $Issues = @()
    if (-not $Stats.db_exists) {
        $Issues += "SQLite database does not exist yet (run .\scripts\run_ingest.ps1 first)."
    }
    elseif ($Stats.total_garments -eq 0) {
        $Issues += "SQLite database has 0 garments (add photos to data\raw_inbox\ and run ingest)."
    }

    if (-not $BundleExists) {
        $Issues += "Export bundle '$BundlePath' is missing (run .\scripts\export_to_phone.ps1)."
    }

    if (-not $PackZipNonEmpty) {
        $Issues += "1-file phone pack '$PackZipPath' is missing or empty (run .\scripts\export_to_phone.ps1)."
    }

    if ($Stats.total_garments -gt 0 -and $WebpCount -eq 0) {
        $Issues += "No .webp files found in '$MediaDir' (re-run .\scripts\export_to_phone.ps1)."
    }

    if ($Issues.Count -eq 0) {
        Write-Host "[READY] Pilot package is ready for transfer to OnePlus 13 PWA!" -ForegroundColor Green
        if ($Stats.by_review_state.needs_review -gt 0) {
            Write-Host ("  Note: {0} garment(s) marked 'needs_review' — use the 'За ревю' Rapid Triage Queue on the phone after import." -f $Stats.by_review_state.needs_review) -ForegroundColor Cyan
        }
        Write-Host ("  Next steps (1-file import on OnePlus 13): Copy '{0}' ({1}) to OnePlus 13 -> open PWA -> 'Данни' -> tap 'Импортирай пакет от PC (.zip)'." -f $PackZipPath, $PackZipSizeLabel) -ForegroundColor Gray
    }
    else {
        Write-Host "[NOT READY] Pilot package has missing prerequisites:" -ForegroundColor Red
        foreach ($Issue in $Issues) {
            Write-Host ("  - {0}" -f $Issue) -ForegroundColor Red
        }
        exit 1
    }
}
finally {
    Pop-Location
}
