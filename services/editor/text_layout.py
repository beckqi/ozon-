"""Accurate, template-driven Chinese copy rendering for product images."""

from __future__ import annotations

import io
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from PIL import Image, ImageDraw, ImageFont, ImageStat

TextTemplate = Literal["auto", "bestseller", "minimal", "original"]
TextPosition = Literal["auto", "top-left", "top-center", "bottom-left"]


@dataclass(frozen=True, slots=True)
class TextLayoutOptions:
    template: TextTemplate = "auto"
    position: TextPosition = "auto"
    scale: int = 100
    accent_color: str = "#e5483f"
    panel_opacity: int = 82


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
    stroke_width: int = 0,
) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    size = preferred_size
    while size > minimum_size:
        font = _font(size, bold=bold)
        box = draw.textbbox((0, 0), text, font=font, stroke_width=stroke_width)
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


def _resolve_position(
    requested: TextPosition,
    *,
    size: tuple[int, int],
    mask_bounds: tuple[int, int, int, int] | None,
) -> TextPosition:
    if requested != "auto":
        return requested
    if mask_bounds is None:
        return "top-left"
    _left, top, _right, bottom = mask_bounds
    height = size[1]
    if top >= round(height * 0.30):
        return "top-left"
    if height - bottom >= round(height * 0.24):
        return "bottom-left"
    return "top-center"


def _layout_region(
    size: tuple[int, int],
    *,
    position: TextPosition,
    mask_bounds: tuple[int, int, int, int] | None,
) -> tuple[int, int, int, int]:
    width, height = size
    margin = round(min(width, height) * 0.047)
    band_height = round(height * 0.255)
    if position == "bottom-left":
        top = height - margin - band_height
        if mask_bounds is not None:
            top = max(top, min(height - margin - 1, mask_bounds[3] + margin // 2))
        return margin, top, round(width * 0.67), height - margin
    if position == "top-center":
        bottom = margin + band_height
        if mask_bounds is not None and mask_bounds[1] > margin:
            bottom = min(bottom, mask_bounds[1] - margin // 3)
        return round(width * 0.10), margin, round(width * 0.90), max(margin + 1, bottom)
    bottom = margin + band_height
    if mask_bounds is not None and mask_bounds[1] > margin:
        bottom = min(bottom, mask_bounds[1] - margin // 3)
    return margin, margin, round(width * 0.67), max(margin + 1, bottom)


def _parse_accent(value: str) -> tuple[int, int, int]:
    clean = value.strip()
    if re.fullmatch(r"#[0-9a-fA-F]{6}", clean) is None:
        clean = "#e5483f"
    return tuple(int(clean[index : index + 2], 16) for index in (1, 3, 5))  # type: ignore[return-value]


def _region_is_bright(image: Image.Image, region: tuple[int, int, int, int]) -> bool:
    cropped = image.convert("RGB").crop(region).resize((24, 24), Image.Resampling.BILINEAR)
    red, green, blue = ImageStat.Stat(cropped).mean
    luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    return luminance >= 145


def _text_metrics(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    *,
    stroke_width: int = 0,
) -> tuple[int, int, tuple[int, int, int, int]]:
    box = draw.textbbox((0, 0), text, font=font, stroke_width=stroke_width)
    return box[2] - box[0], box[3] - box[1], box


def _draw_original(
    draw: ImageDraw.ImageDraw,
    *,
    texts: list[str],
    region: tuple[int, int, int, int],
    bright: bool,
    accent: tuple[int, int, int],
    scale: float,
    opacity: int,
) -> None:
    left, top, right, bottom = region
    width = right - left
    height = bottom - top
    centered = region[0] > 0 and region[2] >= round((left + right) * 0.85)
    headline_size = max(24, round(min(width, height * 2.6) * 0.145 * scale))
    headline = _fit_font(
        draw,
        texts[0],
        max_width=round(width * 0.94),
        preferred_size=headline_size,
        minimum_size=max(18, round(headline_size * 0.55)),
        bold=True,
        stroke_width=1,
    )
    text_color = (28, 32, 38, 255) if bright else (255, 255, 255, 255)
    shadow_color = (255, 255, 255, 150) if bright else (0, 0, 0, 150)
    text_width, text_height, box = _text_metrics(draw, texts[0], headline, stroke_width=1)
    x = left + (width - text_width) // 2 if centered else left
    y = top + round(height * 0.08)
    draw.text(
        (x, y - box[1]),
        texts[0],
        font=headline,
        fill=text_color,
        stroke_width=1,
        stroke_fill=shadow_color,
    )
    y += text_height + max(10, round(height * 0.09))

    for body in texts[1:4]:
        body_font = _fit_font(
            draw,
            body,
            max_width=round(width * 0.78),
            preferred_size=max(18, round(headline_size * 0.50)),
            minimum_size=14,
            bold=False,
        )
        body_width, body_height, body_box = _text_metrics(draw, body, body_font)
        padding_x = max(16, round(body_height * 0.60))
        padding_y = max(7, round(body_height * 0.28))
        chip_width = body_width + padding_x * 2
        chip_height = body_height + padding_y * 2
        chip_x = left + (width - chip_width) // 2 if centered else left
        if y + chip_height > bottom:
            break
        draw.rounded_rectangle(
            (chip_x, y, chip_x + chip_width, y + chip_height),
            radius=max(8, chip_height // 5),
            fill=(*accent, opacity),
        )
        draw.text(
            (chip_x + padding_x, y + padding_y - body_box[1]),
            body,
            font=body_font,
            fill=(255, 255, 255, 255),
        )
        y += chip_height + max(7, round(height * 0.04))


def _draw_bestseller(
    draw: ImageDraw.ImageDraw,
    *,
    texts: list[str],
    region: tuple[int, int, int, int],
    accent: tuple[int, int, int],
    scale: float,
    opacity: int,
) -> None:
    left, top, right, bottom = region
    width = right - left
    height = bottom - top
    headline_size = max(25, round(min(width, height * 2.7) * 0.15 * scale))
    headline = _fit_font(
        draw,
        texts[0],
        max_width=round(width * 0.88),
        preferred_size=headline_size,
        minimum_size=max(18, round(headline_size * 0.56)),
        bold=True,
    )
    text_width, text_height, box = _text_metrics(draw, texts[0], headline)
    pad_x = max(18, round(text_height * 0.48))
    pad_y = max(9, round(text_height * 0.24))
    panel_right = min(right, left + text_width + pad_x * 2)
    panel_bottom = min(bottom, top + text_height + pad_y * 2)
    draw.rounded_rectangle(
        (left, top, panel_right, panel_bottom),
        radius=max(10, round(text_height * 0.22)),
        fill=(*accent, opacity),
    )
    draw.text(
        (left + pad_x, top + pad_y - box[1]),
        texts[0],
        font=headline,
        fill=(255, 255, 255, 255),
    )
    y = panel_bottom + max(9, round(height * 0.06))
    for body in texts[1:5]:
        body_font = _fit_font(
            draw,
            body,
            max_width=round(width * 0.80),
            preferred_size=max(17, round(headline_size * 0.46)),
            minimum_size=14,
            bold=False,
        )
        body_width, body_height, body_box = _text_metrics(draw, body, body_font)
        chip_height = body_height + max(12, round(body_height * 0.58))
        chip_width = body_width + max(24, round(body_height * 1.05))
        if y + chip_height > bottom:
            break
        draw.rounded_rectangle(
            (left, y, left + chip_width, y + chip_height),
            radius=chip_height // 2,
            fill=(255, 255, 255, min(245, max(80, opacity))),
            outline=(*accent, min(210, opacity)),
            width=max(1, round(body_height * 0.05)),
        )
        draw.text(
            (
                left + (chip_width - body_width) // 2,
                y + (chip_height - body_height) // 2 - body_box[1],
            ),
            body,
            font=body_font,
            fill=(*accent, 255),
        )
        y += chip_height + max(6, round(height * 0.035))


def _draw_minimal(
    draw: ImageDraw.ImageDraw,
    *,
    texts: list[str],
    region: tuple[int, int, int, int],
    bright: bool,
    accent: tuple[int, int, int],
    scale: float,
    opacity: int,
) -> None:
    left, top, right, bottom = region
    width = right - left
    height = bottom - top
    ink = (23, 27, 34, 255) if bright else (255, 255, 255, 255)
    shadow = (255, 255, 255, 110) if bright else (0, 0, 0, 120)
    line_width = max(5, round(width * 0.013))
    draw.rounded_rectangle(
        (left, top, left + line_width, bottom),
        radius=line_width // 2,
        fill=(*accent, opacity),
    )
    x = left + line_width + max(13, round(width * 0.045))
    content_width = max(1, right - x)
    headline_size = max(24, round(min(width, height * 2.8) * 0.14 * scale))
    headline = _fit_font(
        draw,
        texts[0],
        max_width=content_width,
        preferred_size=headline_size,
        minimum_size=max(18, round(headline_size * 0.57)),
        bold=True,
        stroke_width=1,
    )
    _text_width, text_height, box = _text_metrics(draw, texts[0], headline, stroke_width=1)
    y = top + max(2, round(height * 0.04))
    draw.text(
        (x, y - box[1]),
        texts[0],
        font=headline,
        fill=ink,
        stroke_width=1,
        stroke_fill=shadow,
    )
    y += text_height + max(10, round(height * 0.10))
    for body in texts[1:5]:
        body_font = _fit_font(
            draw,
            body,
            max_width=content_width,
            preferred_size=max(17, round(headline_size * 0.43)),
            minimum_size=14,
            bold=False,
        )
        _body_width, body_height, body_box = _text_metrics(draw, body, body_font)
        if y + body_height > bottom:
            break
        draw.text((x, y - body_box[1]), body, font=body_font, fill=ink)
        y += body_height + max(7, round(height * 0.06))


def render_confirmed_texts(
    image_bytes: bytes,
    texts: list[str],
    *,
    mask_png_bytes: bytes | None = None,
    options: TextLayoutOptions | None = None,
) -> bytes:
    clean_texts = [text.strip() for text in texts if text.strip()][:6]
    if not clean_texts:
        return image_bytes

    selected = options or TextLayoutOptions()
    with Image.open(io.BytesIO(image_bytes)) as source_image:
        base = source_image.convert("RGBA")
    mask_bounds = _mask_bounds(mask_png_bytes, base.size)
    position = _resolve_position(selected.position, size=base.size, mask_bounds=mask_bounds)
    region = _layout_region(base.size, position=position, mask_bounds=mask_bounds)
    bright = _region_is_bright(base, region)
    accent = _parse_accent(selected.accent_color)
    scale = max(0.70, min(1.40, selected.scale / 100))
    opacity = round(255 * max(0, min(100, selected.panel_opacity)) / 100)
    template = "minimal" if selected.template == "auto" else selected.template

    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    if template == "original":
        _draw_original(
            draw,
            texts=clean_texts,
            region=region,
            bright=bright,
            accent=accent,
            scale=scale,
            opacity=opacity,
        )
    elif template == "bestseller":
        _draw_bestseller(
            draw,
            texts=clean_texts,
            region=region,
            accent=accent,
            scale=scale,
            opacity=opacity,
        )
    else:
        _draw_minimal(
            draw,
            texts=clean_texts,
            region=region,
            bright=bright,
            accent=accent,
            scale=scale,
            opacity=opacity,
        )

    composed = Image.alpha_composite(base, overlay).convert("RGB")
    output = io.BytesIO()
    composed.save(output, format="PNG", optimize=True)
    return output.getvalue()


__all__ = [
    "TextLayoutOptions",
    "TextPosition",
    "TextTemplate",
    "render_confirmed_texts",
]
