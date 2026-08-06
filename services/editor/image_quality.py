"""Lightweight local QA for generated e-commerce images.

The checks in this module deliberately avoid heavyweight ML dependencies so
the MVP can score every generated image without another paid API call.  The
result is a preflight signal for human review, not a semantic identity proof.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from typing import Literal

from PIL import Image, ImageChops, ImageFilter, ImageStat

QualityDecision = Literal["pass", "review", "replace"]


@dataclass(frozen=True, slots=True)
class ImageQualityResult:
    overall: int
    product_similarity: int
    color_consistency: int
    visual_change: int
    text_accuracy: int | None
    decision: QualityDecision
    notes: tuple[str, ...]


def _normalise(image_bytes: bytes, size: int = 96) -> Image.Image:
    with Image.open(io.BytesIO(image_bytes)) as image:
        image.load()
        rgb = image.convert("RGB")
        return rgb.resize((size, size), Image.Resampling.LANCZOS)


def _mean_similarity(left: Image.Image, right: Image.Image) -> float:
    difference = ImageChops.difference(left, right)
    means = ImageStat.Stat(difference).mean
    return max(0.0, min(1.0, 1.0 - sum(means) / (len(means) * 255.0)))


def _edge_similarity(left: Image.Image, right: Image.Image) -> float:
    left_edges = left.convert("L").filter(ImageFilter.FIND_EDGES)
    right_edges = right.convert("L").filter(ImageFilter.FIND_EDGES)
    return _mean_similarity(left_edges, right_edges)


def _center_crop(image: Image.Image, ratio: float = 0.72) -> Image.Image:
    width, height = image.size
    crop_width = max(1, round(width * ratio))
    crop_height = max(1, round(height * ratio))
    left = (width - crop_width) // 2
    top = (height - crop_height) // 2
    return image.crop((left, top, left + crop_width, top + crop_height))


def _histogram_similarity(left: Image.Image, right: Image.Image) -> float:
    left_histogram = left.histogram()
    right_histogram = right.histogram()
    overlap = sum(min(a, b) for a, b in zip(left_histogram, right_histogram, strict=True))
    total = max(1, sum(left_histogram))
    return max(0.0, min(1.0, overlap / total))


def _normalise_text(value: str) -> str:
    return "".join(character.lower() for character in value if character.isalnum())


def _text_recall(source_texts: list[str], output_texts: list[str]) -> int | None:
    protected = [_normalise_text(value) for value in source_texts]
    protected = [value for value in protected if value]
    if not protected:
        return None
    output = " ".join(_normalise_text(value) for value in output_texts)
    matched = sum(1 for value in protected if value in output)
    return round(100 * matched / len(protected))


def score_generated_image(
    source_bytes: bytes,
    output_bytes: bytes,
    *,
    source_texts: list[str] | None = None,
    output_texts: list[str] | None = None,
) -> ImageQualityResult:
    """Return a conservative, explainable local comparison score."""

    source = _normalise(source_bytes)
    output = _normalise(output_bytes)
    source_center = _center_crop(source)
    output_center = _center_crop(output)

    center_pixels = _mean_similarity(source_center, output_center)
    center_edges = _edge_similarity(source_center, output_center)
    product_similarity = round(100 * (0.58 * center_pixels + 0.42 * center_edges))

    color_consistency = round(100 * _histogram_similarity(source_center, output_center))
    visual_change = round(100 * (1.0 - _mean_similarity(source, output)))
    text_accuracy = _text_recall(source_texts or [], output_texts or [])

    if text_accuracy is None:
        overall = round(0.78 * product_similarity + 0.22 * color_consistency)
    else:
        overall = round(
            0.62 * product_similarity + 0.18 * color_consistency + 0.20 * text_accuracy
        )

    notes: list[str] = []
    if product_similarity < 70:
        notes.append("商品结构或主体颜色变化较大，建议重点复核")
    if text_accuracy is not None and text_accuracy < 85:
        notes.append("检测到原图文案可能有缺失或改写")
    if visual_change < 8:
        notes.append("整体改动较小，可尝试提高创意强度")
    if not notes:
        notes.append("轻量预检未发现明显风险，发布前仍建议人工核对")

    decision: QualityDecision
    if overall >= 80 and product_similarity >= 75 and (text_accuracy or 100) >= 85:
        decision = "pass"
    elif overall >= 64 and product_similarity >= 60:
        decision = "review"
    else:
        decision = "replace"

    return ImageQualityResult(
        overall=overall,
        product_similarity=product_similarity,
        color_consistency=color_consistency,
        visual_change=visual_change,
        text_accuracy=text_accuracy,
        decision=decision,
        notes=tuple(notes),
    )


__all__ = ["ImageQualityResult", "QualityDecision", "score_generated_image"]
