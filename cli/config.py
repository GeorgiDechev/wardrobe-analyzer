"""Environment configuration loader and fail-fast preflight validation."""

from __future__ import annotations

import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import cast

from dotenv import load_dotenv

from cli.schemas import ProviderName

VALID_PROVIDERS: frozenset[str] = frozenset({"local", "cloud", "mock"})
DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:11434/v1"
DEFAULT_LOCAL_MODEL = "qwen2.5vl:7b"
DEFAULT_CLOUD_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_CLOUD_MODEL = "gemini-2.5-flash"
DEFAULT_VISION_TIMEOUT_SECONDS = 30.0
DEFAULT_LOCAL_VISION_TIMEOUT_SECONDS = 120.0
DEFAULT_REMOVE_BG_MODEL = "isnet-general-use"


class ConfigError(ValueError):
    """Raised when configuration fails preflight validation (fail-fast)."""


@dataclass(frozen=True, slots=True)
class AppConfig:
    """Resolved runtime configuration for the Layer A batch CLI."""

    project_root: Path
    data_dir: Path
    raw_inbox_dir: Path
    media_webp_dir: Path
    db_path: Path
    exports_dir: Path
    target_profile_path: Path
    vision_provider: ProviderName
    local_vision_base_url: str
    local_vision_model: str
    cloud_vision_api_key: str | None
    cloud_vision_base_url: str
    cloud_vision_model: str
    vision_timeout_seconds: float
    vision_min_confidence: float
    local_vision_timeout_seconds: float = DEFAULT_LOCAL_VISION_TIMEOUT_SECONDS
    image_max_side_px: int = 1024
    image_webp_quality: int = 80
    remove_bg_enabled: bool = False
    remove_bg_model: str = DEFAULT_REMOVE_BG_MODEL


def _resolve_path(project_root: Path, raw_value: str) -> Path:
    """Resolve a relative path against project_root or preserve an absolute path."""
    candidate = Path(raw_value)
    if candidate.is_absolute():
        return candidate
    return (project_root / candidate).resolve()


def _parse_float(env_name: str, default: float) -> float:
    """Parse a float environment variable with a clear ConfigError on failure."""
    raw = os.getenv(env_name)
    if raw is None or not raw.strip():
        return default
    try:
        return float(raw.strip())
    except ValueError as exc:
        raise ConfigError(f"Environment variable {env_name} must be a number, got {raw!r}") from exc


def _parse_bool(env_name: str, default: bool) -> bool:
    """Parse a boolean environment variable with a clear ConfigError on invalid values."""
    raw = os.getenv(env_name)
    if raw is None or not raw.strip():
        return default
    normalized = raw.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigError(
        f"Environment variable {env_name} must be a boolean (true/false), got {raw!r}"
    )


def _parse_positive_finite_float(env_names: tuple[str, ...], default: float) -> float:
    """Parse the first populated float env var in priority order (positive finite, fail-closed)."""
    for env_name in env_names:
        raw = os.getenv(env_name)
        if raw is None or not raw.strip():
            continue
        try:
            value = float(raw.strip())
        except ValueError as exc:
            raise ConfigError(
                f"Environment variable {env_name} must be a number, got {raw!r}"
            ) from exc
        if not math.isfinite(value) or value <= 0:
            raise ConfigError(
                f"Environment variable {env_name} must be a positive finite number, got {value}"
            )
        return value
    return default


def load_config(
    *,
    project_root: Path | None = None,
    env_file: Path | None = None,
    load_dotenv_file: bool = True,
) -> AppConfig:
    """Load application configuration from environment variables and optional .env file.

    Zero API keys are ever hardcoded; secrets are read exclusively from the
    environment (populated via python-dotenv when .env is present).
    """
    root = (project_root or Path.cwd()).resolve()

    if load_dotenv_file:
        dotenv_path = env_file or (root / ".env")
        if dotenv_path.is_file():
            # Existing process environment variables keep precedence for testability.
            load_dotenv(dotenv_path=dotenv_path, override=False)

    raw_provider = os.getenv("VISION_PROVIDER", "local").strip().lower()
    if raw_provider not in VALID_PROVIDERS:
        raise ConfigError(
            f"Unsupported VISION_PROVIDER={raw_provider!r}. "
            f"Expected one of: {sorted(VALID_PROVIDERS)}"
        )

    data_dir = _resolve_path(root, os.getenv("WARDROBE_DATA_DIR", "data").strip() or "data")
    target_profile_path = _resolve_path(
        root,
        os.getenv("WARDROBE_TARGET_PROFILE", "config/target_profile.json").strip()
        or "config/target_profile.json",
    )

    timeout_seconds = _parse_positive_finite_float(
        ("VISION_TIMEOUT_SEC", "VISION_TIMEOUT_SECONDS"),
        DEFAULT_VISION_TIMEOUT_SECONDS,
    )
    local_timeout_seconds = _parse_positive_finite_float(
        (
            "LOCAL_VISION_TIMEOUT_SEC",
            "LOCAL_VISION_TIMEOUT_SECONDS",
            "VISION_TIMEOUT_SEC",
            "VISION_TIMEOUT_SECONDS",
        ),
        DEFAULT_LOCAL_VISION_TIMEOUT_SECONDS,
    )
    min_confidence = _parse_float("VISION_MIN_CONFIDENCE", 0.70)

    if not math.isfinite(min_confidence) or not (0.0 <= min_confidence <= 1.0):
        raise ConfigError(
            f"VISION_MIN_CONFIDENCE must be within [0.0, 1.0], got {min_confidence}"
        )

    raw_cloud_key = os.getenv("CLOUD_VISION_API_KEY")
    cloud_api_key = raw_cloud_key.strip() if raw_cloud_key and raw_cloud_key.strip() else None

    return AppConfig(
        project_root=root,
        data_dir=data_dir,
        raw_inbox_dir=data_dir / "raw_inbox",
        media_webp_dir=data_dir / "media_webp",
        db_path=data_dir / "wardrobe.db",
        exports_dir=data_dir / "exports",
        target_profile_path=target_profile_path,
        vision_provider=cast(ProviderName, raw_provider),
        local_vision_base_url=os.getenv(
            "LOCAL_VISION_BASE_URL", DEFAULT_LOCAL_BASE_URL
        ).strip().rstrip("/"),
        local_vision_model=os.getenv("LOCAL_VISION_MODEL", DEFAULT_LOCAL_MODEL).strip(),
        cloud_vision_api_key=cloud_api_key,
        cloud_vision_base_url=os.getenv(
            "CLOUD_VISION_BASE_URL", DEFAULT_CLOUD_BASE_URL
        ).strip().rstrip("/"),
        cloud_vision_model=os.getenv("CLOUD_VISION_MODEL", DEFAULT_CLOUD_MODEL).strip(),
        vision_timeout_seconds=timeout_seconds,
        vision_min_confidence=min_confidence,
        local_vision_timeout_seconds=local_timeout_seconds,
        remove_bg_enabled=_parse_bool("REMOVE_BG_ENABLED", False),
        remove_bg_model=(
            os.getenv("REMOVE_BG_MODEL", DEFAULT_REMOVE_BG_MODEL).strip()
            or DEFAULT_REMOVE_BG_MODEL
        ),
    )


def validate_provider_preflight(
    config: AppConfig,
    *,
    provider_override: str | None = None,
    dry_run: bool = False,
) -> ProviderName:
    """Validate provider selection and required credentials before processing.

    Enforces fail-fast semantics and guarantees there is no silent fallback
    between local and cloud providers.
    """
    selected = (provider_override or config.vision_provider).strip().lower()
    if selected not in VALID_PROVIDERS:
        raise ConfigError(
            f"Unsupported provider {selected!r}. Expected one of: {sorted(VALID_PROVIDERS)}"
        )

    if dry_run:
        return cast(ProviderName, selected)

    if selected == "local":
        if not config.local_vision_base_url:
            raise ConfigError(
                "LOCAL_VISION_BASE_URL is required when provider='local' "
                "(no silent fallback to cloud is permitted)."
            )
        if not config.local_vision_model:
            raise ConfigError("LOCAL_VISION_MODEL is required when provider='local'.")
    elif selected == "cloud":
        if not config.cloud_vision_api_key:
            raise ConfigError(
                "CLOUD_VISION_API_KEY is missing. Set it in .env or environment "
                "before running with provider='cloud'."
            )
        if not config.cloud_vision_base_url:
            raise ConfigError("CLOUD_VISION_BASE_URL is required when provider='cloud'.")
        if not config.cloud_vision_model:
            raise ConfigError("CLOUD_VISION_MODEL is required when provider='cloud'.")

    return cast(ProviderName, selected)
