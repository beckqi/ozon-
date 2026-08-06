"""Foreground extraction and exact-pixel product compositing for strict mode."""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageFilter

from services.editor.ocr import _find_external_python

_WORKER_PREFIX = "VISKIT_FOREGROUND_JSON:"


class ForegroundUnavailableError(RuntimeError):
    """Raised when the local segmentation runtime cannot be used."""


@dataclass(frozen=True, slots=True)
class ForegroundMask:
    png_bytes: bytes
    coverage: float
    method: str


def _find_segmentation_python() -> str | None:
    configured = os.environ.get("VISKIT_SEGMENTATION_PYTHON", "").strip()
    candidates: list[Path] = []
    if configured:
        candidates.append(Path(configured))
    project_runtime = Path(__file__).parents[2] / "data" / "runtime" / "rembg"
    candidates.append(project_runtime / "Scripts" / "python.exe")
    candidates.append(project_runtime / "bin" / "python")
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate.resolve())
    return _find_external_python()


def extract_foreground_mask(image_bytes: bytes) -> ForegroundMask:
    python_executable = _find_segmentation_python()
    if python_executable is None:
        raise ForegroundUnavailableError("没有找到可用的本地图像分割环境")

    project_root = Path(__file__).parents[2]
    request = json.dumps(
        {"image": base64.b64encode(image_bytes).decode("ascii")}, separators=(",", ":")
    )
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        completed = subprocess.run(
            [python_executable, "-m", "services.editor._foreground_worker"],
            input=request,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
            check=False,
            creationflags=creation_flags,
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
            cwd=str(project_root),
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise ForegroundUnavailableError("本地商品分割进程启动失败") from exc

    payload: dict[str, object] | None = None
    for line in completed.stdout.splitlines():
        if line.startswith(_WORKER_PREFIX):
            payload = json.loads(line[len(_WORKER_PREFIX) :])
    if payload is not None and payload.get("error"):
        raise ForegroundUnavailableError(str(payload["error"]))
    if payload is None or completed.returncode != 0:
        detail_lines = (completed.stderr or "").strip().splitlines()
        detail = detail_lines[-1][:240] if detail_lines else "worker exited without output"
        raise ForegroundUnavailableError(f"本地商品分割没有返回有效结果：{detail}")
    encoded_mask = payload.get("mask")
    coverage = payload.get("coverage")
    if not isinstance(encoded_mask, str) or not isinstance(coverage, (int, float)):
        raise ForegroundUnavailableError("本地商品分割结果格式错误")
    if not 0.025 <= float(coverage) <= 0.88:
        raise ForegroundUnavailableError("商品分割面积异常，已降级为提示词锁定")
    method = payload.get("method")
    return ForegroundMask(
        png_bytes=base64.b64decode(encoded_mask, validate=True),
        coverage=round(float(coverage), 4),
        method=str(method) if method else "opencv-grabcut",
    )


def composite_locked_product(
    source_bytes: bytes,
    generated_bytes: bytes,
    mask_png_bytes: bytes,
) -> bytes:
    """Overlay original product pixels onto a generated image using a feathered mask."""

    with Image.open(io.BytesIO(source_bytes)) as source_image:
        source = source_image.convert("RGBA")
    with Image.open(io.BytesIO(generated_bytes)) as generated_image:
        generated = generated_image.convert("RGBA")
    with Image.open(io.BytesIO(mask_png_bytes)) as mask_image:
        mask = mask_image.convert("L")

    if source.size != generated.size:
        source = source.resize(generated.size, Image.Resampling.LANCZOS)
    if mask.size != generated.size:
        mask = mask.resize(generated.size, Image.Resampling.LANCZOS)

    feather_radius = max(0.8, min(generated.size) / 900)
    mask = mask.filter(ImageFilter.GaussianBlur(radius=feather_radius))
    composed = Image.composite(source, generated, mask).convert("RGB")
    output = io.BytesIO()
    composed.save(output, format="PNG", optimize=True)
    return output.getvalue()


__all__ = [
    "ForegroundMask",
    "ForegroundUnavailableError",
    "_find_segmentation_python",
    "composite_locked_product",
    "extract_foreground_mask",
]
