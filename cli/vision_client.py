"""Unified fail-closed Vision provider interface (Local, Cloud, Mock) and tagger."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import math
import re
from dataclasses import dataclass
from typing import Any, Protocol, runtime_checkable

import httpx
from pydantic import ValidationError

from cli.config import (
    DEFAULT_LOCAL_VISION_TIMEOUT_SECONDS,
    DEFAULT_VISION_TIMEOUT_SECONDS,
    AppConfig,
    ConfigError,
    validate_provider_preflight,
)
from cli.schemas import (
    VALID_CATEGORIES,
    VALID_SEASONS,
    VALID_STYLES,
    Category,
    ReviewState,
    Season,
    Style,
    VisionTagPayload,
)

logger = logging.getLogger(__name__)

CANONICAL_VISION_COLORS: tuple[str, ...] = (
    "black",
    "white",
    "grey",
    "navy",
    "beige",
    "brown",
    "denim",
    "olive",
    "green",
    "blue",
    "burgundy",
    "red",
    "yellow",
    "orange",
    "purple",
    "pink",
)

DEFAULT_VISION_PROMPT = (
    "Analyze ONLY the main clothing item or pair of shoes. Ignore background, bed, floor, wall, "
    "and hanger. Return ONLY a JSON object with these exact keys:\n"
    f"- category: one of {list(VALID_CATEGORIES)}\n"
    f"- season: one of {list(VALID_SEASONS)}\n"
    f"- color_primary: one of {list(CANONICAL_VISION_COLORS)}\n"
    f"- style: one of {list(VALID_STYLES)}\n"
    "- ai_confidence: float between 0.0 and 1.0\n"
    "- notes: short optional observation (empty string if none)\n"
    "Rules:\n"
    "- Sport tops -> category='activewear'; sweatpants/joggers/leggings -> "
    "category='jeans_pants' with style='sport'; gym shorts -> category='shorts' with "
    "style='sport'.\n"
    "- Capsule season: for tshirt, shirt_polo, jeans_pants, and activewear prefer 'all_season' "
    "unless clearly thick winter or purely summer.\n"
)

_CODE_FENCE_RE = re.compile(
    r"```(?:json)?\s*\r?\n?(?P<body>.*?)\r?\n?```",
    re.DOTALL | re.IGNORECASE,
)


def _normalize_model_tag(model_name: str) -> str:
    """Normalize an Ollama/OpenAI model tag for exact or ':latest' suffix matching."""
    normalized = model_name.strip().lower()
    if normalized.endswith(":latest"):
        return normalized[: -len(":latest")]
    return normalized


def _extract_first_balanced_json_object(text: str) -> str | None:
    """Extract the first complete balanced {...} JSON object from text, respecting strings."""
    start = text.find("{")
    if start == -1:
        return None
    depth = 0
    in_string = False
    escape = False
    for idx in range(start, len(text)):
        ch = text[idx]
        if in_string:
            if escape:
                escape = False
            elif ch == "\\":
                escape = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"':
            in_string = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start : idx + 1]
    return None


class VisionProviderError(RuntimeError):
    """Raised when a Vision provider fails healthcheck or request execution."""


@runtime_checkable
class VisionProvider(Protocol):
    """Protocol implemented by all Vision tagging backends."""

    def healthcheck(self) -> None:
        """Verify provider readiness before batch processing begins."""
        ...

    def classify_image(self, webp_bytes: bytes, prompt: str) -> str:
        """Classify a WebP image and return the raw text response from the model."""
        ...


@dataclass(frozen=True, slots=True)
class VisionTagResult:
    """Fail-closed classification outcome ready to persist into SQLite."""

    category: Category
    season: Season
    color_primary: str
    style: Style
    review_state: ReviewState
    review_reason: str | None
    ai_confidence: float | None
    notes: str = ""


def _fallback_needs_review(reason: str) -> VisionTagResult:
    """Build the canonical fail-closed fallback record when tagging cannot be trusted."""
    return VisionTagResult(
        category="other",
        season="all_season",
        color_primary="unknown",
        style="casual",
        review_state="needs_review",
        review_reason=reason,
        ai_confidence=None,
        notes="",
    )


def strip_markdown_code_fences(raw_text: str) -> str:
    """Extract JSON from optional markdown fences or preamble around a balanced {...} object."""
    stripped = raw_text.strip()
    match = _CODE_FENCE_RE.search(stripped)
    candidate = match.group("body").strip() if match else stripped
    if candidate.startswith("```") and candidate.endswith("```"):
        lines = candidate.splitlines()
        if len(lines) >= 2:
            candidate = "\n".join(lines[1:-1]).strip()
    if candidate.startswith("{") and candidate.endswith("}"):
        return candidate
    extracted = _extract_first_balanced_json_object(candidate)
    return extracted if extracted is not None else candidate


class LocalOpenAICompatProvider:
    """Local OpenAI-compatible Vision provider (Ollama / LM Studio on Windows 11).

    Never falls back to any cloud service on error.
    """

    def __init__(
        self,
        *,
        base_url: str,
        model: str,
        timeout_seconds: float = DEFAULT_LOCAL_VISION_TIMEOUT_SECONDS,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not base_url.strip():
            raise ConfigError("LOCAL_VISION_BASE_URL must not be empty.")
        if not model.strip():
            raise ConfigError("LOCAL_VISION_MODEL must not be empty.")
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ConfigError(
                f"LOCAL_VISION_TIMEOUT_SEC must be a positive finite number, got {timeout_seconds}"
            )
        self.base_url = base_url.strip().rstrip("/")
        self.model = model.strip()
        self.timeout_seconds = timeout_seconds
        self._transport = transport

    def _client(self) -> httpx.Client:
        return httpx.Client(timeout=self.timeout_seconds, transport=self._transport)

    def healthcheck(self) -> None:
        """Verify local Vision server reachability and confirm self.model is installed."""
        url = f"{self.base_url}/models"
        try:
            with self._client() as client:
                response = client.get(url)
                response.raise_for_status()
        except httpx.HTTPError as exc:
            raise VisionProviderError(
                f"Local vision healthcheck failed at {url}: {exc}"
            ) from exc

        try:
            body = response.json()
        except (ValueError, json.JSONDecodeError) as exc:
            raise VisionProviderError(
                f"Local vision /models returned invalid JSON at {url}: {exc}"
            ) from exc

        if not isinstance(body, dict) or not isinstance(body.get("data"), list):
            raise VisionProviderError(
                f"Local vision /models returned unexpected payload structure at {url}."
            )

        available_models: list[str] = [
            str(entry["id"]).strip()
            for entry in body["data"]
            if isinstance(entry, dict) and isinstance(entry.get("id"), str) and entry["id"].strip()
        ]
        target_exact = self.model.strip().lower()
        target_normalized = _normalize_model_tag(self.model)
        is_installed = any(
            candidate.lower() == target_exact
            or _normalize_model_tag(candidate) == target_normalized
            for candidate in available_models
        )
        if not is_installed:
            raise VisionProviderError(
                f"Model '{self.model}' is not installed in Ollama. Run: ollama pull {self.model}"
            )

    def classify_image(self, webp_bytes: bytes, prompt: str) -> str:
        """Send a base64 WebP image to POST /chat/completions on the local endpoint."""
        url = f"{self.base_url}/chat/completions"
        encoded = base64.b64encode(webp_bytes).decode("ascii")
        payload: dict[str, Any] = {
            "model": self.model,
            "temperature": 0.0,
            "max_tokens": 256,
            "response_format": {"type": "json_object"},
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/webp;base64,{encoded}"},
                        },
                    ],
                }
            ],
        }
        with self._client() as client:
            response = client.post(url, json=payload)
            response.raise_for_status()
            body = response.json()

        try:
            content = body["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise VisionProviderError(
                f"Unexpected local chat/completions response structure: {exc}"
            ) from exc

        if isinstance(content, list):
            parts = [
                str(part.get("text", ""))
                for part in content
                if isinstance(part, dict) and "text" in part
            ]
            return "\n".join(parts).strip()
        if not isinstance(content, str):
            raise VisionProviderError(
                f"Local chat/completions returned non-text content: {type(content).__name__}"
            )
        return content


class CloudVisionProvider:
    """Cloud Vision provider supporting Gemini REST API or OpenAI-compatible cloud APIs.

    Requires CLOUD_VISION_API_KEY via environment/.env and fails fast when missing.
    """

    def __init__(
        self,
        *,
        api_key: str | None,
        base_url: str,
        model: str,
        timeout_seconds: float = DEFAULT_VISION_TIMEOUT_SECONDS,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not math.isfinite(timeout_seconds) or timeout_seconds <= 0:
            raise ConfigError(
                f"VISION_TIMEOUT_SEC must be a positive finite number, got {timeout_seconds}"
            )
        self._api_key = api_key.strip() if api_key and api_key.strip() else None
        self.base_url = base_url.strip().rstrip("/")
        self.model = model.strip()
        self.timeout_seconds = timeout_seconds
        self._transport = transport

    def _client(self) -> httpx.Client:
        return httpx.Client(timeout=self.timeout_seconds, transport=self._transport)

    def healthcheck(self) -> None:
        """Fail fast if CLOUD_VISION_API_KEY or endpoint configuration is missing."""
        if not self._api_key:
            raise ConfigError(
                "CLOUD_VISION_API_KEY is required for CloudVisionProvider (fail-fast)."
            )
        if not self.base_url:
            raise ConfigError("CLOUD_VISION_BASE_URL must not be empty.")
        if not self.model:
            raise ConfigError("CLOUD_VISION_MODEL must not be empty.")

    def _is_gemini_endpoint(self) -> bool:
        return "generativelanguage.googleapis.com" in self.base_url.lower()

    def classify_image(self, webp_bytes: bytes, prompt: str) -> str:
        """Classify a WebP image via Gemini generateContent or OpenAI-compatible endpoint."""
        self.healthcheck()
        assert self._api_key is not None  # Guaranteed by healthcheck().
        encoded = base64.b64encode(webp_bytes).decode("ascii")

        if self._is_gemini_endpoint():
            url = f"{self.base_url}/models/{self.model}:generateContent"
            headers = {
                "x-goog-api-key": self._api_key,
                "Content-Type": "application/json",
            }
            payload: dict[str, Any] = {
                "contents": [
                    {
                        "parts": [
                            {"text": prompt},
                            {
                                "inline_data": {
                                    "mime_type": "image/webp",
                                    "data": encoded,
                                }
                            },
                        ]
                    }
                ],
                "generationConfig": {
                    "temperature": 0.0,
                    "responseMimeType": "application/json",
                },
            }
            with self._client() as client:
                response = client.post(url, headers=headers, json=payload)
                response.raise_for_status()
                body = response.json()

            try:
                parts = body["candidates"][0]["content"]["parts"]
                text_parts = [
                    str(part["text"])
                    for part in parts
                    if isinstance(part, dict) and "text" in part
                ]
            except (KeyError, IndexError, TypeError) as exc:
                raise VisionProviderError(
                    f"Unexpected Gemini generateContent response structure: {exc}"
                ) from exc

            if not text_parts:
                raise VisionProviderError("Gemini generateContent returned empty text parts.")
            return "\n".join(text_parts).strip()

        url = f"{self.base_url}/chat/completions"
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": self.model,
            "temperature": 0.0,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/webp;base64,{encoded}"},
                        },
                    ],
                }
            ],
        }
        with self._client() as client:
            response = client.post(url, headers=headers, json=payload)
            response.raise_for_status()
            body = response.json()

        try:
            content = body["choices"][0]["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise VisionProviderError(
                f"Unexpected cloud chat/completions response structure: {exc}"
            ) from exc

        if not isinstance(content, str):
            raise VisionProviderError(
                f"Cloud chat/completions returned non-text content: {type(content).__name__}"
            )
        return content


class MockVisionProvider:
    """Deterministic zero-network Vision provider for --dry-run, mock ingest, and pytest."""

    _MOCK_TEMPLATES: tuple[dict[str, Any], ...] = (
        {
            "category": "tshirt",
            "season": "all_season",
            "color_primary": "navy",
            "style": "casual",
            "ai_confidence": 0.94,
            "notes": "mock_deterministic",
        },
        {
            "category": "jeans_pants",
            "season": "all_season",
            "color_primary": "indigo",
            "style": "casual",
            "ai_confidence": 0.91,
            "notes": "mock_deterministic",
        },
        {
            "category": "sweater_hoodie",
            "season": "winter",
            "color_primary": "charcoal",
            "style": "casual",
            "ai_confidence": 0.89,
            "notes": "mock_deterministic",
        },
        {
            "category": "shoes",
            "season": "transitional",
            "color_primary": "white",
            "style": "smart_casual",
            "ai_confidence": 0.92,
            "notes": "mock_deterministic",
        },
    )

    def healthcheck(self) -> None:
        """Mock provider is always ready with zero network calls."""
        return None

    def classify_image(self, webp_bytes: bytes, prompt: str) -> str:
        """Return a deterministic valid VisionTagPayload JSON string derived from bytes."""
        del prompt  # Unused in deterministic mock mode.
        digest = hashlib.sha256(webp_bytes).digest()
        template = self._MOCK_TEMPLATES[digest[0] % len(self._MOCK_TEMPLATES)]
        return json.dumps(template, sort_keys=True)


class FailClosedVisionTagger:
    """Wrap any VisionProvider with strict JSON parsing, schema validation, and fail-closed tags."""

    def __init__(
        self,
        provider: VisionProvider,
        *,
        min_confidence: float = 0.70,
        prompt: str = DEFAULT_VISION_PROMPT,
    ) -> None:
        if not (0.0 <= min_confidence <= 1.0):
            raise ConfigError(f"min_confidence must be within [0.0, 1.0], got {min_confidence}")
        self.provider = provider
        self.min_confidence = min_confidence
        self.prompt = prompt

    def tag_image(self, webp_bytes: bytes, *, context_id: str = "") -> VisionTagResult:
        """Classify WebP bytes fail-closed, never raising unhandled tagging errors."""
        try:
            raw_response = self.provider.classify_image(webp_bytes, self.prompt)
        except (httpx.TimeoutException, TimeoutError) as exc:
            logger.error(
                "Vision tagging timeout: context_id=%s error=%s",
                context_id,
                exc,
            )
            return _fallback_needs_review("vision_timeout")
        except httpx.HTTPStatusError as exc:
            status_code = exc.response.status_code if exc.response is not None else "unknown"
            logger.error(
                "Vision tagging HTTP error: context_id=%s status=%s error=%s",
                context_id,
                status_code,
                exc,
            )
            return _fallback_needs_review(f"vision_http_error_{status_code}")
        except (httpx.RequestError, VisionProviderError) as exc:
            logger.error(
                "Vision provider transport/protocol error: context_id=%s error=%s",
                context_id,
                exc,
            )
            return _fallback_needs_review(f"vision_provider_error: {type(exc).__name__}")
        except Exception as exc:
            logger.exception(
                "Unexpected vision provider failure: context_id=%s error=%s",
                context_id,
                exc,
            )
            return _fallback_needs_review(f"vision_unexpected_error: {type(exc).__name__}")

        cleaned_text = strip_markdown_code_fences(raw_response)
        try:
            parsed = json.loads(cleaned_text)
        except json.JSONDecodeError as exc:
            logger.error(
                "Vision returned invalid JSON: context_id=%s error=%s",
                context_id,
                exc,
            )
            return _fallback_needs_review("invalid_json")

        if not isinstance(parsed, dict):
            logger.error(
                "Vision returned non-object JSON payload: context_id=%s type=%s",
                context_id,
                type(parsed).__name__,
            )
            return _fallback_needs_review("invalid_json_type")

        try:
            payload = VisionTagPayload.model_validate(parsed)
        except ValidationError as exc:
            first_err = exc.errors()[0] if exc.errors() else {}
            loc = ".".join(str(part) for part in first_err.get("loc", ())) or "payload"
            logger.error(
                "Vision payload failed schema validation: context_id=%s field=%s error=%s",
                context_id,
                loc,
                exc,
            )
            return _fallback_needs_review(f"schema_validation_error:{loc}")

        if payload.ai_confidence < self.min_confidence:
            logger.warning(
                "Vision classification below confidence threshold: context_id=%s "
                "confidence=%.3f threshold=%.3f",
                context_id,
                payload.ai_confidence,
                self.min_confidence,
            )
            return VisionTagResult(
                category=payload.category,
                season=payload.season,
                color_primary=payload.color_primary,
                style=payload.style,
                review_state="needs_review",
                review_reason="low_confidence",
                ai_confidence=payload.ai_confidence,
                notes=payload.notes,
            )

        return VisionTagResult(
            category=payload.category,
            season=payload.season,
            color_primary=payload.color_primary,
            style=payload.style,
            review_state="ok",
            review_reason=None,
            ai_confidence=payload.ai_confidence,
            notes=payload.notes,
        )


def create_vision_provider(
    config: AppConfig,
    *,
    provider_override: str | None = None,
) -> VisionProvider:
    """Instantiate the explicitly selected VisionProvider without silent fallback."""
    selected = validate_provider_preflight(
        config,
        provider_override=provider_override,
        dry_run=False,
    )
    if selected == "local":
        return LocalOpenAICompatProvider(
            base_url=config.local_vision_base_url,
            model=config.local_vision_model,
            timeout_seconds=config.local_vision_timeout_seconds,
        )
    if selected == "cloud":
        provider = CloudVisionProvider(
            api_key=config.cloud_vision_api_key,
            base_url=config.cloud_vision_base_url,
            model=config.cloud_vision_model,
            timeout_seconds=config.vision_timeout_seconds,
        )
        provider.healthcheck()
        return provider
    if selected == "mock":
        return MockVisionProvider()
    raise ConfigError(f"Unsupported vision provider: {selected!r}")
