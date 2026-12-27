# Wardrobe Analyzer — Layer A (Windows 11 Python 3.12 Batch CLI)

**Layer A (Variant 3 Architecture)** is a local Windows 11 batch-processing factory for:
1. **Cold-Start ingest** of 150–300+ garment photos (SHA-256 deduplication, EXIF removal, WebP normalization `<= 1024px`, fail-closed Vision tagging).
2. **Atomic export** of `wardrobe_bundle.json` (with canonical `bundle_sha256` checksum and `media_webp/` assets) to transfer to the phone PWA (PR #2).
3. **Deterministic Master merge** (`merge-backup`) that verifies `bundle_sha256` fail-closed and applies phone edits as the sole Master.

All prices and budgets are strictly in **EUR**.

## Requirements

- **OS:** Windows 11
- **Python:** 3.12+
- Optional HEIC decoding: `pip install -e ".[heif]"` (if not installed, `.heic` files fail closed into `needs_review` without breaking the batch)

## Quick Start (PowerShell)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
Copy-Item .env.example .env
```

Place raw garment photos inside `data\raw_inbox\`.

### Dry-Run (Zero Writes, Zero Vision Calls)

```powershell
python -m cli.main ingest --dry-run
# or via 1-click PowerShell script:
.\scripts\run_ingest.ps1 -DryRun
```

### Ingest Photos

```powershell
# Local OpenAI-compatible Vision server (Ollama / LM Studio)
python -m cli.main ingest --provider local

# Cloud Vision API (requires CLOUD_VISION_API_KEY in .env)
python -m cli.main ingest --provider cloud

# Deterministic offline mock provider
python -m cli.main ingest --provider mock

# Retry garments currently marked needs_review
python -m cli.main ingest --provider local --retry-needs-review
```

> **Fail-Closed Guarantee:** There is **no silent fallback** from `local` to `cloud`. Every Vision timeout, HTTP error, invalid JSON response, schema validation error, or low-confidence result is logged structurally and recorded with `review_state="needs_review"` and an explicit `review_reason`.

### Export Bundle to Phone PWA

```powershell
python -m cli.main export --out-dir data\exports
# or via 1-click PowerShell script:
.\scripts\export_to_phone.ps1
```

### Merge Phone Master Backup

```powershell
python -m cli.main merge-backup --backup path\to\phone_backup.json
```

`merge-backup` verifies `bundle_sha256` before touching SQLite. Tampered or corrupted backups are rejected fail-closed.

## Testing & Linting (100% Offline)

```powershell
ruff check .
pytest -v
```
