"""Deterministic Chinese copy rendering for generated product images."""

from __future__ import annotations

import io
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def _font_candidates(*, bold: bool) -> list[Path]:
    windows_fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    names = (
        ["msyhbd.ttc", "simhei.ttf", "simsun.ttc"]
        if bold
        else ["msyh.ttc", "simsun.ttc", "simhei.ttf"]
    )
    return [windows_fonts / name for name in names]


def _font(size: int, *, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in _font_candidates(bold=bold):
        if candidate.is_file():
            return ImageFont.truetype(str(candidate), size=size)
    return ImageFont.load_default(size=size)


def _fit_font(
    draw: ImageDraw.ImageDraw,
    text: str,
    *,
    max_width: int,
    preferred_size: int,
    minimum_size: int,
    bold: bool,
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    size = preferred_size
    while size > minimum_size:
        font = _font(size, bold=bold)
        box = draw.textbbox((0, 0), text, font=font, stroke_width=max(1, size // 28))
        if box[2] - box[0] <= max_width:
            return font
        size -= 2
    return _font(minimum_size, bold=bold)


def _mask_bounds(
    mask_png_bytes: bytes | None, size: tuple[int, int]
) -> tuple[int, int, int, int] | None:
    if not mask_png_bytes:
        return None
    with Image.open(io.BytesIO(mask_png_bytes)) as mask_image:
        mask = mask_image.convert("L").resize(size, Image.Resampling.LANCZOS)
        binary = mask.point(lambda value: 255 if value >= 128 else 0)
        return binary.getbbox()


def _layout_region(
    size: tuple[int, int], mask_bounds: tuple[int, int, int, int] | None
) -> tuple[int, int, int, int]:
    width, height = size
    margin = round(min(width, height) * 0.045)
    if mask_bounds is None:
        return margin, margin, width - margin, round(height * 0.30)

    _left, top, _right, bottom = mask_bounds
    top_space = top - margin
    bottom_space = height - bottom - margin
    minimum_band = round(height * 0.18)
    if top_space >= minimum_band and top_space >= bottom_space:
        return margin, margin, width - margin, max(margin + 1, top - margin // 2)
    if bottom_space >= minimum_band:
        return (
            margin,
            min(height - margin - 1, bottom + margin // 2),
            width - margin,
            height - margin,
        )
    return margin, margin, width - margin, round(height * 0.27)


def render_confirmed_texts(
    image_bytes: bytes,
    texts: list[str],
    *,
    mask_png_bytes: bytes | None = None,
) -> bytes:
    clean_texts = [text.strip() for text in texts if text.strip()][:6]
    if not clean_texts:
        return image_bytes

    with Image.open(io.BytesIO(image_bytes)) as source_image:
        base = source_image.convert("RGBA")
    width, height = base.size
    region = _layout_region(base.size, _mask_bounds(mask_png_bytes, base.size))
    left, top, right, bottom = region
    region_width = max(1, right - left)
    region_height = max(1, bottom - top)

    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    radius = max(12, round(min(width, height) * 0.018))
    draw.rounded_rectangle(
        region,
        radius=radius,
        fill=(10, 14, 20, 176),
        outline=(255, 255, 255, 40),
        width=max(1, round(min(width, height) * 0.002)),
    )

    padding_x = round(region_width * 0.06)
    padding_y = round(region_height * 0.10)
    content_width = region_width - 2 * padding_x
    row_gap = max(6, round(region_height * 0.05))
    headline_size = max(22, round(min(width, height) * 0.064))
    body_size = max(16, round(min(width, height) * 0.034))
    y = top + padding_y

    for index, text in enumerate(clean_texts):
        font = _fit_font(
            draw,
            text,
            max_width=content_width,
            preferred_size=headline_size if index == 0 else body_size,
            minimum_size=max(14, round(min(width, height) * 0.022)),
            bold=index == 0,
        )
        stroke_width = max(1, font.size // 28) if hasattr(font, "size") else 1
        text_box = draw.textbbox((0, 0), text, font=font, stroke_width=stroke_width)
        text_width = text_box[2] - text_box[0]
        text_height = text_box[3] - text_box[1]
        if y + text_height > bottom - padding_y:
            break
        x = left + (region_width - text_width) // 2
        draw.text(
            (x, y - text_box[1]),
            text,
            font=font,
            fill=(255, 255, 255, 255),
            stroke_width=stroke_width,
            stroke_fill=(0, 0, 0, 210),
        )
        y += text_height + row_gap

    composed = Image.alpha_composite(base, overlay).convert("RGB")
    output = io.BytesIO()
    composed.save(output, format="PNG", optimize=True)
    return output.getvalue()


__all__ = ["render_confirmed_texts"]
