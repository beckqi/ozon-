"""Minimal single-image LingkeAI generation flow.

The MVP deliberately keeps the caller supplied API key in memory only.  It is
captured by the generation task for the lifetime of that request and is never
written to the database, config files, job snapshots, or logs.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import re
import time
import uuid
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field

from apps.api.lib.generation_jobs import imagegen_output_dir
from services.editor.foreground import (
    ForegroundMask,
    ForegroundUnavailableError,
    composite_locked_product,
    extract_foreground_mask,
)
from services.editor.image_quality import ImageQualityResult, score_generated_image
from services.editor.style_catalog import (
    AUTO_STYLE_ID,
    STYLE_BY_ID,
    STYLE_PRESETS,
    recommend_styles,
)
from services.editor.text_layout import (
    TextLayoutOptions,
    TextPosition,
    TextTemplate,
    render_confirmed_texts,
)
from services.providers._http import make_session
from services.providers.image_generation import UniversalImageGenerationAdapter

router = APIRouter(prefix="/api/mvp", tags=["mvp"])

_MAX_IMAGE_BYTES = 10 * 1024 * 1024
_MAX_IMAGE_PIXELS = 40_000_000
_LINKAI_BASE_URL = "https://api.lk888.ai/api"
_MODEL = "gpt-image-2"
_MAX_RUNNING_JOBS = 2

MvpJobStatus = Literal["queued", "running", "paused", "succeeded", "partial", "failed"]
MvpOcrStatus = Literal["pending", "ready", "empty", "unavailable"]
MvpTextMode = Literal["template", "ai"]


@dataclass(slots=True)
class _MvpJob:
    job_id: str
    status: MvpJobStatus
    progress: int
    stage: str
    stage_label: str
    source_path: Path
    source_mime: str
    prompt: str
    style: str
    angle: str
    fidelity: str
    created_at: str
    count: int
    output_paths: list[Path] = field(default_factory=list)
    clean_output_paths: list[Path] = field(default_factory=list)
    recognized_texts: list[str] = field(default_factory=list)
    ocr_status: MvpOcrStatus = "pending"
    ocr_confirmed: bool = False
    identity_lock_mode: Literal["prompt", "pixel"] = "prompt"
    identity_lock_coverage: float | None = None
    mask_path: Path | None = None
    text_rendered: bool = False
    auto_retry: bool = False
    retry_count: int = 0
    text_mode: MvpTextMode = "ai"
    text_template: TextTemplate = "auto"
    text_position: TextPosition = "auto"
    text_scale: int = 100
    text_accent_color: str = "#e5483f"
    text_panel_opacity: int = 82
    ai_text_retry: bool = True
    text_retry_count: int = 0
    quality_scores: list[ImageQualityResult] = field(default_factory=list)
    error_message: str | None = None
    pause_requested: bool = False
    resolution: str = "2K"
    quality: str = "medium"


class MvpStyleRecommendationOut(BaseModel):
    style: str
    label: str
    reason: str


class MvpOcrOut(BaseModel):
    status: MvpOcrStatus
    texts: list[str]
    confirmed: bool = False
    detected_category: str = "通用商品"
    style_recommendations: list[MvpStyleRecommendationOut] = Field(default_factory=list)


class MvpQualityOut(BaseModel):
    index: int
    overall: int
    product_similarity: int
    color_consistency: int
    visual_change: int
    text_accuracy: int | None
    decision: Literal["pass", "review", "replace"]
    notes: list[str]


class MvpJobOut(BaseModel):
    job_id: str
    status: MvpJobStatus
    progress: int
    stage: str
    stage_label: str
    source_url: str
    output_url: str | None
    output_urls: list[str]
    ocr: MvpOcrOut
    quality_scores: list[MvpQualityOut]
    identity_lock: bool
    identity_lock_mode: Literal["prompt", "pixel"]
    identity_lock_coverage: float | None
    mask_url: str | None
    text_rendered: bool
    auto_retry: bool
    retry_count: int
    text_mode: MvpTextMode
    text_template: TextTemplate
    text_position: TextPosition
    text_scale: int
    text_accent_color: str
    text_panel_opacity: int
    ai_text_retry: bool
    text_retry_count: int
    can_rerender_text: bool
    archive_url: str | None
    error_message: str | None
    effective_prompt: str
    style: str
    angle: str
    fidelity: str
    count: int
    created_at: str


class MvpRerenderTextIn(BaseModel):
    texts: list[str] = Field(max_length=30)
    template: TextTemplate = "auto"
    position: TextPosition = "auto"
    scale: int = Field(default=100, ge=70, le=140)
    accent_color: str = Field(default="#e5483f", pattern=r"^#[0-9a-fA-F]{6}$")
    panel_opacity: int = Field(default=82, ge=0, le=100)


@dataclass(frozen=True, slots=True)
class _LingkePreflight:
    pixel_size: str
    balance: float | None
    generation_mode: Literal["edit", "media"]
    declared_params: frozenset[str]


class _LingkeApiError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        error_code: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code


_JOBS: dict[str, _MvpJob] = {}
_TASKS: dict[str, asyncio.Task[None]] = {}
_RUNNING_LIMIT = asyncio.Semaphore(_MAX_RUNNING_JOBS)

_STYLE_PROMPTS = {preset.style_id: preset.prompt for preset in STYLE_PRESETS}

_ANGLE_PROMPTS = {
    "original": "严格保持参考图中的商品朝向、透视和摆放角度",
    "slight-left": "仅在信息充分时将商品轻微向左转约 5 至 10 度；不得虚构看不到的结构",
    "slight-right": "仅在信息充分时将商品轻微向右转约 5 至 10 度；不得虚构看不到的结构",
    "top-down": "仅在参考图足以支持时采用轻微俯拍视角；否则保持原角度，禁止猜测商品背面或内部",
}

_FIDELITY_PROMPTS = {
    "strict": "最高保真：商品本体原则上不重画，只改背景、灯光、留白和外围排版",
    "balanced": "高保真：允许轻微优化光影和透视，但商品结构、包装、颜色、数量与标签必须一致",
    "creative": (
        "创意构图：可明显改造场景和氛围，但商品身份、结构、包装、颜色、数量与标签仍必须一致"
    ),
}

_MIME_EXTENSIONS = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}


def _job_out(job: _MvpJob) -> MvpJobOut:
    output_urls = [
        f"/api/mvp/jobs/{job.job_id}/outputs/{index}"
        for index in range(1, len(job.output_paths) + 1)
    ]
    return MvpJobOut(
        job_id=job.job_id,
        status=job.status,
        progress=job.progress,
        stage=job.stage,
        stage_label=job.stage_label,
        source_url=f"/api/mvp/jobs/{job.job_id}/source",
        output_url=output_urls[0] if output_urls else None,
        output_urls=output_urls,
        ocr=MvpOcrOut(
            status=job.ocr_status,
            texts=job.recognized_texts,
            confirmed=job.ocr_confirmed,
        ),
        quality_scores=[
            MvpQualityOut(
                index=index,
                overall=score.overall,
                product_similarity=score.product_similarity,
                color_consistency=score.color_consistency,
                visual_change=score.visual_change,
                text_accuracy=score.text_accuracy,
                decision=score.decision,
                notes=list(score.notes),
            )
            for index, score in enumerate(job.quality_scores, start=1)
        ],
        identity_lock=True,
        identity_lock_mode=job.identity_lock_mode,
        identity_lock_coverage=job.identity_lock_coverage,
        mask_url=f"/api/mvp/jobs/{job.job_id}/mask" if job.mask_path else None,
        text_rendered=job.text_rendered,
        auto_retry=job.auto_retry,
        retry_count=job.retry_count,
        text_mode=job.text_mode,
        text_template=job.text_template,
        text_position=job.text_position,
        text_scale=job.text_scale,
        text_accent_color=job.text_accent_color,
        text_panel_opacity=job.text_panel_opacity,
        ai_text_retry=job.ai_text_retry,
        text_retry_count=job.text_retry_count,
        can_rerender_text=(
            job.text_mode == "template"
            and bool(job.clean_output_paths)
            and bool(job.recognized_texts)
        ),
        archive_url=(
            f"/api/mvp/jobs/{job.job_id}/archive"
            if job.output_paths
            else None
        ),
        error_message=job.error_message,
        effective_prompt=job.prompt,
        style=job.style,
        angle=job.angle,
        fidelity=job.fidelity,
        count=job.count,
        created_at=job.created_at,
    )


def _quality_payload(score: ImageQualityResult) -> dict[str, Any]:
    return {
        "overall": score.overall,
        "product_similarity": score.product_similarity,
        "color_consistency": score.color_consistency,
        "visual_change": score.visual_change,
        "text_accuracy": score.text_accuracy,
        "decision": score.decision,
        "notes": list(score.notes),
    }


def _persist_job(job: _MvpJob) -> None:
    """Persist recoverable job metadata without ever including the API key."""

    payload = {
        "version": 1,
        "job_id": job.job_id,
        "status": job.status,
        "progress": job.progress,
        "stage": job.stage,
        "stage_label": job.stage_label,
        "source_file": job.source_path.name,
        "source_mime": job.source_mime,
        "prompt": job.prompt,
        "style": job.style,
        "angle": job.angle,
        "fidelity": job.fidelity,
        "created_at": job.created_at,
        "count": job.count,
        "output_files": [path.name for path in job.output_paths],
        "clean_output_files": [path.name for path in job.clean_output_paths],
        "recognized_texts": job.recognized_texts,
        "ocr_status": job.ocr_status,
        "ocr_confirmed": job.ocr_confirmed,
        "identity_lock_mode": job.identity_lock_mode,
        "identity_lock_coverage": job.identity_lock_coverage,
        "mask_file": job.mask_path.name if job.mask_path else None,
        "text_rendered": job.text_rendered,
        "auto_retry": job.auto_retry,
        "retry_count": job.retry_count,
        "text_mode": job.text_mode,
        "text_template": job.text_template,
        "text_position": job.text_position,
        "text_scale": job.text_scale,
        "text_accent_color": job.text_accent_color,
        "text_panel_opacity": job.text_panel_opacity,
        "ai_text_retry": job.ai_text_retry,
        "text_retry_count": job.text_retry_count,
        "quality_scores": [_quality_payload(score) for score in job.quality_scores],
        "error_message": job.error_message,
        "pause_requested": job.pause_requested,
        "resolution": job.resolution,
        "quality": job.quality,
    }
    metadata_path = job.source_path.parent / "job.json"
    temporary_path = metadata_path.with_suffix(".json.tmp")
    temporary_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    temporary_path.replace(metadata_path)


def _load_quality(value: object) -> ImageQualityResult | None:
    if not isinstance(value, dict):
        return None
    try:
        decision = str(value.get("decision", "review"))
        if decision not in {"pass", "review", "replace"}:
            decision = "review"
        text_accuracy_value = value.get("text_accuracy")
        text_accuracy = (
            int(text_accuracy_value) if isinstance(text_accuracy_value, int) else None
        )
        return ImageQualityResult(
            overall=int(value.get("overall", 0)),
            product_similarity=int(value.get("product_similarity", 0)),
            color_consistency=int(value.get("color_consistency", 0)),
            visual_change=int(value.get("visual_change", 0)),
            text_accuracy=text_accuracy,
            decision=decision,  # type: ignore[arg-type]
            notes=tuple(str(note) for note in value.get("notes", []) if str(note)),
        )
    except (TypeError, ValueError):
        return None


def _load_job(job_id: str) -> _MvpJob | None:
    if re.fullmatch(r"mvp_[0-9a-f]{32}", job_id) is None:
        return None
    job_dir = imagegen_output_dir() / "mvp" / job_id
    metadata_path = job_dir / "job.json"
    try:
        payload = json.loads(metadata_path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return _load_legacy_job(job_id, job_dir)
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict) or payload.get("job_id") != job_id:
        return None

    source_file = Path(str(payload.get("source_file", "source.png"))).name
    output_files = payload.get("output_files", [])
    clean_output_files = payload.get("clean_output_files", [])
    quality_values = payload.get("quality_scores", [])
    quality_scores = [
        score
        for value in quality_values if isinstance(quality_values, list)
        if (score := _load_quality(value)) is not None
    ]
    status = str(payload.get("status", "failed"))
    if status not in {"queued", "running", "paused", "succeeded", "partial", "failed"}:
        status = "failed"
    error_message = payload.get("error_message")
    if status in {"queued", "running", "paused"}:
        status = "failed"
        error_message = "服务曾在生成过程中重启，请使用已保存的设置重新生成"

    mask_file = payload.get("mask_file")
    job = _MvpJob(
        job_id=job_id,
        status=status,  # type: ignore[arg-type]
        progress=int(payload.get("progress", 0)),
        stage=str(payload.get("stage", "failed")),
        stage_label=str(payload.get("stage_label", "历史任务")),
        source_path=job_dir / source_file,
        source_mime=str(payload.get("source_mime", "image/png")),
        prompt=str(payload.get("prompt", "")),
        style=str(payload.get("style", "clean-studio")),
        angle=str(payload.get("angle", "original")),
        fidelity=str(payload.get("fidelity", "strict")),
        created_at=str(payload.get("created_at", "")),
        count=int(payload.get("count", 1)),
        output_paths=[
            job_dir / Path(str(name)).name
            for name in output_files
            if isinstance(output_files, list)
        ],
        clean_output_paths=[
            job_dir / Path(str(name)).name
            for name in clean_output_files
            if isinstance(clean_output_files, list)
        ],
        recognized_texts=[
            str(text)
            for text in payload.get("recognized_texts", [])
            if isinstance(payload.get("recognized_texts"), list) and str(text)
        ],
        ocr_status=str(payload.get("ocr_status", "unavailable")),  # type: ignore[arg-type]
        ocr_confirmed=bool(payload.get("ocr_confirmed", False)),
        identity_lock_mode=str(payload.get("identity_lock_mode", "prompt")),  # type: ignore[arg-type]
        identity_lock_coverage=payload.get("identity_lock_coverage"),
        mask_path=job_dir / Path(str(mask_file)).name if mask_file else None,
        text_rendered=bool(payload.get("text_rendered", False)),
        auto_retry=bool(payload.get("auto_retry", False)),
        retry_count=int(payload.get("retry_count", 0)),
        text_mode=str(payload.get("text_mode", "template")),  # type: ignore[arg-type]
        text_template=str(payload.get("text_template", "auto")),  # type: ignore[arg-type]
        text_position=str(payload.get("text_position", "auto")),  # type: ignore[arg-type]
        text_scale=int(payload.get("text_scale", 100)),
        text_accent_color=str(payload.get("text_accent_color", "#e5483f")),
        text_panel_opacity=int(payload.get("text_panel_opacity", 82)),
        ai_text_retry=bool(payload.get("ai_text_retry", True)),
        text_retry_count=int(payload.get("text_retry_count", 0)),
        quality_scores=quality_scores,
        error_message=str(error_message) if error_message else None,
        pause_requested=False,
        resolution=str(payload.get("resolution", "2K")),
        quality=str(payload.get("quality", "medium")),
    )
    _JOBS[job_id] = job
    return job


def _load_legacy_job(job_id: str, job_dir: Path) -> _MvpJob | None:
    """Import pre-history MVP folders so their source images remain reusable."""

    if not job_dir.is_dir():
        return None
    source_path = next(
        (
            path
            for suffix in (".png", ".jpg", ".jpeg", ".webp")
            if (path := job_dir / f"source{suffix}").is_file()
        ),
        None,
    )
    if source_path is None:
        return None
    output_paths = sorted(job_dir.glob("result-*.png"))
    suffix_mime = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }
    succeeded = bool(output_paths)
    job = _MvpJob(
        job_id=job_id,
        status="succeeded" if succeeded else "failed",
        progress=100 if succeeded else 0,
        stage="completed" if succeeded else "failed",
        stage_label="已迁移的历史任务" if succeeded else "历史任务未完成",
        source_path=source_path,
        source_mime=suffix_mime.get(source_path.suffix.lower(), "image/png"),
        prompt="历史任务（自动迁移）",
        style="clean-studio",
        angle="original",
        fidelity="strict",
        created_at=datetime.fromtimestamp(job_dir.stat().st_mtime, UTC).isoformat(),
        count=max(1, len(output_paths)),
        output_paths=output_paths,
        ocr_status="unavailable",
        error_message=None if succeeded else "旧任务没有已完成的结果，可复用原图重新生成",
    )
    _JOBS[job_id] = job
    _persist_job(job)
    return job


def _get_job(job_id: str) -> _MvpJob | None:
    return _JOBS.get(job_id) or _load_job(job_id)


def _detect_texts_safely(image_bytes: bytes) -> tuple[MvpOcrStatus, list[str]]:
    """Run optional local OCR without making image generation depend on it."""

    from services.editor.ocr import OcrUnavailableError, detect_text_boxes

    try:
        boxes = detect_text_boxes(image_bytes)
    except (OcrUnavailableError, ModuleNotFoundError):
        return "unavailable", []
    except Exception:  # noqa: BLE001 - OCR is an optional best-effort enhancement
        return "unavailable", []

    texts: list[str] = []
    seen: set[str] = set()
    for box in boxes:
        text = box.text.strip()
        if not text or box.confidence < 0.45 or text in seen:
            continue
        seen.add(text)
        texts.append(text)
        if len(texts) >= 30:
            break
    return ("ready" if texts else "empty"), texts


def _append_ocr_guard(
    prompt: str,
    texts: list[str],
    *,
    confirmed: bool = False,
    text_mode: MvpTextMode = "ai",
) -> str:
    if not texts:
        return prompt
    protected = "；".join(texts)
    if confirmed:
        if text_mode == "ai":
            quoted = "、".join(f"“{text}”" for text in texts)
            return (
                f"{prompt}\n用户确认的最终上图文案依次为：{quoted}\n"
                "请由你完成与画面融合的高级电商文案排版。只能绘制上述文字，逐字逐符号完全一致；"
                "不得添加任何其他汉字、字母、数字、水印或近似乱码。标题层级清楚、留白克制、"
                "字体与背景风格协调，文字不得遮挡商品主体。生成后将通过 OCR 自动核对。"
            )
        return (
            f"{prompt}\n用户确认的最终上图文案：{protected}\n"
            "生成底图时不要绘制任何可见文字、字母、数字或乱码，并为后处理文字排版预留干净区域；"
            "确认文案将由程序在生成后精确排版。"
        )
    return (
        f"{prompt}\nOCR 识别出的受保护原文：{protected}\n"
        "这些文字只允许保持原样或从画面中移除，不得错写、改写或编造近似文字。"
    )


def _parse_confirmed_texts(value: str | None) -> list[str] | None:
    if value is None:
        return None
    try:
        raw = json.loads(value)
    except json.JSONDecodeError as exc:
        raise HTTPException(status_code=422, detail="确认文案格式错误") from exc
    if not isinstance(raw, list):
        raise HTTPException(status_code=422, detail="确认文案必须是文字列表")

    texts: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            raise HTTPException(status_code=422, detail="确认文案只能包含文字")
        text = item.strip()
        if not text or text in seen:
            continue
        if len(text) > 200:
            raise HTTPException(status_code=422, detail="单条确认文案不能超过 200 字")
        seen.add(text)
        texts.append(text)
    if len(texts) > 30 or sum(len(text) for text in texts) > 4_000:
        raise HTTPException(status_code=422, detail="确认文案数量或总长度超出限制")
    return texts


def _layout_options(job: _MvpJob) -> TextLayoutOptions:
    template = job.text_template
    if template == "auto":
        template = (
            "bestseller" if job.style in {"promotion", "seasonal"} else "minimal"
        )
    return TextLayoutOptions(
        template=template,
        position=job.text_position,
        scale=job.text_scale,
        accent_color=job.text_accent_color,
        panel_opacity=job.text_panel_opacity,
    )


def _quality_rank(
    score: ImageQualityResult, *, text_mode: MvpTextMode
) -> tuple[int, int, int, int]:
    text_priority = score.text_accuracy if score.text_accuracy is not None else -1
    if text_mode == "ai":
        return (
            text_priority,
            score.overall,
            score.product_similarity,
            score.visual_change,
        )
    return (
        score.overall,
        score.product_similarity,
        text_priority,
        score.visual_change,
    )


def _build_prompt(
    *, user_prompt: str, style: str, angle: str, fidelity: str
) -> str:
    custom = user_prompt.strip()
    lines = [
        "请基于输入的真实商品主图，重新设计一张 1:1 的拼多多商品主图。",
        _STYLE_PROMPTS[style],
        _ANGLE_PROMPTS[angle],
        _FIDELITY_PROMPTS[fidelity],
        (
            "商品保护规则：输入图是唯一事实来源。必须保留同一商品的轮廓、材质、包装、品牌、"
            "型号、规格、颜色、配件和数量；不得新增、删减、替换或重新设计商品。"
        ),
        (
            "文案规则：识别并保留图中可辨认的品牌、型号、规格、价格、数量和卖点，文字内容不得"
            "改写或杜撰；可以优化外围文案的字体、层级和位置。商品包装上的文字和标志必须保持原样。"
        ),
        (
            "画面规则：主体清楚、边缘自然、光影统一、背景与商品协调，适合移动端缩略图；不要水印、"
            "不要无关商品、不要虚构功能、不要加入未经要求的价格或促销承诺。"
        ),
    ]
    if custom:
        lines.append(f"用户补充要求：{custom}")
    lines.append("如补充要求与商品保护规则冲突，以商品保护规则为准。只输出最终成品图。")
    return "\n".join(lines)


def _validate_choice(value: str, choices: dict[str, str], field_name: str) -> str:
    normalized = value.strip()
    if normalized not in choices:
        raise HTTPException(
            status_code=422,
            detail=f"unsupported {field_name}: {normalized}",
        )
    return normalized


def _inspect_image(image_bytes: bytes, declared_mime: str | None) -> tuple[str, str]:
    if not image_bytes:
        raise HTTPException(status_code=422, detail="请选择一张商品图片")
    if len(image_bytes) > _MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="图片不能超过 10 MiB")
    try:
        with Image.open(io.BytesIO(image_bytes)) as image:
            width, height = image.size
            image_format = str(image.format or "").upper()
            image.verify()
    except (UnidentifiedImageError, OSError) as exc:
        raise HTTPException(status_code=415, detail="仅支持有效的 PNG、JPEG 或 WebP 图片") from exc
    if width * height > _MAX_IMAGE_PIXELS:
        raise HTTPException(status_code=413, detail="图片像素过大，请压缩后重试")
    detected = {
        "PNG": "image/png",
        "JPEG": "image/jpeg",
        "WEBP": "image/webp",
    }.get(image_format)
    if detected is None:
        raise HTTPException(status_code=415, detail="仅支持 PNG、JPEG 或 WebP 图片")
    if declared_mime and declared_mime.lower() not in {
        detected,
        "application/octet-stream",
    }:
        raise HTTPException(status_code=415, detail="图片格式与文件内容不一致")
    return detected, _MIME_EXTENSIONS[detected]


def _normalise_api_key(value: str) -> str:
    clean = value.strip()
    if clean[:7].lower() == "bearer ":
        clean = clean[7:].strip()
    return clean


def _scrub_secret_text(value: str) -> str:
    scrubbed = re.sub(r"(?i)bearer\s+[^\s,;]+", "Bearer [已隐藏]", value)
    return re.sub(r"(?:sk-|lk-)[A-Za-z0-9_-]{8,}", "[已隐藏]", scrubbed)


def _walk_values(payload: Any) -> list[Any]:
    values: list[Any] = []
    if isinstance(payload, dict):
        for value in payload.values():
            values.append(value)
            values.extend(_walk_values(value))
    elif isinstance(payload, list):
        for value in payload:
            values.append(value)
            values.extend(_walk_values(value))
    return values


def _first_named_value(payload: Any, names: set[str]) -> Any:
    if isinstance(payload, dict):
        for key, value in payload.items():
            if str(key).lower() in names:
                return value
        for value in payload.values():
            found = _first_named_value(value, names)
            if found is not None:
                return found
    elif isinstance(payload, list):
        for value in payload:
            found = _first_named_value(value, names)
            if found is not None:
                return found
    return None


def _lingke_error_from_response(response: Any, endpoint: str) -> _LingkeApiError:
    try:
        payload = response.json()
    except ValueError:
        payload = {}
    code = _first_named_value(payload, {"code", "type", "error_code"})
    detail = _first_named_value(payload, {"message", "msg", "detail"})
    safe_detail = _scrub_secret_text(
        str(detail or response.reason_phrase or "请求失败")
    )[:240]
    return _LingkeApiError(
        f"LingkeAI {endpoint} HTTP {response.status_code}: {safe_detail}",
        status_code=int(response.status_code),
        error_code=str(code) if code is not None else None,
    )


def _lingke_get_json(
    client: Any,
    endpoint: str,
    api_key: str,
    *,
    params: dict[str, str] | None = None,
) -> dict[str, Any]:
    response = client.get(
        f"{_LINKAI_BASE_URL}{endpoint}",
        headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
        params=params,
    )
    if response.status_code >= 400:
        raise _lingke_error_from_response(response, endpoint)
    try:
        payload = response.json()
    except ValueError as exc:
        raise _LingkeApiError(f"LingkeAI {endpoint} 返回了非 JSON 数据") from exc
    if not isinstance(payload, dict):
        raise _LingkeApiError(f"LingkeAI {endpoint} 返回格式异常")
    logical_code = payload.get("code")
    if isinstance(logical_code, int) and logical_code not in {0, 200}:
        detail = _first_named_value(payload, {"message", "msg", "detail"})
        raise _LingkeApiError(
            f"LingkeAI {endpoint}: {detail or logical_code}",
            status_code=logical_code if 400 <= logical_code <= 599 else None,
            error_code=str(logical_code),
        )
    return payload


def _lingke_post_json(
    client: Any,
    endpoint: str,
    api_key: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    response = client.post(
        f"{_LINKAI_BASE_URL}{endpoint}",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        },
        json=payload,
    )
    if response.status_code >= 400:
        raise _lingke_error_from_response(response, endpoint)
    try:
        result = response.json()
    except ValueError as exc:
        raise _LingkeApiError(f"LingkeAI {endpoint} 返回了非 JSON 数据") from exc
    if not isinstance(result, dict):
        raise _LingkeApiError(f"LingkeAI {endpoint} 返回格式异常")
    logical_code = result.get("code")
    if isinstance(logical_code, int) and logical_code not in {0, 200}:
        detail = _first_named_value(result, {"message", "msg", "detail"})
        raise _LingkeApiError(
            f"LingkeAI {endpoint}: {detail or logical_code}",
            status_code=logical_code if 400 <= logical_code <= 599 else None,
            error_code=str(logical_code),
        )
    return result


def _square_sizes(payload: dict[str, Any]) -> set[str]:
    sizes: set[str] = set()
    all_values = [payload, *_walk_values(payload)]
    for value in all_values:
        if not isinstance(value, str):
            continue
        for width, height in re.findall(r"(?<!\d)(\d{3,5})x(\d{3,5})(?!\d)", value):
            if width == height:
                sizes.add(f"{width}x{height}")
    return sizes


def _select_square_size(
    model_payload: dict[str, Any], guide_payload: dict[str, Any], resolution: str
) -> str:
    # Model-detail values are authoritative.  The global guide can contain
    # examples for unrelated models, so consult it only when the model payload
    # does not expose any square size.
    sizes = _square_sizes(model_payload) or _square_sizes(guide_payload)
    if not sizes:
        return "1024x1024"
    target = {"1K": 1024, "2K": 2048, "4K": 4096}[resolution]
    return min(
        sizes,
        key=lambda size: (
            abs(int(size.split("x", 1)[0]) - target),
            -int(size.split("x", 1)[0]),
        ),
    )


def _declared_model_params(model_payload: dict[str, Any]) -> frozenset[str]:
    supported = {
        "prompt",
        "size",
        "quality",
        "images",
        "image",
        "image_url",
        "input_image",
    }
    declared: set[str] = set()

    def visit(value: Any) -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                normalized_key = str(key).strip().lower()
                if normalized_key in supported:
                    declared.add(normalized_key)
                if normalized_key in {"name", "key", "field", "param"} and isinstance(
                    child, str
                ):
                    normalized_value = child.strip().lower()
                    if normalized_value in supported:
                        declared.add(normalized_value)
                visit(child)
        elif isinstance(value, list):
            for child in value:
                visit(child)

    visit(model_payload)
    return frozenset(declared)


def _preflight_lingke_sync(*, api_key: str, resolution: str) -> _LingkePreflight:
    with make_session(timeout=60.0, max_retries=1) as client:
        skills = _lingke_get_json(client, "/v1/skills", api_key)
        guide = _lingke_get_json(client, "/v1/skills/guide", api_key)
        model = _lingke_get_json(client, f"/v1/skills/models/{_MODEL}", api_key)
        balance_payload = _lingke_get_json(client, "/v1/skills/balance", api_key)

    contract_text = json.dumps(
        {"skills": skills, "guide": guide}, ensure_ascii=False
    ).lower()
    has_edit_generation = "images/edits" in contract_text
    has_media_generation = "media/generate" in contract_text
    generation_mode: Literal["edit", "media"]
    if has_edit_generation:
        generation_mode = "edit"
    elif has_media_generation:
        generation_mode = "media"
    else:
        # Local reference images need multipart upload.  The cached Lingke
        # guide documents /v1/images/edits for this model even when the compact
        # skills response omits route strings.
        generation_mode = "edit"

    availability = _first_named_value(model, {"available", "enabled"})
    if availability is False:
        raise _LingkeApiError(
            "当前 Key 没有 gpt-image-2 模型渠道权限",
            status_code=403,
            error_code="model_unavailable",
        )

    raw_balance = _first_named_value(
        balance_payload,
        {"balance", "remaining_balance", "remaining", "quota"},
    )
    balance = float(raw_balance) if isinstance(raw_balance, (int, float)) else None
    if balance is not None and balance <= 0:
        raise _LingkeApiError(
            "灵客 AI 账户余额不足",
            status_code=402,
            error_code="insufficient_balance",
        )
    return _LingkePreflight(
        pixel_size=_select_square_size(model, guide, resolution),
        balance=balance,
        generation_mode=generation_mode,
        declared_params=_declared_model_params(model),
    )


def _friendly_error(exc: Exception) -> str:
    message = str(exc)
    lowered = message.lower()
    status_code = getattr(exc, "status_code", None)
    error_code = str(getattr(exc, "error_code", "") or "").lower()
    if status_code == 401 or "http 401" in lowered:
        return "灵客 AI 未通过鉴权：请检查 Key，仅填写 Key 本体，不要带 Bearer 前缀"
    if status_code == 403 or "http 403" in lowered:
        return "Key 已被识别，但当前没有 gpt-image-2 渠道权限，请在灵客后台检查模型权限"
    if status_code == 402 or "insufficient_balance" in error_code or "http 402" in lowered:
        return "灵客 AI 账户额度不足，请充值后重试"
    if status_code == 400 or "http 400" in lowered:
        detail = _scrub_secret_text(message)
        return f"灵客 AI 参数错误：{detail[:300]}"
    if status_code == 409 or "http 409" in lowered:
        return "图片或提示词未通过灵客 AI 内容审核，请调整后重试"
    if status_code == 429 or "http 429" in lowered:
        return "灵客 AI 请求过于频繁，请稍后重试"
    if (isinstance(status_code, int) and status_code >= 500) or re.search(r"http 5\d\d", lowered):
        return "灵客 AI 当前繁忙，请稍后重试"
    # Defence in depth: do not let a provider echo a credential-like token to UI.
    scrubbed = _scrub_secret_text(message)
    return (scrubbed or "生成失败，请稍后重试")[:400]


def _generate_linkai_sync(
    *,
    api_key: str,
    image_bytes: bytes,
    image_mime: str,
    prompt: str,
    pixel_size: str,
    quality: str,
    generation_mode: Literal["edit", "media"],
    declared_params: frozenset[str],
) -> bytes:
    if generation_mode == "media":
        try:
            return _generate_lingke_media_sync(
                api_key=api_key,
                image_bytes=image_bytes,
                image_mime=image_mime,
                prompt=prompt,
                pixel_size=pixel_size,
                quality=quality,
                declared_params=declared_params,
            )
        except _LingkeApiError as exc:
            if exc.status_code != 400:
                raise
            if pixel_size != "1024x1024":
                try:
                    return _generate_lingke_media_sync(
                        api_key=api_key,
                        image_bytes=image_bytes,
                        image_mime=image_mime,
                        prompt=prompt,
                        pixel_size="1024x1024",
                        quality=quality,
                        declared_params=declared_params,
                    )
                except _LingkeApiError as retry_exc:
                    if retry_exc.status_code != 400:
                        raise
            pixel_size = "1024x1024"

    return _generate_lingke_edit_sync(
        api_key=api_key,
        image_bytes=image_bytes,
        image_mime=image_mime,
        prompt=prompt,
        pixel_size=pixel_size,
        quality=quality,
    )


def _generate_lingke_edit_sync(
    *,
    api_key: str,
    image_bytes: bytes,
    image_mime: str,
    prompt: str,
    pixel_size: str,
    quality: str,
) -> bytes:
    adapter = UniversalImageGenerationAdapter(
        base_url=_LINKAI_BASE_URL,
        api_key_env="LINKAI_API_KEY",
        api_key=api_key,
        model=_MODEL,
        role="image",
        adapter="openai",
        provider_alias="lingke-mvp-edit",
        timeout=360.0,
        max_retry_attempts=1,
        extra={"quality": quality, "response_format": "url"},
    )
    response = adapter.generate(
        prompt,
        size=pixel_size,
        n=1,
        reference_images=[(image_bytes, image_mime)],
        aspect_ratio="1:1",
    )
    if not response.images:
        raise RuntimeError("灵客 AI 没有返回图片")
    return bytes(response.images[0])


def _generate_lingke_media_sync(
    *,
    api_key: str,
    image_bytes: bytes,
    image_mime: str,
    prompt: str,
    pixel_size: str,
    quality: str,
    declared_params: frozenset[str],
) -> bytes:
    image_data = base64.b64encode(image_bytes).decode("ascii")
    model_params: dict[str, Any] = {
        "prompt": prompt,
        "size": pixel_size,
    }
    if not declared_params or "quality" in declared_params:
        model_params["quality"] = quality
    image_value = f"data:{image_mime};base64,{image_data}"
    if "image" in declared_params and "images" not in declared_params:
        model_params["image"] = image_value
    elif "image_url" in declared_params and "images" not in declared_params:
        model_params["image_url"] = image_value
    elif "input_image" in declared_params and "images" not in declared_params:
        model_params["input_image"] = image_value
    else:
        model_params["images"] = [image_value]
    payload = {
        "model": _MODEL,
        "params": model_params,
    }
    deadline = time.monotonic() + 360.0
    with make_session(timeout=360.0, max_retries=0) as client:
        submitted = _lingke_post_json(
            client,
            "/v1/media/generate",
            api_key,
            payload,
        )
        task_id = _first_named_value(submitted, {"task_id"})
        if not isinstance(task_id, str) or not task_id.strip():
            raise _LingkeApiError("灵客 AI 媒体任务没有返回 task_id")

        while True:
            task = _lingke_get_json(
                client,
                "/v1/skills/task-status",
                api_key,
                params={"task_id": task_id.strip()},
            )
            is_final = _first_named_value(task, {"is_final"}) is True
            state = str(_first_named_value(task, {"state"}) or "").lower()
            if is_final:
                if state != "success":
                    detail = _first_named_value(task, {"message", "msg", "error"})
                    raise _LingkeApiError(
                        f"灵客 AI 媒体任务失败：{detail or state or 'unknown'}"
                    )
                result_url = _first_named_value(task, {"result_url"})
                if isinstance(result_url, list):
                    result_url = next(
                        (url for url in result_url if isinstance(url, str)), None
                    )
                if not isinstance(result_url, str) or not result_url.startswith("http"):
                    raise _LingkeApiError("灵客 AI 媒体任务没有返回可下载的结果")
                downloaded = client.get(result_url)
                downloaded.raise_for_status()
                return bytes(downloaded.content)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise _LingkeApiError("灵客 AI 媒体任务等待超时")
            time.sleep(min(5.0, remaining))


def _save_output_png(image_bytes: bytes, output_path: Path) -> None:
    try:
        with Image.open(io.BytesIO(image_bytes)) as image:
            image.load()
            if image.mode not in {"RGB", "RGBA"}:
                image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            output_path.parent.mkdir(parents=True, exist_ok=True)
            image.save(output_path, format="PNG", optimize=True)
    except (UnidentifiedImageError, OSError) as exc:
        raise RuntimeError("灵客 AI 返回了无法读取的图片") from exc


async def _run_job(
    job: _MvpJob,
    *,
    api_key: str,
    image_bytes: bytes,
    resolution: str,
    quality: str,
    count: int,
    confirmed_texts: list[str] | None,
) -> None:
    try:
        async with _RUNNING_LIMIT:
            job.status = "running"
            job.progress = 15
            job.stage = "ocr"
            job.stage_label = "正在识别并锁定原图文案"
            if confirmed_texts is None:
                ocr_status, recognized_texts = await asyncio.to_thread(
                    _detect_texts_safely, image_bytes
                )
            else:
                ocr_status = "ready" if confirmed_texts else "empty"
                recognized_texts = confirmed_texts
                job.ocr_confirmed = True
            job.ocr_status = ocr_status
            job.recognized_texts = recognized_texts
            job.prompt = _append_ocr_guard(
                job.prompt,
                recognized_texts,
                confirmed=job.ocr_confirmed,
                text_mode=job.text_mode,
            )

            job.progress = 24
            job.stage = "segment"
            job.stage_label = "正在分离商品主体并建立像素锁定"
            foreground_mask: ForegroundMask | None = None
            if job.fidelity == "strict" and job.angle == "original":
                try:
                    foreground_mask = await asyncio.to_thread(
                        extract_foreground_mask, image_bytes
                    )
                    mask_path = job.source_path.parent / "product-mask.png"
                    mask_path.write_bytes(foreground_mask.png_bytes)
                    job.mask_path = mask_path
                    job.identity_lock_mode = "pixel"
                    job.identity_lock_coverage = foreground_mask.coverage
                except ForegroundUnavailableError:
                    job.identity_lock_mode = "prompt"
            else:
                await asyncio.sleep(0)

            job.progress = 29
            job.stage = "segment"
            job.stage_label = "正在校验灵客能力、模型权限与余额"
            preflight = await asyncio.to_thread(
                _preflight_lingke_sync,
                api_key=api_key,
                resolution=resolution,
            )

            for index in range(len(job.output_paths), count):
                while job.pause_requested:
                    job.status = "paused"
                    job.stage = "paused"
                    job.stage_label = "已暂停，继续后生成剩余图片"
                    _persist_job(job)
                    await asyncio.sleep(0.25)
                job.status = "running"
                item_number = index + 1
                item_start = 32 + int(56 * index / count)
                item_end = 32 + int(56 * item_number / count)
                best_result: bytes | None = None
                best_clean_result: bytes | None = None
                best_score: ImageQualityResult | None = None
                text_retry_enabled = (
                    job.text_mode == "ai"
                    and job.ai_text_retry
                    and bool(job.recognized_texts)
                )
                max_attempts = 2 if job.auto_retry or text_retry_enabled else 1
                for attempt in range(max_attempts):
                    job.progress = item_start
                    job.stage = "generating"
                    retry_label = "（文案/质量重试）" if attempt else ""
                    job.stage_label = (
                        f"GPT Image 2 正在生成第 {item_number}/{count} 张{retry_label}"
                    )
                    generation_prompt = job.prompt
                    if attempt and job.text_mode == "ai":
                        exact_copy = "；".join(job.recognized_texts)
                        generation_prompt += (
                            f"\n上一次 OCR 未完全匹配。本次必须清晰、准确地逐字绘制：{exact_copy}。"
                            "宁可减少装饰，也不能出现错字、多字、漏字或乱码。"
                        )
                    generation = asyncio.create_task(
                        asyncio.to_thread(
                            _generate_linkai_sync,
                            api_key=api_key,
                            image_bytes=image_bytes,
                            image_mime=job.source_mime,
                            prompt=generation_prompt,
                            pixel_size=preflight.pixel_size,
                            quality=quality,
                            generation_mode=preflight.generation_mode,
                            declared_params=preflight.declared_params,
                        )
                    )
                    while not generation.done():
                        done, _pending = await asyncio.wait(
                            {generation}, timeout=3.0
                        )
                        if done:
                            break
                        job.progress = min(item_end - 2, job.progress + 1)
                    result = await generation

                    job.progress = max(job.progress, item_end - 1)
                    job.stage = "compose"
                    job.stage_label = (
                        f"正在合成并质检第 {item_number}/{count} 张结果"
                    )
                    clean_result = result
                    if foreground_mask is not None:
                        clean_result = await asyncio.to_thread(
                            composite_locked_product,
                            image_bytes,
                            result,
                            foreground_mask.png_bytes,
                        )
                    final_result = clean_result
                    if (
                        job.text_mode == "template"
                        and job.ocr_confirmed
                        and job.recognized_texts
                    ):
                        final_result = await asyncio.to_thread(
                            render_confirmed_texts,
                            final_result,
                            job.recognized_texts,
                            mask_png_bytes=(
                                foreground_mask.png_bytes if foreground_mask else None
                            ),
                            options=_layout_options(job),
                        )
                        job.text_rendered = True

                    job.stage = "quality"
                    output_texts: list[str] = []
                    if job.ocr_status == "ready":
                        _output_ocr_status, output_texts = await asyncio.to_thread(
                            _detect_texts_safely, final_result
                        )
                    score = await asyncio.to_thread(
                        score_generated_image,
                        image_bytes,
                        final_result,
                        source_texts=job.recognized_texts,
                        output_texts=output_texts,
                    )
                    if best_score is None or _quality_rank(
                        score, text_mode=job.text_mode
                    ) > _quality_rank(best_score, text_mode=job.text_mode):
                        best_result = final_result
                        best_clean_result = clean_result
                        best_score = score
                    needs_text_retry = (
                        text_retry_enabled
                        and (score.text_accuracy is None or score.text_accuracy < 100)
                    )
                    needs_quality_retry = job.auto_retry and score.decision == "replace"
                    if attempt == 0 and (needs_text_retry or needs_quality_retry):
                        job.retry_count += 1
                        if needs_text_retry:
                            job.text_retry_count += 1
                        continue
                    break

                if (
                    best_result is None
                    or best_clean_result is None
                    or best_score is None
                ):
                    raise RuntimeError("生成结果未通过本地完整性检查")
                clean_output_path = (
                    job.source_path.parent / f"clean-result-{item_number:02d}.png"
                )
                output_path = job.source_path.parent / f"result-{item_number:02d}.png"
                await asyncio.to_thread(
                    _save_output_png, best_clean_result, clean_output_path
                )
                await asyncio.to_thread(_save_output_png, best_result, output_path)
                job.clean_output_paths.append(clean_output_path)
                job.output_paths.append(output_path)
                job.quality_scores.append(best_score)
                job.progress = item_end
                _persist_job(job)

            job.progress = 96
            job.stage = "quality"
            job.stage_label = "正在按质量分数优选并排序"
            ranked = sorted(
                zip(
                    job.output_paths,
                    job.clean_output_paths,
                    job.quality_scores,
                    strict=True,
                ),
                key=lambda item: (
                    _quality_rank(item[2], text_mode=job.text_mode)
                ),
                reverse=True,
            )
            job.output_paths = [item[0] for item in ranked]
            job.clean_output_paths = [item[1] for item in ranked]
            job.quality_scores = [item[2] for item in ranked]
            await asyncio.sleep(0)
            job.progress = 100
            job.stage = "completed"
            job.stage_label = "生成完成"
            job.status = "succeeded"
    except Exception as exc:  # noqa: BLE001 - converted into a safe job error
        job.status = "partial" if job.output_paths else "failed"
        job.stage = "failed"
        job.stage_label = "生成失败"
        job.error_message = _friendly_error(exc)
    finally:
        _persist_job(job)
        # Drop the only long-lived reference held by this coroutine as soon as
        # the upstream request finishes.  The value was never persisted.
        api_key = ""


@router.post("/analyze", response_model=MvpOcrOut)
async def analyze_mvp_image(
    image: Annotated[UploadFile, File(description="待识别商品主图")],
) -> MvpOcrOut:
    image_bytes = await image.read(_MAX_IMAGE_BYTES + 1)
    _inspect_image(image_bytes, image.content_type)
    status, texts = await asyncio.to_thread(_detect_texts_safely, image_bytes)
    detected_category, recommendations = await asyncio.to_thread(
        recommend_styles, image_bytes, texts
    )
    return MvpOcrOut(
        status=status,
        texts=texts,
        confirmed=False,
        detected_category=detected_category,
        style_recommendations=[
            MvpStyleRecommendationOut(
                style=item.style_id,
                label=item.label,
                reason=item.reason,
            )
            for item in recommendations
        ],
    )


@router.post("/generate", response_model=MvpJobOut, status_code=202)
async def create_mvp_generation(
    image: Annotated[UploadFile, File(description="商品主图")],
    api_key: Annotated[str, Form(description="LingkeAI API Key")],
    prompt: Annotated[str, Form(max_length=4_000)] = "",
    style: Annotated[str, Form()] = AUTO_STYLE_ID,
    angle: Annotated[str, Form()] = "original",
    fidelity: Annotated[str, Form()] = "strict",
    resolution: Annotated[str, Form()] = "2K",
    quality: Annotated[str, Form()] = "medium",
    count: Annotated[int, Form(ge=1, le=10)] = 1,
    auto_retry: Annotated[bool, Form()] = False,
    text_mode: Annotated[str, Form()] = "ai",
    ai_text_retry: Annotated[bool, Form()] = True,
    ocr_texts_json: Annotated[str | None, Form(max_length=12_000)] = None,
) -> MvpJobOut:
    clean_key = _normalise_api_key(api_key)
    if len(clean_key) < 8 or len(clean_key) > 512:
        raise HTTPException(status_code=422, detail="请输入有效的灵客 AI Key")
    requested_style = style.strip()
    if requested_style != AUTO_STYLE_ID:
        clean_style = _validate_choice(requested_style, _STYLE_PROMPTS, "style")
    else:
        clean_style = AUTO_STYLE_ID
    clean_angle = _validate_choice(angle, _ANGLE_PROMPTS, "angle")
    clean_fidelity = _validate_choice(fidelity, _FIDELITY_PROMPTS, "fidelity")
    clean_resolution = resolution.strip().upper()
    if clean_resolution not in {"1K", "2K", "4K"}:
        raise HTTPException(status_code=422, detail="resolution 必须是 1K、2K 或 4K")
    clean_quality = quality.strip().lower()
    if clean_quality not in {"low", "medium", "high"}:
        raise HTTPException(status_code=422, detail="quality 必须是 low、medium 或 high")
    clean_count = int(count)
    if not 1 <= clean_count <= 10:
        raise HTTPException(status_code=422, detail="count 必须在 1 到 10 之间")
    clean_text_mode = text_mode.strip()
    if clean_text_mode != "ai":
        raise HTTPException(status_code=422, detail="当前版本只支持 AI 自由排版")
    confirmed_texts = _parse_confirmed_texts(ocr_texts_json)

    image_bytes = await image.read(_MAX_IMAGE_BYTES + 1)
    mime_type, extension = _inspect_image(image_bytes, image.content_type)
    if clean_style == AUTO_STYLE_ID:
        _detected_category, recommendations = await asyncio.to_thread(
            recommend_styles,
            image_bytes,
            confirmed_texts or [],
            extra_text=prompt,
        )
        clean_style = recommendations[0].style_id
    if clean_style not in STYLE_BY_ID:
        raise HTTPException(status_code=422, detail="不支持的画面风格")
    job_id = f"mvp_{uuid.uuid4().hex}"
    job_dir = imagegen_output_dir() / "mvp" / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    source_path = job_dir / f"source{extension}"
    source_path.write_bytes(image_bytes)
    effective_prompt = _build_prompt(
        user_prompt=prompt,
        style=clean_style,
        angle=clean_angle,
        fidelity=clean_fidelity,
    )
    job = _MvpJob(
        job_id=job_id,
        status="queued",
        progress=10,
        stage="uploaded",
        stage_label="图片上传完成",
        source_path=source_path,
        source_mime=mime_type,
        prompt=effective_prompt,
        style=clean_style,
        angle=clean_angle,
        fidelity=clean_fidelity,
        created_at=datetime.now(UTC).isoformat(),
        count=clean_count,
        auto_retry=auto_retry,
        text_mode=clean_text_mode,  # type: ignore[arg-type]
        text_template="auto",
        text_position="auto",
        text_scale=100,
        text_accent_color="#e5483f",
        text_panel_opacity=82,
        ai_text_retry=ai_text_retry,
        resolution=clean_resolution,
        quality=clean_quality,
    )
    _JOBS[job_id] = job
    _persist_job(job)
    task = asyncio.create_task(
        _run_job(
            job,
            api_key=clean_key,
            image_bytes=image_bytes,
            resolution=clean_resolution,
            quality=clean_quality,
            count=clean_count,
            confirmed_texts=confirmed_texts,
        )
    )
    _TASKS[job_id] = task
    task.add_done_callback(lambda _task: _TASKS.pop(job_id, None))
    return _job_out(job)


@router.get("/jobs", response_model=list[MvpJobOut])
def list_mvp_jobs(limit: int = 20) -> list[MvpJobOut]:
    clean_limit = max(1, min(100, limit))
    jobs_root = imagegen_output_dir() / "mvp"
    if jobs_root.is_dir():
        for job_dir in jobs_root.glob("mvp_*"):
            if job_dir.is_dir():
                _load_job(job_dir.name)
    jobs = sorted(_JOBS.values(), key=lambda job: job.created_at, reverse=True)
    return [_job_out(job) for job in jobs[:clean_limit]]


@router.get("/jobs/{job_id}", response_model=MvpJobOut)
def get_mvp_job(job_id: str) -> MvpJobOut:
    job = _get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="生成任务不存在或服务已重启")
    return _job_out(job)


@router.post("/jobs/{job_id}/pause", response_model=MvpJobOut)
def pause_mvp_job(job_id: str) -> MvpJobOut:
    job = _get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="生成任务不存在")
    if job.status not in {"queued", "running", "paused"}:
        raise HTTPException(status_code=409, detail="当前任务不能暂停")
    job.pause_requested = True
    job.status = "paused"
    job.stage = "paused"
    job.stage_label = "已请求暂停，正在收尾已开始的生成"
    _persist_job(job)
    return _job_out(job)


@router.post("/jobs/{job_id}/resume", response_model=MvpJobOut)
def resume_mvp_job(job_id: str) -> MvpJobOut:
    job = _get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="生成任务不存在")
    if not job.pause_requested or job_id not in _TASKS:
        raise HTTPException(status_code=409, detail="该任务没有可继续的后台生成")
    job.pause_requested = False
    job.status = "running"
    job.stage_label = "正在继续生成"
    _persist_job(job)
    return _job_out(job)


@router.post("/jobs/{job_id}/retry-failed", response_model=MvpJobOut, status_code=202)
async def retry_failed_mvp_outputs(
    job_id: str,
    api_key: Annotated[str, Form(description="LingkeAI API Key")],
) -> MvpJobOut:
    job = _get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="生成任务不存在")
    if job_id in _TASKS:
        raise HTTPException(status_code=409, detail="任务仍在生成中")
    if len(job.output_paths) >= job.count:
        raise HTTPException(status_code=409, detail="没有需要重试的失败项")
    clean_key = _normalise_api_key(api_key)
    if len(clean_key) < 8 or len(clean_key) > 512:
        raise HTTPException(status_code=422, detail="请输入有效的灵客 AI Key")
    job.error_message = None
    job.pause_requested = False
    job.status = "queued"
    image_bytes = job.source_path.read_bytes()
    task = asyncio.create_task(
        _run_job(
            job,
            api_key=clean_key,
            image_bytes=image_bytes,
            resolution=job.resolution,
            quality=job.quality,
            count=job.count,
            confirmed_texts=job.recognized_texts,
        )
    )
    _TASKS[job_id] = task
    task.add_done_callback(lambda _task: _TASKS.pop(job_id, None))
    _persist_job(job)
    return _job_out(job)


@router.post("/jobs/{job_id}/rerender-text", response_model=MvpJobOut)
async def rerender_mvp_text(
    job_id: str, payload: MvpRerenderTextIn
) -> MvpJobOut:
    job = _get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="生成任务不存在")
    if job.status != "succeeded":
        raise HTTPException(status_code=409, detail="任务完成后才能重新排版")
    if not job.clean_output_paths or len(job.clean_output_paths) != len(job.output_paths):
        raise HTTPException(status_code=409, detail="此历史任务没有可重排的无字底图")
    texts = _parse_confirmed_texts(
        json.dumps(payload.texts, ensure_ascii=False)
    ) or []
    if not texts:
        raise HTTPException(status_code=422, detail="至少保留一条上图文案")

    job.text_mode = "template"
    job.text_template = payload.template
    job.text_position = payload.position
    job.text_scale = payload.scale
    job.text_accent_color = payload.accent_color.lower()
    job.text_panel_opacity = payload.panel_opacity
    job.recognized_texts = texts
    job.ocr_status = "ready"
    job.ocr_confirmed = True
    job.text_rendered = True
    mask_bytes = (
        job.mask_path.read_bytes()
        if job.mask_path is not None and job.mask_path.is_file()
        else None
    )
    source_bytes = job.source_path.read_bytes()
    quality_scores: list[ImageQualityResult] = []
    for clean_path, output_path in zip(
        job.clean_output_paths, job.output_paths, strict=True
    ):
        if not clean_path.is_file():
            raise HTTPException(status_code=409, detail="无字底图已丢失，无法免费重排")
        clean_bytes = clean_path.read_bytes()
        rendered = await asyncio.to_thread(
            render_confirmed_texts,
            clean_bytes,
            texts,
            mask_png_bytes=mask_bytes,
            options=_layout_options(job),
        )
        await asyncio.to_thread(_save_output_png, rendered, output_path)
        _ocr_status, output_texts = await asyncio.to_thread(
            _detect_texts_safely, rendered
        )
        quality_scores.append(
            await asyncio.to_thread(
                score_generated_image,
                source_bytes,
                rendered,
                source_texts=texts,
                output_texts=output_texts,
            )
        )
    job.quality_scores = quality_scores
    ranked = sorted(
        zip(
            job.output_paths,
            job.clean_output_paths,
            job.quality_scores,
            strict=True,
        ),
        key=lambda item: _quality_rank(item[2], text_mode="template"),
        reverse=True,
    )
    job.output_paths = [item[0] for item in ranked]
    job.clean_output_paths = [item[1] for item in ranked]
    job.quality_scores = [item[2] for item in ranked]
    _persist_job(job)
    return _job_out(job)


@router.get("/jobs/{job_id}/source")
def get_mvp_source(job_id: str) -> FileResponse:
    job = _get_job(job_id)
    if job is None or not job.source_path.is_file():
        raise HTTPException(status_code=404, detail="原图不存在")
    return FileResponse(
        job.source_path,
        media_type=job.source_mime,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/jobs/{job_id}/mask")
def get_mvp_mask(job_id: str) -> FileResponse:
    job = _get_job(job_id)
    if job is None or job.mask_path is None or not job.mask_path.is_file():
        raise HTTPException(status_code=404, detail="商品锁定蒙版不存在")
    return FileResponse(
        job.mask_path,
        media_type="image/png",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/jobs/{job_id}/output")
def get_mvp_output(job_id: str) -> FileResponse:
    job = _get_job(job_id)
    if job is None or not job.output_paths or not job.output_paths[0].is_file():
        raise HTTPException(status_code=404, detail="结果图尚未生成")
    return FileResponse(
        job.output_paths[0],
        media_type="image/png",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/jobs/{job_id}/outputs/{index}")
def get_mvp_output_by_index(job_id: str, index: int) -> FileResponse:
    job = _get_job(job_id)
    if job is None or index < 1 or index > len(job.output_paths):
        raise HTTPException(status_code=404, detail="结果图不存在")
    output_path = job.output_paths[index - 1]
    if not output_path.is_file():
        raise HTTPException(status_code=404, detail="结果图不存在")
    return FileResponse(
        output_path,
        media_type="image/png",
        headers={"Cache-Control": "no-store"},
    )


@router.get("/jobs/{job_id}/archive")
def download_mvp_archive(job_id: str) -> FileResponse:
    job = _get_job(job_id)
    if job is None or not job.output_paths:
        raise HTTPException(status_code=404, detail="当前任务还没有可打包的结果")
    archive_path = job.source_path.parent / f"{job.job_id}-results.zip"
    with zipfile.ZipFile(
        archive_path, mode="w", compression=zipfile.ZIP_DEFLATED
    ) as archive:
        for rank, output_path in enumerate(job.output_paths, start=1):
            if output_path.is_file():
                archive.write(output_path, arcname=f"rank-{rank:02d}.png")
        if job.source_path.is_file():
            archive.write(
                job.source_path,
                arcname=f"source{job.source_path.suffix.lower()}",
            )
        metadata_path = job.source_path.parent / "job.json"
        if metadata_path.is_file():
            archive.write(metadata_path, arcname="job.json")
        archive.writestr(
            "failed-items.json",
            json.dumps(
                [
                    {"index": index, "error": job.error_message or "未完成"}
                    for index in range(len(job.output_paths) + 1, job.count + 1)
                ],
                ensure_ascii=False,
                indent=2,
            ),
        )
    return FileResponse(
        archive_path,
        media_type="application/zip",
        filename=f"{job.job_id}-results.zip",
        headers={"Cache-Control": "no-store"},
    )
