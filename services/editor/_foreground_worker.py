"""One-shot product segmentation worker with rembg and OpenCV fallback."""

from __future__ import annotations

import base64
import io
import json
import sys
from typing import Any

import numpy as np
from PIL import Image

_PREFIX = "VISKIT_FOREGROUND_JSON:"


def _write(payload: dict[str, Any]) -> None:
    print(f"{_PREFIX}{json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}")


def _extract_with_rembg(pil_image: Image.Image) -> tuple[bytes, float, str]:
    from rembg import new_session, remove

    model_name = "silueta"
    session = new_session(model_name)
    mask_image = remove(
        pil_image,
        session=session,
        only_mask=True,
        post_process_mask=True,
    ).convert("L")
    mask_array = np.array(mask_image)
    coverage = float(np.count_nonzero(mask_array >= 128) / mask_array.size)
    output = io.BytesIO()
    mask_image.save(output, format="PNG", optimize=True)
    return output.getvalue(), coverage, model_name


def _extract_with_grabcut(pil_image: Image.Image) -> tuple[bytes, float, str]:
    import cv2

    original_size = pil_image.size

    max_side = max(original_size)
    scale = min(1.0, 1024 / max_side)
    working_size = (
        max(32, round(original_size[0] * scale)),
        max(32, round(original_size[1] * scale)),
    )
    image = np.array(pil_image.resize(working_size, Image.Resampling.LANCZOS))
    bgr = cv2.cvtColor(image, cv2.COLOR_RGB2BGR)
    height, width = bgr.shape[:2]

    left = max(2, round(width * 0.20))
    top = max(2, round(height * 0.035))
    right = min(width - 2, round(width * 0.90))
    bottom = min(height - 2, round(height * 0.84))
    mask = np.full((height, width), cv2.GC_BGD, np.uint8)
    mask[top:bottom, left:right] = cv2.GC_PR_BGD
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    saturation = hsv[:, :, 1]
    roi_saturation = saturation[top:bottom, left:right]
    saturation_threshold = max(42, float(np.percentile(roi_saturation, 68)))
    likely_product = (saturation >= saturation_threshold) & (mask != cv2.GC_BGD)
    mask[likely_product] = cv2.GC_PR_FGD

    seed_x = round(width * 0.56)
    seed_y = round(height * 0.42)
    seed_radius = max(8, round(min(width, height) * 0.055))
    cv2.circle(mask, (seed_x, seed_y), seed_radius, cv2.GC_FGD, -1)
    background_model = np.zeros((1, 65), np.float64)
    foreground_model = np.zeros((1, 65), np.float64)
    cv2.grabCut(
        bgr,
        mask,
        None,
        background_model,
        foreground_model,
        5,
        cv2.GC_INIT_WITH_MASK,
    )
    binary = np.where(
        (mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0
    ).astype("uint8")

    kernel_size = max(3, round(min(width, height) * 0.008))
    if kernel_size % 2 == 0:
        kernel_size += 1
    kernel = np.ones((kernel_size, kernel_size), np.uint8)
    binary = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, kernel)
    binary = cv2.morphologyEx(binary, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))

    component_count, labels, stats, centroids = cv2.connectedComponentsWithStats(binary, 8)
    if component_count > 1:
        areas = stats[1:, cv2.CC_STAT_AREA]
        largest_component = int(np.argmax(areas)) + 1
        seed_component = int(labels[seed_y, seed_x])
        kept = np.zeros_like(binary)
        selected_component = seed_component or largest_component
        kept[labels == selected_component] = 255
        if kept.any():
            binary = kept

    coverage = float(np.count_nonzero(binary) / binary.size)
    mask_image = Image.fromarray(binary, mode="L").resize(original_size, Image.Resampling.LANCZOS)
    output = io.BytesIO()
    mask_image.save(output, format="PNG", optimize=True)
    return output.getvalue(), coverage, "opencv-grabcut"


def _extract(encoded_image: str) -> tuple[bytes, float, str]:
    image_bytes = base64.b64decode(encoded_image, validate=True)
    pil_image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    try:
        return _extract_with_rembg(pil_image)
    except ImportError:
        return _extract_with_grabcut(pil_image)


def main() -> None:
    try:
        request = json.loads(sys.stdin.read())
        mask_bytes, coverage, method = _extract(str(request["image"]))
        _write(
            {
                "mask": base64.b64encode(mask_bytes).decode("ascii"),
                "coverage": coverage,
                "method": method,
            }
        )
    except Exception as exc:  # noqa: BLE001 - serialized for the parent process
        _write({"error": f"商品分割失败：{exc}"})
        raise SystemExit(1) from exc


if __name__ == "__main__":
    main()
