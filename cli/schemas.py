"""Pydantic v2 domain models and canonical schema definitions for Layer A CLI."""

from __future__ import annotations

import math
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Category = Literal[
    "tshirt",
    "shirt_polo",
    "sweater_hoodie",
    "jeans_pants",
    "shorts",
    "outerwear",
    "shoes",
    "activewear",
    "other",
]
Season = Literal["summer", "winter", "transitional", "all_season"]
Style = Literal["casual", "smart_casual", "sport", "home"]
Status = Literal["active", "declutter", "repair", "archive"]
ReviewState = Literal["ok", "needs_review"]
ProviderName = Literal["local", "cloud", "mock"]

VALID_CATEGORIES: tuple[str, ...] = (
    "tshirt",
    "shirt_polo",
    "sweater_hoodie",
    "jeans_pants",
    "shorts",
    "outerwear",
    "shoes",
    "activewear",
    "other",
)
VALID_SEASONS: tuple[str, ...] = ("summer", "winter", "transitional", "all_season")
VALID_STYLES: tuple[str, ...] = ("casual", "smart_casual", "sport", "home")
VALID_STATUSES: tuple[str, ...] = ("active", "declutter", "repair", "archive")
VALID_REVIEW_STATES: tuple[str, ...] = ("ok", "needs_review")
MAX_PRICE_EUR: float = 1_000_000.0


def _assert_finite_json_value(value: Any, path: str = "client_state") -> None:
    """Recursively reject NaN and Infinity floats in JSON-compatible client_state payloads."""
    if isinstance(value, bool) or value is None or isinstance(value, (str, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{path} must not contain non-finite float value: {value!r}")
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError(f"{path} contains non-string key: {key!r}")
            _assert_finite_json_value(item, f"{path}.{key}")
        return
    if isinstance(value, list):
        for idx, item in enumerate(value):
            _assert_finite_json_value(item, f"{path}[{idx}]")
        return
    raise ValueError(f"{path} contains unsupported JSON value type: {type(value).__name__}")


def utc_now_iso() -> str:
    """Return the current UTC timestamp formatted as ISO-8601 with trailing Z."""
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


class VisionTagPayload(BaseModel):
    """Strict schema expected from any Vision LLM provider response."""

    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)

    category: Category
    season: Season
    color_primary: str = Field(min_length=1, max_length=64)
    style: Style
    ai_confidence: float = Field(ge=0.0, le=1.0)
    notes: str = Field(default="", max_length=500)

    @field_validator("color_primary")
    @classmethod
    def _normalize_color(cls, value: str) -> str:
        """Normalize primary color names to clean lowercase strings."""
        cleaned = value.strip().lower()
        if not cleaned:
            raise ValueError("color_primary must not be empty")
        return cleaned


class Garment(BaseModel):
    """Canonical garment record persisted in SQLite and exported in bundles."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: str = Field(min_length=1, max_length=64)
    file_sha256: str = Field(min_length=16, max_length=128)
    image_rel_path: str
    category: Category
    season: Season
    color_primary: str = Field(min_length=1, max_length=64)
    style: Style
    status: Status = "active"
    review_state: ReviewState = "ok"
    review_reason: str | None = None
    ai_confidence: float | None = Field(default=None, ge=0.0, le=1.0, allow_inf_nan=False)
    notes: str = ""
    # v2 Cost-Per-Wear & Rotation fields (nullable / default-initialized)
    purchase_price_eur: float | None = Field(
        default=None,
        ge=0.0,
        le=MAX_PRICE_EUR,
        allow_inf_nan=False,
    )
    purchase_date: str | None = None
    wear_count: int = Field(default=0, ge=0)
    last_worn_at: str | None = None
    created_at: str
    updated_at: str

    @field_validator("color_primary")
    @classmethod
    def _normalize_color(cls, value: str) -> str:
        """Normalize primary color names to clean lowercase strings."""
        cleaned = value.strip().lower()
        if not cleaned:
            raise ValueError("color_primary must not be empty")
        return cleaned


class TargetProfileEntry(BaseModel):
    """Single category/season target entry in a capsule wardrobe profile (EUR)."""

    model_config = ConfigDict(extra="forbid")

    category: Category
    season: Season
    min_qty: int = Field(ge=0)
    ideal_qty: int = Field(ge=0)
    max_qty: int = Field(ge=0)
    est_unit_price_eur: float = Field(ge=0.0, le=MAX_PRICE_EUR, allow_inf_nan=False)

    @model_validator(mode="after")
    def _validate_quantity_bounds(self) -> TargetProfileEntry:
        """Ensure min_qty <= ideal_qty <= max_qty."""
        if not (self.min_qty <= self.ideal_qty <= self.max_qty):
            raise ValueError(
                f"Quantity bounds invalid for {self.category}/{self.season}: "
                f"min={self.min_qty}, ideal={self.ideal_qty}, max={self.max_qty}"
            )
        return self


class TargetProfile(BaseModel):
    """Capsule wardrobe target profile with all budgets strictly in EUR."""

    model_config = ConfigDict(extra="forbid")

    schema_version: str = "1.0"
    profile_name: str = Field(min_length=1)
    currency: Literal["EUR"] = "EUR"
    targets: list[TargetProfileEntry] = Field(min_length=1)


class ClientState(BaseModel):
    """Validated v2 PWA client state persisted across Master backups and multi-batch sync."""

    model_config = ConfigDict(extra="forbid")

    laundry_state: dict[str, Any] | None = None
    saved_outfits: list[dict[str, Any]] | None = None
    savings_budget_state: dict[str, Any] | None = None
    active_packing_list: dict[str, Any] | None = None

    @model_validator(mode="after")
    def _validate_finite_values(self) -> ClientState:
        """Ensure client_state contains zero NaN or Infinity values."""
        for field_name in (
            "laundry_state",
            "saved_outfits",
            "savings_budget_state",
            "active_packing_list",
        ):
            _assert_finite_json_value(getattr(self, field_name), f"client_state.{field_name}")
        return self


class WardrobeBundle(BaseModel):
    """Portable bundle exchanged between Layer A CLI and the phone PWA (Master)."""

    model_config = ConfigDict(extra="forbid")

    schema_version: str = "1.0"
    exported_at: str
    currency: Literal["EUR"] = "EUR"
    bundle_sha256: str = Field(min_length=64, max_length=64)
    target_profile: TargetProfile
    items: list[Garment]
    client_state: ClientState | None = None
