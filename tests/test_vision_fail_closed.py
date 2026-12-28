"""Offline tests for FailClosedVisionTagger and fail-fast provider validation."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from cli.config import ConfigError, load_config, validate_provider_preflight
from cli.vision_client import (
    CloudVisionProvider,
    FailClosedVisionTagger,
    LocalOpenAICompatProvider,
    VisionProviderError,
    create_vision_provider,
)


class _StubProvider:
    """Deterministic stub implementing VisionProvider for fail-closed unit tests."""

    def __init__(self, *, response: str | None = None, error: Exception | None = None) -> None:
        self._response = response
        self._error = error

    def healthcheck(self) -> None:
        return None

    def classify_image(self, webp_bytes: bytes, prompt: str) -> str:
        del webp_bytes, prompt
        if self._error is not None:
            raise self._error
        assert self._response is not None
        return self._response


def test_valid_json_including_markdown_fences() -> None:
    """Valid JSON wrapped in markdown code fences must parse into review_state='ok'."""
    fenced_payload = (
        "```json\n"
        + json.dumps(
            {
                "category": "shirt_polo",
                "season": "transitional",
                "color_primary": "Olive",
                "style": "smart_casual",
                "ai_confidence": 0.91,
                "notes": "cotton polo",
            }
        )
        + "\n```"
    )
    tagger = FailClosedVisionTagger(_StubProvider(response=fenced_payload), min_confidence=0.70)
    result = tagger.tag_image(b"fake-webp", context_id="item1")

    assert result.review_state == "ok"
    assert result.review_reason is None
    assert result.category == "shirt_polo"
    assert result.season == "transitional"
    assert result.color_primary == "olive"
    assert result.style == "smart_casual"
    assert result.ai_confidence == pytest.approx(0.91)


def test_invalid_json_falls_back_to_needs_review() -> None:
    """Malformed JSON must fail closed to fallback values and review_state='needs_review'."""
    tagger = FailClosedVisionTagger(
        _StubProvider(response="This is definitely not JSON {broken"),
        min_confidence=0.70,
    )
    result = tagger.tag_image(b"fake-webp", context_id="item2")

    assert result.review_state == "needs_review"
    assert result.review_reason == "invalid_json"
    assert result.category == "other"
    assert result.season == "all_season"
    assert result.color_primary == "unknown"
    assert result.style == "casual"
    assert result.ai_confidence is None


def test_invalid_category_falls_back_to_needs_review() -> None:
    """Out-of-schema category values must trigger Pydantic validation fail-closed fallback."""
    bad_category_json = json.dumps(
        {
            "category": "spacesuit",
            "season": "winter",
            "color_primary": "silver",
            "style": "casual",
            "ai_confidence": 0.99,
        }
    )
    tagger = FailClosedVisionTagger(_StubProvider(response=bad_category_json), min_confidence=0.70)
    result = tagger.tag_image(b"fake-webp", context_id="item3")

    assert result.review_state == "needs_review"
    assert result.review_reason is not None
    assert result.review_reason.startswith("schema_validation_error")
    assert result.category == "other"
    assert result.color_primary == "unknown"


def test_low_confidence_preserves_tags_but_marks_needs_review() -> None:
    """Valid low-confidence payloads must preserve tags and set review_reason='low_confidence'."""
    low_conf_json = json.dumps(
        {
            "category": "outerwear",
            "season": "winter",
            "color_primary": "black",
            "style": "casual",
            "ai_confidence": 0.48,
            "notes": "dim lighting",
        }
    )
    tagger = FailClosedVisionTagger(_StubProvider(response=low_conf_json), min_confidence=0.70)
    result = tagger.tag_image(b"fake-webp", context_id="item4")

    assert result.review_state == "needs_review"
    assert result.review_reason == "low_confidence"
    assert result.category == "outerwear"
    assert result.season == "winter"
    assert result.color_primary == "black"
    assert result.style == "casual"
    assert result.ai_confidence == pytest.approx(0.48)


def test_timeout_falls_back_to_needs_review() -> None:
    """Network timeouts must fail closed to needs_review with review_reason='vision_timeout'."""
    timeout_exc = httpx.ReadTimeout("timed out waiting for vision model")
    tagger = FailClosedVisionTagger(_StubProvider(error=timeout_exc), min_confidence=0.70)
    result = tagger.tag_image(b"fake-webp", context_id="item5")

    assert result.review_state == "needs_review"
    assert result.review_reason == "vision_timeout"
    assert result.category == "other"
    assert result.color_primary == "unknown"


def test_cloud_provider_fails_fast_without_api_key(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Selecting cloud without CLOUD_VISION_API_KEY must raise ConfigError fail-fast."""
    monkeypatch.delenv("CLOUD_VISION_API_KEY", raising=False)
    monkeypatch.setenv("VISION_PROVIDER", "cloud")

    config = load_config(project_root=tmp_path, load_dotenv_file=False)

    with pytest.raises(ConfigError, match="CLOUD_VISION_API_KEY"):
        validate_provider_preflight(config, provider_override="cloud", dry_run=False)

    with pytest.raises(ConfigError, match="CLOUD_VISION_API_KEY"):
        create_vision_provider(config, provider_override="cloud")

    direct_cloud = CloudVisionProvider(
        api_key=None,
        base_url="https://generativelanguage.googleapis.com/v1beta",
        model="gemini-2.5-flash",
    )
    with pytest.raises(ConfigError, match="CLOUD_VISION_API_KEY"):
        direct_cloud.healthcheck()


def test_local_provider_does_not_fallback_to_cloud() -> None:
    """LocalOpenAICompatProvider must raise VisionProviderError directly on /models failure."""
    transport = httpx.MockTransport(lambda request: httpx.Response(503, request=request))
    local_provider = LocalOpenAICompatProvider(
        base_url="http://127.0.0.1:11434/v1",
        model="qwen2.5vl:7b",
        transport=transport,
    )
    with pytest.raises(VisionProviderError, match="healthcheck failed"):
        local_provider.healthcheck()


def test_local_provider_honors_local_vision_timeout_sec_and_precedence(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """Local provider must honor LOCAL_VISION_TIMEOUT_SEC > VISION_TIMEOUT_SEC > default 120.0."""
    for env_key in (
        "LOCAL_VISION_TIMEOUT_SEC",
        "LOCAL_VISION_TIMEOUT_SECONDS",
        "VISION_TIMEOUT_SEC",
        "VISION_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(env_key, raising=False)
    monkeypatch.setenv("VISION_PROVIDER", "local")

    # 1) No timeout env vars -> local defaults to 120.0s (not 30.0s)
    default_cfg = load_config(project_root=tmp_path, load_dotenv_file=False)
    default_provider = create_vision_provider(default_cfg, provider_override="local")
    assert isinstance(default_provider, LocalOpenAICompatProvider)
    assert default_provider.timeout_seconds == pytest.approx(120.0)
    assert default_cfg.vision_timeout_seconds == pytest.approx(30.0)

    # 2) VISION_TIMEOUT_SEC fallback when LOCAL_VISION_TIMEOUT_SEC is unset
    monkeypatch.setenv("VISION_TIMEOUT_SEC", "75")
    fallback_cfg = load_config(project_root=tmp_path, load_dotenv_file=False)
    fallback_provider = create_vision_provider(fallback_cfg, provider_override="local")
    assert isinstance(fallback_provider, LocalOpenAICompatProvider)
    assert fallback_provider.timeout_seconds == pytest.approx(75.0)

    # 3) LOCAL_VISION_TIMEOUT_SEC takes highest priority for local provider (e.g. Ollama cold start)
    monkeypatch.setenv("LOCAL_VISION_TIMEOUT_SEC", "180")
    monkeypatch.setenv("VISION_TIMEOUT_SECONDS", "30")
    local_cfg = load_config(project_root=tmp_path, load_dotenv_file=False)
    local_provider = create_vision_provider(local_cfg, provider_override="local")
    assert isinstance(local_provider, LocalOpenAICompatProvider)
    assert local_provider.timeout_seconds == pytest.approx(180.0)

    # 4) Fail-closed validation rejects non-positive or non-finite timeout values
    for bad_value in ("0", "-15", "nan", "inf", "not-a-number"):
        monkeypatch.setenv("LOCAL_VISION_TIMEOUT_SEC", bad_value)
        with pytest.raises(ConfigError, match="LOCAL_VISION_TIMEOUT_SEC"):
            load_config(project_root=tmp_path, load_dotenv_file=False)
