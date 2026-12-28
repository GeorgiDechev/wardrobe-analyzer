"""Offline tests for FailClosedVisionTagger and fail-fast provider validation."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest

from cli.config import ConfigError, load_config, validate_provider_preflight
from cli.db import WardrobeDB
from cli.image_proc import compute_file_sha256, derive_garment_id
from cli.main import _run_live_ingest
from cli.schemas import Garment, utc_now_iso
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


def test_local_provider_healthcheck_verifies_model_is_installed() -> None:
    """healthcheck() must fail fast when model is absent from /v1/models and handle :latest."""
    models_response = {
        "data": [
            {"id": "qwen2.5vl:7b"},
            {"id": "llava:latest"},
        ]
    }
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, json=models_response, request=request)
    )

    missing_provider = LocalOpenAICompatProvider(
        base_url="http://127.0.0.1:11434/v1",
        model="qwen2.5vl:3b",
        transport=transport,
    )
    with pytest.raises(
        VisionProviderError,
        match=r"Model 'qwen2\.5vl:3b' is not installed in Ollama\. Run: ollama pull qwen2\.5vl:3b",
    ):
        missing_provider.healthcheck()

    exact_provider = LocalOpenAICompatProvider(
        base_url="http://127.0.0.1:11434/v1",
        model="qwen2.5vl:7b",
        transport=transport,
    )
    exact_provider.healthcheck()

    latest_normalized = LocalOpenAICompatProvider(
        base_url="http://127.0.0.1:11434/v1",
        model="llava",
        transport=transport,
    )
    latest_normalized.healthcheck()


def test_local_provider_classify_image_sends_response_format_and_max_tokens() -> None:
    """classify_image() payload must include response_format json_object and max_tokens=256."""
    captured_payload: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_payload.update(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "category": "activewear",
                                    "season": "all_season",
                                    "color_primary": "black",
                                    "style": "sport",
                                    "ai_confidence": 0.9,
                                    "notes": "",
                                }
                            )
                        }
                    }
                ]
            },
            request=request,
        )

    provider = LocalOpenAICompatProvider(
        base_url="http://127.0.0.1:11434/v1",
        model="qwen2.5vl:3b",
        transport=httpx.MockTransport(handler),
    )
    content = provider.classify_image(b"RIFF\x00\x00\x00\x00WEBP", "prompt")
    assert json.loads(content)["category"] == "activewear"
    assert captured_payload["response_format"] == {"type": "json_object"}
    assert captured_payload["max_tokens"] == 256


def test_json_extraction_handles_preamble_and_fences_without_masking_broken_json() -> None:
    """Model preamble before ```json``` or balanced {...} parses cleanly; broken JSON fails."""
    fenced_with_preamble = (
        "Sure! Here is the classification result for the garment:\n"
        "```json\n"
        '{"category": "jeans_pants", "season": "all_season", "color_primary": "navy", '
        '"style": "sport", "ai_confidence": 0.88, "notes": "joggers"}\n'
        "```\n"
        "Hope that helps!"
    )
    raw_with_preamble = (
        'Result: {"category": "shorts", "season": "summer", "color_primary": "grey", '
        '"style": "sport", "ai_confidence": 0.84, "notes": "gym {shorts}"} done.'
    )

    r1 = FailClosedVisionTagger(_StubProvider(response=fenced_with_preamble)).tag_image(b"x")
    assert r1.review_state == "ok"
    assert r1.category == "jeans_pants"
    assert r1.style == "sport"

    r2 = FailClosedVisionTagger(_StubProvider(response=raw_with_preamble)).tag_image(b"x")
    assert r2.review_state == "ok"
    assert r2.category == "shorts"
    assert r2.notes == "gym {shorts}"

    broken = 'Here is output: {"category": "tshirt", "season": "summer"'
    r3 = FailClosedVisionTagger(_StubProvider(response=broken)).tag_image(b"x")
    assert r3.review_state == "needs_review"
    assert r3.review_reason == "invalid_json"


def test_retry_needs_review_recovers_row_with_empty_image_rel_path(tmp_path: Path) -> None:
    """--retry-needs-review must convert & classify existing DB rows with empty image_rel_path."""
    from PIL import Image

    data_dir = tmp_path / "data"
    inbox_dir = data_dir / "raw_inbox"
    media_dir = data_dir / "media_webp"
    db_path = data_dir / "wardrobe.db"
    inbox_dir.mkdir(parents=True, exist_ok=True)

    photo = inbox_dir / "recovered.jpg"
    Image.new("RGB", (320, 240), color=(20, 30, 80)).save(photo, format="JPEG", quality=85)
    digest = compute_file_sha256(photo)
    gid = derive_garment_id(digest)
    now = utc_now_iso()

    db = WardrobeDB(db_path)
    db.init_schema()
    db.insert_garment_idempotent(
        Garment(
            id=gid,
            file_sha256=digest,
            image_rel_path="",
            category="other",
            season="all_season",
            color_primary="unknown",
            style="casual",
            status="active",
            review_state="needs_review",
            review_reason="image_processing_error: transient failure",
            ai_confidence=None,
            notes="source_file=recovered.jpg",
            created_at=now,
            updated_at=now,
        )
    )

    cfg = load_config(project_root=tmp_path, load_dotenv_file=False)
    report = _run_live_ingest(
        config=cfg,
        provider_override="mock",
        inbox_dir=inbox_dir,
        media_webp_dir=media_dir,
        db_path=db_path,
        retry_needs_review=True,
    )
    assert report.duplicate_items == 1
    assert report.retried_items == 1

    recovered = db.get_by_id(gid)
    assert recovered is not None
    assert recovered.image_rel_path == f"media_webp/{gid}.webp"
    assert (media_dir / f"{gid}.webp").is_file()
    assert recovered.review_state == "ok"
